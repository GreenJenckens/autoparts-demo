import { createHash, randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

import {
  avitoExportProfiles,
  avitoGenerations,
  avitoPhotoCache,
  avitoPhotoSnapshots,
} from '@autopartsdemo/db';
import type { PhotoFetchRequest, PhotoFetchResponse, PhotoHttpTransport, PhotoSupplierProvider } from '@autopartsdemo/integrations';
import type { PhotoLibraryTransport, PhotoTransportRequest, PhotoTransportResponse } from '../photo-library/transport.js';
import { importPhotoToLibrary } from '../photo-library/client.js';

import { getCompany, setupCompany, useTestApp } from '../../test/helpers.js';
import {
  avitoPhotoKey,
  fillAvitoPhotos,
  getCachedAvitoPhotoBySha,
  resolveAvitoPhoto,
  resolveCachedAvitoPhotoForPair,
} from './index.js';
import { writeAvitoPhoto } from './storage.js';

const ctx = useTestApp();

function png(): Buffer {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(500, 16);
  header.writeUInt32BE(500, 20);
  return Buffer.concat([header, Buffer.alloc(12_000 - header.length, 0)]);
}

function hex(seed: string): string {
  return createHash('sha256').update(seed).digest('hex');
}

class FakeTransport implements PhotoHttpTransport {
  readonly calls: PhotoFetchRequest[] = [];
  constructor(private readonly handler: (request: PhotoFetchRequest) => PhotoFetchResponse) {}

  async fetch(request: PhotoFetchRequest): Promise<PhotoFetchResponse> {
    this.calls.push(request);
    return this.handler(request);
  }
}

function pageWithImage(imageUrl = 'https://cdn.supplier.test/part.png'): string {
  return `<html><head><meta property="og:image" content="${imageUrl}"></head></html>`;
}

function imageResponse(url: string): PhotoFetchResponse {
  return {
    status: 200,
    url,
    headers: { 'content-type': 'image/png' },
    body: png(),
  };
}

function supplierProvider(url = 'https://supplier.test/search?q={article}'): PhotoSupplierProvider[] {
  return [
    {
      id: 'rossko',
      source: 'supplier:rossko',
      searchUrl: (brand, article) => url.replaceAll('{article}', encodeURIComponent(article)),
    },
  ];
}

describe('resolveAvitoPhoto: кеш и источники', () => {
  it('находит фото на сайте поставщика, сохраняет файл+sha и отдаёт из кеша без сети', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const transport = new FakeTransport((request) =>
      request.url.includes('/search') ? { status: 200, url: request.url, headers: { 'content-type': 'text/html' }, body: Buffer.from(pageWithImage()) } : imageResponse(request.url),
    );

    const first = await resolveAvitoPhoto(ctx.db, {
      companyId: company.id,
      brand: 'MANN',
      article: 'OC47',
      transport,
      providers: supplierProvider(),
      useSearchEngines: false,
    });
    expect(first.status).toBe('found');
    if (first.status === 'found') {
      expect(first.source).toBe('supplier:rossko');
      expect(first.cached).toBe(false);
    }
    expect(transport.calls).toHaveLength(2);

    const rows = await ctx.db
      .select()
      .from(avitoPhotoCache)
      .where(eq(avitoPhotoCache.companyId, company.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'found', source: 'supplier:rossko' });
    expect(rows[0]?.storageKey).not.toBeNull();

    const offline = new FakeTransport(() => {
      throw new Error('сеть не должна вызываться при cache-hit');
    });
    const second = await resolveAvitoPhoto(ctx.db, {
      companyId: company.id,
      brand: 'MANN',
      article: 'OC47',
      transport: offline,
      providers: supplierProvider(),
    });
    expect(second.status).toBe('found');
    if (second.status === 'found') expect(second.cached).toBe(true);
    expect(offline.calls).toHaveLength(0);

    const cached = await resolveCachedAvitoPhotoForPair(ctx.db, company.id, 'MANN', 'OC47');
    expect(cached).toMatchObject({ mime: 'image/png', size: 12_000 });
  });

  it('not_found кешируется: повторный вызов без сети', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const transport = new FakeTransport(() => ({
      status: 200,
      url: 'https://supplier.test/search',
      headers: { 'content-type': 'text/html' },
      body: Buffer.from('<html>no images</html>'),
    }));

    const first = await resolveAvitoPhoto(ctx.db, {
      companyId: company.id,
      brand: 'BOSCH',
      article: 'W71275',
      transport,
      providers: supplierProvider(),
      useSearchEngines: false,
    });
    expect(first.status).toBe('not_found');

    const offline = new FakeTransport(() => {
      throw new Error('сеть не должна вызываться');
    });
    const second = await resolveAvitoPhoto(ctx.db, {
      companyId: company.id,
      brand: 'BOSCH',
      article: 'W71275',
      transport: offline,
      providers: supplierProvider(),
      useSearchEngines: false,
    });
    expect(second).toMatchObject({ status: 'not_found', reason: 'cached' });
    expect(offline.calls).toHaveLength(0);
  });

  it('пустые имена/слишком длинные ключи отклоняются', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const transport = new FakeTransport(() => {
      throw new Error('не должно дойти до сети');
    });
    await expect(
      resolveAvitoPhoto(ctx.db, {
        companyId: company.id,
        brand: '  ',
        article: 'OC47',
        transport,
        providers: [],
        useSearchEngines: false,
      }),
    ).rejects.toThrow();
    expect(avitoPhotoKey('MANN', 'OC47').brandNorm).toBe('MANN');
  });
});

describe('fillAvitoPhotos: лимит и идемпотентность', () => {
  it('заполняет пары, второй прогон пропускает кеш и не ходит в сеть', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const transport = new FakeTransport((request) =>
      request.url.includes('/search')
        ? { status: 200, url: request.url, headers: { 'content-type': 'text/html' }, body: Buffer.from(pageWithImage()) }
        : imageResponse(request.url),
    );
    const sleep = async (): Promise<void> => undefined;

    const first = await fillAvitoPhotos(ctx.db, {
      companyId: company.id,
      pairs: [
        { brand: 'MANN', article: 'OC47' },
        { brand: 'BOSCH', article: 'W71275' },
      ],
      transport,
      providers: supplierProvider(),
      useSearchEngines: false,
      sleep,
    });
    expect(first).toMatchObject({ attempted: 2, found: 2, notFound: 0, cachedSkipped: 0, limitReached: false });
    expect(first.foundBySource['supplier:rossko']).toBe(2);

    const offline = new FakeTransport(() => {
      throw new Error('сеть не должна вызываться');
    });
    const second = await fillAvitoPhotos(ctx.db, {
      companyId: company.id,
      pairs: [
        { brand: 'MANN', article: 'OC47' },
        { brand: 'BOSCH', article: 'W71275' },
      ],
      transport: offline,
      providers: supplierProvider(),
      useSearchEngines: false,
      sleep,
    });
    expect(second).toMatchObject({ attempted: 0, cachedSkipped: 2 });
    expect(offline.calls).toHaveLength(0);
  });
});

describe('публичный endpoint: локальное фото-фолбэк', () => {
  async function insertFixture(companyId: string, userId: string) {
    const profileRows = await ctx.db
      .insert(avitoExportProfiles)
      .values({
        companyId,
        name: `Photo ${randomUUID().slice(0, 8)}`,
        format: 'ads',
        definition: { content: { photoSource: 'library', photoRightsConfirmed: true, requirePhotos: true } },
        version: 1,
        enabled: true,
        createRequestId: randomUUID(),
        createRequestHash: hex(randomUUID()),
        createdBy: userId,
      })
      .returning();
    const profile = profileRows[0]!;
    const generationRows = await ctx.db
      .insert(avitoGenerations)
      .values({
        companyId,
        profileId: profile.id,
        profileVersion: 1,
        format: 'ads',
        requestId: randomUUID(),
        requestHash: hex(randomUUID()),
        status: 'active',
        snapshot: {},
        xmlSha256: hex(randomUUID()),
        xmlSizeBytes: 100,
        guards: [],
        createdBy: userId,
        completedAt: new Date(),
        activatedAt: new Date(),
      })
      .returning();
    const generation = generationRows[0]!;
    await ctx.db
      .update(avitoExportProfiles)
      .set({ activeGenerationId: generation.id })
      .where(eq(avitoExportProfiles.id, profile.id));

    const stored = writeAvitoPhoto(companyId, png(), 'image/png');
    await ctx.db.insert(avitoPhotoSnapshots).values({
      companyId,
      profileId: profile.id,
      generationId: generation.id,
      sha256: stored.sha256,
      mime: 'image/png',
      sizeBytes: stored.bytes,
      article: 'OC47',
      brand: 'MANN',
      photoId: `cache:${stored.sha256.slice(0, 32)}`,
    });
    await ctx.db.insert(avitoPhotoCache).values({
      companyId,
      brandNorm: 'MANN',
      articleNorm: 'OC47',
      status: 'found',
      sha256: stored.sha256,
      storageKey: stored.storageKey,
      bytes: stored.bytes,
      source: 'supplier:rossko',
      sourceUrl: 'https://cdn.supplier.test/part.png',
      sourceDomain: 'cdn.supplier.test',
      trust: 'supplier',
    });

    return { profile, stored };
  }

  it('отдаёт байты локального фото с приватными заголовками, 404 для неизвестного sha', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const userRows = await ctx.db.query.users.findFirst?.();
    void userRows;
    const ownerRows = await ctx.db.execute(
      `select id from users where company_id = '${company.id}' limit 1`,
    );
    const userId = String((ownerRows[0] as { id: string }).id);
    const { profile, stored } = await insertFixture(company.id, userId);

    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/public/avito/photos/${profile.id}/${stored.sha256}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('image/jpeg');
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.rawPayload.length).toBe(stored.bytes);

    const cached = await getCachedAvitoPhotoBySha(ctx.db, company.id, stored.sha256);
    expect(cached?.bytes.length).toBe(stored.bytes);
    expect(cached?.mime).toBe('image/png');

    const missing = await ctx.app.inject({
      method: 'GET',
      url: `/api/public/avito/photos/${profile.id}/${'0'.repeat(64)}`,
    });
    expect(missing.statusCode).toBe(404);
  });
});

describe('загрузка фолбэк-фото в фотобиблиотеку', () => {
  it('найденное фото отправляется в /api/v1/photos/import, кеш без локального файла', async () => {
    const previousUrl = process.env['PHOTO_LIBRARY_URL'];
    const previousKey = process.env['PHOTO_LIBRARY_API_KEY'];
    process.env['PHOTO_LIBRARY_URL'] = 'https://photos.example.test';
    process.env['PHOTO_LIBRARY_API_KEY'] = 'synthetic-photo-key';

    try {
      await setupCompany(ctx.app);
      const company = await getCompany(ctx.db);
      const importBodies: Record<string, unknown>[] = [];
      const libraryTransport: PhotoLibraryTransport = {
        available: true,
        async request(request: PhotoTransportRequest): Promise<PhotoTransportResponse> {
          if (request.url.endsWith('/api/v1/photos/import')) {
            const body = JSON.parse(request.body ?? '{}') as Record<string, unknown>;
            importBodies.push(body);
            const bytes = Buffer.from(String(body['imageBase64'] ?? ''), 'base64');
            const sha256 = createHash('sha256').update(bytes).digest('hex');
            return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ status: 'ok', sha256 })) };
          }
          return { status: 404, headers: {}, body: Buffer.from('{}') };
        },
      };
      const supplierHttp = new FakeTransport((request) =>
        request.url.includes('/search')
          ? { status: 200, url: request.url, headers: { 'content-type': 'text/html' }, body: Buffer.from(pageWithImage()) }
          : imageResponse(request.url),
      );

      const result = await resolveAvitoPhoto(ctx.db, {
        companyId: company.id,
        brand: 'MANN',
        article: 'OC47',
        transport: supplierHttp,
        providers: supplierProvider(),
        useSearchEngines: false,
        libraryTransport,
      });

      expect(result.status).toBe('found');
      if (result.status === 'found') {
        expect(result.uploaded).toBe(true);
        expect(result.sourceDomain).toBe('cdn.supplier.test');
        expect(result.trust).toBe('supplier');
      }
      expect(importBodies).toHaveLength(1);
      expect(importBodies[0]).toMatchObject({ brand: 'MANN', article: 'OC47', sourceId: 'supplier:rossko' });

      const rows = await ctx.db
        .select()
        .from(avitoPhotoCache)
        .where(eq(avitoPhotoCache.companyId, company.id));
      expect(rows[0]).toMatchObject({ status: 'found', storageKey: null, bytes: null, sourceDomain: 'cdn.supplier.test', trust: 'supplier' });
    } finally {
      const restore = (key: string, value: string | undefined) => {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      };
      restore('PHOTO_LIBRARY_URL', previousUrl);
      restore('PHOTO_LIBRARY_API_KEY', previousKey);
    }
  });

  it('importPhotoToLibrary возвращает sha256 библиотеки и валидирует ответ', async () => {
    const previousUrl = process.env['PHOTO_LIBRARY_URL'];
    const previousKey = process.env['PHOTO_LIBRARY_API_KEY'];
    process.env['PHOTO_LIBRARY_URL'] = 'https://photos.example.test';
    process.env['PHOTO_LIBRARY_API_KEY'] = 'synthetic-photo-key';
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const transport: PhotoLibraryTransport = {
      available: true,
      async request(): Promise<PhotoTransportResponse> {
        return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ status: 'ok', sha256: hex('lib') })) };
      },
    };
    await expect(
      importPhotoToLibrary(ctx.db, company.id, transport, {
        brand: 'MANN',
        article: 'OC47',
        sourceUrl: 'https://cdn.supplier.test/part.png',
        bytes: png(),
      }),
    ).resolves.toEqual({ sha256: hex('lib') });
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore('PHOTO_LIBRARY_URL', previousUrl);
    restore('PHOTO_LIBRARY_API_KEY', previousKey);
  });
});

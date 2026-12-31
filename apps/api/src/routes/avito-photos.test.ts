import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { avitoGenerations, avitoPhotoSnapshots, priceProfiles } from '@autopartsdemo/db';
import type { PhotoFetchRequest, PhotoFetchResponse, PhotoHttpTransport, PhotoSupplierProvider } from '@autopartsdemo/integrations';

import { SECRETS_KEY_ENV } from '../lib/secrets.js';
import {
  createFakePhotoTransport,
  type PhotoTransportRequest,
  type PhotoTransportResponse,
} from '../services/photo-library/transport.js';
import { resolveAvitoPhoto } from '../services/avito-photos/index.js';
import {
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type LoggedIn,
} from '../test/helpers.js';

const fake = createFakePhotoTransport();
const ctx = useTestApp({ photoLibraryTransport: fake });
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0x00, 0x00]);
const PUBLIC_ORIGIN = 'https://crm.example.test';
const PHOTO_KEY = 'SYNTHETIC_PHOTO_KEY_10I2';
const SHA = {
  a: '1'.repeat(64),
  b: '2'.repeat(64),
  c1: '3'.repeat(64),
  c2: '4'.repeat(64),
  e: Array.from({ length: 12 }, (_value, index) => (index + 16).toString(16).padStart(64, '0')),
};
let previousKey: string | undefined;
let previousOrigin: string | undefined;

function json(value: unknown, status = 200): PhotoTransportResponse {
  return { status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(value)) };
}

function image(id: string, sourceArticle: string, sourceBrand = 'BOSCH') {
  return {
    id,
    photoId: id,
    mime: 'image/jpeg',
    size: 100,
    sourceBrand,
    sourceArticle,
    requiresReview: false,
    publishable: false,
    confidence: 'manual_confirmed',
    rightsStatus: [],
  };
}

async function bulkHandler(request: PhotoTransportRequest): Promise<PhotoTransportResponse> {
  const parsed = JSON.parse(request.body ?? '{}') as {
    items?: { brand: string; article: string }[];
  };
  const items = (parsed.items ?? []).map((identity) => {
    let images: unknown[] = [];

    if (identity.article === 'A-1') images = [image(SHA.a, 'A-1')];
    else if (identity.article === 'B-2') images = [image(SHA.b, 'B 2')];
    else if (identity.article === 'C-3') images = [image(SHA.c1, 'C 3'), image(SHA.c2, 'C--3')];
    else if (identity.article === 'E-5') {
      images = SHA.e.map((id) => image(id, 'E-5'));
    }

    return {
      brand: identity.brand,
      article: identity.article,
      status: images.length > 0 ? 'found' : 'missing',
      images,
    };
  });

  return json({ generation: 7, snapshotId: 'f'.repeat(64), items });
}

function installHandler(): void {
  fake.setHandler((request) => {
    if (request.url.includes('/api/v1/health')) return json({});
    if (request.url.includes('/api/v1/photos/bulk')) return bulkHandler(request);
    if (request.url.includes('/api/v1/images/')) {
      return { status: 200, headers: { 'content-type': 'image/jpeg' }, body: JPEG };
    }

    return json({}, 404);
  });
}

beforeEach(() => {
  previousKey = process.env[SECRETS_KEY_ENV];
  previousOrigin = process.env['AUTOPARTS_DEMO_PUBLIC_ORIGIN'];
  process.env[SECRETS_KEY_ENV] = Buffer.alloc(32, 71).toString('base64');
  process.env['AUTOPARTS_DEMO_PUBLIC_ORIGIN'] = PUBLIC_ORIGIN;
  fake.reset();
  installHandler();
});

afterEach(() => {
  if (previousKey === undefined) delete process.env[SECRETS_KEY_ENV];
  else process.env[SECRETS_KEY_ENV] = previousKey;
  if (previousOrigin === undefined) delete process.env['AUTOPARTS_DEMO_PUBLIC_ORIGIN'];
  else process.env['AUTOPARTS_DEMO_PUBLIC_ORIGIN'] = previousOrigin;
});

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

const CSV = [
  'Артикул;Бренд;Наименование;Цена;Срок;Остаток',
  'A-1;BOSCH;Фильтр;1000.00;2;5',
  'B-2;BOSCH;Колодка;500.00;3;7',
  'C-3;BOSCH;Свеча;750.00;1;3',
  'D-4;BOSCH;Ремень;400.00;4;2',
  'E-5;BOSCH;Насос;1500.00;2;6',
].join('\r\n');
const MAPPING = {
  format: 'csv',
  encoding: 'utf-8',
  delimiter: ';',
  headerRow: 1,
  article: { name: 'Артикул' },
  brand: { name: 'Бренд' },
  price: { name: 'Цена' },
  deliveryDays: { name: 'Срок' },
  quantity: { name: 'Остаток' },
} as const;

interface Setup {
  readonly logged: LoggedIn;
  readonly companyId: string;
  readonly sourceId: string;
  readonly priceProfileId: string;
}

async function setupOwner(): Promise<Setup> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);
  const security = sec(logged);
  const priceRows = await ctx.db
    .insert(priceProfiles)
    .values({
      companyId: company.id,
      name: `Avito photos ${randomUUID().slice(0, 8)}`,
      markupBp: 1_000,
      fixedKopecks: 0,
      rounding: 'none',
      active: true,
      version: 1,
    })
    .returning();
  const source = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/supplier-prices/sources',
    payload: { supplierId: 'rossko', name: `Photo source ${randomUUID().slice(0, 8)}`, kind: 'manual' },
    cookies: security.cookies,
    headers: security.headers,
  });
  const sourceId = (source.json() as { source: { id: string } }).source.id;
  const upload = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/supplier-prices/sources/${sourceId}/files`,
    payload: { fileName: 'photos.csv', contentBase64: Buffer.from(CSV).toString('base64') },
    cookies: security.cookies,
    headers: security.headers,
  });
  const fileId = (upload.json() as { file: { id: string } }).file.id;
  const version = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/supplier-prices/sources/${sourceId}/versions`,
    payload: { fileId, mapping: MAPPING },
    cookies: security.cookies,
    headers: security.headers,
  });
  const versionId = (version.json() as { version: { id: string } }).version.id;
  await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/supplier-prices/versions/${versionId}/activate`,
    cookies: security.cookies,
    headers: security.headers,
  });

  const photoSettings = await ctx.app.inject({
    method: 'PUT',
    url: '/api/v1/settings/photos',
    payload: { enabled: true, url: 'https://photos.example.test', apiKey: PHOTO_KEY },
    cookies: security.cookies,
    headers: security.headers,
  });
  expect(photoSettings.statusCode).toBe(200);

  return { logged, companyId: company.id, sourceId, priceProfileId: priceRows[0]!.id };
}

function content(overrides: Record<string, unknown> = {}) {
  return {
    category: 'Запчасти',
    goodsType: 'Автозапчасти',
    adType: 'Товар',
    condition: 'Новое',
    availability: 'В наличии',
    titleTemplate: '{brand} {article}',
    descriptionTemplate: '{brand} {article} — {price}',
    managerName: '',
    contactPhone: '',
    address: 'Москва',
    ownStockConfirmed: true,
    photoSource: 'library',
    requirePhotos: true,
    photoRightsConfirmed: true,
    ...overrides,
  };
}

function definition(setup: Setup, contentOverrides: Record<string, unknown> = {}) {
  return {
    priceProfileId: setup.priceProfileId,
    priceProfileVersion: 1,
    sources: [{ sourceId: setup.sourceId, warehouseIds: [] }],
    filters: {
      retailPriceMinKopecks: null,
      retailPriceMaxKopecks: null,
      brandsInclude: [],
      brandsExclude: [],
      minimumGuaranteedQuantity: null,
      maxSourceAgeHours: null,
    },
    dedup: { mode: 'price_stock_delivery' },
    content: content(contentOverrides),
    maxDropPercent: 100,
  };
}

function createProfile(
  logged: LoggedIn,
  payload: { name?: string; format?: 'ads' | 'stock'; baseProfileId?: string; definition: Record<string, unknown> },
) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/avito-exports/profiles',
    payload: {
      requestId: randomUUID(),
      draft: {
        name: payload.name ?? `Photos ${randomUUID().slice(0, 6)}`,
        format: payload.format ?? 'ads',
        baseProfileId: payload.baseProfileId,
        definition: payload.definition,
      },
    },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function generate(logged: LoggedIn, profileId: string, version: number) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/avito-exports/profiles/${profileId}/generations`,
    payload: { version, requestId: randomUUID() },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function activate(logged: LoggedIn, profileId: string, generationId: string) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/avito-exports/profiles/${profileId}/generations/${generationId}/activate`,
    cookies: security.cookies,
    headers: security.headers,
  });
}

describe('10I2: library photos в генерации Avito', () => {
  it('exact/variant/ambiguous/missing, requirePhotos, max10, XML Images и snapshot', async () => {
    const setup = await setupOwner();
    const created = await createProfile(setup.logged, { definition: definition(setup) });
    expect(created.statusCode).toBe(201);
    const profile = created.json() as { id: string; version: number };
    const generated = await generate(setup.logged, profile.id, profile.version);
    const generation = generated.json() as {
      id: string;
      status: string;
      report: {
        generated: number;
        photos: { withPhotos: number; photoMissing: number; photoAmbiguous: number; totalImages: number };
      };
    };
    expect(generated.statusCode).toBe(201);
    expect(generation.status).toBe('candidate');
    expect(generation.report.generated).toBe(3);
    expect(generation.report.photos).toMatchObject({
      withPhotos: 3,
      photoMissing: 1,
      photoAmbiguous: 1,
    });
    expect(generation.report.photos.totalImages).toBe(12);

    const xml = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${profile.id}/generations/${generation.id}/xml`,
      cookies: setup.logged.cookies,
    });
    expect(xml.statusCode).toBe(200);
    expect(xml.body).toContain('<Images>');
    expect(xml.body).toContain(PUBLIC_ORIGIN + '/api/public/avito/photos/' + profile.id + '/' + SHA.a);
    expect(xml.body).toContain(PUBLIC_ORIGIN + '/api/public/avito/photos/' + profile.id + '/' + SHA.b);
    expect((xml.body.match(/<Image url=/gu) ?? [])).toHaveLength(12);
    expect((xml.body.match(/<Ad>/gu) ?? [])).toHaveLength(3);
    expect(xml.body).not.toContain(SHA.c1);
    expect(xml.body).not.toContain(SHA.e[11] ?? 'never');

    const snapshots = await ctx.db
      .select()
      .from(avitoPhotoSnapshots)
      .where(eq(avitoPhotoSnapshots.generationId, generation.id));
    expect(snapshots).toHaveLength(12);
    expect(new Set(snapshots.map((row) => row.sha256)).size).toBe(12);

    expect((await activate(setup.logged, profile.id, generation.id)).statusCode).toBe(200);
    const enabled = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/avito-exports/profiles/${profile.id}/enable`,
      payload: { version: profile.version, enabled: true },
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    expect(enabled.statusCode).toBe(200);
    const enabledVersion = (enabled.json() as { version: number }).version;

    const photo = await ctx.app.inject({
      method: 'GET',
      url: `/api/public/avito/photos/${profile.id}/${SHA.a}`,
    });
    expect(photo.statusCode).toBe(200);
    expect(photo.headers['content-type']).toContain('image/jpeg');
    expect(photo.headers['cache-control']).toContain('no-store');
    expect(photo.headers['x-content-type-options']).toBe('nosniff');
    expect(photo.headers['referrer-policy']).toBe('no-referrer');
    expect(photo.rawPayload.equals(JPEG)).toBe(true);

    const head = await ctx.app.inject({
      method: 'HEAD',
      url: `/api/public/avito/photos/${profile.id}/${SHA.a}`,
    });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe('');

    expect(
      (await ctx.app.inject({ method: 'GET', url: `/api/public/avito/photos/${profile.id}/${'0'.repeat(64)}` }))
        .statusCode,
    ).toBe(404);

    // Отключение профиля закрывает публичное фото.
    const disabled = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/avito-exports/profiles/${profile.id}/enable`,
      payload: { version: enabledVersion, enabled: false },
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    expect(disabled.statusCode).toBe(200);
    expect(
      (await ctx.app.inject({ method: 'GET', url: `/api/public/avito/photos/${profile.id}/${SHA.a}` }))
        .statusCode,
    ).toBe(404);
  });

  it('photo server failure → generation failed, active XML сохранён; price/stock без Images', async () => {
    const setup = await setupOwner();
    const created = await createProfile(setup.logged, { definition: definition(setup) });
    const profile = created.json() as { id: string; version: number };
    const first = (await generate(setup.logged, profile.id, profile.version)).json() as { id: string };
    expect((await activate(setup.logged, profile.id, first.id)).statusCode).toBe(200);

    fake.setHandler((request) => {
      if (request.url.includes('/api/v1/photos/bulk')) {
        return { status: 502, headers: {}, body: Buffer.alloc(0) };
      }

      return json({});
    });
    const failed = await generate(setup.logged, profile.id, profile.version);
    const failedBody = failed.json() as { status: string; report: { photos: { photoServerError: number } } };
    expect(failed.statusCode).toBe(201);
    expect(failedBody.status).toBe('failed');
    expect(failedBody.report.photos.photoServerError).toBe(1);

    const profileRows = await ctx.db
      .select()
      .from(avitoGenerations)
      .where(eq(avitoGenerations.profileId, profile.id));
    expect(profileRows.filter((row) => row.status === 'active')).toHaveLength(1);
    expect(profileRows.find((row) => row.status === 'active')?.id).toBe(first.id);

    const activeXml = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${profile.id}/generations/${first.id}/xml`,
      cookies: setup.logged.cookies,
    });
    expect(activeXml.body).toContain('<Images>');

    // price mode: без Images и без photo server.
    const priceProfile = await createProfile(setup.logged, {
      definition: definition(setup, { photoSource: 'price', requirePhotos: false, photoRightsConfirmed: false }),
    });
    const price = priceProfile.json() as { id: string; version: number };
    const priceGeneration = await generate(setup.logged, price.id, price.version);
    const priceBody = priceGeneration.json() as { id: string };
    const priceXml = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${price.id}/generations/${priceBody.id}/xml`,
      cookies: setup.logged.cookies,
    });
    expect(priceXml.body).not.toContain('<Images>');

    // stock: base ads + stock generation без Images.
    expect((await activate(setup.logged, price.id, priceBody.id)).statusCode).toBe(200);
    const stock = await createProfile(setup.logged, {
      baseProfileId: price.id,
      format: 'stock',
      definition: definition(setup, { photoSource: 'price', requirePhotos: false, photoRightsConfirmed: false }),
    });
    expect(stock.statusCode).toBe(201);
    const stockProfile = stock.json() as { id: string; version: number };
    const stockGeneration = await generate(setup.logged, stockProfile.id, stockProfile.version);
    expect(stockGeneration.statusCode).toBe(201);
    const stockBody = stockGeneration.json() as { id: string };
    const stockXml = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${stockProfile.id}/generations/${stockBody.id}/xml`,
      cookies: setup.logged.cookies,
    });
    expect(stockXml.body).toContain('<items');
    expect(stockXml.body).not.toContain('<Images>');
  });
});

function fallbackPng(): Buffer {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(500, 16);
  header.writeUInt32BE(500, 20);
  return Buffer.concat([header, Buffer.alloc(12_000 - header.length, 0)]);
}

class FakeFallbackHttpTransport implements PhotoHttpTransport {
  constructor(private readonly imageUrl = 'https://cdn.rossko.test/part.png') {}

  async fetch(request: PhotoFetchRequest): Promise<PhotoFetchResponse> {
    if (request.url.includes('/search')) {
      return {
        status: 200,
        url: request.url,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: Buffer.from(`<html><head><meta property="og:image" content="${this.imageUrl}"></head></html>`),
      };
    }
    return {
      status: 200,
      url: request.url,
      headers: { 'content-type': 'image/png' },
      body: fallbackPng(),
    };
  }
}

describe('10L: фото-фолбэк в генерации Авито', () => {
  it('library missing + локальный кеш → Images нашего прокси и snapshot, без сети в запросе генерации', async () => {
    const setup = await setupOwner();
    const created = await createProfile(setup.logged, { definition: definition(setup) });
    expect(created.statusCode).toBe(201);
    const profile = created.json() as { id: string; version: number };

    // Прогрев кеша «вне HTTP»: D-4 отсутствует в библиотеке, но есть на сайте поставщика.
    const providers: PhotoSupplierProvider[] = [
      {
        id: 'rossko',
        source: 'supplier:rossko',
        searchUrl: (_brand, article) => `https://www.rossko.ru/search?text=${encodeURIComponent(article)}`,
      },
    ];
    const warmed = await resolveAvitoPhoto(ctx.db, {
      companyId: setup.companyId,
      brand: 'BOSCH',
      article: 'D-4',
      transport: new FakeFallbackHttpTransport(),
      providers,
      useSearchEngines: false,
    });
    expect(warmed.status).toBe('found');
    if (warmed.status !== 'found') throw new Error('кеш не прогрелся');

    const generated = await generate(setup.logged, profile.id, profile.version);
    expect(generated.statusCode).toBe(201);
    const generation = generated.json() as {
      id: string;
      report: { generated: number; photos: { withPhotos: number; photoMissing: number; totalImages: number } };
    };
    expect(generation.report.generated).toBe(4);
    expect(generation.report.photos).toMatchObject({ withPhotos: 4, photoMissing: 0 });
    expect(generation.report.photos.totalImages).toBe(13);

    const xml = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${profile.id}/generations/${generation.id}/xml`,
      cookies: setup.logged.cookies,
    });
    expect(xml.statusCode).toBe(200);
    expect(xml.body).toContain(PUBLIC_ORIGIN + '/api/public/avito/photos/' + profile.id + '/' + warmed.sha256);

    const snapshots = await ctx.db
      .select()
      .from(avitoPhotoSnapshots)
      .where(eq(avitoPhotoSnapshots.generationId, generation.id));
    expect(snapshots.some((row) => row.sha256 === warmed.sha256)).toBe(true);
  });
});

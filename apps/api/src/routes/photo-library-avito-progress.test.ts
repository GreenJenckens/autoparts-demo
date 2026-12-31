import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

import {
  avitoExportProfiles,
  avitoGenerations,
  avitoPhotoCache,
  priceImportVersions,
  priceImportedOffers,
  supplierPriceSources,
} from '@autopartsdemo/db';

import { getAvitoPhotoProgress } from '../services/avito-photos/progress.js';
import { writeAvitoPhoto, AVITO_PHOTOS_ROOT } from '../services/avito-photos/storage.js';
import {
  createStaffUser,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type LoggedIn,
} from '../test/helpers.js';

const ctx = useTestApp();
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

async function setupOwner(): Promise<{ logged: LoggedIn; companyId: string; userId: string }> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);

  return { logged, companyId: company.id, userId: logged.user.id };
}

interface SeedResult {
  readonly companyId: string;
  readonly logged: LoggedIn;
  readonly storageKey: string;
  readonly sourceUrl: string;
  readonly sha: string;
}

async function seedProgress(): Promise<SeedResult> {
  const { logged, companyId, userId } = await setupOwner();
  const [source] = await ctx.db
    .insert(supplierPriceSources)
    .values({
      companyId,
      supplierId: 'rossko',
      name: 'Прогресс фото',
      kind: 'manual',
      enabled: true,
      mapping: {},
    })
    .returning();
  if (source === undefined) throw new Error('source');
  const [version] = await ctx.db
    .insert(priceImportVersions)
    .values({
      companyId,
      sourceId: source.id,
      mapping: {},
      parserVersion: 'test',
      rowCount: 4,
      status: 'active',
      activatedAt: new Date(),
    })
    .returning();
  if (version === undefined) throw new Error('version');

  await ctx.db.insert(priceImportedOffers).values([
    { companyId, versionId: version.id, brand: 'BOSCH', article: 'A-1', priceKopecks: 1000 },
    { companyId, versionId: version.id, brand: 'MANN', article: 'W-2', priceKopecks: 2000 },
    { companyId, versionId: version.id, brand: 'BOSCH', article: 'A-3', priceKopecks: 3000 },
    { companyId, versionId: version.id, brand: 'GOOGLE', article: 'G-4', priceKopecks: 4000 },
  ]);

  const local = writeAvitoPhoto(companyId, JPEG, 'image/jpeg');
  const sourceUrl = 'https://secret-source.example/path?token=SECRET';
  const now = Date.now();
  await ctx.db.insert(avitoPhotoCache).values([
    {
      companyId,
      brandNorm: 'BOSCH',
      articleNorm: 'A-1',
      status: 'found',
      sha256: local.sha256,
      storageKey: local.storageKey,
      bytes: 10_240,
      source: 'library',
      sourceDomain: 'secret-source.example',
      sourceUrl,
      trust: 'manufacturer',
      fetchedAt: new Date(now - 4_000),
    },
    {
      companyId,
      brandNorm: 'MANN',
      articleNorm: 'W-2',
      status: 'not_found',
      fetchedAt: new Date(now - 3_000),
    },
    {
      companyId,
      brandNorm: 'BOSCH',
      articleNorm: 'A-3',
      status: 'found',
      sha256: 'b'.repeat(64),
      storageKey: `var/avito-photos/${companyId}/${'b'.repeat(64)}.jpg`,
      bytes: 20_480,
      source: 'supplier:rossko',
      sourceDomain: 'rossko.example',
      sourceUrl: 'https://rossko.example/secret',
      trust: 'supplier',
      fetchedAt: new Date(now - 2_000),
    },
    {
      companyId,
      brandNorm: 'GOOGLE',
      articleNorm: 'G-4',
      status: 'found',
      sha256: 'c'.repeat(64),
      storageKey: `var/avito-photos/${companyId}/${'c'.repeat(64)}.jpg`,
      bytes: 30_720,
      source: 'google',
      sourceDomain: 'google.example',
      sourceUrl: 'https://google.example/secret',
      trust: 'external',
      fetchedAt: new Date(now - 1_000),
    },
  ]);

  const [profile] = await ctx.db
    .insert(avitoExportProfiles)
    .values({
      companyId,
      name: 'Ads progress',
      format: 'ads',
      definition: {},
      enabled: true,
      createRequestId: randomUUID(),
      createRequestHash: 'a'.repeat(64),
      createdBy: userId,
    })
    .returning();
  if (profile === undefined) throw new Error('profile');
  await ctx.db.insert(avitoGenerations).values({
    companyId,
    profileId: profile.id,
    profileVersion: 1,
    format: 'ads',
    requestId: randomUUID(),
    requestHash: 'b'.repeat(64),
    status: 'active',
    snapshot: {},
    report: { generated: 5, photos: { withPhotos: 3, photoMissing: 2 } },
    guards: [],
    completedAt: new Date('2026-11-16T01:00:00Z'),
    createdBy: userId,
  });
  await ctx.db
    .update(avitoExportProfiles)
    .set({ activeGenerationId: (await ctx.db.select().from(avitoGenerations))[0]?.id })
    .where(eq(avitoExportProfiles.id, profile.id));

  return { companyId, logged, storageKey: local.storageKey, sourceUrl, sha: local.sha256 };
}

describe('GET /api/v1/photo-library/avito-progress', () => {
  it('counts/coverage/bySource/recent/feed, без storage_key/source_url', async () => {
    const { logged, storageKey, sourceUrl, sha, companyId } = await seedProgress();
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/photo-library/avito-progress',
      cookies: logged.cookies,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      totalPairs: number;
      found: number;
      notFound: number;
      missing: number;
      coveragePercent: number;
      bySource: Record<string, number>;
      lastFetchedAt: string | null;
      lastActivityAt: string | null;
      recent: Array<{ brand: string; article: string; thumbUrl: string; sha256: string }>;
      feed: { adsCount: number; photosCount: number; photoMissing: number; generatedAt: string } | null;
    };
    expect(body).toMatchObject({
      totalPairs: 4,
      found: 3,
      notFound: 1,
      missing: 0,
      coveragePercent: 75,
      bySource: { library: 1, supplier: 1, google: 1, yandex: 0 },
      feed: { adsCount: 5, photosCount: 3, photoMissing: 2, generatedAt: '2026-11-16T01:00:00.000Z' },
    });
    expect(body.lastFetchedAt).not.toBeNull();
    expect(body.lastActivityAt).toBe(body.lastFetchedAt);
    expect(body.recent).toHaveLength(3);
    expect(body.recent[0]?.sha256).toBe('c'.repeat(64));
    expect(body.recent.every((row) => row.thumbUrl.startsWith('/api/v1/photo-library/avito-photos/'))).toBe(true);
    expect(response.body).not.toContain(storageKey);
    expect(response.body).not.toContain(sourceUrl);
    expect(response.body).not.toContain('secret-source');
    expect(response.body).not.toContain('SECRET');

    const photo = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/photo-library/avito-photos/${sha}`,
      cookies: logged.cookies,
    });
    expect(photo.statusCode).toBe(200);
    expect(photo.headers['content-type']).toContain('image/jpeg');
    expect(photo.headers['cache-control']).toBe('no-store, max-age=0');
    expect(photo.rawPayload.equals(JPEG)).toBe(true);

    // Изоляция компании: тот же service с чужим companyId не видит данные.
    const isolated = await getAvitoPhotoProgress(ctx.db, randomUUID());
    expect(isolated).toMatchObject({ totalPairs: 0, found: 0, feed: null, recent: [] });
    void companyId;
    rmSync(join(AVITO_PHOTOS_ROOT, companyId), { recursive: true, force: true });
  });

  it('пусто → честные нули и feed=null', async () => {
    const { logged } = await setupOwner();
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/photo-library/avito-progress',
      cookies: logged.cookies,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      totalPairs: 0,
      found: 0,
      notFound: 0,
      missing: 0,
      coveragePercent: 0,
      bySource: { library: 0, supplier: 0, google: 0, yandex: 0 },
      lastFetchedAt: null,
      lastActivityAt: null,
      recent: [],
      feed: null,
    });
  });

  it('accountant без catalog:read → 403', async () => {
    const { companyId } = await setupOwner();
    await createStaffUser(ctx.db, companyId, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/photo-library/avito-progress',
      cookies: accountant.cookies,
    });
    expect(response.statusCode).toBe(403);
    void requestSecurity;
  });
});

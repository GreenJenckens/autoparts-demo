import { rmSync } from 'node:fs';
import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { auditLog, fapiCache, fapiPhotoCache } from '@autopartsdemo/db';
import type { FapiClient, FapiImageResult } from '@autopartsdemo/integrations';

import { FAPI_PHOTOS_ROOT, readFapiPhoto } from '../services/fapi-photo/storage.js';
import { createFakeFapi } from '../test/fakes.js';
import {
  createTestApp,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestDatabase,
  type LoggedIn,
} from '../test/helpers.js';

const database = useTestDatabase();
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const companiesToClean: string[] = [];
const appsToClose: FastifyInstance[] = [];

afterEach(async () => {
  for (const app of appsToClose.splice(0)) await app.close();
  for (const companyId of companiesToClean.splice(0)) {
    rmSync(join(FAPI_PHOTOS_ROOT, companyId), { recursive: true, force: true });
  }
});

async function bootstrap(imageResult: FapiImageResult): Promise<{
  app: FastifyInstance;
  logged: LoggedIn;
  companyId: string;
  imageCalls: () => number;
}> {
  let calls = 0;
  const base = createFakeFapi({ imageResult });
  const fapi: FapiClient = {
    ...base,
    fetchImage: async (input) => {
      calls += 1;

      return base.fetchImage(input);
    },
  };
  const app = await createTestApp(database.db, { fapi });
  appsToClose.push(app);
  await setupCompany(app);
  const company = await getCompany(database.db);
  companiesToClean.push(company.id);
  const logged = await login(app);

  return { app, logged, companyId: company.id, imageCalls: () => calls };
}

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

async function seedFapiManufacturer(companyId: string, article = 'PHOTO-1'): Promise<void> {
  const now = new Date();
  await database.db.insert(fapiCache).values({
    companyId,
    articleKey: article,
    brand: 'BOSCH',
    payload: {
      sourceProducts: [],
      analogs: [
        {
          brand: 'BOSCH',
          articleOriginal: article,
          articleNormalized: article,
          name: 'Фото-деталь',
          isOriginal: false,
          manufacturerDbi: '55501',
        },
      ],
    },
    creditsSpent: 1,
    fetchedAt: now,
    expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1_000),
  });
}

function postPhoto(app: FastifyInstance, logged: LoggedIn, body: Record<string, unknown>) {
  const security = sec(logged);

  return app.inject({
    method: 'POST',
    url: '/api/v1/catalog/fapi/photos',
    payload: body,
    cookies: security.cookies,
    headers: security.headers,
  });
}

describe('FAPI photo: cache/paid request/GET proxy', () => {
  it('cache miss с confirm → платный запрос один раз; повтор и GET из кеша; audit', async () => {
    const { app, logged, companyId, imageCalls } = await bootstrap({
      status: 'ok',
      bytes: JPEG,
      contentType: 'image/jpeg',
      creditsSpent: 50,
    });
    await seedFapiManufacturer(companyId);

    const missing = await app.inject({
      method: 'GET',
      url: '/api/v1/catalog/fapi/photos/BOSCH/PHOTO-1',
      cookies: logged.cookies,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ status: 'not_fetched' });

    const noConfirm = await postPhoto(app, logged, {
      brand: 'BOSCH',
      article: 'PHOTO-1',
      confirmCredits: false,
    });
    expect(noConfirm.statusCode).toBe(400);
    expect(imageCalls()).toBe(0);

    const requested = await postPhoto(app, logged, {
      brand: 'BOSCH',
      article: 'PHOTO-1',
      confirmCredits: true,
    });
    expect(requested.statusCode).toBe(200);
    const body = requested.json() as {
      status: string;
      url: string;
      cached: boolean;
      creditsSpent: number;
      sha256: string;
    };
    expect(body).toMatchObject({ status: 'ok', cached: false, creditsSpent: 50 });
    expect(body.url).toBe('/api/v1/catalog/fapi/photos/BOSCH/PHOTO-1');
    expect(imageCalls()).toBe(1);

    const rows = await database.db.select().from(fapiPhotoCache);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.manufacturerDbi).toBe('55501');
    expect(rows[0]?.sha256).toBe(body.sha256);
    expect(readFapiPhoto(rows[0]?.storageKey ?? '')?.equals(JPEG)).toBe(true);

    const repeated = await postPhoto(app, logged, {
      brand: 'BOSCH',
      article: 'PHOTO-1',
      confirmCredits: true,
    });
    expect(repeated.statusCode).toBe(200);
    expect((repeated.json() as { cached: boolean; creditsSpent: number })).toMatchObject({
      cached: true,
      creditsSpent: 0,
    });
    expect(imageCalls()).toBe(1);

    const image = await app.inject({
      method: 'GET',
      url: '/api/v1/catalog/fapi/photos/BOSCH/PHOTO-1',
      cookies: logged.cookies,
    });
    expect(image.statusCode).toBe(200);
    expect(image.headers['content-type']).toContain('image/jpeg');
    expect(image.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(image.headers['x-content-type-options']).toBe('nosniff');
    expect(image.rawPayload.equals(JPEG)).toBe(true);

    const audits = await database.db.select().from(auditLog);
    expect(audits.some((row) => row.action === 'fapi.photo_requested')).toBe(true);
    expect(audits.some((row) => row.action === 'fapi.photo_served')).toBe(true);
    expect(JSON.stringify(audits)).not.toContain('test-key');
  });

  it.each([
    [
      {
        status: 'payment_required',
        reason: 'нет кредитов',
        creditsSpent: 0,
        billableOutcomeUnknown: false,
      } as FapiImageResult,
      402,
    ],
    [
      { status: 'not_found', reason: 'нет фото', creditsSpent: 0, billableOutcomeUnknown: false } as FapiImageResult,
      404,
    ],
    [
      {
        status: 'blocked_external',
        reason: 'нет ключа',
        creditsSpent: 0,
        billableOutcomeUnknown: false,
      } as FapiImageResult,
      503,
    ],
  ])('imageList %# → HTTP %s без кеша', async (imageResult, expected) => {
    const { app, logged, companyId } = await bootstrap(imageResult);
    await seedFapiManufacturer(companyId);
    const result = await postPhoto(app, logged, {
      brand: 'BOSCH',
      article: 'PHOTO-1',
      confirmCredits: true,
    });
    expect(result.statusCode).toBe(expected);
    expect(await database.db.select().from(fapiPhotoCache)).toHaveLength(0);
  });

  it('без mfi в уже оплаченном analogList → 409, платный analogList не вызывается', async () => {
    const { app, logged } = await bootstrap({
      status: 'ok',
      bytes: JPEG,
      contentType: 'image/jpeg',
      creditsSpent: 50,
    });
    const noMfi = await postPhoto(app, logged, {
      brand: 'UNKNOWN',
      article: 'NO-DBI',
      confirmCredits: true,
    });
    expect(noMfi.statusCode).toBe(409);
    expect((noMfi.json() as { error: { code: string } }).error.code).toBe('FAPI_MANUFACTURER_UNKNOWN');
  });
});

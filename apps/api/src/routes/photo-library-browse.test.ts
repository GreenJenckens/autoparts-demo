import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Тестовая БД удалённая (SSH tunnel), операции медленнее локальных.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { SECRETS_KEY_ENV } from '../lib/secrets.js';
import {
  createFakePhotoTransport,
  type PhotoTransportRequest,
  type PhotoTransportResponse,
} from '../services/photo-library/transport.js';
import {
  createStaffUser,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
  type LoggedIn,
} from '../test/helpers.js';

const fake = createFakePhotoTransport();
const ctx = useTestApp({ photoLibraryTransport: fake });
const VALID_KEY = Buffer.alloc(32, 81).toString('base64');
const PHOTO_KEY = 'SYNTHETIC_BROWSE_PHOTO_KEY';
const SHA = 'a'.repeat(64);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0x00, 0x00]);
const PRIVATE_URL = 'http://10.42.0.11:8091';
let previousKey: string | undefined;
let previousFlag: string | undefined;

function json(value: unknown, status = 200): PhotoTransportResponse {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(value)),
  };
}

function browsePayload(): unknown {
  return {
    items: [
      {
        sha256: SHA,
        brand: 'RUSH',
        article: 'RU-H403',
        confidence: 'published_catalogue_number',
        rightsStatus: ['unverified'],
        sourceIds: ['rf-rta-mcp-images-rush'],
        occurrences: 2,
        factoryOEVerified: false,
        size: 123_456,
        mime: 'image/jpeg',
        width: 1500,
        height: 1000,
        createdAt: '2026-10-20T20:02:08+00:00',
        thumbUrl: `/api/v1/thumbs/${SHA}?w=320`,
      },
    ],
    total: 1,
    nextCursor: null,
    tookMs: 12,
  };
}

function installHandler(): void {
  fake.setHandler((request: PhotoTransportRequest) => {
    if (request.url.includes('/api/v1/health')) return json({});
    if (request.url.includes('/api/v1/library/photos')) return json(browsePayload());
    if (request.url.includes('/api/v1/library/stats')) {
      return json({
        objects: 457_498,
        occurrences: 1_056_451,
        brands: 123,
        articles: 456,
        sources: 7,
        rights: { unverified: 100 },
        updatedAt: '2026-11-09T04:00:00+00:00',
      });
    }
    if (request.url.includes('/api/v1/library/brands')) {
      return json({ items: [{ brand: 'RUSH', photos: 10 }], total: 1 });
    }
    if (request.url.includes('/api/v1/library/articles')) {
      return json({ items: [{ article: 'RU-H403', brand: 'RUSH', photos: 1 }], total: 1 });
    }
    if (request.url.includes('/api/v1/thumbs/')) {
      return { status: 200, headers: { 'content-type': 'image/jpeg' }, body: JPEG };
    }

    return json({}, 404);
  });
}

beforeEach(() => {
  previousKey = process.env[SECRETS_KEY_ENV];
  previousFlag = process.env['PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN'];
  process.env[SECRETS_KEY_ENV] = VALID_KEY;
  delete process.env['PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN'];
  fake.reset();
  installHandler();
});

afterEach(() => {
  if (previousKey === undefined) delete process.env[SECRETS_KEY_ENV];
  else process.env[SECRETS_KEY_ENV] = previousKey;
  if (previousFlag === undefined) delete process.env['PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN'];
  else process.env['PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN'] = previousFlag;
});

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

async function setupOwner() {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);

  return { logged, companyId: company.id };
}

function putSettings(logged: LoggedIn, payload: Record<string, unknown>) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'PUT',
    url: '/api/v1/settings/photos',
    payload,
    cookies: security.cookies,
    headers: security.headers,
  });
}

async function configurePrivate(logged: LoggedIn): Promise<void> {
  process.env['PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN'] = '1';
  const response = await putSettings(logged, {
    enabled: true,
    url: PRIVATE_URL,
    apiKey: PHOTO_KEY,
  });
  expect(response.statusCode).toBe(200);
}

function browse(logged: LoggedIn, query = '?q=RUSH&brand=RUSH&limit=1&sort=brand') {
  return ctx.app.inject({
    method: 'GET',
    url: `/api/v1/catalog/photos/library${query}`,
    cookies: logged.cookies,
  });
}

function thumb(logged: LoggedIn, query = '?w=320') {
  return ctx.app.inject({
    method: 'GET',
    url: `/api/v1/catalog/photos/${SHA}/thumb${query}`,
    cookies: logged.cookies,
  });
}

describe('T3 private origin + settings DTO', () => {
  it('по умолчанию strict HTTPS: private http URL отклоняется, allowPrivateOrigin=false', async () => {
    const { logged } = await setupOwner();

    const defaults = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/settings/photos',
      cookies: logged.cookies,
    });
    expect(defaults.statusCode).toBe(200);
    expect((defaults.json() as { settings: unknown }).settings).toMatchObject({
      allowPrivateOrigin: false,
    });
    expect((await putSettings(logged, { enabled: true, url: PRIVATE_URL })).statusCode).toBe(400);

    const check = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/photos/check',
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(check.json()).toMatchObject({ allowPrivateOrigin: false });
  });

  it('PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN=1: private http принимается, DTO true, invalid всё ещё 400', async () => {
    const { logged } = await setupOwner();
    process.env['PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN'] = '1';

    const configured = await putSettings(logged, {
      enabled: true,
      url: PRIVATE_URL,
      apiKey: PHOTO_KEY,
    });
    expect(configured.statusCode).toBe(200);
    expect(configured.body).not.toContain(PHOTO_KEY);
    expect((configured.json() as { settings: unknown }).settings).toMatchObject({
      enabled: true,
      url: PRIVATE_URL,
      allowPrivateOrigin: true,
      secretConfigured: true,
    });

    for (const bad of [
      'http://evil.example.com:8091',
      'http://10.42.0.22:8091/path',
      'http://10.42.0.22:8091?x=1',
      'http://demo-user:fixture-only@example.test:8091',
      'http://10.42.0.22:99999',
    ]) {
      expect((await putSettings(logged, { enabled: true, url: bad })).statusCode).toBe(400);
    }

    const check = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/photos/check',
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(check.json()).toMatchObject({ status: 'connected', allowPrivateOrigin: true });
  });
});

describe('T3 library proxy routes', () => {
  it('browse/stats/brands/articles: валидация, RBAC и проксирование', async () => {
    const { logged, companyId } = await setupOwner();
    await configurePrivate(logged);

    const response = await browse(logged);
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      items: Array<{ sha256: string; thumbUrl: string }>;
      total: number;
      nextCursor: string | null;
      tookMs: number;
    };
    expect(body.items[0]).toMatchObject({ sha256: SHA, thumbUrl: `/api/v1/thumbs/${SHA}?w=320` });
    expect(body).toMatchObject({ total: 1, nextCursor: null, tookMs: 12 });
    const call = fake.calls.find((entry) => entry.url.includes('/api/v1/library/photos'));
    expect(call?.url).toContain('q=RUSH');
    expect(call?.url).toContain('sort=brand');
    expect(call?.headers.authorization).toBe(`Bearer ${PHOTO_KEY}`);

    const stats = await ctx.app.inject({ method: 'GET', url: '/api/v1/catalog/photos/library/stats', cookies: logged.cookies });
    expect(stats.statusCode).toBe(200);
    expect(stats.json()).toMatchObject({ objects: 457_498, rights: { unverified: 100 } });
    const brands = await ctx.app.inject({ method: 'GET', url: '/api/v1/catalog/photos/library/brands?q=RUSH', cookies: logged.cookies });
    expect(brands.json()).toMatchObject({ items: [{ brand: 'RUSH', photos: 10 }] });
    const articles = await ctx.app.inject({ method: 'GET', url: '/api/v1/catalog/photos/library/articles?brand=RUSH', cookies: logged.cookies });
    expect(articles.json()).toMatchObject({ items: [{ article: 'RU-H403', brand: 'RUSH', photos: 1 }] });

    await createStaffUser(ctx.db, companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    await createStaffUser(ctx.db, companyId, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    expect((await browse(manager)).statusCode).toBe(200);
    expect((await browse(accountant)).statusCode).toBe(403);

    for (const bad of [
      `?q=${'x'.repeat(121)}`,
      '?limit=101',
      '?sort=old',
      '?q=RUSH&limit=0',
    ]) {
      expect((await browse(logged, bad)).statusCode).toBe(400);
    }
  });

  it('ошибки upstream и malformed response: 502/503 без утечки ключа', async () => {
    const { logged } = await setupOwner();
    await configurePrivate(logged);

    fake.setHandler((request) => {
      if (request.url.includes('/api/v1/library/photos')) {
        return json({ items: [{ sha256: 'zz' }], total: 1, nextCursor: null, tookMs: 1 });
      }

      return json({});
    });
    const malformed = await browse(logged);
    expect(malformed.statusCode).toBe(502);
    expect(malformed.body).not.toContain(PHOTO_KEY);

    fake.setHandler(() => ({ status: 503, headers: {}, body: Buffer.alloc(0) }));
    const busy = await browse(logged);
    expect(busy.statusCode).toBe(503);
    expect((busy.json() as ErrorBody).error.code).toBe('PHOTO_UPSTREAM_BUSY');

    fake.setHandler(() => ({ status: 400, headers: {}, body: Buffer.alloc(0) }));
    expect((await browse(logged)).statusCode).toBe(400);
  });

  it('thumb: JPEG + private headers, сессия, invalid w/404 upstream', async () => {
    const { logged, companyId } = await setupOwner();
    await configurePrivate(logged);

    const response = await thumb(logged);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('image/jpeg');
    expect(response.headers['cache-control']).toBe('private, max-age=3600');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toContain('sandbox');
    expect(response.rawPayload.equals(JPEG)).toBe(true);

    await createStaffUser(ctx.db, companyId, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    expect((await thumb(accountant)).statusCode).toBe(200);
    expect((await thumb(logged, '?w=32')).statusCode).toBe(400);
    expect((await thumb(logged, '?w=641')).statusCode).toBe(400);

    fake.setHandler(() => ({ status: 404, headers: {}, body: Buffer.alloc(0) }));
    expect((await thumb(logged)).statusCode).toBe(404);

    fake.setHandler(() => ({ status: 200, headers: { 'content-type': 'image/jpeg' }, body: Buffer.from('not-a-jpeg') }));
    expect((await thumb(logged)).statusCode).toBe(502);
  });
});

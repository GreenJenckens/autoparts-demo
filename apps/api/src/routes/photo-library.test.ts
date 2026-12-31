import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

import { integrationSecrets } from '@autopartsdemo/db';

import { SECRETS_KEY_ENV } from '../lib/secrets.js';
import {
  assertPhotoByteLimit,
  lookupPhotoMetadataBulk,
  MAX_PHOTO_BYTES,
} from '../services/photo-library/client.js';
import {
  createFakePhotoTransport,
  type PhotoTransportRequest,
  type PhotoTransportResponse,
} from '../services/photo-library/transport.js';
import {
  createStaffUser,
  createTestApp,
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
const VALID_KEY = Buffer.alloc(32, 61).toString('base64');
const PHOTO_KEY = 'SYNTHETIC_PHOTO_KEY_DO_NOT_LOG';
const PHOTO_ID = 'a'.repeat(64);
const PHOTO_ID_2 = 'b'.repeat(64);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0x00, 0x00]);
const ORIGIN = 'https://photos.example.test';
let previousSecretsKey: string | undefined;

function jsonResponse(value: unknown, status = 200): PhotoTransportResponse {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: Buffer.from(JSON.stringify(value)),
  };
}

function searchPayload(url: URL): Record<string, unknown> {
  const article = url.searchParams.get('article') ?? '';
  const brand = url.searchParams.get('brand');
  const limit = Number(url.searchParams.get('limit') ?? '100');
  const cursor = url.searchParams.get('cursor');
  const items =
    cursor === null && limit >= 2
      ? [
          {
            id: PHOTO_ID,
            photoId: PHOTO_ID_2,
            brand,
            article,
            mime: 'image/jpeg',
            size: 1_234,
            width: 640,
            height: 480,
            confidence: 'manual_confirmed',
            requiresReview: false,
            factoryOEVerified: true,
            sourceIds: ['src1'],
            occurrences: 1,
            rightsStatus: [],
            publishable: false,
          },
        ]
      : [
          {
            id: PHOTO_ID,
            photoId: PHOTO_ID_2,
            brand,
            article,
            mime: 'image/jpeg',
            size: 1_234,
            width: 640,
            height: 480,
            confidence: 'manual_confirmed',
            requiresReview: false,
            factoryOEVerified: true,
            sourceIds: ['src1'],
            occurrences: 1,
            rightsStatus: [],
            publishable: false,
          },
        ];

  return {
    items,
    nextCursor: cursor === null && limit >= 2 ? 'next-1' : null,
    total: items.length,
    article,
    brand: brand ?? null,
    matchMode: 'exact',
    ambiguous: false,
    articleVariants: [],
    includeCandidates: false,
  };
}

function installDefaultHandler(): void {
  fake.setHandler((request: PhotoTransportRequest) => {
    if (request.url.includes('/api/v1/health')) return jsonResponse({});
    if (request.url.includes('/api/v1/images/')) {
      return { status: 200, headers: { 'content-type': 'image/jpeg' }, body: JPEG };
    }
    if (request.url.includes('/api/v1/photos/bulk')) {
      const parsed = JSON.parse(request.body ?? '{}') as { items?: unknown[] };
      const count = Array.isArray(parsed.items) ? parsed.items.length : 0;

      return jsonResponse({
        items: Array.from({ length: count }, () => ({ status: 'found' })),
        partial: false,
      });
    }
    if (request.url.includes('/api/v1/photos')) {
      return jsonResponse(searchPayload(new URL(request.url)));
    }

    return jsonResponse({}, 404);
  });
}

beforeEach(() => {
  previousSecretsKey = process.env[SECRETS_KEY_ENV];
  process.env[SECRETS_KEY_ENV] = VALID_KEY;
  delete process.env['PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN'];
  fake.reset();
  installDefaultHandler();
});

afterEach(() => {
  if (previousSecretsKey === undefined) delete process.env[SECRETS_KEY_ENV];
  else process.env[SECRETS_KEY_ENV] = previousSecretsKey;
  delete process.env.PHOTO_LIBRARY_URL;
  delete process.env.PHOTO_LIBRARY_API_KEY;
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

async function configure(logged: LoggedIn): Promise<void> {
  const response = await putSettings(logged, {
    enabled: true,
    url: ORIGIN,
    apiKey: PHOTO_KEY,
  });
  expect(response.statusCode).toBe(200);
}

function search(logged: LoggedIn, query = 'article=00%2FA-01&brand=BRAND&limit=2') {
  return ctx.app.inject({
    method: 'GET',
    url: `/api/v1/catalog/photos?${query}`,
    cookies: logged.cookies,
  });
}

function image(logged: LoggedIn, sha = PHOTO_ID) {
  return ctx.app.inject({
    method: 'GET',
    url: `/api/v1/catalog/photos/${sha}`,
    cookies: logged.cookies,
  });
}

describe('10I1 settings: URL validation, write-only key, RBAC/CSRF', () => {
  it('defaults, строгий URL, ключ только write-only и secretConfigured', async () => {
    const { logged, companyId } = await setupOwner();

    const initial = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/settings/photos',
      cookies: logged.cookies,
    });
    expect(initial.statusCode).toBe(200);
    expect((initial.json() as { settings: unknown }).settings).toMatchObject({
      enabled: false,
      url: null,
      secretConfigured: false,
      lastCheckStatus: 'not_checked',
    });

    for (const url of [
      'http://photos.example.test',
      'https://127.0.0.1',
      'https://photos.example.test:8443',
      'https://photos.example.test/path',
      'https://demo-user:fixture-only@photos.example.test',
      'https://localhost',
    ]) {
      expect((await putSettings(logged, { enabled: true, url })).statusCode).toBe(400);
    }
    expect((await putSettings(logged, { enabled: true, url: null })).statusCode).toBe(400);

    const withoutKey = await putSettings(logged, { enabled: true, url: ORIGIN });
    expect(withoutKey.statusCode).toBe(200);
    expect((withoutKey.json() as { settings: { secretConfigured: boolean } }).settings.secretConfigured).toBe(false);

    delete process.env[SECRETS_KEY_ENV];
    const noKeyEnv = await putSettings(logged, { enabled: true, url: ORIGIN, apiKey: PHOTO_KEY });
    expect(noKeyEnv.statusCode).toBe(503);
    process.env[SECRETS_KEY_ENV] = VALID_KEY;

    const configured = await putSettings(logged, { enabled: true, url: ORIGIN, apiKey: PHOTO_KEY });
    expect(configured.statusCode).toBe(200);
    expect(configured.body).not.toContain(PHOTO_KEY);
    const configuredBody = configured.json() as {
      settings: { secretConfigured: boolean; url: string; enabled: boolean };
    };
    expect(configuredBody.settings).toMatchObject({
      enabled: true,
      url: ORIGIN,
      secretConfigured: true,
    });

    const secrets = await ctx.db
      .select()
      .from(integrationSecrets)
      .where(eq(integrationSecrets.kind, 'photo'));
    expect(secrets).toHaveLength(1);
    expect(secrets[0]?.ciphertext).not.toContain(PHOTO_KEY);

    const fetched = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/settings/photos',
      cookies: logged.cookies,
    });
    expect(fetched.body).not.toContain(PHOTO_KEY);

    await createStaffUser(ctx.db, companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    expect((await putSettings(manager, { enabled: true, url: ORIGIN })).statusCode).toBe(403);

    const noCsrf = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/photos',
      payload: { enabled: true, url: ORIGIN },
      cookies: logged.cookies,
    });
    expect(noCsrf.statusCode).toBe(403);
  });
});

describe('10I1 catalog search/image proxy (fake transport)', () => {
  it('search нормализует, публикует publishable=false, RBAC и ошибки upstream', async () => {
    const { logged, companyId } = await setupOwner();
    await configure(logged);

    const response = await search(logged);
    const body = response.json() as {
      items: Array<{ id: string; url: string; publishable: boolean; mime: string }>;
      nextCursor: string | null;
      total: number;
      matchMode: string;
      ambiguous: boolean;
      article: string;
      brand: string;
      includeCandidates: false;
    };
    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      nextCursor: 'next-1',
      total: 1,
      matchMode: 'exact',
      ambiguous: false,
      article: '00/A-01',
      brand: 'BRAND',
      includeCandidates: false,
    });
    expect(body.items[0]).toMatchObject({
      id: PHOTO_ID,
      url: `/api/catalog/photos/${PHOTO_ID}`,
      publishable: false,
      mime: 'image/jpeg',
    });
    const firstCall = fake.calls[0];
    expect(firstCall?.url).toContain('/api/v1/photos?');
    expect(firstCall?.headers.authorization).toBe(`Bearer ${PHOTO_KEY}`);

    const nextPage = await search(logged, 'article=00%2FA-01&brand=BRAND&limit=2&cursor=c2');
    expect((nextPage.json() as { nextCursor: string | null }).nextCursor).toBeNull();
    expect(fake.calls.at(-1)?.url).toContain('cursor=c2');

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
    expect((await search(manager)).statusCode).toBe(200);
    expect((await search(accountant)).statusCode).toBe(403);

    expect((await search(logged, 'article=')).statusCode).toBe(400);
    expect((await search(logged, 'article=A&cursor=bad cursor')).statusCode).toBe(400);

    fake.setHandler((request) => {
      if (request.url.includes('/api/v1/photos')) {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify({ items: [] })),
        };
      }

      return jsonResponse({});
    });
    expect((await search(logged)).statusCode).toBe(502);

    fake.setHandler(() => ({ status: 400, headers: {}, body: Buffer.alloc(0) }));
    expect((await search(logged)).statusCode).toBe(400);

    fake.setHandler(() => ({ status: 429, headers: {}, body: Buffer.alloc(0) }));
    expect((await search(logged)).statusCode).toBe(503);

    fake.setHandler(() => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ items: [], key: PHOTO_KEY })),
    }));
    expect((await search(logged)).statusCode).toBe(502);
    expect((await search(logged)).body).not.toContain(PHOTO_KEY);
  });

  it('image proxy: signature JPEG, приватные headers, ошибки и лимит', async () => {
    const { logged, companyId } = await setupOwner();
    await configure(logged);

    const response = await image(logged);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('image/jpeg');
    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers['vary']).toBe('Cookie');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(Number(response.headers['content-length'])).toBe(JPEG.length);

    expect((await image(logged, 'not-hex')).statusCode).toBe(404);

    fake.setHandler(() => ({
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
      body: Buffer.from('not-an-image'),
    }));
    expect((await image(logged)).statusCode).toBe(502);

    fake.setHandler(() => ({ status: 404, headers: {}, body: Buffer.alloc(0) }));
    expect((await image(logged)).statusCode).toBe(404);

    await createStaffUser(ctx.db, companyId, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    fake.setHandler(() => ({ status: 200, headers: { 'content-type': 'image/jpeg' }, body: JPEG }));
    expect((await image(accountant)).statusCode).toBe(200);

    expect(() => assertPhotoByteLimit(MAX_PHOTO_BYTES + 1)).toThrow();
    expect(() => assertPhotoByteLimit(0)).toThrow();
  });

  it('bulk metadata: POST body, батч ≤500, ответ валидируется', async () => {
    const { companyId } = await setupOwner();
    const logged = await login(ctx.app);
    await configure(logged);

    const result = await lookupPhotoMetadataBulk(ctx.db, companyId, fake, {
      items: [{ article: ' A-1 ', brand: 'BOSCH' }, { article: 'A-2', brand: 'MANN' }],
      generation: 'gen-1',
    });
    expect(result.partial).toBe(false);
    expect(result.items).toHaveLength(2);
    expect(result.items[0]?.status).toBe('found');
    const call = fake.calls.find((entry) => entry.url.endsWith('/api/v1/photos/bulk'));
    expect(call?.method).toBe('POST');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      items: [{ article: 'A-1', brand: 'BOSCH' }, { article: 'A-2', brand: 'MANN' }],
      generation: 'gen-1',
    });

    await expect(
      lookupPhotoMetadataBulk(ctx.db, companyId, fake, { items: [] }),
    ).rejects.toThrow();
  });

  it('blocked без конфигурации: 503/blocked_external, transport не вызывается', async () => {
    const { logged } = await setupOwner();
    const realApp = await createTestApp(ctx.db);
    const realLogged = await login(realApp);
    const security = requestSecurity(realLogged.cookies);

    try {
      const searchBlocked = await realApp.inject({
        method: 'GET',
        url: '/api/v1/catalog/photos?article=A-1',
        cookies: security.cookies,
      });
      expect(searchBlocked.statusCode).toBe(503);
      expect((searchBlocked.json() as ErrorBody).error.code).toBe('PHOTO_LIBRARY_NOT_CONFIGURED');

      const imageBlocked = await realApp.inject({
        method: 'GET',
        url: `/api/v1/catalog/photos/${PHOTO_ID}`,
        cookies: security.cookies,
      });
      expect(imageBlocked.statusCode).toBe(503);

      const check = await realApp.inject({
        method: 'POST',
        url: '/api/v1/settings/photos/check',
        cookies: security.cookies,
        headers: requestSecurity(realLogged.cookies).headers,
      });
      expect(check.statusCode).toBe(200);
      expect(check.json()).toMatchObject({ status: 'blocked_external' });
      expect(fake.calls).toHaveLength(0);
      void logged;
    } finally {
      await realApp.close();
    }
  });

  it('check: fake health connected/error; без ключа — blocked', async () => {
    const { logged } = await setupOwner();
    await configure(logged);

    const connected = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/photos/check',
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(connected.statusCode).toBe(200);
    expect(connected.json()).toMatchObject({ status: 'connected' });

    fake.setHandler(() => ({ status: 503, headers: {}, body: Buffer.alloc(0) }));
    const failed = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/photos/check',
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(failed.json()).toMatchObject({ status: 'error' });

    const del = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/settings/photos/secret',
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(del.statusCode).toBe(204);
    const blocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/photos/check',
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(blocked.json()).toMatchObject({ status: 'blocked_external' });
  });
});

function lookup(logged: LoggedIn, query = 'article=00%2FA-01&brand=BRAND&limit=2') {
  return ctx.app.inject({
    method: 'GET',
    url: `/api/v1/catalog/photos/lookup?${query}`,
    cookies: logged.cookies,
  });
}

describe('10I2 procenka photo lookup (catalog:read)', () => {
  it('success: только наши относительные thumbUrl, sha, максимум limit, без внешнего URL', async () => {
    const { logged } = await setupOwner();
    await configure(logged);
    const response = await lookup(logged);
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      status: string;
      photos: Array<{ sha256: string; thumbUrl: string; width?: number; height?: number; brand?: string; article?: string }>;
    };
    expect(body.status).toBe('ok');
    expect(body.photos).toHaveLength(1);
    expect(body.photos[0]).toMatchObject({
      sha256: PHOTO_ID_2,
      thumbUrl: `/catalog/photos/${PHOTO_ID_2}/thumb?w=320`,
      width: 640,
      height: 480,
      brand: 'BRAND',
      article: '00/A-01',
    });
    expect(JSON.stringify(body)).not.toMatch(/https?:\/\//u);
    const outbound = fake.calls.filter((call) => call.url.includes('/api/v1/photos?'));
    expect(outbound).toHaveLength(1);
    expect(outbound[0]?.url).toContain('article=00%2FA-01');
    expect(outbound[0]?.url).toContain('brand=BRAND');
    expect(outbound[0]?.url).toContain('limit=2');
  })

  it('empty: библиотека отвечает без фото — status empty, не 500', async () => {
    const { logged } = await setupOwner();
    await configure(logged);
    fake.setHandler((request) => {
      if (request.url.includes('/api/v1/photos')) {
        const url = new URL(request.url);
        return jsonResponse({
          items: [],
          nextCursor: null,
          total: 0,
          article: url.searchParams.get('article'),
          brand: url.searchParams.get('brand'),
          matchMode: 'none',
          ambiguous: false,
          articleVariants: [],
          includeCandidates: false,
        });
      }
      return jsonResponse({}, 404);
    });
    const response = await lookup(logged, 'article=NOPE&limit=4');
    expect(response.statusCode).toBe(200);
    expect((response.json() as { status: string; photos: unknown[] })).toEqual({
      status: 'empty',
      photos: [],
    });
  })

  it('disabled: без настроек — status disabled, наружу не ходим, не 500', async () => {
    const { logged } = await setupOwner();
    const callsBefore = fake.calls.length;
    const response = await lookup(logged);
    expect(response.statusCode).toBe(200);
    expect((response.json() as { status: string; photos: unknown[] }).status).toBe('disabled');
    expect((response.json() as { photos: unknown[] }).photos).toEqual([]);
    expect(fake.calls.length).toBe(callsBefore);
  })

  it('upstream error: honest status error/blocked, пустые photos без 500', async () => {
    const { logged } = await setupOwner();
    await configure(logged);
    fake.setHandler(() => ({ status: 503, headers: {}, body: Buffer.alloc(0) }));
    const response = await lookup(logged);
    expect([200]).toContain(response.statusCode);
    const body = response.json() as { status: string; photos: unknown[] };
    expect(['error', 'blocked_external']).toContain(body.status);
    expect(body.photos).toEqual([]);
  })

  it('validation/RBAC: пустой артикул, control chars, limit>4, accountant 403', async () => {
    const { logged, companyId } = await setupOwner();
    await configure(logged);
    expect((await lookup(logged, 'article=&brand=BRAND')).statusCode).toBe(400);
    expect((await lookup(logged, 'article=A%00B&brand=BRAND')).statusCode).toBe(400);
    expect((await lookup(logged, 'article=A&limit=9')).statusCode).toBe(400);
    expect((await lookup(logged, 'article=' + 'x'.repeat(241))).statusCode).toBe(400);

    await createStaffUser(ctx.db, companyId, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    expect((await lookup(accountant)).statusCode).toBe(403);
  })
})

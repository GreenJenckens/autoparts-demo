import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { priceProfiles, quoteSearches, supplierConnections } from '@autopartsdemo/db';
import type { HttpTransport } from '@autopartsdemo/integrations';

import { initFapiRuntime, resetFapiRuntime } from '../lib/fapi-runtime.js';
import { SECRETS_KEY_ENV } from '../lib/secrets.js';

import {
  createAllReadyRegistry,
  createFakeFapi,
  createFakeRegistry,
  createMixedRegistry,
  fapiPart,
  readyFapiResult,
} from '../test/fakes.js';
import {
  createStaffUser,
  createTestApp,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestDatabase,
  type ErrorBody,
  type LoggedIn,
} from '../test/helpers.js';

const database = useTestDatabase();

interface Bootstrapped {
  readonly app: FastifyInstance;
  readonly logged: LoggedIn;
  readonly company: Awaited<ReturnType<typeof getCompany>>;
}

async function bootstrap(overrides: Parameters<typeof createTestApp>[1] = {}): Promise<Bootstrapped> {
  const app = await createTestApp(database.db, overrides);
  await setupCompany(app);
  const company = await getCompany(database.db);
  const logged = await login(app);

  return { app, logged, company };
}

function postQuote(app: FastifyInstance, logged: LoggedIn, payload: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/catalog/quotes',
    payload,
    cookies: logged.cookies,
    headers: requestSecurity(logged.cookies).headers,
  });
}

describe('POST /api/v1/catalog/quotes', () => {
  it('смешанный реестр → 201 partial, статусы источников, офферы с закупкой', async () => {
    const { app, logged } = await bootstrap({ suppliers: createMixedRegistry(2) });

    try {
      const response = await postQuote(app, logged, { article: '04465-33450', brand: 'BOSCH' });
      const body = response.json() as {
        id: string;
        status: string;
        requestId: string;
        profile: { id: string; markupBp: number; fixedKopecks: number; rounding: string } | null;
        sources: Array<{ supplierId: string; status: string }>;
        offers: Array<{ purchasePriceKopecks?: number; retailPriceKopecks: number }>;
        totalOffers: number;
      };

      expect(response.statusCode).toBe(201);
      expect(body.status).toBe('partial');
      expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/i);
      expect(body.sources).toHaveLength(10);
      expect(body.sources.filter((source) => source.status === 'ready')).toHaveLength(6);
      expect(body.sources.filter((source) => source.status === 'blocked_external')).toHaveLength(3);
      expect(body.sources.filter((source) => source.status === 'error')).toHaveLength(1);
      expect(body.offers).toHaveLength(12);
      expect(body.totalOffers).toBe(12);
      expect(body.profile?.markupBp).toBe(1_400);
      expect(body.profile?.fixedKopecks).toBe(0);
      expect(body.profile?.rounding).toBe('none');
      // owner имеет catalog:price_purchase
      expect(body.offers[0]?.purchasePriceKopecks).toBeGreaterThan(0);
      expect(body.offers[0]?.retailPriceKopecks).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });

  it('все blocked_external → 201 failed, 10 источников blocked, офферов нет', async () => {
    const { app, logged } = await bootstrap();

    try {
      const response = await postQuote(app, logged, { article: 'LIVE-BLOCKED', brand: 'BOSCH' });
      const body = response.json() as {
        status: string;
        sources: Array<{ status: string; errorCode?: string }>;
        offers: unknown[];
        totalOffers: number;
      };

      expect(response.statusCode).toBe(201);
      expect(body.status).toBe('failed');
      expect(body.sources).toHaveLength(10);
      expect(body.sources.every((source) => source.status === 'blocked_external')).toBe(true);
      expect(body.sources.every((source) => source.errorCode === 'not_configured')).toBe(true);
      expect(body.offers).toEqual([]);
      expect(body.totalOffers).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('идемпотентность: повтор с тем же requestId и составом → 201 с тем же id (регресс 500)', async () => {
    const { app, logged } = await bootstrap({ suppliers: createMixedRegistry(2) });

    try {
      const requestId = crypto.randomUUID();
      const first = await postQuote(app, logged, {
        article: 'IDEMP-REG',
        brand: 'BOSCH',
        exactOnly: true,
        requestId,
      });
      const second = await postQuote(app, logged, {
        article: 'IDEMP-REG',
        brand: 'BOSCH',
        exactOnly: true,
        requestId,
      });

      const firstBody = first.json() as { id: string };
      const secondBody = second.json() as { id: string };

      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(201);
      expect(secondBody.id).toBe(firstBody.id);

      const searches = await database.db.select().from(quoteSearches);
      expect(searches).toHaveLength(1);
      expect(searches[0]?.requestId).toBe(requestId);
    } finally {
      await app.close();
    }
  });

  it('тот же requestId с другим составом → 409 CONFLICT', async () => {
    const { app, logged } = await bootstrap();

    try {
      const requestId = crypto.randomUUID();
      const first = await postQuote(app, logged, { article: 'A-1', requestId });
      expect(first.statusCode).toBe(201);

      const second = await postQuote(app, logged, { article: 'B-2', requestId });
      const body = second.json() as ErrorBody;

      expect(second.statusCode).toBe(409);
      expect(body.error.code).toBe('CONFLICT');
      expect(await database.db.select().from(quoteSearches)).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('requestId не UUID или пустой артикул → 400 VALIDATION_ERROR', async () => {
    const { app, logged } = await bootstrap();

    try {
      for (const payload of [
        { article: 'X', requestId: 'not-a-uuid' },
        { article: '   ' },
        { article: '' },
        { article: 'X', profileId: 'not-uuid' },
      ]) {
        const response = await postQuote(app, logged, payload);
        expect(response.statusCode).toBe(400);
        expect((response.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
      }
    } finally {
      await app.close();
    }
  });

  it('несуществующий профиль → 400, default профиль создаётся при поиске', async () => {
    const { app, logged } = await bootstrap();

    try {
      const missingProfile = await postQuote(app, logged, {
        article: 'PROFILE-1',
        profileId: crypto.randomUUID(),
      });
      expect(missingProfile.statusCode).toBe(400);

      const response = await postQuote(app, logged, { article: 'PROFILE-2' });
      expect(response.statusCode).toBe(201);
      expect((response.json() as { profile: { name: string } }).profile.name).toBe('Базовая');

      const profiles = await database.db.select().from(priceProfiles);
      expect(profiles.filter((profile) => profile.isDefault)).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});

describe('GET /api/v1/catalog/quotes/:id — фильтры и снимок', () => {
  it('фильтры (повторяющийся brand, inStock, kind, sort, price) и appliedFilters', async () => {
    const { app, logged } = await bootstrap({ suppliers: createMixedRegistry(2) });

    try {
      const created = await postQuote(app, logged, { article: 'FILTER-API' });
      const id = (created.json() as { id: string }).id;

      const repeated = await app.inject({
        method: 'GET',
        url: `/api/v1/catalog/quotes/${id}?brand=BOSCH&brand=MANN-FILTER&inStock=true&kind=original&sort=price_desc`,
        cookies: logged.cookies,
      });
      const body = repeated.json() as {
        offers: Array<{ brand: string; isOriginal: boolean; quantity: number }>;
        totalOffers: number;
        appliedFilters: { brands: string[]; inStock: boolean; kind: string; sort: string };
      };

      expect(repeated.statusCode).toBe(200);
      expect(body.totalOffers).toBe(12);
      expect(body.offers.every((offer) => offer.quantity > 0 && offer.isOriginal)).toBe(true);
      expect(body.offers.every((offer) => ['BOSCH', 'MANN-FILTER'].includes(offer.brand))).toBe(true);
      expect(body.appliedFilters.brands).toEqual(['BOSCH', 'MANN-FILTER']);
      expect(body.appliedFilters.inStock).toBe(true);
      expect(body.appliedFilters.kind).toBe('original');
      expect(body.appliedFilters.sort).toBe('price_desc');

      const comma = await app.inject({
        method: 'GET',
        url: `/api/v1/catalog/quotes/${id}?brand=BOSCH,MANN-FILTER&sort=price_asc`,
        cookies: logged.cookies,
      });
      expect((comma.json() as { appliedFilters: { brands: string[] } }).appliedFilters.brands).toEqual([
        'BOSCH',
        'MANN-FILTER',
      ]);

      const prices = (comma.json() as { offers: Array<{ retailPriceKopecks: number }> }).offers.map(
        (offer) => offer.retailPriceKopecks,
      );
      expect(prices).toEqual([...prices].sort((left, right) => left - right));
    } finally {
      await app.close();
    }
  });

  it('неизвестный параметр/диапазон → 400; неизвестный поиск → 404; плохой uuid → 400', async () => {
    const { app, logged } = await bootstrap();

    try {
      const created = await postQuote(app, logged, { article: 'FILTER-ERR' });
      const id = (created.json() as { id: string }).id;

      const unknown = await app.inject({
        method: 'GET',
        url: `/api/v1/catalog/quotes/${id}?nope=1`,
        cookies: logged.cookies,
      });
      expect(unknown.statusCode).toBe(400);

      const badRange = await app.inject({
        method: 'GET',
        url: `/api/v1/catalog/quotes/${id}?minPrice=500&maxPrice=100`,
        cookies: logged.cookies,
      });
      expect(badRange.statusCode).toBe(400);

      const missing = await app.inject({
        method: 'GET',
        url: `/api/v1/catalog/quotes/${crypto.randomUUID()}`,
        cookies: logged.cookies,
      });
      expect(missing.statusCode).toBe(404);

      const badId = await app.inject({
        method: 'GET',
        url: '/api/v1/catalog/quotes/not-uuid',
        cookies: logged.cookies,
      });
      expect(badId.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});

describe('история поисков', () => {
  it('новые сверху, limit валидируется', async () => {
    const { app, logged } = await bootstrap({ suppliers: createMixedRegistry(1) });

    try {
      await postQuote(app, logged, { article: 'HIST-A' });
      await postQuote(app, logged, { article: 'HIST-B' });

      const list = await app.inject({ method: 'GET', url: '/api/v1/catalog/quotes', cookies: logged.cookies });
      const body = list.json() as {
        items: Array<{ article: string; totalOffers: number; sourcesReady: number; sourcesBlocked: number; sourcesError: number }>;
      };
      expect(list.statusCode).toBe(200);
      expect(body.items).toHaveLength(2);
      expect(body.items[0]?.article).toBe('HIST-B');
      expect(body.items[1]?.article).toBe('HIST-A');
      expect(body.items[1]?.totalOffers).toBe(6);
      expect(body.items[1]?.sourcesReady).toBe(6);
      expect(body.items[1]?.sourcesBlocked).toBe(3);
      expect(body.items[1]?.sourcesError).toBe(1);

      const limited = await app.inject({
        method: 'GET',
        url: '/api/v1/catalog/quotes?limit=1',
        cookies: logged.cookies,
      });
      expect((limited.json() as { items: unknown[] }).items).toHaveLength(1);

      for (const limit of ['0', '51']) {
        const invalid = await app.inject({
          method: 'GET',
          url: `/api/v1/catalog/quotes?limit=${limit}`,
          cookies: logged.cookies,
        });
        expect(invalid.statusCode).toBe(400);
      }
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/catalog/quotes/:id/analogs', () => {
  it('без тела и без content-type → 200 blocked_external (регресс 415)', async () => {
    const app = await createTestApp(database.db, {
      fapi: createFakeFapi({ status: 'blocked_external' }),
    });

    try {
      await setupCompany(app);
      const logged = await login(app);
      const created = await postQuote(app, logged, { article: 'ANALOG-NOBODY' });
      const id = (created.json() as { id: string }).id;

      const noBody = await app.inject({
        method: 'POST',
        url: `/api/v1/catalog/quotes/${id}/analogs`,
        cookies: logged.cookies,
        headers: requestSecurity(logged.cookies).headers,
      });

      expect(noBody.statusCode).toBe(200);
      expect((noBody.json() as { status: string }).status).toBe('blocked_external');
    } finally {
      await app.close();
    }
  });

  it('пустое JSON-тело {} → 200 blocked_external', async () => {
    const app = await createTestApp(database.db);

    try {
      await setupCompany(app);
      const logged = await login(app);
      const created = await postQuote(app, logged, { article: 'ANALOG-EMPTY' });
      const id = (created.json() as { id: string }).id;

      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/catalog/quotes/${id}/analogs`,
        payload: {},
        cookies: logged.cookies,
        headers: requestSecurity(logged.cookies).headers,
      });

      expect(response.statusCode).toBe(200);
      expect((response.json() as { status: string }).status).toBe('blocked_external');
    } finally {
      await app.close();
    }
  });

  it('ready-клиент → аналоги без цен; неизвестный поиск → 404', async () => {
    const fapi = createFakeFapi({
      result: readyFapiResult({
        article: 'ANALOG-READY',
        analogs: [
          {
            ...fapiPart('MANN-FILTER', 'W-123', 'Аналог фильтра'),
            rating: {
              positive: 2,
              negative: 0,
              manufacturerConfirmed: false,
              level: 'suitable' as const,
            },
          },
        ],
      }),
      creditsPerCall: 1,
    });
    const app = await createTestApp(database.db, { fapi });

    try {
      await setupCompany(app);
      const logged = await login(app);
      const created = await postQuote(app, logged, { article: 'ANALOG-READY' });
      const id = (created.json() as { id: string }).id;

      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/catalog/quotes/${id}/analogs`,
        cookies: logged.cookies,
        headers: requestSecurity(logged.cookies).headers,
      });
      const body = response.json() as {
        status: string;
        items: Array<{
          brand: string;
          article: string;
          isOriginal: boolean;
          rating: { positive: number; negative: number; level: string };
        }>;
      };

      expect(response.statusCode).toBe(200);
      expect(body.status).toBe('ready');
      expect(body.items).toHaveLength(1);
      expect(body.items[0]).toMatchObject({
        brand: 'MANN-FILTER',
        article: 'W-123',
        isOriginal: false,
        rating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
      });

      const missing = await app.inject({
        method: 'POST',
        url: `/api/v1/catalog/quotes/${crypto.randomUUID()}/analogs`,
        cookies: logged.cookies,
        headers: requestSecurity(logged.cookies).headers,
      });
      expect(missing.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});

describe('RBAC и настройки поставщиков', () => {
  it('accountant → 403 на все catalog-маршруты; manager → 201 (catalog:read)', async () => {
    const app = await createTestApp(database.db);

    try {
      await setupCompany(app);
      const company = await getCompany(database.db);
      await createStaffUser(database.db, company.id, {
        email: 'accountant@example.test',
        role: 'accountant',
        password: 'AccountantPassword!123',
      });
      await createStaffUser(database.db, company.id, {
        email: 'manager@example.test',
        role: 'manager',
        password: 'ManagerPassword!123',
      });

      const accountant = await login(app, 'accountant@example.test', 'AccountantPassword!123');
      const manager = await login(app, 'manager@example.test', 'ManagerPassword!123');

      const accountantPost = await postQuote(app, accountant, { article: 'RBAC-1' });
      expect(accountantPost.statusCode).toBe(403);
      expect((accountantPost.json() as ErrorBody).error.code).toBe('FORBIDDEN');

      const managerPost = await postQuote(app, manager, { article: 'RBAC-2' });
      expect(managerPost.statusCode).toBe(201);
    } finally {
      await app.close();
    }
  });

  it('отключённый в настройках поставщик → blocked_external «отключён» без опроса', async () => {
    const app = await createTestApp(database.db, { suppliers: createAllReadyRegistry(1) });

    try {
      await setupCompany(app);
      const company = await getCompany(database.db);
      await database.db.insert(supplierConnections).values({
        companyId: company.id,
        supplierId: 'tiss',
        enabled: false,
      });

      const logged = await login(app);
      const response = await postQuote(app, logged, { article: 'DISABLED-API' });
      const body = response.json() as {
        status: string;
        sources: Array<{ supplierId: string; status: string; errorMessage?: string }>;
      };

      expect(response.statusCode).toBe(201);
      expect(body.status).toBe('partial');
      const tiss = body.sources.find((source) => source.supplierId === 'tiss');
      expect(tiss?.status).toBe('blocked_external');
      expect(tiss?.errorMessage).toContain('отключён');
    } finally {
      await app.close();
    }
  });
});

describe('FAPI per-company секрет (T4)', () => {
  const encryptionKey = Buffer.alloc(32, 51).toString('base64');
  let previousKey: string | undefined;

  function graphResponse(article: string): unknown {
    return {
      manufacturerList: { mf: [{ i: 1, dbi: 10, ds: 'MANN' }] },
      productList: {
        p: [
          { i: 1, mfi: 1, dbi: 100, n: article, ns: article, d: 'Фильтр масляный' },
          { i: 2, mfi: 1, dbi: 101, n: 'W712', ns: 'W712', d: 'Аналог' },
        ],
      },
      analogList: {
        a: [
          {
            i: 1,
            _int: 0,
            pi: 1,
            pai: 2,
            mfi: 1,
            mfai: 1,
            ns: article,
            nsa: 'W712',
            rp: 1,
            rm: 0,
          },
        ],
      },
      messageList: { m: [] },
    };
  }

  const transport: HttpTransport = {
    async request(request) {
      const article = new URL(request.url).searchParams.get('n') ?? 'OC47';

      return { status: 'ok', httpStatus: 200, body: JSON.stringify(graphResponse(article)) };
    },
  };

  beforeEach(() => {
    previousKey = process.env[SECRETS_KEY_ENV];
    process.env[SECRETS_KEY_ENV] = encryptionKey;
    resetFapiRuntime();
    initFapiRuntime({ transport });
  });

  afterEach(() => {
    resetFapiRuntime();
    if (previousKey === undefined) {
      delete process.env[SECRETS_KEY_ENV];
    } else {
      process.env[SECRETS_KEY_ENV] = previousKey;
    }
  });

  function putFapiSecret(app: FastifyInstance, logged: LoggedIn, secret: unknown) {
    const security = requestSecurity(logged.cookies);

    return app.inject({
      method: 'PUT',
      url: '/api/v1/settings/integrations/fapi/fapi/secret',
      payload: { secret },
      cookies: security.cookies,
      headers: security.headers,
    });
  }

  function deleteFapiSecret(app: FastifyInstance, logged: LoggedIn) {
    const security = requestSecurity(logged.cookies);

    return app.inject({
      method: 'DELETE',
      url: '/api/v1/settings/integrations/fapi/fapi/secret',
      cookies: security.cookies,
      headers: security.headers,
    });
  }

  it('сохранённый ключ используется в проценке, удаление возвращает blocked_external', async () => {
    const { app, logged } = await bootstrap({ suppliers: createFakeRegistry() });

    try {
      const before = await postQuote(app, logged, { article: 'BLOCK-BEFORE' });
      const beforeBody = before.json() as { fapi: { status: string } | null };
      expect(before.statusCode).toBe(201);
      expect(beforeBody.fapi?.status).toBe('blocked_external');

      expect((await putFapiSecret(app, logged, { apiKey: 'company-key' })).statusCode).toBe(204);

      const after = await postQuote(app, logged, { article: 'OC47' });
      const afterBody = after.json() as {
        fapi: { status: string; analogCount: number } | null;
      };
      expect(after.statusCode).toBe(201);
      expect(afterBody.fapi?.status).toBe('ready');
      expect(afterBody.fapi?.analogCount).toBe(1);

      expect((await deleteFapiSecret(app, logged)).statusCode).toBe(204);

      const blocked = await postQuote(app, logged, { article: 'BLOCK-AFTER' });
      const blockedBody = blocked.json() as { fapi: { status: string } | null };
      expect(blocked.statusCode).toBe(201);
      expect(blockedBody.fapi?.status).toBe('blocked_external');
    } finally {
      await app.close();
    }
  });
});

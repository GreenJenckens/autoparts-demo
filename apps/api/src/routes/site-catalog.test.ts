import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

import { AppError } from '@autopartsdemo/core';
import {
  siteCatalogCache,
  siteCustomerSessions,
  siteCustomers,
} from '@autopartsdemo/db';
import type { FapiCatalogClient, FapiCatalogResult } from '@autopartsdemo/integrations';

import { sha256Hex } from '../lib/crypto.js';
import { createTestApp, getCompany, setupCompany, TEST_ENV, useTestDatabase } from '../test/helpers.js';
import { loadSiteOffers } from '../services/site-offers-v3.js';

vi.mock('../services/site-offers-v3.js', () => ({
  loadSiteOffers: vi.fn(),
}));

const database = useTestDatabase();
const apps: FastifyInstance[] = [];

function ok<T>(items: T, creditsSpent = 1): FapiCatalogResult<T> {
  return { status: 'ok', items, creditsSpent };
}

function fakeCatalog(): { client: FapiCatalogClient; calls: string[] } {
  const calls: string[] = [];
  const client: FapiCatalogClient = {
    async manufacturers() {
      calls.push('manufacturers');
      return ok([{ id: 7, name: 'BOSCH', indexId: 1 }, { id: 9, name: 'MANN', indexId: 2 }], 3);
    },
    async partManufacturers() {
      calls.push('partManufacturers');
      return ok([{ id: 107, name: 'BOSCH', indexId: 1 }, { id: 109, name: 'MANN', indexId: 2 }], 3);
    },
    async models() {
      calls.push('models');
      return ok([{ id: 1, name: 'Model', fullName: 'Full model' }], 8);
    },
    async modifications() {
      calls.push('modifications');
      return ok([{ id: 2, name: 'Mod', fullName: 'Full mod' }], 8);
    },
    async tree() {
      calls.push('tree');
      return ok(
        [
          { id: 1, name: 'Root', parentId: null },
          { id: 2, name: 'Child', parentId: 1 },
          { id: 3, name: 'Leaf', parentId: 1 },
        ],
        8,
      );
    },
    async products() {
      calls.push('products');
      return ok(
        [
          { article: 'A-1', name: 'Part one', manufacturerId: 1, kind: 'oem' as const },
          { article: 'A-2', name: 'Part two', manufacturerId: 2, kind: 'aftermarket' as const },
          { article: 'A-3', name: 'Unknown brand', manufacturerId: 123, kind: 'unknown' as const },
        ],
        8,
      );
    },
  };

  return { client, calls };
}

function stubOffers(
  offers: Array<{ brand: string; article?: string; retailPriceKopecks?: number }> = [],
) {
  return {
    availability: offers.length > 0 ? ('in_stock' as const) : ('unknown' as const),
    offers: offers.map((offer, index) => ({
      brand: offer.brand,
      article: offer.article ?? `A-${index + 1}`,
      name: `Part ${index + 1}`,
      retailPriceKopecks: offer.retailPriceKopecks ?? 10_000,
      quantity: 1,
      deliveryDays: 1,
      isOriginal: false,
    })),
    photo: null,
    yandexUrl: 'https://yandex.ru/images/search?text=TEST',
    fetchedAt: '2026-11-16T00:00:00.000Z',
  };
}

async function bootstrap(
  fapiCatalog?: FapiCatalogClient,
): Promise<{ app: FastifyInstance; companyId: string; customerId: string; cookies: Record<string, string> }> {
  const setupApp = await createTestApp(database.db);
  await setupCompany(setupApp);
  const company = await getCompany(database.db);
  await setupApp.close();

  const app = await createTestApp(database.db, {
    env: { ...TEST_ENV, SITE_COMPANY_ID: company.id },
    ...(fapiCatalog === undefined ? {} : { fapiCatalog }),
  });
  apps.push(app);

  const customerId = randomUUID();
  const email = `site-${customerId.slice(0, 8)}@example.test`;
  await database.db.insert(siteCustomers).values({
    id: customerId,
    companyId: company.id,
    email,
    passwordHash: 'unused-in-catalog-tests',
    firstName: 'Site',
    lastName: 'Customer',
    phone: '+7 000 000-00-07',
    status: 'active',
    emailVerifiedAt: new Date(),
    consentAt: new Date(),
  });
  const rawToken = `session-${randomUUID()}`;
  await database.db.insert(siteCustomerSessions).values({
    customerId,
    tokenHash: sha256Hex(rawToken),
    expiresAt: new Date(Date.now() + 60 * 60 * 1_000),
  });

  return { app, companyId: company.id, customerId, cookies: { site_session: rawToken } };
}

async function get(app: FastifyInstance, url: string, cookies: Record<string, string> = {}) {
  return app.inject({ method: 'GET', url, cookies });
}

beforeEach(() => {
  vi.mocked(loadSiteOffers).mockReset();
});

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

describe('/api/site/v1 catalog', () => {
  it('без site_session → 401 на защищённых catalog/photo маршрутах (search/brands публичны)', async () => {
    const { app } = await bootstrap(fakeCatalog().client);
    for (const url of [
      '/api/site/v1/catalog/makes',
      '/api/site/v1/catalog/models?mfi=1',
      '/api/site/v1/catalog/modifications?mi=1',
      '/api/site/v1/catalog/tree?mi=1',
      '/api/site/v1/catalog/parts?nodei=1&modi=2',
      '/api/site/v1/catalog/offers?brand=BOSCH&article=A-1',
      `/api/site/v1/photos/${'a'.repeat(64)}`,
    ]) {
      const response = await get(app, url);
      expect(response.statusCode, url).toBe(401);
    }
    expect(loadSiteOffers).not.toHaveBeenCalled();
  });

  it('cache hit: второй вызов makes не идёт в FAPI, credits_spent сохранён', async () => {
    const { client, calls } = fakeCatalog();
    const { app, cookies, companyId } = await bootstrap(client);

    const first = await get(app, '/api/site/v1/catalog/makes', cookies);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ items: [{ id: 7, name: 'BOSCH' }, { id: 9, name: 'MANN' }] });
    expect(calls).toEqual(['manufacturers']);

    const second = await get(app, '/api/site/v1/catalog/makes', cookies);
    expect(second.statusCode).toBe(200);
    expect(calls).toEqual(['manufacturers']);

    const rows = await database.db.select().from(siteCatalogCache);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ companyId, kind: 'manufacturers', cacheKey: 'all', creditsSpent: 3 });
    expect(rows[0]?.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('DTO models/modifications/tree/parts, parts brand из manufacturers cache', async () => {
    const { app, cookies } = await bootstrap(fakeCatalog().client);

    const models = await get(app, '/api/site/v1/catalog/models?mfi=7', cookies);
    expect(models.statusCode).toBe(200);
    expect(models.json()).toEqual({ items: [{ id: 1, name: 'Model', fullName: 'Full model' }] });

    const modifications = await get(app, '/api/site/v1/catalog/modifications?mi=1', cookies);
    expect(modifications.statusCode).toBe(200);
    expect(modifications.json()).toEqual({ items: [{ id: 2, name: 'Mod', fullName: 'Full mod' }] });

    const tree = await get(app, '/api/site/v1/catalog/tree?mi=1', cookies);
    expect(tree.statusCode).toBe(200);
    expect(tree.json()).toEqual({
      items: [
        { id: 1, name: 'Root', parentId: null, leaf: false },
        { id: 2, name: 'Child', parentId: 1, leaf: true },
        { id: 3, name: 'Leaf', parentId: 1, leaf: true },
      ],
    });

    const parts = await get(app, '/api/site/v1/catalog/parts?nodei=5&modi=6', cookies);
    expect(parts.statusCode).toBe(200);
    expect(parts.json()).toEqual({
      items: [
        { article: 'A-1', name: 'Part one', brand: 'BOSCH', kind: 'oem' },
        { article: 'A-2', name: 'Part two', brand: 'MANN', kind: 'aftermarket' },
        { article: 'A-3', name: 'Unknown brand', brand: '', kind: 'unknown' },
      ],
    });
  });

  it('валидация id/brand/article → 400', async () => {
    const { app, cookies } = await bootstrap(fakeCatalog().client);
    expect((await get(app, '/api/site/v1/catalog/models', cookies)).statusCode).toBe(400);
    expect((await get(app, '/api/site/v1/catalog/models?mfi=0', cookies)).statusCode).toBe(400);
    expect((await get(app, '/api/site/v1/catalog/parts?nodei=1', cookies)).statusCode).toBe(400);
    expect((await get(app, '/api/site/v1/catalog/offers?article=A-1', cookies)).statusCode).toBe(400);
  });

  it('дневной бюджет: при исчерпании → 503 SITE_CATALOG_LIMIT и без вызова FAPI', async () => {
    const { client, calls } = fakeCatalog();
    const { app, cookies, companyId } = await bootstrap(client);
    const now = new Date();
    await database.db.insert(siteCatalogCache).values({
      companyId,
      kind: 'manufacturers',
      cacheKey: 'spent',
      payload: { items: [] },
      creditsSpent: 2_000,
      fetchedAt: now,
      expiresAt: new Date(now.getTime() + 60_000),
    });

    const response = await get(app, '/api/site/v1/catalog/models?mfi=1', cookies);
    expect(response.statusCode).toBe(503);
    expect((response.json() as { error: { code: string } }).error.code).toBe('SITE_CATALOG_LIMIT');
    expect(calls).toEqual([]);
  });

  it('нет FAPI-ключа и fallback клиента → 503 SITE_CATALOG_NOT_CONFIGURED', async () => {
    const { app, cookies } = await bootstrap();
    const response = await get(app, '/api/site/v1/catalog/makes', cookies);
    expect(response.statusCode).toBe(503);
    expect((response.json() as { error: { code: string } }).error.code).toBe('SITE_CATALOG_NOT_CONFIGURED');
  });

  it('offers/search скрывают поставщика/закупку/склад; mock loadSiteOffers', async () => {
    vi.mocked(loadSiteOffers).mockResolvedValue({
      availability: 'in_stock',
      offers: [
        { brand: 'BOSCH', article: 'A-1', name: 'Фильтр', retailPriceKopecks: 11_400, quantity: 2, deliveryDays: 1, isOriginal: true },
      ],
      photo: { sha256: 'b'.repeat(64), mime: 'image/jpeg' },
      yandexUrl: 'https://yandex.ru/images/search?text=BOSCH%20A-1',
      fetchedAt: '2026-11-16T00:00:00.000Z',
      // лишние поля не должны попасть наружу
      ...({ supplierId: 'rossko', purchasePriceKopecks: 10_000, warehouseId: 'w1' } as object),
    } as never);
    const { app, cookies, companyId } = await bootstrap(fakeCatalog().client);

    const response = await get(app, '/api/site/v1/catalog/offers?brand=BOSCH&article=A-1', cookies);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      availability: 'in_stock',
      offers: [{ brand: 'BOSCH', article: 'A-1', name: 'Фильтр', retailPriceKopecks: 11_400, quantity: 2, deliveryDays: 1, isOriginal: true }],
      photo: { sha256: 'b'.repeat(64), mime: 'image/jpeg' },
      yandexUrl: 'https://yandex.ru/images/search?text=BOSCH%20A-1',
      fetchedAt: '2026-11-16T00:00:00.000Z',
    });
    expect(response.body).not.toContain('supplierId');
    expect(response.body).not.toContain('purchasePrice');
    expect(response.body).not.toContain('warehouse');

    // Поиск публичный: гость без cookie/CSRF получает тот же публичный DTO.
    const search = await get(app, '/api/site/v1/catalog/search?brand=BOSCH&article=A-1');
    expect(search.statusCode).toBe(200);
    expect(search.json()).toEqual(response.json());
    expect(search.body).not.toContain('supplierId');
    expect(search.body).not.toContain('purchasePrice');
    expect(search.body).not.toContain('warehouse');
    expect(loadSiteOffers).toHaveBeenLastCalledWith(
      expect.objectContaining({ companyId, brand: 'BOSCH', article: 'A-1', db: database.db }),
    );
  });

  it('публичный поиск: гость, пустой brand не передаётся, нормализация, строгая валидация; /offers требует бренд', async () => {
    vi.mocked(loadSiteOffers).mockResolvedValue(
      stubOffers([{ brand: 'BOSCH', article: 'TEST-1', retailPriceKopecks: 11_400 }]),
    );
    const { app, cookies, companyId } = await bootstrap(fakeCatalog().client);

    const search = await get(app, '/api/site/v1/catalog/search?article=%20TEST-1%20');
    expect(search.statusCode).toBe(200);
    expect(search.json()).toEqual({
      availability: 'in_stock',
      offers: [
        {
          brand: 'BOSCH',
          article: 'TEST-1',
          name: 'Part 1',
          retailPriceKopecks: 11_400,
          quantity: 1,
          deliveryDays: 1,
          isOriginal: false,
        },
      ],
      photo: null,
      yandexUrl: 'https://yandex.ru/images/search?text=TEST',
      fetchedAt: '2026-11-16T00:00:00.000Z',
    });
    expect(loadSiteOffers).toHaveBeenLastCalledWith(
      expect.objectContaining({ companyId, article: 'TEST-1', db: database.db }),
    );
    expect(vi.mocked(loadSiteOffers).mock.calls.at(-1)?.[0]).not.toHaveProperty('brand');

    const emptyBrand = await get(app, '/api/site/v1/catalog/search?article=TEST-1&brand=%20%20');
    expect(emptyBrand.statusCode).toBe(200);
    expect(vi.mocked(loadSiteOffers).mock.calls.at(-1)?.[0]).not.toHaveProperty('brand');

    const withBrand = await get(app, '/api/site/v1/catalog/search?article=TEST-1&brand=%20BOSCH%20');
    expect(withBrand.statusCode).toBe(200);
    expect(loadSiteOffers).toHaveBeenLastCalledWith(
      expect.objectContaining({ brand: 'BOSCH', article: 'TEST-1' }),
    );

    const callsBefore = vi.mocked(loadSiteOffers).mock.calls.length;
    for (const url of [
      '/api/site/v1/catalog/search',
      '/api/site/v1/catalog/search?article=',
      '/api/site/v1/catalog/search?article=%20%20',
      `/api/site/v1/catalog/search?article=${'A'.repeat(241)}`,
      `/api/site/v1/catalog/search?article=TEST-1&brand=${'B'.repeat(121)}`,
      '/api/site/v1/catalog/search?article=TEST-1&extra=1',
    ]) {
      const invalid = await get(app, url);
      expect(invalid.statusCode, url).toBe(400);
      expect((invalid.json() as { error: { code: string } }).error.code, url).toBe('VALIDATION_ERROR');
    }
    expect(vi.mocked(loadSiteOffers).mock.calls.length).toBe(callsBefore);

    const offers = await get(app, '/api/site/v1/catalog/offers?article=TEST-1', cookies);
    expect(offers.statusCode).toBe(400);

    const guestOffers = await get(app, '/api/site/v1/catalog/offers?brand=BOSCH&article=TEST-1');
    expect(guestOffers.statusCode).toBe(401);
    expect(vi.mocked(loadSiteOffers).mock.calls.length).toBe(callsBefore);
  });

  it('brands: гость 200, dedupe case-insensitive, count/min price и сортировка', async () => {
    vi.mocked(loadSiteOffers).mockResolvedValue(
      stubOffers([
        { brand: 'MANN', retailPriceKopecks: 5_000 },
        { brand: 'Bosch', retailPriceKopecks: 9_000 },
        { brand: ' BOSCH ', retailPriceKopecks: 7_000 },
        { brand: 'MANN', retailPriceKopecks: 3_000 },
        { brand: 'FILTRON', retailPriceKopecks: 4_000 },
        { brand: 'Альфа', retailPriceKopecks: 4_000 },
        { brand: 'Бета', retailPriceKopecks: 1_000 },
        { brand: 'VAG', retailPriceKopecks: 1_000 },
      ]),
    );
    const { app, companyId } = await bootstrap(fakeCatalog().client);

    const response = await get(app, '/api/site/v1/catalog/brands?article=%20X-1%20');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        { brand: 'MANN', count: 2, minRetailPriceKopecks: 3_000 },
        { brand: 'Bosch', count: 2, minRetailPriceKopecks: 7_000 },
        { brand: 'Бета', count: 1, minRetailPriceKopecks: 1_000 },
        { brand: 'VAG', count: 1, minRetailPriceKopecks: 1_000 },
        { brand: 'Альфа', count: 1, minRetailPriceKopecks: 4_000 },
        { brand: 'FILTRON', count: 1, minRetailPriceKopecks: 4_000 },
      ],
    });
    expect(loadSiteOffers).toHaveBeenCalledWith(
      expect.objectContaining({ companyId, article: 'X-1', db: database.db }),
    );
    expect(vi.mocked(loadSiteOffers).mock.calls.at(-1)?.[0]).not.toHaveProperty('brand');
    expect(response.headers['x-ratelimit-limit']).toBe('30');
    expect(response.headers['x-ratelimit-remaining']).toBe('29');
    expect(response.body).not.toContain('supplierId');
    expect(response.body).not.toContain('purchasePrice');
  });

  it('brands: пустой/некорректный article → 400, strict query, loadSiteOffers не вызывается', async () => {
    const { app } = await bootstrap(fakeCatalog().client);
    for (const url of [
      '/api/site/v1/catalog/brands',
      '/api/site/v1/catalog/brands?article=',
      '/api/site/v1/catalog/brands?article=%20%20',
      `/api/site/v1/catalog/brands?article=${'A'.repeat(241)}`,
      '/api/site/v1/catalog/brands?article=A-1&brand=BOSCH',
    ]) {
      const response = await get(app, url);
      expect(response.statusCode, url).toBe(400);
      expect((response.json() as { error: { code: string } }).error.code, url).toBe('VALIDATION_ERROR');
    }
    expect(loadSiteOffers).not.toHaveBeenCalled();
  });

  it('brands: пустой результат → 200 items:[]', async () => {
    vi.mocked(loadSiteOffers).mockResolvedValue(stubOffers([]));
    const { app } = await bootstrap(fakeCatalog().client);

    const response = await get(app, '/api/site/v1/catalog/brands?article=NOTHING');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ items: [] });
  });

  it('brands: сортировка до применения лимита 30', async () => {
    const offers = Array.from({ length: 35 }, (_, index) => ({
      brand: `BRAND-${String(index + 1).padStart(2, '0')}`,
      retailPriceKopecks: (35 - index) * 100,
    }));
    vi.mocked(loadSiteOffers).mockResolvedValue(stubOffers(offers));
    const { app } = await bootstrap(fakeCatalog().client);

    const response = await get(app, '/api/site/v1/catalog/brands?article=MANY');
    expect(response.statusCode).toBe(200);
    const items = (response.json() as { items: Array<{ brand: string; count: number; minRetailPriceKopecks: number }> }).items;
    expect(items).toHaveLength(30);
    expect(items[0]).toEqual({ brand: 'BRAND-35', count: 1, minRetailPriceKopecks: 100 });
    expect(items.at(-1)).toEqual({ brand: 'BRAND-06', count: 1, minRetailPriceKopecks: 3_000 });
    expect(items.map((item) => item.brand)).not.toContain('BRAND-05');
  });

  it('brands: авторизованный покупатель получает тот же публичный ответ', async () => {
    vi.mocked(loadSiteOffers).mockResolvedValue(
      stubOffers([{ brand: 'BOSCH', retailPriceKopecks: 12_345 }]),
    );
    const { app, cookies, companyId } = await bootstrap(fakeCatalog().client);

    const response = await get(app, '/api/site/v1/catalog/brands?article=A-1', cookies);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [{ brand: 'BOSCH', count: 1, minRetailPriceKopecks: 12_345 }],
    });
    expect(loadSiteOffers).toHaveBeenCalledWith(
      expect.objectContaining({ companyId, article: 'A-1', db: database.db }),
    );
  });

  it('brands/search: сбой loadSiteOffers → безопасная стандартная ошибка без деталей провайдера', async () => {
    vi.mocked(loadSiteOffers).mockRejectedValue(
      new AppError('SUPPLIERS_UNAVAILABLE', 'Поставщики временно недоступны', 503),
    );
    const { app } = await bootstrap(fakeCatalog().client);

    const brands = await get(app, '/api/site/v1/catalog/brands?article=A-1');
    const search = await get(app, '/api/site/v1/catalog/search?article=A-1');
    for (const response of [brands, search]) {
      expect(response.statusCode).toBe(503);
      expect((response.json() as { error: { code: string } }).error.code).toBe('SUPPLIERS_UNAVAILABLE');
      expect(response.body).not.toContain('supplierId');
      expect(response.body).not.toContain('purchasePrice');
    }

    vi.mocked(loadSiteOffers).mockRejectedValue(new Error('provider exploded: internal detail'));
    const failed = await get(app, '/api/site/v1/catalog/brands?article=A-1');
    expect(failed.statusCode).toBe(500);
    expect((failed.json() as { error: { code: string } }).error.code).toBe('INTERNAL_ERROR');
    expect(failed.body).not.toContain('internal detail');
    expect(failed.body).not.toContain('provider exploded');
  });

  it.each(['brands', 'search'])(
    'rate limit 30/мин на публичном /catalog/%s: заголовки, 429 гостю; покупатель учитывается отдельно',
    async (path) => {
      vi.mocked(loadSiteOffers).mockResolvedValue(
        stubOffers([{ brand: 'BOSCH', retailPriceKopecks: 1_000 }]),
      );
      const { app, cookies } = await bootstrap(fakeCatalog().client);
      const url = `/api/site/v1/catalog/${path}?article=A-1`;

      for (let i = 0; i < 30; i += 1) {
        const response = await get(app, url);
        expect(response.statusCode, `#${i + 1}`).toBe(200);
        expect(response.headers['x-ratelimit-limit'], `#${i + 1}`).toBe('30');
        expect(response.headers['x-ratelimit-remaining'], `#${i + 1}`).toBe(String(29 - i));
      }

      const limited = await get(app, url);
      expect(limited.statusCode).toBe(429);
      expect(limited.headers['x-ratelimit-limit']).toBe('30');
      expect(limited.headers['x-ratelimit-remaining']).toBe('0');
      expect(limited.headers['retry-after']).toBeDefined();
      expect((limited.json() as { error: { code: string } }).error.code).toBe('RATE_LIMITED');

      // Покупатель с валидной site_session не делит ведро с анонимным IP.
      const customer = await get(app, url, cookies);
      expect(customer.statusCode).toBe(200);
      expect(customer.headers['x-ratelimit-remaining']).toBe('29');
    },
  );

  it('photo: auth обязательна, невалидный sha → 400', async () => {
    const { app, cookies } = await bootstrap(fakeCatalog().client);
    expect((await get(app, `/api/site/v1/photos/${'z'.repeat(64)}`)).statusCode).toBe(401);
    const invalid = await get(app, '/api/site/v1/photos/not-a-hash', cookies);
    expect(invalid.statusCode).toBe(400);
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { siteCatalogCache } from '@autopartsdemo/db';
import type { SupplierAdapter, SupplierId, SupplierRegistry } from '@autopartsdemo/integrations';
import { createSupplierRegistryFromAdapters } from '@autopartsdemo/integrations';

import { getCompany, setupCompany, useTestApp } from '../test/helpers.js';
import { loadSiteOffers, siteOffersCacheKey } from './site-offers.js';
import type { PhotoLibraryTransport, PhotoTransportRequest, PhotoTransportResponse } from './photo-library/transport.js';

const ctx = useTestApp();
const SHA = '1'.repeat(64);

function offer(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    supplierId: 'rossko' as const,
    brand: 'BOSCH',
    article: 'A-1',
    name: 'Фильтр',
    purchasePriceKopecks: 10_000,
    quantity: 3,
    deliveryDays: 2,
    isOriginal: true,
    ...overrides,
  };
}

function readyAdapter(offers: readonly unknown[], onSearch?: () => void): SupplierAdapter {
  return {
    id: 'rossko' as SupplierId,
    title: 'ROSSKO',
    capabilities: { articleSearch: true, analogSearch: false, submitOrder: false },
    status: () => 'ready',
    async searchByArticle() {
      onSearch?.();
      return {
        status: 'ready',
        supplierId: 'rossko',
        offers,
        fetchedAt: '2026-11-16T00:00:00.000Z',
        partial: false,
        warnings: [],
      };
    },
  } as unknown as SupplierAdapter;
}

function registryWith(adapter: SupplierAdapter): SupplierRegistry {
  return createSupplierRegistryFromAdapters({ rossko: adapter } as never);
}

async function setup() {
  await setupCompany(ctx.app);
  return getCompany(ctx.db);
}

describe('loadSiteOffers: офферы и розница', () => {
  it('скрывает supplierId/purchasePrice/warehouse, розница ×1.14 округляется', async () => {
    const company = await setup();
    const result = await loadSiteOffers({
      db: ctx.db,
      companyId: company.id,
      brand: 'BOSCH',
      article: 'A-1',
      suppliers: registryWith(
        readyAdapter([
          offer({ purchasePriceKopecks: 10_000, quantity: 1 }),
          offer({ purchasePriceKopecks: 101, quantity: 0, deliveryDays: 3, warehouseId: 'w1' }),
          offer({ purchasePriceKopecks: 0, quantity: 5 }),
          offer({ purchasePriceKopecks: -10_000, quantity: 5 }),
          offer({ purchasePriceKopecks: 100.5, quantity: 5 }),
        ]),
      ),
    });

    expect(result.offers).toEqual([
      { brand: 'BOSCH', article: 'A-1', name: 'Фильтр', retailPriceKopecks: 115, quantity: 0, deliveryDays: 3, isOriginal: true },
      { brand: 'BOSCH', article: 'A-1', name: 'Фильтр', retailPriceKopecks: 11_400, quantity: 1, deliveryDays: 2, isOriginal: true },
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('supplierId');
    expect(serialized).not.toContain('purchasePrice');
    expect(serialized).not.toContain('warehouse');
    expect(result.yandexUrl).toBe('https://yandex.ru/images/search?text=BOSCH%20A-1');
  });

  it('показывает название и аналоги, дедуплицирует склады и не раскрывает поставщика', async () => {
    const company = await setup();
    const result = await loadSiteOffers({
      db: ctx.db,
      companyId: company.id,
      brand: 'BOSCH',
      article: 'A-1',
      suppliers: registryWith(
        readyAdapter([
          offer({ brand: 'BOSCH', article: 'A-1', name: 'Фильтр масляный', purchasePriceKopecks: 10_000, quantity: 1 }),
          offer({ brand: 'MANN', article: 'W-1', name: 'Фильтр MANN', purchasePriceKopecks: 9_000, quantity: 2, isOriginal: false }),
          offer({ brand: 'MANN', article: 'W-1', name: 'Фильтр MANN', purchasePriceKopecks: 9_000, quantity: 5, isOriginal: false, warehouseId: 'w2' }),
        ]),
      ),
    });

    expect(result.offers).toEqual([
      { brand: 'MANN', article: 'W-1', name: 'Фильтр MANN', retailPriceKopecks: 10_260, quantity: 5, deliveryDays: 2, isOriginal: false },
      { brand: 'BOSCH', article: 'A-1', name: 'Фильтр масляный', retailPriceKopecks: 11_400, quantity: 1, deliveryDays: 2, isOriginal: true },
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('supplierId');
    expect(serialized).not.toContain('purchasePrice');
    expect(serialized).not.toContain('warehouse');
  });

  it('availability: in_stock > order > unknown', async () => {
    const company = await setup();
    const inStock = await loadSiteOffers({
      db: ctx.db,
      companyId: company.id,
      brand: 'BOSCH',
      article: 'A-10',
      suppliers: registryWith(readyAdapter([offer({ quantity: 2, deliveryDays: 1 })])),
    });
    expect(inStock.availability).toBe('in_stock');

    const order = await loadSiteOffers({
      db: ctx.db,
      companyId: company.id,
      brand: 'BOSCH',
      article: 'A-11',
      suppliers: registryWith(readyAdapter([offer({ quantity: 0, deliveryDays: 4 })])),
    });
    expect(order.availability).toBe('order');

    const unknown = await loadSiteOffers({
      db: ctx.db,
      companyId: company.id,
      brand: 'BOSCH',
      article: 'A-12',
      suppliers: registryWith(readyAdapter([])),
    });
    expect(unknown.availability).toBe('unknown');
    expect(unknown.offers).toEqual([]);
  });

  it('таймаут поиска поставщика (4 с) → unknown без 500', async () => {
    const company = await setup();
    const adapter = {
      ...readyAdapter([]),
      async searchByArticle() {
        return new Promise(() => undefined);
      },
    } as unknown as SupplierAdapter;
    const started = Date.now();
    const result = await loadSiteOffers({
      db: ctx.db,
      companyId: company.id,
      brand: 'BOSCH',
      article: 'T-1',
      suppliers: registryWith(adapter),
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(3_900);
    expect(result.availability).toBe('unknown');
    expect(result.offers).toEqual([]);
  });

  it('ошибка поставщика не валит запрос: unknown/пустые', async () => {
    const company = await setup();
    const adapter = {
      ...readyAdapter([]),
      async searchByArticle() {
        return { status: 'error', supplierId: 'rossko', error: { code: 'unavailable', message: 'boom', retryable: true } };
      },
    } as unknown as SupplierAdapter;
    const result = await loadSiteOffers({
      db: ctx.db,
      companyId: company.id,
      brand: 'BOSCH',
      article: 'A-1',
      suppliers: registryWith(adapter),
    });
    expect(result.availability).toBe('unknown');
    expect(result.offers).toEqual([]);
  });
});

describe('loadSiteOffers: кэш и фото', () => {
  it('не читает устаревший кэш v1 (BRAND|ARTICLE) и пишет цену по наценке 14% под новым ключом', async () => {
    const company = await setup();
    const now = new Date();
    await ctx.db.insert(siteCatalogCache).values({
      companyId: company.id,
      kind: 'offers',
      cacheKey: 'BOSCH|A-1',
      payload: {
        availability: 'in_stock',
        offers: [{ brand: 'BOSCH', article: 'A-1', name: 'Старый кэш 27%', retailPriceKopecks: 12_700, quantity: 1, deliveryDays: 2, isOriginal: true }],
        photo: null,
        yandexUrl: 'https://yandex.ru/images/search?text=BOSCH%20A-1',
        fetchedAt: now.toISOString(),
      },
      creditsSpent: 0,
      fetchedAt: now,
      expiresAt: new Date(now.getTime() + 60_000),
    });

    let searches = 0;
    const result = await loadSiteOffers({
      db: ctx.db,
      companyId: company.id,
      brand: 'BOSCH',
      article: 'A-1',
      suppliers: registryWith(readyAdapter([offer()], () => (searches += 1))),
    });

    expect(searches).toBe(1);
    expect(result.offers).toEqual([
      { brand: 'BOSCH', article: 'A-1', name: 'Фильтр', retailPriceKopecks: 11_400, quantity: 3, deliveryDays: 2, isOriginal: true },
    ]);
    const rows = await ctx.db.select().from(siteCatalogCache);
    expect(rows.map((row) => row.cacheKey).sort()).toEqual(['BOSCH|A-1', siteOffersCacheKey('BOSCH', 'A-1')].sort());
  });

  it('второй вызов берёт кэш и не дергает реестр (TTL 10 мин)', async () => {
    const company = await setup();
    let searches = 0;
    const first = await loadSiteOffers({
      db: ctx.db,
      companyId: company.id,
      brand: 'BOSCH',
      article: 'A-1',
      suppliers: registryWith(readyAdapter([offer()], () => (searches += 1))),
    });
    expect(searches).toBe(1);

    const throwing = {
      ...readyAdapter([]),
      status: () => 'blocked_external',
      async searchByArticle(): Promise<never> {
        throw new Error('registry must not be called on cache hit');
      },
    } as unknown as SupplierAdapter;
    const second = await loadSiteOffers({
      db: ctx.db,
      companyId: company.id,
      brand: 'bosch',
      article: 'a-1',
      suppliers: registryWith(throwing),
    });
    expect(second.offers).toEqual(first.offers);
    expect(second.fetchedAt).toBe(first.fetchedAt);
    expect(searches).toBe(1);
  });

  it('фото из библиотеки: sha256/mime первого изображения, ошибка фото не ломает офферы', async () => {
    const previousUrl = process.env['PHOTO_LIBRARY_URL'];
    const previousKey = process.env['PHOTO_LIBRARY_API_KEY'];
    process.env['PHOTO_LIBRARY_URL'] = 'https://photos.example.test';
    process.env['PHOTO_LIBRARY_API_KEY'] = 'synthetic-key';
    try {
      const company = await setup();
      const transport: PhotoLibraryTransport = {
        available: true,
        async request(request: PhotoTransportRequest): Promise<PhotoTransportResponse> {
          if (request.url.includes('/api/v1/photos/bulk')) {
            return {
              status: 200,
              headers: { 'content-type': 'application/json' },
              body: Buffer.from(
                JSON.stringify({
                  generation: null,
                  snapshotId: null,
                  items: [{
                    brand: 'BOSCH', article: 'A-1', status: 'found', matchMode: 'exact',
                    images: [{ id: SHA, photoId: SHA, mime: 'image/jpeg', size: 100, width: 500, height: 500, sourceBrand: 'BOSCH', sourceArticle: 'A-1', matchMode: 'exact' }],
                  }],
                }),
              ),
            };
          }
          return { status: 404, headers: {}, body: Buffer.from('{}') };
        },
      };
      const result = await loadSiteOffers({
        db: ctx.db,
        companyId: company.id,
        brand: 'BOSCH',
        article: 'A-1',
        suppliers: registryWith(readyAdapter([offer()])),
        photoLibraryTransport: transport,
      });
      expect(result.photo).toEqual({ sha256: SHA, mime: 'image/jpeg' });

      const failing: PhotoLibraryTransport = {
        available: true,
        async request() {
          throw new Error('photo server down');
        },
      };
      const withoutPhoto = await loadSiteOffers({
        db: ctx.db,
        companyId: company.id,
        brand: 'BOSCH',
        article: 'A-2',
        suppliers: registryWith(readyAdapter([offer()])),
        photoLibraryTransport: failing,
      });
      expect(withoutPhoto.offers).toHaveLength(1);
      expect(withoutPhoto.photo).toBeNull();
    } finally {
      const restore = (key: string, value: string | undefined) => {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      };
      restore('PHOTO_LIBRARY_URL', previousUrl);
      restore('PHOTO_LIBRARY_API_KEY', previousKey);
    }
  });
});

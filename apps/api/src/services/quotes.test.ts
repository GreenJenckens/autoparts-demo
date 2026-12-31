import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import {
  EMPTY_SUPPLIER_ROUTE_FILTERS,
  fapiCache,
  fapiCreditLedger,
  priceProfiles,
  quoteOffers,
  quoteSearches,
  quoteSources,
  supplierConnections,
  supplierRoutes,
} from '@autopartsdemo/db';
import { SUPPLIER_IDS, type Offer } from '@autopartsdemo/integrations';

import {
  buildOffers,
  createAllReadyRegistry,
  createCountingFapi,
  createFakeFapi,
  createFakeRegistry,
  createMixedRegistry,
  fapiPart,
  readyFapiResult,
} from '../test/fakes.js';
import { getCompany, setupCompany, useTestApp } from '../test/helpers.js';
import {
  getAnalogs,
  getQuote,
  listQuotes,
  normalizeArticleKey,
  runQuoteSearch,
  type QuoteDeps,
} from './quotes.js';

const ctx = useTestApp();

async function setup(): Promise<{ companyId: string; userId: string }> {
  const owner = await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);

  return { companyId: company.id, userId: owner.id };
}

function deps(overrides: Partial<QuoteDeps> = {}): QuoteDeps {
  return { db: ctx.db, suppliers: createFakeRegistry(), ...overrides };
}

describe('runQuoteSearch: статусы на фейковом реестре', () => {
  it('6 ready + 1 blocked + 1 error → partial, офферы 6 источников сохранены', async () => {
    const { companyId, userId } = await setup();

    const result = await runQuoteSearch(deps({ suppliers: createMixedRegistry(2) }), {
      companyId,
      userId,
      input: { article: '04465-33450', brand: 'BOSCH', requestId: crypto.randomUUID() },
      canSeePurchasePrice: true,
    });

    expect(result.status).toBe('partial');
    expect(result.sources).toHaveLength(10);
    expect(result.sources.filter((source) => source.status === 'ready')).toHaveLength(6);
    expect(result.sources.filter((source) => source.status === 'blocked_external')).toHaveLength(3);
    expect(result.sources.filter((source) => source.status === 'error')).toHaveLength(1);
    expect(result.offers).toHaveLength(12);
    expect(result.totalOffers).toBe(12);
    expect(result.profile).not.toBeNull();
    expect(result.profile?.markupBp).toBe(1_400);
    expect(result.profile?.fixedKopecks).toBe(0);
    expect(result.profile?.rounding).toBe('none');

    const storedSearches = await ctx.db.select().from(quoteSearches);
    expect(storedSearches).toHaveLength(1);
    expect(await ctx.db.select().from(quoteSources)).toHaveLength(10);
    expect(await ctx.db.select().from(quoteOffers)).toHaveLength(12);
  });

  it('все blocked_external → failed, офферов нет', async () => {
    const { companyId, userId } = await setup();

    const result = await runQuoteSearch(deps(), {
      companyId,
      userId,
      input: { article: 'X-1' },
      canSeePurchasePrice: true,
    });

    expect(result.status).toBe('failed');
    expect(result.sources.every((source) => source.status === 'blocked_external')).toBe(true);
    expect(result.offers).toHaveLength(0);
    expect(result.totalOffers).toBe(0);
  });

  it('все ready → completed', async () => {
    const { companyId, userId } = await setup();

    const result = await runQuoteSearch(deps({ suppliers: createAllReadyRegistry(1) }), {
      companyId,
      userId,
      input: { article: 'X-2' },
      canSeePurchasePrice: true,
    });

    expect(result.status).toBe('completed');
    expect(result.sources).toHaveLength(10);
    expect(result.sources.every((source) => source.status === 'ready')).toBe(true);
    expect(result.offers).toHaveLength(SUPPLIER_IDS.length);
  });

  it('источник с таймаутом → error/timeout, остальные результаты сохранены', async () => {
    const { companyId, userId } = await setup();

    const registry = createFakeRegistry({
      rossko: { hang: true },
      voskhod: { offers: buildOffers('voskhod', 1) },
    });

    const result = await runQuoteSearch(deps({ suppliers: registry, sourceTimeoutMs: 50 }), {
      companyId,
      userId,
      input: { article: 'TIMEOUT-1' },
      canSeePurchasePrice: true,
    });

    const rossko = result.sources.find((source) => source.supplierId === 'rossko');
    expect(rossko?.status).toBe('error');
    expect(rossko?.errorCode).toBe('timeout');
    expect(result.status).toBe('partial');
    expect(result.offers).toHaveLength(1);
  });

  it('отключённый поставщик не опрашивается: blocked_external с причиной', async () => {
    const { companyId, userId } = await setup();

    await ctx.db.insert(supplierConnections).values({
      companyId,
      supplierId: 'rossko',
      enabled: false,
    });

    const result = await runQuoteSearch(deps({ suppliers: createAllReadyRegistry(1) }), {
      companyId,
      userId,
      input: { article: 'DISABLED-1' },
      canSeePurchasePrice: true,
    });

    const rossko = result.sources.find((source) => source.supplierId === 'rossko');
    expect(rossko?.status).toBe('blocked_external');
    expect(rossko?.errorMessage).toContain('отключён');
    expect(result.status).toBe('partial');
    expect(result.offers).toHaveLength(9);
  });
});

describe('дефолтный профиль 14% и пересчёт сохранённых поисков', () => {
  it('новый поиск без profileId применяет 1400 bp/none; старый снимок пересчитывается при смене профиля', async () => {
    const { companyId, userId } = await setup();
    const suppliers = createFakeRegistry({
      rossko: {
        offers: [
          {
            brand: 'BOSCH',
            article: 'MARKUP-14',
            name: 'Фильтр',
            purchasePriceKopecks: 563_800,
            quantity: 1,
            deliveryDays: 1,
            supplierId: 'rossko',
            isOriginal: true,
          },
        ],
      },
    });

    const created = await runQuoteSearch(deps({ suppliers }), {
      companyId,
      userId,
      input: { article: 'MARKUP-14', brand: 'BOSCH', requestId: crypto.randomUUID() },
      canSeePurchasePrice: true,
    });
    const offer = created.offers.find((item) => item.supplierId === 'rossko');

    expect(created.profile).toMatchObject({ name: 'Базовая', markupBp: 1_400, fixedKopecks: 0, rounding: 'none' });
    expect(offer?.retailPriceKopecks).toBe(642_732);
    expect(offer?.marginKopecks).toBe(78_932);
    expect(offer?.marginPercentBp).toBe(1_400);

    // Смена профиля не требует backfill: retail сохранённого поиска считается при чтении.
    const profileId = created.profile?.id ?? '';
    await ctx.db
      .update(priceProfiles)
      .set({ markupBp: 2_000, rounding: 'none', updatedAt: new Date() })
      .where(eq(priceProfiles.id, profileId));

    const reread = await getQuote(deps({ suppliers }), {
      companyId,
      searchId: created.id,
      filters: {},
      canSeePurchasePrice: true,
    });
    const rereadOffer = reread?.offers.find((item) => item.supplierId === 'rossko');

    expect(reread?.profile).toMatchObject({ markupBp: 2_000, rounding: 'none' });
    expect(rereadOffer?.retailPriceKopecks).toBe(676_560);
    expect(rereadOffer?.marginKopecks).toBe(112_760);
    expect(rereadOffer?.marginPercentBp).toBe(2_000);
  });
});

describe('идемпотентность requestId', () => {
  it('повтор с тем же requestId и составом → тот же снимок, без дублей', async () => {
    const { companyId, userId } = await setup();
    const suppliers = createMixedRegistry(2);
    const requestId = crypto.randomUUID();

    const first = await runQuoteSearch(deps({ suppliers }), {
      companyId,
      userId,
      input: { article: 'IDEMP-1', brand: 'BOSCH', requestId },
      canSeePurchasePrice: true,
    });
    const second = await runQuoteSearch(deps({ suppliers }), {
      companyId,
      userId,
      input: { article: 'IDEMP-1', brand: 'bosch', requestId },
      canSeePurchasePrice: true,
    });

    expect(second.id).toBe(first.id);
    expect(await ctx.db.select().from(quoteSearches)).toHaveLength(1);
    expect(await ctx.db.select().from(quoteSources)).toHaveLength(10);
    expect(await ctx.db.select().from(quoteOffers)).toHaveLength(12);
  });

  it('тот же requestId с другим составом → конфликт 409', async () => {
    const { companyId, userId } = await setup();
    const requestId = crypto.randomUUID();

    await runQuoteSearch(deps(), {
      companyId,
      userId,
      input: { article: 'FIRST', requestId },
      canSeePurchasePrice: true,
    });

    await expect(
      runQuoteSearch(deps(), {
        companyId,
        userId,
        input: { article: 'SECOND', requestId },
        canSeePurchasePrice: true,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
  });
});

describe('чтение снимка, фильтры и маскировка', () => {
  it('закупка и маржа скрываются без catalog:price_purchase (поля отсутствуют)', async () => {
    const { companyId, userId } = await setup();
    const suppliers = createAllReadyRegistry(1);

    const created = await runQuoteSearch(deps({ suppliers }), {
      companyId,
      userId,
      input: { article: 'MASK-1' },
      canSeePurchasePrice: false,
    });

    expect(created.offers.length).toBeGreaterThan(0);
    for (const offer of created.offers) {
      expect('purchasePriceKopecks' in offer).toBe(false);
      expect('marginKopecks' in offer).toBe(false);
      expect('marginPercentBp' in offer).toBe(false);
      expect(offer.retailPriceKopecks).toBeGreaterThan(0);
    }

    const visible = await getQuote(deps({ suppliers }), {
      companyId,
      searchId: created.id,
      filters: {},
      canSeePurchasePrice: true,
    });
    expect(visible?.offers[0]?.purchasePriceKopecks).toBeGreaterThan(0);
    expect(visible?.offers[0]?.marginKopecks).toBeDefined();
  });

  it('фильтры brand/inStock/kind/price/delivery и сортировка применяются к снимку', async () => {
    const { companyId, userId } = await setup();

    const created = await runQuoteSearch(deps({ suppliers: createMixedRegistry(2) }), {
      companyId,
      userId,
      input: { article: 'FILTER-1' },
      canSeePurchasePrice: true,
    });

    const byBrand = await getQuote(deps(), {
      companyId,
      searchId: created.id,
      filters: { brands: ['BOSCH'] },
      canSeePurchasePrice: true,
    });
    expect(byBrand?.offers.every((offer) => offer.brand === 'BOSCH')).toBe(true);
    expect(byBrand?.totalOffers).toBe(12);
    expect(byBrand?.appliedFilters.brands).toEqual(['BOSCH']);

    const inStock = await getQuote(deps(), {
      companyId,
      searchId: created.id,
      filters: { inStock: true },
      canSeePurchasePrice: true,
    });
    expect(inStock?.offers.every((offer) => offer.quantity > 0)).toBe(true);

    const originals = await getQuote(deps(), {
      companyId,
      searchId: created.id,
      filters: { kind: 'original' },
      canSeePurchasePrice: true,
    });
    expect(originals?.offers.every((offer) => offer.isOriginal)).toBe(true);

    const sorted = await getQuote(deps(), {
      companyId,
      searchId: created.id,
      filters: { sort: 'price_asc' },
      canSeePurchasePrice: true,
    });
    const prices = sorted?.offers.map((offer) => offer.retailPriceKopecks) ?? [];
    expect(prices).toEqual([...prices].sort((left, right) => left - right));

    const limited = await getQuote(deps(), {
      companyId,
      searchId: created.id,
      filters: { minPriceKopecks: prices[0] ?? 0, maxPriceKopecks: (prices[0] ?? 0) },
      canSeePurchasePrice: true,
    });
    expect(limited?.offers.every((offer) => offer.retailPriceKopecks === prices[0])).toBe(true);
  });

  it('неизвестный поиск → null', async () => {
    const { companyId } = await setup();
    const result = await getQuote(deps(), {
      companyId,
      searchId: crypto.randomUUID(),
      filters: {},
      canSeePurchasePrice: true,
    });
    expect(result).toBeNull();
  });
});

describe('listQuotes (история)', () => {
  it('возвращает новые сверху с totals и счётчиками источников', async () => {
    const { companyId, userId } = await setup();

    await runQuoteSearch(deps({ suppliers: createMixedRegistry(1) }), {
      companyId,
      userId,
      input: { article: 'HIST-1' },
      canSeePurchasePrice: true,
    });
    await runQuoteSearch(deps(), {
      companyId,
      userId,
      input: { article: 'HIST-2' },
      canSeePurchasePrice: true,
    });

    const items = await listQuotes(ctx.db, companyId, 20);
    expect(items).toHaveLength(2);
    expect(items[0]?.article).toBe('HIST-2');
    expect(items[0]?.status).toBe('failed');
    expect(items[1]?.article).toBe('HIST-1');
    expect(items[1]?.sourcesReady).toBe(6);
    // partkom и partkom_alt без ключей — blocked
    expect(items[1]?.sourcesBlocked).toBe(3);
    expect(items[1]?.sourcesError).toBe(1);
    expect(items[1]?.totalOffers).toBe(6);
  });
});

describe('аналоги FAPI', () => {
  it('без ключа → blocked_external без выдуманных цен', async () => {
    const { companyId, userId } = await setup();
    const created = await runQuoteSearch(deps(), {
      companyId,
      userId,
      input: { article: 'FAPI-1' },
      canSeePurchasePrice: true,
    });

    const result = await getAnalogs(deps({ fapi: createFakeFapi({ status: 'blocked_external' }) }), {
      companyId,
      searchId: created.id,
    });

    expect(result?.status).toBe('blocked_external');
  });

  it('ready: аналоги без цен, кэш и уникальный ledger по (company, requestId)', async () => {
    const { companyId, userId } = await setup();
    const created = await runQuoteSearch(deps(), {
      companyId,
      userId,
      input: { article: 'FAPI-2', brand: 'BOSCH', requestId: crypto.randomUUID() },
      canSeePurchasePrice: true,
    });

    const fapi = createFakeFapi({
      result: readyFapiResult({
        article: 'FAPI-2',
        analogs: [fapiPart('MANN-FILTER', 'W-123', 'Аналог фильтра')],
      }),
      creditsPerCall: 1,
    });
    const depsWithFapi = deps({ fapi });

    const result = await getAnalogs(depsWithFapi, { companyId, searchId: created.id });
    expect(result?.status).toBe('ready');
    if (result?.status === 'ready') {
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        brand: 'MANN-FILTER',
        article: 'W-123',
        isOriginal: false,
        rating: { positive: 0, negative: 0, manufacturerConfirmed: false, level: 'consultation' },
      });
      expect(result.items[0]).not.toHaveProperty('purchasePriceKopecks');
    }

    // Повтор не создаёт вторую запись ledger (unique company+request_id).
    await getAnalogs(depsWithFapi, { companyId, searchId: created.id });
    expect(await ctx.db.select().from(fapiCreditLedger)).toHaveLength(1);
    expect(await ctx.db.select().from(fapiCache)).toHaveLength(1);

    const cacheRow = (await ctx.db.select().from(fapiCache))[0];
    expect(cacheRow?.articleKey).toBe(normalizeArticleKey(null, 'FAPI-2'));
    expect(cacheRow?.articleKey).toContain('|');
  });

  it('неизвестный поиск → null', async () => {
    const { companyId } = await setup();
    expect(
      await getAnalogs(deps({ fapi: createFakeFapi() }), {
        companyId,
        searchId: crypto.randomUUID(),
      }),
    ).toBeNull();
  });
});

describe('FAPI: автозапрос и происхождение кроссов', () => {
  it('поиск сам запрашивает FAPI, помечает кроссы, повтор берёт кэш без кредита', async () => {
    const { companyId, userId } = await setup();
    const { fapi, calls } = createCountingFapi(
      readyFapiResult({
        article: 'OC90',
        analogs: [
          {
            ...fapiPart('BIG', 'FILTER-1', 'Аналог'),
            manufacturerDbi: '1001',
            rating: {
              positive: 2,
              negative: 0,
              manufacturerConfirmed: false,
              level: 'suitable' as const,
            },
          },
          fapiPart('SMALL', 'W-9', 'Ещё аналог'),
        ],
      }),
    );
    const suppliers = createFakeRegistry({
      rossko: {
        offers: [
          {
            brand: 'MANN',
            article: 'OC90',
            name: 'Оригинал',
            purchasePriceKopecks: 100_000,
            quantity: 1,
            deliveryDays: 0,
            supplierId: 'rossko',
            isOriginal: true,
          },
          {
            brand: 'BIG',
            article: 'FILTER-1',
            name: 'Кросс FAPI',
            purchasePriceKopecks: 50_000,
            quantity: 2,
            deliveryDays: 3,
            supplierId: 'rossko',
            isOriginal: false,
          },
          {
            brand: 'OTHER',
            article: 'NO-FAPI',
            name: 'Кросс поставщика',
            purchasePriceKopecks: 40_000,
            quantity: 1,
            deliveryDays: 2,
            supplierId: 'rossko',
            isOriginal: false,
          },
        ],
      },
    });

    const first = await runQuoteSearch(deps({ suppliers, fapi }), {
      companyId,
      userId,
      input: { article: 'OC90', requestId: crypto.randomUUID() },
      canSeePurchasePrice: true,
    });

    expect(calls()).toBe(1);
    expect(first.fapi).toEqual({ status: 'ready', analogCount: 2, matchedCount: 1 });
    expect(first.offers.find((offer) => offer.article === 'FILTER-1')?.crossSource).toBe('fapi');
    expect(first.offers.find((offer) => offer.article === 'FILTER-1')?.crossRating).toMatchObject({
      positive: 2,
      negative: 0,
      level: 'suitable',
    });
    expect(first.offers.find((offer) => offer.article === 'NO-FAPI')?.crossSource).toBe('supplier');
    expect(first.offers.find((offer) => offer.article === 'NO-FAPI')?.crossRating).toBeNull();
    expect(first.offers.find((offer) => offer.article === 'OC90')?.crossSource).toBeNull();

    const second = await runQuoteSearch(deps({ suppliers, fapi }), {
      companyId,
      userId,
      input: { article: 'OC90', requestId: crypto.randomUUID() },
      canSeePurchasePrice: true,
    });

    // Повтор того же артикула — из приватного кэша, кредит не списан.
    expect(calls()).toBe(1);
    expect(second.fapi).toEqual({ status: 'ready', analogCount: 2, matchedCount: 1 });
    expect(second.offers.find((offer) => offer.article === 'FILTER-1')?.crossRating).toMatchObject({
      positive: 2,
      level: 'suitable',
    });
    expect(await ctx.db.select().from(fapiCreditLedger)).toHaveLength(1);
  });

  it('без клиента FAPI поиск не падает: честный blocked_external, кроссы не выдаются за FAPI', async () => {
    const { companyId, userId } = await setup();

    const result = await runQuoteSearch(deps({ suppliers: createMixedRegistry(1) }), {
      companyId,
      userId,
      input: { article: 'NO-FAPI-KEY', requestId: crypto.randomUUID() },
      canSeePurchasePrice: true,
    });

    expect(result.fapi).toEqual({ status: 'blocked_external', analogCount: 0, matchedCount: 0 });
    expect(result.offers.every((offer) => offer.crossSource !== 'fapi')).toBe(true);
  });
});

describe('normalizeArticleKey', () => {
  it('нормализует бренд и артикул: normalize(brand)|normalize(article)', () => {
    expect(normalizeArticleKey('BOSCH', '04465-33450')).toBe('BOSCH|0446533450');
    expect(normalizeArticleKey(null, ' ab-12 ')).toBe('|AB12');
    expect(normalizeArticleKey('mann-filter', 'w 123')).toBe('MANNFILTER|W123');
  });
});

describe('уникальность DB', () => {
  it('quote_searches.request_id уникален в рамках компании', async () => {
    const { companyId, userId } = await setup();
    const requestId = crypto.randomUUID();

    await runQuoteSearch(deps(), {
      companyId,
      userId,
      input: { article: 'DB-UQ', requestId },
      canSeePurchasePrice: true,
    });

    const rows = await ctx.db
      .select()
      .from(quoteSearches)
      .where(eq(quoteSearches.requestId, requestId));
    expect(rows).toHaveLength(1);
  });
});

describe('маршруты поставщиков в выдаче проценки (10E)', () => {
  async function setupQuote() {
    const { companyId, userId } = await setup();
    const quote = await runQuoteSearch(deps({ suppliers: createMixedRegistry(1) }), {
      companyId,
      userId,
      input: { article: 'ART-rossko-1', brand: 'BOSCH', requestId: crypto.randomUUID() },
      canSeePurchasePrice: true,
    });
    return { companyId, userId, quote };
  }

  function rosskoOffer(quote: { readonly offers: ReadonlyArray<{ supplierId: string }> }) {
    const offer = quote.offers.find((item) => item.supplierId === 'rossko');
    if (offer === undefined) throw new Error('В выдаче нет предложения rossko');
    return offer as typeof quote.offers[number] & {
      id: string;
      brand: string;
      article: string;
      name: string;
      quantity: number;
      deliveryDays: number;
      isOriginal: boolean;
      retailPriceKopecks: number;
      purchasePriceKopecks?: number;
      presentation: unknown;
    };
  }

  async function insertRoute(
    companyId: string,
    overrides: Partial<typeof supplierRoutes.$inferInsert> = {},
  ) {
    const rows = await ctx.db
      .insert(supplierRoutes)
      .values({
        companyId,
        supplierId: 'rossko',
        name: 'Маршрут',
        code: null,
        enabled: true,
        active: true,
        priority: 0,
        warehouseIds: [],
        filters: {
          brands: { include: [], exclude: [] },
          articles: { include: [], exclude: [] },
          description: { include: [], exclude: [] },
          purchasePrice: { from: null, to: null },
          sourceMinHours: { from: null, to: null },
        },
        color: null,
        deliveryMode: 'supplier',
        deliveryMinHours: null,
        deliveryMaxHours: null,
        deliveryText: '',
        deliveryDaysMin: 0,
        deliveryDaysMax: 7,
        cutoffTime: null,
        ...overrides,
      })
      .returning();
    const row = rows[0];
    if (row === undefined) throw new Error('Не удалось создать маршрут');
    return row;
  }

  async function readQuote(companyId: string, searchId: string) {
    const quote = await getQuote(deps({ suppliers: createMixedRegistry(1) }), {
      companyId,
      searchId,
      filters: {},
      canSeePurchasePrice: true,
    });
    if (quote === null) throw new Error('Поиск не найден');
    return quote;
  }

  it('применяет название/цвет/срок маршрута, не меняя исходные поля оффера', async () => {
    const { companyId, quote } = await setupQuote();
    const before = rosskoOffer(quote);
    expect(before.presentation).toBeNull();

    await insertRoute(companyId, {
      name: 'Примероград, склад',
      color: '#AABBCC',
      priority: 5,
      deliveryMode: 'fixed',
      deliveryMinHours: 2,
      deliveryMaxHours: 30,
      filters: {
        ...EMPTY_SUPPLIER_ROUTE_FILTERS,
        brands: { include: ['BOSCH'], exclude: [] },
      },
    });

    const after = await readQuote(companyId, quote.id);
    const offer = rosskoOffer(after);
    expect(offer.presentation).toEqual({
      routeId: expect.any(String),
      routeCode: null,
      displayName: 'Примероград, склад',
      color: '#aabbcc',
      delivery: {
        mode: 'fixed',
        minHours: 2,
        maxHours: 30,
        minDays: 1,
        maxDays: 2,
        text: null,
      },
    });
    for (const field of [
      'id',
      'brand',
      'article',
      'name',
      'quantity',
      'deliveryDays',
      'isOriginal',
      'retailPriceKopecks',
      'purchasePriceKopecks',
    ] as const) {
      expect(offer[field]).toEqual(before[field]);
    }

    // Снапшот в БД не переписывается представлением.
    const stored = await ctx.db.select().from(quoteOffers).where(eq(quoteOffers.searchId, quote.id));
    const storedRossko = stored.find((row) => row.supplierId === 'rossko');
    expect(storedRossko?.name).toBe(before.name);
    expect(storedRossko?.deliveryDays).toBe(before.deliveryDays);
  });

  it('выбирает первое подходящее правило по priority', async () => {
    const { companyId, quote } = await setupQuote();
    await insertRoute(companyId, { name: 'Позднее', priority: 10 });
    await insertRoute(companyId, { name: 'Раньше', priority: 1 });

    const after = await readQuote(companyId, quote.id);
    expect(rosskoOffer(after).presentation).toMatchObject({ displayName: 'Раньше' });
  });

  it('правило с исключающим фильтром не применяется', async () => {
    const { companyId, quote } = await setupQuote();
    await insertRoute(companyId, {
      name: 'Не подходит',
      filters: {
        ...EMPTY_SUPPLIER_ROUTE_FILTERS,
        brands: { include: [], exclude: ['BOSCH'] },
      },
    });

    const after = await readQuote(companyId, quote.id);
    expect(rosskoOffer(after).presentation).toBeNull();
  });

  it('диапазоны цены и исходного срока учитывают копейки и часы', async () => {
    const { companyId, quote } = await setupQuote();
    const before = rosskoOffer(quote);
    const purchase = before.purchasePriceKopecks ?? 0;
    const hours = before.deliveryDays * 24;

    await insertRoute(companyId, {
      name: 'Диапазон',
      filters: {
        ...EMPTY_SUPPLIER_ROUTE_FILTERS,
        purchasePrice: { from: purchase, to: purchase + 1 },
        sourceMinHours: { from: hours, to: hours + 1 },
      },
    });
    const inside = await readQuote(companyId, quote.id);
    expect(rosskoOffer(inside).presentation).toMatchObject({ displayName: 'Диапазон' });
  });

  it('выключенное и архивное правило не применяется', async () => {
    const { companyId, quote } = await setupQuote();
    const route = await insertRoute(companyId, { name: 'Выключено', enabled: false, active: false });
    const disabled = await readQuote(companyId, quote.id);
    expect(rosskoOffer(disabled).presentation).toBeNull();

    await ctx.db
      .update(supplierRoutes)
      .set({ enabled: true, active: true, archivedAt: new Date() })
      .where(eq(supplierRoutes.id, route.id));
    const archived = await readQuote(companyId, quote.id);
    expect(rosskoOffer(archived).presentation).toBeNull();
  });

  it('supplier/add/text режимы срока отображаются по правилам', async () => {
    const { companyId, quote } = await setupQuote();
    const route = await insertRoute(companyId, { name: 'Режимы' });
    const sourceHours = rosskoOffer(await readQuote(companyId, quote.id)).deliveryDays * 24;

    const supplier = rosskoOffer(await readQuote(companyId, quote.id));
    expect(supplier.presentation).toMatchObject({
      delivery: { mode: 'supplier', minHours: sourceHours, maxHours: sourceHours },
    });

    await ctx.db
      .update(supplierRoutes)
      .set({ deliveryMode: 'add', deliveryMinHours: 4, deliveryMaxHours: 8 })
      .where(eq(supplierRoutes.id, route.id));
    const added = rosskoOffer(await readQuote(companyId, quote.id));
    expect(added.presentation).toMatchObject({
      delivery: {
        mode: 'add',
        minHours: sourceHours + 4,
        maxHours: sourceHours + 8,
        minDays: Math.ceil((sourceHours + 4) / 24),
      },
    });

    await ctx.db
      .update(supplierRoutes)
      .set({ deliveryMode: 'text', deliveryMinHours: null, deliveryMaxHours: null, deliveryText: 'по согласованию' })
      .where(eq(supplierRoutes.id, route.id));
    const text = rosskoOffer(await readQuote(companyId, quote.id));
    expect(text.presentation).toMatchObject({
      delivery: { mode: 'text', minHours: null, maxHours: null, text: 'по согласованию' },
    });
  });
});


describe('10E2: warehouseId в снимке и фильтр маршрутов по складам', () => {
  function warehouseOffers(): Offer[] {
    return [
      {
        brand: 'BOSCH',
        article: 'ART-WH-1',
        name: 'Склад A',
        purchasePriceKopecks: 10_000,
        quantity: 1,
        deliveryDays: 1,
        supplierId: 'rossko',
        isOriginal: true,
        warehouseId: 'wh-rossko-1',
      },
      {
        brand: 'BOSCH',
        article: 'ART-WH-2',
        name: 'Без склада',
        purchasePriceKopecks: 11_000,
        quantity: 1,
        deliveryDays: 2,
        supplierId: 'rossko',
        isOriginal: true,
      },
    ];
  }

  async function searchWithWarehouses() {
    const { companyId, userId } = await setup();
    const suppliers = createFakeRegistry({ rossko: { offers: warehouseOffers() } });
    const quote = await runQuoteSearch(deps({ suppliers }), {
      companyId,
      userId,
      input: { article: 'ART-WH-1', brand: 'BOSCH', requestId: crypto.randomUUID() },
      canSeePurchasePrice: true,
    });

    return { companyId, userId, quote };
  }

  async function insertWarehouseRoute(
    companyId: string,
    warehouseIds: readonly string[],
    overrides: Partial<typeof supplierRoutes.$inferInsert> = {},
  ) {
    const rows = await ctx.db
      .insert(supplierRoutes)
      .values({
        companyId,
        supplierId: 'rossko',
        name: 'Маршрут склада',
        code: null,
        enabled: true,
        active: true,
        priority: 0,
        warehouseIds: [...warehouseIds],
        filters: EMPTY_SUPPLIER_ROUTE_FILTERS,
        color: null,
        deliveryMode: 'supplier',
        deliveryMinHours: null,
        deliveryMaxHours: null,
        deliveryText: '',
        deliveryDaysMin: 0,
        deliveryDaysMax: 7,
        cutoffTime: null,
        ...overrides,
      })
      .returning();
    const row = rows[0];
    if (row === undefined) throw new Error('Не удалось создать маршрут');
    return row;
  }

  async function readStoredQuote(companyId: string, searchId: string) {
    const quote = await getQuote(deps({ suppliers: createFakeRegistry() }), {
      companyId,
      searchId,
      filters: {},
      canSeePurchasePrice: true,
    });
    if (quote === null) throw new Error('Поиск не найден');
    return quote;
  }

  function offerByArticle(
    quote: { readonly offers: ReadonlyArray<{ readonly article: string; readonly presentation: unknown; readonly warehouseId: string | null }> },
    article: string,
  ) {
    const offer = quote.offers.find((item) => item.article === article);
    if (offer === undefined) throw new Error(`В выдаче нет ${article}`);
    return offer;
  }

  it('снапшот сохраняет warehouseId из Offer и отдаёт его в DTO; null безопасен', async () => {
    const { quote } = await searchWithWarehouses();

    expect(offerByArticle(quote, 'ART-WH-1').warehouseId).toBe('wh-rossko-1');
    expect(offerByArticle(quote, 'ART-WH-2').warehouseId).toBeNull();

    const rows = await ctx.db
      .select()
      .from(quoteOffers)
      .where(eq(quoteOffers.searchId, quote.id));
    const storedWith = rows.find((row) => row.article === 'ART-WH-1');
    const storedWithout = rows.find((row) => row.article === 'ART-WH-2');
    expect(storedWith?.warehouseId).toBe('wh-rossko-1');
    expect(storedWithout?.warehouseId).toBeNull();
  });

  it('маршрут по warehouseIds: пусто = все, точное совпадение, null не совпадает', async () => {
    const { companyId, quote } = await searchWithWarehouses();

    // Пустой список складов применяется к обоим предложениям.
    const route = await insertWarehouseRoute(companyId, []);
    const all = await readStoredQuote(companyId, quote.id);
    expect(offerByArticle(all, 'ART-WH-1').presentation).toMatchObject({ displayName: 'Маршрут склада' });
    expect(offerByArticle(all, 'ART-WH-2').presentation).toMatchObject({ displayName: 'Маршрут склада' });

    // Непустой список требует точного совпадения: null-склад не подходит.
    await ctx.db
      .update(supplierRoutes)
      .set({ warehouseIds: ['wh-rossko-1'] })
      .where(eq(supplierRoutes.id, route.id));
    const matching = await readStoredQuote(companyId, quote.id);
    expect(offerByArticle(matching, 'ART-WH-1').presentation).toMatchObject({
      displayName: 'Маршрут склада',
    });
    expect(offerByArticle(matching, 'ART-WH-2').presentation).toBeNull();

    // Чужой склад не совпадает ни с одним предложением.
    await ctx.db
      .update(supplierRoutes)
      .set({ warehouseIds: ['wh-other'] })
      .where(eq(supplierRoutes.id, route.id));
    const foreign = await readStoredQuote(companyId, quote.id);
    expect(offerByArticle(foreign, 'ART-WH-1').presentation).toBeNull();
    expect(offerByArticle(foreign, 'ART-WH-2').presentation).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';

import {
  buildAdsXml,
  buildDiff,
  buildProductKey,
  buildStockXml,
  computeGuards,
  deduplicateOffers,
  escapeXmlText,
  formatAvitoPrice,
  filterOffers,
  normalizeAvitoDefinition,
  previewItem,
  renderTemplate,
  type AvitoDefinition,
  type CandidateOffer,
  type GenerationManifestItem,
  mapBodySparePartType,
  mapEngineSparePartType,
  mapSparePartType,
  mapTransmissionSparePartType,
  sanitizeOem,
} from './domain.js';

function definition(overrides: Record<string, unknown> = {}): AvitoDefinition {
  const base = {
    priceProfileId: '00000000-0000-4000-8000-000000000001',
    priceProfileVersion: 1,
    sources: [
      { sourceId: '00000000-0000-4000-8000-000000000002', warehouseIds: [] },
    ],
    filters: {
      retailPriceMinKopecks: null,
      retailPriceMaxKopecks: null,
      brandsInclude: [],
      brandsExclude: [],
      minimumGuaranteedQuantity: null,
      maxSourceAgeHours: null,
    },
    dedup: { mode: 'price_stock_delivery' },
    content: {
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
      photoSource: 'price',
      requirePhotos: false,
    },
    maxDropPercent: 100,
  };

  return normalizeAvitoDefinition({ ...base, ...overrides });
}

function offer(overrides: Partial<CandidateOffer> = {}): CandidateOffer {
  return {
    offerId: 'offer-1',
    sourceId: '00000000-0000-4000-8000-000000000002',
    versionId: '00000000-0000-4000-8000-000000000003',
    sourceVersionCreatedAt: new Date('2026-11-08T00:00:00Z'),
    brand: 'BOSCH',
    article: 'A-1',
    purchasePriceKopecks: 100_000,
    currency: 'RUB',
    quantity: 5,
    deliveryDays: 2,
    retailPriceKopecks: 110_000,
    priceKopecks: 110_000,
    productKey: buildProductKey({ brand: 'BOSCH', article: 'A-1', condition: 'Новое' }),
    ...overrides,
  };
}

function withKey<T extends CandidateOffer>(value: T, condition = 'Новое'): T {
  return {
    ...value,
    productKey: buildProductKey({ brand: value.brand, article: value.article, condition }),
  };
}

describe('10G1 definition: валидация и шаблоны', () => {
  it('коды WH/PHOTO/TEMPLATE и source sort', () => {
    const wh = () => definition({ sources: [{ sourceId: '00000000-0000-4000-8000-000000000002', warehouseIds: ['w'] }] });
    expect(wh).toThrow(/Фильтр по складам/u);

    const sourceA = '00000000-0000-4000-8000-00000000000b';
    const sourceB = '00000000-0000-4000-8000-00000000000a';
    const normalized = definition({
      sources: [
        { sourceId: sourceA, warehouseIds: [] },
        { sourceId: sourceB, warehouseIds: [] },
      ],
    });
    expect(normalized.sources.map((source) => source.sourceId)).toEqual([sourceB, sourceA]);
  });

  it('HTML strip, подстановка переменных, XML escape и productKey', () => {
    const text = renderTemplate('<b>{brand}</b> {article} & {price}', {
      article: 'A-1',
      brand: 'BOSCH',
      priceKopecks: 123_456,
      condition: 'Новое',
      availability: 'В наличии',
    });
    expect(text).toBe('BOSCH A-1 & 1234.56');
    const multiline = renderTemplate(
      '{brand} {article}\n\nНаличие: {availability}\n\nПозвоните нам',
      {
        article: 'A-1',
        brand: 'BOSCH',
        priceKopecks: 123_456,
        condition: 'Новое',
        availability: 'В наличии',
      },
      true,
    );
    expect(multiline).toBe('BOSCH A-1\n\nНаличие: В наличии\n\nПозвоните нам');
    const named = renderTemplate('{productName}', {
      article: 'A-1',
      brand: 'BOSCH',
      priceKopecks: 123_456,
      condition: 'Новое',
      availability: 'В наличии',
      productName: 'Рычаг подвески | перед лев |',
    });
    expect(named).toBe('Рычаг подвески, перед лев');
    expect(formatAvitoPrice(123_456)).toBe('1234.56');
    expect(formatAvitoPrice(100_000)).toBe('1000.00');
    expect(escapeXmlText('BOSCH & CO <x>')).toBe('BOSCH &amp; CO &lt;x&gt;');

    const key = buildProductKey({ brand: 'bosch', article: 'a-1', condition: 'Новое' });
    expect(key).toBe(buildProductKey({ brand: 'BOSCH', article: 'A-1', condition: 'новое' }));
    expect(key).not.toContain('110000');
  });

  it('formatAvitoPrice: ровно XX.YY из копеек, без округления до рублей', () => {
    expect(formatAvitoPrice(0)).toBe('0.00');
    expect(formatAvitoPrice(1)).toBe('0.01');
    expect(formatAvitoPrice(5)).toBe('0.05');
    expect(formatAvitoPrice(99)).toBe('0.99');
    expect(formatAvitoPrice(100)).toBe('1.00');
    expect(formatAvitoPrice(101)).toBe('1.01');
    expect(formatAvitoPrice(110_000)).toBe('1100.00');
    expect(formatAvitoPrice(55_055)).toBe('550.55');
    expect(formatAvitoPrice(57_307)).toBe('573.07');
    expect(formatAvitoPrice(114_500)).toBe('1145.00');
    expect(formatAvitoPrice(123_456)).toBe('1234.56');
    expect(formatAvitoPrice(Number.MAX_SAFE_INTEGER)).toBe('90071992547409.91');
    // Отрицательные цены отсекает guard price_invalid; форматтер защитно не выводит минус.
    expect(formatAvitoPrice(-1)).toBe('0.00');
    expect(formatAvitoPrice(-123_456)).toBe('0.00');
  });
});

describe('10G1 фильтры и дедупликация', () => {
  it('фильтры: min/max включительно, exclude приоритет, unknown остаток исключён', () => {
    const filtered = filterOffers({
      definition: definition({
        filters: {
          retailPriceMinKopecks: 110_000,
          retailPriceMaxKopecks: 110_000,
          brandsInclude: ['bosch', 'MANN'],
          brandsExclude: ['mann'],
          minimumGuaranteedQuantity: 1,
          maxSourceAgeHours: null,
        },
      }),
      offers: [
        offer(),
        offer({ offerId: 'o2', brand: 'MANN' }),
        offer({ offerId: 'o3', brand: 'BOSCH', retailPriceKopecks: 110_001, priceKopecks: 110_001 }),
        offer({ offerId: 'o4', brand: 'BOSCH', article: 'A-2', quantity: null }),
        offer({ offerId: 'o5', brand: 'BOSCH', article: 'A-3', currency: 'USD' }),
      ],
      now: new Date('2026-11-08T12:00:00Z'),
    });

    expect(filtered.candidates.map((candidate) => candidate.offerId)).toEqual(['offer-1']);
    expect(filtered.reasons).toMatchObject({
      brand_excluded: 1,
      price_above_max: 1,
      quantity_unknown: 1,
      price_currency: 1,
    });
  });

  it('dedup: price_stock_delivery и delivery_price_stock, известное количество раньше', () => {
    const key = buildProductKey({ brand: 'BOSCH', article: 'A-1', condition: 'Новое' });
    const priceFirst = withKey(offer({ offerId: 'cheap', retailPriceKopecks: 100_000, priceKopecks: 100_000, quantity: 1, deliveryDays: 5 }));
    const stockFirst = withKey(offer({ offerId: 'stock', retailPriceKopecks: 101_000, priceKopecks: 101_000, quantity: 10, deliveryDays: 5 }));
    const fast = withKey(offer({ offerId: 'fast', retailPriceKopecks: 105_000, priceKopecks: 105_000, quantity: 2, deliveryDays: 1 }));

    const priceMode = deduplicateOffers([priceFirst, stockFirst, fast], 'price_stock_delivery');
    expect(priceMode.winners[0]?.offerId).toBe('cheap');
    expect(priceMode.duplicates).toBe(2);

    const deliveryMode = deduplicateOffers([priceFirst, stockFirst, fast], 'delivery_price_stock');
    expect(deliveryMode.winners[0]?.offerId).toBe('fast');
    expect(priceMode.winners[0]?.productKey).toBe(key);
  });
});

describe('10G1 XML/report/diff/guards', () => {
  it('ads XML детерминирован, экранирует, без закупки/секретов', () => {
    const rows = [
      {
        adId: '0123456789abcdef01234567',
        productKey: 'k1',
        priceKopecks: 110_000,
        title: 'BOSCH A-1',
        description: 'BOSCH A-1 — 1100.00',
        brand: 'BOSCH & CO',
        category: 'Запчасти',
        goodsType: '',
        adType: '',
        condition: 'Новое',
        availability: 'В наличии',
        managerName: '',
        contactPhone: '',
        address: 'Москва',
      },
    ];
    const first = buildAdsXml(rows).xml;
    const second = buildAdsXml(rows).xml;

    expect(first).toBe(second);
    expect(first).toContain('<Ads formatVersion="3" target="Avito.ru">');
    expect(first).toContain('<Price>1100.00</Price>');
    expect(first).toContain('BOSCH &amp; CO');
    expect(first).not.toContain('<GoodsType>');
    expect(first).not.toContain('100000');
  });

  it('ads XML: цена XX.YY из копеек (ноль, копейки, крупная сумма) совпадает с превью', () => {
    const row = (adId: string, priceKopecks: number) => ({
      adId,
      productKey: `key-${adId}`,
      priceKopecks,
      title: `BOSCH A-${adId}`,
      description: `BOSCH A-${adId}`,
      brand: 'BOSCH',
      category: 'Запчасти',
      goodsType: '',
      adType: '',
      condition: 'Новое',
      availability: 'В наличии',
      managerName: '',
      contactPhone: '',
      address: 'Москва',
    });
    const rows = [
      row('a'.repeat(24), 0),
      row('b'.repeat(24), 1),
      row('c'.repeat(24), 100),
      row('d'.repeat(24), 55_055),
      row('e'.repeat(24), 114_500),
      row('f'.repeat(24), Number.MAX_SAFE_INTEGER),
    ];
    const { xml } = buildAdsXml(rows);
    const xmlPrices = [...xml.matchAll(/<Price>([^<]+)<\/Price>/gu)].map((match) => match[1] ?? '');

    expect(xmlPrices).toEqual(['0.00', '0.01', '1.00', '550.55', '1145.00', '90071992547409.91']);
    expect(xmlPrices).toEqual(rows.map((item) => previewItem(item).price));
    expect(xmlPrices.every((price) => /^\d+\.\d{2}$/u.test(price))).toBe(true);
    // Старое округление до целых рублей (551, 1145, 1235) в XML больше не попадает.
    expect(xml).not.toMatch(/<Price>\d+<\/Price>/u);
  });

  it('stock XML: unknown не 0, исчезнувший 0, clamp 999999', () => {
    const result = buildStockXml({
      date: new Date('2026-11-08T10:00:00.123Z'),
      baseManifest: [
        { adId: 'a'.repeat(24), productKey: 'k1' },
        { adId: 'b'.repeat(24), productKey: 'k2' },
        { adId: 'c'.repeat(24), productKey: 'k3' },
      ],
      stockByProductKey: new Map<string, number | 'unknown'>([
        ['k1', 5],
        ['k2', 'unknown'],
        ['k3', 1_500_000],
      ]),
    });

    expect(result.xml).toContain('date="2026-11-08T10:00:00Z"');
    expect(result.xml).toContain(`<id>${'a'.repeat(24)}</id>\n    <stock>5</stock>`);
    expect(result.xml).not.toContain('b'.repeat(24));
    expect(result.xml).toContain(`<id>${'c'.repeat(24)}</id>\n    <stock>999999</stock>`);
  });

  it('diff и guards', () => {
    const previous: GenerationManifestItem[] = [
      { adId: '1', productKey: 'k1', priceKopecks: 100, stock: null },
      { adId: '2', productKey: 'k2', priceKopecks: 200, stock: null },
      { adId: '3', productKey: 'k3', priceKopecks: 300, stock: null },
    ];
    const current: GenerationManifestItem[] = [
      { adId: '1', productKey: 'k1', priceKopecks: 150, stock: null },
      { adId: '4', productKey: 'k4', priceKopecks: 400, stock: null },
    ];
    const diff = buildDiff(current, previous);
    expect(diff).toMatchObject({ added: 1, removed: 2, priceChanged: 1, previousCount: 3 });
    expect(diff.dropPercent).toBeCloseTo(33.33, 2);

    const guards = computeGuards({
      definition: definition({ maxDropPercent: 10, content: { ...definition().content, address: '' } }),
      generated: 2,
      diff,
      sourceNotReady: false,
      sourceStale: false,
    });
    expect(guards.map((guard) => guard.code)).toEqual(
      expect.arrayContaining(['address_missing', 'drop_over_limit']),
    );
  });
});

describe('Avito SparePartType/OEM', () => {
  it('маппит названия в допустимые SparePartType', () => {
    expect(mapSparePartType('Рычаг подвески передний левый')).toBe('Подвеска');
    expect(mapSparePartType('Фара LED левая')).toBe('Автосвет');
    expect(mapSparePartType('Тормозные колодки')).toBe('Тормозная система');
    expect(mapSparePartType('Радиатор охлаждения')).toBe('Система охлаждения');
    expect(mapSparePartType(null)).toBe('Подвеска');
  });

  it('чистит OEM до допустимого формата', () => {
    expect(sanitizeOem('SL-6340L')).toBe('SL-6340L');
    expect(sanitizeOem('арт 123/45')).toBe('12345');
    expect(sanitizeOem('Русский')).toBe('NA');
    expect(sanitizeOem('a'.repeat(80))).toHaveLength(50);
  });

  it('возвращает подтверждённый TransmissionSparePartType', () => {
    expect(mapTransmissionSparePartType('Сцепление в сборе')).toBe('КПП в сборе');
    expect(mapTransmissionSparePartType('Карданный вал')).toBe('КПП в сборе');
    expect(mapTransmissionSparePartType(null)).toBe('КПП в сборе');
  });

  it('маппит тип детали двигателя', () => {
    expect(mapEngineSparePartType('Ремень поликлиновой')).toBe('Приводные ремни, натяжители');
    expect(mapEngineSparePartType('Прокладка впускного коллектора')).toBe('Прокладки и ремкомплекты');
    expect(mapEngineSparePartType('Комплект цепи ГРМ')).toBe('Ремни, цепи, элементы ГРМ');
    expect(mapEngineSparePartType(null)).toBe('Двигатель в сборе');
  });

  it('маппит тип детали кузова', () => {
    expect(mapBodySparePartType('Чехол-тент на автомобиль')).toBe('Защита');
    expect(mapBodySparePartType('Бампер передний')).toBe('Бамперы');
    expect(mapBodySparePartType(null)).toBe('Кузов по частям');
  });
});

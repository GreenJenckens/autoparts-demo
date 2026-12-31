import { describe, expect, it } from 'vitest';

import {
  applySupplierRoutesToOffer,
  routeDeliveryPresentation,
  routeMatchesOffer,
  sortSupplierRouteRules,
  type RouteMatchOffer,
  type SupplierRouteRule,
} from './supplier-routes.js';

const HOUR = 1;

function offer(overrides: Partial<RouteMatchOffer> = {}): RouteMatchOffer {
  return {
    supplierId: 'rossko',
    brand: 'MANN',
    article: 'OC47',
    name: 'Фильтр масляный',
    purchasePriceKopecks: 12_345,
    deliveryDays: 2,
    warehouseId: 'wh-1',
    ...overrides,
  };
}

function rule(overrides: Partial<SupplierRouteRule> = {}): SupplierRouteRule {
  return {
    id: 'route-1',
    supplierId: 'rossko',
    code: 'R-1',
    displayName: 'Примероград, склад',
    priority: 10,
    enabled: true,
    archivedAt: null,
    warehouseIds: [],
    filters: {
      brands: { include: [], exclude: [] },
      articles: { include: [], exclude: [] },
      description: { include: [], exclude: [] },
      purchasePrice: { from: null, to: null },
      sourceMinHours: { from: null, to: null },
    },
    color: null,
    delivery: { mode: 'supplier', minHours: null, maxHours: null, text: '' },
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    version: 1,
    ...overrides,
  };
}

describe('сопоставление маршрута с предложением', () => {
  it('выключенный, архивный и чужой маршрут не применяется', () => {
    expect(routeMatchesOffer(offer(), rule({ enabled: false }))).toBe(false);
    expect(routeMatchesOffer(offer(), rule({ archivedAt: new Date() }))).toBe(false);
    expect(routeMatchesOffer(offer(), rule({ supplierId: 'voskhod' }))).toBe(false);
  });

  it('пустой список складов означает все склады', () => {
    expect(routeMatchesOffer(offer(), rule({ warehouseIds: [] }))).toBe(true);
  });

  it('непустой список складов требует точного совпадения исходного warehouseId', () => {
    expect(routeMatchesOffer(offer({ warehouseId: 'wh-1' }), rule({ warehouseIds: ['wh-1'] }))).toBe(true);
    expect(routeMatchesOffer(offer({ warehouseId: 'wh-2' }), rule({ warehouseIds: ['wh-1'] }))).toBe(false);
    // Нормализованное предложение без склада не подтверждает склад маршрута.
    expect(routeMatchesOffer(offer({ warehouseId: undefined }), rule({ warehouseIds: ['wh-1'] }))).toBe(false);
  });

  it('бренд/артикул: include пуст = любой, exclude сильнее, Unicode NFC и регистр не значимы', () => {
    expect(routeMatchesOffer(offer({ brand: 'mann' }), rule())).toBe(true);

    const include = rule({
      filters: {
        ...rule().filters,
        brands: { include: ['манн'], exclude: [] },
      },
    });
    expect(routeMatchesOffer(offer({ brand: 'МАНН' }), include)).toBe(true);
    expect(routeMatchesOffer(offer({ brand: 'BOSCH' }), include)).toBe(false);

    const exclude = rule({
      filters: {
        ...rule().filters,
        brands: { include: ['MANN', 'BOSCH'], exclude: [' mann '] },
      },
    });
    expect(routeMatchesOffer(offer(), exclude)).toBe(false);

    const articleExact = rule({
      filters: {
        ...rule().filters,
        articles: { include: ['OC47'], exclude: [] },
      },
    });
    expect(routeMatchesOffer(offer({ article: ' oc47 ' }), articleExact)).toBe(true);
    expect(routeMatchesOffer(offer({ article: 'OC470' }), articleExact)).toBe(false);
  });

  it('описание фильтруется по вхождению без regex', () => {
    const contains = rule({
      filters: {
        ...rule().filters,
        description: { include: ['маслян'], exclude: [] },
      },
    });
    expect(routeMatchesOffer(offer(), contains)).toBe(true);
    expect(routeMatchesOffer(offer({ name: 'Фильтр воздушный' }), contains)).toBe(false);

    const excluded = rule({
      filters: {
        ...rule().filters,
        description: { include: [], exclude: ['маслян'] },
      },
    });
    expect(routeMatchesOffer(offer(), excluded)).toBe(false);

    const regexLike = rule({
      filters: {
        ...rule().filters,
        description: { include: ['.*'], exclude: [] },
      },
    });
    expect(routeMatchesOffer(offer(), regexLike)).toBe(false);
  });

  it('диапазон закупочной цены: нижняя включена, верхняя исключена', () => {
    const from = rule({
      filters: { ...rule().filters, purchasePrice: { from: 12_345, to: null } },
    });
    expect(routeMatchesOffer(offer({ purchasePriceKopecks: 12_345 }), from)).toBe(true);
    expect(routeMatchesOffer(offer({ purchasePriceKopecks: 12_344 }), from)).toBe(false);

    const to = rule({
      filters: { ...rule().filters, purchasePrice: { from: null, to: 12_345 } },
    });
    expect(routeMatchesOffer(offer({ purchasePriceKopecks: 12_344 }), to)).toBe(true);
    expect(routeMatchesOffer(offer({ purchasePriceKopecks: 12_345 }), to)).toBe(false);
  });

  it('диапазон исходного срока считается в часах из исходных дней', () => {
    // deliveryDays = 2 → исходный минимум 48 часов.
    const from = rule({
      filters: { ...rule().filters, sourceMinHours: { from: 48, to: null } },
    });
    expect(routeMatchesOffer(offer({ deliveryDays: 2 }), from)).toBe(true);
    expect(routeMatchesOffer(offer({ deliveryDays: 1 }), from)).toBe(false);

    const to = rule({
      filters: { ...rule().filters, sourceMinHours: { from: null, to: 48 } },
    });
    expect(routeMatchesOffer(offer({ deliveryDays: 1 }), to)).toBe(true);
    expect(routeMatchesOffer(offer({ deliveryDays: 2 }), to)).toBe(false);
  });
});

describe('порядок применения маршрутов', () => {
  it('priority по возрастанию, затем createdAt, затем id', () => {
    const rules = [
      rule({ id: 'b', priority: 5, createdAt: new Date('2026-11-02T00:00:00.000Z') }),
      rule({ id: 'a', priority: 5, createdAt: new Date('2026-11-01T00:00:00.000Z') }),
      rule({ id: 'c', priority: 1, createdAt: new Date('2026-11-03T00:00:00.000Z') }),
      rule({ id: 'd', priority: 5, createdAt: new Date('2026-11-01T00:00:00.000Z') }),
    ];
    expect(sortSupplierRouteRules(rules).map((item) => item.id)).toEqual(['c', 'a', 'd', 'b']);
    // Исходный массив не мутируется.
    expect(rules.map((item) => item.id)).toEqual(['b', 'a', 'c', 'd']);
  });

  it('применяется первое подходящее правило по порядку', () => {
    const rules = sortSupplierRouteRules([
      rule({ id: 'wide', priority: 10, displayName: 'Широкое' }),
      rule({
        id: 'narrow',
        priority: 1,
        displayName: 'Узкое',
        filters: {
          ...rule().filters,
          brands: { include: ['BOSCH'], exclude: [] },
        },
      }),
    ]);
    const presentation = applySupplierRoutesToOffer(offer(), rules);
    expect(presentation?.routeId).toBe('wide');
    expect(presentation?.displayName).toBe('Широкое');
  });
});

describe('представление срока', () => {
  it('supplier — исходный срок в часах и днях', () => {
    const presentation = routeDeliveryPresentation(offer({ deliveryDays: 3 }), rule());
    expect(presentation).toEqual({
      mode: 'supplier',
      minHours: 72,
      maxHours: 72,
      minDays: 3,
      maxDays: 3,
      text: null,
    });
  });

  it('fixed — заданный срок в часах, дни округлены вверх', () => {
    const presentation = routeDeliveryPresentation(
      offer(),
      rule({ delivery: { mode: 'fixed', minHours: 2, maxHours: 30, text: '' } }),
    );
    expect(presentation).toEqual({
      mode: 'fixed',
      minHours: 2,
      maxHours: 30,
      minDays: 1,
      maxDays: 2,
      text: null,
    });
  });

  it('add — прибавляет время перевозки к исходному сроку', () => {
    const presentation = routeDeliveryPresentation(
      offer({ deliveryDays: 2 }),
      rule({ delivery: { mode: 'add', minHours: 4, maxHours: 8, text: '' } }),
    );
    expect(presentation).toEqual({
      mode: 'add',
      minHours: 52,
      maxHours: 56,
      minDays: 3,
      maxDays: 3,
      text: null,
    });
  });

  it('text — только текстовое обозначение срока', () => {
    const presentation = routeDeliveryPresentation(
      offer(),
      rule({ delivery: { mode: 'text', minHours: null, maxHours: null, text: 'по согласованию' } }),
    );
    expect(presentation).toEqual({
      mode: 'text',
      minHours: null,
      maxHours: null,
      minDays: null,
      maxDays: null,
      text: 'по согласованию',
    });
  });

  it('некорректный цвет не попадает в представление', () => {
    const presentation = applySupplierRoutesToOffer(offer(), [rule({ color: 'red' })]);
    expect(presentation?.color).toBeNull();
  });
});

describe('неизменяемость исходного предложения', () => {
  it('применение маршрута не мутирует исходные поля предложения', () => {
    const source = offer();
    const snapshot = { ...source };
    const presentation = applySupplierRoutesToOffer(source, [
      rule({
        color: '#112233',
        displayName: 'Примероград',
        delivery: { mode: 'fixed', minHours: 1, maxHours: 2, text: '' },
      }),
    ]);
    expect(source).toEqual(snapshot);
    expect(presentation?.displayName).toBe('Примероград');
    expect(presentation?.color).toBe('#112233');
    expect(presentation?.delivery.minHours).toBe(1);
    // Предложение без маршрута возвращает null, а не изменённую копию.
    expect(applySupplierRoutesToOffer(offer(), [])).toBeNull();
  });
});

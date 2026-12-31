import { AppError } from '@autopartsdemo/core';
import { describe, expect, it } from 'vitest';

import type { SiteOffer, SiteOffersResult } from '../site-offers.js';
import {
  AI_MAX_CANDIDATES,
  AI_NO_CANDIDATES_WARNING,
  AI_NO_OFFERS_WARNING,
  AI_NON_OEM_FILTERED_WARNING,
  AI_PARTIAL_OFFERS_WARNING,
} from './config.js';
import type { AiSelectionCandidate } from './selection.js';
import { bestOfferOf, selectParts, type SiteOffersLoaderInput } from './selection.js';

function offer(overrides: Partial<SiteOffer> = {}): SiteOffer {
  return {
    brand: 'BOSCH',
    article: 'F-1',
    name: 'Фильтр масляный Bosch F-1',
    retailPriceKopecks: 10_000,
    quantity: 3,
    deliveryDays: 2,
    isOriginal: false,
    ...overrides,
  };
}

function offersResult(offers: readonly SiteOffer[], overrides: Partial<SiteOffersResult> = {}): SiteOffersResult {
  return {
    availability: offers.some((entry) => entry.quantity > 0) ? 'in_stock' : 'order',
    offers,
    photo: null,
    yandexUrl: 'https://yandex.ru/images/search?text=BOSCH%20F-1',
    fetchedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function candidate(overrides: Partial<AiSelectionCandidate> = {}): AiSelectionCandidate {
  return {
    brand: 'BOSCH',
    article: 'F-1',
    kind: 'oem',
    reason: 'Подходит по номеру кузова',
    confidence: 'high',
    ...overrides,
  };
}

describe('bestOfferOf: минимальная розница, затем минимальный срок', () => {
  it('выбирает минимальную цену; при равенстве — минимальный deliveryDays', () => {
    const expensiveFast = offer({ name: 'Дорогой', retailPriceKopecks: 15_000, deliveryDays: 1 });
    const cheapSlow = offer({ name: 'Дешёвый-долгий', retailPriceKopecks: 9_000, deliveryDays: 7 });
    const cheapFast = offer({ name: 'Дешёвый-быстрый', retailPriceKopecks: 9_000, deliveryDays: 2 });
    expect(bestOfferOf([expensiveFast, cheapSlow, cheapFast])?.name).toBe('Дешёвый-быстрый');
    expect(bestOfferOf([cheapFast, expensiveFast])?.name).toBe('Дешёвый-быстрый');
  });

  it('при полном равенстве цены и срока остаётся первый; пустой список → null', () => {
    const first = offer({ name: 'Первый', retailPriceKopecks: 5_000, deliveryDays: 2 });
    const second = offer({ name: 'Второй', retailPriceKopecks: 5_000, deliveryDays: 2 });
    expect(bestOfferOf([first, second])?.name).toBe('Первый');
    expect(bestOfferOf([])).toBeNull();
  });
});

describe('selectParts: только реальные офферы, без данных ИИ о цене/названии', () => {
  it('возвращает DTO: name/bestOffer/offers из офферов, id ai-N, без supplierId/закупки', async () => {
    const calls: SiteOffersLoaderInput[] = [];
    const expensive = {
      ...offer({ name: 'Дорогой аналог', retailPriceKopecks: 19_000, deliveryDays: 1 }),
      supplierId: 'rossko',
      purchasePriceKopecks: 14_960,
    } as SiteOffer;
    const best = {
      ...offer({ name: 'Лучший реальный оффер', retailPriceKopecks: 12_000, deliveryDays: 2, quantity: 4 }),
      supplierId: 'voskhod',
      purchasePriceKopecks: 9_449,
    } as SiteOffer;
    const slowSamePrice = offer({ name: 'Тот же ценник, дольше', retailPriceKopecks: 12_000, deliveryDays: 4 });
    const photo = { sha256: 'a'.repeat(64), mime: 'image/jpeg' };
    const yandexUrl = 'https://yandex.ru/images/search?text=BOSCH%20F-1';

    const result = await selectParts({
      candidates: [
        // Лишние поля name/price от ИИ (как будто модель их вернула) не должны попасть в результат.
        { ...candidate(), brand: ' bosch ', article: ' f-1 ', name: 'ИИ-НАЗВАНИЕ', price: 1 } as AiSelectionCandidate,
        candidate({ brand: 'MANN', article: 'F-2' }),
      ],
      loadOffers: async (input) => {
        calls.push(input);
        if (input.brand === 'BOSCH') {
          return offersResult([expensive, slowSamePrice, best], { availability: 'in_stock', photo, yandexUrl });
        }
        return offersResult([]);
      },
    });

    expect(calls).toEqual([
      { brand: 'BOSCH', article: 'F-1' },
      { brand: 'MANN', article: 'F-2' },
    ]);
    expect(result.warnings).toEqual([]);
    expect(result.items).toHaveLength(1);
    const item = result.items[0]!;
    expect(item).toEqual({
      id: 'ai-1',
      brand: 'BOSCH',
      article: 'F-1',
      name: 'Лучший реальный оффер',
      kind: 'oem',
      reason: 'Подходит по номеру кузова',
      confidence: 'high',
      availability: 'in_stock',
      offers: [
        {
          brand: 'BOSCH',
          article: 'F-1',
          name: 'Дорогой аналог',
          retailPriceKopecks: 19_000,
          quantity: 3,
          deliveryDays: 1,
          isOriginal: false,
        },
        {
          brand: 'BOSCH',
          article: 'F-1',
          name: 'Тот же ценник, дольше',
          retailPriceKopecks: 12_000,
          quantity: 3,
          deliveryDays: 4,
          isOriginal: false,
        },
        {
          brand: 'BOSCH',
          article: 'F-1',
          name: 'Лучший реальный оффер',
          retailPriceKopecks: 12_000,
          quantity: 4,
          deliveryDays: 2,
          isOriginal: false,
        },
      ],
      bestOffer: {
        brand: 'BOSCH',
        article: 'F-1',
        name: 'Лучший реальный оффер',
        retailPriceKopecks: 12_000,
        quantity: 4,
        deliveryDays: 2,
        isOriginal: false,
      },
      photo,
      yandexUrl,
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('ИИ-НАЗВАНИЕ');
    expect(serialized).not.toContain('supplierId');
    expect(serialized).not.toContain('purchasePriceKopecks');
    expect(serialized).not.toContain('rossko');
    expect(serialized).not.toContain('14_960');
  });

  it('дедуплицирует кандидатов (регистр/пробелы), отбрасывает невалидные и режет до 5', async () => {
    const calls: SiteOffersLoaderInput[] = [];
    const candidates: AiSelectionCandidate[] = [
      candidate({ brand: 'BOSCH', article: 'F-1' }),
      candidate({ brand: ' bosch ', article: ' f-1 ' }),
      candidate({ brand: '', article: 'NO-BRAND' }),
      candidate({ brand: 'BAD|BRAND', article: 'F-X' }),
      candidate({ brand: 'MANN', article: 'F-2' }),
      candidate({ brand: 'FEBI', article: 'F-3' }),
      candidate({ brand: 'LEMFORDER', article: 'F-4' }),
      candidate({ brand: 'TRW', article: 'F-5' }),
      candidate({ brand: 'SACHS', article: 'F-6' }),
      candidate({ brand: 'X'.repeat(121), article: 'TOO-LONG' }),
    ];
    const result = await selectParts({
      candidates,
      loadOffers: async (input) => {
        calls.push(input);
        return offersResult([
          offer({ brand: input.brand, article: input.article, name: `${input.brand} ${input.article}` }),
        ]);
      },
    });

    expect(calls).toHaveLength(AI_MAX_CANDIDATES);
    expect(calls.map((call) => `${call.brand}|${call.article}`)).toEqual([
      'BOSCH|F-1',
      'MANN|F-2',
      'FEBI|F-3',
      'LEMFORDER|F-4',
      'TRW|F-5',
    ]);
    expect(result.items.map((item) => item.id)).toEqual(['ai-1', 'ai-2', 'ai-3', 'ai-4', 'ai-5']);
    expect(result.items.map((item) => item.article)).toEqual(['F-1', 'F-2', 'F-3', 'F-4', 'F-5']);
    expect(result.warnings).toEqual([]);
  });

  it('нет кандидатов от ИИ → 200 items:[] + AI_NO_CANDIDATES_WARNING, загрузчик не вызывается', async () => {
    let called = 0;
    const result = await selectParts({
      candidates: [candidate({ brand: ' ', article: '' })],
      loadOffers: async () => {
        called += 1;
        return offersResult([offer()]);
      },
    });
    expect(called).toBe(0);
    expect(result.items).toEqual([]);
    expect(result.warnings).toEqual([AI_NO_CANDIDATES_WARNING]);
  });

  it('у всех кандидатов offers=[] → items:[] + AI_NO_OFFERS_WARNING', async () => {
    const result = await selectParts({
      candidates: [candidate(), candidate({ brand: 'MANN', article: 'F-2' })],
      loadOffers: async () => offersResult([]),
    });
    expect(result.items).toEqual([]);
    expect(result.warnings).toEqual([AI_NO_OFFERS_WARNING]);
  });

  it('часть загрузчиков упала, остальные вернули офферы → items + AI_PARTIAL_OFFERS_WARNING', async () => {
    const result = await selectParts({
      candidates: [candidate(), candidate({ brand: 'MANN', article: 'F-2' })],
      loadOffers: async (input) => {
        if (input.brand === 'MANN') throw new Error('supplier timeout SECRET_SUPPLIER_DETAIL');
        return offersResult([offer({ name: 'Реальный Bosch' })]);
      },
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.name).toBe('Реальный Bosch');
    expect(result.warnings).toEqual([AI_PARTIAL_OFFERS_WARNING]);
  });

  it('часть загрузчиков упала и у остальных офферов нет → оба предупреждения (partial + no offers)', async () => {
    const result = await selectParts({
      candidates: [candidate(), candidate({ brand: 'MANN', article: 'F-2' })],
      loadOffers: async (input) => {
        if (input.brand === 'MANN') throw new Error('boom');
        return offersResult([]);
      },
    });
    expect(result.items).toEqual([]);
    expect(result.warnings).toEqual([AI_PARTIAL_OFFERS_WARNING, AI_NO_OFFERS_WARNING]);
  });

  it('все проверки поставщиков упали → 503 AI_SUPPLIER_CHECK_FAILED, без утечки текста ошибок', async () => {
    try {
      await selectParts({
        candidates: [candidate(), candidate({ brand: 'MANN', article: 'F-2' })],
        loadOffers: async () => {
          throw new Error('ECONNREFUSED secret-supplier-host');
        },
      });
      throw new Error('ожидалась ошибка');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      const appError = error as AppError;
      expect(appError.code).toBe('AI_SUPPLIER_CHECK_FAILED');
      expect(appError.statusCode).toBe(503);
      expect(appError.message).not.toContain('ECONNREFUSED');
      expect(appError.message).not.toContain('secret-supplier-host');
    }
  });

  it('photo:null и availability из загрузчика переносятся как есть', async () => {
    const result = await selectParts({
      candidates: [candidate()],
      loadOffers: async () =>
        offersResult([offer({ quantity: 0, deliveryDays: 5 })], { availability: 'order', photo: null }),
    });
    expect(result.items[0]?.photo).toBeNull();
    expect(result.items[0]?.availability).toBe('order');
  });
});

describe('selectParts: только оригиналы (exact brand+article) и фильтр не-OEM', () => {
  it('среди смешанных офферов берёт только exact identity оригинала; дешёвый аналог и isOriginal-флаг игнорируются', async () => {
    // Оригинал HONDA 51601-SDN-A02 дороже «аналога» KYB 341001; аналог помечен isOriginal:true,
    // а точный оригинал — isOriginal:false. Флагу не доверяем: важен только exact brand+article.
    const analogCheap = offer({
      brand: 'KYB',
      article: '341001',
      name: 'Аналог KYB 341001',
      retailPriceKopecks: 7_000,
      deliveryDays: 1,
      isOriginal: true,
    });
    const exactOriginal = offer({
      brand: ' honda ',
      article: '51601-sdn-a02',
      name: 'Оригинальный амортизатор Honda 51601-SDN-A02',
      retailPriceKopecks: 23_000,
      quantity: 1,
      deliveryDays: 4,
      isOriginal: false,
    });
    const otherAnalog = offer({
      brand: 'SACHS',
      article: '315 001',
      name: 'Аналог SACHS',
      retailPriceKopecks: 9_500,
      isOriginal: false,
    });

    const result = await selectParts({
      candidates: [candidate({ brand: 'HONDA', article: '51601-SDN-A02', reason: 'Оригинал Honda' })],
      loadOffers: async () => offersResult([analogCheap, exactOriginal, otherAnalog]),
    });

    expect(result.warnings).toEqual([]);
    expect(result.items).toHaveLength(1);
    const item = result.items[0]!;
    expect(item.kind).toBe('oem');
    expect(item.brand).toBe('HONDA');
    expect(item.article).toBe('51601-SDN-A02');
    expect(item.name).toBe('Оригинальный амортизатор Honda 51601-SDN-A02');
    expect(item.offers).toHaveLength(1);
    expect(item.offers[0]).toMatchObject({ brand: ' honda ', article: '51601-sdn-a02', retailPriceKopecks: 23_000 });
    expect(item.bestOffer.retailPriceKopecks).toBe(23_000);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('KYB');
    expect(serialized).not.toContain('SACHS');
    expect(serialized).not.toContain('7_000');
  });

  it('только аналоги поставщика без exact-оффера оригинала → items:[], AI_NO_OFFERS_WARNING', async () => {
    const result = await selectParts({
      candidates: [candidate({ brand: 'HONDA', article: '51601-SDN-A02' })],
      loadOffers: async () =>
        offersResult([
          offer({ brand: 'KYB', article: '341001', name: 'Аналог KYB', retailPriceKopecks: 7_000, isOriginal: true }),
          offer({ brand: 'HONDA', article: '51602-SDN-A02', name: 'Соседний оригинал', retailPriceKopecks: 25_000 }),
        ]),
    });
    expect(result.items).toEqual([]);
    expect(result.warnings).toEqual([AI_NO_OFFERS_WARNING]);
  });

  it('не-OEM кандидаты отбрасываются до loadOffers; добавляется AI_NON_OEM_FILTERED_WARNING', async () => {
    const calls: SiteOffersLoaderInput[] = [];
    const result = await selectParts({
      candidates: [
        candidate(),
        candidate({ brand: 'MANN', article: 'F-2', kind: 'aftermarket' }),
        candidate({ brand: 'TRW', article: 'F-3', kind: 'unknown' }),
      ],
      loadOffers: async (input) => {
        calls.push(input);
        return offersResult([offer({ brand: input.brand, article: input.article, name: 'Оригинал Bosch F-1' })]);
      },
    });
    expect(calls).toEqual([{ brand: 'BOSCH', article: 'F-1' }]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.kind).toBe('oem');
    expect(result.warnings).toEqual([AI_NON_OEM_FILTERED_WARNING]);
  });

  it('если все кандидаты не-OEM → items:[], loadOffers не вызывается, оба warning', async () => {
    let called = 0;
    const result = await selectParts({
      candidates: [
        candidate({ brand: 'KYB', article: '341001', kind: 'aftermarket' }),
        candidate({ brand: 'FEBI', article: 'F-9', kind: 'unknown' }),
      ],
      loadOffers: async () => {
        called += 1;
        return offersResult([offer({ brand: 'KYB', article: '341001' })]);
      },
    });
    expect(called).toBe(0);
    expect(result.items).toEqual([]);
    expect(result.warnings).toEqual([AI_NON_OEM_FILTERED_WARNING, AI_NO_CANDIDATES_WARNING]);
  });
});

import { describe, expect, it } from 'vitest';

import { createSupplierRegistry } from './registry';
import { createFakeTransport, jsonResponse, type FakeHandler } from '../test-support/fake';

const NOW = () => new Date('2026-11-05T12:00:00.000Z');
const CONTRACT_ID = '11111111-1111-1111-1111-111111111111';
const OUTLET_ID = '22222222-2222-2222-2222-222222222222';
const LEGAL_ORG_ID = '33333333-3333-3333-3333-333333333333';
const WAREHOUSE_ID = '44444444-4444-4444-4444-444444444444';

function offersResponse(brandName = 'MANN'): Record<string, unknown> {
  return {
    [CONTRACT_ID]: {
      contractId: CONTRACT_ID,
      legalOrganizationId: LEGAL_ORG_ID,
      items: [
        {
          productCode: 'OC47',
          brandName,
          productName: 'Фильтр масляный',
          offeringBlockType: 'RequestedProduct',
          offers: [
            {
              warehouseId: WAREHOUSE_ID,
              price: '700.00',
              amount: 3,
              deliveryInfo: { workDays: 2 },
            },
          ],
        },
      ],
    },
  };
}

function brandsResponse(names: readonly unknown[]): Record<string, unknown> {
  return {
    item: names.map((name, index) => ({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      name,
    })),
  };
}

function tissSearch(handler: FakeHandler, input: Parameters<ReturnType<typeof createSupplierRegistry>['get']>[0] extends never ? never : Record<string, unknown>) {
  const fake = createFakeTransport(handler);
  const registry = createSupplierRegistry({
    transport: fake.transport,
    configs: { tiss: { apiKey: 'test-key', contractId: CONTRACT_ID, outletId: OUTLET_ID } },
    now: NOW,
  });

  return { fake, result: registry.get('tiss').searchByArticle(input as never) };
}

function fakeFor(brands: readonly unknown[], offersBrand = 'MANN'): FakeHandler {
  return (call) => {
    if (call.url.includes('/v1/brands')) return jsonResponse(brandsResponse(brands));
    return jsonResponse(offersResponse(offersBrand));
  };
}

describe('TISS: явный бренд', () => {
  it('brand задан → один POST, справочник брендов не читается', async () => {
    const { fake, result } = tissSearch(fakeFor(['MANN']), { article: 'OC47', brand: 'MANN' });
    const outcome = await result;

    expect(outcome.status).toBe('ready');
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.url).toContain('/v1/product-offers/by-brand-and-product-code');
    expect(fake.calls[0]?.init.method).toBe('POST');
    const body = JSON.parse(fake.calls[0]?.init.body ?? '{}') as {
      products: { productCode: string; brandName: string }[];
    };
    expect(body.products[0]).toMatchObject({ productCode: 'OC47', brandName: 'MANN' });
  });
});

describe('TISS: авто-подстановка бренда по артикулу', () => {
  it('brand не задан + ровно один бренд → GET /v1/brands, затем POST с brandName', async () => {
    const { fake, result } = tissSearch(fakeFor(['MANN']), { article: 'OC47' });
    const outcome = await result;

    expect(outcome.status).toBe('ready');
    if (outcome.status === 'ready') {
      expect(outcome.offers[0]).toMatchObject({ brand: 'MANN', article: 'OC47', purchasePriceKopecks: 70_000 });
    }

    expect(fake.calls).toHaveLength(2);
    const brandsCall = fake.calls[0];
    expect(brandsCall?.init.method).toBe('GET');
    expect(brandsCall?.url).toContain('/v1/brands?');
    expect(brandsCall?.url).toContain('productCode=OC47');
    expect(brandsCall?.url).toContain('withoutAlternativeNames=false');
    expect(brandsCall?.init.headers['X-External-Api-Key']).toBe('test-key');

    const offersCall = fake.calls[1];
    expect(offersCall?.init.method).toBe('POST');
    const body = JSON.parse(offersCall?.init.body ?? '{}') as {
      products: { productCode: string; brandName: string }[];
    };
    expect(body.products[0]).toMatchObject({ productCode: 'OC47', brandName: 'MANN' });
  });

  it('пустая строка/пробелы в brand считаются отсутствием бренда', async () => {
    const { fake, result } = tissSearch(fakeFor(['MANN']), { article: 'OC47', brand: '   ' });
    const outcome = await result;

    expect(outcome.status).toBe('ready');
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]?.url).toContain('/v1/brands?');
  });

  it('несколько брендов → пустые offers, warning с перечнем, POST не выполняется', async () => {
    const { fake, result } = tissSearch(fakeFor(['MANN', 'BOSCH']), { article: 'OC47' });
    const outcome = await result;

    expect(outcome.status).toBe('ready');
    if (outcome.status === 'ready') {
      expect(outcome.offers).toEqual([]);
      expect(outcome.partial).toBe(false);
      const warning = outcome.warnings.join(' ');
      expect(warning).toContain('Уточните бренд');
      expect(warning).toContain('MANN');
      expect(warning).toContain('BOSCH');
    }
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.init.method).toBe('GET');
  });

  it('ноль брендов → пустые offers без ошибки, POST не выполняется', async () => {
    const { fake, result } = tissSearch(fakeFor([]), { article: 'OC47' });
    const outcome = await result;

    expect(outcome.status).toBe('ready');
    if (outcome.status === 'ready') expect(outcome.offers).toEqual([]);
    expect(fake.calls).toHaveLength(1);
  });

  it('мусор в item[] отбрасывается, дубли нормализуются (NFC/регистр/пробелы/дефисы)', async () => {
    const { fake, result } = tissSearch(
      fakeFor([null, 'MANN', { id: 1 }, { name: '' }, { name: 42 }, { name: ' mánn ' }, { name: 'MANN' }, { name: 'MANN', id: 'bad' }]),
      { article: 'OC47' },
    );
    const outcome = await result;

    expect(outcome.status).toBe('ready');
    if (outcome.status === 'ready' && outcome.offers.length > 0) {
      expect(outcome.offers[0]?.brand).toBe('MANN');
    }
    expect(fake.calls).toHaveLength(2);
    const body = JSON.parse(fake.calls[1]?.init.body ?? '{}') as {
      products: { brandName: string }[];
    };
    expect(body.products[0]?.brandName).toBe('MANN');
  });

  it('ответ справочника не по контракту → error invalid_response, POST не выполняется', async () => {
    const fake = createFakeTransport(() => jsonResponse({ items: [] }));
    const registry = createSupplierRegistry({
      transport: fake.transport,
      configs: { tiss: { apiKey: 'test-key', contractId: CONTRACT_ID, outletId: OUTLET_ID } },
      now: NOW,
    });
    const outcome = await registry.get('tiss').searchByArticle({ article: 'OC47' });

    expect(outcome.status).toBe('error');
    if (outcome.status === 'error') expect(outcome.error.code).toBe('invalid_response');
    expect(fake.calls).toHaveLength(1);
  });

  it('ошибка транспорта на /v1/brands → error без POST', async () => {
    const fake = createFakeTransport(() => jsonResponse({}, 503));
    const registry = createSupplierRegistry({
      transport: fake.transport,
      configs: { tiss: { apiKey: 'test-key', contractId: CONTRACT_ID, outletId: OUTLET_ID } },
      now: NOW,
    });
    const outcome = await registry.get('tiss').searchByArticle({ article: 'OC47' });

    expect(outcome.status).toBe('error');
    expect(fake.calls).toHaveLength(1);
  });
});

describe('TISS: brandHints при неоднозначном справочнике', () => {
  it('hints выбирают единственный бренд → POST с ним', async () => {
    const { fake, result } = tissSearch(fakeFor(['MANN', 'BOSCH']), {
      article: 'OC47',
      brandHints: ['  mann '],
    });
    const outcome = await result;

    expect(outcome.status).toBe('ready');
    expect(fake.calls).toHaveLength(2);
    const body = JSON.parse(fake.calls[1]?.init.body ?? '{}') as {
      products: { brandName: string }[];
    };
    expect(body.products[0]?.brandName).toBe('MANN');
  });

  it('hints без совпадения → warning, POST не выполняется', async () => {
    const { fake, result } = tissSearch(fakeFor(['MANN', 'BOSCH']), {
      article: 'OC47',
      brandHints: ['ABRO'],
    });
    const outcome = await result;

    expect(outcome.status).toBe('ready');
    if (outcome.status === 'ready') {
      expect(outcome.offers).toEqual([]);
      expect(outcome.warnings.join(' ')).toContain('Уточните бренд');
    }
    expect(fake.calls).toHaveLength(1);
  });

  it('несколько hints совпали с несколькими брендами → warning', async () => {
    const { fake, result } = tissSearch(fakeFor(['MANN', 'BOSCH']), {
      article: 'OC47',
      brandHints: ['MANN', 'BOSCH'],
    });
    const outcome = await result;

    expect(outcome.status).toBe('ready');
    if (outcome.status === 'ready') expect(outcome.offers).toEqual([]);
    expect(fake.calls).toHaveLength(1);
  });
});

/**
 * Контрактные тесты нормализации для поставщиков, у которых в реестре проверены
 * только blocked_external: каждый адаптер получает синтетический ответ через
 * инжектированный транспорт и обязан выдать нормализованный Offer либо явную
 * ошибку, но не фиктивный пустой успех.
 */

import { describe, expect, it } from 'vitest';
import { createSupplierRegistry } from './registry';
import { createFakeTransport, jsonResponse } from '../test-support/fake';

const NOW = () => new Date('2026-11-05T12:00:00.000Z');

describe('Юником', () => {
  it('складские предложения нормализуются, ключ передаётся в запросе', async () => {
    const { transport, calls } = createFakeTransport(() =>
      jsonResponse({
        goods: [
          {
            id: 5,
            article_code: 'OC47',
            brand: 'MANN',
            header: 'Фильтр масляный',
            deposit_storages: [
              { id: 11, header: 'Примероград', deposit: 4, price: '500.25', days: 2 },
              { id: 12, name: 'Новосибирск', deposit: 0, price: 501, days: '1' },
            ],
          },
        ],
      }),
    );
    const registry = createSupplierRegistry({
      transport,
      configs: { unicon: { apiKey: 'test-key' } },
      now: NOW,
    });
    const result = await registry.get('unicon').searchByArticle({ article: 'OC47', brand: 'MANN' });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.offers).toHaveLength(2);
      expect(result.offers[0]).toMatchObject({
        brand: 'MANN',
        article: 'OC47',
        name: 'Примероград',
        purchasePriceKopecks: 50025,
        quantity: 4,
        deliveryDays: 2,
        supplierId: 'unicon',
        isOriginal: true,
      });
      expect(result.offers[1]?.quantity).toBe(0); // явный ноль остатка допустим
    }
    expect(calls[0]?.url).toContain('api_key=test-key');
    expect(calls[0]?.url).toContain('term=OC47');
  });
});

describe('Форум-Авто', () => {
  it('FaultCode=27 трактуется как отсутствие результатов', async () => {
    const { transport } = createFakeTransport(() =>
      jsonResponse({ errors: [{ FaultCode: 27, FaultMessage: 'not found' }] }),
    );
    const registry = createSupplierRegistry({
      transport,
      configs: { forum: { login: 'l', password: 'p' } },
      now: NOW,
    });
    const result = await registry.get('forum').searchByArticle({ article: 'OC47' });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') expect(result.offers).toEqual([]);
  });

  it('FaultCode=0 — недоступность сервиса, не успешный нулевой результат', async () => {
    const { transport } = createFakeTransport(() =>
      jsonResponse({ errors: [{ FaultCode: 0 }] }),
    );
    const registry = createSupplierRegistry({
      transport,
      configs: { forum: { login: 'l', password: 'p' } },
    });
    const result = await registry.get('forum').searchByArticle({ article: 'OC47' });
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('upstream_error');
  });

  it('строки listgoods нормализуются из часов в сутки', async () => {
    const { transport, calls } = createFakeTransport(() =>
      jsonResponse([
        { gid: 'g-1', art: 'OC47', brand: 'MANN', name: 'Фильтр', price: '100.00', num: 5, h_deliv: 48, whse: 'DemoCity' },
      ]),
    );
    const registry = createSupplierRegistry({
      transport,
      configs: { forum: { login: 'l', password: 'p' } },
      now: NOW,
    });
    const result = await registry.get('forum').searchByArticle({ article: 'OC47', brand: 'MANN' });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.offers[0]).toMatchObject({
        purchasePriceKopecks: 10_000,
        quantity: 5,
        deliveryDays: 2,
      });
    }
    expect(calls[0]?.url).toContain('cross=0');
    expect(calls[0]?.url).toContain('login=l');
  });
});

describe('А-Траст', () => {
  it('артикул сопоставляется без дефисов, исходное значение сохраняется', async () => {
    const { transport, calls } = createFakeTransport(() =>
      jsonResponse({
        page: 1,
        total_pages: 1,
        products: [
          {
            id: 'p-1',
            supplier_id: 3,
            article: '21214100505811',
            brand: 'TOYOTA',
            title: 'Колодки тормозные',
            price: '1500.10',
            count: 2,
            warehouse_delivery_time: 24,
          },
        ],
      }),
    );
    const registry = createSupplierRegistry({
      transport,
      configs: { atrust: { token: 'test-token' } },
      now: NOW,
    });
    const result = await registry.get('atrust').searchByArticle({
      article: '21214-1005058-11',
      brand: 'TOYOTA',
    });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.offers[0]).toMatchObject({
        article: '21214100505811',
        purchasePriceKopecks: 150_010,
        quantity: 2,
        deliveryDays: 1,
        isOriginal: true,
      });
    }
    expect(calls[0]?.init.headers.Authorization).toBe('Bearer test-token');
    expect(calls[0]?.url).toContain('expand=partner_stocks');
  });

  it('неизвестный остаток не превращается в ноль: строка исключается', async () => {
    const { transport } = createFakeTransport(() =>
      jsonResponse({
        page: 1,
        total_pages: 1,
        products: [{ article: 'OC47', brand: 'MANN', title: 'Фильтр', price: '100.00', warehouse_delivery_time: 24 }],
      }),
    );
    const registry = createSupplierRegistry({ transport, configs: { atrust: { token: 't' } } });
    const result = await registry.get('atrust').searchByArticle({ article: 'OC47' });
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('invalid_response');
  });
});

describe('TISS', () => {
  const contractId = '11111111-1111-1111-1111-111111111111';
  const outletId = '22222222-2222-2222-2222-222222222222';

  it('без договорного контекста — error not_configured, а не поиск без контекста', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse({}));
    const registry = createSupplierRegistry({
      transport,
      configs: { tiss: { apiKey: 'test-key' } },
    });
    const result = await registry.get('tiss').searchByArticle({ article: 'OC47', brand: 'MANN' });
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('not_configured');
    expect(calls).toHaveLength(0);
  });

  it('предложения договора нормализуются, рабочие дни сохраняются', async () => {
    const { transport, calls } = createFakeTransport(() =>
      jsonResponse({
        [contractId]: {
          contractId,
          legalOrganizationId: '33333333-3333-3333-3333-333333333333',
          items: [
            {
              productCode: 'OC47',
              brandName: 'MANN',
              productName: 'Фильтр масляный',
              offeringBlockType: 'RequestedProduct',
              offers: [
                {
                  warehouseId: '44444444-4444-4444-4444-444444444444',
                  price: '700.00',
                  amount: 3,
                  deliveryInfo: { workDays: 2 },
                },
              ],
            },
          ],
        },
      }),
    );
    const registry = createSupplierRegistry({
      transport,
      configs: { tiss: { apiKey: 'test-key', contractId, outletId } },
      now: NOW,
    });
    const result = await registry.get('tiss').searchByArticle({ article: 'OC47', brand: 'MANN' });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.offers[0]).toMatchObject({
        article: 'OC47',
        purchasePriceKopecks: 70_000,
        quantity: 3,
        deliveryDays: 2,
      });
      expect(result.warnings.join(' ')).toContain('рабочие дни');
    }
    const body = JSON.parse(calls[0]?.init.body ?? '{}') as Record<string, unknown>;
    expect(body.contractId).toBe(contractId);
    expect(body.outletId).toBe(outletId);
    expect(body.enableAnalog).toBe(false);
  });

  it('без бренда TISS читает /v1/brands и подставляет единственный бренд', async () => {
    const { transport, calls } = createFakeTransport((call) => {
      if (call.url.includes('/v1/brands')) {
        return jsonResponse({ item: [{ id: '00000000-0000-4000-8000-000000000001', name: 'MANN' }] });
      }
      return jsonResponse({
        [contractId]: {
          contractId,
          legalOrganizationId: '33333333-3333-3333-3333-333333333333',
          items: [
            {
              productCode: 'OC47',
              brandName: 'MANN',
              productName: 'Фильтр масляный',
              offeringBlockType: 'RequestedProduct',
              offers: [],
            },
          ],
        },
      });
    });
    const registry = createSupplierRegistry({
      transport,
      configs: { tiss: { apiKey: 'test-key', contractId, outletId } },
    });
    const result = await registry.get('tiss').searchByArticle({ article: 'OC47' });
    expect(result.status).toBe('ready');
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toContain('/v1/brands?');
    expect(calls[0]?.url).toContain('productCode=OC47');
    expect(calls[0]?.url).toContain('withoutAlternativeNames=false');
    const body = JSON.parse(calls[1]?.init.body ?? '{}') as {
      products: { productCode: string; brandName: string }[];
    };
    expect(body.products[0]).toMatchObject({ productCode: 'OC47', brandName: 'MANN' });
  });
});

describe('Мегарос', () => {
  it('адрес ABCP проверяется, предложение нормализуется с онлайн-складами', async () => {
    const { transport, calls } = createFakeTransport(() =>
      jsonResponse([
        {
          number: 'OC47',
          brand: 'MANN',
          supplierCode: 'W1',
          description: 'Фильтр масляный',
          price: '800.00',
          availability: 5,
          deliveryPeriod: 48,
        },
      ]),
    );
    const registry = createSupplierRegistry({
      transport,
      configs: {
        megaros: { endpoint: 'shop.public.api.abcp.ru', login: 'test-login', passwordMd5: 'a'.repeat(32) },
      },
      now: NOW,
    });
    const result = await registry.get('megaros').searchByArticle({ article: 'OC47', brand: 'MANN' });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.offers[0]).toMatchObject({
        article: 'OC47',
        purchasePriceKopecks: 80_000,
        quantity: 5,
        deliveryDays: 2,
      });
    }
    expect(calls[0]?.url).toContain('useOnlineStocks=1');
    expect(calls[0]?.url).toContain('withOutAnalogs=1');
    expect(calls[0]?.url).toContain(`userpsw=${'a'.repeat(32)}`);
  });

  it('демонстрационный адрес ABCP отклоняется', async () => {
    const registry = createSupplierRegistry({
      configs: {
        megaros: { endpoint: 'demo.public.api.abcp.ru', login: 'l', passwordMd5: 'b'.repeat(32) },
      },
    });
    const adapter = registry.get('megaros');
    expect(adapter.status()).toBe('error');
    const result = await adapter.searchByArticle({ article: 'OC47' });
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('not_configured');
  });
});

describe('ошибка транспорта не превращается в пустую выдачу', () => {
  it('HTTP 500 от А-Траст — status error', async () => {
    const { transport } = createFakeTransport(() => ({ status: 500, body: 'boom' }));
    const registry = createSupplierRegistry({
      transport,
      configs: { atrust: { token: 't' } },
    });
    const result = await registry.get('atrust').searchByArticle({ article: 'OC47' });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('http_error');
      expect(result.error.retryable).toBe(true);
    }
  });
});

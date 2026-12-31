/**
 * Тесты адаптера А-Траст: поиск по Bearer-токену, справочники кабинета
 * (`v1/user/info`) и заказ через `v1/order/create`. Без токена — честный
 * blocked_external; неподтверждённый номер заказа не превращается в успех.
 */

import { describe, expect, it } from 'vitest';

import type { HttpTransport } from '../http';
import { createFakeTransport, jsonResponse } from '../test-support/fake';
import { A_TRUST_ORIGIN, createATrustAdapter } from './atrust';

const CONFIG = { token: 'token-value' } as const;
const NOW = new Date(2026, 10, 6, 12, 0, 0);

function productRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '90346777971275',
    article: 'w71275',
    brand: 'mann-filter',
    title: 'Фильтр масляный MANN-FILTER W712/75',
    product_code: '138142',
    count: 8,
    price: 431.4,
    supplier_id: 78,
    supplier_nic: 'Примероград',
    warehouse_delivery_time: 44,
    warehouse_guid: 'c82662f9-95f7-11eb-8b8b-9c5c8e4f1f67',
    ...overrides,
  };
}

function searchResponse(rows: readonly unknown[]): unknown {
  return {
    page: 1,
    total_pages: 1,
    products_on_page: rows.length,
    products_total_count: rows.length,
    products: rows,
  };
}

const USER_INFO = {
  username: 'demo-account',
  contracts: [
    {
      title: '№АТ1 от 01.09.2026',
      guid: 'b50f53e2-a5cf-11f1-b704-1831bfcf6173',
      is_active: 1,
      is_main: 1,
    },
  ],
  payment_types: ['CASH', 'NON_CASH'],
};

function orderLine(overrides: Record<string, unknown> = {}) {
  return {
    quantity: 2,
    offer: {
      brand: 'mann-filter',
      article: 'w71275',
      name: 'Фильтр масляный',
      purchasePriceKopecks: 43140,
      quantity: 8,
      deliveryDays: 2,
      supplierId: 'atrust' as const,
      isOriginal: true,
      supplierProductId: '90346777971275',
      warehouseId: '78',
      ...overrides,
    },
  };
}

describe('А-Траст: доступ', () => {
  it('без токена — blocked_external, а не пустой успех', async () => {
    const { transport } = createFakeTransport(() => jsonResponse(searchResponse([])));
    const adapter = createATrustAdapter({ transport });

    expect(adapter.status()).toBe('blocked_external');
    const search = await adapter.searchByArticle({ article: 'w71275' });
    expect(search.status).toBe('blocked_external');
    if (search.status === 'blocked_external') {
      expect(search.missing).toContain('A_TRUST_TOKEN');
    }

    const context = await adapter.loadOrderContext?.();
    expect(context?.status).toBe('blocked_external');
    expect(context?.missing).toContain('A_TRUST_TOKEN');

    const order = await adapter.submitOrder?.({
      requestId: 'request-1',
      contact: { name: 'Иван', phone: '+70000000002' },
      lines: [orderLine()],
    });
    expect(order?.status).toBe('blocked_external');
  });

  it('токен есть, транспорта нет — error, а не ready', async () => {
    const adapter = createATrustAdapter({ config: CONFIG });

    expect(adapter.status()).toBe('error');
    const search = await adapter.searchByArticle({ article: 'w71275' });
    expect(search.status).toBe('error');
    if (search.status === 'error') expect(search.error.code).toBe('not_configured');
  });
});

describe('А-Траст: поиск', () => {
  it('отдаёт product_id и код поставщика для заказа', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(searchResponse([productRow()])));
    const adapter = createATrustAdapter({ config: CONFIG, transport, now: () => NOW });

    const result = await adapter.searchByArticle({ article: 'w71275' });

    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.offers).toHaveLength(1);
      expect(result.offers[0]).toMatchObject({
        brand: 'mann-filter',
        article: 'w71275',
        purchasePriceKopecks: 43140,
        quantity: 8,
        deliveryDays: 2,
        supplierId: 'atrust',
        isOriginal: true,
        supplierProductId: '90346777971275',
        warehouseId: '78',
      });
    }

    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.url).toContain(`${A_TRUST_ORIGIN}/v1/search/products?`);
    expect(calls[0]?.init.headers.Authorization).toBe('Bearer token-value');
    expect(calls[0]?.url).toContain('expand=partner_stocks');
  });

  it('строка без product_id попадает в выдачу с предупреждением', async () => {
    const { transport } = createFakeTransport(() =>
      jsonResponse(searchResponse([productRow({ id: undefined })])),
    );
    const adapter = createATrustAdapter({ config: CONFIG, transport });

    const result = await adapter.searchByArticle({ article: 'w71275' });

    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.offers[0]?.supplierProductId).toBeUndefined();
      expect(result.warnings.join(' ')).toContain('product_id');
    }
  });
});

describe('А-Траст: справочники заказа', () => {
  it('договоры и способы оплаты берутся из v1/user/info', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(USER_INFO));
    const adapter = createATrustAdapter({ config: CONFIG, transport });

    const context = await adapter.loadOrderContext?.();

    expect(context?.status).toBe('ready');
    expect(context?.currency).toBe('RUB');
    expect(context?.organizations).toEqual([
      { id: 'b50f53e2-a5cf-11f1-b704-1831bfcf6173', title: '№АТ1 от 01.09.2026' },
    ]);
    expect(context?.paymentMethods).toEqual([
      { id: 'CASH', title: 'Наличные' },
      { id: 'NON_CASH', title: 'Безналичный расчёт' },
    ]);
    expect(context?.addresses).toEqual([]);
    expect(context?.capabilities.paymentMethods).toBe(true);
    expect(context?.warnings.join(' ')).toContain('самовывозом');

    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.url).toBe(`${A_TRUST_ORIGIN}/v1/user/info`);
  });

  it('ошибка сети не превращается в ready', async () => {
    const { transport } = createFakeTransport(() => ({ status: 500, body: 'boom' }));
    const adapter = createATrustAdapter({ config: CONFIG, transport });

    const context = await adapter.loadOrderContext?.();

    expect(context?.status).toBe('error');
    expect(context?.reason?.length ?? 0).toBeGreaterThan(0);
  });
});

describe('А-Траст: заказ', () => {
  it('отправляет items с product_id, supplier_id и проверкой цены', async () => {
    const { transport, calls } = createFakeTransport(() =>
      jsonResponse([{ orders: [{ id: 15923729, total_sum: 862.8 }] }]),
    );
    const adapter = createATrustAdapter({ config: CONFIG, transport });

    const result = await adapter.submitOrder?.({
      requestId: 'request-1',
      contact: { name: 'Иван', phone: '+70000000002' },
      requisiteId: 'b50f53e2-a5cf-11f1-b704-1831bfcf6173',
      paymentId: 'NON_CASH',
      addressId: 'c28e6143-b656-11f1-b704-1831bfcf6173',
      lines: [orderLine()],
    });

    expect(result?.status).toBe('ready');
    if (result?.status === 'ready') expect(result.externalOrderIds).toEqual(['15923729']);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.url).toBe(`${A_TRUST_ORIGIN}/v1/order/create`);
    const body = JSON.parse(calls[0]?.init.body ?? '{}') as Record<string, unknown>;
    expect(body.items).toEqual([{ product_id: '90346777971275', count: 2, supplier_id: 78, price: 431.4 }]);
    expect(body.contract_guid).toBe('b50f53e2-a5cf-11f1-b704-1831bfcf6173');
    expect(body.delivery_address_guid).toBe('c28e6143-b656-11f1-b704-1831bfcf6173');
    expect(body.payment_type).toBe('NON_CASH');
  });

  it('отказ API с текстом ошибки — failed, а не ready', async () => {
    const { transport } = createFakeTransport(() =>
      jsonResponse({ status: 'error', message: 'Необходимо заполнить «Items».' }),
    );
    const adapter = createATrustAdapter({ config: CONFIG, transport });

    const result = await adapter.submitOrder?.({
      requestId: 'request-1',
      contact: { name: 'Иван', phone: '+70000000002' },
      lines: [orderLine()],
    });

    expect(result?.status).toBe('error');
    if (result?.status === 'error') expect(result.error.message).toContain('Items');
  });

  it('ответ без orders[].id — ошибка, а не пустой успех', async () => {
    const { transport } = createFakeTransport(() => jsonResponse([{ orders: [] }]));
    const adapter = createATrustAdapter({ config: CONFIG, transport });

    const result = await adapter.submitOrder?.({
      requestId: 'request-1',
      contact: { name: 'Иван', phone: '+70000000002' },
      lines: [orderLine()],
    });

    expect(result?.status).toBe('error');
  });

  it('без product_id в предложении заказ не отправляется', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse([{ orders: [{ id: 1 }] }]));
    const adapter = createATrustAdapter({ config: CONFIG, transport });

    const result = await adapter.submitOrder?.({
      requestId: 'request-1',
      contact: { name: 'Иван', phone: '+70000000002' },
      lines: [orderLine({ supplierProductId: undefined })],
    });

    expect(result?.status).toBe('error');
    if (result?.status === 'error') expect(result.error.code).toBe('invalid_input');
    expect(calls).toHaveLength(0);
  });
});

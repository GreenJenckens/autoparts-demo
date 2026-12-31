/**
 * Контрактные тесты реестра: десять поставщиков (семь из ТЗ, АРМТЕК,
 * ПартКом (пример A) и ПартКом (пример B)); каждый адаптер без ключей возвращает
 * blocked_external и никогда — фиктивный успех.
 */

import { describe, expect, it } from 'vitest';
import { DEFERRED_SUPPLIER_IDS, SUPPLIER_IDS } from '../types';
import type { SupplierOrderResult, SupplierSearchResult } from '../types';
import { SUPPLIERS, createSupplierRegistry } from './registry';
import { jsonResponse, textResponse, createFakeTransport } from '../test-support/fake';

const EXPECTED_IDS = ['rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt'] as const;

function isBlocked(result: SupplierSearchResult | SupplierOrderResult): boolean {
  return result.status === 'blocked_external';
}

describe('реестр поставщиков', () => {
  it('содержит десять поставщиков в порядке ТЗ и подключений', () => {
    const registry = createSupplierRegistry();
    expect(registry.ids).toEqual(EXPECTED_IDS);
    expect(registry.list()).toHaveLength(10);
    expect(Object.keys(registry.adapters)).toHaveLength(10);
  });

  it('ПартКом (магазин и СТО) в реестре; без логина/пароля — blocked_external', () => {
    const registry = createSupplierRegistry();
    expect(registry.has('partkom')).toBe(true);
    expect(registry.has('partkom_alt')).toBe(true);
    expect(registry.get('partkom').status()).toBe('blocked_external');
    expect(registry.get('partkom_alt').status()).toBe('blocked_external');
  });

  it('экспортированный SUPPLIERS содержит десять источников и все blocked_external', () => {
    expect(Object.keys(SUPPLIERS)).toHaveLength(10);
    for (const id of SUPPLIER_IDS) {
      expect(SUPPLIERS[id].id).toBe(id);
      expect(SUPPLIERS[id].status()).toBe('blocked_external');
    }
  });

  it('ID адаптеров соответствуют ключам реестра, поиск по артикулу объявлен у всех', () => {
    const registry = createSupplierRegistry();
    for (const id of SUPPLIER_IDS) {
      const adapter = registry.get(id);
      expect(adapter.id).toBe(id);
      expect(adapter.capabilities.articleSearch).toBe(true);
      expect(adapter.title.length).toBeGreaterThan(0);
    }
  });

  it('отправка заказа объявлена у РОССКО, Восхода, Форума, А-Траст, TISS, Мегарос, АРМТЕК и ПартКома (магазин и СТО)', () => {
    const registry = createSupplierRegistry();
    const withSubmit = registry.list().filter((adapter) => adapter.submitOrder !== undefined);
    expect(withSubmit.map((adapter) => adapter.id)).toEqual(
      ['rossko', 'voskhod', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt'],
    );
    for (const adapter of registry.list()) {
      expect(adapter.capabilities.submitOrder).toBe(
        ['rossko', 'voskhod', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt'].includes(adapter.id),
      );
    }
  });
});

describe('поведение без ключей', () => {
  it('все адаптеры без конфигурации находятся в blocked_external', () => {
    const registry = createSupplierRegistry();
    const statuses = registry.statuses();
    for (const id of SUPPLIER_IDS) {
      expect(statuses[id]).toBe('blocked_external');
      expect(registry.get(id).status()).toBe('blocked_external');
    }
  });

  it('поиск без ключей возвращает blocked_external с причиной, а не пустой успех', async () => {
    const registry = createSupplierRegistry();
    for (const adapter of registry.list()) {
      const result = await adapter.searchByArticle({ article: 'OC47', brand: 'MANN' });
      expect(result.status).toBe('blocked_external');
      if (isBlocked(result) && result.status === 'blocked_external') {
        expect(result.missing.length).toBeGreaterThan(0);
        expect(result.reason.length).toBeGreaterThan(0);
        expect(result.supplierId).toBe(adapter.id);
      }
      expect(result).not.toHaveProperty('offers');
    }
  });

  it('поиск без ключей не бросает исключение и не выполняет сетевой вызов', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse({}));
    const registry = createSupplierRegistry({ transport });
    const results = await Promise.all(
      registry.list().map((adapter) => adapter.searchByArticle({ article: '21214-1005058-11' })),
    );
    expect(results.every((result) => result.status === 'blocked_external')).toBe(true);
    expect(calls).toHaveLength(0);
    expect(registry.list().every((adapter) => adapter.status() === 'blocked_external')).toBe(true);
  });

  it('submitOrder РОССКО без ключей возвращает blocked_external', async () => {
    const registry = createSupplierRegistry();
    const rossko = registry.get('rossko');
    expect(rossko.submitOrder).toBeDefined();
    const result = await rossko.submitOrder!({
      requestId: 'test-1',
      contact: { name: 'Тест', phone: '+70000000001' },
      lines: [],
    });
    expect(result.status).toBe('blocked_external');
    if (result.status === 'blocked_external') {
      expect(result.missing).toContain('ROSSKO_KEY1');
      expect(result.missing).toContain('ROSSKO_KEY2');
    }
  });
});

describe('частично настроенный реестр', () => {
  it('готов только поставщик с ключами и транспортом; остальные blocked_external', () => {
    const { transport } = createFakeTransport(() => jsonResponse({ response: { items: [] } }));
    const registry = createSupplierRegistry({
      transport,
      configs: { voskhod: { apiKey: 'test-key' } },
    });
    const statuses = registry.statuses();
    expect(statuses.voskhod).toBe('ready');
    for (const id of SUPPLIER_IDS) {
      if (id !== 'voskhod') expect(statuses[id]).toBe('blocked_external');
    }
  });

  it('ключи без транспорта — конфигурационный статус error, а не ready', () => {
    const registry = createSupplierRegistry({
      configs: { voskhod: { apiKey: 'test-key' } },
    });
    expect(registry.get('voskhod').status()).toBe('error');
  });
});

describe('нормализация ответа через инжектированный транспорт', () => {
  it('Восход-Авто: синтетический ответ превращается в нормализованные предложения', async () => {
    const { transport, calls } = createFakeTransport(() =>
      jsonResponse({
        response: {
          items: [
            {
              oem_num: 'OC47',
              oem_brand: 'MANN',
              name: 'Фильтр масляный',
              price: '1234.56',
              count: 4,
              delivery: 24,
            },
          ],
          page: { next: 0 },
        },
      }),
    );
    const registry = createSupplierRegistry({
      transport,
      configs: { voskhod: { apiKey: 'test-key' } },
      now: () => new Date('2026-11-05T12:00:00.000Z'),
    });
    const result = await registry.get('voskhod').searchByArticle({ article: 'OC47', brand: 'MANN' });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.offers).toHaveLength(1);
      const offer = result.offers[0]!;
      expect(offer).toMatchObject({
        brand: 'MANN',
        article: 'OC47',
        purchasePriceKopecks: 123456,
        quantity: 4,
        deliveryDays: 1,
        supplierId: 'voskhod',
        isOriginal: true,
      });
      expect(result.fetchedAt).toBe('2026-11-05T12:00:00.000Z');
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.method).toBe('GET');
  });

  it('РОССКО: SOAP-ответ разбирается, а не превращается в пустой успех', async () => {
    const envelope = `<?xml version="1.0" encoding="UTF-8"?>
      <soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:r="https://api.rossko.ru/">
        <soap:Body>
          <r:GetSearchResponse>
            <r:SearchResult>
              <r:success>true</r:success>
              <r:PartsList>
                <r:Part>
                  <r:guid>111</r:guid>
                  <r:brand>MANN</r:brand>
                  <r:partnumber>OC47</r:partnumber>
                  <r:name>Фильтр масляный</r:name>
                  <r:stocks>
                    <r:stock>
                      <r:id>10</r:id>
                      <r:price>987.50</r:price>
                      <r:count>3</r:count>
                      <r:delivery>1-2 дня</r:delivery>
                    </r:stock>
                  </r:stocks>
                </r:Part>
              </r:PartsList>
            </r:SearchResult>
          </r:GetSearchResponse>
        </soap:Body>
      </soap:Envelope>`;
    const { transport } = createFakeTransport(() => textResponse(envelope));
    const registry = createSupplierRegistry({
      transport,
      configs: { rossko: { key1: 'k1', key2: 'k2', deliveryId: '1' } },
    });
    const result = await registry.get('rossko').searchByArticle({ article: 'OC47', brand: 'MANN' });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.offers).toHaveLength(1);
      expect(result.offers[0]).toMatchObject({
        brand: 'MANN',
        article: 'OC47',
        purchasePriceKopecks: 98750,
        quantity: 3,
        deliveryDays: 2,
        supplierId: 'rossko',
      });
    }
  });

  it('РОССКО: delivery в формате API 2.1 (целые дни) не отбрасывает предложения', async () => {
    const envelope = `<?xml version="1.0" encoding="UTF-8"?>
      <soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:r="https://api.rossko.ru/">
        <soap:Body>
          <r:GetSearchResponse>
            <r:SearchResult>
              <r:success>true</r:success>
              <r:PartsList>
                <r:Part>
                  <r:guid>111</r:guid>
                  <r:brand>METAL LEVE</r:brand>
                  <r:partnumber>OC90</r:partnumber>
                  <r:name>Фильтр масляный</r:name>
                  <r:stocks>
                    <r:stock>
                      <r:id>HST1</r:id>
                      <r:price>527</r:price>
                      <r:count>8</r:count>
                      <r:delivery>8</r:delivery>
                      <r:deliveryStart>2026-11-14T14:40:00</r:deliveryStart>
                    </r:stock>
                  </r:stocks>
                </r:Part>
              </r:PartsList>
            </r:SearchResult>
          </r:GetSearchResponse>
        </soap:Body>
      </soap:Envelope>`;
    const { transport } = createFakeTransport(() => textResponse(envelope));
    const registry = createSupplierRegistry({
      transport,
      configs: { rossko: { key1: 'k1', key2: 'k2', deliveryId: '000000002' } },
    });

    const result = await registry.get('rossko').searchByArticle({ article: 'OC90' });

    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.offers).toHaveLength(1);
      expect(result.offers[0]).toMatchObject({
        brand: 'METAL LEVE',
        article: 'OC90',
        purchasePriceKopecks: 52700,
        quantity: 8,
        deliveryDays: 8,
        supplierId: 'rossko',
        isOriginal: true,
      });
    }
  });

  it('неподтверждённые числовые поля не превращаются в нулевой успех', async () => {
    const { transport } = createFakeTransport(() =>
      jsonResponse({
        response: {
          items: [{ oem_num: 'OC47', oem_brand: 'MANN', price: null, count: 4, delivery: 24 }],
        },
      }),
    );
    const registry = createSupplierRegistry({
      transport,
      configs: { voskhod: { apiKey: 'test-key' } },
    });
    const result = await registry.get('voskhod').searchByArticle({ article: 'OC47' });
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('invalid_response');
  });

  it('РОССКО без выбранной доставки — error not_configured, а не поиск «наугад»', async () => {
    const { transport, calls } = createFakeTransport(() => textResponse('<x/>'));
    const registry = createSupplierRegistry({
      transport,
      configs: { rossko: { key1: 'k1', key2: 'k2', deliveryId: '' } },
    });
    const result = await registry.get('rossko').searchByArticle({ article: 'OC47' });
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('not_configured');
    expect(calls).toHaveLength(0);
  });
});

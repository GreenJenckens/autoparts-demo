import { describe, expect, it } from 'vitest';

import { createFakeTransport, jsonResponse } from '../test-support/fake';
import {
  FAPI_CATALOG_BASE_URL,
  FAPI_CATALOG_CREDITS,
  createFapiCatalogClient,
} from './catalog';

function client(handler: Parameters<typeof createFakeTransport>[0], apiKey = 'test-key') {
  const fake = createFakeTransport(handler);
  return { ...fake, client: createFapiCatalogClient({ apiKey, transport: fake.transport }) };
}

describe('FAPI catalogDt: разбор и кредиты', () => {
  it('manufacturers: mf[].dbi/name, кредит 3, Bearer/URL', async () => {
    const { client: c, calls } = client(() =>
      jsonResponse({ mf: [{ i: 1, dbi: 10, ds: 'MANN', da: 'MANN' }, { i: 2, dbi: 11, da: 'BOSCH' }] }),
    );
    const result = await c.manufacturers();

    expect(result).toMatchObject({ status: 'ok', creditsSpent: FAPI_CATALOG_CREDITS.manufacturers });
    if (result.status === 'ok') expect(result.items).toEqual([{ id: 10, name: 'MANN', indexId: 1 }, { id: 11, name: 'BOSCH', indexId: 2 }]);
    expect(calls[0]?.url).toBe(`${FAPI_CATALOG_BASE_URL}catalogList/dt/manufacturerList`);
    expect(calls[0]?.init.headers.Authorization).toBe('Bearer test-key');
    expect(calls[0]?.init.method).toBe('GET');
  });

  it('models/modifications: id=dbi, name/fullName, query mfi/mi', async () => {
    const models = client(() =>
      jsonResponse({ m: [{ i: 4846, dbi: 4846, mfi: 111, d: 'Camry', fd: 'TOYOTA Camry' }] }),
    );
    const modelsResult = await models.client.models(111);
    expect(modelsResult).toMatchObject({ status: 'ok', creditsSpent: FAPI_CATALOG_CREDITS.models });
    if (modelsResult.status === 'ok') expect(modelsResult.items).toEqual([{ id: 4846, name: 'Camry', fullName: 'TOYOTA Camry' }]);
    expect(new URL(models.calls[0]!.url).searchParams.get('mfi')).toBe('111');

    const modifications = client(() =>
      jsonResponse({ m: [{ i: 124170, dbi: 124170, mdi: 1, d: '2.0', fd: '2.0 16V' }] }),
    );
    const modificationsResult = await modifications.client.modifications(4846);
    expect(modificationsResult).toMatchObject({ status: 'ok', creditsSpent: FAPI_CATALOG_CREDITS.modifications });
    if (modificationsResult.status === 'ok') {
      expect(modificationsResult.items).toEqual([{ id: 124170, name: '2.0', fullName: '2.0 16V' }]);
    }
    expect(new URL(modifications.calls[0]!.url).searchParams.get('mi')).toBe('4846');
  });

  it('tree/productList: parentId, article/name/manufacturerId/kind', async () => {
    const tree = client(() =>
      jsonResponse([
        { i: 100259, d: 'Фильтры', mi: 124170, pi: 0, searchtreeid: 1 },
        { i: 100260, d: 'Масляные', mi: 124170, pi: 100259, searchtreeid: 1 },
      ]),
    );
    const treeResult = await tree.client.tree(124170);
    expect(treeResult).toMatchObject({ status: 'ok', creditsSpent: FAPI_CATALOG_CREDITS.tree });
    if (treeResult.status === 'ok') {
      expect(treeResult.items).toEqual([
        { id: 100259, name: 'Фильтры', parentId: null },
        { id: 100260, name: 'Масляные', parentId: 100259 },
      ]);
    }

    const products = client(() =>
      jsonResponse({
        p: [
          { ns: '019904', n: '019904', d: 'Фильтр масляный', mfi: 10, tp: 50 },
          { ns: 'W712', n: 'W712', d: 'Оригинал', mfi: 11, tp: 10 },
          { ns: 'X1', n: 'X1', d: 'Неизвестно', mfi: 12, tp: 77 },
        ],
      }),
    );
    const productsResult = await products.client.products(100259, 124170);
    expect(productsResult).toMatchObject({ status: 'ok', creditsSpent: FAPI_CATALOG_CREDITS.products });
    if (productsResult.status === 'ok') {
      expect(productsResult.items).toEqual([
        { article: '019904', name: 'Фильтр масляный', manufacturerId: 10, kind: 'aftermarket' },
        { article: 'W712', name: 'Оригинал', manufacturerId: 11, kind: 'oem' },
        { article: 'X1', name: 'Неизвестно', manufacturerId: 12, kind: 'unknown' },
      ]);
    }
    const params = new URL(products.calls[0]!.url).searchParams;
    expect(params.get('nodei')).toBe('100259');
    expect(params.get('modi')).toBe('124170');
  });

  it('пустой массив — валидный ok', async () => {
    const { client: c } = client(() => jsonResponse({ mf: [] }));
    await expect(c.manufacturers()).resolves.toEqual({ status: 'ok', items: [], creditsSpent: 3 });
  });
});

describe('FAPI catalogDt: безопасные ошибки', () => {
  it.each([
    [401, 'HTTP 401'],
    [500, 'HTTP 500'],
  ])('HTTP %i → status error, creditsSpent 0, ключ не течёт', async (status) => {
    const { client: c } = client(() => jsonResponse({ error: 'bad' }, status), 'super-secret-key');
    const result = await c.manufacturers();

    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.creditsSpent).toBe(0);
      expect(result.message).not.toContain('super-secret-key');
    }
  });

  it('битый JSON → error', async () => {
    const fake = createFakeTransport(() => ({ status: 200, body: '{broken', headers: { 'content-type': 'application/json' } }));
    const c = createFapiCatalogClient({ apiKey: 'k', transport: fake.transport });
    const result = await c.manufacturers();
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.creditsSpent).toBe(0);
  });

  it('без ключа — error без сети', async () => {
    const { client: c, calls } = client(() => jsonResponse({ mf: [] }), '');
    const result = await c.manufacturers();
    expect(result.status).toBe('error');
    expect(calls).toHaveLength(0);
  });
});

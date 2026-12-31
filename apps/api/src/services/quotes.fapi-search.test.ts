/**
 * DB-free проверки расширенного loadFapiForSearch: inferred:false (отдельный
 * ключ кэша #INFERRED0), sourceItems/fromCache/creditsDelta/warnings, проброс
 * ошибок и старые записи кэша. Drizzle-цепочки подменены лёгким фейком.
 */
import { describe, expect, it } from 'vitest';

import { fapiCache, fapiCreditLedger, type Database } from '@autopartsdemo/db';
import type {
  FapiClient,
  FapiLookupInput,
  FapiLookupResult,
  FapiPart,
} from '@autopartsdemo/integrations';

import { loadFapiForSearch, normalizeArticleKey } from './quotes.js';

interface FakeDb {
  readonly db: Database;
  readonly inserts: Array<{ readonly table: unknown; readonly values: Record<string, any> }>;
  readonly selectCalls: number;
}

function fakeDb(rows: readonly Record<string, unknown>[] = []): FakeDb {
  const state = { inserts: [] as Array<{ table: unknown; values: Record<string, any> }> };
  let selectCalls = 0;
  const db = {
    select: () => {
      selectCalls += 1;
      return {
        from: (_table: unknown) => ({
          where: (_condition: unknown) => ({
            limit: async (_count: number) => rows,
          }),
        }),
      };
    },
    insert: (table: unknown) => ({
      values: (values: Record<string, any>) => ({
        onConflictDoUpdate: async (_config: unknown) => {
          state.inserts.push({ table, values });
        },
        onConflictDoNothing: async (_config: unknown) => {
          state.inserts.push({ table, values });
        },
      }),
    }),
  } as unknown as Database;
  return {
    db,
    get inserts() {
      return state.inserts;
    },
    get selectCalls() {
      return selectCalls;
    },
  };
}

function part(
  brand: string,
  article: string,
  name: string,
  options: { readonly original?: boolean; readonly rating?: FapiPart['rating'] } = {},
): FapiPart {
  return {
    brand,
    articleOriginal: article,
    articleNormalized: article,
    name,
    isOriginal: options.original === true,
    ...(options.rating === undefined ? {} : { rating: options.rating }),
  };
}

function readyResult(overrides: Partial<Extract<FapiLookupResult, { status: 'ready' }>> = {}): Extract<FapiLookupResult, { status: 'ready' }> {
  const now = Date.now();
  return {
    status: 'ready',
    article: 'OC47',
    sourceProducts: [part('MANN-FILTER', 'OC47', 'Фильтр масляный', { original: true })],
    analogs: [
      part('MAHLE', 'OC123', 'Аналог', {
        rating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
      }),
    ],
    fromCache: false,
    creditsSpent: 1,
    fetchedAt: now,
    expiresAt: now + 86_400_000,
    partial: false,
    warnings: ['FAPI: тестовое предупреждение'],
    ...overrides,
  };
}

function fakeFapi(result: FapiLookupResult): { fapi: FapiClient; calls: FapiLookupInput[] } {
  let credits = 0;
  const calls: FapiLookupInput[] = [];
  const fapi: FapiClient = {
    async lookupAnalogs(input): Promise<FapiLookupResult> {
      calls.push(input);
      if (result.status === 'ready' && !result.fromCache) credits += 1;
      return result;
    },
    async fetchImage() {
      return {
        status: 'blocked_external' as const,
        reason: 'fake',
        creditsSpent: credits,
        billableOutcomeUnknown: false,
      };
    },
    status: () => 'ready',
    stats: () => ({ creditsSpent: credits, cacheHits: 0, cacheEntries: 0 }),
  };
  return { fapi, calls };
}

const PARAMS = { companyId: 'company-1', requestId: 'req-1', article: 'OC47', brand: null } as const;

describe('loadFapiForSearch: inferred:false для ИИ-подбора', () => {
  it('зовёт lookupAnalogs({article,inferred:false}), отдаёт sourceItems/creditsDelta/warnings и пишет кэш/ledger под #INFERRED0', async () => {
    const store = fakeDb([]);
    const { fapi, calls } = fakeFapi(readyResult());

    const outcome = await loadFapiForSearch(
      { db: store.db, fapi },
      { ...PARAMS, inferred: false },
    );

    expect(calls).toEqual([{ article: 'OC47', inferred: false }]);
    expect(store.selectCalls).toBe(1); // сначала проверяется приватный кэш БД
    expect(outcome).toMatchObject({
      status: 'ready',
      fromCache: false,
      creditsDelta: 1,
      partial: false,
      article: 'OC47',
      warnings: ['FAPI: тестовое предупреждение'],
    });
    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0]).toMatchObject({
      brand: 'MAHLE',
      article: 'OC123',
      name: 'Аналог',
      isOriginal: false,
      rating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
    });
    expect(outcome.sourceItems).toEqual([
      expect.objectContaining({
        brand: 'MANN-FILTER',
        article: 'OC47',
        name: 'Фильтр масляный',
        isOriginal: true,
      }),
    ]);

    const expectedKey = `${normalizeArticleKey(null, 'OC47')}#INFERRED0`;
    expect(expectedKey).toMatch(/#INFERRED0$/);
    expect(store.inserts).toHaveLength(2);
    const cacheInsert = store.inserts.find((entry) => entry.table === fapiCache);
    const ledgerInsert = store.inserts.find((entry) => entry.table === fapiCreditLedger);
    expect(cacheInsert?.values).toMatchObject({
      companyId: 'company-1',
      articleKey: expectedKey,
      creditsSpent: 1,
      brand: null,
    });
    expect(cacheInsert?.values.payload.sourceProducts).toHaveLength(1);
    expect(cacheInsert?.values.payload.analogs).toHaveLength(1);
    expect(ledgerInsert?.values).toMatchObject({
      companyId: 'company-1',
      requestId: 'req-1',
      articleKey: expectedKey,
      credits: 1,
    });
  });

  it('без inferred (CRM-поиск) поведение прежнее: URL-режим default, ключ без суффикса', async () => {
    const store = fakeDb([]);
    const { fapi, calls } = fakeFapi(readyResult());

    const outcome = await loadFapiForSearch({ db: store.db, fapi }, PARAMS);

    // Никакого inferred в объекте — старые фейки/клиенты видят прежний вызов.
    expect(calls).toEqual([{ article: 'OC47' }]);
    expect(Object.keys(calls[0] ?? {})).toEqual(['article']);
    expect(outcome.status).toBe('ready');
    expect(outcome.fromCache).toBe(false);
    expect(outcome.creditsDelta).toBe(1);

    const expectedKey = normalizeArticleKey(null, 'OC47');
    expect(expectedKey).not.toContain('#INFERRED0');
    expect(store.inserts.find((entry) => entry.table === fapiCache)?.values.articleKey).toBe(expectedKey);
    expect(store.inserts.find((entry) => entry.table === fapiCreditLedger)?.values.articleKey).toBe(expectedKey);
  });

  it('inferred:true эквивалентен default: без параметра inferred в lookupAnalogs и без суффикса', async () => {
    const store = fakeDb([]);
    const { fapi, calls } = fakeFapi(readyResult());
    await loadFapiForSearch({ db: store.db, fapi }, { ...PARAMS, inferred: true });
    expect(calls).toEqual([{ article: 'OC47' }]);
    expect(store.inserts.find((entry) => entry.table === fapiCache)?.values.articleKey).toBe(
      normalizeArticleKey(null, 'OC47'),
    );
  });
});

describe('loadFapiForSearch: кэш БД', () => {
  it('попадание кэша возвращает items и sourceItems, fromCache:true, creditsDelta 0 и не зовёт FAPI', async () => {
    const payload = {
      analogs: [
        {
          brand: 'MAHLE',
          articleOriginal: 'OC123',
          articleNormalized: 'OC123',
          name: 'Аналог из кэша',
          isOriginal: false,
          rating: { positive: 3, negative: 0, manufacturerConfirmed: false },
        },
      ],
      sourceProducts: [
        {
          brand: 'MANN-FILTER',
          articleOriginal: 'OC47',
          articleNormalized: 'OC47',
          name: 'Фильтр из кэша',
          isOriginal: true,
        },
      ],
    };
    const store = fakeDb([
      { payload, expiresAt: new Date(Date.now() + 60_000) },
    ]);
    const { fapi, calls } = fakeFapi(readyResult());

    const outcome = await loadFapiForSearch(
      { db: store.db, fapi },
      { ...PARAMS, inferred: false },
    );

    expect(calls).toHaveLength(0);
    expect(store.inserts).toHaveLength(0);
    expect(outcome.status).toBe('ready');
    expect(outcome.fromCache).toBe(true);
    expect(outcome.creditsDelta).toBe(0);
    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0]).toMatchObject({
      brand: 'MAHLE',
      article: 'OC123',
      name: 'Аналог из кэша',
    });
    expect(outcome.items[0]?.rating.level).toBe('suitable');
    expect(outcome.sourceItems).toEqual([
      expect.objectContaining({ brand: 'MANN-FILTER', article: 'OC47', name: 'Фильтр из кэша' }),
    ]);
  });

  it('старая запись кэша без sourceProducts не падает: sourceItems []', async () => {
    const store = fakeDb([
      {
        payload: {
          analogs: [
            {
              brand: 'MAHLE',
              articleOriginal: 'OC123',
              articleNormalized: 'OC123',
              name: 'Аналог',
              isOriginal: false,
            },
          ],
        },
        expiresAt: new Date(Date.now() + 60_000),
      },
    ]);
    const { fapi, calls } = fakeFapi(readyResult());

    const outcome = await loadFapiForSearch({ db: store.db, fapi }, PARAMS);
    expect(calls).toHaveLength(0);
    expect(outcome.status).toBe('ready');
    expect(outcome.items).toHaveLength(1);
    expect(outcome.sourceItems).toEqual([]);
    expect(outcome.fromCache).toBe(true);
  });
});

describe('loadFapiForSearch: структурные ошибки', () => {
  it('blocked_external → reason/missing, без записей в кэш/ledger', async () => {
    const store = fakeDb([]);
    const { fapi } = fakeFapi({
      status: 'blocked_external',
      article: 'OC47',
      reason: 'Серверный ключ FAPI не настроен.',
      missing: ['FAPI_API_KEY'],
      creditsSpent: 0,
    });

    const outcome = await loadFapiForSearch({ db: store.db, fapi }, PARAMS);
    expect(outcome).toMatchObject({
      status: 'blocked_external',
      items: [],
      reason: 'Серверный ключ FAPI не настроен.',
      missing: ['FAPI_API_KEY'],
    });
    expect(store.inserts).toHaveLength(0);
  });

  it('error → error code/message/retryable и billableOutcomeUnknown, без записей', async () => {
    const store = fakeDb([]);
    const { fapi } = fakeFapi({
      status: 'error',
      article: 'OC47',
      error: { code: 'timeout', message: 'FAPI не ответил', retryable: true },
      creditsSpent: 0,
      billableOutcomeUnknown: true,
    });

    const outcome = await loadFapiForSearch({ db: store.db, fapi }, PARAMS);
    expect(outcome).toMatchObject({
      status: 'error',
      items: [],
      error: { code: 'timeout', message: 'FAPI не ответил', retryable: true },
      billableOutcomeUnknown: true,
    });
    expect(store.inserts).toHaveLength(0);
  });

  it('исключение из lookupAnalogs → status error upstream_error retryable, не бросает', async () => {
    const store = fakeDb([]);
    const fapi: FapiClient = {
      async lookupAnalogs() {
        throw new Error('boom');
      },
      async fetchImage() {
        throw new Error('not used');
      },
      status: () => 'ready',
      stats: () => ({ creditsSpent: 0, cacheHits: 0, cacheEntries: 0 }),
    };

    const outcome = await loadFapiForSearch({ db: store.db, fapi }, PARAMS);
    expect(outcome).toMatchObject({
      status: 'error',
      items: [],
      error: { code: 'upstream_error', retryable: true },
      billableOutcomeUnknown: true,
    });
    expect(JSON.stringify(outcome)).not.toContain('boom');
    expect(store.inserts).toHaveLength(0);
  });

  it('нет fapi → blocked_external с reason', async () => {
    const store = fakeDb([]);
    const outcome = await loadFapiForSearch({ db: store.db }, PARAMS);
    expect(outcome).toMatchObject({ status: 'blocked_external', items: [], reason: 'FAPI не настроен' });
    expect(store.inserts).toHaveLength(0);
  });
});

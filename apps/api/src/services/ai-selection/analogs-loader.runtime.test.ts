/**
 * Runtime-проверка пути проценки без моков fapiClientFor/loadFapiForSearch:
 * фейковая БД + фейковый FAPI-клиент. Подтверждает, что createAiAnalogsLoader
 * вызывает lookupAnalogs без inferred:false (т.е. inferred=true по умолчанию)
 * и пишет fapiCache/ledger с обычным articleKey БЕЗ суффикса #INFERRED0.
 */
import type { Database } from '@autopartsdemo/db';
import type { FapiClient, FapiLookupInput, FapiLookupResult } from '@autopartsdemo/integrations';
import { describe, expect, it } from 'vitest';

import { createAiAnalogsLoader } from './analogs-loader.js';

interface RecordedInsert {
  readonly table: unknown;
  readonly values: Record<string, any>;
}

function makeFakeDb(): { db: Database; inserts: RecordedInsert[] } {
  const inserts: RecordedInsert[] = [];
  const rows: unknown[] = [];
  const db = {
    select: () => ({
      from: (_table: unknown) => ({
        where: (_condition: unknown) =>
          Object.assign(Promise.resolve(rows), {
            limit: async (_count: number) => rows,
          }),
      }),
    }),
    insert: (table: unknown) => ({
      values: (values: Record<string, any>) => ({
        onConflictDoUpdate: async (_config: unknown) => {
          inserts.push({ table, values });
        },
        onConflictDoNothing: async (_config: unknown) => {
          inserts.push({ table, values });
        },
      }),
    }),
  } as unknown as Database;
  return { db, inserts };
}

function makeFakeFapi(): { fapi: FapiClient; calls: FapiLookupInput[] } {
  const now = 1_800_000_000_000;
  let credits = 0;
  const calls: FapiLookupInput[] = [];
  const fapi: FapiClient = {
    async lookupAnalogs(input): Promise<FapiLookupResult> {
      calls.push(input);
      credits += 1;
      return {
        status: 'ready',
        article: input.article,
        sourceProducts: [
          {
            brand: 'HONDA',
            articleOriginal: '51601-SDN-A02',
            articleNormalized: '51601SDNA02',
            name: 'Амортизатор оригинальный Honda',
            isOriginal: true,
          },
        ],
        analogs: [
          {
            brand: 'KYB',
            articleOriginal: '341001',
            articleNormalized: '341001',
            name: 'Амортизатор KYB',
            isOriginal: false,
            rating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
          },
        ],
        fromCache: false,
        creditsSpent: 1,
        fetchedAt: now,
        expiresAt: now + 86_400_000,
        partial: false,
        warnings: [],
      };
    },
    async fetchImage() {
      return { status: 'blocked_external' as const, reason: 'fake', creditsSpent: credits, billableOutcomeUnknown: false };
    },
    status: () => 'ready',
    stats: () => ({ creditsSpent: credits, cacheHits: 0, cacheEntries: 0 }),
  };
  return { fapi, calls };
}

describe('createAiAnalogsLoader runtime: inferred=true как в проценке (без #INFERRED0)', () => {
  it('lookupAnalogs получает только article (без inferred:false); кэш и ledger — обычный articleKey', async () => {
    const store = makeFakeDb();
    const { fapi, calls } = makeFakeFapi();
    const loader = createAiAnalogsLoader({ db: store.db, fapi, companyId: 'company-runtime' });

    const outcome = await loader({
      brand: 'HONDA',
      article: '51601-SDN-A02',
      requestId: 'req-runtime:analogs:0',
    });

    expect(outcome.status).toBe('ready');
    if (outcome.status !== 'ready') throw new Error('ожидался ready');
    expect(outcome.creditsDelta).toBe(1);
    expect(outcome.fromCache).toBe(false);
    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0]).toMatchObject({ brand: 'KYB', article: '341001', name: 'Амортизатор KYB' });
    expect(outcome.sourceItems).toHaveLength(1);
    expect(outcome.sourceItems?.[0]).toMatchObject({ brand: 'HONDA', article: '51601-SDN-A02' });

    // inferred не передан → провайдер получает обычный (не inferred=0) запрос.
    expect(calls).toEqual([{ article: '51601-SDN-A02' }]);
    expect('inferred' in calls[0]!).toBe(false);

    // Два insert: fapiCache (ready) + fapiCreditLedger (creditsDelta=1); articleKey без #INFERRED0.
    expect(store.inserts).toHaveLength(2);
    for (const insert of store.inserts) {
      expect(insert.values['companyId']).toBe('company-runtime');
      expect(insert.values['articleKey']).toBe('|51601SDNA02');
      expect(String(insert.values['articleKey'])).not.toContain('#INFERRED0');
    }
    expect(store.inserts[1]!.values).toMatchObject({
      requestId: 'req-runtime:analogs:0',
      credits: 1,
    });
  });

  it('кэш-хит (повторный вызов): creditsDelta=0, lookupAnalogs не вызывается', async () => {
    const now = 1_800_000_000_000;
    const cachedRow = {
      payload: {
        sourceProducts: [
          {
            brand: 'HONDA',
            articleOriginal: '51601-SDN-A02',
            articleNormalized: '51601SDNA02',
            name: 'Амортизатор оригинальный Honda',
            isOriginal: true,
            rating: { positive: 0, negative: 0, manufacturerConfirmed: false, level: 'consultation' },
          },
        ],
        analogs: [
          {
            brand: 'KYB',
            articleOriginal: '341001',
            articleNormalized: '341001',
            name: 'Амортизатор KYB',
            isOriginal: false,
            rating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
          },
        ],
        fromCache: false,
        article: '51601-SDN-A02',
      },
      expiresAt: new Date(now + 86_400_000),
    };
    const inserts: RecordedInsert[] = [];
    let selectCalls = 0;
    const db = {
      select: () => {
        selectCalls += 1;
        return {
          from: () => ({
            where: () => {
              // 1-й select — listSecretPresence (секретов компании нет), затем — fapiCache (хит).
              const rows = selectCalls === 1 ? [] : [cachedRow];
              return Object.assign(Promise.resolve(rows), { limit: async () => rows });
            },
          }),
        };
      },
      insert: (table: unknown) => ({
        values: (values: Record<string, any>) => ({
          onConflictDoUpdate: async () => {
            inserts.push({ table, values });
          },
          onConflictDoNothing: async () => {
            inserts.push({ table, values });
          },
        }),
      }),
    } as unknown as Database;
    const { fapi, calls } = makeFakeFapi();
    const loader = createAiAnalogsLoader({ db, fapi, companyId: 'company-cache' });

    const outcome = await loader({
      brand: 'HONDA',
      article: '51601-SDN-A02',
      requestId: 'req-cache:analogs:0',
    });

    expect(outcome.status).toBe('ready');
    if (outcome.status !== 'ready') throw new Error('ожидался ready');
    expect(outcome.fromCache).toBe(true);
    expect(outcome.creditsDelta).toBe(0);
    expect(outcome.items).toHaveLength(1);
    expect(outcome.sourceItems).toHaveLength(1);
    // FAPI-клиент не дёргался; в ledger ничего не писали (creditsDelta=0, кэш-хит ничего не insert'ит).
    expect(calls).toEqual([]);
    expect(inserts).toHaveLength(0);
  });
});

/**
 * Регрессия B14: toolkit ВСЕГДА резолвит FAPI-клиент через fapiClientFor.
 * Переданный blocked fallback (deps.fapi из buildApp = createFapiClient() без
 * ключа) не должен обходить сохранённый секрет компании из БД. Проверяем
 * делегирование через мок fapiClientFor (без Postgres): при db+секрете
 * возвращается ready-клиент секрета, fallback не вызывается; без db
 * используется переданный options.fapi; без всего — blocked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Env } from '@autopartsdemo/config';
import { fapiCache, fapiCreditLedger, type Database } from '@autopartsdemo/db';
import type {
  FapiClient,
  FapiLookupInput,
  FapiLookupResult,
  FapiPart,
} from '@autopartsdemo/integrations';

const runtimeMock = vi.hoisted(() => ({ fapiClientFor: vi.fn() }));

vi.mock('../../lib/fapi-runtime.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/fapi-runtime.js')>();
  return { ...actual, fapiClientFor: runtimeMock.fapiClientFor };
});

import { blockedFapiClient, type FapiRuntimeDeps } from '../../lib/fapi-runtime.js';
import { createAiToolkit, type AiToolkit } from './toolkit.js';

const fapiClientForMock = runtimeMock.fapiClientFor;
const ENV = {} as unknown as Env;

interface RecordedInsert {
  readonly table: unknown;
  readonly values: Record<string, any>;
}

function fakeDb(rows: readonly Record<string, unknown>[] = []): {
  db: Database;
  inserts: RecordedInsert[];
} {
  const inserts: RecordedInsert[] = [];
  const db = {
    select: () => ({
      from: (_table: unknown) => ({
        where: (_condition: unknown) => ({ limit: async (_count: number) => rows }),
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

function readyResult(): Extract<FapiLookupResult, { status: 'ready' }> {
  const now = 1_800_000_000_000;
  return {
    status: 'ready',
    article: 'OC47',
    sourceProducts: [part('MANN-FILTER', 'OC47', 'Фильтр масляный', { original: true })],
    analogs: [
      part('MAHLE', 'OC123', 'Аналог', {
        rating: { positive: 3, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
      }),
    ],
    fromCache: false,
    creditsSpent: 1,
    fetchedAt: now,
    expiresAt: now + 86_400_000,
    partial: false,
    warnings: [],
  };
}

function makeFapi(result: FapiLookupResult): { fapi: FapiClient; calls: FapiLookupInput[] } {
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

function blockedSpyFapi(): { fapi: FapiClient; calls: FapiLookupInput[] } {
  const calls: FapiLookupInput[] = [];
  const fapi: FapiClient = {
    async lookupAnalogs(input): Promise<FapiLookupResult> {
      calls.push(input);
      return {
        status: 'blocked_external',
        article: input.article,
        reason: 'Серверный ключ FAPI не настроен.',
        missing: ['FAPI_API_KEY'],
        creditsSpent: 0,
      };
    },
    async fetchImage() {
      return {
        status: 'blocked_external' as const,
        reason: 'Серверный ключ FAPI не настроен.',
        creditsSpent: 0,
        billableOutcomeUnknown: false,
      };
    },
    status: () => 'blocked_external',
    stats: () => ({ creditsSpent: 0, cacheHits: 0, cacheEntries: 0 }),
  };
  return { fapi, calls };
}

function makeToolkit(overrides: {
  readonly db?: Database;
  readonly fapi?: FapiClient;
  readonly companyId?: string;
  readonly requestId?: string;
}): AiToolkit {
  return createAiToolkit({
    env: ENV,
    companyId: overrides.companyId ?? 'company-1',
    requestId: overrides.requestId ?? 'req-1',
    loadOffers: async () => {
      throw new Error('loadOffers must not be called');
    },
    ...(overrides.db === undefined ? {} : { db: overrides.db }),
    ...(overrides.fapi === undefined ? {} : { fapi: overrides.fapi }),
  });
}

beforeEach(() => {
  fapiClientForMock.mockReset();
});

describe('toolkit.fapi: выбор клиента через fapiClientFor (hotfix B14)', () => {
  it('blocked fallback options.fapi + db: возвращается клиент сохранённого секрета, fallback не вызывается', async () => {
    const store = fakeDb([]);
    const fallback = blockedSpyFapi();
    const secret = makeFapi(readyResult());

    // Эмулируем семантику fapiClientFor: при наличии db сохранённый секрет
    // компании имеет приоритет над переданным fallback.
    fapiClientForMock.mockImplementation(async (deps: FapiRuntimeDeps) => {
      if (deps.db !== undefined) return secret.fapi;
      return deps.fapi ?? blockedFapiClient('нет ключа');
    });

    const tk = makeToolkit({
      db: store.db,
      fapi: fallback.fapi,
      companyId: 'company-secret',
      requestId: 'req-secret',
    });

    const exec = await tk.execute('fapi_get_crosses', { article: 'OC47' }, 0);
    const result = exec.result as Record<string, any>;

    // Главное: fapiClientFor вызван, и в него передан и db, и fallback.
    expect(fapiClientForMock).toHaveBeenCalledTimes(1);
    expect(fapiClientForMock.mock.calls[0]?.[0]).toEqual({ db: store.db, fapi: fallback.fapi });
    expect(fapiClientForMock.mock.calls[0]?.[1]).toBe('company-secret');

    // Fallback без ключа не опрашивался — использован клиент секрета компании.
    expect(fallback.calls).toHaveLength(0);
    expect(secret.calls).toEqual([{ article: 'OC47', inferred: false }]);
    expect(result).toMatchObject({
      ok: true,
      source: 'fapi',
      article: 'OC47',
      fromCache: false,
      creditsSpent: 1,
      totalAnalogs: 1,
    });
    expect(result.sources).toEqual([
      expect.objectContaining({ brand: 'MANN-FILTER', article: 'OC47', isOriginal: true }),
    ]);
    expect(result.analogs[0]).toMatchObject({
      brand: 'MAHLE',
      article: 'OC123',
      rating: { level: 'suitable', positive: 3 },
    });
    expect(exec.trace).toMatchObject({
      name: 'fapi_get_crosses',
      ok: true,
      summary: 'FAPI-кроссы: найдено 1 аналогов',
      creditsSpent: 1,
      fromCache: false,
    });
    const ledger = store.inserts.find((entry) => entry.table === fapiCreditLedger);
    expect(ledger?.values).toMatchObject({
      companyId: 'company-secret',
      requestId: 'req-secret:fapi:0:1',
      credits: 1,
    });
    expect(ledger?.values.articleKey).toMatch(/#INFERRED0$/);
    expect(store.inserts.find((entry) => entry.table === fapiCache)?.values.articleKey).toMatch(
      /#INFERRED0$/,
    );
  });

  it('без db переданный options.fapi используется как fallback (через fapiClientFor), результат ready', async () => {
    const fallback = makeFapi(readyResult());
    fapiClientForMock.mockImplementation(async (deps: FapiRuntimeDeps) =>
      deps.fapi ?? blockedFapiClient('нет ключа'),
    );

    const tk = makeToolkit({ fapi: fallback.fapi, companyId: 'company-fallback' });
    const exec = await tk.execute('fapi_get_crosses', { article: 'OC47' }, 3);
    const result = exec.result as Record<string, any>;

    expect(fapiClientForMock).toHaveBeenCalledTimes(1);
    // Без db в deps нет ключа db; fallback передан.
    expect(fapiClientForMock.mock.calls[0]?.[0]).toEqual({ fapi: fallback.fapi });
    expect(fapiClientForMock.mock.calls[0]?.[1]).toBe('company-fallback');
    expect(fallback.calls).toEqual([{ article: 'OC47', inferred: false }]);
    expect(result).toMatchObject({
      ok: true,
      source: 'fapi',
      fromCache: false,
      creditsSpent: 1,
      totalAnalogs: 1,
    });
    expect(exec.trace.ok).toBe(true);
  });

  it('без db и без options.fapi: fapiClientFor получает пустые deps и blocked-клиент → FAPI_UNAVAILABLE', async () => {
    fapiClientForMock.mockImplementation(async (deps: FapiRuntimeDeps) =>
      deps.fapi ?? blockedFapiClient('FAPI не настроен'),
    );

    const tk = makeToolkit({ companyId: 'company-empty' });
    const exec = await tk.execute('fapi_get_crosses', { article: 'OC47' }, 0);

    expect(fapiClientForMock).toHaveBeenCalledTimes(1);
    expect(fapiClientForMock.mock.calls[0]?.[0]).toEqual({});
    expect(fapiClientForMock.mock.calls[0]?.[1]).toBe('company-empty');
    expect(exec.result).toMatchObject({
      ok: false,
      available: false,
      code: 'FAPI_UNAVAILABLE',
      retryable: false,
    });
    expect(exec.trace.ok).toBe(false);
  });
});

import type { Database } from '@autopartsdemo/db';
import type { FapiClient } from '@autopartsdemo/integrations';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FapiSearchOutcome } from '../quotes.js';

const mocks = vi.hoisted(() => ({ fapiClientFor: vi.fn(), loadFapiForSearch: vi.fn() }));

vi.mock('../../lib/fapi-runtime.js', () => ({ fapiClientFor: mocks.fapiClientFor }));
vi.mock('../quotes.js', () => ({ loadFapiForSearch: mocks.loadFapiForSearch }));

import { createAiAnalogsLoader, createUnavailableAiAnalogsLoader } from './analogs-loader.js';

const DB = { marker: 'fake-db' } as unknown as Database;
const FALLBACK = { marker: 'env-fallback-client' } as unknown as FapiClient;
const RESOLVED = { marker: 'company-secret-client' } as unknown as FapiClient;

const READY_OUTCOME: FapiSearchOutcome = {
  status: 'ready',
  items: [],
  sourceItems: [],
  article: '51601-SDN-A02',
  fromCache: false,
  creditsDelta: 1,
};

beforeEach(() => {
  mocks.fapiClientFor.mockReset();
  mocks.loadFapiForSearch.mockReset();
});

describe('createAiAnalogsLoader: путь проценки (fapiClientFor → loadFapiForSearch, inferred=true)', () => {
  it('db+fapi: резолвит клиент компании через fapiClientFor({db,fapi}, companyId) и вызывает loadFapiForSearch БЕЗ inferred', async () => {
    mocks.fapiClientFor.mockResolvedValue(RESOLVED);
    mocks.loadFapiForSearch.mockResolvedValue(READY_OUTCOME);

    const loader = createAiAnalogsLoader({ db: DB, fapi: FALLBACK, companyId: 'company-site' });
    const result = await loader({
      brand: 'HONDA',
      article: '51601-SDN-A02',
      requestId: 'req-1:analogs:0',
    });

    expect(result).toBe(READY_OUTCOME);
    expect(mocks.fapiClientFor).toHaveBeenCalledTimes(1);
    const [runtimeDeps, companyArg] = mocks.fapiClientFor.mock.calls[0]!;
    expect(runtimeDeps).toEqual({ db: DB, fapi: FALLBACK });
    expect(runtimeDeps.db).toBe(DB);
    expect(runtimeDeps.fapi).toBe(FALLBACK);
    expect(companyArg).toBe('company-site');

    expect(mocks.loadFapiForSearch).toHaveBeenCalledTimes(1);
    const [quoteDeps, params] = mocks.loadFapiForSearch.mock.calls[0]!;
    expect(quoteDeps).toEqual({ db: DB, fapi: RESOLVED });
    expect(quoteDeps.db).toBe(DB);
    expect(quoteDeps.fapi).toBe(RESOLVED);
    expect(params).toEqual({
      companyId: 'company-site',
      requestId: 'req-1:analogs:0',
      article: '51601-SDN-A02',
      brand: 'HONDA',
    });
    // inferred не передаётся → loadFapiForSearch трактует отсутствие как true (как в проценке;
    // кэш-ключ без #INFERRED0, слабые кроссы включены).
    expect('inferred' in (params as Record<string, unknown>)).toBe(false);
    expect(params.inferred).toBeUndefined();
  });

  it('без options.fapi: fapiClientFor получает только {db} (fallback клиента — пустой/blocked)', async () => {
    mocks.fapiClientFor.mockResolvedValue(RESOLVED);
    mocks.loadFapiForSearch.mockResolvedValue({ ...READY_OUTCOME, fromCache: true, creditsDelta: 0 });

    const loader = createAiAnalogsLoader({ db: DB, companyId: 'company-crm' });
    await loader({ brand: 'TOYOTA', article: '48510-12345', requestId: 'req-2:analogs:1' });

    const [runtimeDeps, companyArg] = mocks.fapiClientFor.mock.calls[0]!;
    expect(runtimeDeps).toEqual({ db: DB });
    expect('fapi' in (runtimeDeps as Record<string, unknown>)).toBe(false);
    expect(companyArg).toBe('company-crm');
    const [, params] = mocks.loadFapiForSearch.mock.calls[0]!;
    expect(params.companyId).toBe('company-crm');
    expect(params.requestId).toBe('req-2:analogs:1');
    expect(params.brand).toBe('TOYOTA');
    expect('inferred' in (params as Record<string, unknown>)).toBe(false);
  });

  it('разные вызовы загрузчика передают свой requestId/артикул и возвращают свой outcome', async () => {
    mocks.fapiClientFor.mockResolvedValue(RESOLVED);
    const secondOutcome: FapiSearchOutcome = {
      status: 'blocked_external',
      items: [],
      article: '48510-99999',
      reason: 'FAPI не настроен',
    };
    mocks.loadFapiForSearch.mockResolvedValueOnce(READY_OUTCOME).mockResolvedValueOnce(secondOutcome);

    const loader = createAiAnalogsLoader({ db: DB, fapi: FALLBACK, companyId: 'company-1' });
    const first = await loader({ brand: 'HONDA', article: '51601-SDN-A02', requestId: 'req-3:analogs:0' });
    const second = await loader({ brand: 'TOYOTA', article: '48510-99999', requestId: 'req-3:analogs:1' });

    expect(first).toBe(READY_OUTCOME);
    expect(second).toBe(secondOutcome);
    expect(mocks.loadFapiForSearch.mock.calls.map((call) => call[1].requestId)).toEqual([
      'req-3:analogs:0',
      'req-3:analogs:1',
    ]);
    expect(mocks.loadFapiForSearch.mock.calls.map((call) => call[1].article)).toEqual([
      '51601-SDN-A02',
      '48510-99999',
    ]);
  });

  it('без БД: blocked_external без вызовов fapiClientFor/loadFapiForSearch (сеть/кредиты не тратятся)', async () => {
    const loader = createAiAnalogsLoader({ fapi: FALLBACK, companyId: 'company-1' });
    const result = await loader({ brand: 'HONDA', article: '51601-SDN-A02', requestId: 'req-4:analogs:0' });
    expect(result).toMatchObject({
      status: 'blocked_external',
      items: [],
      article: '51601-SDN-A02',
    });
    expect(result.status === 'blocked_external' ? result.reason : '').toBeTruthy();
    expect(mocks.fapiClientFor).not.toHaveBeenCalled();
    expect(mocks.loadFapiForSearch).not.toHaveBeenCalled();
  });

  it('createUnavailableAiAnalogsLoader → blocked_external с артикулом, без сети', async () => {
    const loader = createUnavailableAiAnalogsLoader();
    const result = await loader({ brand: 'HONDA', article: '51601-SDN-A02', requestId: 'req-5:analogs:0' });
    expect(result).toEqual({
      status: 'blocked_external',
      items: [],
      sourceItems: [],
      article: '51601-SDN-A02',
      reason: 'FAPI не настроен',
    });
  });
});

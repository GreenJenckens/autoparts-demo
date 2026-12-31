/**
 * Toolkit агентного ИИ-подбора: decode_vin (Auto.dev → NHTSA), FAPI-кроссы,
 * проверка офферов, валидация аргументов, лимиты и «никогда не бросать».
 * Без БД и без реальной сети: fetch/fapi/loadOffers инжектируются.
 */
import { describe, expect, it } from 'vitest';

import type { Env } from '@autopartsdemo/config';
import { fapiCache, fapiCreditLedger, integrationSecrets, type Database } from '@autopartsdemo/db';
import type {
  FapiAnalogRating,
  FapiAnalogRatingLevel,
  FapiClient,
  FapiLookupInput,
  FapiLookupResult,
  FapiPart,
} from '@autopartsdemo/integrations';

import type { SiteOffer, SiteOffersResult } from '../site-offers.js';
import {
  AI_TOOL_LIMITS,
  AI_TOOL_NAMES,
  createAiToolkit,
  type AiToolkit,
  type AiToolkitOptions,
} from './toolkit.js';

const ENV_NO_KEY = {} as unknown as Env;
const ENV_WITH_KEY = { AUTO_DEV_API_KEY: 'auto-test-key' } as unknown as Env;

const VIN = '000DEMAC7T0000003';

interface RecordedCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function recordingFetch(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function autoDevPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    vin: VIN,
    vinValid: true,
    make: 'Honda',
    model: 'Accord',
    year: 2003,
    body: 'Sedan',
    engine: '2.4L I4',
    drive: 'Front Wheel Drive',
    transmission: 'Automatic',
    fuel: 'Gasoline',
    checksum: true,
    yearEncoded: true,
    ambiguous: false,
    yearAmbiguous: false,
    ...overrides,
  };
}

function nhtsaPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    Results: [
      {
        Make: 'HONDA',
        Model: 'Accord',
        ModelYear: '2003',
        BodyClass: 'Sedan/Saloon',
        DriveType: 'FWD/Front-Wheel Drive',
        DisplacementL: '2.4',
        EngineCylinders: '4',
        FuelTypePrimary: 'Gasoline',
        TransmissionStyle: 'Automatic',
        ErrorCode: '0',
        ...overrides,
      },
    ],
  };
}

function emptyOffers(): SiteOffersResult {
  return {
    availability: 'unknown',
    offers: [],
    photo: null,
    yandexUrl: '',
    fetchedAt: '2026-12-17T10:00:00.000Z',
  };
}

function makeToolkit(overrides: Partial<AiToolkitOptions> = {}): AiToolkit {
  const baseOptions: AiToolkitOptions = {
    env: ENV_NO_KEY,
    companyId: 'company-1',
    requestId: 'req-1',
    loadOffers: async () => emptyOffers(),
    fetchImpl: (async () => {
      throw new Error('unexpected network call');
    }) as unknown as typeof fetch,
    ...overrides,
  };
  return createAiToolkit(baseOptions);
}

// ---------------------------------------------------------------------------
// decode_vin
// ---------------------------------------------------------------------------

describe('decode_vin', () => {
  it('без ключа Auto.dev сразу идёт в NHTSA, нормализует VIN и не светит его в trace', async () => {
    const { fetchImpl, calls } = recordingFetch(() => jsonResponse(nhtsaPayload()));
    const tk = makeToolkit({ env: ENV_NO_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: ` ${VIN.toLowerCase()} ` }, 0);
    const result = exec.result as Record<string, any>;

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValuesExtended/${VIN}?format=json`,
    );
    expect(result).toMatchObject({
      ok: true,
      vin: VIN,
      best: {
        make: 'Honda',
        model: 'Accord',
        year: 2003,
        drive: 'FF',
        transmission: 'Automatic',
        confidence: 'medium',
        source: 'nhtsa',
      },
    });
    expect(result.decoders).toHaveLength(1);
    expect(result.decoders[0]).toMatchObject({
      source: 'nhtsa',
      ok: true,
      make: 'Honda',
      model: 'Accord',
      year: 2003,
      drive: 'FF',
      fuel: 'Gasoline',
    });
    expect(result.decoders[0].engine).toContain('2.4');
    expect(exec.trace).toEqual({ name: 'decode_vin', ok: true, summary: 'VIN расшифрован (NHTSA)' });
    expect(JSON.stringify(exec.trace)).not.toContain(VIN);
    expect(JSON.stringify(result)).not.toContain('auto-test-key');
  });

  it('с ключом Auto.dev предпочитает его и не зовёт NHTSA; 4x2 → 2WD', async () => {
    const { fetchImpl, calls } = recordingFetch((url) => {
      if (url.startsWith('https://api.auto.dev/vin/')) {
        return jsonResponse(autoDevPayload({ drive: '4x2', year: 2004 }));
      }
      throw new Error(`unexpected URL ${url}`);
    });
    const tk = makeToolkit({ env: ENV_WITH_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    const result = exec.result as Record<string, any>;

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`https://api.auto.dev/vin/${VIN}`);
    expect(result.ok).toBe(true);
    expect(result.decoders).toEqual([
      expect.objectContaining({ source: 'auto.dev', ok: true, year: 2004, drive: '2WD' }),
    ]);
    expect(result.best).toMatchObject({
      make: 'Honda',
      model: 'Accord',
      year: 2004,
      drive: '2WD',
      source: 'auto.dev',
      confidence: 'medium',
    });
    expect(exec.trace).toEqual({ name: 'decode_vin', ok: true, summary: 'VIN расшифрован (Auto.dev)' });
  });

  it('при ошибке Auto.dev переключается на NHTSA и сообщает об этом warning-ом', async () => {
    const { fetchImpl, calls } = recordingFetch((url) => {
      if (url.startsWith('https://api.auto.dev/vin/')) return jsonResponse({ error: 'fail' }, 500);
      return jsonResponse(nhtsaPayload());
    });
    const tk = makeToolkit({ env: ENV_WITH_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    const result = exec.result as Record<string, any>;

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toContain('api.auto.dev');
    expect(calls[1]?.url).toContain('vpic.nhtsa.dot.gov');
    expect(result.ok).toBe(true);
    expect(result.decoders.map((d: any) => [d.source, d.ok])).toEqual([
      ['auto.dev', false],
      ['nhtsa', true],
    ]);
    expect(result.best.source).toBe('nhtsa');
    expect(result.warnings.join(' ')).toContain('Auto.dev');
  });

  it('неполный ответ Auto.dev (нет года) считается пустым → fallback на NHTSA', async () => {
    const { fetchImpl, calls } = recordingFetch((url) => {
      if (url.startsWith('https://api.auto.dev/vin/')) {
        return jsonResponse(autoDevPayload({ year: null }));
      }
      return jsonResponse(nhtsaPayload());
    });
    const tk = makeToolkit({ env: ENV_WITH_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    const result = exec.result as Record<string, any>;

    expect(calls).toHaveLength(2);
    expect(result.ok).toBe(true);
    expect(result.best).toMatchObject({ year: 2003, source: 'nhtsa' });
    expect(result.decoders[0]).toMatchObject({ source: 'auto.dev', ok: false, year: null });
    expect(result.decoders[0].notes).toContain('год');
    expect(result.warnings.join(' ')).toContain('Auto.dev');
  });

  it('оба декодера пусты → VIN_NOT_DECODED (available:true), trace ok:false', async () => {
    const { fetchImpl } = recordingFetch(() =>
      jsonResponse({
        Results: [{ Make: '', Model: '', ModelYear: '', ErrorCode: '7' }],
      }),
    );
    const tk = makeToolkit({ env: ENV_NO_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    const result = exec.result as Record<string, any>;

    expect(result).toMatchObject({ ok: false, available: true, code: 'VIN_NOT_DECODED' });
    expect(result.decoders[0]).toMatchObject({ source: 'nhtsa', ok: false });
    expect(exec.trace.ok).toBe(false);
    expect(exec.trace.summary).toBe('VIN не расшифрован');
  });

  it('NHTSA с пустым ErrorCode не считается расшифровкой', async () => {
    const { fetchImpl } = recordingFetch(() => jsonResponse(nhtsaPayload({ ErrorCode: '' })));
    const tk = makeToolkit({ env: ENV_NO_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    expect(exec.result).toMatchObject({ ok: false, available: true, code: 'VIN_NOT_DECODED' });
  });

  it('NHTSA с ненулевым ErrorCode, но полными данными — ok с примечанием', async () => {
    const { fetchImpl } = recordingFetch(() => jsonResponse(nhtsaPayload({ ErrorCode: '1' })));
    const tk = makeToolkit({ env: ENV_NO_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    const result = exec.result as Record<string, any>;
    expect(result.ok).toBe(true);
    expect(result.best.confidence).toBe('medium');
    expect(result.decoders[0].notes).toContain('ErrorCode 1');
    expect(result.warnings.join(' ')).toContain('ErrorCode 1');
    // 4x2 не должен становиться полным приводом и через mapNhtsaVin.
    expect(result.best.drive).toBe('FF');
  });

  it('частичный NHTSA (марка/модель/двигатель без года) → ok:true, year:null, confidence low, notes+warning', async () => {
    const { fetchImpl } = recordingFetch(() =>
      jsonResponse(nhtsaPayload({ ModelYear: '', ErrorCode: '0' })),
    );
    const tk = makeToolkit({ env: ENV_NO_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    const result = exec.result as Record<string, any>;

    expect(result.ok).toBe(true);
    expect(result.best).toMatchObject({
      make: 'Honda',
      model: 'Accord',
      year: null,
      source: 'nhtsa',
      confidence: 'low',
    });
    expect(result.best.confidence).not.toBe('high');
    expect(result.best.engine).toContain('2.4');
    expect(result.decoders).toHaveLength(1);
    expect(result.decoders[0]).toMatchObject({
      source: 'nhtsa',
      ok: true,
      year: null,
      model: 'Accord',
    });
    expect(result.decoders[0].notes).toContain('частично');
    expect(result.decoders[0].notes).toContain('год');
    expect(result.warnings.join(' ')).toContain('частично');
    expect(result.warnings.join(' ')).toContain('год');
    expect(exec.trace).toEqual({
      name: 'decode_vin',
      ok: true,
      summary: 'VIN расшифрован частично (NHTSA)',
    });
    expect(JSON.stringify(exec.trace)).not.toContain(VIN);
  });

  it('частичный NHTSA: марка+год без модели/двигателя → ok:true, model null, confidence low, warning про модель', async () => {
    const { fetchImpl } = recordingFetch(() =>
      jsonResponse(
        nhtsaPayload({
          Model: '',
          DisplacementL: '',
          EngineCylinders: '',
          EngineModel: '',
          FuelTypePrimary: '',
          ErrorCode: '0',
        }),
      ),
    );
    const tk = makeToolkit({ env: ENV_NO_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    const result = exec.result as Record<string, any>;

    expect(result.ok).toBe(true);
    expect(result.best).toMatchObject({
      make: 'Honda',
      model: '',
      year: 2003,
      engine: null,
      confidence: 'low',
      source: 'nhtsa',
    });
    expect(result.decoders[0]).toMatchObject({ ok: true, model: null, year: 2003 });
    expect(result.decoders[0].notes).toContain('частично');
    expect(result.decoders[0].notes).toContain('модель');
    expect(result.warnings.join(' ')).toContain('модель');
  });

  it('частичный NHTSA: марка+двигатель без модели/года → ok:true (engine достаточен), confidence low', async () => {
    const { fetchImpl } = recordingFetch(() =>
      jsonResponse(nhtsaPayload({ Model: '', ModelYear: '', ErrorCode: '0' })),
    );
    const tk = makeToolkit({ env: ENV_NO_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    const result = exec.result as Record<string, any>;

    expect(result.ok).toBe(true);
    expect(result.best).toMatchObject({
      make: 'Honda',
      model: '',
      year: null,
      confidence: 'low',
      source: 'nhtsa',
    });
    expect(result.best.engine).toContain('2.4');
    expect(result.decoders[0]).toMatchObject({ ok: true, model: null, year: null });
    expect(result.decoders[0].notes).toContain('частично');
    expect(result.warnings.join(' ')).toContain('модель');
    expect(result.warnings.join(' ')).toContain('год');
  });

  it('частичный NHTSA с ErrorCode != 0: ok:true, notes и warning содержат ErrorCode', async () => {
    const { fetchImpl } = recordingFetch(() =>
      jsonResponse(nhtsaPayload({ ModelYear: '', ErrorCode: '4' })),
    );
    const tk = makeToolkit({ env: ENV_NO_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    const result = exec.result as Record<string, any>;

    expect(result.ok).toBe(true);
    expect(result.best.confidence).toBe('low');
    expect(result.decoders[0].notes).toContain('ErrorCode 4');
    expect(result.decoders[0].notes).toContain('частично');
    const warnings = result.warnings.join(' ');
    expect(warnings).toContain('ErrorCode 4');
    expect(warnings).toContain('частично');
  });

  it('NHTSA только с маркой (без модели, года и двигателя) → по-прежнему VIN_NOT_DECODED', async () => {
    const { fetchImpl } = recordingFetch(() =>
      jsonResponse(
        nhtsaPayload({
          Model: '',
          ModelYear: '',
          DisplacementL: '',
          EngineCylinders: '',
          EngineModel: '',
          FuelTypePrimary: '',
          ErrorCode: '0',
        }),
      ),
    );
    const tk = makeToolkit({ env: ENV_NO_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    expect(exec.result).toMatchObject({
      ok: false,
      available: true,
      code: 'VIN_NOT_DECODED',
    });
    expect(exec.trace.ok).toBe(false);
  });

  it('NHTSA с моделью/годом, но неизвестной маркой → VIN_NOT_DECODED', async () => {
    const { fetchImpl } = recordingFetch(() =>
      jsonResponse(nhtsaPayload({ Make: '', ErrorCode: '0' })),
    );
    const tk = makeToolkit({ env: ENV_NO_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    expect(exec.result).toMatchObject({ ok: false, code: 'VIN_NOT_DECODED' });
  });

  it('сетевые ошибки/таймаут обоих декодеров → VIN_DECODER_UNAVAILABLE, не бросает', async () => {
    const failFetch = (async () => {
      throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    }) as unknown as typeof fetch;
    const tk = makeToolkit({ env: ENV_WITH_KEY, fetchImpl: failFetch });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    expect(exec.result).toMatchObject({
      ok: false,
      available: false,
      code: 'VIN_DECODER_UNAVAILABLE',
      retryable: true,
    });
    expect((exec.result as any).decoders).toHaveLength(2);
    expect(exec.trace.ok).toBe(false);
  });

  it('HTTP 500 NHTSA без ключа → VIN_DECODER_UNAVAILABLE (retryable), не VIN_NOT_DECODED', async () => {
    const { fetchImpl } = recordingFetch(() => jsonResponse({ error: 'upstream' }, 500));
    const tk = makeToolkit({ env: ENV_NO_KEY, fetchImpl });

    const exec = await tk.execute('decode_vin', { vin: VIN }, 0);
    expect(exec.result).toMatchObject({
      ok: false,
      available: false,
      code: 'VIN_DECODER_UNAVAILABLE',
      retryable: true,
    });
    expect(exec.trace.ok).toBe(false);
  });

  it.each([
    ['неверная контрольная буква I', { vin: '000DEMAC7T000000I' }],
    ['слишком короткий', { vin: 'ABC123' }],
    ['не строка', { vin: 123 }],
    ['лишнее поле', { vin: VIN, extra: true }],
    ['null', null],
  ])('невалидные аргументы (%s) → INVALID_TOOL_ARGUMENTS без сети', async (_label, args) => {
    const { fetchImpl, calls } = recordingFetch(() => jsonResponse(nhtsaPayload()));
    const tk = makeToolkit({ fetchImpl });

    const exec = await tk.execute('decode_vin', args, 0);
    expect(exec.result).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    expect(exec.trace).toMatchObject({ name: 'decode_vin', ok: false });
    expect(calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// FAPI-кроссы
// ---------------------------------------------------------------------------

function fapiPart(
  brand: string,
  article: string,
  name: string,
  options: { readonly original?: boolean; readonly rating?: FapiAnalogRating } = {},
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

function fapiRating(
  level: FapiAnalogRatingLevel,
  positive: number,
  negative: number,
  manufacturerConfirmed = false,
): FapiAnalogRating {
  return { level, positive, negative, manufacturerConfirmed };
}

function readyFapi(
  overrides: Partial<Extract<FapiLookupResult, { status: 'ready' }>> = {},
): Extract<FapiLookupResult, { status: 'ready' }> {
  return {
    status: 'ready',
    article: 'OC47',
    sourceProducts: [fapiPart('MANN-FILTER', 'OC47', 'Фильтр масляный', { original: true })],
    analogs: [],
    fromCache: false,
    creditsSpent: 1,
    fetchedAt: 1_800_000_000_000,
    expiresAt: 1_800_000_000_000 + 86_400_000,
    partial: false,
    warnings: [],
    ...overrides,
  };
}

function fakeFapi(
  result: FapiLookupResult | (() => Promise<FapiLookupResult>),
  creditsPerPaidCall = 1,
): { fapi: FapiClient; calls: FapiLookupInput[] } {
  let credits = 0;
  const calls: FapiLookupInput[] = [];
  const fapi: FapiClient = {
    async lookupAnalogs(input): Promise<FapiLookupResult> {
      calls.push(input);
      const value = typeof result === 'function' ? await result() : result;
      if (value.status === 'ready' && !value.fromCache) credits += creditsPerPaidCall;
      return value;
    },
    async fetchImage() {
      return {
        status: 'blocked_external' as const,
        reason: 'fake FAPI: imageList не используется',
        creditsSpent: credits,
        billableOutcomeUnknown: false,
      };
    },
    status: () => 'ready',
    stats: () => ({ creditsSpent: credits, cacheHits: 0, cacheEntries: 0 }),
  };
  return { fapi, calls };
}

describe('fapi_get_crosses', () => {
  const richAnalogs: FapiPart[] = [
    fapiPart('BOSCH', 'F026407100', 'Аналог consultation', {
      rating: fapiRating('consultation', 0, 1),
    }),
    fapiPart('BOSCH', 'F026407200', 'Аналог suitable', { rating: fapiRating('suitable', 3, 0) }),
    fapiPart('MAHLE', 'OC123', 'Аналог manufacturer', {
      rating: fapiRating('manufacturer', 1, 0, true),
    }),
    fapiPart('MAHLE', 'OC123', 'Дубликат manufacturer', {
      rating: fapiRating('manufacturer', 1, 0, true),
    }),
    fapiPart('KNECHT', 'OC999', 'Аналог suitable 2', { rating: fapiRating('suitable', 2, 0) }),
    fapiPart('MANN-FILTER', 'OC47', 'Исходник повторно', { original: true }),
    fapiPart('MAHLE', 'OC123', 'Дубль с другим артикулом-нормализацией', {
      rating: fapiRating('manufacturer', 1, 0, true),
    }),
  ];

  it('передаёт inferred:false и article без brand, сортирует/дедуплицирует и ограничивает выдачу', async () => {
    const { fapi, calls } = fakeFapi(
      readyFapi({
        analogs: richAnalogs,
        warnings: ['FAPI: часть аналогов без рейтинга'],
      }),
    );
    const tk = makeToolkit({ fapi });

    const exec = await tk.execute(
      'fapi_get_crosses',
      { article: 'OC47', brand: 'BOSCH', limit: 2 },
      0,
    );
    const result = exec.result as Record<string, any>;

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ article: 'OC47', inferred: false });
    expect(result).toMatchObject({
      ok: true,
      source: 'fapi',
      article: 'OC47',
      brandRequested: 'BOSCH',
      fromCache: false,
      creditsSpent: 1,
      totalAnalogs: 4,
      truncated: true,
    });
    expect(result.analogs.map((a: any) => `${a.brand} ${a.article}`)).toEqual([
      'MAHLE OC123',
      'BOSCH F026407200',
    ]);
    expect(result.analogs[0].rating).toEqual({
      level: 'manufacturer',
      positive: 1,
      negative: 0,
      manufacturerConfirmed: true,
    });
    expect(result.analogs[1].rating).toEqual({
      level: 'suitable',
      positive: 3,
      negative: 0,
      manufacturerConfirmed: false,
    });
    expect(result.sources).toEqual([
      {
        brand: 'MANN-FILTER',
        article: 'OC47',
        articleNormalized: 'OC47',
        name: 'Фильтр масляный',
        isOriginal: true,
      },
    ]);
    // BOSCH есть среди аналогов, но не среди исходных деталей → предупреждение.
    expect(result.warnings.join(' ')).toContain('BOSCH');
    expect(result.warnings.join(' ')).toContain('MANN-FILTER');
    expect(result.warnings.join(' ')).toContain('часть аналогов без рейтинга');
    expect(exec.trace).toEqual({
      name: 'fapi_get_crosses',
      ok: true,
      summary: 'FAPI-кроссы: найдено 4 аналогов',
      creditsSpent: 1,
      fromCache: false,
    });
  });

  it('бренд-префикс MANN считается совпавшим с MANN-FILTER; default limit=8', async () => {
    const { fapi } = fakeFapi(readyFapi());
    const tk = makeToolkit({ fapi });

    const exec = await tk.execute('fapi_get_crosses', { article: 'OC47', brand: 'MANN' }, 0);
    const result = exec.result as Record<string, any>;
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.analogs).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(result.totalAnalogs).toBe(0);
  });

  it('ответ из кэша не списывает кредит (creditsSpent 0, fromCache true)', async () => {
    const { fapi, calls } = fakeFapi(
      readyFapi({
        fromCache: true,
        analogs: [
          fapiPart('MAHLE', 'OC123', 'Аналог', { rating: fapiRating('manufacturer', 1, 0, true) }),
        ],
      }),
    );
    const tk = makeToolkit({ fapi });

    const exec = await tk.execute('fapi_get_crosses', { article: 'OC47' }, 0);
    const result = exec.result as Record<string, any>;
    expect(calls).toHaveLength(1);
    expect(result.creditsSpent).toBe(0);
    expect(result.fromCache).toBe(true);
    expect(exec.trace).toMatchObject({ ok: true, creditsSpent: 0, fromCache: true });
  });

  it('blocked_external → FAPI_UNAVAILABLE (available:false), trace ok:false', async () => {
    const { fapi } = fakeFapi({
      status: 'blocked_external',
      article: 'OC47',
      reason: 'Серверный ключ FAPI не настроен.',
      missing: ['FAPI_API_KEY'],
      creditsSpent: 0,
    });
    const tk = makeToolkit({ fapi });

    const exec = await tk.execute('fapi_get_crosses', { article: 'OC47' }, 0);
    expect(exec.result).toMatchObject({
      ok: false,
      available: false,
      code: 'FAPI_UNAVAILABLE',
      retryable: false,
      message: 'Серверный ключ FAPI не настроен.',
    });
    expect(exec.trace).toMatchObject({ name: 'fapi_get_crosses', ok: false });
  });

  it('без fapi и без db возвращает FAPI_UNAVAILABLE (blocked client, без сети)', async () => {
    const tk = makeToolkit();
    const exec = await tk.execute('fapi_get_crosses', { article: 'OC47' }, 0);
    expect(exec.result).toMatchObject({ ok: false, available: false, code: 'FAPI_UNAVAILABLE' });
    expect(exec.trace.ok).toBe(false);
  });

  function fakeFapiDb(rows: readonly Record<string, unknown>[] = []) {
    const inserts: Array<{ readonly table: unknown; readonly values: Record<string, any> }> = [];
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: (_condition: unknown) => {
            // fapiClientFor сначала читает наличие секретов компании (прямой
            // await .where(...)); в фейковой БД секретов нет → используется
            // переданный fallback options.fapi. Кэш FAPI читается через .limit().
            const selected = table === integrationSecrets ? [] : rows;
            return Object.assign(Promise.resolve(selected), {
              limit: async (_count: number) => selected,
            });
          },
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

  it('с db идёт через loadFapiForSearch: inferred:false, ledger requestId с callIndex, sourceItems/warnings/credits', async () => {
    const { db, inserts } = fakeFapiDb();
    const { fapi, calls } = fakeFapi(
      readyFapi({
        analogs: [
          fapiPart('MAHLE', 'OC123', 'Аналог', {
            rating: fapiRating('manufacturer', 1, 0, true),
          }),
        ],
        warnings: ['FAPI: предупреждение'],
      }),
    );
    const tk = makeToolkit({ db, fapi });

    const exec = await tk.execute('fapi_get_crosses', { article: 'OC47' }, 7);
    const result = exec.result as Record<string, any>;

    expect(calls).toEqual([{ article: 'OC47', inferred: false }]);
    expect(result).toMatchObject({ ok: true, fromCache: false, creditsSpent: 1, totalAnalogs: 1 });
    expect(result.sources).toHaveLength(1);
    expect(result.analogs[0]).toMatchObject({
      brand: 'MAHLE',
      article: 'OC123',
      rating: { level: 'manufacturer', manufacturerConfirmed: true },
    });
    expect(result.warnings).toContain('FAPI: предупреждение');
    expect(exec.trace).toMatchObject({ ok: true, creditsSpent: 1, fromCache: false });

    const ledger = inserts.find((entry) => entry.table === fapiCreditLedger);
    expect(ledger?.values).toMatchObject({
      companyId: 'company-1',
      requestId: 'req-1:fapi:7:1',
      credits: 1,
    });
    expect(ledger?.values.articleKey).toMatch(/#INFERRED0$/);
    const cache = inserts.find((entry) => entry.table === fapiCache);
    expect(cache?.values.articleKey).toMatch(/#INFERRED0$/);
  });

  it('с db: попадание в кэш БД → fromCache:true, creditsSpent 0, FAPI не вызывается', async () => {
    const payload = {
      analogs: [
        {
          brand: 'MAHLE',
          articleOriginal: 'OC123',
          articleNormalized: 'OC123',
          name: 'Аналог из кэша',
          isOriginal: false,
        },
      ],
      sourceProducts: [
        {
          brand: 'MANN-FILTER',
          articleOriginal: 'OC47',
          articleNormalized: 'OC47',
          name: 'Фильтр масляный',
          isOriginal: true,
        },
      ],
    };
    const { db } = fakeFapiDb([{ payload, expiresAt: new Date(Date.now() + 60_000) }]);
    const { fapi, calls } = fakeFapi(readyFapi());
    const tk = makeToolkit({ db, fapi });

    const exec = await tk.execute('fapi_get_crosses', { article: 'OC47' }, 0);
    const result = exec.result as Record<string, any>;
    expect(calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: true, fromCache: true, creditsSpent: 0, totalAnalogs: 1 });
    expect(result.sources).toHaveLength(1);
    expect(exec.trace).toMatchObject({ ok: true, fromCache: true, creditsSpent: 0 });
  });

  it('с db: ошибка FAPI (timeout) из loadFapiForSearch → FAPI_TIMEOUT с billableOutcomeUnknown, не бросает', async () => {
    const { db } = fakeFapiDb();
    const { fapi } = fakeFapi({
      status: 'error',
      article: 'OC47',
      error: { code: 'timeout', message: 'FAPI не ответил', retryable: true },
      creditsSpent: 0,
      billableOutcomeUnknown: true,
    });
    const tk = makeToolkit({ db, fapi });

    const exec = await tk.execute('fapi_get_crosses', { article: 'OC47' }, 0);
    expect(exec.result).toMatchObject({
      ok: false,
      available: true,
      code: 'FAPI_TIMEOUT',
      retryable: true,
      billableOutcomeUnknown: true,
    });
    expect(exec.trace.ok).toBe(false);
  });

  it.each([
    ['payment_required', 'FAPI_PAYMENT_REQUIRED', false, false],
    ['auth', 'FAPI_AUTH', false, false],
    ['access_denied', 'FAPI_AUTH', false, false],
    ['rate_limited', 'FAPI_RATE_LIMITED', true, true],
    ['timeout', 'FAPI_TIMEOUT', true, true],
    ['network', 'FAPI_ERROR', true, true],
    ['upstream_error', 'FAPI_ERROR', true, true],
  ] as const)(
    'ошибка FAPI %s → %s, не бросает',
    async (errorCode, expectedCode, available, retryable) => {
      const result: FapiLookupResult = {
        status: 'error',
        article: 'OC47',
        error: {
          code: errorCode,
          message: 'FAPI временно недоступен',
          retryable:
            errorCode === 'rate_limited' ||
            errorCode === 'timeout' ||
            errorCode === 'network' ||
            errorCode === 'upstream_error',
        },
        creditsSpent: 0,
        billableOutcomeUnknown: errorCode === 'timeout',
      };
      const { fapi } = fakeFapi(result);
      const tk = makeToolkit({ fapi });

      const exec = await tk.execute('fapi_get_crosses', { article: 'OC47' }, 0);
      const body = exec.result as Record<string, any>;
      expect(body).toMatchObject({ ok: false, available, code: expectedCode, retryable });
      if (errorCode === 'timeout') expect(body.billableOutcomeUnknown).toBe(true);
      expect(exec.trace.ok).toBe(false);
    },
  );

  it('исключение из lookupAnalogs → FAPI_ERROR без сырого текста ошибки', async () => {
    const { fapi } = fakeFapi(async () => {
      throw new Error('boom-secret-stack');
    });
    const tk = makeToolkit({ fapi });

    const exec = await tk.execute('fapi_get_crosses', { article: 'OC47' }, 0);
    const body = exec.result as Record<string, any>;
    expect(body).toMatchObject({ ok: false, code: 'FAPI_ERROR', billableOutcomeUnknown: true });
    expect(JSON.stringify(exec)).not.toContain('boom-secret-stack');
    expect(exec.trace.ok).toBe(false);
  });

  it.each([
    ['пустой article', { article: '   ' }],
    ['article с pipe', { article: 'OC|47' }],
    ['article с control-символом', { article: 'OC\u000047' }],
    ['article длиннее 120', { article: 'A'.repeat(121) }],
    ['пустой brand', { article: 'OC47', brand: '' }],
    ['brand с pipe', { article: 'OC47', brand: 'MANN|FILTER' }],
    ['limit 0', { article: 'OC47', limit: 0 }],
    ['limit 16', { article: 'OC47', limit: 16 }],
    ['limit не целый', { article: 'OC47', limit: 2.5 }],
    ['лишнее поле', { article: 'OC47', extra: 1 }],
    ['null', null],
  ])('невалидные аргументы (%s) → INVALID_TOOL_ARGUMENTS, FAPI не вызывается', async (_label, args) => {
    const { fapi, calls } = fakeFapi(readyFapi());
    const tk = makeToolkit({ fapi });

    const exec = await tk.execute('fapi_get_crosses', args, 0);
    expect(exec.result).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    expect(exec.trace).toMatchObject({ name: 'fapi_get_crosses', ok: false });
    expect(calls).toHaveLength(0);
  });

  it('лимит вызовов инструмента → TOOL_CALL_LIMIT, лишний вызов не уходит в FAPI', async () => {
    const { fapi, calls } = fakeFapi(readyFapi());
    const tk = makeToolkit({ fapi });
    const limit = AI_TOOL_LIMITS.fapi_get_crosses;

    for (let i = 0; i < limit; i += 1) {
      const exec = await tk.execute('fapi_get_crosses', { article: `OC${i}` }, i);
      expect(exec.trace.ok).toBe(true);
    }
    expect(calls).toHaveLength(limit);

    const exceeded = await tk.execute('fapi_get_crosses', { article: 'OC-extra' }, limit);
    expect(exceeded.result).toMatchObject({ ok: false, code: 'TOOL_CALL_LIMIT' });
    expect(exceeded.trace.ok).toBe(false);
    expect(calls).toHaveLength(limit);
  });
});

// ---------------------------------------------------------------------------
// check_offers
// ---------------------------------------------------------------------------

function offer(
  overrides: Partial<SiteOffer> & { readonly purchasePriceKopecks?: number; readonly supplierId?: string },
): SiteOffer {
  return {
    brand: 'MANN-FILTER',
    article: 'W 712/75',
    name: 'Фильтр масляный',
    retailPriceKopecks: 90_000,
    quantity: 1,
    deliveryDays: 3,
    isOriginal: true,
    ...overrides,
  } as SiteOffer;
}

describe('check_offers', () => {
  it('возвращает до 5 лучших публичных офферов, сортирует по цене/сроку и не пробрасывает закупку', async () => {
    const loaderCalls: unknown[] = [];
    const rawOffers: SiteOffer[] = [
      offer({ retailPriceKopecks: 90_000, deliveryDays: 2, purchasePriceKopecks: 50_000, supplierId: 'secret-supplier' }),
      offer({ retailPriceKopecks: 70_000, deliveryDays: 3, article: 'W 712/75 b' }),
      offer({ retailPriceKopecks: 70_000, deliveryDays: 1, article: 'W 712/75 a', quantity: 4 }),
      offer({ retailPriceKopecks: 95_000, deliveryDays: 1 }),
      offer({ retailPriceKopecks: 80_000, deliveryDays: 5, quantity: 0, isOriginal: false }),
      offer({ retailPriceKopecks: 85_000, deliveryDays: 4 }),
    ];
    const tk = makeToolkit({
      loadOffers: async (input) => {
        loaderCalls.push(input);
        return {
          availability: 'in_stock',
          offers: rawOffers,
          photo: { sha256: 'a'.repeat(64), mime: 'image/jpeg' },
          yandexUrl: 'https://yandex.ru/products/model/123',
          fetchedAt: '2026-12-17T10:00:00.000Z',
        };
      },
    });

    const exec = await tk.execute(
      'check_offers',
      { brand: 'MANN-FILTER', article: 'W 712/75' },
      0,
    );
    const result = exec.result as Record<string, any>;

    expect(loaderCalls).toEqual([{ brand: 'MANN-FILTER', article: 'W 712/75' }]);
    expect(result).toMatchObject({
      ok: true,
      brand: 'MANN-FILTER',
      article: 'W 712/75',
      availability: 'in_stock',
      totalOffers: 6,
      truncated: true,
      photo: true,
      yandexUrl: 'https://yandex.ru/products/model/123',
      fetchedAt: '2026-12-17T10:00:00.000Z',
    });
    expect(result.offers.map((item: any) => item.retailPriceKopecks)).toEqual([
      70_000, 70_000, 80_000, 85_000, 90_000,
    ]);
    expect(result.offers[0]).toEqual({
      brand: 'MANN-FILTER',
      article: 'W 712/75 a',
      name: 'Фильтр масляный',
      retailPriceKopecks: 70_000,
      quantity: 4,
      deliveryDays: 1,
      isOriginal: true,
    });
    expect(result.offers[2]).toMatchObject({ isOriginal: false, quantity: 0 });
    expect(Object.keys(result.offers[0]).sort()).toEqual(
      ['article', 'brand', 'deliveryDays', 'isOriginal', 'name', 'quantity', 'retailPriceKopecks'].sort(),
    );
    expect(JSON.stringify(exec)).not.toContain('purchasePrice');
    expect(JSON.stringify(exec)).not.toContain('secret-supplier');
    expect(JSON.stringify(exec)).not.toContain('50000');
    expect(exec.trace).toEqual({
      name: 'check_offers',
      ok: true,
      summary: 'Проверены предложения поставщиков: 6',
    });
  });

  it('пустая выдача — валидный ok:true с availability/photo:boolean', async () => {
    const tk = makeToolkit();
    const exec = await tk.execute('check_offers', { brand: 'BOSCH', article: 'NO-SUCH' }, 0);
    expect(exec.result).toMatchObject({
      ok: true,
      brand: 'BOSCH',
      article: 'NO-SUCH',
      availability: 'unknown',
      offers: [],
      totalOffers: 0,
      truncated: false,
      photo: false,
      yandexUrl: '',
    });
    expect(exec.trace.ok).toBe(true);
  });

  it('ошибка загрузчика → OFFERS_UNAVAILABLE, trace ok:false, не бросает', async () => {
    const tk = makeToolkit({
      loadOffers: async () => {
        throw new Error('db-connection-secret');
      },
    });
    const exec = await tk.execute('check_offers', { brand: 'BOSCH', article: 'X1' }, 0);
    const body = exec.result as Record<string, any>;
    expect(body).toMatchObject({
      ok: false,
      available: false,
      code: 'OFFERS_UNAVAILABLE',
      retryable: true,
    });
    expect(JSON.stringify(exec)).not.toContain('db-connection-secret');
    expect(exec.trace).toMatchObject({ name: 'check_offers', ok: false });
  });

  it('неожиданная форма результата загрузчика → TOOL_INTERNAL_ERROR, не бросает', async () => {
    const tk = makeToolkit({
      loadOffers: async () => null as unknown as SiteOffersResult,
    });
    const exec = await tk.execute('check_offers', { brand: 'BOSCH', article: 'X1' }, 0);
    expect(exec.result).toMatchObject({ ok: false, code: 'TOOL_INTERNAL_ERROR' });
    expect(exec.trace).toMatchObject({ name: 'check_offers', ok: false });
  });

  it.each([
    ['без brand', { article: 'X1' }],
    ['без article', { brand: 'BOSCH' }],
    ['пустой brand', { brand: '  ', article: 'X1' }],
    ['brand с pipe', { brand: 'A|B', article: 'X1' }],
    ['article с control-символом', { brand: 'BOSCH', article: 'X\u00001' }],
    ['article длиннее 120', { brand: 'BOSCH', article: 'A'.repeat(121) }],
    ['лишнее поле', { brand: 'BOSCH', article: 'X1', extra: 'yes' }],
    ['null', null],
  ])('невалидные аргументы (%s) → INVALID_TOOL_ARGUMENTS, загрузчик не вызывается', async (_label, args) => {
    let called = 0;
    const tk = makeToolkit({
      loadOffers: async () => {
        called += 1;
        return emptyOffers();
      },
    });
    const exec = await tk.execute('check_offers', args, 0);
    expect(exec.result).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    expect(exec.trace).toMatchObject({ name: 'check_offers', ok: false });
    expect(called).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Контракт definitions/execute
// ---------------------------------------------------------------------------

describe('контракт toolkit', () => {
  it('definitions — 5 DeepSeek function definitions с точными именами и strict-схемами', () => {
    const tk = makeToolkit();
    expect(tk.definitions).toHaveLength(5);
    expect(tk.definitions.map((definition) => definition.type)).toEqual(Array(5).fill('function'));
    expect(tk.definitions.map((definition) => definition.function.name)).toEqual([...AI_TOOL_NAMES]);
    expect([...AI_TOOL_NAMES]).toEqual([
      'decode_vin',
      'web_search',
      'web_fetch',
      'fapi_get_crosses',
      'check_offers',
    ]);

    const byName = new Map(tk.definitions.map((definition) => [definition.function.name, definition.function]));
    for (const [name, definition] of byName) {
      expect(definition.description.length, name).toBeGreaterThan(20);
      expect(definition.parameters['type'], name).toBe('object');
      expect(definition.parameters['additionalProperties'], name).toBe(false);
      expect(Array.isArray(definition.parameters['required']), name).toBe(true);
      expect(typeof definition.parameters['properties'], name).toBe('object');
    }
    const props = (name: string): Record<string, any> =>
      byName.get(name)?.parameters['properties'] as Record<string, any>;

    expect(Object.keys(props('decode_vin'))).toEqual(['vin']);
    expect(byName.get('decode_vin')?.parameters['required']).toEqual(['vin']);
    expect(Object.keys(props('web_search')).sort()).toEqual(['limit', 'query']);
    expect(props('web_search')['limit']).toMatchObject({ type: 'integer', minimum: 1, maximum: 8 });
    expect(byName.get('web_search')?.parameters['required']).toEqual(['query']);
    expect(Object.keys(props('web_fetch'))).toEqual(['url']);
    expect(Object.keys(props('fapi_get_crosses')).sort()).toEqual(['article', 'brand', 'limit']);
    expect(props('fapi_get_crosses')['limit']).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 15,
    });
    expect(byName.get('fapi_get_crosses')?.parameters['required']).toEqual(['article']);
    expect(Object.keys(props('check_offers')).sort()).toEqual(['article', 'brand']);
    expect(byName.get('check_offers')?.parameters['required']).toEqual(['brand', 'article']);
  });

  it('неизвестное имя инструмента → INVALID_TOOL_ARGUMENTS, не бросает', async () => {
    const tk = makeToolkit();
    const exec = await tk.execute('drop_tables', { sql: 'x' }, 0);
    expect(exec.result).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    expect(exec.trace).toMatchObject({ name: 'drop_tables', ok: false });
  });

  it('каждый инструмент с null-аргументами отвечает INVALID_TOOL_ARGUMENTS и не бросает', async () => {
    const tk = makeToolkit();
    for (const name of AI_TOOL_NAMES) {
      const exec = await tk.execute(name, null, 0);
      expect(exec.result, name).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
      expect(exec.trace, name).toMatchObject({ name, ok: false });
      expect(typeof exec.trace.summary, name).toBe('string');
    }
  });
});

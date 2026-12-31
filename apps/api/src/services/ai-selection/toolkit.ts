/**
 * Toolkit агентного ИИ-подбора запчастей (DeepSeek native function calling).
 *
 * Пять инструментов:
 *  - decode_vin        — Auto.dev (если задан ключ) → бесплатный NHTSA vPIC;
 *  - web_search        — DuckDuckGo HTML → Lite, кэш 15 мин, cooldown при 202;
 *  - web_fetch         — безопасное чтение HTTPS-страниц (SSRF-фильтр);
 *  - fapi_get_crosses  — подтверждённые кроссы FAPI (inferred=0), с учётом кредитов;
 *  - check_offers      — реальные публичные офферы поставщиков (название/наличие/цена).
 *
 * Правила: execute никогда не бросает наружу; ошибки аргументов/сети/инструментов
 * возвращаются структурно `{ok:false, code, message, ...}` с trace.ok=false.
 * Секреты, VIN и stack trace в trace/результаты не попадают. Аргументы не логируются.
 */
import type { Env } from '@autopartsdemo/config';
import type { Database } from '@autopartsdemo/db';
import {
  classifyFapiAnalogRating,
  type FapiAnalogRating,
  type FapiAnalogRatingLevel,
  type FapiClient,
  type FapiLookupResult,
  type FapiPart,
} from '@autopartsdemo/integrations';
import { z } from 'zod';

import { fapiClientFor } from '../../lib/fapi-runtime.js';
import { decodeAutoDevVin, type AutoDevVin } from '../auto-dev.js';
import { loadFapiForSearch } from '../quotes.js';
import type { SiteOffersResult } from '../site-offers.js';
import { mapDriveType, mapNhtsaVin } from '../vehicle-resolver.js';
import type { SiteOffersLoader } from './selection.js';
import { normalizeVin } from './vin.js';
import {
  containsVinLikeToken,
  runWebFetch,
  runWebSearch,
  type DnsLookup,
  type WebFetchOutcome,
  type WebSearchOutcome,
} from './web-tools.js';

// ---------------------------------------------------------------------------
// Публичный контракт (имена/типы импортируются агентом цикла и роутами)
// ---------------------------------------------------------------------------

export interface AiToolDefinition {
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

export interface AiToolTraceEntry {
  readonly name: string;
  readonly ok: boolean;
  readonly summary: string;
  readonly url?: string;
  readonly title?: string;
  readonly creditsSpent?: number;
  readonly fromCache?: boolean;
}

export interface AiToolExecution {
  readonly result: unknown;
  readonly trace: AiToolTraceEntry;
}

export interface AiToolkit {
  readonly definitions: readonly AiToolDefinition[];
  execute(name: string, args: unknown, callIndex: number): Promise<AiToolExecution>;
}

export interface AiToolkitOptions {
  readonly env: Env;
  readonly companyId: string;
  readonly requestId: string;
  readonly loadOffers: SiteOffersLoader;
  readonly db?: Database;
  readonly fapi?: FapiClient;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  /** DI для тестов web_fetch; production — node:dns/promises.lookup. */
  readonly dnsLookup?: DnsLookup;
}

export const AI_TOOL_NAMES = [
  'decode_vin',
  'web_search',
  'web_fetch',
  'fapi_get_crosses',
  'check_offers',
] as const;

export type AiToolName = (typeof AI_TOOL_NAMES)[number];

/** Защитные лимиты вызовов на один подбор (дополняют общий лимит цикла). */
export const AI_TOOL_LIMITS: Readonly<Record<AiToolName, number>> = {
  decode_vin: 3,
  web_search: 4,
  web_fetch: 5,
  fapi_get_crosses: 5,
  check_offers: 6,
};

function isAiToolName(value: string): value is AiToolName {
  return (AI_TOOL_NAMES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// JSON Schema definitions для DeepSeek function calling
// ---------------------------------------------------------------------------

function toolDefinition(
  name: AiToolName,
  description: string,
  properties: Record<string, unknown>,
  required: readonly string[],
): AiToolDefinition {
  return {
    type: 'function',
    function: {
      name,
      description,
      parameters: {
        type: 'object',
        properties,
        required: [...required],
        additionalProperties: false,
      },
    },
  };
}

const DEFINITIONS: readonly AiToolDefinition[] = Object.freeze([
  toolDefinition(
    'decode_vin',
    'Расшифровать 17-символьный VIN (марка, модель, год, двигатель, кузов, привод, КПП, топливо). Используй, когда пользователь дал VIN или он есть в СТС. Никогда не вставляй VIN в web_search.',
    {
      vin: {
        type: 'string',
        description: 'VIN из 17 латинских букв/цифр (без I, O, Q); пробелы допускаются.',
      },
    },
    ['vin'],
  ),
  toolDefinition(
    'web_search',
    'Найти информацию в интернете через DuckDuckGo: типовые неисправности, расположение детали, OEM-номера, аналоги, устройство узла. Если общий веб-поиск недоступен, а в запросе есть артикул (например, 48510-09280 или 90915-YZZJ1), автоматически проверяет автокаталоги exist.ru, emex.ru и autopiter.ru по этому артикулу (provider parts_catalogs). Запрос — короткая текстовая фраза без VIN и персональных данных. Возвращает title/url/snippet; при необходимости прочитай страницу через web_fetch.',
    {
      query: {
        type: 'string',
        description: 'Поисковый запрос на русском или английском, 2–240 символов, без VIN.',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 8,
        description: 'Сколько результатов вернуть (по умолчанию 5).',
      },
    },
    ['query'],
  ),
  toolDefinition(
    'web_fetch',
    'Прочитать текстовую HTTPS-страницу из результатов web_search (HTML/текст/XML/JSON). Возвращает title и очищенный текст до 7000 символов. Не используй для изображений, PDF и произвольных сайтов без ссылки из поиска.',
    {
      url: {
        type: 'string',
        description: 'Полный https-URL (порт 443, без логина/пароля).',
      },
    },
    ['url'],
  ),
  toolDefinition(
    'fapi_get_crosses',
    'Получить из каталога FAPI подтверждённые кроссы (аналоги) по артикулу. Запрос платный (1 кредит при отсутствии кэша), поэтому вызывай только для перспективных артикулов/кандидатов. Возвращает исходные детали, аналоги с рейтингом manufacturer/suitable/consultation, предупреждения. inferred=false отсекает слабые кроссы.',
    {
      article: {
        type: 'string',
        description: 'Артикул детали (1–120 символов, без | и управляющих символов).',
      },
      brand: {
        type: 'string',
        description: 'Необязательный бренд исходной детали для сверки (1–120 символов).',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 15,
        description: 'Максимум аналогов в ответе (по умолчанию 8).',
      },
    },
    ['article'],
  ),
  toolDefinition(
    'check_offers',
    'Проверить реальные предложения поставщиков у магазина по точным brand+article: название, наличие, розничная цена, срок, оригинальность, фото. Используй для проверки кандидатов и перед финальным выбором; цены и наличие бери только отсюда.',
    {
      brand: {
        type: 'string',
        description: 'Бренд детали (1–120 символов), например MANN-FILTER.',
      },
      article: {
        type: 'string',
        description: 'Артикул детали (1–120 символов), например W 712/75.',
      },
    },
    ['brand', 'article'],
  ),
]);

// ---------------------------------------------------------------------------
// Общие helpers
// ---------------------------------------------------------------------------

const CONTROL_OR_PIPE_RE = /[\u0000-\u001f\u007f|]/u;

function safeText(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (cleaned.length === 0) return null;
  return cleaned.length > maxChars ? `${cleaned.slice(0, Math.max(0, maxChars - 1))}…` : cleaned;
}

function normalizedToken(value: string): string {
  return value.normalize('NFC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function invalidArguments(name: string, message: string): AiToolExecution {
  return {
    result: { ok: false, available: true, code: 'INVALID_TOOL_ARGUMENTS', message },
    trace: { name, ok: false, summary: 'Некорректные аргументы инструмента' },
  };
}

const PART_FIELD_SCHEMA = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !CONTROL_OR_PIPE_RE.test(value), {
    message: 'Значение не должно содержать управляющие символы и |',
  });

const decodeVinArgsSchema = z.strictObject({
  vin: z.string().trim().min(1).max(64),
});

const webSearchArgsSchema = z.strictObject({
  query: z.string().trim().min(2).max(240),
  limit: z.number().int().min(1).max(8).optional(),
});

const webFetchArgsSchema = z.strictObject({
  url: z.string().trim().min(1).max(2_048),
});

const fapiCrossesArgsSchema = z.strictObject({
  article: PART_FIELD_SCHEMA,
  brand: PART_FIELD_SCHEMA.optional(),
  limit: z.number().int().min(1).max(15).optional(),
});

const checkOffersArgsSchema = z.strictObject({
  brand: PART_FIELD_SCHEMA,
  article: PART_FIELD_SCHEMA,
});

// ---------------------------------------------------------------------------
// decode_vin
// ---------------------------------------------------------------------------

const NHTSA_DECODE_URL = 'https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValuesExtended';
const NHTSA_TIMEOUT_MS = 12_000;

interface VinDecoderInfo {
  readonly source: 'auto.dev' | 'nhtsa';
  readonly ok: boolean;
  readonly make: string | null;
  readonly model: string | null;
  readonly year: number | null;
  readonly engine: string | null;
  readonly bodyType: string | null;
  readonly drive: string | null;
  readonly transmission: string | null;
  readonly fuel: string | null;
  readonly notes?: string;
}

interface DecodedBest {
  readonly make: string;
  readonly model: string;
  readonly year: number | null;
  readonly engine: string | null;
  readonly bodyType: string | null;
  readonly drive: string | null;
  readonly transmission: string | null;
  readonly confidence: 'high' | 'medium' | 'low';
  readonly source: 'auto.dev' | 'nhtsa';
}

function emptyDecoderInfo(source: 'auto.dev' | 'nhtsa', notes?: string): VinDecoderInfo {
  return {
    source,
    ok: false,
    make: null,
    model: null,
    year: null,
    engine: null,
    bodyType: null,
    drive: null,
    transmission: null,
    fuel: null,
    ...(notes !== undefined && notes.length > 0 ? { notes } : {}),
  };
}

function autoDevInfo(data: AutoDevVin): VinDecoderInfo {
  const notes = [
    data.yearEncoded === false ? 'год определён декодером' : null,
    data.checksum === false ? 'контрольная сумма VIN не совпала' : null,
    data.ambiguous || data.yearAmbiguous ? 'возможна неоднозначность модели/года' : null,
  ]
    .filter((part): part is string => part !== null)
    .join('; ');
  return {
    source: 'auto.dev',
    ok: true,
    make: safeText(data.make, 80),
    model: safeText(data.model, 120),
    year: data.year,
    engine: safeText(data.engine, 200),
    bodyType: safeText(data.body, 80),
    drive: mapDriveType(data.drive),
    transmission: safeText(data.transmission, 80),
    fuel: safeText(data.fuel, 60),
    ...(notes.length > 0 ? { notes } : {}),
  };
}

function timeoutLike(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

interface NhtsaDecodeOutcome {
  readonly info: VinDecoderInfo;
  readonly transportError: boolean;
  /** NHTSA дал полезные данные, но без года и/или модели — это не отказ. */
  readonly partial: boolean;
  readonly missingFields: readonly string[];
  /** ErrorCode NHTSA ('' — не пришёл). */
  readonly errorCode: string;
}

async function decodeNhtsaForTool(vin: string, fetchImpl: typeof fetch): Promise<NhtsaDecodeOutcome> {
  const failed = (notes: string, transportError = false): NhtsaDecodeOutcome => ({
    info: emptyDecoderInfo('nhtsa', notes),
    transportError,
    partial: false,
    missingFields: [],
    errorCode: '',
  });

  let response: Response;
  try {
    response = await fetchImpl(`${NHTSA_DECODE_URL}/${vin}?format=json`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(NHTSA_TIMEOUT_MS),
    });
  } catch (error) {
    return failed(
      timeoutLike(error) ? 'NHTSA не ответил вовремя' : 'NHTSA недоступен по сети',
      true,
    );
  }
  if (!response.ok) {
    return failed(
      `NHTSA вернул HTTP ${response.status}`,
      response.status >= 500 || response.status === 429,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return failed('NHTSA вернул некорректный ответ', true);
  }

  const rows = (payload as { Results?: unknown } | null)?.Results;
  const first = Array.isArray(rows) && rows.length > 0 ? (rows[0] as unknown) : null;
  const row =
    typeof first === 'object' && first !== null && !Array.isArray(first)
      ? (first as Record<string, unknown>)
      : null;
  const rawErrorCode = row?.['ErrorCode'];
  const errorCode =
    typeof rawErrorCode === 'string'
      ? rawErrorCode.trim()
      : typeof rawErrorCode === 'number'
        ? String(rawErrorCode)
        : '';

  const candidate = mapNhtsaVin(payload);
  const hasKnownMake = candidate !== null && candidate.make !== 'Неизвестная марка';
  const hasModel = candidate !== null && candidate.model !== 'Модель не определена';
  const hasYear = candidate !== null && candidate.yearsFrom !== null;
  const hasEngine =
    candidate !== null && candidate.engine !== null && candidate.engine.trim().length > 0;
  const meaningful = hasModel || hasYear || hasEngine;
  // Частичный ответ (например, не-US/старый VIN: марка/модель/двигатель есть,
  // год пуст) полезен модели — не превращаем его в VIN_NOT_DECODED. Отказ
  // только если нет известной марки или нет ни модели, ни года, ни двигателя.
  if (candidate === null || !hasKnownMake || !meaningful || errorCode.length === 0) {
    return failed(
      errorCode.length > 0
        ? `NHTSA не расшифровал VIN (ErrorCode ${safeText(errorCode, 20) ?? ''})`
        : 'NHTSA не вернул марку и полезные данные (модель/год/двигатель) или ErrorCode',
    );
  }

  const missingFields: string[] = [];
  if (!hasModel) missingFields.push('модель');
  if (!hasYear) missingFields.push('год выпуска');
  if (!hasEngine) missingFields.push('двигатель');
  const partial = !hasModel || !hasYear;

  const noteParts: string[] = [];
  if (partial) {
    noteParts.push(
      `NHTSA расшифровал VIN частично: не определены ${missingFields.join(', ')} — проверь данные по документам`,
    );
  } else if (missingFields.length > 0) {
    noteParts.push(`NHTSA не определил: ${missingFields.join(', ')}`);
  }
  if (errorCode !== '0') {
    noteParts.push(`NHTSA ErrorCode ${safeText(errorCode, 20) ?? ''} — проверь данные`);
  }
  const notes = noteParts.join('; ');
  return {
    info: {
      source: 'nhtsa',
      ok: true,
      make: safeText(candidate.make, 80),
      model: hasModel ? safeText(candidate.model, 120) : null,
      year: candidate.yearsFrom,
      engine: safeText(candidate.engine, 200),
      bodyType: safeText(candidate.bodyType, 80),
      drive: candidate.drive,
      transmission: safeText(candidate.transmission, 80),
      fuel: safeText(row?.['FuelTypePrimary'], 60),
      ...(notes.length > 0 ? { notes } : {}),
    },
    transportError: false,
    partial,
    missingFields,
    errorCode,
  };
}

async function executeDecodeVin(
  args: unknown,
  options: AiToolkitOptions,
  fetchImpl: typeof fetch,
): Promise<AiToolExecution> {
  const parsed = decodeVinArgsSchema.safeParse(args);
  if (!parsed.success) {
    return invalidArguments('decode_vin', 'Укажи VIN одним строковым полем vin.');
  }
  const vin = normalizeVin(parsed.data.vin);
  if (vin === null) {
    return invalidArguments(
      'decode_vin',
      'Некорректный VIN: нужен 17-символьный номер из латинских букв и цифр без I, O, Q.',
    );
  }

  const key = typeof options.env.AUTO_DEV_API_KEY === 'string' ? options.env.AUTO_DEV_API_KEY.trim() : '';
  const decoders: VinDecoderInfo[] = [];
  let autoTransportError = false;
  let nhtsaTransportError = false;
  let auto: VinDecoderInfo | null = null;
  let nhtsa: VinDecoderInfo | null = null;

  if (key.length > 0) {
    let autoResult: Awaited<ReturnType<typeof decodeAutoDevVin>>;
    try {
      autoResult = await decodeAutoDevVin(vin, key, fetchImpl);
    } catch {
      autoResult = { status: 'error', reason: 'network', message: 'Auto.dev временно недоступен' };
    }
    if (autoResult.status === 'ok') {
      auto = autoDevInfo(autoResult.data);
      // Для «чистой» расшифровки нужны марка, модель и год. Если Auto.dev дал
      // только часть данных — это считается пустым результатом и идёт fallback
      // на бесплатный NHTSA (он может дозаполнить год).
      if (auto.make === null || auto.model === null || auto.year === null) {
        auto = emptyDecoderInfo('auto.dev', 'Auto.dev не определил марку, модель или год');
      }
    } else {
      auto = emptyDecoderInfo('auto.dev', safeText(autoResult.message, 160) ?? 'Auto.dev не дал результата');
      autoTransportError =
        autoResult.reason === 'network' ||
        autoResult.reason === 'rate_limited' ||
        autoResult.reason === 'invalid_response';
    }
    decoders.push(auto);

    // NHTSA — только если Auto.dev не дал пригодной расшифровки.
    if (auto.ok) {
      const sourceLabel = 'Auto.dev';
      const warnings: string[] = [];
      const best: DecodedBest = {
        make: auto.make ?? '',
        model: auto.model ?? '',
        year: auto.year,
        engine: auto.engine,
        bodyType: auto.bodyType,
        drive: auto.drive,
        transmission: auto.transmission,
        confidence: 'medium',
        source: 'auto.dev',
      };
      return {
        result: { ok: true, vin, decoders, best, warnings },
        trace: { name: 'decode_vin', ok: true, summary: `VIN расшифрован (${sourceLabel})` },
      };
    }
  }

  const nhtsaOutcome = await decodeNhtsaForTool(vin, fetchImpl);
  nhtsa = nhtsaOutcome.info;
  nhtsaTransportError = nhtsaOutcome.transportError;
  decoders.push(nhtsa);

  if (!nhtsa.ok) {
    const unavailable = autoTransportError || nhtsaTransportError;
    if (unavailable) {
      return {
        result: {
          ok: false,
          available: false,
          code: 'VIN_DECODER_UNAVAILABLE',
          message:
            'VIN-декодеры временно недоступны. Попробуй позже или используй данные из СТС/ПТС (марка, модель, год, двигатель).',
          retryable: true,
          decoders,
        },
        trace: { name: 'decode_vin', ok: false, summary: 'VIN-декодеры недоступны' },
      };
    }
    return {
      result: {
        ok: false,
        available: true,
        code: 'VIN_NOT_DECODED',
        message:
          'Не удалось расшифровать VIN. Проверь номер или уточни марку, модель, год и двигатель по СТС/ПТС.',
        decoders,
      },
      trace: { name: 'decode_vin', ok: false, summary: 'VIN не расшифрован' },
    };
  }

  const warnings: string[] = [];
  if (auto !== null && !auto.ok) {
    warnings.push('Auto.dev не подтвердил расшифровку; использованы данные бесплатного NHTSA.');
  }
  if (nhtsaOutcome.partial) {
    warnings.push(
      `NHTSA расшифровал VIN частично: не определены ${nhtsaOutcome.missingFields.join(', ')}. Проверь данные по документам или уточни у клиента.`,
    );
  }
  if (nhtsaOutcome.errorCode.length > 0 && nhtsaOutcome.errorCode !== '0') {
    warnings.push(
      `NHTSA сообщил ErrorCode ${safeText(nhtsaOutcome.errorCode, 20) ?? ''} — проверь данные по документам.`,
    );
  }
  const best: DecodedBest = {
    make: nhtsa.make ?? '',
    model: nhtsa.model ?? '',
    year: nhtsa.year,
    engine: nhtsa.engine,
    bodyType: nhtsa.bodyType,
    drive: nhtsa.drive,
    transmission: nhtsa.transmission,
    confidence: nhtsaOutcome.partial ? 'low' : 'medium',
    source: 'nhtsa',
  };
  return {
    result: { ok: true, vin, decoders, best, warnings },
    trace: {
      name: 'decode_vin',
      ok: true,
      summary: nhtsaOutcome.partial ? 'VIN расшифрован частично (NHTSA)' : 'VIN расшифрован (NHTSA)',
    },
  };
}

// ---------------------------------------------------------------------------
// web_search / web_fetch
// ---------------------------------------------------------------------------

function webSearchTrace(outcome: WebSearchOutcome): AiToolTraceEntry {
  return outcome.result.ok
    ? {
        name: 'web_search',
        ok: true,
        summary: outcome.summary,
        ...(outcome.result.fromCache ? { fromCache: true } : {}),
      }
    : { name: 'web_search', ok: false, summary: outcome.summary };
}

function webFetchTrace(outcome: WebFetchOutcome): AiToolTraceEntry {
  return outcome.result.ok
    ? {
        name: 'web_fetch',
        ok: true,
        summary: outcome.summary,
        url: outcome.result.finalUrl,
        ...(outcome.result.title.length > 0 ? { title: outcome.result.title } : {}),
      }
    : { name: 'web_fetch', ok: false, summary: outcome.summary };
}

async function executeWebSearch(
  args: unknown,
  options: AiToolkitOptions,
  fetchImpl: typeof fetch,
  now: () => Date,
): Promise<AiToolExecution> {
  const parsed = webSearchArgsSchema.safeParse(args);
  if (!parsed.success) {
    return invalidArguments(
      'web_search',
      'Нужны query (строка 2–240 символов) и, при желании, limit (целое 1–8).',
    );
  }
  if (containsVinLikeToken(parsed.data.query)) {
    return invalidArguments(
      'web_search',
      'Поисковый запрос не должен содержать VIN. Используй decode_vin для расшифровки VIN и ищи только по марке/модели/году/детали.',
    );
  }
  const outcome = await runWebSearch(parsed.data.query, parsed.data.limit ?? 5, {
    fetchImpl,
    now,
  });
  return { result: outcome.result, trace: webSearchTrace(outcome) };
}

async function executeWebFetch(
  args: unknown,
  options: AiToolkitOptions,
  fetchImpl: typeof fetch,
  now: () => Date,
): Promise<AiToolExecution> {
  const parsed = webFetchArgsSchema.safeParse(args);
  if (!parsed.success) {
    return invalidArguments('web_fetch', 'Нужно одно строковое поле url (https-ссылка до 2048 символов).');
  }
  const outcome = await runWebFetch(parsed.data.url, {
    fetchImpl,
    now,
    ...(options.dnsLookup === undefined ? {} : { dnsLookup: options.dnsLookup }),
  });
  return { result: outcome.result, trace: webFetchTrace(outcome) };
}

// ---------------------------------------------------------------------------
// fapi_get_crosses
// ---------------------------------------------------------------------------

interface FapiRatingDto {
  readonly level: FapiAnalogRatingLevel;
  readonly positive: number;
  readonly negative: number;
  readonly manufacturerConfirmed: boolean;
}

interface FapiItemDto {
  readonly brand: string;
  readonly article: string;
  readonly articleNormalized: string;
  readonly name: string;
  readonly isOriginal: boolean;
  readonly rating: FapiRatingDto;
}

const DEFAULT_RATING: FapiRatingDto = {
  level: 'consultation',
  positive: 0,
  negative: 0,
  manufacturerConfirmed: false,
};

function ratingFromFapi(rating: FapiAnalogRating | undefined): FapiRatingDto {
  if (rating === undefined) return DEFAULT_RATING;
  const positive = Number.isFinite(rating.positive) ? Math.max(0, Math.trunc(rating.positive)) : 0;
  const negative = Number.isFinite(rating.negative) ? Math.max(0, Math.trunc(rating.negative)) : 0;
  const manufacturerConfirmed = rating.manufacturerConfirmed === true;
  const level: FapiAnalogRatingLevel =
    rating.level === 'manufacturer' || rating.level === 'suitable' || rating.level === 'consultation'
      ? rating.level
      : classifyFapiAnalogRating(positive, negative, manufacturerConfirmed);
  return { level, positive, negative, manufacturerConfirmed };
}

function fapiPartToItem(part: FapiPart, withRating: boolean): FapiItemDto {
  return {
    brand: safeText(part.brand, 60) ?? '',
    article: safeText(part.articleOriginal, 80) ?? '',
    articleNormalized: safeText(part.articleNormalized, 80) ?? '',
    name: safeText(part.name, 120) ?? '',
    isOriginal: part.isOriginal === true,
    rating: withRating ? ratingFromFapi(part.rating) : DEFAULT_RATING,
  };
}

interface NormalizedFapiOutcome {
  readonly status: 'ready' | 'blocked_external' | 'error';
  readonly items: readonly FapiItemDto[];
  readonly sourceItems: readonly FapiItemDto[];
  readonly fromCache: boolean;
  readonly creditsDelta: number;
  readonly warnings: readonly string[];
  readonly reason?: string;
  readonly error?: { readonly code: string; readonly message: string; readonly retryable: boolean };
  readonly billableOutcomeUnknown?: boolean;
}

function normalizeRawFapiResult(result: FapiLookupResult, creditsDelta: number): NormalizedFapiOutcome {
  if (result.status === 'ready') {
    return {
      status: 'ready',
      items: result.analogs.map((part) => fapiPartToItem(part, true)),
      sourceItems: result.sourceProducts.map((part) => fapiPartToItem(part, false)),
      fromCache: result.fromCache === true,
      creditsDelta: result.fromCache === true ? 0 : creditsDelta,
      warnings: Array.isArray(result.warnings) ? result.warnings : [],
    };
  }
  if (result.status === 'blocked_external') {
    return {
      status: 'blocked_external',
      items: [],
      sourceItems: [],
      fromCache: false,
      creditsDelta: 0,
      warnings: [],
      reason: result.reason,
    };
  }
  return {
    status: 'error',
    items: [],
    sourceItems: [],
    fromCache: false,
    creditsDelta: 0,
    warnings: [],
    error: {
      code: result.error.code,
      message: result.error.message,
      retryable: result.error.retryable,
    },
    billableOutcomeUnknown: result.billableOutcomeUnknown === true,
  };
}

function readCredits(client: FapiClient): number {
  try {
    const value = client.stats().creditsSpent;
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

function fapiFailure(code: string, message: string, available: boolean, retryable: boolean, extra: Record<string, unknown> = {}): AiToolExecution {
  return {
    result: {
      ok: false,
      available,
      code,
      message: safeText(message, 240) ?? 'FAPI недоступен',
      retryable,
      ...extra,
    },
    trace: {
      name: 'fapi_get_crosses',
      ok: false,
      summary: code === 'FAPI_UNAVAILABLE' ? 'FAPI-кроссы недоступны' : 'Не удалось получить FAPI-кроссы',
    },
  };
}

function mapFapiError(
  code: string,
  message: string,
  retryableFlag: boolean,
  billableOutcomeUnknown?: boolean,
): AiToolExecution {
  const extra: Record<string, unknown> =
    billableOutcomeUnknown === true ? { billableOutcomeUnknown: true } : {};
  switch (code) {
    case 'auth':
    case 'access_denied':
      return fapiFailure('FAPI_AUTH', message, false, false, extra);
    case 'payment_required':
      return fapiFailure('FAPI_PAYMENT_REQUIRED', message, false, false, extra);
    case 'rate_limited':
      return fapiFailure('FAPI_RATE_LIMITED', message, true, true, extra);
    case 'timeout':
      return fapiFailure('FAPI_TIMEOUT', message, true, true, extra);
    case 'not_configured':
    case 'invalid_input':
      return fapiFailure('FAPI_UNAVAILABLE', message, false, false, extra);
    case 'network':
    case 'upstream_error':
    case 'http_error':
      return fapiFailure('FAPI_ERROR', message || 'FAPI временно недоступен', true, retryableFlag, extra);
    default:
      return fapiFailure('FAPI_ERROR', message || 'Ошибка FAPI', true, retryableFlag, extra);
  }
}

const LEVEL_RANK: Readonly<Record<FapiAnalogRatingLevel, number>> = {
  manufacturer: 0,
  suitable: 1,
  consultation: 2,
};

async function executeFapiCrosses(
  args: unknown,
  options: AiToolkitOptions,
  safeCallIndex: number,
  nextFapiSeq: () => number,
): Promise<AiToolExecution> {
  const parsed = fapiCrossesArgsSchema.safeParse(args);
  if (!parsed.success) {
    return invalidArguments(
      'fapi_get_crosses',
      'Нужен article (строка 1–120 без | и управляющих символов); brand и limit (1–15) необязательны.',
    );
  }
  const article = parsed.data.article;
  const brandRequested = parsed.data.brand;
  const limit = parsed.data.limit ?? 8;

  let client: FapiClient;
  try {
    // ВСЕГДА идём через per-company runtime: сохранённый секрет компании из БД
    // имеет приоритет над переданным fallback (роуты передают сюда deps.fapi —
    // часто это пустой createFapiClient() без ключа). Короткий путь
    // `options.fapi ?? …` обходил секрет компании и давал FAPI_UNAVAILABLE.
    client = await fapiClientFor(
      {
        ...(options.db === undefined ? {} : { db: options.db }),
        ...(options.fapi === undefined ? {} : { fapi: options.fapi }),
      },
      options.companyId,
    );
  } catch {
    return fapiFailure('FAPI_UNAVAILABLE', 'FAPI недоступен: не удалось получить клиент компании', false, false);
  }

  let outcome: NormalizedFapiOutcome;
  if (options.db !== undefined) {
    const ledgerRequestId = `${options.requestId}:fapi:${safeCallIndex}:${nextFapiSeq()}`;
    try {
      const loaded = await loadFapiForSearch(
        { db: options.db, fapi: client },
        {
          companyId: options.companyId,
          requestId: ledgerRequestId,
          article,
          brand: null,
          inferred: false,
        },
      );
      if (loaded.status === 'ready') {
        const mapDto = (item: (typeof loaded.items)[number]): FapiItemDto => ({
          brand: safeText(item.brand, 60) ?? '',
          article: safeText(item.article, 80) ?? '',
          articleNormalized: safeText(item.articleNormalized, 80) ?? '',
          name: safeText(item.name, 120) ?? '',
          isOriginal: item.isOriginal === true,
          rating: ratingFromFapi(item.rating),
        });
        outcome = {
          status: 'ready',
          items: loaded.items.map(mapDto),
          sourceItems: (loaded.sourceItems ?? []).map(mapDto),
          fromCache: loaded.fromCache === true,
          creditsDelta: Math.max(0, Math.round(loaded.creditsDelta ?? 0)),
          warnings: Array.isArray(loaded.warnings) ? loaded.warnings : [],
        };
      } else if (loaded.status === 'blocked_external') {
        outcome = {
          status: 'blocked_external',
          items: [],
          sourceItems: [],
          fromCache: false,
          creditsDelta: 0,
          warnings: [],
          ...(loaded.reason === undefined ? {} : { reason: loaded.reason }),
        };
      } else {
        outcome = {
          status: 'error',
          items: [],
          sourceItems: [],
          fromCache: false,
          creditsDelta: 0,
          warnings: [],
          error: loaded.error ?? {
            code: 'upstream_error',
            message: 'FAPI временно недоступен',
            retryable: true,
          },
          ...(loaded.billableOutcomeUnknown === undefined
            ? {}
            : { billableOutcomeUnknown: loaded.billableOutcomeUnknown }),
        };
      }
    } catch {
      return fapiFailure('FAPI_ERROR', 'Не удалось получить FAPI-кроссы. Попробуй позже.', true, true);
    }
  } else {
    // Без БД (unit-тесты с инжектированным клиентом): прямой вызов без ledger.
    const before = readCredits(client);
    let raw: FapiLookupResult;
    try {
      raw = await client.lookupAnalogs({ article, inferred: false });
    } catch {
      return fapiFailure('FAPI_ERROR', 'FAPI временно недоступен', true, true, {
        billableOutcomeUnknown: true,
      });
    }
    const delta = Math.max(0, readCredits(client) - before);
    outcome = normalizeRawFapiResult(raw, Math.round(delta));
  }

  if (outcome.status === 'blocked_external') {
    const reason = safeText(outcome.reason, 200) ?? 'FAPI не настроен или лицензия истекла';
    return {
      result: {
        ok: false,
        available: false,
        code: 'FAPI_UNAVAILABLE',
        reason,
        message: reason,
        retryable: false,
      },
      trace: { name: 'fapi_get_crosses', ok: false, summary: 'FAPI-кроссы недоступны' },
    };
  }
  if (outcome.status === 'error') {
    return mapFapiError(
      outcome.error?.code ?? 'upstream_error',
      outcome.error?.message ?? 'FAPI временно недоступен',
      outcome.error?.retryable === true,
      outcome.billableOutcomeUnknown,
    );
  }

  // Дедупликация аналогов + сортировка: manufacturer → suitable → consultation,
  // затем больше подтверждений (positive), меньше отрицаний (negative).
  const sourceKeys = new Set(
    outcome.sourceItems.map((part) => `${normalizedToken(part.brand)}|${normalizedToken(part.article)}`),
  );
  const byKey = new Map<string, FapiItemDto>();
  for (const part of outcome.items) {
    const key = `${normalizedToken(part.brand)}|${normalizedToken(part.article)}`;
    if (sourceKeys.has(key)) continue;
    if (!byKey.has(key)) byKey.set(key, part);
  }
  const sorted = [...byKey.values()].sort((left, right) => {
    const levelDiff = LEVEL_RANK[left.rating.level] - LEVEL_RANK[right.rating.level];
    if (levelDiff !== 0) return levelDiff;
    if (right.rating.positive !== left.rating.positive) {
      return right.rating.positive - left.rating.positive;
    }
    if (left.rating.negative !== right.rating.negative) {
      return left.rating.negative - right.rating.negative;
    }
    return (
      left.brand.localeCompare(right.brand, 'ru') ||
      left.article.localeCompare(right.article, 'ru')
    );
  });
  const totalAnalogs = sorted.length;
  const analogs = sorted.slice(0, limit).map((part) => ({
    brand: part.brand,
    article: part.article,
    name: part.name,
    rating: {
      level: part.rating.level,
      positive: part.rating.positive,
      negative: part.rating.negative,
      manufacturerConfirmed: part.rating.manufacturerConfirmed,
    },
  }));
  const sources = outcome.sourceItems.slice(0, 10).map((part) => ({
    brand: part.brand,
    article: part.article,
    ...(part.articleNormalized.length > 0 ? { articleNormalized: part.articleNormalized } : {}),
    name: part.name,
    isOriginal: part.isOriginal,
  }));

  const warnings: string[] = [];
  for (const warning of outcome.warnings.slice(0, 4)) {
    const clean = safeText(warning, 200);
    if (clean !== null) warnings.push(clean);
  }
  if (brandRequested !== undefined) {
    const requested = normalizedToken(brandRequested);
    const matched = outcome.sourceItems.some((part) => {
      const actual = normalizedToken(part.brand);
      if (requested.length === 0 || actual.length === 0) return false;
      return actual === requested || actual.startsWith(requested) || requested.startsWith(actual);
    });
    if (!matched) {
      const actualBrands = [...new Set(outcome.sourceItems.map((part) => part.brand).filter((brand) => brand.length > 0))].slice(0, 6);
      warnings.push(
        `Бренд «${safeText(brandRequested, 60) ?? ''}» не найден среди исходных деталей FAPI (найдены: ${actualBrands.join(', ') || 'нет данных'}); кроссы приведены по артикулу.`,
      );
    }
  }

  const creditsSpent = outcome.fromCache ? 0 : Math.max(0, Math.round(outcome.creditsDelta));
  return {
    result: {
      ok: true,
      source: 'fapi',
      article,
      ...(brandRequested === undefined ? {} : { brandRequested }),
      fromCache: outcome.fromCache,
      creditsSpent,
      sources,
      analogs,
      totalAnalogs,
      truncated: totalAnalogs > analogs.length,
      warnings,
    },
    trace: {
      name: 'fapi_get_crosses',
      ok: true,
      summary: `FAPI-кроссы: найдено ${totalAnalogs} аналогов`,
      creditsSpent,
      fromCache: outcome.fromCache,
    },
  };
}

// ---------------------------------------------------------------------------
// check_offers
// ---------------------------------------------------------------------------

const CHECK_OFFERS_MAX_ITEMS = 5;

async function executeCheckOffers(
  args: unknown,
  options: AiToolkitOptions,
): Promise<AiToolExecution> {
  const parsed = checkOffersArgsSchema.safeParse(args);
  if (!parsed.success) {
    return invalidArguments(
      'check_offers',
      'Нужны brand и article — строки 1–120 символов без | и управляющих символов.',
    );
  }
  const { brand, article } = parsed.data;
  let result: SiteOffersResult;
  try {
    result = await options.loadOffers({ brand, article });
  } catch {
    return {
      result: {
        ok: false,
        available: false,
        code: 'OFFERS_UNAVAILABLE',
        message: 'Не удалось проверить предложения поставщиков. Попробуй другой артикул или позже.',
        retryable: true,
      },
      trace: { name: 'check_offers', ok: false, summary: 'Предложения поставщиков недоступны' },
    };
  }

  const offers = Array.isArray(result.offers) ? [...result.offers] : [];
  offers.sort(
    (left, right) =>
      left.retailPriceKopecks - right.retailPriceKopecks ||
      left.deliveryDays - right.deliveryDays ||
      right.quantity - left.quantity,
  );
  const totalOffers = offers.length;
  // Только публичные поля SiteOffer; supplierId/закупка/склад не пробрасываются.
  const publicOffers = offers.slice(0, CHECK_OFFERS_MAX_ITEMS).map((offer) => ({
    brand: safeText(offer.brand, 60) ?? '',
    article: safeText(offer.article, 80) ?? '',
    name: safeText(offer.name, 180) ?? '',
    retailPriceKopecks: offer.retailPriceKopecks,
    quantity: offer.quantity,
    deliveryDays: offer.deliveryDays,
    isOriginal: offer.isOriginal === true,
  }));

  const yandexUrl = safeText(result.yandexUrl, 1_000) ?? '';
  return {
    result: {
      ok: true,
      brand,
      article,
      availability: result.availability,
      offers: publicOffers,
      totalOffers,
      truncated: totalOffers > publicOffers.length,
      photo: result.photo !== null && result.photo !== undefined,
      yandexUrl,
      fetchedAt: safeText(result.fetchedAt, 40) ?? '',
    },
    trace: {
      name: 'check_offers',
      ok: true,
      summary: `Проверены предложения поставщиков: ${totalOffers}`,
    },
  };
}

// ---------------------------------------------------------------------------
// createAiToolkit
// ---------------------------------------------------------------------------

export function createAiToolkit(options: AiToolkitOptions): AiToolkit {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const calls = new Map<AiToolName, number>();
  let fapiSequence = 0;

  async function execute(name: string, args: unknown, callIndex: number): Promise<AiToolExecution> {
    if (!isAiToolName(name)) {
      return {
        result: {
          ok: false,
          available: true,
          code: 'INVALID_TOOL_ARGUMENTS',
          message: 'Неизвестный инструмент. Доступны: decode_vin, web_search, web_fetch, fapi_get_crosses, check_offers.',
        },
        trace: {
          name: typeof name === 'string' ? name.slice(0, 80) : 'unknown',
          ok: false,
          summary: 'Неизвестный инструмент',
        },
      };
    }

    const used = (calls.get(name) ?? 0) + 1;
    calls.set(name, used);
    const limit = AI_TOOL_LIMITS[name];
    if (used > limit) {
      return {
        result: {
          ok: false,
          available: true,
          code: 'TOOL_CALL_LIMIT',
          message: `Лимит вызовов инструмента ${name} исчерпан (${limit}). Используй уже полученные данные и другие источники.`,
        },
        trace: { name, ok: false, summary: 'Лимит вызовов инструмента исчерпан' },
      };
    }

    const safeCallIndex = Number.isSafeInteger(callIndex) && callIndex >= 0 ? callIndex : 0;
    try {
      switch (name) {
        case 'decode_vin':
          return await executeDecodeVin(args, options, fetchImpl);
        case 'web_search':
          return await executeWebSearch(args, options, fetchImpl, now);
        case 'web_fetch':
          return await executeWebFetch(args, options, fetchImpl, now);
        case 'fapi_get_crosses':
          return await executeFapiCrosses(args, options, safeCallIndex, () => {
            fapiSequence += 1;
            return fapiSequence;
          });
        case 'check_offers':
          return await executeCheckOffers(args, options);
      }
    } catch {
      // Никаких stack trace/сырых сообщений наружу: только безопасная структура.
      return {
        result: {
          ok: false,
          available: true,
          code: 'TOOL_INTERNAL_ERROR',
          message: 'Внутренняя ошибка инструмента. Попробуй другой источник или продолжи без него.',
        },
        trace: { name, ok: false, summary: 'Внутренняя ошибка инструмента' },
      };
    }
  }

  return { definitions: DEFINITIONS, execute };
}

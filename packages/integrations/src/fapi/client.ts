/**
 * Клиент каталога аналогов FAPI (Catalog API, метод `analogList`).
 *
 * Правила:
 * - Один оплаченный запрос `analogList` стоит 1 кредит; повторный запрос того
 *   же артикула (в любом написании и с любым брендом) берётся из приватного
 *   кэша и кредит не тратит: бренд влияет только на проекцию ответа.
 * - Ошибка, таймаут или неподдерживаемый ответ → `status: 'error'`, а не пустой
 *   успех. Кредит считается потраченным только при подтверждённом успешном
 *   ответе; при неопределённом исходе явно выставляется `billableOutcomeUnknown`.
 * - Без ключа или при истёкшей лицензии — `blocked_external`, старые материалы
 *   не выдаются.
 * - Автоматического повтора оплачиваемого GET нет: `idempotent: false`.
 *
 * Живой доступ не проверялся (нет ключа в окружении разработки); разбор
 * подтверждён прочитанной схемой FAPI 4.12.0 и прежней реализацией.
 */

import type { IntegrationError, IntegrationStatus } from '../types';
import type { HttpTransport } from '../http';
import {
  articleIdentity,
  buildUrl,
  fetchJson,
  integrationError,
  invalidResponse,
  isRecord,
  normalizeIdentity,
  readArray,
  readId,
  readText,
} from '../suppliers/shared';

/**
 * База каталога. Завершающий слэш обязателен: `buildUrl` резолвит путь
 * относительно базы, и без слэша `/fapi/v2` считается последним сегментом
 * пути — запрос уходил на `/analogList` и получал 404.
 */
export const FAPI_BASE_URL = 'https://fapi.iisis.ru/fapi/v2/';
export const FAPI_CREDIT_COST_CROSSES = 1;
export const FAPI_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FAPI_TIMEOUT_MS = 15_000;
const FAPI_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** Стоимость одного платного запроса imageList по прайсу FAPI. */
export const FAPI_IMAGE_CREDIT_COST = 50;
export const FAPI_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export interface FapiImageInput {
  /** DBI производителя (manufacturerList.dbi из analogList). */
  readonly manufacturerDbi: string;
  readonly article: string;
  /** Ширина JPEG (FAPI допускает параметр width). */
  readonly width?: number;
}

export interface FapiImageOk {
  readonly status: 'ok';
  readonly bytes: Buffer;
  readonly contentType: 'image/jpeg';
  readonly creditsSpent: number;
}

export interface FapiImageFailure {
  readonly status: 'not_found' | 'payment_required' | 'blocked_external' | 'error';
  readonly reason: string;
  readonly creditsSpent: number;
  /** true — запрос мог быть оплачен FAPI, хотя ответ не подтверждён. */
  readonly billableOutcomeUnknown: boolean;
}

export type FapiImageResult = FapiImageOk | FapiImageFailure;

export interface FapiImageResponse {
  readonly status: number;
  readonly contentType: string | null;
  readonly bytes: Buffer;
}

/** Бинарный fetch для JPEG (HttpTransport возвращает только текст). */
export type FapiImageFetch = (
  url: string,
  init: {
    readonly headers: Readonly<Record<string, string>>;
    readonly timeoutMs: number;
    readonly maxBytes: number;
  },
) => Promise<FapiImageResponse>;


export interface FapiConfig {
  readonly apiKey: string;
  /** Подтверждённое окончание периода лицензии (ISO 8601), если известно. */
  readonly licenseExpiresAt?: string;
}

/** Уровень доверия к кроссу FAPI («Как читать аналоги»). */
export type FapiAnalogRatingLevel = 'manufacturer' | 'suitable' | 'consultation';

export interface FapiAnalogRating {
  /** `rp` — число положительных подтверждений от источников. */
  readonly positive: number;
  /** `rm` — число отрицательных/«BROKEN» подтверждений. */
  readonly negative: number;
  /** `mfc` — производитель сам подтвердил кросс. */
  readonly manufacturerConfirmed: boolean;
  readonly level: FapiAnalogRatingLevel;
}

export interface FapiPart {
  readonly brand: string;
  /** Исходный номер детали FAPI (`n`), без подмены локальными индексами. */
  readonly articleOriginal: string;
  /** Нормализованный номер (`ns`). */
  readonly articleNormalized: string;
  readonly name: string;
  readonly isOriginal: boolean;
  /** DBI производителя из manufacturerList (нужен для imageList mfi). */
  readonly manufacturerDbi?: string;
  /**
   * Рейтинг для аналогов (исходные детали его не имеют). Optional для
   * обратной совместимости с существующими кэшами/фикстурами.
   */
  readonly rating?: FapiAnalogRating;
}

/** Классификация кросса: manufacturer > suitable (rp>=2, rm=0) > consultation. */
export function classifyFapiAnalogRating(
  positive: number,
  negative: number,
  manufacturerConfirmed: boolean,
): FapiAnalogRatingLevel {
  if (manufacturerConfirmed) return 'manufacturer';
  if (positive >= 2 && negative === 0) return 'suitable';

  return 'consultation';
}

export interface FapiLookupInput {
  readonly article: string;
  readonly brand?: string;
  /**
   * Учитывать ли «выведенные» (слабые) кроссы FAPI. По умолчанию true —
   * прежнее поведение и прежний URL. При false в запрос добавляется
   * `inferred=0`; такие ответы кэшируются отдельно от обычных.
   */
  readonly inferred?: boolean;
}

export interface FapiLookupReady {
  readonly status: 'ready';
  readonly article: string;
  readonly sourceProducts: readonly FapiPart[];
  readonly analogs: readonly FapiPart[];
  readonly fromCache: boolean;
  readonly creditsSpent: number;
  readonly fetchedAt: number;
  readonly expiresAt: number;
  readonly partial: boolean;
  readonly warnings: readonly string[];
}

export interface FapiLookupBlocked {
  readonly status: 'blocked_external';
  readonly article: string;
  readonly reason: string;
  readonly missing: readonly string[];
  readonly creditsSpent: number;
}

export interface FapiLookupFailed {
  readonly status: 'error';
  readonly article: string;
  readonly error: IntegrationError;
  readonly creditsSpent: number;
  /** true — запрос мог быть оплачен FAPI, хотя ответ не подтверждён. */
  readonly billableOutcomeUnknown: boolean;
}

export type FapiLookupResult = FapiLookupReady | FapiLookupBlocked | FapiLookupFailed;

export interface FapiClientStats {
  readonly creditsSpent: number;
  readonly cacheHits: number;
  readonly cacheEntries: number;
}

export interface FapiClient {
  lookupAnalogs(input: FapiLookupInput): Promise<FapiLookupResult>;
  /** Платное фото по mfi+article (50 кредитов); вызывать только по кнопке с подтверждением. */
  fetchImage(input: FapiImageInput): Promise<FapiImageResult>;
  status(): IntegrationStatus;
  stats(): FapiClientStats;
}

export interface FapiClientOptions {
  readonly config?: FapiConfig;
  readonly transport?: HttpTransport;
  readonly cacheTtlMs?: number;
  readonly timeoutMs?: number;
  readonly now?: () => number;
  /** Инжектируется в тестах; по умолчанию глобальный fetch с arrayBuffer. */
  readonly imageFetch?: FapiImageFetch;
}

interface ProductRecord {
  /** Стабильный ключ внутри одного ответа: DBI бренда + нормализованный номер. */
  readonly key: string;
  readonly part: FapiPart;
}

interface GraphData {
  readonly products: readonly ProductRecord[];
  /** Ключи деталей, чей номер совпал с запрошенным артикулом (любой бренд). */
  readonly sourceKeys: readonly string[];
  readonly edges: readonly {
    readonly sourceKey: string;
    readonly targetKey: string;
    readonly rating: FapiAnalogRating;
  }[];
  readonly partial: boolean;
  readonly warnings: readonly string[];
}

interface CacheEntry extends GraphData {
  readonly fetchedAt: number;
  readonly expiresAt: number;
}

type ParseResult =
  | { readonly ok: true; readonly graph: GraphData }
  | { readonly ok: false; readonly error: IntegrationError };

const FAPI_MESSAGE_FAILURES: Readonly<Record<string, IntegrationError['code']>> = {
  '10': 'access_denied',
  '11': 'access_denied',
  '12': 'auth',
  '13': 'upstream_error',
  '16': 'payment_required',
  '17': 'payment_required',
  '18': 'payment_required',
  '20': 'upstream_error',
};

function messageFailure(messages: readonly unknown[]): IntegrationError | null {
  const codes: string[] = [];
  for (const message of messages) {
    if (!isRecord(message)) {
      return invalidResponse(undefined, 'FAPI вернул сообщение каталога неподдерживаемой структуры.');
    }
    const code = readId(message.i, 16);
    if (code === null) {
      return invalidResponse(undefined, 'FAPI вернул сообщение каталога без кода.');
    }
    codes.push(code);
  }
  const failureCode = codes.find((code) => FAPI_MESSAGE_FAILURES[code] !== undefined);
  if (failureCode === undefined) return null;
  const mapped = FAPI_MESSAGE_FAILURES[failureCode];
  if (mapped === undefined) return null;
  if (mapped === 'auth') {
    return integrationError('auth', 'FAPI отклонил ключ каталога.', false);
  }
  if (mapped === 'access_denied') {
    return integrationError('access_denied', 'Доступ к каталогу FAPI закрыт для ключа.', false);
  }
  if (mapped === 'payment_required') {
    return integrationError(
      'payment_required',
      'FAPI требует оплату каталога или пополнение кредитов.',
      false,
    );
  }
  return integrationError(
    'upstream_error',
    'Каталог FAPI временно недоступен. Предложения поставщиков остаются доступны отдельно.',
    true,
  );
}

const FAPI_MAX_RATING_COUNTS = 1_000_000;

/** rp/rm: отсутствие = 0, иначе целое 0..MAX; null = некорректное значение. */
function readRatingCount(value: unknown): number | null {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 && value <= FAPI_MAX_RATING_COUNTS ? value : null;
  }
  if (typeof value === 'string' && /^\d{1,7}$/u.test(value)) {
    const parsed = Number.parseInt(value, 10);
    return Number.isSafeInteger(parsed) && parsed <= FAPI_MAX_RATING_COUNTS ? parsed : null;
  }

  return null;
}

/** mfc: отсутствие = false; допустимы только boolean true/false. */
function readManufacturerConfirmed(value: unknown): boolean | null {
  if (value === undefined || value === null) return false;

  return typeof value === 'boolean' ? value : null;
}

function parseGraph(value: unknown, requestedArticle: string): ParseResult {
  if (!isRecord(value)) {
    return { ok: false, error: invalidResponse(undefined, 'FAPI вернул ответ, который не является объектом.') };
  }

  const messageList = isRecord(value.messageList) ? readArray(value.messageList.m) : null;
  const manufacturersRaw = isRecord(value.manufacturerList) ? readArray(value.manufacturerList.mf) : null;
  const productsRaw = isRecord(value.productList) ? readArray(value.productList.p) : null;
  const analogsRaw = isRecord(value.analogList) ? readArray(value.analogList.a) : null;
  if (manufacturersRaw === null || productsRaw === null || analogsRaw === null) {
    return {
      ok: false,
      error: invalidResponse(undefined, 'FAPI вернул ответ без обязательных списков каталога.'),
    };
  }

  const messages = messageList ?? [];
  const failure = messageFailure(messages);
  if (failure !== null) return { ok: false, error: failure };

  const manufacturers = new Map<string, { readonly dbi: string; readonly name: string }>();
  for (const item of manufacturersRaw) {
    if (!isRecord(item)) {
      return { ok: false, error: invalidResponse(undefined, 'FAPI вернул некорректного производителя.') };
    }
    const localId = readId(item.i, 32);
    const dbi = readId(item.dbi, 32);
    const name = readText(item.ds, 256);
    if (localId === null || dbi === null || name === null || manufacturers.has(localId)) {
      return { ok: false, error: invalidResponse(undefined, 'FAPI вернул производителя без идентификатора, DBI или имени.') };
    }
    manufacturers.set(localId, { dbi, name });
  }

  let partial = false;
  const warnings: string[] = [];
  const localProducts = new Map<string, ProductRecord>();
  const productsByKey = new Map<string, ProductRecord>();

  for (const item of productsRaw) {
    if (!isRecord(item)) {
      return { ok: false, error: invalidResponse(undefined, 'FAPI вернул некорректную деталь.') };
    }
    const localId = readId(item.i, 32);
    const manufacturerLocal = readId(item.mfi, 32);
    const productDbi = readId(item.dbi, 32);
    const articleOriginal = readText(item.n, 256);
    const articleNormalized = readText(item.ns, 256);
    if (localId === null || manufacturerLocal === null || productDbi === null || articleOriginal === null || articleNormalized === null) {
      return { ok: false, error: invalidResponse(undefined, 'FAPI вернул деталь без обязательной идентичности.') };
    }
    if (articleIdentity(articleOriginal) !== articleIdentity(articleNormalized)) {
      return { ok: false, error: invalidResponse(undefined, 'FAPI вернул деталь с несогласованными n и ns.') };
    }
    const manufacturer = manufacturers.get(manufacturerLocal);
    if (manufacturer === undefined) {
      // Повреждённая ссылка не превращается в догадку: строка исключается.
      partial = true;
      continue;
    }
    const key = `fapi:${manufacturer.dbi}:${articleIdentity(articleNormalized)}`;
    const record: ProductRecord = {
      key,
      part: {
        brand: manufacturer.name,
        articleOriginal,
        articleNormalized,
        name: readText(item.d, 2_000) ?? '',
        isOriginal: false,
        manufacturerDbi: manufacturer.dbi,
      },
    };
    if (localProducts.has(localId)) {
      return { ok: false, error: invalidResponse(undefined, 'FAPI вернул повторяющийся локальный ID детали.') };
    }
    localProducts.set(localId, record);
    if (!productsByKey.has(key)) productsByKey.set(key, record);
  }

  const sourceKeys = new Set<string>();
  for (const record of localProducts.values()) {
    if (articleIdentity(record.part.articleNormalized) === articleIdentity(requestedArticle)) {
      sourceKeys.add(record.key);
    }
  }

  const edges: { sourceKey: string; targetKey: string; rating: FapiAnalogRating }[] = [];
  for (const item of analogsRaw) {
    if (!isRecord(item)) {
      return { ok: false, error: invalidResponse(undefined, 'FAPI вернул некорректную связь аналога.') };
    }
    const sourceLocal = readId(item.pi, 32);
    const targetLocal = readId(item.pai, 32);
    const rawVote = item._int;
    const vote =
      typeof rawVote === 'number' && Number.isSafeInteger(rawVote)
        ? String(rawVote)
        : readText(rawVote, 8);
    if (sourceLocal === null || targetLocal === null || vote === null) {
      return { ok: false, error: invalidResponse(undefined, 'FAPI вернул связь без исходных идентификаторов.') };
    }
    if (vote !== '-1' && vote !== '0' && vote !== '1') {
      return { ok: false, error: invalidResponse(undefined, 'FAPI вернул связь с неподдерживаемым признаком.') };
    }
    const source = localProducts.get(sourceLocal);
    const target = localProducts.get(targetLocal);
    if (source === undefined || target === undefined) {
      partial = true;
      continue;
    }
    // Отмеченная ошибочной связь аналогом не считается.
    if (vote === '1') continue;
    const positive = readRatingCount(item.rp);
    const negative = readRatingCount(item.rm);
    const manufacturerConfirmed = readManufacturerConfirmed(item.mfc);
    if (positive === null || negative === null || manufacturerConfirmed === null) {
      partial = true;
      warnings.push('Часть связей FAPI с некорректным рейтингом исключена.');
      continue;
    }
    if (sourceKeys.has(source.key) && !sourceKeys.has(target.key)) {
      edges.push({
        sourceKey: source.key,
        targetKey: target.key,
        rating: {
          positive,
          negative,
          manufacturerConfirmed,
          level: classifyFapiAnalogRating(positive, negative, manufacturerConfirmed),
        },
      });
    }
  }

  if (partial) warnings.push('Часть связей FAPI не прошла проверку идентичности и исключена.');
  if (messages.length > 0) warnings.push('FAPI вернул дополнительные сообщения каталога.');
  if (sourceKeys.size === 0 && productsRaw.length > 0) {
    warnings.push('FAPI не нашёл деталь с запрошенным артикулом среди производителей ответа.');
  }

  return {
    ok: true,
    graph: {
      products: [...productsByKey.values()],
      sourceKeys: [...sourceKeys],
      edges,
      partial,
      warnings,
    },
  };
}

function project(
  graph: GraphData,
  brand: string | undefined,
): { sourceProducts: FapiPart[]; analogs: FapiPart[] } {
  const byKey = new Map(graph.products.map((record) => [record.key, record.part]));
  const selectedSources = graph.sourceKeys.filter((key) => {
    if (brand === undefined) return true;
    const product = byKey.get(key);
    return product !== undefined && normalizeIdentity(product.brand) === normalizeIdentity(brand);
  });
  const sourceSet = new Set(selectedSources);
  const analogRatings = new Map<string, { positive: number; negative: number; manufacturerConfirmed: boolean }>();
  for (const edge of graph.edges) {
    if (!sourceSet.has(edge.sourceKey)) continue;
    if (sourceSet.has(edge.targetKey)) continue;
    const previous = analogRatings.get(edge.targetKey);
    analogRatings.set(edge.targetKey, {
      // Несколько связей к одному аналогу агрегируем консервативно:
      // максимум подтверждений/минусов и manufacturer при любом mfc.
      positive: Math.max(previous?.positive ?? 0, edge.rating.positive),
      negative: Math.max(previous?.negative ?? 0, edge.rating.negative),
      manufacturerConfirmed:
        (previous?.manufacturerConfirmed ?? false) || edge.rating.manufacturerConfirmed,
    });
  }
  const analogKeys = new Set(analogRatings.keys());
  const sourceProducts = selectedSources.flatMap((key) => {
    const part = byKey.get(key);
    return part === undefined ? [] : [{ ...part, isOriginal: true }];
  });
  const analogs = [...analogKeys].flatMap((key) => {
    const part = byKey.get(key);
    const aggregate = analogRatings.get(key);
    if (part === undefined || aggregate === undefined) return [];
    const level = classifyFapiAnalogRating(
      aggregate.positive,
      aggregate.negative,
      aggregate.manufacturerConfirmed,
    );

    return [{ ...part, isOriginal: false, rating: { ...aggregate, level } }];
  });
  return { sourceProducts, analogs };
}

function defaultImageFetch(timeoutMs: number): FapiImageFetch {
  return async (url, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
    timer.unref?.();
    try {
      const response = await globalThis.fetch(url, {
        method: 'GET',
        headers: { ...init.headers },
        signal: controller.signal,
        redirect: 'follow',
        cache: 'no-store',
      });
      const bytes = Buffer.from(await response.arrayBuffer());

      return { status: response.status, contentType: response.headers.get('content-type'), bytes };
    } finally {
      clearTimeout(timer);
    }
  };
}

export function createFapiClient(options: FapiClientOptions = {}): FapiClient {
  const apiKey = options.config?.apiKey.trim() ?? '';
  const baseUrl = FAPI_BASE_URL;
  const transport = options.transport;
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? FAPI_TIMEOUT_MS;
  const imageFetch = options.imageFetch ?? defaultImageFetch(timeoutMs);
  const ttlMs = Math.max(0, Math.floor(options.cacheTtlMs ?? FAPI_CACHE_TTL_MS));

  let licenseExpiresAt = Number.NaN;
  if (options.config?.licenseExpiresAt !== undefined) {
    const parsed = Date.parse(options.config.licenseExpiresAt);
    if (Number.isFinite(parsed)) licenseExpiresAt = parsed;
  }
  const licenseKnown = Number.isFinite(licenseExpiresAt);

  const cache = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<FapiLookupResult>>();
  let creditsSpent = 0;
  let cacheHits = 0;

  function blocked(article: string, reason: string, missing: readonly string[]): FapiLookupBlocked {
    return { status: 'blocked_external', article, reason, missing: [...missing], creditsSpent };
  }

  function failed(
    article: string,
    error: IntegrationError,
    billableOutcomeUnknown: boolean,
  ): FapiLookupFailed {
    return { status: 'error', article, error, creditsSpent, billableOutcomeUnknown };
  }

  function readyFrom(
    article: string,
    brand: string | undefined,
    graph: GraphData,
    fromCache: boolean,
    fetchedAt: number,
    expiresAt: number,
  ): FapiLookupReady {
    const projection = project(graph, brand);
    return {
      status: 'ready',
      article,
      sourceProducts: projection.sourceProducts,
      analogs: projection.analogs,
      fromCache,
      creditsSpent,
      fetchedAt,
      expiresAt,
      partial: graph.partial,
      warnings: graph.warnings,
    };
  }

  async function performLookup(
    article: string,
    brand: string | undefined,
    cacheKey: string,
    inferred: boolean,
  ): Promise<FapiLookupResult> {
    const url = buildUrl(baseUrl, 'analogList', {
      n: article,
      r: '0',
      o: 'NOT_USE',
      ...(inferred ? {} : { inferred: '0' }),
    });
    const outcome = await fetchJson(transport as HttpTransport, {
      url,
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      timeoutMs,
      // Оплачиваемое чтение нельзя повторять автоматически: повтор спишет кредит.
      idempotent: false,
      maxResponseBytes: FAPI_MAX_RESPONSE_BYTES,
    });
    if (!outcome.ok) {
      const error = outcome.error;
      const billableOutcomeUnknown =
        error.code === 'timeout' ||
        error.code === 'network' ||
        (error.httpStatus !== undefined && error.httpStatus >= 200 && error.httpStatus < 300);
      return failed(article, error, billableOutcomeUnknown);
    }

    const parsed = parseGraph(outcome.value, article);
    if (!parsed.ok) {
      return failed(article, parsed.error, true); // 2xx получен: оплата могла пройти
    }

    creditsSpent += FAPI_CREDIT_COST_CROSSES;
    const fetchedAt = now();
    const licenseBound = licenseKnown ? licenseExpiresAt : Number.POSITIVE_INFINITY;
    const expiresAt = Math.min(fetchedAt + ttlMs, licenseBound);
    if (expiresAt > fetchedAt) {
      cache.set(cacheKey, { ...parsed.graph, fetchedAt, expiresAt });
    }
    return readyFrom(article, brand, parsed.graph, false, fetchedAt, expiresAt);
  }

  async function fetchImage(input: FapiImageInput): Promise<FapiImageResult> {
    const manufacturerDbi = input.manufacturerDbi?.trim() ?? '';
    const article = input.article?.trim() ?? '';
    const width = input.width ?? 800;
    if (
      manufacturerDbi.length === 0 ||
      manufacturerDbi.length > 32 ||
      /[\u0000-\u001f\u007f]/u.test(manufacturerDbi) ||
      article.length === 0 ||
      article.length > 256 ||
      !Number.isSafeInteger(width) ||
      width < 1 ||
      width > 4_000
    ) {
      return {
        status: 'error',
        reason: 'Некорректные параметры фото FAPI',
        creditsSpent,
        billableOutcomeUnknown: false,
      };
    }
    if (apiKey.length === 0 || (licenseKnown && licenseExpiresAt < now())) {
      return {
        status: 'blocked_external',
        reason: 'FAPI не настроен: нет ключа или лицензия истекла',
        creditsSpent,
        billableOutcomeUnknown: false,
      };
    }
    const url = buildUrl(baseUrl, 'imageList', {
      mfi: manufacturerDbi,
      n: article,
      imgd: 'false',
      width: String(width),
    });
    let response: FapiImageResponse;
    try {
      response = await imageFetch(url, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'image/jpeg' },
        timeoutMs,
        maxBytes: FAPI_IMAGE_MAX_BYTES,
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      return {
        status: 'blocked_external',
        reason:
          name === 'AbortError'
            ? 'FAPI не ответил за отведённое время: фото не подтверждено'
            : 'Сеть FAPI недоступна: фото не подтверждено',
        creditsSpent,
        billableOutcomeUnknown: true,
      };
    }

    if (response.status === 402) {
      return {
        status: 'payment_required',
        reason: 'FAPI требует оплату/кредиты для запроса фото',
        creditsSpent,
        billableOutcomeUnknown: false,
      };
    }
    if (response.status === 404) {
      return {
        status: 'not_found',
        reason: 'У FAPI нет фото для этой детали',
        creditsSpent,
        billableOutcomeUnknown: false,
      };
    }
    if (response.status === 401 || response.status === 403) {
      return {
        status: 'blocked_external',
        reason: 'FAPI отклонил ключ/доступ для фото',
        creditsSpent,
        billableOutcomeUnknown: false,
      };
    }
    if (response.status < 200 || response.status >= 300) {
      return {
        status: 'error',
        reason: `FAPI вернул HTTP ${response.status} для фото`,
        creditsSpent,
        billableOutcomeUnknown: response.status >= 500 || response.status === 429,
      };
    }

    const contentType = response.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
    const jpeg =
      response.bytes.length >= 3 &&
      response.bytes[0] === 0xff &&
      response.bytes[1] === 0xd8 &&
      response.bytes[2] === 0xff;
    if (
      !jpeg ||
      (contentType.length > 0 && contentType !== 'image/jpeg' && contentType !== 'image/jpg') ||
      response.bytes.length > FAPI_IMAGE_MAX_BYTES
    ) {
      return {
        status: 'error',
        reason: 'FAPI вернул не JPEG или слишком большой файл',
        creditsSpent,
        billableOutcomeUnknown: true,
      };
    }

    creditsSpent += FAPI_IMAGE_CREDIT_COST;

    return { status: 'ok', bytes: response.bytes, contentType: 'image/jpeg', creditsSpent };
  }

  return {
    fetchImage,
    async lookupAnalogs(input: FapiLookupInput): Promise<FapiLookupResult> {
      const article = readText(input.article, 256);
      if (article === null) {
        return failed(
          typeof input.article === 'string' ? input.article : '',
          integrationError('invalid_input', 'Укажите артикул длиной до 256 символов.', false),
          false,
        );
      }
      const brand = readText(input.brand, 256) ?? undefined;
      // Кэш ключуется артикулом: один ответ analogList содержит всех
      // производителей, поэтому бренд не должен приводить к повторной оплате.
      // Исключение — режим inferred=0: проекция без слабых кроссов хранится
      // отдельно, чтобы обычный и строгий запросы не смешивали ответы.
      const inferred = input.inferred !== false;
      const baseKey = articleIdentity(article);
      const cacheKey = inferred ? baseKey : `${baseKey}|inferred=0`;

      // Проверка доступа выполняется раньше кэша: без ключа старые материалы не выдаются.
      if (apiKey.length === 0) {
        return blocked(article, 'Серверный ключ FAPI не настроен.', ['FAPI_API_KEY']);
      }
      if (licenseKnown && licenseExpiresAt <= now()) {
        return blocked(article, 'Период лицензии FAPI истёк; сохранённые материалы не выдаются.', ['FAPI_LICENSE']);
      }
      if (transport === undefined) {
        return failed(article, integrationError('not_configured', 'Транспорт FAPI не передан.', false), false);
      }

      const current = now();
      const cached = cache.get(cacheKey);
      if (cached !== undefined) {
        if (cached.expiresAt > current) {
          cacheHits += 1;
          const result = readyFrom(article, brand, cached, true, cached.fetchedAt, cached.expiresAt);
          return { ...result, fromCache: true };
        }
        cache.delete(cacheKey);
      }

      const existing = inflight.get(cacheKey);
      if (existing !== undefined) {
        // Одновременные запросы делят один оплаченный ответ; после завершения
        // проекция под конкретный бренд берётся из кэша без нового кредита.
        const shared = await existing;
        const sharedEntry = cache.get(cacheKey);
        if (sharedEntry !== undefined && sharedEntry.expiresAt > now()) {
          return readyFrom(article, brand, sharedEntry, true, sharedEntry.fetchedAt, sharedEntry.expiresAt);
        }
        return shared;
      }

      const promise = performLookup(article, brand, cacheKey, inferred).finally(() => {
        inflight.delete(cacheKey);
      });
      inflight.set(cacheKey, promise);
      return promise;
    },
    status(): IntegrationStatus {
      if (apiKey.length === 0) return 'blocked_external';
      if (licenseKnown && licenseExpiresAt <= now()) return 'blocked_external';
      return transport === undefined ? 'error' : 'ready';
    },
    stats(): FapiClientStats {
      return { creditsSpent, cacheHits, cacheEntries: cache.size };
    },
  };
}

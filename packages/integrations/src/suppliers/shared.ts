/**
 * Общие помощники адаптеров поставщиков: проверка данных источника,
 * нормализация в `Offer`, явные результаты и разбор ответов транспорта.
 *
 * Никаких значений «по умолчанию» вместо отсутствующих данных: если цена,
 * остаток или срок не подтверждены — предложение исключается из выдачи,
 * а не превращается в ноль.
 */

import type {
  IntegrationError,
  IntegrationErrorCode,
  Offer,
  SupplierId,
  SupplierOrderBlocked,
  SupplierOrderFailed,
  SupplierSearchBlocked,
  SupplierSearchFailed,
  SupplierSearchReady,
  SupplierSearchResult,
} from '../types';
import type { HttpTransport } from '../http';

export interface SupplierAdapterOptions<Config> {
  readonly config?: Config;
  readonly transport?: HttpTransport;
  readonly timeoutMs?: number;
  /** Инжектируется в тестах для детерминированного `fetchedAt`. */
  readonly now?: () => Date;
}

const MAX_TEXT_LENGTH = 4_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readArray(value: unknown): readonly unknown[] | null {
  return Array.isArray(value) ? value : null;
}

/** Непустая безопасная строка поставщика (без управляющих символов). */
export function readText(value: unknown, maximum = MAX_TEXT_LENGTH): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > maximum) return null;
  if (/[\u0000-\u001f\u007f\ud800-\udfff\ufffe\uffff]/u.test(text)) return null;
  return text;
}

/** Сравнение брендов: Unicode NFC, внешние пробелы и регистр не значимы. */
export function normalizeIdentity(value: string): string {
  return value.normalize('NFC').trim().toUpperCase();
}

/**
 * Идентичность артикула для сравнения «запрошено/аналог»: регистр, пробелы,
 * дефисы и прочие разделители не значимы (правило А-Траст и Форум-Авто).
 * Сами артикулы в `Offer` сохраняются как передал поставщик.
 */
export function articleIdentity(value: string): string {
  return value.normalize('NFC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * Идентификатор источника: строка цифр или safe integer (FAPI отдаёт числа,
 * ROSSKO — текст с ведущими нулями). Значение сохраняется как строка без
 * потери ведущих нулей.
 */
export function readId(value: unknown, maximum = 40): string | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? String(value) : null;
  }
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!/^\d+$/u.test(text) || text.length > maximum) return null;
  return text;
}

export function parseInteger(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? value : null;
  }
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!/^[+-]?\d{1,15}$/u.test(text)) return null;
  const parsed = Number.parseInt(text, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function decimalStringToKopecks(text: string): number | null {
  const raw = text.trim().replace(/\s+/gu, '').replace(',', '.');
  const match = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/u.exec(raw);
  if (!match) return null;
  const sign = match[1] ?? '';
  const whole = match[2] ?? '';
  const fraction = (match[3] ?? '').padEnd(2, '0');
  const round = Number.parseInt(whole, 10);
  const kopecks = Number.parseInt(fraction, 10);
  if (!Number.isSafeInteger(round) || !Number.isSafeInteger(kopecks)) return null;
  const total = round * 100 + kopecks;
  if (!Number.isSafeInteger(total)) return null;
  return sign === '-' ? -total : total;
}

/**
 * Закупочная цена в целых копейках. Принимает десятичную строку/число в RUB.
 * Больше двух знаков после запятой не округляется молча — значение считается
 * неподтверждённым (null), чтобы не искажать деньги.
 */
export function parseKopecks(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const text = String(value);
    if (/[eE]/u.test(text)) return null;
    return decimalStringToKopecks(text);
  }
  if (typeof value !== 'string') return null;
  return decimalStringToKopecks(value);
}

/** Часы поставщика → целые сутки вверх (консервативно, без обещания раннего срока). */
export function parseDaysFromHours(value: unknown): number | null {
  const hours = parseKopecks(value); // используем только как точное десятичное число
  if (hours === null) return null;
  const numeric = hours / 100;
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  if (numeric > 24 * 365) return null;
  return Math.ceil(numeric / 24);
}

/** Дни поставщика → целые сутки (дробные дни округляются вверх). */
export function parseDays(value: unknown): number | null {
  const days = parseKopecks(value);
  if (days === null) return null;
  const numeric = days / 100;
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 3650) return null;
  return Math.ceil(numeric);
}

export interface OfferInput {
  readonly supplierId: SupplierId;
  readonly brand: unknown;
  readonly article: unknown;
  readonly name?: unknown;
  readonly purchasePriceKopecks: unknown;
  readonly quantity: unknown;
  readonly deliveryDays: unknown;
  readonly isOriginal: boolean;
}

/**
 * Собирает нормализованное предложение либо возвращает null, если источник не
 * подтвердил обязательные числовые поля. Ноль остаётся допустимым остатком,
 * но только когда поставщик явно передал 0, а не отсутствие значения.
 */
export function makeOffer(input: OfferInput): Offer | null {
  const brand = readText(input.brand, 256);
  const article = readText(input.article, 512);
  if (!brand || !article) return null;

  const price = parseInteger(input.purchasePriceKopecks);
  if (price === null || price <= 0) return null;

  const quantity = parseInteger(input.quantity);
  if (quantity === null || quantity < 0) return null;

  const deliveryDays = parseInteger(input.deliveryDays);
  if (deliveryDays === null || deliveryDays < 0) return null;

  const name = readText(input.name, 2_000) ?? '';

  return {
    brand,
    article,
    name,
    purchasePriceKopecks: price,
    quantity,
    deliveryDays,
    supplierId: input.supplierId,
    isOriginal: input.isOriginal,
  };
}

export function integrationError(
  code: IntegrationErrorCode,
  message: string,
  retryable: boolean,
  supplierId?: SupplierId,
  details: { httpStatus?: number; retryAfterSeconds?: number } = {},
): IntegrationError {
  return {
    code,
    message,
    retryable,
    ...(supplierId === undefined ? {} : { supplierId }),
    ...(details.httpStatus === undefined ? {} : { httpStatus: details.httpStatus }),
    ...(details.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: details.retryAfterSeconds }),
  };
}

export function invalidResponse(
  supplierId: SupplierId | undefined,
  message: string,
  httpStatus?: number,
): IntegrationError {
  return integrationError('invalid_response', message, false, supplierId, {
    ...(httpStatus === undefined ? {} : { httpStatus }),
  });
}

export function missingTransportError(supplierId?: SupplierId): IntegrationError {
  return integrationError(
    'not_configured',
    'Транспорт не передан: сетевой вызов не выполняется.',
    false,
    supplierId,
  );
}

export function blockedSearch(
  supplierId: SupplierId,
  missing: readonly string[],
  reason: string,
): SupplierSearchBlocked {
  return { status: 'blocked_external', supplierId, reason, missing: [...missing] };
}

export function failedSearch(
  supplierId: SupplierId,
  error: IntegrationError,
): SupplierSearchFailed {
  return { status: 'error', supplierId, error };
}

export function readySearch(
  supplierId: SupplierId,
  offers: readonly Offer[],
  now: () => Date,
  options: { partial?: boolean; warnings?: readonly string[] } = {},
): SupplierSearchReady {
  return {
    status: 'ready',
    supplierId,
    offers: [...offers],
    fetchedAt: now().toISOString(),
    partial: options.partial === true,
    warnings: [...(options.warnings ?? [])],
  };
}

export function blockedOrder(
  supplierId: SupplierId,
  missing: readonly string[],
  reason: string,
): SupplierOrderBlocked {
  return { status: 'blocked_external', supplierId, reason, missing: [...missing] };
}

export function failedOrder(
  supplierId: SupplierId,
  error: IntegrationError,
): SupplierOrderFailed {
  return { status: 'error', supplierId, error };
}

export interface TransportRequestInput {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeoutMs: number;
  readonly idempotent: boolean;
  readonly supplierId?: SupplierId;
  readonly maxResponseBytes?: number;
}

export type TransportOutcome =
  | { readonly ok: true; readonly value: unknown; readonly httpStatus: number }
  | { readonly ok: false; readonly error: IntegrationError };

function withSupplier(
  error: IntegrationError,
  supplierId: SupplierId | undefined,
): IntegrationError {
  if (supplierId === undefined || error.supplierId !== undefined) return error;
  return { ...error, supplierId };
}

/** Запрос JSON: ошибка разбора/транспорта возвращается явно, без пустого успеха. */
export async function fetchJson(
  transport: HttpTransport,
  input: TransportRequestInput,
): Promise<TransportOutcome> {
  const outcome = await requestText(transport, input);
  if (!outcome.ok) return outcome;
  try {
    return {
      ok: true,
      value: JSON.parse(outcome.body) as unknown,
      httpStatus: outcome.httpStatus,
    };
  } catch {
    return {
      ok: false,
      error: invalidResponse(input.supplierId, 'Ответ сервиса не является корректным JSON.', outcome.httpStatus),
    };
  }
}

/** Запрос XML/SOAP: возвращает тело как строку, ошибки — явно. */
export async function fetchText(
  transport: HttpTransport,
  input: TransportRequestInput,
): Promise<
  | { readonly ok: true; readonly body: string; readonly httpStatus: number }
  | { readonly ok: false; readonly error: IntegrationError }
> {
  return requestText(transport, input);
}

async function requestText(
  transport: HttpTransport,
  input: TransportRequestInput,
): Promise<
  | { readonly ok: true; readonly body: string; readonly httpStatus: number }
  | { readonly ok: false; readonly error: IntegrationError }
> {
  const outcome = await transport.request({
    url: input.url,
    method: input.method,
    ...(input.headers === undefined ? {} : { headers: input.headers }),
    ...(input.body === undefined ? {} : { body: input.body }),
    timeoutMs: input.timeoutMs,
    idempotent: input.idempotent,
    ...(input.maxResponseBytes === undefined ? {} : { maxResponseBytes: input.maxResponseBytes }),
  });
  if (outcome.status === 'error') {
    return { ok: false, error: withSupplier(outcome.error, input.supplierId) };
  }
  return { ok: true, body: outcome.body, httpStatus: outcome.httpStatus };
}

export function buildUrl(
  origin: string,
  path: string,
  query: Readonly<Record<string, string | undefined>> = {},
): string {
  const url = new URL(path, origin);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return url.toString();
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;');
}

export function defaultNow(): Date {
  return new Date();
}

export type SupplierSearchOutcome = SupplierSearchResult;

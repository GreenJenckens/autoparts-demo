/**
 * HTTP-транспорт интеграций: таймауты, ограничение размера ответа, запрет
 * редиректов и ретраи только для явно идемпотентных запросов.
 *
 * Правила:
 * - Ретрай допустим только при `HttpRequest.idempotent === true`.
 * - HTTP 429 автоматически не повторяется (так требуют контракты поставщиков);
 *   вызывающий код сам решает, когда повторить, с учётом `Retry-After`.
 * - Ошибка транспорта возвращается как `HttpOutcome`, а не бросается, чтобы
 *   адаптеры могли вернуть явный статус `error` и не выдавать пустой успех.
 */

import type { IntegrationError, IntegrationErrorCode } from './types';

export const DEFAULT_HTTP_TIMEOUT_MS = 5_000;
export const MAX_HTTP_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024;
export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_RETRY_DELAY_MS = 250;

export interface HttpRequest {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Таймаут на одну попытку, мс. Зажимается в [1, MAX_HTTP_TIMEOUT_MS]. */
  readonly timeoutMs?: number;
  /** true — повтор запроса безопасен (поиск/чтение), false/undefined — нет. */
  readonly idempotent?: boolean;
  /** Предел размера тела ответа, байты. */
  readonly maxResponseBytes?: number;
}

/** Минимальный структурный вид ответа fetch, чтобы тесты не зависели от undici. */
export interface HttpResponseHeaders {
  get(name: string): string | null;
}

export interface HttpResponseLike {
  readonly status: number;
  readonly headers: HttpResponseHeaders;
  text(): Promise<string>;
}

export interface FetchInitLike {
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: AbortSignal;
  readonly redirect: 'manual';
  readonly cache: 'no-store';
}

export type FetchLike = (url: string, init: FetchInitLike) => Promise<HttpResponseLike>;

export interface HttpSuccess {
  readonly status: 'ok';
  readonly httpStatus: number;
  readonly body: string;
}

export interface HttpFailure {
  readonly status: 'error';
  readonly error: IntegrationError;
}

export type HttpOutcome = HttpSuccess | HttpFailure;

export interface HttpTransport {
  request(request: HttpRequest): Promise<HttpOutcome>;
}

export interface HttpTransportOptions {
  readonly fetchImpl?: FetchLike;
  readonly defaultTimeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
  /** Инжектируется в тестах, чтобы не ждать реальный backoff. */
  readonly sleep?: (ms: number) => Promise<void>;
}

function clampTimeout(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_HTTP_TIMEOUT_MS;
  return Math.min(MAX_HTTP_TIMEOUT_MS, Math.max(1, Math.floor(value)));
}

function clampBytes(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_RESPONSE_BYTES;
  return Math.min(DEFAULT_MAX_RESPONSE_BYTES * 16, Math.max(1, Math.floor(value)));
}

function parseRetryAfter(value: string | null): number | undefined {
  if (value === null || !/^\d{1,6}$/u.test(value.trim())) return undefined;
  const seconds = Number.parseInt(value.trim(), 10);
  return seconds >= 0 && seconds <= 86_400 ? seconds : undefined;
}

function failure(
  code: IntegrationErrorCode,
  message: string,
  retryable: boolean,
  details: { httpStatus?: number; retryAfterSeconds?: number } = {},
): HttpFailure {
  return {
    status: 'error',
    error: {
      code,
      message,
      retryable,
      ...(details.httpStatus === undefined ? {} : { httpStatus: details.httpStatus }),
      ...(details.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: details.retryAfterSeconds }),
    },
  };
}

function mapHttpStatus(httpStatus: number): {
  code: IntegrationErrorCode;
  message: string;
  retryable: boolean;
} {
  if (httpStatus === 401) {
    return { code: 'auth', message: 'Сервис отклонил авторизацию (HTTP 401).', retryable: false };
  }
  if (httpStatus === 403) {
    return { code: 'access_denied', message: 'Доступ к операции запрещён (HTTP 403).', retryable: false };
  }
  if (httpStatus === 402) {
    return {
      code: 'payment_required',
      message: 'Сервис требует оплату или пополнение кредитов (HTTP 402).',
      retryable: false,
    };
  }
  if (httpStatus === 408) {
    return { code: 'timeout', message: 'Истекло время ожидания ответа (HTTP 408).', retryable: true };
  }
  if (httpStatus === 429) {
    // Автоматический повтор 429 запрещён контрактами поставщиков.
    return { code: 'rate_limited', message: 'Сервис ограничил частоту запросов (HTTP 429).', retryable: false };
  }
  if (httpStatus >= 500) {
    return {
      code: 'http_error',
      message: `Сервис временно недоступен (HTTP ${httpStatus}).`,
      retryable: true,
    };
  }
  return {
    code: 'http_error',
    message: `Сервис вернул ошибку (HTTP ${httpStatus}).`,
    retryable: false,
  };
}

/**
 * Создаёт транспорт. Реальный `fetch` используется только если не передан
 * `fetchImpl`; все адаптеры принимают транспорт параметром, поэтому тесты
 * никогда не ходят в сеть.
 */
export function createHttpTransport(options: HttpTransportOptions = {}): HttpTransport {
  const fetchImpl: FetchLike =
    options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  const defaultTimeoutMs = clampTimeout(options.defaultTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS);
  const defaultMaxResponseBytes = clampBytes(options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES);
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES));
  const retryDelayMs = Math.max(0, Math.floor(options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS));
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));

  async function attemptOnce(
    request: HttpRequest,
    timeoutMs: number,
    maxResponseBytes: number,
  ): Promise<HttpOutcome> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      let response: HttpResponseLike;
      try {
        response = await fetchImpl(request.url, {
          method: request.method,
          headers: { ...(request.headers ?? {}) },
          ...(request.body === undefined ? {} : { body: request.body }),
          signal: controller.signal,
          // Редиректы не выполняются: учетные данные не должны уходить на чужой хост.
          redirect: 'manual',
          cache: 'no-store',
        });
      } catch {
        if (timedOut || controller.signal.aborted) {
          return failure('timeout', 'Истекло время ожидания ответа сервиса.', true);
        }
        return failure('network', 'Не удалось установить соединение с сервисом.', true);
      }

      if (response.status >= 300 && response.status < 400) {
        return failure('http_error', 'Редиректы при обращении к сервису запрещены.', false, {
          httpStatus: response.status,
        });
      }

      if (response.status < 200 || response.status >= 300) {
        const mapping = mapHttpStatus(response.status);
        return failure(mapping.code, mapping.message, mapping.retryable, {
          httpStatus: response.status,
          retryAfterSeconds: parseRetryAfter(response.headers.get('retry-after')),
        });
      }

      let body: string;
      try {
        body = await response.text();
      } catch {
        if (timedOut || controller.signal.aborted) {
          return failure('timeout', 'Истекло время чтения ответа сервиса.', true, {
            httpStatus: response.status,
          });
        }
        return failure('network', 'Не удалось прочитать ответ сервиса.', true, {
          httpStatus: response.status,
        });
      }

      const bytes = new TextEncoder().encode(body).byteLength;
      if (bytes > maxResponseBytes) {
        return failure('invalid_response', 'Ответ сервиса превысил допустимый размер.', false, {
          httpStatus: response.status,
        });
      }

      return { status: 'ok', httpStatus: response.status, body };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async request(request: HttpRequest): Promise<HttpOutcome> {
      const timeoutMs = clampTimeout(request.timeoutMs ?? defaultTimeoutMs);
      const maxResponseBytes = clampBytes(request.maxResponseBytes ?? defaultMaxResponseBytes);
      const maxAttempts = request.idempotent === true ? 1 + maxRetries : 1;
      let last: HttpFailure | null = null;

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const outcome = await attemptOnce(request, timeoutMs, maxResponseBytes);
        if (outcome.status === 'ok') return outcome;
        last = outcome;
        const mayRetry =
          attempt < maxAttempts &&
          outcome.error.retryable &&
          // 429 не повторяется автоматически ни для одного поставщика.
          outcome.error.code !== 'rate_limited';
        if (!mayRetry) break;
        await sleep(retryDelayMs * attempt);
      }

      return last ?? failure('network', 'Запрос не был выполнен.', false);
    },
  };
}

/**
 * КОМТЕТ Касса: фискальный чек через официальный REST API v2.
 *
 * Контракт (проверен по документации КОМТЕТ и прежней реализации):
 * POST {origin}/api/shop/v2/queues/{queueId}/task с заголовками
 * `Authorization: <shopId>` и `X-HMAC-Signature = HMAC-MD5(secret,
 * "POST" + url + body)`. Ответ задачи содержит `id`, `external_id`, `state` и
 * `fiscal_data`; успешная фискализация — `state=done` + непустой номер
 * фискального документа `fiscal_data.n`.
 *
 * Жёсткие правила:
 * - без `fiscal_data.n` чек НЕ считается фискализированным (даже при `done`);
 * - timeout/потеря ответа → явная ошибка `UNKNOWN_OUTCOME` (не success):
 *   автоматическая повторная отправка запрещена, нужна сверка в кабинете;
 * - секрет (`secretKey`) используется только для HMAC и не попадает ни в
 *   результаты, ни в ошибки, ни в логи.
 *
 * Ограничение среза: полную фискальную разметку (позиции, налоги, СНО,
 * распределение оплат) готовит сервис предпросмотра чека — адаптер передаёт
 * готовое тело без изменений и только выставляет `external_id`.
 */

import { createHmac } from 'node:crypto';
import type { IntegrationError, IntegrationStatus } from '../types';
import type { HttpTransport } from '../http';
import {
  defaultNow,
  fetchJson,
  isRecord,
  parseInteger,
  parseKopecks,
  readText,
} from '../suppliers/shared';
import type {
  FiscalAdapter,
  FiscalOperationKind,
  FiscalResult,
  FiscalResultFailed,
  FiscalResultReady,
  FiscalSaleInput,
} from './fiscal';

export interface ComitetConfig {
  /** ID магазина КОМТЕТ; передаётся в заголовке Authorization. */
  readonly shopId: string;
  /** Секретный ключ HMAC; не логируется и не возвращается наружу. */
  readonly secretKey: string;
  /** ID очереди печати, к которой привязана касса. */
  readonly queueId: string;
}

function readTaskId(value: unknown, maximum = 100): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  return readText(value, maximum);
}

/** КОМТЕТ v2 отдаёт часть полей числами (id задачи, state, fiscal_data.n/s). */
function readScalar(value: unknown, maximum = 100): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return readText(value, maximum);
}

export const COMITET_ORIGIN = 'https://kassa.komtet.ru';
export const COMITET_PROVIDER = 'comitet' as const;
export const COMITET_TITLE = 'КОМТЕТ Касса';

const DEFAULT_TIMEOUT_MS = 15_000;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,80}$/u;
const PENDING_STATES: readonly string[] = ['new', 'queued', 'pending', 'processing', 'in_progress'];
const FAILED_STATES: readonly string[] = ['error', 'failed', 'rejected'];

export interface ComitetAdapterOptions {
  readonly config?: ComitetConfig;
  readonly transport?: HttpTransport;
  readonly timeoutMs?: number;
  /** Инжектируется в тестах для детерминированного `at`. */
  readonly now?: () => Date;
}

/** Результат read-only проверки доступа к очереди КОМТЕТ (без отправки чека). */
export interface ComitetAccessResult {
  readonly provider: typeof COMITET_PROVIDER;
  readonly status: 'ready' | 'error' | 'blocked_external';
  readonly at: string;
  readonly queueId?: string;
  readonly reason?: string;
  readonly missing?: readonly string[];
  readonly errorCode?: IntegrationError['code'];
  readonly httpStatus?: number;
}

/**
 * Нормализованный результат операции с задачей КОМТЕТ (срез 10B2b):
 * `queued` — задача принята и обрабатывается (НЕ успех), `succeeded` — `done` +
 * подтверждённый номер фискального документа, `unknown` — исход неизвестен
 * (таймаут/обрыв/непонятный ответ), повтор запрещён, `failed` — известная ошибка.
 */
export type ComitetTaskOutcomeStatus = 'queued' | 'succeeded' | 'failed' | 'unknown' | 'blocked_external';

export interface ComitetTaskOutcome {
  readonly provider: typeof COMITET_PROVIDER;
  readonly outcome: ComitetTaskOutcomeStatus;
  readonly at: string;
  readonly taskId?: string;
  readonly externalId?: string;
  /** Сырое состояние задачи КОМТЕТ (new/queued/processing/done/error/…). */
  readonly state?: string;
  readonly fiscalDocNo?: string;
  readonly fiscalData?: Record<string, unknown>;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly missing?: readonly string[];
}

/** Адаптер КОМТЕТ: фискальные операции, проверка доступа и задачи (create/read). */
export type ComitetFiscalAdapter = FiscalAdapter & {
  checkAccess(): Promise<ComitetAccessResult>;
  /** POST задачи чека; возвращает нормализованный исход (queued/unknown/…), не бросает на бизнес-ошибках. */
  createTask(input: FiscalSaleInput): Promise<ComitetTaskOutcome>;
  /** GET задачи по taskId (только чтение, идемпотентно). */
  readTask(taskId: string): Promise<ComitetTaskOutcome>;
};

export function comitetSignature(secretKey: string, method: 'GET' | 'POST', url: string, body: string): string {
  return createHmac('md5', secretKey).update(method + url + body, 'utf8').digest('hex');
}

export function createComitetFiscalAdapter(
  optionsOrConfig: ComitetAdapterOptions | ComitetConfig = {},
  positionalTransport?: HttpTransport,
): ComitetFiscalAdapter {
  // Совместимость с сигнатурой плана P5: createComitetFiscalAdapter(config, transport?).
  const looksLikeConfig = 'shopId' in optionsOrConfig;
  const options: ComitetAdapterOptions = looksLikeConfig
    ? {
        config: optionsOrConfig,
        ...(positionalTransport === undefined ? {} : { transport: positionalTransport }),
      }
    : {
        ...optionsOrConfig,
        ...(positionalTransport === undefined
          ? {}
          : { transport: optionsOrConfig.transport ?? positionalTransport }),
      };
  const shopId = options.config?.shopId.trim() ?? '';
  const secretKey = options.config?.secretKey ?? '';
  const queueId = options.config?.queueId.trim() ?? '';
  const missing: string[] = [];
  if (shopId.length === 0) missing.push('COMITET_SHOP_ID');
  if (secretKey.length === 0) missing.push('COMITET_SECRET_KEY');
  if (queueId.length === 0) missing.push('COMITET_QUEUE_ID');

  const transport = options.transport;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? defaultNow;

  function failed(
    kind: FiscalOperationKind,
    requestId: string,
    amountKopecks: number,
    at: string,
    errorCode: string,
    errorMessage: string,
    retryable: boolean,
    taskId?: string,
  ): FiscalResultFailed {
    return {
      provider: COMITET_PROVIDER,
      kind,
      requestId,
      amountKopecks,
      at,
      status: 'error',
      errorCode,
      errorMessage,
      retryable,
      ...(taskId === undefined ? {} : { taskId }),
    };
  }

  function transportFailure(
    kind: FiscalOperationKind,
    requestId: string,
    amountKopecks: number,
    at: string,
    error: IntegrationError,
  ): FiscalResult {
    if (error.code === 'timeout' || error.code === 'network') {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'UNKNOWN_OUTCOME',
        'Результат отправки чека неизвестен: нужна сверка в кабинете КОМТЕТ; автоматическая повторная отправка запрещена.',
        false,
      );
    }
    if (error.code === 'invalid_response') {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'INVALID_RESPONSE',
        'КОМТЕТ вернул неподдерживаемый ответ; чек не считается фискализированным.',
        false,
      );
    }
    if (error.code === 'http_error' && (error.httpStatus ?? 0) >= 500) {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'UPSTREAM_ERROR',
        'КОМТЕТ временно недоступен; чек не подтверждён.',
        true,
      );
    }
    if (error.code === 'rate_limited') {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'RATE_LIMITED',
        'КОМТЕТ ограничил частоту запросов. Повторите позже.',
        true,
      );
    }
    if (error.code === 'auth') {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'AUTH',
        'КОМТЕТ отклонил авторизацию магазина.',
        false,
      );
    }
    if (error.code === 'access_denied') {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'ACCESS_DENIED',
        'Доступ к очереди КОМТЕТ запрещён.',
        false,
      );
    }
    return failed(
      kind,
      requestId,
      amountKopecks,
      at,
      'FISCAL_ERROR',
      'Чек не отправлен: ошибка канала КОМТЕТ.',
      error.retryable,
    );
  }

  function parseTask(
    kind: FiscalOperationKind,
    requestId: string,
    amountKopecks: number,
    at: string,
    value: unknown,
  ): FiscalResult {
    const row = isRecord(value) ? value : null;
    if (row === null) {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'INVALID_RESPONSE',
        'КОМТЕТ вернул ответ неподдерживаемой структуры; чек не подтверждён.',
        false,
      );
    }
    const taskId = readTaskId(row.id, 100);
    // KOMTET может не echo-ить external_id (поле в ответе необязательное):
    // сверяем его, если он есть, иначе считаем равным нашему requestId.
    const externalId = readTaskId(row.external_id, 100) ?? requestId;
    const state = readScalar(row.state, 64);
    if (taskId === null || state === null) {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'INVALID_RESPONSE',
        'КОМТЕТ вернул задачу без идентификатора или состояния.',
        false,
      );
    }
    if (externalId !== requestId) {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'INVALID_RESPONSE',
        'КОМТЕТ вернул задачу другого чека; результат не принят.',
        false,
        taskId,
      );
    }

    let fiscal: Record<string, unknown> | null = null;
    if (row.fiscal_data !== undefined && row.fiscal_data !== null) {
      if (!isRecord(row.fiscal_data)) {
        return failed(
          kind,
          requestId,
          amountKopecks,
          at,
          'INVALID_RESPONSE',
          'КОМТЕТ вернул фискальные данные неподдерживаемой структуры.',
          false,
          taskId,
        );
      }
      fiscal = row.fiscal_data;
    }

    const stateKey = state.toLowerCase();
    if (stateKey !== 'done') {
      if (PENDING_STATES.includes(stateKey)) {
        return failed(
          kind,
          requestId,
          amountKopecks,
          at,
          'PENDING',
          'Чек ещё обрабатывается КОМТЕТ; фискализация не подтверждена.',
          true,
          taskId,
        );
      }
      if (FAILED_STATES.includes(stateKey)) {
        return failed(
          kind,
          requestId,
          amountKopecks,
          at,
          'FISCAL_FAILED',
          'КОМТЕТ не выполнил фискализацию чека.',
          false,
          taskId,
        );
      }
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'UNEXPECTED_STATE',
        'КОМТЕТ сообщил неподдерживаемое состояние задачи; чек не подтверждён.',
        false,
        taskId,
      );
    }

    if (fiscal === null) {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'NO_FISCAL_DOC',
        'КОМТЕТ сообщил done без фискальных данных; чек не считается фискализированным.',
        false,
        taskId,
      );
    }
    const fiscalDocNo = readScalar(fiscal.n, 128);
    if (fiscalDocNo === null) {
      // Ключевое правило: без номера документа чек не фискализирован.
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'NO_FISCAL_DOC',
        'КОМТЕТ не подтвердил номер фискального документа; чек не считается фискализированным.',
        false,
        taskId,
      );
    }
    const sumRaw = readScalar(fiscal.s, 32);
    if (sumRaw !== null) {
      const fiscalSum = parseKopecks(sumRaw);
      if (fiscalSum === null || fiscalSum !== amountKopecks) {
        return failed(
          kind,
          requestId,
          amountKopecks,
          at,
          'AMOUNT_MISMATCH',
          'КОМТЕТ подтвердил чек на другую сумму; результат не принят.',
          false,
          taskId,
        );
      }
    }

    const fiscalSign = readText(fiscal.fp, 64);
    const fiscalDriveNumber = readText(fiscal.fn, 64);
    const registeredAt = readText(fiscal.t, 80);
    const ready: FiscalResultReady = {
      provider: COMITET_PROVIDER,
      kind,
      requestId,
      amountKopecks,
      at,
      status: 'ready',
      taskId,
      fiscalDocNo,
      ...(fiscalSign === null ? {} : { fiscalSign }),
      ...(fiscalDriveNumber === null ? {} : { fiscalDriveNumber }),
      ...(registeredAt === null ? {} : { registeredAt }),
    };
    return ready;
  }

  async function execute(
    kind: FiscalOperationKind,
    rawRequestId: unknown,
    rawAmount: unknown,
    receipt: unknown,
  ): Promise<FiscalResult> {
    const at = now().toISOString();
    const requestId = readText(rawRequestId, 80) ?? '';
    const amountKopecks = parseInteger(rawAmount) ?? 0;

    if (missing.length > 0) {
      return {
        provider: COMITET_PROVIDER,
        kind,
        requestId,
        amountKopecks,
        at,
        status: 'blocked_external',
        reason: 'КОМТЕТ Касса не настроена: нет shopId, секрета HMAC или очереди печати. Чек не отправлялся.',
        missing: [...missing],
      };
    }
    if (transport === undefined) {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'TRANSPORT_NOT_CONFIGURED',
        'Транспорт КОМТЕТ не передан: чек не отправлялся.',
        false,
      );
    }
    if (!REQUEST_ID_PATTERN.test(requestId)) {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'INVALID_INPUT',
        'Некорректный requestId: нужен токен 8–80 символов [A-Za-z0-9_-].',
        false,
      );
    }
    if (!Number.isSafeInteger(amountKopecks) || amountKopecks <= 0) {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'INVALID_INPUT',
        'Сумма чека должна быть целым числом копеек больше нуля.',
        false,
      );
    }
    if (!isRecord(receipt)) {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'INVALID_INPUT',
        'Тело чека должно быть объектом по схеме КОМТЕТ v2.',
        false,
      );
    }
    const receiptExternalId = receipt.external_id;
    if (receiptExternalId !== undefined && receiptExternalId !== requestId) {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'INVALID_INPUT',
        'Тело чека содержит другой external_id; подмена идентификатора запрещена.',
        false,
      );
    }

    const body = JSON.stringify({ ...receipt, external_id: requestId });
    const url = `${COMITET_ORIGIN}/api/shop/v2/queues/${encodeURIComponent(queueId)}/task`;
    const signature = comitetSignature(secretKey, 'POST', url, body);

    const outcome = await fetchJson(transport, {
      url,
      method: 'POST',
      headers: {
        Authorization: shopId,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-HMAC-Signature': signature,
      },
      body,
      timeoutMs,
      // Повтор POST чека не идемпотентен без сверки: автоматически не повторяем.
      idempotent: false,
      maxResponseBytes: 128 * 1024,
    });
    if (!outcome.ok) {
      return transportFailure(kind, requestId, amountKopecks, at, outcome.error);
    }
    return parseTask(kind, requestId, amountKopecks, at, outcome.value);
  }

  /**
   * Read-only проверка доступа к очереди печати: GET очереди с HMAC-подписью.
   * Чек НЕ отправляется; POST /task не вызывается. Секрет наружу не попадает.
   */
  async function checkAccess(): Promise<ComitetAccessResult> {
    const at = now().toISOString();

    if (missing.length > 0) {
      return {
        provider: COMITET_PROVIDER,
        status: 'blocked_external',
        at,
        reason:
          'КОМТЕТ Касса не настроена: нет shopId, секрета HMAC или очереди печати. Проверка не выполнялась.',
        missing: [...missing],
      };
    }

    if (transport === undefined) {
      return {
        provider: COMITET_PROVIDER,
        status: 'error',
        at,
        reason: 'Транспорт КОМТЕТ не передан: проверка доступа к очереди не выполнялась.',
        errorCode: 'not_configured',
      };
    }

    const url = `${COMITET_ORIGIN}/api/shop/v2/queues/${encodeURIComponent(queueId)}`;
    const signature = comitetSignature(secretKey, 'GET', url, '');
    const outcome = await fetchJson(transport, {
      url,
      method: 'GET',
      headers: {
        Authorization: shopId,
        Accept: 'application/json',
        'X-HMAC-Signature': signature,
      },
      timeoutMs,
      // Чтение идемпотентно — повтор безопасен.
      idempotent: true,
      maxResponseBytes: 64 * 1024,
    });

    if (!outcome.ok) {
      return {
        provider: COMITET_PROVIDER,
        status: 'error',
        at,
        queueId,
        reason: outcome.error.message,
        errorCode: outcome.error.code,
        ...(outcome.error.httpStatus === undefined
          ? {}
          : { httpStatus: outcome.error.httpStatus }),
      };
    }

    return { provider: COMITET_PROVIDER, status: 'ready', at, queueId };
  }

  /**
   * Создаёт задачу чека (POST) и нормализует исход.
   * Неизвестный исход (timeout/network/битый ответ) возвращается как `unknown`,
   * а не как успех: автоматическая повторная отправка запрещена на уровне API.
   */
  async function createTask(input: FiscalSaleInput): Promise<ComitetTaskOutcome> {
    const result = await execute('sale', input.requestId, input.amountKopecks, input.receipt);

    if (result.status === 'ready') {
      return {
        provider: COMITET_PROVIDER,
        outcome: 'succeeded',
        at: result.at,
        taskId: result.taskId,
        state: 'done',
        fiscalDocNo: result.fiscalDocNo,
        ...(result.fiscalSign === undefined && result.fiscalDriveNumber === undefined
          ? {}
          : {
              fiscalData: {
                ...(result.fiscalSign === undefined ? {} : { fp: result.fiscalSign }),
                ...(result.fiscalDriveNumber === undefined ? {} : { fn: result.fiscalDriveNumber }),
                ...(result.registeredAt === undefined ? {} : { t: result.registeredAt }),
                n: result.fiscalDocNo,
              },
            }),
      };
    }

    if (result.status === 'blocked_external') {
      return {
        provider: COMITET_PROVIDER,
        outcome: 'blocked_external',
        at: result.at,
        errorCode: 'BLOCKED_EXTERNAL',
        errorMessage: result.reason,
        missing: result.missing,
      };
    }

    const errorCode = result.errorCode;

    if (errorCode === 'PENDING') {
      return {
        provider: COMITET_PROVIDER,
        outcome: 'queued',
        at: result.at,
        state: 'pending',
        ...(result.taskId === undefined ? {} : { taskId: result.taskId }),
      };
    }

    if (['UNKNOWN_OUTCOME', 'INVALID_RESPONSE', 'UNEXPECTED_STATE'].includes(errorCode)) {
      return {
        provider: COMITET_PROVIDER,
        outcome: 'unknown',
        at: result.at,
        errorCode,
        errorMessage: result.errorMessage,
        ...(result.taskId === undefined ? {} : { taskId: result.taskId }),
      };
    }

    return {
      provider: COMITET_PROVIDER,
      outcome: 'failed',
      at: result.at,
      errorCode,
      errorMessage: result.errorMessage,
      ...(result.taskId === undefined ? {} : { taskId: result.taskId }),
    };
  }

  /** GET задачи КОМТЕТ по taskId: читает состояние и фискальные данные, ничего не отправляет. */
  async function readTask(rawTaskId: string): Promise<ComitetTaskOutcome> {
    const at = now().toISOString();
    const taskId = rawTaskId.trim();

    if (missing.length > 0) {
      return {
        provider: COMITET_PROVIDER,
        outcome: 'blocked_external',
        at,
        errorCode: 'BLOCKED_EXTERNAL',
        errorMessage: 'КОМТЕТ Касса не настроена: нет shopId, секрета HMAC или очереди печати.',
        missing: [...missing],
      };
    }

    if (transport === undefined) {
      return {
        provider: COMITET_PROVIDER,
        outcome: 'unknown',
        at,
        errorCode: 'TRANSPORT_NOT_CONFIGURED',
        errorMessage: 'Транспорт КОМТЕТ не передан: состояние задачи не получено.',
      };
    }

    if (!/^[A-Za-z0-9_-]{1,100}$/u.test(taskId)) {
      return {
        provider: COMITET_PROVIDER,
        outcome: 'failed',
        at,
        errorCode: 'INVALID_TASK_ID',
        errorMessage: 'Некорректный taskId КОМТЕТ.',
      };
    }

    const url = `${COMITET_ORIGIN}/api/shop/v2/tasks/${encodeURIComponent(taskId)}`;
    const signature = comitetSignature(secretKey, 'GET', url, '');
    const outcome = await fetchJson(transport, {
      url,
      method: 'GET',
      headers: {
        Authorization: shopId,
        Accept: 'application/json',
        'X-HMAC-Signature': signature,
      },
      timeoutMs,
      idempotent: true,
      maxResponseBytes: 64 * 1024,
    });

    if (!outcome.ok) {
      return {
        provider: COMITET_PROVIDER,
        outcome: 'unknown',
        at,
        taskId,
        errorCode: outcome.error.code,
        errorMessage: outcome.error.message,
      };
    }

    const row = isRecord(outcome.value) ? outcome.value : null;

    if (row === null) {
      return {
        provider: COMITET_PROVIDER,
        outcome: 'unknown',
        at,
        taskId,
        errorCode: 'INVALID_RESPONSE',
        errorMessage: 'КОМТЕТ вернул задачу неподдерживаемой структуры.',
      };
    }

    const providerTaskId = readTaskId(row.id, 100);
    const state = readScalar(row.state, 64);

    if (providerTaskId === null || state === null) {
      return {
        provider: COMITET_PROVIDER,
        outcome: 'unknown',
        at,
        taskId,
        errorCode: 'INVALID_RESPONSE',
        errorMessage: 'КОМТЕТ вернул задачу без идентификатора или состояния.',
      };
    }

    const externalId = readText(row.external_id, 100) ?? undefined;
    const fiscal = isRecord(row.fiscal_data) ? row.fiscal_data : null;
    const stateKey = state.toLowerCase();

    if (PENDING_STATES.includes(stateKey)) {
      return {
        provider: COMITET_PROVIDER,
        outcome: 'queued',
        at,
        taskId: providerTaskId,
        state,
        ...(externalId === undefined ? {} : { externalId }),
      };
    }

    if (FAILED_STATES.includes(stateKey)) {
      return {
        provider: COMITET_PROVIDER,
        outcome: 'failed',
        at,
        taskId: providerTaskId,
        state,
        errorCode: 'FISCAL_FAILED',
        errorMessage: 'КОМТЕТ не выполнил фискализацию чека.',
        ...(externalId === undefined ? {} : { externalId }),
      };
    }

    if (stateKey === 'done') {
      const fiscalDocNo = fiscal === null ? null : readScalar(fiscal.n, 64);

      if (fiscalDocNo === null) {
        return {
          provider: COMITET_PROVIDER,
          outcome: 'failed',
          at,
          taskId: providerTaskId,
          state,
          errorCode: 'NO_FISCAL_DOC',
          errorMessage: 'КОМТЕТ сообщил done, но номер фискального документа не подтверждён.',
          ...(externalId === undefined ? {} : { externalId }),
        };
      }

      return {
        provider: COMITET_PROVIDER,
        outcome: 'succeeded',
        at,
        taskId: providerTaskId,
        state,
        fiscalDocNo,
        ...(fiscal === null ? {} : { fiscalData: fiscal }),
        ...(externalId === undefined ? {} : { externalId }),
      };
    }

    return {
      provider: COMITET_PROVIDER,
      outcome: 'unknown',
      at,
      taskId: providerTaskId,
      state,
      errorCode: 'UNEXPECTED_STATE',
      errorMessage: 'КОМТЕТ сообщил неподдерживаемое состояние задачи.',
      ...(externalId === undefined ? {} : { externalId }),
    };
  }

  return {
    provider: COMITET_PROVIDER,
    title: COMITET_TITLE,
    status(): IntegrationStatus {
      if (missing.length > 0) return 'blocked_external';
      return transport === undefined ? 'error' : 'ready';
    },
    async sale(input: FiscalSaleInput): Promise<FiscalResult> {
      return execute('sale', input.requestId, input.amountKopecks, input.receipt);
    },
    async refund(input: FiscalSaleInput): Promise<FiscalResult> {
      return execute('refund', input.requestId, input.amountKopecks, input.receipt);
    },
    checkAccess,
    createTask,
    readTask,
  };
}

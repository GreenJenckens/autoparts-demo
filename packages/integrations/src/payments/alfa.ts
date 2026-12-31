/**
 * Терминал Альфа-Банка (P8 Bio через проверенный агент/драйвер).
 *
 * Адаптер не исполняет банковский протокол сам: он передаёт нормализованную
 * команду инжектированному транспорту (в production — релей агента, в тестах —
 * fake transport). Секрет агента используется только в заголовке Authorization
 * и никогда не попадает в результаты, ошибки или логи.
 *
 * Безопасность денежных операций:
 * - `ready` только при `outcome=approved` и непустом `bankOperationId`;
 * - declined/failed/unsupported/cancelled — `error` с кодом, не success;
 * - timeout/network/5xx/нечитаемый ответ после отправки — `unknown`
 *   (`reconcileRequired`), потому что исход у банка неизвестен;
 * - автоматических повторов денежного запроса нет (`idempotent: false`).
 */

import type { IntegrationError, IntegrationStatus } from '../types';
import type { HttpTransport } from '../http';
import {
  defaultNow,
  fetchJson,
  isRecord,
  parseInteger,
  readText,
} from '../suppliers/shared';
import type {
  TerminalAdapter,
  TerminalCancelInput,
  TerminalChargeInput,
  TerminalOperationKind,
  TerminalPaymentMethod,
  TerminalRefundInput,
  TerminalResult,
  TerminalResultFailed,
  TerminalResultReady,
  TerminalResultUnknown,
} from './terminal';

export interface AlfaTerminalConfig {
  /** Секрет агента терминала. Не логируется и не возвращается наружу. */
  readonly agentToken: string;
  /** Логический ID терминала в CRM (несекретный). */
  readonly terminalId: string;
  /** Проверенный контракт драйвера банка (несекретный). */
  readonly driverContractId: string;
  /** Несекретный адрес релея команд терминала. */
  readonly endpoint: string;
}

export const ALFA_TERMINAL_TITLE = 'Альфа-Банк (терминал)';
export const ALFA_PROVIDER = 'alfa' as const;

const DEFAULT_TIMEOUT_MS = 15_000;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,80}$/u;
const SOURCE_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/u;

export interface AlfaTerminalAdapterOptions {
  readonly config?: AlfaTerminalConfig;
  readonly transport?: HttpTransport;
  readonly timeoutMs?: number;
  /** Инжектируется в тестах для детерминированного `at`. */
  readonly now?: () => Date;
}

type WireOutcome = 'approved' | 'declined' | 'cancelled' | 'failed' | 'unsupported' | 'unknown';

const WIRE_OUTCOMES: readonly WireOutcome[] = [
  'approved',
  'declined',
  'cancelled',
  'failed',
  'unsupported',
  'unknown',
];

function isWireOutcome(value: string): value is WireOutcome {
  return (WIRE_OUTCOMES as readonly string[]).includes(value);
}

function paymentMethod(value: unknown): TerminalPaymentMethod | null {
  return value === 'card' || value === 'sbp' ? value : null;
}

function failureBase(
  provider: typeof ALFA_PROVIDER,
  kind: TerminalOperationKind,
  requestId: string,
  amountKopecks: number,
  at: string,
): {
  provider: typeof ALFA_PROVIDER;
  kind: TerminalOperationKind;
  requestId: string;
  amountKopecks: number;
  at: string;
} {
  return { provider, kind, requestId, amountKopecks, at };
}

export function createAlfaTerminalAdapter(
  optionsOrConfig: AlfaTerminalAdapterOptions | AlfaTerminalConfig = {},
  positionalTransport?: HttpTransport,
): TerminalAdapter {
  // Совместимость с сигнатурой плана P5: createAlfaTerminalAdapter(config, transport?).
  const looksLikeConfig = 'agentToken' in optionsOrConfig;
  const options: AlfaTerminalAdapterOptions = looksLikeConfig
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
  const config = options.config;
  const agentToken = config?.agentToken.trim() ?? '';
  const terminalId = config?.terminalId.trim() ?? '';
  const driverContractId = config?.driverContractId.trim() ?? '';
  const endpoint = config?.endpoint.trim() ?? '';
  const missing: string[] = [];
  if (agentToken.length === 0) missing.push('ALFA_AGENT_TOKEN');
  if (terminalId.length === 0) missing.push('ALFA_TERMINAL_ID');
  if (driverContractId.length === 0) missing.push('ALFA_DRIVER_CONTRACT_ID');
  if (endpoint.length === 0) missing.push('ALFA_TERMINAL_ENDPOINT');

  const transport = options.transport;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? defaultNow;

  function failed(
    kind: TerminalOperationKind,
    requestId: string,
    amountKopecks: number,
    at: string,
    errorCode: string,
    errorMessage: string,
    retryable: boolean,
  ): TerminalResultFailed {
    return {
      ...failureBase(ALFA_PROVIDER, kind, requestId, amountKopecks, at),
      status: 'error',
      errorCode,
      errorMessage,
      retryable,
    };
  }

  function unknown(
    kind: TerminalOperationKind,
    requestId: string,
    amountKopecks: number,
    at: string,
    errorCode: string,
    reason: string,
  ): TerminalResultUnknown {
    return {
      ...failureBase(ALFA_PROVIDER, kind, requestId, amountKopecks, at),
      status: 'unknown',
      errorCode,
      reason,
      reconcileRequired: true,
    };
  }

  function transportFailure(
    kind: TerminalOperationKind,
    requestId: string,
    amountKopecks: number,
    at: string,
    error: IntegrationError,
  ): TerminalResult {
    // Любая неопределённость после отправки — unknown, а не success/failed.
    if (error.code === 'timeout' || error.code === 'network') {
      return unknown(
        kind,
        requestId,
        amountKopecks,
        at,
        'NO_RESPONSE',
        'Ответ терминала не получен: исход банковской операции неизвестен, нужна сверка.',
      );
    }
    if (error.code === 'invalid_response') {
      return unknown(
        kind,
        requestId,
        amountKopecks,
        at,
        'INVALID_RESPONSE',
        'Ответ терминала не подтверждён: исход банковской операции неизвестен, нужна сверка.',
      );
    }
    if (error.code === 'http_error' && (error.httpStatus ?? 0) >= 500) {
      return unknown(
        kind,
        requestId,
        amountKopecks,
        at,
        'UPSTREAM_ERROR',
        'Терминал вернул серверную ошибку после отправки команды: исход неизвестен.',
      );
    }
    if (error.code === 'rate_limited') {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'RATE_LIMITED',
        'Терминал ограничил частоту команд. Повторите позже.',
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
        'Терминал отклонил авторизацию агента.',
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
        'Агенту терминала запрещена эта операция.',
        false,
      );
    }
    return failed(
      kind,
      requestId,
      amountKopecks,
      at,
      'TERMINAL_ERROR',
      'Команда терминала не выполнена.',
      error.retryable,
    );
  }

  function parseWireResult(
    kind: TerminalOperationKind,
    requestId: string,
    amountKopecks: number,
    at: string,
    value: unknown,
    requestedMethod: TerminalPaymentMethod,
  ): TerminalResult {
    const row = isRecord(value) ? value : null;
    if (row === null) {
      return unknown(
        kind,
        requestId,
        amountKopecks,
        at,
        'INVALID_RESPONSE',
        'Терминал вернул ответ неподдерживаемой структуры: исход операции неизвестен.',
      );
    }
    const rawOutcome = readText(row.outcome, 32)?.toLowerCase();
    if (rawOutcome === undefined || !isWireOutcome(rawOutcome)) {
      return unknown(
        kind,
        requestId,
        amountKopecks,
        at,
        'INVALID_RESPONSE',
        'Терминал вернул неподтверждённый исход операции: нужна сверка.',
      );
    }

    const echoedAmount = parseInteger(row.amountKopecks);
    if (echoedAmount !== null && echoedAmount !== amountKopecks) {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'AMOUNT_MISMATCH',
        'Терминал подтвердил другую сумму операции; результат не принят.',
        false,
      );
    }

    if (rawOutcome === 'approved') {
      const providerRef = readText(row.bankOperationId, 128);
      if (providerRef === null) {
        // Подтверждение без банковского идентификатора не является успехом.
        return failed(
          kind,
          requestId,
          amountKopecks,
          at,
          'INVALID_RESPONSE',
          'Банк не подтвердил идентификатор операции; успех не засчитан.',
          false,
        );
      }
      const responseMethod = readText(row.method, 16);
      const method =
        responseMethod === null ? requestedMethod : paymentMethod(responseMethod);
      if (method === null) {
        return failed(
          kind,
          requestId,
          amountKopecks,
          at,
          'INVALID_RESPONSE',
          'Банк указал неподдерживаемый способ оплаты; результат не принят.',
          false,
        );
      }
      const rrn = readText(row.rrn, 64);
      const authorizationCode = readText(row.authorizationCode, 64);
      const ready: TerminalResultReady = {
        ...failureBase(ALFA_PROVIDER, kind, requestId, amountKopecks, at),
        status: 'ready',
        providerRef,
        bankOperationId: providerRef,
        method,
        ...(rrn === null ? {} : { rrn }),
        ...(authorizationCode === null ? {} : { authorizationCode }),
      };
      return ready;
    }

    if (rawOutcome === 'declined') {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        readText(row.responseCode, 32) ?? 'DECLINED',
        readText(row.message, 500) ?? 'Банк отклонил операцию.',
        false,
      );
    }
    if (rawOutcome === 'cancelled') {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'CANCELLED',
        'Операция отменена на терминале.',
        true,
      );
    }
    if (rawOutcome === 'failed') {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        readText(row.errorCode, 64) ?? 'FAILED',
        readText(row.message, 500) ?? 'Терминал сообщил об ошибке операции.',
        true,
      );
    }
    if (rawOutcome === 'unsupported') {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'UNSUPPORTED_OPERATION',
        readText(row.message, 500) ?? 'Проверенный драйвер не поддерживает операцию.',
        false,
      );
    }
    return unknown(
      kind,
      requestId,
      amountKopecks,
      at,
      'UNKNOWN_OUTCOME',
      readText(row.message, 500) ?? 'Терминал сообщил неизвестный результат операции.',
    );
  }

  async function execute(
    kind: TerminalOperationKind,
    rawRequestId: unknown,
    rawAmount: unknown,
    optionsInput: {
      readonly method: TerminalPaymentMethod | null;
      readonly sourceCommandId?: string;
      readonly orderId?: string;
      readonly comment?: string;
      readonly reason?: string;
    },
  ): Promise<TerminalResult> {
    const at = now().toISOString();
    const requestId = readText(rawRequestId, 80) ?? '';
    const amountKopecks = parseInteger(rawAmount) ?? 0;

    if (missing.length > 0) {
      return {
        ...failureBase(ALFA_PROVIDER, kind, requestId, amountKopecks, at),
        status: 'blocked_external',
        reason:
          'Терминал Альфа-Банка не настроен: нет проверенного драйвера/агента. Команда не выполнялась.',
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
        'Транспорт терминала не передан: команда не выполнялась.',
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
    if (kind !== 'cancel') {
      if (!Number.isSafeInteger(amountKopecks) || amountKopecks <= 0) {
        return failed(
          kind,
          requestId,
          amountKopecks,
          at,
          'INVALID_INPUT',
          'Сумма операции должна быть целым числом копеек больше нуля.',
          false,
        );
      }
    } else if (rawAmount !== undefined) {
      if (!Number.isSafeInteger(amountKopecks) || amountKopecks < 0) {
        return failed(
          kind,
          requestId,
          amountKopecks,
          at,
          'INVALID_INPUT',
          'Сумма исходной операции должна быть целым числом копеек.',
          false,
        );
      }
    }

    const sourceCommandId = optionsInput.sourceCommandId;
    if (sourceCommandId !== undefined && !SOURCE_ID_PATTERN.test(sourceCommandId)) {
      return failed(
        kind,
        requestId,
        amountKopecks,
        at,
        'INVALID_INPUT',
        'Некорректный идентификатор исходной операции.',
        false,
      );
    }

    const method = optionsInput.method;
    const body = JSON.stringify({
      protocolVersion: 1,
      requestId,
      kind,
      amountKopecks: String(amountKopecks),
      currency: 'RUB',
      method: kind === 'cancel' ? null : method ?? 'card',
      terminalId,
      driverContractId,
      ...(sourceCommandId === undefined ? {} : { sourceCommandId }),
      ...(optionsInput.orderId === undefined ? {} : { orderId: optionsInput.orderId }),
      ...(optionsInput.comment === undefined ? {} : { comment: optionsInput.comment }),
      ...(optionsInput.reason === undefined ? {} : { reason: optionsInput.reason }),
    });

    const outcome = await fetchJson(transport, {
      url: endpoint,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${agentToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body,
      timeoutMs,
      // Денежная команда не повторяется автоматически: повтор может списать дважды.
      idempotent: false,
      maxResponseBytes: 64 * 1024,
    });
    if (!outcome.ok) {
      return transportFailure(kind, requestId, amountKopecks, at, outcome.error);
    }
    return parseWireResult(
      kind,
      requestId,
      amountKopecks,
      at,
      outcome.value,
      method ?? 'card',
    );
  }

  return {
    provider: ALFA_PROVIDER,
    title: ALFA_TERMINAL_TITLE,
    status(): IntegrationStatus {
      if (missing.length > 0) return 'blocked_external';
      return transport === undefined ? 'error' : 'ready';
    },
    async charge(input: TerminalChargeInput): Promise<TerminalResult> {
      const method = input.method ?? 'card';
      if (method !== 'card' && method !== 'sbp') {
        const at = now().toISOString();
        const amount = parseInteger(input.amountKopecks) ?? 0;
        return failed(
          'charge',
          readText(input.requestId, 80) ?? '',
          amount,
          at,
          'INVALID_INPUT',
          'Способ оплаты должен быть card или sbp.',
          false,
        );
      }
      return execute('charge', input.requestId, input.amountKopecks, {
        method,
        orderId: input.orderId,
        comment: input.comment,
      });
    },
    async refund(input: TerminalRefundInput): Promise<TerminalResult> {
      const sourceCommandId = readText(input.sourceCommandId, 100);
      if (sourceCommandId === null) {
        const at = now().toISOString();
        return failed(
          'refund',
          readText(input.requestId, 80) ?? '',
          parseInteger(input.amountKopecks) ?? 0,
          at,
          'INVALID_INPUT',
          'Возврат требует идентификатор исходной операции.',
          false,
        );
      }
      return execute('refund', input.requestId, input.amountKopecks, {
        method: input.method ?? 'card',
        sourceCommandId,
        comment: input.reason,
      });
    },
    async cancel(input: TerminalCancelInput): Promise<TerminalResult> {
      const sourceCommandId = readText(input.sourceCommandId, 100);
      if (sourceCommandId === null) {
        const at = now().toISOString();
        return failed(
          'cancel',
          readText(input.requestId, 80) ?? '',
          parseInteger(input.amountKopecks) ?? 0,
          at,
          'INVALID_INPUT',
          'Отмена требует идентификатор исходной операции.',
          false,
        );
      }
      return execute('cancel', input.requestId, input.amountKopecks, {
        method: null,
        sourceCommandId,
        reason: input.reason,
      });
    },
  };
}

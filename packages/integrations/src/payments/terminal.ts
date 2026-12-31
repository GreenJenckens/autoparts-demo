/**
 * Контракт платёжного терминала (платёжный адаптер, срез 4a).
 *
 * Терминал — отдельный канал: сервер не исполняет банковские протоколы напрямую,
 * а передаёт нормализованную команду через инжектированный транспорт (в
 * production — проверенный драйвер/агент P8 Bio; в тестах — fake transport).
 *
 * Жёсткие правила (finance-contract):
 * - Никакого фиктивного успеха: `ready` только при подтверждённом банковском
 *   результате с идентификатором операции (`providerRef`).
 * - Таймаут/обрыв/5xx после отправки НЕ доказывают ни успех, ни отказ:
 *   результат `unknown`, повторное списание запрещено до сверки.
 * - Без конфигурации терминала — `blocked_external` с перечнем `missing`.
 * - Провайдер ровно один: `alfa` (другие не добавляются в срез 4a).
 */

import type { IntegrationStatus } from '../types';

export const TERMINAL_PROVIDER_IDS = ['alfa'] as const;
export type TerminalProviderId = (typeof TERMINAL_PROVIDER_IDS)[number];

export type TerminalOperationKind = 'charge' | 'refund' | 'cancel';

export type TerminalPaymentMethod = 'card' | 'sbp';

export interface TerminalChargeInput {
  /** Идемпотентность платежа (UUID/токен из API-слоя). */
  readonly requestId: string;
  /** Целые копейки, > 0. */
  readonly amountKopecks: number;
  readonly method?: TerminalPaymentMethod;
  readonly orderId?: string;
  readonly comment?: string;
}

export interface TerminalRefundInput {
  readonly requestId: string;
  readonly amountKopecks: number;
  /** Исходная команда/банковская операция; возврат без неё не выполняется. */
  readonly sourceCommandId: string;
  readonly method?: TerminalPaymentMethod;
  readonly reason?: string;
}

export interface TerminalCancelInput {
  readonly requestId: string;
  /** Исходная команда/банковская операция для отмены. */
  readonly sourceCommandId: string;
  /** Сумма исходной попытки в копейках, если известна. */
  readonly amountKopecks?: number;
  readonly reason?: string;
}

export interface TerminalResultBase {
  readonly provider: TerminalProviderId;
  readonly kind: TerminalOperationKind;
  readonly requestId: string;
  readonly amountKopecks: number;
  /** Время фиксации результата, ISO 8601. */
  readonly at: string;
}

/** Банк подтвердил операцию; `providerRef` — обязательный идентификатор банка. */
export interface TerminalResultReady extends TerminalResultBase {
  readonly status: 'ready';
  readonly providerRef: string;
  readonly method: TerminalPaymentMethod;
  readonly bankOperationId?: string;
  readonly rrn?: string;
  readonly authorizationCode?: string;
}

/** Терминал не сконфигурирован/недоступен: операция не выполнялась. */
export interface TerminalResultBlocked extends TerminalResultBase {
  readonly status: 'blocked_external';
  readonly reason: string;
  readonly missing: readonly string[];
}

/** Известный отказ/ошибка: операция не подтверждена. */
export interface TerminalResultFailed extends TerminalResultBase {
  readonly status: 'error';
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly retryable: boolean;
}

/**
 * Исход неизвестен (таймаут, потеря ответа, 5xx после отправки). Успехом не
 * считается; требуется сверка исходной операции у банка до новой попытки.
 */
export interface TerminalResultUnknown extends TerminalResultBase {
  readonly status: 'unknown';
  readonly errorCode: string;
  readonly reason: string;
  readonly reconcileRequired: true;
}

export type TerminalResult =
  | TerminalResultReady
  | TerminalResultBlocked
  | TerminalResultFailed
  | TerminalResultUnknown;

export interface TerminalAdapter {
  readonly provider: TerminalProviderId;
  readonly title: string;
  /** `ready` — конфиг и транспорт есть; `blocked_external` — нет конфига; `error` — нет транспорта. */
  status(): IntegrationStatus;
  charge(input: TerminalChargeInput): Promise<TerminalResult>;
  refund(input: TerminalRefundInput): Promise<TerminalResult>;
  cancel(input: TerminalCancelInput): Promise<TerminalResult>;
}

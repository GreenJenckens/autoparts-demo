/**
 * Контракт фискального чека (срез 4a).
 *
 * Фискализация — отдельное от платежа событие: успешный платёж не делает чек
 * фискализированным. Признак успеха — подтверждённый номер фискального
 * документа (`fiscalDocNo`); без него результат не может быть `ready`, даже
 * если внешняя задача сообщает «done».
 *
 * Провайдер ровно один: `comitet` (КОМТЕТ Касса). Провайдеры срез 4b
 * (например, облачная касса иного вендора) сюда не добавляются.
 */

import type { IntegrationStatus } from '../types';

export const FISCAL_PROVIDER_IDS = ['comitet'] as const;
export type FiscalProviderId = (typeof FISCAL_PROVIDER_IDS)[number];

export type FiscalOperationKind = 'sale' | 'refund';

/**
 * Тело чека по схеме КОМТЕТ v2 (позиции, налоги, СНО, оплаты). Адаптер не
 * изобретает фискальную разметку: её готовит сервис предпросмотра чека.
 * `external_id` адаптер выставляет сам из `requestId` (идемпотентность).
 */
export interface FiscalSaleInput {
  /** Идемпотентный идентификатор чека (UUID/токен API-слоя). */
  readonly requestId: string;
  /** Сумма чека в целых копейках, > 0. */
  readonly amountKopecks: number;
  readonly receipt: Readonly<Record<string, unknown>>;
}

export type FiscalRefundInput = FiscalSaleInput;

export interface FiscalResultBase {
  readonly provider: FiscalProviderId;
  readonly kind: FiscalOperationKind;
  readonly requestId: string;
  readonly amountKopecks: number;
  /** Время фиксации результата, ISO 8601. */
  readonly at: string;
}

/** Чек фискализирован: подтверждён номер фискального документа. */
export interface FiscalResultReady extends FiscalResultBase {
  readonly status: 'ready';
  readonly taskId: string;
  readonly fiscalDocNo: string;
  readonly fiscalSign?: string;
  readonly fiscalDriveNumber?: string;
  readonly registeredAt?: string;
}

/** Провайдер не настроен: чек не отправлялся. */
export interface FiscalResultBlocked extends FiscalResultBase {
  readonly status: 'blocked_external';
  readonly reason: string;
  readonly missing: readonly string[];
}

/** Ошибка/неизвестный исход: чек НЕ считается фискализированным. */
export interface FiscalResultFailed extends FiscalResultBase {
  readonly status: 'error';
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly retryable: boolean;
  readonly taskId?: string;
}

export type FiscalResult = FiscalResultReady | FiscalResultBlocked | FiscalResultFailed;

export interface FiscalAdapter {
  readonly provider: FiscalProviderId;
  readonly title: string;
  /** `ready` — конфиг и транспорт есть; `blocked_external` — нет конфига; `error` — нет транспорта. */
  status(): IntegrationStatus;
  sale(input: FiscalSaleInput): Promise<FiscalResult>;
  refund(input: FiscalRefundInput): Promise<FiscalResult>;
}

import { AppError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Database, Payment, Refund } from '@autopartsdemo/db';
import {
  fiscalReceipts,
  financialEntries,
  payments,
  refunds,
  terminalCommands,
} from '@autopartsdemo/db';
import {
  MANUAL_PAYMENT_METHODS,
  PAYMENT_METHOD_ACCOUNT,
  isManualPaymentMethod,
  type PaymentMethod,
} from '@autopartsdemo/db';
import { and, asc, eq } from 'drizzle-orm';

import { isUniqueViolation } from '../lib/db.js';
import { todayDemoCity } from '../lib/local-date.js';
import { tryAssessPaymentFeeTx, tryAssessRefundFeeTx } from './finance-fees/index.js';
import { buildFiscalPreview, buildRefundFiscalPreview } from './fiscal-settings.js';
import { invalidTransition, requestIdConflict } from '../lib/orders.js';
import { writeAudit } from './audit.js';
import { loadOrderBalance, sumSucceededRefundsForPayment, type OrderBalance } from './balance.js';
import { getOrderRow } from './orders.js';

export interface PaymentDto {
  readonly id: string;
  readonly orderId: string;
  readonly method: string;
  readonly amountKopecks: number;
  readonly status: string;
  readonly paidAt: string | null;
  readonly comment: string | null;
  readonly requestId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RefundDto {
  readonly id: string;
  readonly orderId: string;
  readonly paymentId: string;
  readonly method: string;
  readonly amountKopecks: number;
  readonly status: string;
  readonly reason: string;
  readonly requestId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProviderStatusDto {
  readonly status: 'ready' | 'blocked_external';
  readonly provider: string;
  readonly reason?: string;
  readonly missing: readonly string[];
}

export interface OrderPaymentsDto {
  readonly payments: readonly PaymentDto[];
  readonly refunds: readonly RefundDto[];
  readonly balance: OrderBalance;
  readonly paymentStatus: OrderBalance['paymentStatus'];
  readonly terminal: ProviderStatusDto;
  readonly fiscal: ProviderStatusDto;
}

/** Терминал Альфа-Банка в срезе 4a не сконфигурирован: честный blocked_external. */
export function terminalStatus(): ProviderStatusDto {
  return {
    status: 'blocked_external',
    provider: 'alfa',
    reason: 'Терминал Альфа-Банка не настроен: нет ключей/адаптера в окружении API.',
    missing: ['ALFA_TERMINAL_API_KEY'],
  };
}

/** Фискальный контур КОМТЕТ в срезе 4a не сконфигурирован. */
export function fiscalStatus(): ProviderStatusDto {
  return {
    status: 'blocked_external',
    provider: 'comitet',
    reason: 'Фискальный контур КОМТЕТ не настроен: нет ключей/адаптера в окружении API.',
    missing: ['KOMTET_FISCAL_API_KEY'],
  };
}

/** Метод оплаты по контракту: только ручные сразу succeeded. */
export function isManualMethod(method: string): boolean {
  return (MANUAL_PAYMENT_METHODS as readonly string[]).includes(method);
}

function toPaymentDto(row: Payment): PaymentDto {
  return {
    id: row.id,
    orderId: row.orderId,
    method: row.method,
    amountKopecks: row.amountKopecks,
    status: row.status,
    paidAt: row.paidAt?.toISOString() ?? null,
    comment: row.comment,
    requestId: row.requestId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toRefundDto(row: Refund): RefundDto {
  return {
    id: row.id,
    orderId: row.orderId,
    paymentId: row.paymentId,
    method: row.method,
    amountKopecks: row.amountKopecks,
    status: row.status,
    reason: row.reason,
    requestId: row.requestId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function getPaymentRow(db: Database, companyId: string, paymentId: string): Promise<Payment | undefined> {
  const rows = await db
    .select()
    .from(payments)
    .where(and(eq(payments.id, paymentId), eq(payments.companyId, companyId)))
    .limit(1);

  return rows[0];
}

async function findPaymentByRequest(
  db: Database,
  companyId: string,
  requestId: string,
): Promise<Payment | undefined> {
  const rows = await db
    .select()
    .from(payments)
    .where(and(eq(payments.companyId, companyId), eq(payments.requestId, requestId)))
    .limit(1);

  return rows[0];
}

async function findRefundByRequest(
  db: Database,
  companyId: string,
  requestId: string,
): Promise<Refund | undefined> {
  const rows = await db
    .select()
    .from(refunds)
    .where(and(eq(refunds.companyId, companyId), eq(refunds.requestId, requestId)))
    .limit(1);

  return rows[0];
}

async function insertAutoEntry(
  db: Database,
  input: {
    readonly companyId: string;
    readonly kind: 'income' | 'refund';
    readonly account: 'cash' | 'bank' | 'terminal' | 'online';
    readonly amountKopecks: number;
    readonly orderId: string;
    readonly paymentId?: string;
    readonly refundId?: string;
    readonly createdBy: string;
    readonly comment: string;
  },
): Promise<void> {
  try {
    await db.insert(financialEntries).values({
      companyId: input.companyId,
      kind: input.kind,
      categoryId: null,
      account: input.account,
      amountKopecks: input.amountKopecks,
      occurredAt: todayDemoCity(),
      comment: input.comment,
      source: input.kind === 'income' ? 'payment' : 'refund',
      orderId: input.orderId,
      paymentId: input.paymentId ?? null,
      refundId: input.refundId ?? null,
      reversalOfId: null,
      createdBy: input.createdBy,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      // QC-23: одна авто-проводка на факт; повтор идёт через идемпотентность платежа.
      throw new AppError('DUPLICATE_FINANCIAL_ENTRY', 'Автоматическая проводка уже существует', 409);
    }

    throw error;
  }
}

async function insertFiscalBlocked(
  db: Database,
  input: {
    readonly companyId: string;
    readonly kind: 'sale' | 'refund';
    readonly amountKopecks: number;
    readonly paymentId?: string;
    readonly refundId?: string;
  },
): Promise<void> {
  await db.insert(fiscalReceipts).values({
    companyId: input.companyId,
    paymentId: input.paymentId ?? null,
    refundId: input.refundId ?? null,
    provider: 'comitet',
    kind: input.kind,
    amountKopecks: input.amountKopecks,
    status: 'blocked_external',
    fiscalDocNo: null,
    errorCode: 'not_configured',
  });
}

/** Список платежей/возвратов заказа + баланс + статусы провайдеров. */
export async function getOrderPayments(
  db: Database,
  companyId: string,
  orderId: string,
): Promise<OrderPaymentsDto | null> {
  const order = await getOrderRow(db, companyId, orderId);

  if (order === undefined) {
    return null;
  }

  const paymentRows = await db
    .select()
    .from(payments)
    .where(and(eq(payments.companyId, companyId), eq(payments.orderId, orderId)))
    .orderBy(asc(payments.createdAt));

  const refundRows = await db
    .select()
    .from(refunds)
    .where(and(eq(refunds.companyId, companyId), eq(refunds.orderId, orderId)))
    .orderBy(asc(refunds.createdAt));

  const balance = await loadOrderBalance(db, companyId, orderId, order.totalRetailKopecks);

  return {
    payments: paymentRows.map(toPaymentDto),
    refunds: refundRows.map(toRefundDto),
    balance,
    paymentStatus: balance.paymentStatus,
    terminal: terminalStatus(),
    fiscal: fiscalStatus(),
  };
}

export interface RecordPaymentParams {
  readonly companyId: string;
  readonly userId: string;
  readonly orderId: string;
  readonly method: PaymentMethod;
  readonly amountKopecks: number;
  readonly requestId: string;
  readonly comment?: string;
}


type PaymentTx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * P0-2: фискальное намерение для ручной оплаты.
 *
 * Полный расчёт: строим preview КОМТЕТ и сохраняем pending (outbox отправит)
 * либо blocked_external с причинами. Частичная оплата пока не фискализируется
 * автоматически: создаём честный blocked_external, чтобы не выпустить чек на
 * всю сумму заказа. Сеть здесь не вызывается.
 */
async function insertManualSaleReceipt(
  tx: PaymentTx,
  params: {
    readonly companyId: string;
    readonly paymentId: string;
    readonly orderId: string;
    readonly amountKopecks: number;
    readonly orderTotalKopecks: number;
    readonly requestId: string;
  },
): Promise<void> {
  if (params.amountKopecks !== params.orderTotalKopecks) {
    await tx.insert(fiscalReceipts).values({
      companyId: params.companyId,
      paymentId: params.paymentId,
      refundId: null,
      provider: 'comitet',
      kind: 'sale',
      amountKopecks: params.amountKopecks,
      status: 'blocked_external',
      purpose: 'payment',
      requestId: null,
      errorCode: 'PARTIAL_FISCALIZATION_NOT_IMPLEMENTED',
      errorMessage: 'Частичная оплата: автоматический чек полного расчёта не сформирован',
      updatedAt: new Date(),
    });
    return;
  }

  try {
    const { preview } = await buildFiscalPreview(tx as unknown as Database, {
      companyId: params.companyId,
      request: {
        orderId: params.orderId,
        purpose: 'payment',
        paymentMethod: 'full_payment',
        print: true,
      },
    });
    const status = preview.canSend ? 'pending' : 'blocked_external';

    await tx.insert(fiscalReceipts).values({
      companyId: params.companyId,
      paymentId: params.paymentId,
      refundId: null,
      provider: 'comitet',
      kind: 'sale',
      amountKopecks: preview.totalKopecks,
      status,
      purpose: 'payment',
      preview: { ...(preview as unknown as Record<string, unknown>), orderId: params.orderId },
      previewHash: preview.previewHash,
      requestId: null,
      errorCode: preview.canSend ? null : 'FISCAL_PREVIEW_ISSUES',
      errorMessage: preview.canSend ? null : preview.issues.join('; ').slice(0, 2_000),
      updatedAt: new Date(),
    });
  } catch (error) {
    if (error instanceof AppError && error.code === 'FISCAL_NOT_CONFIGURED') {
      await tx.insert(fiscalReceipts).values({
        companyId: params.companyId,
        paymentId: params.paymentId,
        refundId: null,
        provider: 'comitet',
        kind: 'sale',
        amountKopecks: params.amountKopecks,
        status: 'blocked_external',
        purpose: 'payment',
        requestId: null,
        errorCode: 'not_configured',
        errorMessage: 'Фискальный контур не настроен: чек не сформирован',
        updatedAt: new Date(),
      });
      return;
    }

    throw error;
  }
}

/**
 * Приём оплаты. Ручные методы — сразу succeeded + проводка `income`;
 * терминальные — pending + команда blocked_external (баланс не меняется).
 */
export async function recordPayment(
  db: Database,
  params: RecordPaymentParams,
): Promise<PaymentDto> {
  const order = await getOrderRow(db, params.companyId, params.orderId);

  if (order === undefined) {
    throw new NotFoundError('Заказ не найден');
  }

  if (order.status === 'cancelled') {
    throw invalidTransition('Нельзя принять оплату по отменённому заказу');
  }

  const existing = await findPaymentByRequest(db, params.companyId, params.requestId);

  if (existing !== undefined) {
    if (
      existing.orderId !== params.orderId ||
      existing.method !== params.method ||
      existing.amountKopecks !== params.amountKopecks
    ) {
      throw requestIdConflict('requestId уже использован для другого состава платежа');
    }

    return toPaymentDto(existing);
  }

  const manual = isManualPaymentMethod(params.method);
  const paidAt = manual ? new Date() : null;

  try {
    const inserted = await db.transaction(async (tx) => {
      const rows = await tx
        .insert(payments)
        .values({
          companyId: params.companyId,
          orderId: params.orderId,
          requestId: params.requestId,
          method: params.method,
          amountKopecks: params.amountKopecks,
          status: manual ? 'succeeded' : 'pending',
          paidAt,
          comment: params.comment ?? null,
          createdBy: params.userId,
        })
        .returning();
      const payment = rows[0];

      if (payment === undefined) {
        throw new Error('Не удалось создать платёж');
      }

      if (manual) {
        await tx.insert(financialEntries).values({
          companyId: params.companyId,
          kind: 'income',
          categoryId: null,
          account: PAYMENT_METHOD_ACCOUNT[params.method],
          amountKopecks: params.amountKopecks,
          occurredAt: todayDemoCity(),
          comment: `Оплата заказа №${order.number}`,
          source: 'payment',
          orderId: params.orderId,
          paymentId: payment.id,
          refundId: null,
          reversalOfId: null,
          createdBy: params.userId,
        });
        await insertManualSaleReceipt(tx, {
          companyId: params.companyId,
          paymentId: payment.id,
          orderId: params.orderId,
          amountKopecks: params.amountKopecks,
          orderTotalKopecks: order.totalRetailKopecks,
          requestId: params.requestId,
        });
        await tryAssessPaymentFeeTx(tx, {
          companyId: params.companyId,
          paymentId: payment.id,
          method: params.method,
          grossKopecks: params.amountKopecks,
          occurredAt: paidAt ?? new Date(),
        });
      } else {
        await tx.insert(terminalCommands).values({
          companyId: params.companyId,
          paymentId: payment.id,
          refundId: null,
          provider: 'alfa',
          kind: 'charge',
          amountKopecks: params.amountKopecks,
          status: 'blocked_external',
          providerRef: null,
          errorCode: 'not_configured',
          errorMessage: 'Терминальный адаптер не сконфигурирован: нет ключей Альфа-Банка.',
        });
      }

      return payment;
    });

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: manual ? 'payment.succeeded' : 'payment.blocked',
      entity: 'payment',
      entityId: inserted.id,
      metadata: { orderId: params.orderId, method: params.method, amountKopecks: params.amountKopecks },
    });

    return toPaymentDto(inserted);
  } catch (error) {
    if (isUniqueViolation(error)) {
      const raced = await findPaymentByRequest(db, params.companyId, params.requestId);

      if (raced !== undefined) {
        return toPaymentDto(raced);
      }
    }

    throw error;
  }
}

export interface RefundPaymentParams {
  readonly companyId: string;
  readonly userId: string;
  readonly paymentId: string;
  readonly amountKopecks: number;
  readonly requestId: string;
  readonly reason: string;
}

/** Возврат по платежу: ≤ amount − уже возвращено (succeeded). */
export async function refundPayment(
  db: Database,
  params: RefundPaymentParams,
): Promise<RefundDto> {
  const payment = await getPaymentRow(db, params.companyId, params.paymentId);

  if (payment === undefined) {
    throw new NotFoundError('Платёж не найден');
  }

  if (payment.status !== 'succeeded') {
    throw invalidTransition(`Возврат возможен только по succeeded-платежу, текущий «${payment.status}»`);
  }

  const existing = await findRefundByRequest(db, params.companyId, params.requestId);

  if (existing !== undefined) {
    if (existing.paymentId !== params.paymentId || existing.amountKopecks !== params.amountKopecks) {
      throw requestIdConflict('requestId уже использован для другого состава возврата');
    }

    return toRefundDto(existing);
  }

  const manual = isManualPaymentMethod(payment.method);

  try {
    const inserted = await db.transaction(async (tx) => {
      /**
       * Блокируем платёж до конца транзакции: два параллельных возврата
       * не должны прочитать одинаковый остаток и вместе превысить оплату.
       */
      const lockedRows = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.id, payment.id), eq(payments.companyId, params.companyId)))
        .limit(1)
        .for('update');
      const lockedPayment = lockedRows[0];

      if (lockedPayment === undefined) {
        throw new NotFoundError('Платёж не найден');
      }

      if (lockedPayment.status !== 'succeeded') {
        throw invalidTransition(
          `Возврат возможен только по succeeded-платежу, текущий «${lockedPayment.status}»`,
        );
      }

      const alreadyRefunded = await sumSucceededRefundsForPayment(
        tx as unknown as Database,
        params.companyId,
        lockedPayment.id,
      );
      const refundable = lockedPayment.amountKopecks - alreadyRefunded;

      if (params.amountKopecks > refundable) {
        throw new AppError(
          'REFUND_EXCEEDS_PAID',
          `Нельзя вернуть ${params.amountKopecks}: доступно к возврату ${refundable}`,
          409,
        );
      }

      const rows = await tx
        .insert(refunds)
        .values({
          companyId: params.companyId,
          orderId: payment.orderId,
          paymentId: payment.id,
          requestId: params.requestId,
          method: payment.method,
          amountKopecks: params.amountKopecks,
          status: manual ? 'succeeded' : 'pending',
          reason: params.reason,
          createdBy: params.userId,
        })
        .returning();
      const refund = rows[0];

      if (refund === undefined) {
        throw new Error('Не удалось создать возврат');
      }

      if (manual) {
        await tx.insert(financialEntries).values({
          companyId: params.companyId,
          kind: 'refund',
          categoryId: null,
          account: PAYMENT_METHOD_ACCOUNT[payment.method as PaymentMethod],
          amountKopecks: params.amountKopecks,
          occurredAt: todayDemoCity(),
          comment: `Возврат по платежу ${payment.id}: ${params.reason}`,
          source: 'refund',
          orderId: payment.orderId,
          paymentId: payment.id,
          refundId: refund.id,
          reversalOfId: null,
          createdBy: params.userId,
        });
        try {
          const { preview } = await buildRefundFiscalPreview(tx as unknown as Database, {
            companyId: params.companyId,
            request: {
              orderId: payment.orderId,
              refundId: refund.id,
              print: true,
            },
          });
          const status = preview.canSend ? 'pending' : 'blocked_external';
          await tx.insert(fiscalReceipts).values({
            companyId: params.companyId,
            paymentId: null,
            refundId: refund.id,
            provider: 'comitet',
            kind: 'refund',
            amountKopecks: params.amountKopecks,
            status,
            purpose: preview.purpose,
            preview: { ...(preview as unknown as Record<string, unknown>), orderId: payment.orderId },
            previewHash: preview.previewHash,
            requestId: params.requestId,
            errorCode: preview.canSend ? null : 'FISCAL_PREVIEW_ISSUES',
            errorMessage: preview.canSend ? null : preview.issues.join('; ').slice(0, 2_000),
          });
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
          await tx.insert(fiscalReceipts).values({
            companyId: params.companyId,
            paymentId: null,
            refundId: refund.id,
            provider: 'comitet',
            kind: 'refund',
            amountKopecks: params.amountKopecks,
            status: 'blocked_external',
            fiscalDocNo: null,
            requestId: params.requestId,
            errorCode: error.code === 'FISCAL_NOT_CONFIGURED' ? 'not_configured' : error.code,
            errorMessage: error.message.slice(0, 2_000),
          });
        }
        await tryAssessRefundFeeTx(tx, {
          companyId: params.companyId,
          refundId: refund.id,
          paymentId: payment.id,
          method: payment.method as PaymentMethod,
          grossKopecks: params.amountKopecks,
          occurredAt: new Date(),
        });
      } else {
        await tx.insert(terminalCommands).values({
          companyId: params.companyId,
          paymentId: null,
          refundId: refund.id,
          provider: 'alfa',
          kind: 'refund',
          amountKopecks: params.amountKopecks,
          status: 'blocked_external',
          providerRef: null,
          errorCode: 'not_configured',
          errorMessage: 'Терминальный адаптер не сконфигурирован: нет ключей Альфа-Банка.',
        });
      }

      return refund;
    });

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: manual ? 'refund.succeeded' : 'refund.blocked',
      entity: 'refund',
      entityId: inserted.id,
      metadata: {
        orderId: payment.orderId,
        paymentId: payment.id,
        amountKopecks: params.amountKopecks,
      },
    });

    return toRefundDto(inserted);
  } catch (error) {
    if (isUniqueViolation(error)) {
      const raced = await findRefundByRequest(db, params.companyId, params.requestId);

      if (raced !== undefined) {
        return toRefundDto(raced);
      }
    }

    throw error;
  }
}

/** Отмена только pending-платежа (успешный возвращается через refund). */
export async function cancelPayment(
  db: Database,
  params: { readonly companyId: string; readonly userId: string; readonly paymentId: string },
): Promise<PaymentDto> {
  const payment = await getPaymentRow(db, params.companyId, params.paymentId);

  if (payment === undefined) {
    throw new NotFoundError('Платёж не найден');
  }

  if (payment.status !== 'pending') {
    throw invalidTransition(`Отменить можно только pending-платёж, текущий «${payment.status}»`);
  }

  const rows = await db
    .update(payments)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(and(eq(payments.id, payment.id), eq(payments.companyId, params.companyId)))
    .returning();
  const updated = rows[0];

  if (updated === undefined) {
    throw new NotFoundError('Платёж не найден');
  }

  await db
    .update(terminalCommands)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(and(eq(terminalCommands.paymentId, payment.id), eq(terminalCommands.companyId, params.companyId)));

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'payment.cancelled',
    entity: 'payment',
    entityId: payment.id,
    metadata: { orderId: payment.orderId },
  });

  return toPaymentDto(updated);
}

/** Проверка, что сумма исключительно целая и положительная. */
export function assertPositiveKopecks(value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new ValidationError('Сумма должна быть положительным целым числом копеек');
  }
}

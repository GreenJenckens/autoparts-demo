import { AppError } from '@autopartsdemo/core';
import type { Database, TerminalCommand } from '@autopartsdemo/db';
import {
  fiscalReceipts,
  fiscalSettings,
  financialEntries,
  payments,
  refunds,
  terminalCommands,
} from '@autopartsdemo/db';
import { and, eq, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../lib/db.js';
import { todayDemoCity } from '../lib/local-date.js';
import type { PaymentMethod } from '@autopartsdemo/db';
import { buildFiscalPreview, buildRefundFiscalPreview } from './fiscal-settings.js';
import { hasSecret } from './integration-secrets.js';
import { tryAssessPaymentFeeTx, tryAssessRefundFeeTx } from './finance-fees/index.js';

export type TerminalTransaction = Parameters<
  Parameters<Database['transaction']>[0]
>[0];

export interface TerminalMoneyResult {
  readonly paymentId: string | null;
  readonly refundId: string | null;
  readonly fiscalState: string | null;
  readonly paymentCreated: boolean;
  readonly refundCreated: boolean;
}

const FISCAL_KIND = 'fiscal';
const FISCAL_INTEGRATION_ID = 'komtet';

function paymentMethodForCommand(command: TerminalCommand): 'terminal_card' | 'sbp' {
  return command.protocolKind === 'purchase_sbp' ? 'sbp' : 'terminal_card';
}

async function fiscalConfigured(tx: TerminalTransaction, companyId: string): Promise<boolean> {
  const rows = await tx
    .select({
      enabled: fiscalSettings.enabled,
      paymentAddress: fiscalSettings.paymentAddress,
      companyInn: fiscalSettings.companyInn,
      sno: fiscalSettings.sno,
      defaultVat: fiscalSettings.defaultVat,
    })
    .from(fiscalSettings)
    .where(eq(fiscalSettings.companyId, companyId))
    .limit(1);
  const row = rows[0];

  if (
    row === undefined ||
    !row.enabled ||
    row.paymentAddress === null ||
    row.companyInn === null ||
    row.sno === null ||
    row.defaultVat === null
  ) {
    return false;
  }

  return hasSecret(tx as unknown as Database, companyId, FISCAL_KIND, FISCAL_INTEGRATION_ID);
}

interface FiscalIntentInput {
  readonly companyId: string;
  readonly kind: 'sale' | 'refund';
  readonly amountKopecks: number;
  readonly paymentId: string | null;
  readonly refundId: string | null;
  readonly requestId: string;
  readonly orderId: string;
  readonly now: Date;
}

/**
 * Фискальное намерение терминального факта: без настроек — честный
 * blocked_external, с настройками — pending + preview (отправка — 10B2b/outbox).
 */
async function insertFiscalIntent(
  tx: TerminalTransaction,
  input: FiscalIntentInput,
): Promise<string> {
  const existing = await tx
    .select({ status: fiscalReceipts.status })
    .from(fiscalReceipts)
    .where(
      and(
        eq(fiscalReceipts.companyId, input.companyId),
        eq(fiscalReceipts.requestId, input.requestId),
      ),
    )
    .limit(1);

  if (existing[0] !== undefined) {
    return existing[0].status;
  }

  if (input.kind === 'sale') {
    try {
      const { preview } = await buildFiscalPreview(tx as unknown as Database, {
        companyId: input.companyId,
        request: {
          orderId: input.orderId,
          purpose: 'payment',
          paymentMethod: 'full_payment',
          print: true,
        },
      });
      const status = preview.canSend ? 'pending' : 'blocked_external';

      await tx.insert(fiscalReceipts).values({
        companyId: input.companyId,
        paymentId: input.paymentId,
        refundId: null,
        provider: 'comitet',
        kind: 'sale',
        amountKopecks: input.amountKopecks,
        status,
        purpose: 'payment',
        preview: { ...(preview as unknown as Record<string, unknown>), orderId: input.orderId },
        previewHash: preview.previewHash,
        requestId: input.requestId,
        errorCode: preview.canSend ? null : 'FISCAL_PREVIEW_ISSUES',
        errorMessage: preview.canSend ? null : preview.issues.join('; ').slice(0, 2_000),
        updatedAt: input.now,
      });

      return status;
    } catch (error) {
      if (error instanceof AppError && error.code === 'FISCAL_NOT_CONFIGURED') {
        await tx.insert(fiscalReceipts).values({
          companyId: input.companyId,
          paymentId: input.paymentId,
          refundId: null,
          provider: 'comitet',
          kind: 'sale',
          amountKopecks: input.amountKopecks,
          status: 'blocked_external',
          purpose: 'payment',
          requestId: input.requestId,
          errorCode: 'not_configured',
          errorMessage: 'Фискальный контур не настроен: чек не сформирован',
          updatedAt: input.now,
        });

        return 'blocked_external';
      }

      throw error;
    }
  }

  // Возврат прихода возможен только от подтверждённой sale-квитанции; preview
  // строится из её позиций/НДС/способа, а не из текущих настроек/заказа.
  try {
    if (input.refundId === null) {
      throw new AppError('FISCAL_REFUND_NOT_FOUND', 'У фискального возврата нет refundId', 409);
    }
    const { preview } = await buildRefundFiscalPreview(tx as unknown as Database, {
      companyId: input.companyId,
      request: {
        orderId: input.orderId,
        refundId: input.refundId,
        print: true,
      },
    });
    const status = preview.canSend ? 'pending' : 'blocked_external';
    await tx.insert(fiscalReceipts).values({
      companyId: input.companyId,
      paymentId: input.paymentId,
      refundId: input.refundId,
      provider: 'comitet',
      kind: 'refund',
      amountKopecks: input.amountKopecks,
      status,
      purpose: preview.purpose,
      preview: { ...(preview as unknown as Record<string, unknown>), orderId: input.orderId },
      previewHash: preview.previewHash,
      requestId: input.requestId,
      errorCode: preview.canSend ? null : 'FISCAL_PREVIEW_ISSUES',
      errorMessage: preview.canSend ? null : preview.issues.join('; ').slice(0, 2_000),
      updatedAt: input.now,
    });

    return status;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const code = error.code === 'FISCAL_NOT_CONFIGURED' ? 'not_configured' : error.code;
    const status = 'blocked_external';
    await tx.insert(fiscalReceipts).values({
      companyId: input.companyId,
      paymentId: input.paymentId,
      refundId: input.refundId,
      provider: 'comitet',
      kind: 'refund',
      amountKopecks: input.amountKopecks,
      status,
      purpose: 'payment',
      requestId: input.requestId,
      errorCode: code,
      errorMessage: error.message.slice(0, 2_000),
      updatedAt: input.now,
    });

    return status;
  }
}

async function sumSucceededRefunds(
  tx: TerminalTransaction,
  companyId: string,
  paymentId: string,
): Promise<number> {
  const rows = await tx
    .select({ total: sql<number>`coalesce(sum(${refunds.amountKopecks}), 0)::int` })
    .from(refunds)
    .where(
      and(
        eq(refunds.companyId, companyId),
        eq(refunds.paymentId, paymentId),
        eq(refunds.status, 'succeeded'),
      ),
    );

  return rows[0]?.total ?? 0;
}

async function insertFinancialEntry(
  tx: TerminalTransaction,
  input: {
    readonly companyId: string;
    readonly kind: 'income' | 'refund';
    readonly amountKopecks: number;
    readonly orderId: string;
    readonly paymentId: string;
    readonly refundId: string | null;
    readonly createdBy: string;
    readonly comment: string;
    readonly source: 'payment' | 'refund';
  },
): Promise<void> {
  try {
    await tx.insert(financialEntries).values({
      companyId: input.companyId,
      kind: input.kind,
      categoryId: null,
      account: 'terminal',
      amountKopecks: input.amountKopecks,
      occurredAt: todayDemoCity(),
      comment: input.comment,
      source: input.source,
      orderId: input.orderId,
      paymentId: input.paymentId,
      refundId: input.refundId,
      reversalOfId: null,
      createdBy: input.createdBy,
    });
  } catch (error) {
    // partial unique(company, kind, source, payment/refund) — повтор не дублирует проводку.
    if (!isUniqueViolation(error)) {
      throw error;
    }
  }
}

export interface ApprovedMoneyInput {
  readonly companyId: string;
  readonly command: TerminalCommand;
  /** Кто инициировал денежный факт (агентский результат или ручное решение owner). */
  readonly actorUserId: string | null;
  readonly manual: boolean;
}

/**
 * Денежные side effects подтверждённого терминального факта (10C2).
 * Вызывается ВНУТРИ транзакции вместе с обновлением команды:
 * - purchase_card/sbp: payment succeeded + income (account=terminal) + fiscal sale intent;
 * - refund: refund succeeded (≤ оплачено − возвращено) + refund entry + fiscal refund intent.
 * Идемпотентность: unique(company, request_id) платежей/возвратов и fiscal request_id.
 */
export async function applyApprovedTerminalMoney(
  tx: TerminalTransaction,
  input: ApprovedMoneyInput,
): Promise<TerminalMoneyResult> {
  const { command } = input;
  const authorUserId = input.actorUserId ?? command.createdBy;

  if (authorUserId === null) {
    throw new AppError(
      'COMMAND_NO_AUTHOR',
      'У команды нет автора: денежный факт не может быть создан',
      409,
    );
  }

  if (command.requestId === null || command.orderId === null) {
    throw new AppError(
      'COMMAND_INCOMPLETE',
      'У команды нет requestId/orderId: денежный факт не может быть создан',
      409,
    );
  }

  const now = new Date();

  if (command.protocolKind === 'refund') {
    if (command.sourceCommandId === null) {
      throw new AppError('REFUND_SOURCE_INVALID', 'У возврата нет исходной команды', 409);
    }

    const sourceRows = await tx
      .select()
      .from(terminalCommands)
      .where(eq(terminalCommands.id, command.sourceCommandId))
      .limit(1);
    const source = sourceRows[0];

    if (
      source === undefined ||
      source.companyId !== input.companyId ||
      source.paymentId === null ||
      source.agentState !== 'approved'
    ) {
      throw new AppError(
        'REFUND_SOURCE_INVALID',
        'Возврат возможен только из подтверждённой терминальной оплаты',
        409,
      );
    }

    const paymentRows = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.id, source.paymentId), eq(payments.companyId, input.companyId)))
      .limit(1);
    const sourcePayment = paymentRows[0];

    if (sourcePayment === undefined) {
      throw new AppError('REFUND_SOURCE_INVALID', 'Исходный платёж не найден', 409);
    }

    const alreadyRefunded = await sumSucceededRefunds(tx, input.companyId, sourcePayment.id);
    const refundable = sourcePayment.amountKopecks - alreadyRefunded;

    if (command.amountKopecks > refundable) {
      throw new AppError(
        'REFUND_EXCEEDS_PAID',
        `Нельзя вернуть ${command.amountKopecks}: доступно к возврату ${refundable}`,
        409,
      );
    }

    const existingRows = await tx
      .select({ id: refunds.id })
      .from(refunds)
      .where(
        and(
          eq(refunds.companyId, input.companyId),
          eq(refunds.requestId, command.requestId),
        ),
      )
      .limit(1);

    if (existingRows[0] !== undefined) {
      const fiscalState = await insertFiscalIntent(tx, {
        companyId: input.companyId,
        kind: 'refund',
        amountKopecks: command.amountKopecks,
        paymentId: sourcePayment.id,
        refundId: existingRows[0].id,
        requestId: command.requestId,
        orderId: command.orderId,
        now,
      });
      await tryAssessRefundFeeTx(tx, {
        companyId: input.companyId,
        refundId: existingRows[0].id,
        paymentId: sourcePayment.id,
        method: sourcePayment.method as PaymentMethod,
        grossKopecks: command.amountKopecks,
        occurredAt: now,
      });

      return {
        paymentId: sourcePayment.id,
        refundId: existingRows[0].id,
        fiscalState,
        paymentCreated: false,
        refundCreated: false,
      };
    }

    const refundRows = await tx
      .insert(refunds)
      .values({
        companyId: input.companyId,
        orderId: command.orderId,
        paymentId: sourcePayment.id,
        requestId: command.requestId,
        method: sourcePayment.method,
        amountKopecks: command.amountKopecks,
        status: 'succeeded',
        reason: input.manual
          ? `Ручное подтверждение возврата терминала ${command.id}`
          : `Терминальный возврат ${command.id}`,
        createdBy: authorUserId,
        updatedAt: now,
      })
      .returning();
    const refund = refundRows[0];

    if (refund === undefined) {
      throw new Error('Не удалось создать возврат терминала');
    }

    await insertFinancialEntry(tx, {
      companyId: input.companyId,
      kind: 'refund',
      amountKopecks: command.amountKopecks,
      orderId: command.orderId,
      paymentId: sourcePayment.id,
      refundId: refund.id,
      createdBy: authorUserId,
      comment: `Возврат с терминала: команда ${command.id}`,
      source: 'refund',
    });

    const fiscalState = await insertFiscalIntent(tx, {
      companyId: input.companyId,
      kind: 'refund',
      amountKopecks: command.amountKopecks,
      paymentId: sourcePayment.id,
      refundId: refund.id,
      requestId: command.requestId,
      orderId: command.orderId,
      now,
    });
    await tryAssessRefundFeeTx(tx, {
      companyId: input.companyId,
      refundId: refund.id,
      paymentId: sourcePayment.id,
      method: sourcePayment.method as PaymentMethod,
      grossKopecks: command.amountKopecks,
      occurredAt: now,
    });

    return {
      paymentId: sourcePayment.id,
      refundId: refund.id,
      fiscalState,
      paymentCreated: false,
      refundCreated: true,
    };
  }

  const existingRows = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(eq(payments.companyId, input.companyId), eq(payments.requestId, command.requestId)),
    )
    .limit(1);

  if (existingRows[0] !== undefined) {
    const fiscalState = await insertFiscalIntent(tx, {
      companyId: input.companyId,
      kind: 'sale',
      amountKopecks: command.amountKopecks,
      paymentId: existingRows[0].id,
      refundId: null,
      requestId: command.requestId,
      orderId: command.orderId,
      now,
    });
    await tryAssessPaymentFeeTx(tx, {
      companyId: input.companyId,
      paymentId: existingRows[0].id,
      method: paymentMethodForCommand(command),
      grossKopecks: command.amountKopecks,
      occurredAt: now,
    });

    return {
      paymentId: existingRows[0].id,
      refundId: null,
      fiscalState,
      paymentCreated: false,
      refundCreated: false,
    };
  }

  const paymentRows = await tx
    .insert(payments)
    .values({
      companyId: input.companyId,
      orderId: command.orderId,
      requestId: command.requestId,
      method: paymentMethodForCommand(command),
      amountKopecks: command.amountKopecks,
      status: 'succeeded',
      paidAt: now,
      comment: input.manual
        ? `Ручное подтверждение оплаты терминала ${command.id}`
        : `Терминальная оплата ${command.id}`,
      createdBy: authorUserId,
      updatedAt: now,
    })
    .returning();
  const payment = paymentRows[0];

  if (payment === undefined) {
    throw new Error('Не удалось создать платёж терминала');
  }

  await insertFinancialEntry(tx, {
    companyId: input.companyId,
    kind: 'income',
    amountKopecks: command.amountKopecks,
    orderId: command.orderId,
    paymentId: payment.id,
    refundId: null,
    createdBy: authorUserId,
    comment: `Оплата терминалом: команда ${command.id}`,
    source: 'payment',
  });

  const fiscalState = await insertFiscalIntent(tx, {
    companyId: input.companyId,
    kind: 'sale',
    amountKopecks: command.amountKopecks,
    paymentId: payment.id,
    refundId: null,
    requestId: command.requestId,
    orderId: command.orderId,
    now,
  });
  await tryAssessPaymentFeeTx(tx, {
    companyId: input.companyId,
    paymentId: payment.id,
    method: paymentMethodForCommand(command),
    grossKopecks: command.amountKopecks,
    occurredAt: now,
  });

  return {
    paymentId: payment.id,
    refundId: null,
    fiscalState,
    paymentCreated: true,
    refundCreated: false,
  };
}

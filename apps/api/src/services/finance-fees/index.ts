import { AppError, ConflictError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Database, PaymentMethod } from '@autopartsdemo/db';
import {
  financeFeeAssessments,
  financeFeeSettings,
  financialEntries,
  orders,
  payments,
  refunds,
} from '@autopartsdemo/db';
import { and, asc, desc, eq, gte, isNotNull, isNull, lt, ne, notExists, or, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../../lib/db.js';
import { todayDemoCity } from '../../lib/local-date.js';
import { writeAudit } from '../audit.js';
import {
  assertFeeDate,
  calculateFinanceFee,
  calculateRefundFee,
  defaultFinanceFeeSettings,
  feeMinor,
  feeMoney,
  normalizeFinanceFeeSettings,
  demoCityDate,
  tariffEffectiveAt,
  type FinanceFeeDefinition,
  type FinanceFeeTariff,
} from './domain.js';

export type DbTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const MAX_BACKFILL = 5_000;

export interface FinanceFeeSettingsDto extends FinanceFeeDefinition {
  readonly revision: number;
  readonly updatedAt: string | null;
}

type SettingsRow = typeof financeFeeSettings.$inferSelect;
type AssessmentRow = typeof financeFeeAssessments.$inferSelect;

function toSettingsDto(row: SettingsRow | undefined): FinanceFeeSettingsDto {
  if (row === undefined) {
    return { ...defaultFinanceFeeSettings(), revision: 0, updatedAt: null };
  }

  return {
    ...normalizeFinanceFeeSettings(row.definition),
    revision: row.revision,
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function loadSettingsRow(
  db: Database,
  companyId: string,
): Promise<SettingsRow | undefined> {
  const rows = await db
    .select()
    .from(financeFeeSettings)
    .where(eq(financeFeeSettings.companyId, companyId))
    .limit(1);

  return rows[0];
}

export async function getFinanceFeeSettings(
  db: Database,
  companyId: string,
): Promise<FinanceFeeSettingsDto> {
  return toSettingsDto(await loadSettingsRow(db, companyId));
}

export async function saveFinanceFeeSettings(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly revision: number;
    readonly draft: unknown;
  },
): Promise<FinanceFeeSettingsDto> {
  let definition;
  try {
    definition = normalizeFinanceFeeSettings(params.draft);
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Проверьте настройки комиссий');
  }
  const current = await loadSettingsRow(db, params.companyId);
  const revision = current?.revision ?? 0;

  if (revision !== params.revision) {
    throw new AppError(
      'VERSION_CONFLICT',
      `Тарифы изменились: ожидается revision ${revision}, передана ${params.revision}`,
      409,
    );
  }

  try {
    if (current === undefined) {
      const rows = await db
        .insert(financeFeeSettings)
        .values({
          companyId: params.companyId,
          revision: 1,
          definition: definition as unknown as Record<string, unknown>,
          updatedAt: new Date(),
        })
        .returning();
      const inserted = rows[0];

      if (inserted === undefined) throw new Error('Не удалось сохранить тарифы комиссий');
      await writeAudit(db, {
        companyId: params.companyId,
        actorUserId: params.userId,
        action: 'finance.fee_settings_saved',
        entity: 'finance_fee_settings',
        entityId: inserted.id,
        metadata: { revision: inserted.revision, effectiveFrom: definition.effectiveFrom },
      });

      return toSettingsDto(inserted);
    }

    const rows = await db
      .update(financeFeeSettings)
      .set({
        revision: current.revision + 1,
        definition: definition as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(financeFeeSettings.id, current.id),
          eq(financeFeeSettings.revision, current.revision),
        ),
      )
      .returning();
    const updated = rows[0];

    if (updated === undefined) {
      throw new AppError('VERSION_CONFLICT', 'Тарифы изменились. Обновите страницу', 409);
    }

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'finance.fee_settings_saved',
      entity: 'finance_fee_settings',
      entityId: updated.id,
      metadata: { revision: updated.revision, effectiveFrom: definition.effectiveFrom },
    });

    return toSettingsDto(updated);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError('VERSION_CONFLICT', 'Тарифы изменены параллельно. Обновите страницу', 409);
    }
    throw error;
  }
}

async function loadEffectiveSettingsTx(
  tx: DbTransaction,
  companyId: string,
): Promise<FinanceFeeDefinition> {
  const query = tx as unknown as Database;
  const rows = await query
    .select()
    .from(financeFeeSettings)
    .where(eq(financeFeeSettings.companyId, companyId))
    .limit(1);

  return rows[0] === undefined
    ? defaultFinanceFeeSettings()
    : normalizeFinanceFeeSettings(rows[0].definition);
}

/** Оценка комиссии платежа в транзакции денежной операции (idempotent). */
export async function assessPaymentFeeTx(
  tx: DbTransaction,
  input: {
    readonly companyId: string;
    readonly paymentId: string;
    readonly method: PaymentMethod;
    readonly grossKopecks: number;
    readonly occurredAt: Date;
  },
): Promise<boolean> {
  const query = tx as unknown as Database;
  const settings = await loadEffectiveSettingsTx(tx, input.companyId);
  const tariff = settings.tariffs[input.method];
  const eligible = tariffEffectiveAt(input.occurredAt, settings.effectiveFrom);
  const estimate = eligible ? calculateFinanceFee(BigInt(input.grossKopecks), tariff) : null;
  const snapshot =
    estimate === null
      ? null
      : {
          tariff,
          settingsRevision: null,
          effectiveFrom: settings.effectiveFrom,
        };
  const rows = await query
    .insert(financeFeeAssessments)
    .values({
      companyId: input.companyId,
      paymentId: input.paymentId,
      method: input.method,
      grossKopecks: input.grossKopecks,
      tariffSnapshot: snapshot as Record<string, unknown> | null,
      estimatedKopecks: estimate === null ? null : Number(estimate),
      occurredAt: input.occurredAt,
    })
    .onConflictDoNothing()
    .returning({ id: financeFeeAssessments.id });

  return rows.length > 0;
}

async function sumSucceededRefundsTx(
  tx: DbTransaction,
  companyId: string,
  paymentId: string,
  excludeRefundId: string,
): Promise<bigint> {
  const query = tx as unknown as Database;
  const rows = await query
    .select({ total: sql<string>`coalesce(sum(${refunds.amountKopecks}), 0)::text` })
    .from(refunds)
    .where(
      and(
        eq(refunds.companyId, companyId),
        eq(refunds.paymentId, paymentId),
        eq(refunds.status, 'succeeded'),
        ne(refunds.id, excludeRefundId),
      ),
    );

  return BigInt(rows[0]?.total ?? '0');
}

/** Оценка комиссии возврата: использует immutable-снимок тарифа исходного платежа. */
export async function assessRefundFeeTx(
  tx: DbTransaction,
  input: {
    readonly companyId: string;
    readonly refundId: string;
    readonly paymentId: string;
    readonly method: PaymentMethod;
    readonly grossKopecks: number;
    readonly occurredAt: Date;
  },
): Promise<boolean> {
  const query = tx as unknown as Database;
  const originalRows = await query
    .select()
    .from(financeFeeAssessments)
    .where(
      and(
        eq(financeFeeAssessments.companyId, input.companyId),
        eq(financeFeeAssessments.paymentId, input.paymentId),
      ),
    )
    .limit(1);
  const original = originalRows[0];
  let estimate: bigint | null = null;
  let snapshot: Record<string, unknown> | null = null;

  if (original?.tariffSnapshot !== null && original?.tariffSnapshot !== undefined) {
    const originalSnapshot = original.tariffSnapshot as {
      tariff?: FinanceFeeTariff;
      settingsRevision?: number | null;
      effectiveFrom?: string;
    };
    const tariff = originalSnapshot.tariff;

    if (tariff !== undefined) {
      const alreadyRefunded = await sumSucceededRefundsTx(
        tx,
        input.companyId,
        input.paymentId,
        input.refundId,
      );
      const signed = calculateRefundFee(
        original.estimatedKopecks === null ? null : BigInt(original.estimatedKopecks),
        BigInt(original.grossKopecks),
        alreadyRefunded,
        BigInt(input.grossKopecks),
        tariff,
      );

      if (signed !== null) {
        // DB 10J1 хранит неотрицательные суммы; отрицательный rebate (банк возвращает комиссию)
        // фиксируется в снимке, чтобы не потерять факт.
        estimate = signed < BigInt(0) ? BigInt(0) : signed;
        snapshot = {
          ...originalSnapshot,
          refundFeeSignedKopecks: signed.toString(),
          refundFeeClamped: signed < BigInt(0),
        };
      } else {
        snapshot = originalSnapshot;
      }
    }
  }

  const rows = await query
    .insert(financeFeeAssessments)
    .values({
      companyId: input.companyId,
      refundId: input.refundId,
      method: input.method,
      grossKopecks: input.grossKopecks,
      tariffSnapshot: snapshot,
      estimatedKopecks: estimate === null ? null : Number(estimate),
      occurredAt: input.occurredAt,
    })
    .onConflictDoNothing()
    .returning({ id: financeFeeAssessments.id });

  return rows.length > 0;
}

/** Ошибка оценки не должна блокировать денежную операцию: backfill повторит. */
export async function tryAssessPaymentFeeTx(
  tx: DbTransaction,
  input: Parameters<typeof assessPaymentFeeTx>[1],
): Promise<void> {
  try {
    await assessPaymentFeeTx(tx, input);
  } catch {
    /* fee estimate is not a money fact; backfill/reconciliation remains available */
  }
}

export async function tryAssessRefundFeeTx(
  tx: DbTransaction,
  input: Parameters<typeof assessRefundFeeTx>[1],
): Promise<void> {
  try {
    await assessRefundFeeTx(tx, input);
  } catch {
    /* fee estimate is not a money fact; backfill/reconciliation remains available */
  }
}

export interface BackfillResult {
  readonly paymentsScanned: number;
  readonly refundsScanned: number;
  readonly created: number;
  readonly skipped: number;
}

export async function backfillFinanceFees(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly from: string;
    readonly to: string;
    readonly limit?: number;
  },
): Promise<BackfillResult> {
  let from: string;
  let to: string;
  try {
    from = assertFeeDate(params.from, 'Начало периода');
    to = assertFeeDate(params.to, 'Конец периода');
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Проверьте период');
  }

  if (to < from) throw new ValidationError('Конец периода должен быть не раньше начала');
  const limit = Math.min(MAX_BACKFILL, Math.max(1, params.limit ?? MAX_BACKFILL));
  const start = new Date(`${from}T00:00:00+06:00`);
  const endExclusive = new Date(`${to}T00:00:00+06:00`);
  endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);

  const paymentRows = await db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.companyId, params.companyId),
        eq(payments.status, 'succeeded'),
        gte(payments.createdAt, start),
        lt(payments.createdAt, endExclusive),
        notExists(
          db
            .select({ id: financeFeeAssessments.id })
            .from(financeFeeAssessments)
            .where(
              and(
                eq(financeFeeAssessments.companyId, payments.companyId),
                eq(financeFeeAssessments.paymentId, payments.id),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(payments.createdAt), asc(payments.id))
    .limit(limit);
  const refundRows = await db
    .select()
    .from(refunds)
    .where(
      and(
        eq(refunds.companyId, params.companyId),
        eq(refunds.status, 'succeeded'),
        gte(refunds.createdAt, start),
        lt(refunds.createdAt, endExclusive),
        notExists(
          db
            .select({ id: financeFeeAssessments.id })
            .from(financeFeeAssessments)
            .where(
              and(
                eq(financeFeeAssessments.companyId, refunds.companyId),
                eq(financeFeeAssessments.refundId, refunds.id),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(refunds.createdAt), asc(refunds.id))
    .limit(limit);
  let created = 0;

  await db.transaction(async (tx) => {
    for (const payment of paymentRows) {
      const inserted = await assessPaymentFeeTx(tx, {
        companyId: params.companyId,
        paymentId: payment.id,
        method: payment.method as PaymentMethod,
        grossKopecks: payment.amountKopecks,
        occurredAt: payment.paidAt ?? payment.createdAt,
      });
      if (inserted) created += 1;
    }
    for (const refund of refundRows) {
      const inserted = await assessRefundFeeTx(tx, {
        companyId: params.companyId,
        refundId: refund.id,
        paymentId: refund.paymentId,
        method: refund.method as PaymentMethod,
        grossKopecks: refund.amountKopecks,
        occurredAt: refund.createdAt,
      });
      if (inserted) created += 1;
    }
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'finance.fees_backfilled',
    entity: 'finance_fee_assessment',
    entityId: null,
    metadata: {
      from,
      to,
      paymentsScanned: paymentRows.length,
      refundsScanned: refundRows.length,
      created,
    },
  });

  return {
    paymentsScanned: paymentRows.length,
    refundsScanned: refundRows.length,
    created,
    skipped: Math.max(0, paymentRows.length + refundRows.length - created),
  };
}

function expenseAccountFor(method: PaymentMethod): string {
  if (method === 'cash') return 'cash';
  if (method === 'bank_transfer') return 'bank';
  if (method === 'terminal_card') return 'terminal';
  return 'online';
}

export interface FinanceFeeAssessmentDto {
  readonly id: string;
  readonly kind: 'payment' | 'refund';
  readonly method: string;
  readonly gross: string;
  readonly estimated: string | null;
  readonly confirmed: string | null;
  readonly used: string | null;
  readonly status: 'unknown' | 'estimated' | 'confirmed';
  readonly occurredAt: string;
  readonly confirmedAt: string | null;
  readonly orderId: string | null;
  readonly orderNumber: number | null;
  readonly paymentId: string | null;
  readonly refundId: string | null;
  readonly version: number;
  readonly linkedExpenseId: string | null;
  readonly reason: string | null;
  readonly tariff: FinanceFeeTariff | null;
}

function toAssessmentDto(
  row: AssessmentRow,
  order: { readonly orderId: string | null; readonly orderNumber: number | null } | null,
  tariff: FinanceFeeTariff | null,
): FinanceFeeAssessmentDto {
  const confirmed = row.confirmedKopecks === null ? null : feeMoney(row.confirmedKopecks);
  const estimated = row.estimatedKopecks === null ? null : feeMoney(row.estimatedKopecks);
  const used = confirmed ?? estimated;

  return {
    id: row.id,
    kind: row.paymentId !== null ? 'payment' : 'refund',
    method: row.method,
    gross: feeMoney(row.grossKopecks),
    estimated,
    confirmed,
    used,
    status: confirmed !== null ? 'confirmed' : estimated !== null ? 'estimated' : 'unknown',
    occurredAt: row.occurredAt.toISOString(),
    confirmedAt: row.confirmedAt === null ? null : row.confirmedAt.toISOString(),
    orderId: order?.orderId ?? null,
    orderNumber: order?.orderNumber ?? null,
    paymentId: row.paymentId,
    refundId: row.refundId,
    version: row.version,
    linkedExpenseId: row.linkedExpenseId,
    reason: row.reason,
    tariff,
  };
}

export async function confirmFinanceFee(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly assessmentId: string;
    readonly version: number;
    readonly amountRub: string;
    readonly occurredAt?: string | null;
    readonly reason: string;
  },
): Promise<FinanceFeeAssessmentDto> {
  let amountKopecks: bigint;
  try {
    amountKopecks = feeMinor(params.amountRub);
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Проверьте сумму комиссии');
  }
  if (amountKopecks <= BigInt(0)) throw new ValidationError('Сумма подтверждённой комиссии должна быть больше нуля');
  if (amountKopecks > BigInt(Number.MAX_SAFE_INTEGER)) throw new ValidationError('Сумма комиссии слишком велика');
  const reason = params.reason.trim();
  if (reason.length < 2 || reason.length > 500 || /[\u0000-\u001f\u007f]/u.test(reason)) {
    throw new ValidationError('Основание: 2–500 символов без control-символов');
  }
  let occurredDate: string;
  try {
    occurredDate =
      params.occurredAt === undefined || params.occurredAt === null || params.occurredAt.length === 0
        ? todayDemoCity()
        : assertFeeDate(params.occurredAt, 'Дата комиссии');
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Проверьте дату комиссии');
  }

  const rows = await db
    .select()
    .from(financeFeeAssessments)
    .where(
      and(
        eq(financeFeeAssessments.id, params.assessmentId),
        eq(financeFeeAssessments.companyId, params.companyId),
      ),
    )
    .limit(1);
  const assessment = rows[0];

  if (assessment === undefined) throw new NotFoundError('Комиссия не найдена');
  if (assessment.confirmedKopecks !== null) {
    throw new ConflictError('Комиссия уже подтверждена: повторная проводка не создаётся');
  }
  if (assessment.version !== params.version) {
    throw new AppError('VERSION_CONFLICT', 'Комиссия изменилась. Обновите реестр', 409);
  }

  let expenseId: string;

  try {
    expenseId = await db.transaction(async (tx) => {
      const entryRows = await tx
        .insert(financialEntries)
        .values({
          companyId: params.companyId,
          kind: 'expense',
          categoryId: null,
          account: expenseAccountFor(assessment.method as PaymentMethod),
          amountKopecks: Number(amountKopecks),
          occurredAt: occurredDate,
          comment: `Комиссия эквайринга: ${reason}`.slice(0, 500),
          source: 'manual',
          orderId: null,
          paymentId: assessment.paymentId,
          refundId: assessment.refundId,
          reversalOfId: null,
          createdBy: params.userId,
        })
        .returning({ id: financialEntries.id });
      const entry = entryRows[0];

      if (entry === undefined) throw new Error('Не удалось создать проводку комиссии');

      const updated = await tx
        .update(financeFeeAssessments)
        .set({
          confirmedKopecks: Number(amountKopecks),
          confirmedAt: new Date(),
          linkedExpenseId: entry.id,
          reason,
          version: assessment.version + 1,
        })
        .where(
          and(
            eq(financeFeeAssessments.id, assessment.id),
            eq(financeFeeAssessments.companyId, params.companyId),
            eq(financeFeeAssessments.version, params.version),
            isNull(financeFeeAssessments.confirmedKopecks),
          ),
        )
        .returning({ id: financeFeeAssessments.id });

      if (updated.length === 0) {
        throw new AppError('VERSION_CONFLICT', 'Комиссия изменилась. Обновите реестр', 409);
      }

      return entry.id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('Эта проводка уже связана с другой комиссией');
    }
    throw error;
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'finance.fee_confirmed',
    entity: 'finance_fee_assessment',
    entityId: assessment.id,
    metadata: { assessmentId: assessment.id, expenseId },
  });

  const updatedRows = await db
    .select()
    .from(financeFeeAssessments)
    .where(eq(financeFeeAssessments.id, assessment.id))
    .limit(1);
  const updated = updatedRows[0];

  if (updated === undefined) throw new NotFoundError('Комиссия не найдена');

  return toAssessmentDto(updated, await loadOrderContext(db, updated), extractTariff(updated));
}

async function loadOrderContext(
  db: Database,
  assessment: AssessmentRow,
): Promise<{ orderId: string | null; orderNumber: number | null } | null> {
  const orderId = sql<string | null>`coalesce(${payments.orderId}, ${refunds.orderId})`;
  const rows = await db
    .select({ orderId, number: orders.number })
    .from(financeFeeAssessments)
    .leftJoin(payments, eq(payments.id, financeFeeAssessments.paymentId))
    .leftJoin(refunds, eq(refunds.id, financeFeeAssessments.refundId))
    .leftJoin(orders, eq(orders.id, orderId))
    .where(eq(financeFeeAssessments.id, assessment.id))
    .limit(1);
  const row = rows[0];

  return row === undefined ? null : { orderId: row.orderId, orderNumber: row.number };
}

function extractTariff(row: AssessmentRow): FinanceFeeTariff | null {
  const snapshot = row.tariffSnapshot as { tariff?: FinanceFeeTariff } | null;

  return snapshot?.tariff ?? null;
}

export interface FinanceFeeListResult {
  readonly assessments: readonly FinanceFeeAssessmentDto[];
  readonly total: number;
  readonly page: number;
  readonly totalPages: number;
  readonly unknownCount: number;
  readonly totals: {
    readonly estimated: string;
    readonly confirmed: string;
    readonly used: string;
  };
  readonly summary: readonly {
    readonly method: string;
    readonly count: number;
    readonly estimated: string;
    readonly confirmed: string;
    readonly used: string;
  }[];
}

export interface FinanceFeeListFilter {
  readonly from?: string | null;
  readonly to?: string | null;
  readonly method?: string | null;
  readonly status?: 'unknown' | 'estimated' | 'confirmed' | null;
  readonly page: number;
  readonly limit: number;
}

export async function listFinanceFees(
  db: Database,
  companyId: string,
  filter: FinanceFeeListFilter,
): Promise<FinanceFeeListResult> {
  const conditions = [eq(financeFeeAssessments.companyId, companyId)];

  if (filter.method !== undefined && filter.method !== null) {
    conditions.push(eq(financeFeeAssessments.method, filter.method));
  }
  if (filter.from !== undefined && filter.from !== null && filter.from.length > 0) {
    const from = assertFeeDate(filter.from, 'Начало периода');
    conditions.push(gte(financeFeeAssessments.occurredAt, new Date(`${from}T00:00:00+06:00`)));
  }
  if (filter.to !== undefined && filter.to !== null && filter.to.length > 0) {
    const to = assertFeeDate(filter.to, 'Конец периода');
    const endExclusive = new Date(`${to}T00:00:00+06:00`);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    conditions.push(lt(financeFeeAssessments.occurredAt, endExclusive));
  }
  if (filter.status === 'unknown') {
    conditions.push(isNull(financeFeeAssessments.estimatedKopecks));
    conditions.push(isNull(financeFeeAssessments.confirmedKopecks));
  } else if (filter.status === 'estimated') {
    conditions.push(isNotNull(financeFeeAssessments.estimatedKopecks));
    conditions.push(isNull(financeFeeAssessments.confirmedKopecks));
  } else if (filter.status === 'confirmed') {
    conditions.push(isNotNull(financeFeeAssessments.confirmedKopecks));
  }

  const where = and(...conditions);
  const totalsRows = await db
    .select({
      total: sql<number>`count(*)::int`,
      unknownCount: sql<number>`count(*) filter (where ${financeFeeAssessments.estimatedKopecks} is null and ${financeFeeAssessments.confirmedKopecks} is null)::int`,
      estimatedTotal: sql<string | null>`sum(${financeFeeAssessments.estimatedKopecks})::text`,
      confirmedTotal: sql<string | null>`sum(${financeFeeAssessments.confirmedKopecks})::text`,
      usedTotal: sql<string | null>`sum(coalesce(${financeFeeAssessments.confirmedKopecks}, ${financeFeeAssessments.estimatedKopecks}))::text`,
    })
    .from(financeFeeAssessments)
    .where(where);
  const totals = totalsRows[0];
  const total = totals?.total ?? 0;
  const limit = Math.max(1, Math.min(100, filter.limit));
  const page = Math.max(1, filter.page);
  const orderIdExpr = sql<string | null>`coalesce(${payments.orderId}, ${refunds.orderId})`;
  const rows = await db
    .select({
      assessment: financeFeeAssessments,
      orderId: orderIdExpr,
      orderNumber: orders.number,
    })
    .from(financeFeeAssessments)
    .leftJoin(payments, eq(payments.id, financeFeeAssessments.paymentId))
    .leftJoin(refunds, eq(refunds.id, financeFeeAssessments.refundId))
    .leftJoin(orders, eq(orders.id, orderIdExpr))
    .where(where)
    .orderBy(desc(financeFeeAssessments.occurredAt), asc(financeFeeAssessments.id))
    .limit(limit)
    .offset((page - 1) * limit);

  const summaryRows = await db
    .select({
      method: financeFeeAssessments.method,
      count: sql<number>`count(*)::int`,
      estimated: sql<string | null>`sum(${financeFeeAssessments.estimatedKopecks})::text`,
      confirmed: sql<string | null>`sum(${financeFeeAssessments.confirmedKopecks})::text`,
      used: sql<string | null>`sum(coalesce(${financeFeeAssessments.confirmedKopecks}, ${financeFeeAssessments.estimatedKopecks}))::text`,
    })
    .from(financeFeeAssessments)
    .where(where)
    .groupBy(financeFeeAssessments.method)
    .orderBy(asc(financeFeeAssessments.method));

  return {
    assessments: rows.map((row) =>
      toAssessmentDto(
        row.assessment,
        { orderId: row.orderId, orderNumber: row.orderNumber },
        extractTariff(row.assessment),
      ),
    ),
    total,
    page,
    totalPages: Math.ceil(total / limit),
    unknownCount: totals?.unknownCount ?? 0,
    totals: {
      estimated: feeMoney(BigInt(totals?.estimatedTotal ?? '0')),
      confirmed: feeMoney(BigInt(totals?.confirmedTotal ?? '0')),
      used: feeMoney(BigInt(totals?.usedTotal ?? '0')),
    },
    summary: summaryRows.map((row) => ({
      method: row.method,
      count: row.count,
      estimated: feeMoney(BigInt(row.estimated ?? '0')),
      confirmed: feeMoney(BigInt(row.confirmed ?? '0')),
      used: feeMoney(BigInt(row.used ?? '0')),
    })),
  };
}

export function demoCityNowDate(): string {
  return demoCityDate(new Date());
}

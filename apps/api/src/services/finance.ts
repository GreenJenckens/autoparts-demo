import { ConflictError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Database, FinancialCategory, FinancialEntry } from '@autopartsdemo/db';
import {
  FINANCIAL_ACCOUNTS,
  financialCategories,
  financialEntries,
  type FinancialAccount,
  type FinancialCategoryKind,
  type FinancialEntryKind,
} from '@autopartsdemo/db';
import { and, asc, desc, eq, gte, lte, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../lib/db.js';
import { todayDemoCity } from '../lib/local-date.js';
import { invalidTransition } from '../lib/orders.js';
import { writeAudit } from './audit.js';

export interface FinancialCategoryDto {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly active: boolean;
  readonly createdAt: string;
}

export interface FinancialEntryDto {
  readonly id: string;
  readonly kind: string;
  readonly categoryId: string | null;
  readonly categoryName: string | null;
  readonly account: string;
  readonly amountKopecks: number;
  readonly occurredAt: string;
  readonly comment: string | null;
  readonly source: string;
  readonly orderId: string | null;
  readonly paymentId: string | null;
  readonly refundId: string | null;
  readonly reversalOfId: string | null;
  readonly createdAt: string;
}

export interface FinanceSummaryDto {
  readonly income: number;
  readonly expense: number;
  readonly refunds: number;
  /** income − expense − refunds + сумма сторно (у сторно знак противоположный). */
  readonly net: number;
}

function toCategoryDto(row: FinancialCategory): FinancialCategoryDto {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
  };
}

function toEntryDto(row: FinancialEntry, categoryName: string | null): FinancialEntryDto {
  return {
    id: row.id,
    kind: row.kind,
    categoryId: row.categoryId,
    categoryName,
    account: row.account,
    amountKopecks: row.amountKopecks,
    occurredAt: row.occurredAt,
    comment: row.comment,
    source: row.source,
    orderId: row.orderId,
    paymentId: row.paymentId,
    refundId: row.refundId,
    reversalOfId: row.reversalOfId,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listCategories(
  db: Database,
  companyId: string,
): Promise<FinancialCategoryDto[]> {
  const rows = await db
    .select()
    .from(financialCategories)
    .where(eq(financialCategories.companyId, companyId))
    .orderBy(asc(financialCategories.kind), asc(financialCategories.name));

  return rows.map(toCategoryDto);
}

export async function createCategory(
  db: Database,
  params: {
    readonly companyId: string;
    readonly kind: FinancialCategoryKind;
    readonly name: string;
  },
): Promise<FinancialCategoryDto> {
  const existing = await db
    .select({ id: financialCategories.id })
    .from(financialCategories)
    .where(
      and(
        eq(financialCategories.companyId, params.companyId),
        eq(financialCategories.kind, params.kind),
        sql`lower(${financialCategories.name}) = lower(${params.name})`,
      ),
    )
    .limit(1);

  if (existing.length > 0) {
    throw new ConflictError('Категория с таким названием уже существует');
  }

  try {
    const rows = await db
      .insert(financialCategories)
      .values({ companyId: params.companyId, kind: params.kind, name: params.name })
      .returning();
    const category = rows[0];

    if (category === undefined) {
      throw new Error('Не удалось создать категорию');
    }

    return toCategoryDto(category);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('Категория с таким названием уже существует');
    }

    throw error;
  }
}

export async function updateCategory(
  db: Database,
  params: {
    readonly companyId: string;
    readonly categoryId: string;
    readonly name?: string;
    readonly active?: boolean;
  },
): Promise<FinancialCategoryDto> {
  const rows = await db
    .select()
    .from(financialCategories)
    .where(
      and(
        eq(financialCategories.id, params.categoryId),
        eq(financialCategories.companyId, params.companyId),
      ),
    )
    .limit(1);
  const existing = rows[0];

  if (existing === undefined) {
    throw new NotFoundError('Категория не найдена');
  }

  try {
    const updated = await db
      .update(financialCategories)
      .set({
        name: params.name ?? existing.name,
        active: params.active ?? existing.active,
      })
      .where(eq(financialCategories.id, existing.id))
      .returning();
    const row = updated[0];

    if (row === undefined) {
      throw new NotFoundError('Категория не найдена');
    }

    return toCategoryDto(row);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('Категория с таким названием уже существует');
    }

    throw error;
  }
}

export interface EntriesFilter {
  readonly from?: string;
  readonly to?: string;
  readonly kind?: FinancialEntryKind;
  readonly limit: number;
}

export async function listEntries(
  db: Database,
  companyId: string,
  filter: EntriesFilter,
): Promise<FinancialEntryDto[]> {
  const conditions = [eq(financialEntries.companyId, companyId)];

  if (filter.from !== undefined) {
    conditions.push(gte(financialEntries.occurredAt, filter.from));
  }

  if (filter.to !== undefined) {
    conditions.push(lte(financialEntries.occurredAt, filter.to));
  }

  if (filter.kind !== undefined) {
    conditions.push(eq(financialEntries.kind, filter.kind));
  }

  const rows = await db
    .select({ entry: financialEntries, categoryName: financialCategories.name })
    .from(financialEntries)
    .leftJoin(financialCategories, eq(financialEntries.categoryId, financialCategories.id))
    .where(and(...conditions))
    .orderBy(desc(financialEntries.occurredAt), desc(financialEntries.createdAt))
    .limit(filter.limit);

  return rows.map((row) => toEntryDto(row.entry, row.categoryName));
}

export interface CreateEntryParams {
  readonly companyId: string;
  readonly userId: string;
  readonly kind: 'income' | 'expense';
  readonly categoryId?: string;
  readonly account: FinancialAccount;
  readonly amountKopecks: number;
  readonly occurredAt?: string;
  readonly comment?: string;
}

export async function createEntry(
  db: Database,
  params: CreateEntryParams,
): Promise<FinancialEntryDto> {
  if (!Number.isSafeInteger(params.amountKopecks) || params.amountKopecks <= 0) {
    throw new ValidationError('Сумма должна быть положительным целым числом копеек');
  }

  let categoryName: string | null = null;

  if (params.categoryId !== undefined) {
    const rows = await db
      .select()
      .from(financialCategories)
      .where(
        and(
          eq(financialCategories.id, params.categoryId),
          eq(financialCategories.companyId, params.companyId),
        ),
      )
      .limit(1);
    const category = rows[0];

    if (category === undefined) {
      throw new ValidationError('Категория не найдена');
    }

    if (category.kind !== params.kind) {
      throw new ValidationError('Вид категории не совпадает с видом записи');
    }

    categoryName = category.name;
  }

  const occurredAt = params.occurredAt ?? todayDemoCity();

  try {
    const rows = await db
      .insert(financialEntries)
      .values({
        companyId: params.companyId,
        kind: params.kind,
        categoryId: params.categoryId ?? null,
        account: params.account,
        amountKopecks: params.amountKopecks,
        occurredAt,
        comment: params.comment ?? null,
        source: 'manual',
        orderId: null,
        paymentId: null,
        refundId: null,
        reversalOfId: null,
        createdBy: params.userId,
      })
      .returning();
    const entry = rows[0];

    if (entry === undefined) {
      throw new Error('Не удалось создать финансовую запись');
    }

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'finance.entry_created',
      entity: 'financial_entry',
      entityId: entry.id,
      metadata: {
        kind: entry.kind,
        account: entry.account,
        amountKopecks: entry.amountKopecks,
        occurredAt: entry.occurredAt,
      },
    });

    return toEntryDto(entry, categoryName);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('Автоматическая проводка по этому факту уже существует');
    }

    throw error;
  }
}

/** Сторно: одна обратная запись на исходную; повторное сторно → 409. */
export async function reverseEntry(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly entryId: string;
    readonly reason: string;
  },
): Promise<FinancialEntryDto> {
  const rows = await db
    .select()
    .from(financialEntries)
    .where(
      and(eq(financialEntries.id, params.entryId), eq(financialEntries.companyId, params.companyId)),
    )
    .limit(1);
  const entry = rows[0];

  if (entry === undefined) {
    throw new NotFoundError('Финансовая запись не найдена');
  }

  if (entry.kind === 'reversal') {
    throw invalidTransition('Сторно сторнирующей записи не поддерживается');
  }

  const existing = await db
    .select({ id: financialEntries.id })
    .from(financialEntries)
    .where(
      and(
        eq(financialEntries.companyId, params.companyId),
        eq(financialEntries.reversalOfId, entry.id),
        eq(financialEntries.source, 'reversal'),
      ),
    )
    .limit(1);

  if (existing.length > 0) {
    throw new ConflictError('Сторно по этой записи уже создано');
  }

  try {
    const inserted = await db
      .insert(financialEntries)
      .values({
        companyId: params.companyId,
        kind: 'reversal',
        categoryId: entry.categoryId,
        account: entry.account,
        /**
         * Знак сторно должен обнулять вклад исходной записи в итог:
         * доход вычитается (−amount), расход и возврат прибавляются (+amount).
         */
        amountKopecks:
          entry.kind === 'income' ? -entry.amountKopecks : Math.abs(entry.amountKopecks),
        occurredAt: todayDemoCity(),
        comment: `Сторно: ${params.reason}`,
        source: 'reversal',
        orderId: entry.orderId,
        paymentId: entry.paymentId,
        refundId: entry.refundId,
        reversalOfId: entry.id,
        createdBy: params.userId,
      })
      .returning();
    const reversal = inserted[0];

    if (reversal === undefined) {
      throw new Error('Не удалось создать сторно');
    }

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'finance.entry_reversed',
      entity: 'financial_entry',
      entityId: reversal.id,
      metadata: { reversalOfId: entry.id, amountKopecks: reversal.amountKopecks, reason: params.reason },
    });

    return toEntryDto(reversal, null);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('Сторно по этой записи уже создано');
    }

    throw error;
  }
}

export async function getSummary(
  db: Database,
  companyId: string,
  filter: { readonly from?: string; readonly to?: string },
): Promise<FinanceSummaryDto> {
  const conditions = [eq(financialEntries.companyId, companyId)];

  if (filter.from !== undefined) {
    conditions.push(gte(financialEntries.occurredAt, filter.from));
  }

  if (filter.to !== undefined) {
    conditions.push(lte(financialEntries.occurredAt, filter.to));
  }

  const rows = await db
    .select({
      kind: financialEntries.kind,
      total: sql<number>`coalesce(sum(${financialEntries.amountKopecks}), 0)::bigint`,
    })
    .from(financialEntries)
    .where(and(...conditions))
    .groupBy(financialEntries.kind);

  const totals = new Map(rows.map((row) => [row.kind, Number(row.total)]));
  const income = totals.get('income') ?? 0;
  const expense = totals.get('expense') ?? 0;
  const refunds = totals.get('refund') ?? 0;
  const reversals = totals.get('reversal') ?? 0;

  return {
    income,
    expense,
    refunds,
    net: income - expense - refunds + reversals,
  };
}

/** Справочник счетов для валидации маршрутов. */
export const FINANCE_ACCOUNTS = FINANCIAL_ACCOUNTS;

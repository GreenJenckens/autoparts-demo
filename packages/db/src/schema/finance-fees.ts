import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { financialEntries } from './finance.js';
import { payments, refunds } from './payments.js';

/** Настройки комиссий эквайринга: одна запись на компанию, revision optimistic. */
export const financeFeeSettings = pgTable(
  'finance_fee_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull().default(0),
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('finance_fee_settings_company_uq').on(table.companyId),
    check('finance_fee_settings_revision_check', sql`${table.revision} >= 0`),
  ],
);

export type FinanceFeeSetting = typeof financeFeeSettings.$inferSelect;
export type NewFinanceFeeSetting = typeof financeFeeSettings.$inferInsert;

/**
 * Оценка комиссии по платежу/возврату. estimated — расчёт по тарифу (не факт банка);
 * confirmed — ручное подтверждение владельцем + ровно одна расходная проводка.
 */
export const financeFeeAssessments = pgTable(
  'finance_fee_assessments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'cascade' }),
    refundId: uuid('refund_id').references(() => refunds.id, { onDelete: 'cascade' }),
    method: text('method').notNull(),
    grossKopecks: bigint('gross_kopecks', { mode: 'number' }).notNull(),
    tariffSnapshot: jsonb('tariff_snapshot').$type<Record<string, unknown> | null>(),
    estimatedKopecks: bigint('estimated_kopecks', { mode: 'number' }),
    confirmedKopecks: bigint('confirmed_kopecks', { mode: 'number' }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    linkedExpenseId: uuid('linked_expense_id').references(() => financialEntries.id, {
      onDelete: 'set null',
    }),
    reason: text('reason'),
    version: integer('version').notNull().default(1),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('finance_fee_assessments_company_payment_uq')
      .on(table.companyId, table.paymentId)
      .where(sql`${table.paymentId} is not null`),
    uniqueIndex('finance_fee_assessments_company_refund_uq')
      .on(table.companyId, table.refundId)
      .where(sql`${table.refundId} is not null`),
    uniqueIndex('finance_fee_assessments_company_expense_uq')
      .on(table.companyId, table.linkedExpenseId)
      .where(sql`${table.linkedExpenseId} is not null`),
    index('finance_fee_assessments_company_occurred_idx').on(table.companyId, table.occurredAt),
    index('finance_fee_assessments_company_method_idx').on(table.companyId, table.method),
    check(
      'finance_fee_assessments_target_check',
      sql`(case when ${table.paymentId} is null then 0 else 1 end) + (case when ${table.refundId} is null then 0 else 1 end) = 1`,
    ),
    check(
      'finance_fee_assessments_method_check',
      sql`${table.method} in ('cash', 'bank_transfer', 'terminal_card', 'sbp', 'online_acquiring')`,
    ),
    check('finance_fee_assessments_gross_check', sql`${table.grossKopecks} > 0`),
    check(
      'finance_fee_assessments_estimated_check',
      sql`${table.estimatedKopecks} is null or ${table.estimatedKopecks} >= 0`,
    ),
    check(
      'finance_fee_assessments_confirmed_check',
      sql`${table.confirmedKopecks} is null or ${table.confirmedKopecks} >= 0`,
    ),
    check('finance_fee_assessments_version_check', sql`${table.version} >= 1`),
  ],
);

export type FinanceFeeAssessment = typeof financeFeeAssessments.$inferSelect;
export type NewFinanceFeeAssessment = typeof financeFeeAssessments.$inferInsert;

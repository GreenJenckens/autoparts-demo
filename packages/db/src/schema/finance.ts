import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { orders } from './orders.js';
import { payments, refunds } from './payments.js';
import { users } from './users.js';

/** Категории финансового журнала (Продажи/Закупки/Прочее и свои). */
export const financialCategories = pgTable(
  'financial_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('financial_categories_company_kind_name_uq').on(
      table.companyId,
      table.kind,
      sql`lower(${table.name})`,
    ),
    check(
      'financial_categories_kind_check',
      sql`${table.kind} in ('income', 'expense')`,
    ),
    check('financial_categories_name_not_empty_check', sql`length(btrim(${table.name})) > 0`),
  ],
);

export type FinancialCategory = typeof financialCategories.$inferSelect;
export type NewFinancialCategory = typeof financialCategories.$inferInsert;

/** Append-only записи журнала; исправление — сторно, не UPDATE/DELETE. */
export const financialEntries = pgTable(
  'financial_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    categoryId: uuid('category_id').references(() => financialCategories.id, { onDelete: 'set null' }),
    account: text('account').notNull(),
    amountKopecks: bigint('amount_kopecks', { mode: 'number' }).notNull(),
    occurredAt: date('occurred_at', { mode: 'string' }).notNull(),
    comment: text('comment'),
    source: text('source').notNull(),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'set null' }),
    refundId: uuid('refund_id').references(() => refunds.id, { onDelete: 'set null' }),
    reversalOfId: uuid('reversal_of_id').references((): AnyPgColumn => financialEntries.id, {
      onDelete: 'set null',
    }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('financial_entries_company_occurred_idx').on(table.companyId, table.occurredAt),
    index('financial_entries_company_kind_idx').on(table.companyId, table.kind),
    // QC-23: одна автоматическая проводка на факт (платёж/возврат/сторно).
    uniqueIndex('financial_entries_payment_source_uq')
      .on(table.paymentId)
      .where(sql`${table.source} = 'payment'`),
    uniqueIndex('financial_entries_refund_source_uq')
      .on(table.refundId)
      .where(sql`${table.source} = 'refund'`),
    uniqueIndex('financial_entries_reversal_source_uq')
      .on(table.reversalOfId)
      .where(sql`${table.source} = 'reversal'`),
    check(
      'financial_entries_kind_check',
      sql`${table.kind} in ('income', 'expense', 'refund', 'reversal')`,
    ),
    check(
      'financial_entries_account_check',
      sql`${table.account} in ('cash', 'bank', 'terminal', 'online')`,
    ),
    check(
      'financial_entries_source_check',
      sql`${table.source} in ('manual', 'payment', 'refund', 'reversal')`,
    ),
    check('financial_entries_amount_check', sql`${table.amountKopecks} <> 0`),
    check(
      'financial_entries_reversal_check',
      sql`(${table.kind} = 'reversal') = (${table.reversalOfId} is not null)`,
    ),
  ],
);

export type FinancialEntry = typeof financialEntries.$inferSelect;
export type NewFinancialEntry = typeof financialEntries.$inferInsert;

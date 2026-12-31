import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  bigint,
  boolean,
  check,
  date,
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
import { receipts } from './warehouse.js';
import { lots } from './warehouse.js';

/** Налоговый профиль закупочного учёта: append-only версии, владелец подтверждает. */
export const purchaseAccountingProfiles = pgTable(
  'purchase_accounting_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('purchase_accounting_profiles_company_version_uq').on(
      table.companyId,
      table.version,
    ),
    index('purchase_accounting_profiles_company_created_idx').on(
      table.companyId,
      table.createdAt,
    ),
    check('purchase_accounting_profiles_version_check', sql`${table.version} >= 1`),
  ],
);

export type PurchaseAccountingProfile = typeof purchaseAccountingProfiles.$inferSelect;
export type NewPurchaseAccountingProfile = typeof purchaseAccountingProfiles.$inferInsert;

/** Проверка первичного документа поставщика: append-only версии по receipt. */
export const purchaseDocumentVerifications = pgTable(
  'purchase_document_verifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    receiptId: uuid('receipt_id')
      .notNull()
      .references(() => receipts.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    confirmed: boolean('confirmed').notNull(),
    reason: text('reason').notNull(),
    supplierDocumentNumber: text('supplier_document_number'),
    supplierDocumentDate: date('supplier_document_date', { mode: 'string' }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('purchase_document_verifications_company_receipt_version_uq').on(
      table.companyId,
      table.receiptId,
      table.version,
    ),
    index('purchase_document_verifications_company_receipt_idx').on(
      table.companyId,
      table.receiptId,
    ),
    check('purchase_document_verifications_version_check', sql`${table.version} >= 1`),
    check(
      'purchase_document_verifications_reason_check',
      sql`length(btrim(${table.reason})) between 2 and 500`,
    ),
    check(
      'purchase_document_verifications_number_check',
      sql`${table.supplierDocumentNumber} is null or length(${table.supplierDocumentNumber}) between 1 and 160`,
    ),
  ],
);

export type PurchaseDocumentVerification = typeof purchaseDocumentVerifications.$inferSelect;
export type NewPurchaseDocumentVerification = typeof purchaseDocumentVerifications.$inferInsert;

/**
 * Распределение фактического расхода на складскую партию + сторно.
 * reversal_of ссылается на исходное распределение; активные = без сторно.
 */
export const purchasePaymentAllocations = pgTable(
  'purchase_payment_allocations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    expenseEntryId: uuid('expense_entry_id')
      .notNull()
      .references(() => financialEntries.id, { onDelete: 'cascade' }),
    lotId: uuid('lot_id')
      .notNull()
      .references(() => lots.id, { onDelete: 'cascade' }),
    amountKopecks: bigint('amount_kopecks', { mode: 'number' }).notNull(),
    reversalOf: uuid('reversal_of').references((): AnyPgColumn => purchasePaymentAllocations.id, {
      onDelete: 'set null',
    }),
    reason: text('reason').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    requestId: text('request_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('purchase_payment_allocations_company_request_uq').on(
      table.companyId,
      table.requestId,
    ),
    uniqueIndex('purchase_payment_allocations_company_reversal_uq')
      .on(table.companyId, table.reversalOf)
      .where(sql`${table.reversalOf} is not null`),
    index('purchase_payment_allocations_company_expense_idx').on(
      table.companyId,
      table.expenseEntryId,
    ),
    index('purchase_payment_allocations_company_lot_idx').on(table.companyId, table.lotId),
    check('purchase_payment_allocations_amount_check', sql`${table.amountKopecks} > 0`),
    check(
      'purchase_payment_allocations_reason_check',
      sql`length(btrim(${table.reason})) between 2 and 500`,
    ),
  ],
);

export type PurchasePaymentAllocation = typeof purchasePaymentAllocations.$inferSelect;
export type NewPurchasePaymentAllocation = typeof purchasePaymentAllocations.$inferInsert;

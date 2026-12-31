import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { orders } from './orders.js';
import { users } from './users.js';

/**
 * Платёж по заказу. Append-only: баланс считается только по `succeeded`.
 * Идемпотентность — unique(company_id, request_id).
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    method: text('method').notNull(),
    amountKopecks: bigint('amount_kopecks', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('pending'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    comment: text('comment'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('payments_company_request_uq').on(table.companyId, table.requestId),
    index('payments_company_order_idx').on(table.companyId, table.orderId),
    check(
      'payments_method_check',
      sql`${table.method} in ('cash', 'bank_transfer', 'terminal_card', 'sbp', 'online_acquiring')`,
    ),
    check(
      'payments_status_check',
      sql`${table.status} in ('pending', 'succeeded', 'failed', 'unknown', 'cancelled')`,
    ),
    check('payments_amount_check', sql`${table.amountKopecks} > 0`),
  ],
);

export type Payment = typeof payments.$inferSelect;
export type NewPayment = typeof payments.$inferInsert;

/** Возврат по платежу (append-only, статусы как в контракте). */
export const refunds = pgTable(
  'refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    method: text('method').notNull(),
    amountKopecks: bigint('amount_kopecks', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('pending'),
    reason: text('reason').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('refunds_company_request_uq').on(table.companyId, table.requestId),
    index('refunds_company_order_idx').on(table.companyId, table.orderId),
    index('refunds_payment_idx').on(table.paymentId),
    check(
      'refunds_method_check',
      sql`${table.method} in ('cash', 'bank_transfer', 'terminal_card', 'sbp', 'online_acquiring')`,
    ),
    check(
      'refunds_status_check',
      sql`${table.status} in ('pending', 'succeeded', 'failed', 'blocked_external', 'cancelled')`,
    ),
    check('refunds_amount_check', sql`${table.amountKopecks} > 0`),
    check('refunds_reason_not_empty_check', sql`length(btrim(${table.reason})) > 0`),
  ],
);

export type Refund = typeof refunds.$inferSelect;
export type NewRefund = typeof refunds.$inferInsert;

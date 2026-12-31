import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { orderItems, orders } from './orders.js';
import { lots } from './warehouse.js';
import { users } from './users.js';

/** Выдача покупателю (создаётся сразу в статусе issued). */
export const issues = pgTable(
  'issues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    number: bigint('number', { mode: 'number' }).generatedAlwaysAsIdentity(),
    status: text('status').notNull().default('issued'),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('issues_number_uq').on(table.number),
    index('issues_order_idx').on(table.orderId),
    check('issues_status_check', sql`${table.status} = 'issued'`),
  ],
);

export type Issue = typeof issues.$inferSelect;
export type NewIssue = typeof issues.$inferInsert;

export const issueItems = pgTable(
  'issue_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    orderItemId: uuid('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'cascade' }),
    lotId: uuid('lot_id')
      .notNull()
      .references(() => lots.id, { onDelete: 'cascade' }),
    qty: integer('qty').notNull(),
  },
  (table) => [
    index('issue_items_issue_idx').on(table.issueId),
    check('issue_items_qty_check', sql`${table.qty} > 0`),
  ],
);

export type IssueItem = typeof issueItems.$inferSelect;
export type NewIssueItem = typeof issueItems.$inferInsert;

/** Возврат: покупателя (customer) или поставщику (supplier). */
export const returns = pgTable(
  'returns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    number: bigint('number', { mode: 'number' }).generatedAlwaysAsIdentity(),
    status: text('status').notNull().default('completed'),
    reason: text('reason').notNull(),
    amountKopecks: bigint('amount_kopecks', { mode: 'number' }),
    supplierId: text('supplier_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    uniqueIndex('returns_number_uq').on(table.number),
    index('returns_order_idx').on(table.orderId, table.createdAt),
    check('returns_kind_check', sql`${table.kind} in ('customer', 'supplier')`),
    check('returns_status_check', sql`${table.status} = 'completed'`),
    check('returns_reason_not_empty_check', sql`length(btrim(${table.reason})) > 0`),
    check('returns_amount_check', sql`${table.amountKopecks} is null or ${table.amountKopecks} >= 0`),
    check(
      'returns_supplier_id_check',
      sql`${table.supplierId} is null or ${table.supplierId} in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt')`,
    ),
  ],
);

export type Return = typeof returns.$inferSelect;
export type NewReturn = typeof returns.$inferInsert;

export const returnItems = pgTable(
  'return_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    returnId: uuid('return_id')
      .notNull()
      .references(() => returns.id, { onDelete: 'cascade' }),
    orderItemId: uuid('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'cascade' }),
    lotId: uuid('lot_id').references(() => lots.id, { onDelete: 'set null' }),
    qty: integer('qty').notNull(),
    purchasePriceKopecks: bigint('purchase_price_kopecks', { mode: 'number' }),
  },
  (table) => [
    index('return_items_return_idx').on(table.returnId),
    check('return_items_qty_check', sql`${table.qty} > 0`),
    check(
      'return_items_purchase_check',
      sql`${table.purchasePriceKopecks} is null or ${table.purchasePriceKopecks} >= 0`,
    ),
  ],
);

export type ReturnItem = typeof returnItems.$inferSelect;
export type NewReturnItem = typeof returnItems.$inferInsert;

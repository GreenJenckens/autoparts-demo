import { sql } from 'drizzle-orm';
import { bigint, check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { siteOrders } from './site-orders.js';

/** Платёж сайта через интернет-эквайринг (Альфа-Банк, RBS-контракт). */
export const sitePayments = pgTable(
  'site_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => siteOrders.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull().default('alfa'),
    /** orderId на стороне банка. */
    providerOrderId: text('provider_order_id'),
    orderNumber: text('order_number').notNull(),
    amountKopecks: bigint('amount_kopecks', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('created'),
    formUrl: text('form_url'),
    lastError: text('last_error'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('site_payments_order_idx').on(table.orderId),
    index('site_payments_provider_order_idx').on(table.provider, table.providerOrderId),
    check(
      'site_payments_status_check',
      sql`${table.status} in ('created', 'paid', 'failed', 'refunded', 'cancelled')`,
    ),
    check('site_payments_amount_check', sql`${table.amountKopecks} > 0`),
  ],
);

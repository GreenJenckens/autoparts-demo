import { sql } from 'drizzle-orm';
import { bigint, check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { clients } from './clients.js';
import { companies } from './companies.js';
import { siteCustomers } from './site-customers.js';
import { users } from './users.js';

export const BONUS_KINDS = ['accrual', 'spend', 'adjustment'] as const;
export const BONUS_ORDER_KINDS = ['site_order', 'crm_order', 'manual'] as const;

/**
 * Журнал бонусов: баланс = сумма операций по телефону.
 * Начисление — 10% от оплаченной суммы заказа без использованных бонусов;
 * списание — не более 30% суммы заказа и не более баланса.
 */
export const bonusTransactions = pgTable(
  'bonus_transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    /** Телефон в нормализованном виде (только цифры) — общий ключ сайта и магазина. */
    phone: text('phone').notNull(),
    siteCustomerId: uuid('site_customer_id').references(() => siteCustomers.id, { onDelete: 'set null' }),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    orderKind: text('order_kind').notNull().default('manual'),
    orderId: uuid('order_id'),
    kind: text('kind').notNull(),
    /** Копейки: начисление > 0, списание < 0. */
    amountKopecks: bigint('amount_kopecks', { mode: 'number' }).notNull(),
    reason: text('reason'),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('bonus_company_phone_idx').on(table.companyId, table.phone),
    index('bonus_order_idx').on(table.orderKind, table.orderId),
    check('bonus_kind_check', sql`${table.kind} in ('accrual', 'spend', 'adjustment')`),
    check('bonus_order_kind_check', sql`${table.orderKind} in ('site_order', 'crm_order', 'manual')`),
    check('bonus_amount_check', sql`${table.amountKopecks} <> 0`),
    check(
      'bonus_sign_check',
      sql`(${table.kind} = 'accrual' and ${table.amountKopecks} > 0) or (${table.kind} = 'spend' and ${table.amountKopecks} < 0) or ${table.kind} = 'adjustment'`,
    ),
    uniqueIndex('bonus_accrual_once_uq')
      .on(table.companyId, table.orderKind, table.orderId)
      .where(sql`${table.kind} = 'accrual'`),
  ],
);

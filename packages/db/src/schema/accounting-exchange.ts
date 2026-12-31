import { sql } from 'drizzle-orm';
import {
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
import { users } from './users.js';

export const ACCOUNTING_EXCHANGE_STATUSES = ['not_connected'] as const;

const HEX64 = sql`~ '^[0-9a-f]{64}$'`;

/** Настройки обмена с 1С: одна запись на компанию, оптимистичная revision. */
export const accountingExchangeSettings = pgTable(
  'accounting_exchange_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull().default(0),
    /** Нормализованный снимок настроек (configuration/targetName/startDate/bank/cash). */
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    /** 1С не подключена: статус всегда not_connected (10H1). */
    status: text('status').notNull().default('not_connected'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('accounting_exchange_settings_company_uq').on(table.companyId),
    check('accounting_exchange_settings_revision_check', sql`${table.revision} >= 0`),
    check(
      'accounting_exchange_settings_status_check',
      sql`${table.status} = 'not_connected'`,
    ),
  ],
);

export type AccountingExchangeSetting = typeof accountingExchangeSettings.$inferSelect;
export type NewAccountingExchangeSetting = typeof accountingExchangeSettings.$inferInsert;

/** Неизменяемый пакет фактов для бухгалтерии: sha256 canonical snapshot. */
export const accountingExchangePackages = pgTable(
  'accounting_exchange_packages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    requestHash: text('request_hash').notNull(),
    contentHash: text('content_hash').notNull(),
    eventCount: integer('event_count').notNull(),
    periodFrom: date('period_from', { mode: 'string' }).notNull(),
    periodTo: date('period_to', { mode: 'string' }).notNull(),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('accounting_exchange_packages_company_request_uq').on(
      table.companyId,
      table.requestId,
    ),
    index('accounting_exchange_packages_company_created_idx').on(
      table.companyId,
      table.createdAt,
    ),
    check('accounting_exchange_packages_request_hash_check', sql`${table.requestHash} ${HEX64}`),
    check('accounting_exchange_packages_content_hash_check', sql`${table.contentHash} ${HEX64}`),
    check('accounting_exchange_packages_event_count_check', sql`${table.eventCount} >= 0`),
    check(
      'accounting_exchange_packages_period_check',
      sql`${table.periodFrom} <= ${table.periodTo}`,
    ),
  ],
);

export type AccountingExchangePackage = typeof accountingExchangePackages.$inferSelect;
export type NewAccountingExchangePackage = typeof accountingExchangePackages.$inferInsert;

import {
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

/** Приватный кэш ответов FAPI: без ключа ничего не читается (см. apps/api). */
export const fapiCache = pgTable(
  'fapi_cache',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    articleKey: text('article_key').notNull(),
    brand: text('brand'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    creditsSpent: integer('credits_spent').notNull().default(0),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('fapi_cache_company_article_uq').on(table.companyId, table.articleKey),
    index('fapi_cache_expires_idx').on(table.expiresAt),
  ],
);

export type FapiCacheEntry = typeof fapiCache.$inferSelect;
export type NewFapiCacheEntry = typeof fapiCache.$inferInsert;

/** Учёт кредитов FAPI: кто/когда/сколько списано (оценка и сверка). */
export const fapiCreditLedger = pgTable(
  'fapi_credit_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    articleKey: text('article_key').notNull(),
    credits: integer('credits').notNull(),
    balanceAfter: integer('balance_after'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('fapi_credit_ledger_company_request_uq').on(table.companyId, table.requestId),
    index('fapi_credit_ledger_company_created_idx').on(table.companyId, table.createdAt),
  ],
);

export type FapiCreditEntry = typeof fapiCreditLedger.$inferSelect;
export type NewFapiCreditEntry = typeof fapiCreditLedger.$inferInsert;

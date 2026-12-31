import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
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
import { priceProfiles } from './price-profiles.js';
import { users } from './users.js';

/**
 * Снимок поиска по артикулу. Идемпотентность — unique(company_id, request_id).
 * Параметры профиля на момент поиска восстанавливаются через profile_id.
 */
export const quoteSearches = pgTable(
  'quote_searches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    article: text('article').notNull(),
    brand: text('brand'),
    exactOnly: boolean('exact_only').notNull().default(true),
    status: text('status').notNull(),
    requestId: text('request_id').notNull(),
    profileId: uuid('profile_id').references(() => priceProfiles.id, { onDelete: 'set null' }),
    /** Статус автозапроса аналогов FAPI в этом поиске (ready/blocked_external/error). */
    fapiStatus: text('fapi_status'),
    /** Сколько аналогов вернул FAPI (0 — не запрашивали или пусто). */
    fapiAnalogCount: integer('fapi_analog_count').notNull().default(0),
    /** Сколько предложений-аналогов подтверждены каталогом FAPI. */
    fapiMatchedCount: integer('fapi_matched_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('quote_searches_company_request_uq').on(table.companyId, table.requestId),
    index('quote_searches_company_created_idx').on(table.companyId, table.createdAt),
    check('quote_searches_status_check', sql`${table.status} in ('completed', 'partial', 'failed')`),
    check('quote_searches_article_not_empty_check', sql`length(btrim(${table.article})) > 0`),
    check(
      'quote_searches_fapi_status_check',
      sql`${table.fapiStatus} is null or ${table.fapiStatus} in ('ready', 'blocked_external', 'error')`,
    ),
    check('quote_searches_fapi_counts_check', sql`${table.fapiAnalogCount} >= 0 and ${table.fapiMatchedCount} >= 0`),
  ],
);

export type QuoteSearch = typeof quoteSearches.$inferSelect;
export type NewQuoteSearch = typeof quoteSearches.$inferInsert;

/** Статус опроса одного источника в рамках поиска. */
export const quoteSources = pgTable(
  'quote_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    searchId: uuid('search_id')
      .notNull()
      .references(() => quoteSearches.id, { onDelete: 'cascade' }),
    supplierId: text('supplier_id').notNull(),
    status: text('status').notNull(),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    offerCount: integer('offer_count').notNull().default(0),
    durationMs: integer('duration_ms').notNull().default(0),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('quote_sources_search_supplier_uq').on(table.searchId, table.supplierId),
    check(
      'quote_sources_supplier_id_check',
      sql`${table.supplierId} in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt')`,
    ),
    check(
      'quote_sources_status_check',
      sql`${table.status} in ('ready', 'blocked_external', 'error')`,
    ),
    check('quote_sources_offer_count_check', sql`${table.offerCount} >= 0`),
    check('quote_sources_duration_ms_check', sql`${table.durationMs} >= 0 and ${table.durationMs} <= 120000`),
  ],
);

export type QuoteSource = typeof quoteSources.$inferSelect;
export type NewQuoteSource = typeof quoteSources.$inferInsert;

/** Предложение поставщика, сохранённое снапшотом (цены — копейки, bigint в БД). */
export const quoteOffers = pgTable(
  'quote_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    searchId: uuid('search_id')
      .notNull()
      .references(() => quoteSearches.id, { onDelete: 'cascade' }),
    supplierId: text('supplier_id').notNull(),
    brand: text('brand').notNull(),
    article: text('article').notNull(),
    name: text('name').notNull(),
    purchasePriceKopecks: bigint('purchase_price_kopecks', { mode: 'number' }).notNull(),
    quantity: integer('quantity').notNull(),
    deliveryDays: integer('delivery_days').notNull(),
    isOriginal: boolean('is_original').notNull(),
    /**
     * Происхождение кросса для аналога: `fapi` — артикул подтверждён каталогом
     * FAPI, `supplier` — кросс предложил сам поставщик. Для оригинала — null.
     */
    crossSource: text('cross_source'),
    /** Исходный склад поставщика из Offer (для маршрутов; null — источник не сообщил). */
    warehouseId: text('warehouse_id'),
    raw: jsonb('raw').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('quote_offers_search_idx').on(table.searchId),
    index('quote_offers_search_supplier_idx').on(table.searchId, table.supplierId),
    check(
      'quote_offers_supplier_id_check',
      sql`${table.supplierId} in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt')`,
    ),
    check('quote_offers_purchase_price_check', sql`${table.purchasePriceKopecks} >= 0`),
    check('quote_offers_quantity_check', sql`${table.quantity} >= 0`),
    check('quote_offers_delivery_days_check', sql`${table.deliveryDays} >= 0`),
    check(
      'quote_offers_cross_source_check',
      sql`${table.crossSource} is null or ${table.crossSource} in ('fapi', 'supplier')`,
    ),
  ],
);

export type QuoteOffer = typeof quoteOffers.$inferSelect;
export type NewQuoteOffer = typeof quoteOffers.$inferInsert;

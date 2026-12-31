import { sql } from 'drizzle-orm';
import {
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

/**
 * Кэш публичного каталога сайта: manufacturers/models/modifications/tree/parts
 * (FAPI, платные ответы) и offers (поставщики). payload не содержит ключей.
 */
export const siteCatalogCache = pgTable(
  'site_catalog_cache',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    cacheKey: text('cache_key').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    creditsSpent: integer('credits_spent').notNull().default(0),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('site_catalog_cache_company_kind_key_uq').on(
      table.companyId,
      table.kind,
      table.cacheKey,
    ),
    index('site_catalog_cache_expires_idx').on(table.expiresAt),
    check(
      'site_catalog_cache_kind_check',
      sql`${table.kind} in ('manufacturers', 'models', 'modifications', 'tree', 'parts', 'offers')`,
    ),
    check('site_catalog_cache_credits_check', sql`${table.creditsSpent} >= 0`),
    check(
      'site_catalog_cache_key_check',
      sql`length(${table.cacheKey}) between 1 and 500`,
    ),
  ],
);

export type SiteCatalogCacheEntry = typeof siteCatalogCache.$inferSelect;

import { sql } from 'drizzle-orm';
import {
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

/**
 * Кэш платных фото FAPI (imageList, 50 кредитов): платный запрос выполняется
 * только при cache-miss и явном подтверждении; файл — в var/fapi-photos.
 * Храним только нормализованные brand/article и DBI производителя, без ключа.
 */
export const fapiPhotoCache = pgTable(
  'fapi_photo_cache',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    brandNorm: text('brand_norm').notNull(),
    articleNorm: text('article_norm').notNull(),
    manufacturerDbi: text('manufacturer_dbi').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    bytes: integer('bytes').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('fapi_photo_cache_company_brand_article_uq').on(
      table.companyId,
      table.brandNorm,
      table.articleNorm,
    ),
    index('fapi_photo_cache_company_idx').on(table.companyId),
    index('fapi_photo_cache_company_fetched_idx').on(table.companyId, table.fetchedAt),
    check('fapi_photo_cache_sha256_check', sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
    check('fapi_photo_cache_bytes_check', sql`${table.bytes} > 0 and ${table.bytes} <= 5242880`),
  ],
);

export type FapiPhotoCacheEntry = typeof fapiPhotoCache.$inferSelect;
export type NewFapiPhotoCacheEntry = typeof fapiPhotoCache.$inferInsert;

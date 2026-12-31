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

const HASH64 = sql`~ '^[0-9a-f]{64}$'`;
const PHOTO_SOURCES = sql`~ '^(library|supplier:[a-z0-9_-]{1,40}|google|yandex)$'`;

/**
 * Кеш фото-фолбэка для Авито: по нормализованной паре brand+article хранит
 * найденный файл (sha256 + storageKey в var/avito-photos) либо отрицательный
 * результат. FAPI-фото здесь не используются (платно и запрещено владельцем).
 */
export const avitoPhotoCache = pgTable(
  'avito_photo_cache',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    brandNorm: text('brand_norm').notNull(),
    articleNorm: text('article_norm').notNull(),
    status: text('status').notNull(),
    sha256: text('sha256'),
    storageKey: text('storage_key'),
    bytes: integer('bytes'),
    source: text('source'),
    sourceUrl: text('source_url'),
    /** Домен источника (для уверенности/политики доменов). */
    sourceDomain: text('source_domain'),
    /** manufacturer | supplier | external — карточка «внешний источник». */
    trust: text('trust'),
    /** Причина отказа (not_found): captcha/deny/ocr/размер и т.п. */
    reason: text('reason'),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('avito_photo_cache_company_pair_uq').on(
      table.companyId,
      table.brandNorm,
      table.articleNorm,
    ),
    index('avito_photo_cache_company_idx').on(table.companyId),
    index('avito_photo_cache_company_fetched_idx').on(table.companyId, table.fetchedAt),
    check('avito_photo_cache_status_check', sql`${table.status} in ('found', 'not_found')`),
    check(
      'avito_photo_cache_found_check',
      sql`(${table.status} = 'found' and ${table.sha256} is not null and ${table.source} is not null and ${table.sourceDomain} is not null and ${table.trust} is not null) or (${table.status} = 'not_found' and ${table.sha256} is null and ${table.storageKey} is null and ${table.bytes} is null and ${table.source} is null and ${table.sourceDomain} is null and ${table.trust} is null)`,
    ),
    check('avito_photo_cache_sha_check', sql`${table.sha256} is null or ${table.sha256} ${HASH64}`),
    check(
      'avito_photo_cache_bytes_check',
      sql`${table.bytes} is null or (${table.bytes} between 10240 and 10485760)`,
    ),
    check(
      'avito_photo_cache_source_check',
      sql`${table.source} is null or ${table.source} ${PHOTO_SOURCES}`,
    ),
    check(
      'avito_photo_cache_source_domain_check',
      sql`${table.sourceDomain} is null or length(btrim(${table.sourceDomain})) between 1 and 253`,
    ),
    check(
      'avito_photo_cache_trust_check',
      sql`${table.trust} is null or ${table.trust} in ('manufacturer', 'supplier', 'external')`,
    ),
    check(
      'avito_photo_cache_reason_check',
      sql`${table.reason} is null or length(${table.reason}) between 1 and 500`,
    ),
    check(
      'avito_photo_cache_source_url_check',
      sql`${table.sourceUrl} is null or length(${table.sourceUrl}) between 1 and 2048`,
    ),
    check(
      'avito_photo_cache_brand_check',
      sql`length(btrim(${table.brandNorm})) between 1 and 160`,
    ),
    check(
      'avito_photo_cache_article_check',
      sql`length(btrim(${table.articleNorm})) between 1 and 240`,
    ),
  ],
);

export type AvitoPhotoCacheEntry = typeof avitoPhotoCache.$inferSelect;
export type NewAvitoPhotoCacheEntry = typeof avitoPhotoCache.$inferInsert;

import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { users } from './users.js';

/**
 * API-ключи компании (контракт среза 5, §2.3).
 *
 * Сырой ключ `pa_<prefix>_<32 hex>` показывается один раз; в БД хранится только
 * SHA-256 хэш полного ключа. Отозванный ключ не работает; хэш наружу не отдаётся.
 */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    /** Человеческое имя ключа, ≤ 100, не пустое. */
    name: text('name').notNull(),
    /** Первые 8 символов секрета — только для отображения. */
    prefix: text('prefix').notNull(),
    /** SHA-256 полного ключа, unique. */
    keyHash: text('key_hash').notNull(),
    /** Права ключа: сейчас ровно ['company:read']. */
    scopes: text('scopes').array().notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    /** Отозванный ключ не работает; повторный DELETE → 404. */
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('api_keys_key_hash_uq').on(table.keyHash),
    index('api_keys_company_created_idx').on(table.companyId, table.createdAt),
    check('api_keys_name_not_empty_check', sql`length(btrim(${table.name})) > 0`),
    check('api_keys_name_length_check', sql`length(${table.name}) <= 100`),
    check('api_keys_prefix_not_empty_check', sql`length(${table.prefix}) > 0`),
    check('api_keys_scopes_not_empty_check', sql`array_length(${table.scopes}, 1) >= 1`),
  ],
);

export type ApiKey = typeof apiKeys.$inferSelect;
export type NewApiKey = typeof apiKeys.$inferInsert;

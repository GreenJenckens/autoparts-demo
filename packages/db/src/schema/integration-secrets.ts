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
 * Зашифрованные секреты интеграций (срез 10A1).
 *
 * В БД лежит только AES-256-GCM `ciphertext` (v1.iv.tag.data, base64url) и
 * `key_version`; открытые значения не хранятся и не отдаются API.
 * AAD привязан к (company_id, kind, integration_id) — секрет нельзя перенести
 * на другую компанию/интеграцию.
 */
export const integrationSecrets = pgTable(
  'integration_secrets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    /** supplier | terminal | fiscal | fapi | mail | photo. */
    kind: text('kind').notNull(),
    /** Идентификатор интеграции внутри вида: rossko, alfa, comitet, fapi… */
    integrationId: text('integration_id').notNull(),
    /** v1.<iv>.<tag>.<ciphertext> (base64url). */
    ciphertext: text('ciphertext').notNull(),
    keyVersion: integer('key_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('integration_secrets_company_kind_integration_uq').on(
      table.companyId,
      table.kind,
      table.integrationId,
    ),
    index('integration_secrets_company_kind_idx').on(table.companyId, table.kind),
    check(
      'integration_secrets_kind_check',
      sql`${table.kind} in ('supplier', 'terminal', 'fiscal', 'fapi', 'mail', 'photo')`,
    ),
    check(
      'integration_secrets_integration_id_check',
      sql`${table.integrationId} ~ '^[a-z0-9][a-z0-9_-]{0,63}$'`,
    ),
    check('integration_secrets_key_version_check', sql`${table.keyVersion} >= 1`),
    check('integration_secrets_ciphertext_check', sql`length(${table.ciphertext}) > 0`),
  ],
);

export type IntegrationSecret = typeof integrationSecrets.$inferSelect;
export type NewIntegrationSecret = typeof integrationSecrets.$inferInsert;

import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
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
import { supplierPriceSources } from './price-import.js';
import { users } from './users.js';

export const AVITO_PROFILE_FORMATS = ['ads', 'stock'] as const;
export const AVITO_GENERATION_STATUSES = ['candidate', 'active', 'archived', 'failed'] as const;

const HEX64 = sql`~ '^[0-9a-f]{64}$'`;

/** Профиль выгрузки Авито (10G1): настройки + текущая активная генерация. */
export const avitoExportProfiles = pgTable(
  'avito_export_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    format: text('format').notNull(),
    baseProfileId: uuid('base_profile_id').references((): AnyPgColumn => avitoExportProfiles.id, {
      onDelete: 'set null',
    }),
    /** Нормализованный снимок настроек (источники/цена/фильтры/контент). */
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    version: integer('version').notNull().default(1),
    /** Активная генерация; FK не ставится из-за циклической связи. */
    activeGenerationId: uuid('active_generation_id'),
    enabled: boolean('enabled').notNull().default(false),
    createRequestId: text('create_request_id').notNull(),
    createRequestHash: text('create_request_hash').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('avito_export_profiles_company_name_uq').on(table.companyId, table.name),
    uniqueIndex('avito_export_profiles_company_request_uq').on(
      table.companyId,
      table.createRequestId,
    ),
    index('avito_export_profiles_company_created_idx').on(table.companyId, table.createdAt),
    check('avito_export_profiles_format_check', sql`${table.format} in ('ads', 'stock')`),
    check(
      'avito_export_profiles_base_check',
      sql`(${table.format} = 'ads' and ${table.baseProfileId} is null) or (${table.format} = 'stock' and ${table.baseProfileId} is not null)`,
    ),
    check('avito_export_profiles_name_check', sql`length(btrim(${table.name})) between 1 and 200`),
    check('avito_export_profiles_version_check', sql`${table.version} >= 1`),
    check('avito_export_profiles_request_hash_check', sql`${table.createRequestHash} ${HEX64}`),
  ],
);

export type AvitoExportProfile = typeof avitoExportProfiles.$inferSelect;
export type NewAvitoExportProfile = typeof avitoExportProfiles.$inferInsert;

/** Выбранные источники профиля (1..20); warehouseIds в 10G1 только пустой. */
export const avitoProfileSources = pgTable(
  'avito_profile_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => avitoExportProfiles.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => supplierPriceSources.id, { onDelete: 'cascade' }),
    warehouseIds: text('warehouse_ids').array().notNull().default(sql`'{}'::text[]`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('avito_profile_sources_profile_source_uq').on(table.profileId, table.sourceId),
    index('avito_profile_sources_source_idx').on(table.sourceId),
    index('avito_profile_sources_company_profile_idx').on(table.companyId, table.profileId),
  ],
);

export type AvitoProfileSource = typeof avitoProfileSources.$inferSelect;
export type NewAvitoProfileSource = typeof avitoProfileSources.$inferInsert;

/** Неизменяемая генерация XML: candidate → active/archived, либо failed. */
export const avitoGenerations = pgTable(
  'avito_generations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => avitoExportProfiles.id, { onDelete: 'cascade' }),
    profileVersion: integer('profile_version').notNull(),
    format: text('format').notNull(),
    requestId: text('request_id').notNull(),
    requestHash: text('request_hash').notNull(),
    status: text('status').notNull().default('candidate'),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    xmlSha256: text('xml_sha256'),
    xmlSizeBytes: bigint('xml_size_bytes', { mode: 'number' }),
    xmlStorageKey: text('xml_storage_key'),
    manifest: jsonb('manifest').$type<unknown[] | null>(),
    report: jsonb('report').$type<Record<string, unknown> | null>(),
    preview: jsonb('preview').$type<unknown[] | null>(),
    guards: jsonb('guards').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    failureMessage: text('failure_message'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('avito_generations_profile_request_uq').on(table.profileId, table.requestId),
    uniqueIndex('avito_generations_one_active_uq')
      .on(table.profileId)
      .where(sql`${table.status} = 'active'`),
    index('avito_generations_company_profile_created_idx').on(
      table.companyId,
      table.profileId,
      table.createdAt,
    ),
    check('avito_generations_format_check', sql`${table.format} in ('ads', 'stock')`),
    check(
      'avito_generations_status_check',
      sql`${table.status} in ('candidate', 'active', 'archived', 'failed')`,
    ),
    check(
      'avito_generations_xml_sha256_check',
      sql`${table.xmlSha256} is null or ${table.xmlSha256} ${HEX64}`,
    ),
    check(
      'avito_generations_xml_size_check',
      sql`${table.xmlSizeBytes} is null or ${table.xmlSizeBytes} > 0`,
    ),
    check('avito_generations_request_hash_check', sql`${table.requestHash} ${HEX64}`),
    check('avito_generations_profile_version_check', sql`${table.profileVersion} >= 1`),
  ],
);

export type AvitoGeneration = typeof avitoGenerations.$inferSelect;
export type NewAvitoGeneration = typeof avitoGenerations.$inferInsert;

/** Feed-токены: в БД только sha256, один enabled на профиль. */
export const avitoFeedTokens = pgTable(
  'avito_feed_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => avitoExportProfiles.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    /** AES-256-GCM шифротекст токена (постоянная URL-ссылка); null у старых строк. */
    tokenCiphertext: text('token_ciphertext'),
    /** Постоянная ссылка (фид остатков): нельзя ротировать, URL показывается всегда. */
    permanent: boolean('permanent').notNull().default(false),
    tokenVersion: integer('token_version').notNull().default(1),
    enabled: boolean('enabled').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('avito_feed_tokens_token_hash_uq').on(table.tokenHash),
    uniqueIndex('avito_feed_tokens_profile_version_uq').on(table.profileId, table.tokenVersion),
    uniqueIndex('avito_feed_tokens_one_enabled_uq')
      .on(table.profileId)
      .where(sql`${table.enabled}`),
    check('avito_feed_tokens_token_hash_check', sql`${table.tokenHash} ${HEX64}`),
    check(
      'avito_feed_tokens_token_ciphertext_check',
      sql`${table.tokenCiphertext} is null or length(${table.tokenCiphertext}) between 1 and 4096`,
    ),
    check('avito_feed_tokens_version_check', sql`${table.tokenVersion} >= 1`),
  ],
);

export type AvitoFeedToken = typeof avitoFeedTokens.$inferSelect;
export type NewAvitoFeedToken = typeof avitoFeedTokens.$inferInsert;

/** Постоянные adId: unique(profile, product_key) и unique(profile, ad_id). */
export const avitoAdIds = pgTable(
  'avito_ad_ids',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => avitoExportProfiles.id, { onDelete: 'cascade' }),
    productKey: text('product_key').notNull(),
    adId: text('ad_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('avito_ad_ids_profile_product_uq').on(table.profileId, table.productKey),
    uniqueIndex('avito_ad_ids_profile_ad_uq').on(table.profileId, table.adId),
    index('avito_ad_ids_company_profile_idx').on(table.companyId, table.profileId),
    check('avito_ad_ids_product_key_check', sql`length(${table.productKey}) between 1 and 1000`),
    check(
      'avito_ad_ids_ad_id_check',
      sql`${table.adId} ~ '^[a-zA-Z0-9_-]{1,64}$'`,
    ),
  ],
);

export type AvitoAdId = typeof avitoAdIds.$inferSelect;
export type NewAvitoAdId = typeof avitoAdIds.$inferInsert;

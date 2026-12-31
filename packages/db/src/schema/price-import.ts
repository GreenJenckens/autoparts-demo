import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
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
import { users } from './users.js';

export const PRICE_SOURCE_KINDS = ['manual', 'url'] as const;
export const PRICE_IMPORT_VERSION_STATUSES = ['preview', 'active', 'archived'] as const;
export const PRICE_FILE_STATUSES = ['received', 'parsed', 'error'] as const;

const SUPPLIER_ID_CHECK = sql`supplier_id in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt')`;

/**
 * Источник прайса поставщика (срез 10F1): ручной файл или HTTPS-ссылка.
 * Правила файла (кодировка/разделитель/колонки) — в `mapping` (jsonb).
 */
export const supplierPriceSources = pgTable(
  'supplier_price_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    supplierId: text('supplier_id').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('manual'),
    /** manual | url | mail — канал получения прайса (mail-only источники). */
    channel: text('channel').notNull().default('manual'),
    /** Автоматически импортировать письма после poll (только для channel='mail'). */
    automaticImport: boolean('automatic_import').notNull().default(false),
    /** Фильтры источника: отправители (wildcard), тема, имя файла. */
    mailSenders: jsonb('mail_senders').$type<string[]>(),
    mailSubjectFilter: text('mail_subject_filter'),
    mailFilenameFilter: text('mail_filename_filter'),
    lastMailAt: timestamp('last_mail_at', { withTimezone: true }),
    url: text('url'),
    enabled: boolean('enabled').notNull().default(true),
    /** Снимок правил разбора/маппинга (jsonb). */
    mapping: jsonb('mapping').$type<Record<string, unknown> | null>(),
    /** Активная версия; FK не ставим из-за циклической связи с versions. */
    activeVersionId: uuid('active_version_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('supplier_price_sources_company_supplier_name_uq').on(
      table.companyId,
      table.supplierId,
      table.name,
    ),
    index('supplier_price_sources_company_supplier_idx').on(table.companyId, table.supplierId),
    index('supplier_price_sources_channel_idx').on(table.channel),
    check('supplier_price_sources_supplier_id_check', SUPPLIER_ID_CHECK),
    check('supplier_price_sources_kind_check', sql`${table.kind} in ('manual', 'url')`),
    check('supplier_price_sources_channel_check', sql`${table.channel} in ('manual', 'url', 'mail')`),
    check(
      'supplier_price_sources_mail_senders_check',
      sql`${table.mailSenders} is null or jsonb_typeof(${table.mailSenders}) = 'array'`,
    ),
    check('supplier_price_sources_name_check', sql`length(btrim(${table.name})) between 1 and 200`),
    check(
      'supplier_price_sources_url_check',
      sql`${table.kind} <> 'url' or (${table.url} is not null and ${table.url} ~ '^https://')`,
    ),
    check(
      'supplier_price_sources_manual_url_check',
      sql`${table.kind} <> 'manual' or ${table.url} is null`,
    ),
  ],
);

export type SupplierPriceSource = typeof supplierPriceSources.$inferSelect;
export type NewSupplierPriceSource = typeof supplierPriceSources.$inferInsert;

/** Полученный файл прайса: immutable-метаданные + файл в закрытом storage. */
export const priceReceivedFiles = pgTable(
  'price_received_files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => supplierPriceSources.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    kind: text('kind').notNull().default('manual'),
    status: text('status').notNull().default('received'),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('price_received_files_company_source_idx').on(table.companyId, table.sourceId),
    index('price_received_files_source_created_idx').on(table.sourceId, table.createdAt),
    check('price_received_files_kind_check', sql`${table.kind} in ('manual', 'url')`),
    check(
      'price_received_files_status_check',
      sql`${table.status} in ('received', 'parsed', 'error')`,
    ),
    check('price_received_files_size_check', sql`${table.sizeBytes} > 0`),
    check('price_received_files_sha256_check', sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
    check(
      'price_received_files_filename_check',
      sql`length(btrim(${table.filename})) between 1 and 255`,
    ),
  ],
);

export type PriceReceivedFile = typeof priceReceivedFiles.$inferSelect;
export type NewPriceReceivedFile = typeof priceReceivedFiles.$inferInsert;

/**
 * Версия импорта: preview → active → archived. Только одна active на источник
 * (partial unique). Содержимое версии (offers) после создания не меняется.
 */
export const priceImportVersions = pgTable(
  'price_import_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => supplierPriceSources.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').references(() => priceReceivedFiles.id, { onDelete: 'set null' }),
    /** Неизменяемый снимок правил, с которыми создана версия. */
    mapping: jsonb('mapping').$type<Record<string, unknown>>().notNull(),
    parserVersion: text('parser_version').notNull(),
    rowCount: integer('row_count').notNull(),
    errorCount: integer('error_count').notNull().default(0),
    status: text('status').notNull().default('preview'),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('price_import_versions_company_source_idx').on(
      table.companyId,
      table.sourceId,
      table.createdAt,
    ),
    uniqueIndex('price_import_versions_one_active_uq')
      .on(table.sourceId)
      .where(sql`${table.status} = 'active'`),
    check(
      'price_import_versions_status_check',
      sql`${table.status} in ('preview', 'active', 'archived')`,
    ),
    check('price_import_versions_row_count_check', sql`${table.rowCount} >= 0`),
    check('price_import_versions_error_count_check', sql`${table.errorCount} >= 0`),
  ],
);

export type PriceImportVersion = typeof priceImportVersions.$inferSelect;
export type NewPriceImportVersion = typeof priceImportVersions.$inferInsert;

/** Строка версии прайса (immutable); деньги — целые копейки. */
export const priceImportedOffers = pgTable(
  'price_imported_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    versionId: uuid('version_id')
      .notNull()
      .references(() => priceImportVersions.id, { onDelete: 'cascade' }),
    brand: text('brand').notNull(),
    article: text('article').notNull(),
    priceKopecks: bigint('price_kopecks', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull().default('RUB'),
    deliveryDays: integer('delivery_days'),
    quantity: integer('quantity'),
    raw: jsonb('raw').$type<Record<string, unknown> | null>(),
  },
  (table) => [
    index('price_imported_offers_version_idx').on(table.versionId),
    index('price_imported_offers_company_article_idx').on(table.companyId, table.article),
    check('price_imported_offers_price_check', sql`${table.priceKopecks} >= 0`),
    check('price_imported_offers_currency_check', sql`length(${table.currency}) = 3`),
    check(
      'price_imported_offers_delivery_check',
      sql`${table.deliveryDays} is null or ${table.deliveryDays} >= 0`,
    ),
    check(
      'price_imported_offers_quantity_check',
      sql`${table.quantity} is null or ${table.quantity} >= 0`,
    ),
    check('price_imported_offers_article_check', sql`length(btrim(${table.article})) > 0`),
  ],
);

export type PriceImportedOffer = typeof priceImportedOffers.$inferSelect;
export type NewPriceImportedOffer = typeof priceImportedOffers.$inferInsert;

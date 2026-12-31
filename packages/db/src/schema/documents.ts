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
import { users } from './users.js';

/** Каталог печатных форм: 56 строк из справочника, статусы честные. */
export const printTemplates = pgTable(
  'print_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    base: text('base').notNull(),
    formats: text('formats').array().notNull(),
    status: text('status').notNull(),
    version: integer('version').notNull().default(1),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('print_templates_code_uq').on(table.code),
    check(
      'print_templates_status_check',
      sql`${table.status} in ('implemented', 'not_started', 'requires_legal_review', 'blocked_dataset')`,
    ),
    check('print_templates_code_check', sql`${table.code} ~ '^[0-9]{2}$'`),
    check('print_templates_version_check', sql`${table.version} >= 1`),
  ],
);

export type PrintTemplate = typeof printTemplates.$inferSelect;
export type NewPrintTemplate = typeof printTemplates.$inferInsert;

/**
 * Выпущенный документ: неизменяемый снимок + файл, SHA-256 и размер.
 * Номер — identity; файл хранится вне git (var/documents).
 */
export const printDocuments = pgTable(
  'print_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    templateCode: text('template_code').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id'),
    number: bigint('number', { mode: 'number' }).generatedAlwaysAsIdentity(),
    format: text('format').notNull(),
    status: text('status').notNull().default('ready'),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    filePath: text('file_path'),
    fileSha256: text('file_sha256'),
    fileSize: integer('file_size'),
    errorMessage: text('error_message'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('print_documents_number_uq').on(table.number),
    index('print_documents_company_created_idx').on(table.companyId, table.createdAt),
    index('print_documents_company_entity_idx').on(table.companyId, table.entityType, table.entityId),
    check(
      'print_documents_entity_type_check',
      sql`${table.entityType} in ('order', 'receipt', 'issue', 'refund', 'report_sales')`,
    ),
    check('print_documents_format_check', sql`${table.format} in ('pdf', 'docx', 'xlsx')`),
    check('print_documents_status_check', sql`${table.status} in ('ready', 'failed')`),
    check(
      'print_documents_ready_files_check',
      sql`(${table.status} <> 'ready') or (${table.filePath} is not null and ${table.fileSha256} is not null and ${table.fileSize} is not null and ${table.fileSize} > 0)`,
    ),
    check(
      'print_documents_failed_error_check',
      sql`(${table.status} <> 'failed') or ${table.errorMessage} is not null`,
    ),
  ],
);

export type PrintDocument = typeof printDocuments.$inferSelect;
export type NewPrintDocument = typeof printDocuments.$inferInsert;

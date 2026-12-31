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
import { payments, refunds } from './payments.js';

/**
 * Настройки фискального контура КОМТЕТ (срез 10B2a).
 *
 * Секрет кассы (shopId/secretKey/queueId) здесь НЕ хранится: он лежит
 * зашифрованным в `integration_secrets` (kind='fiscal', integration_id='komtet').
 * Настройки — несекретные данные чека: адрес расчётов, ИНН, СНО, ставка НДС,
 * ответственность за чек. Версия — оптимистичная блокировка.
 */
export const fiscalSettings = pgTable(
  'fiscal_settings',
  {
    companyId: uuid('company_id')
      .primaryKey()
      .references(() => companies.id, { onDelete: 'cascade' }),
    enabled: boolean('enabled').notNull().default(false),
    paymentAddress: text('payment_address'),
    companyInn: text('company_inn'),
    /** Код СНО КОМТЕТ: null (не задан) или 0/1/2/4/5. */
    sno: integer('sno'),
    /** Тег НДС КОМТЕТ по умолчанию: null или no/0/5/7/10/20/22/105/107/110/120/122. */
    defaultVat: text('default_vat'),
    /** unset — не решено, crm — ответственность CRM, external — внешний контур. */
    fiscalResponsibility: text('fiscal_responsibility').notNull().default('unset'),
    version: integer('version').notNull().default(1),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    lastCheckStatus: text('last_check_status'),
    lastCheckError: text('last_check_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'fiscal_settings_responsibility_check',
      sql`${table.fiscalResponsibility} in ('unset', 'crm', 'external')`,
    ),
    check(
      'fiscal_settings_sno_check',
      sql`${table.sno} is null or ${table.sno} in (0, 1, 2, 4, 5)`,
    ),
    check(
      'fiscal_settings_vat_check',
      sql`${table.defaultVat} is null or ${table.defaultVat} in ('no', '0', '5', '7', '10', '20', '22', '105', '107', '110', '120', '122')`,
    ),
    check(
      'fiscal_settings_inn_check',
      sql`${table.companyInn} is null or ${table.companyInn} ~ '^(?:[0-9]{10}|[0-9]{12})$'`,
    ),
    check(
      'fiscal_settings_payment_address_check',
      sql`${table.paymentAddress} is null or length(btrim(${table.paymentAddress})) > 0`,
    ),
    check(
      'fiscal_settings_check_status_check',
      sql`${table.lastCheckStatus} is null or ${table.lastCheckStatus} in ('ready', 'error', 'blocked_external')`,
    ),
    check('fiscal_settings_version_check', sql`${table.version} >= 1`),
  ],
);

export type FiscalSettings = typeof fiscalSettings.$inferSelect;
export type NewFiscalSettings = typeof fiscalSettings.$inferInsert;

/**
 * Фискальные чеки КОМТЕТ (append-only). Без ключей/адаптера — `blocked_external`,
 * никогда не «успешный» чек без подтверждения.
 *
 * Срез 10B2a расширяет таблицу под журнал/отправку (10B2b): снимок
 * предпросмотра, requestId для идемпотентности, taskId/провайдерские состояния,
 * фискальные данные и времена отправки/синхронизации.
 */
export const fiscalReceipts = pgTable(
  'fiscal_receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'set null' }),
    refundId: uuid('refund_id').references(() => refunds.id, { onDelete: 'set null' }),
    provider: text('provider').notNull().default('comitet'),
    kind: text('kind').notNull(),
    amountKopecks: bigint('amount_kopecks', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('pending'),
    fiscalDocNo: text('fiscal_doc_no'),
    errorCode: text('error_code'),
    /** Назначение расчёта: payment — оплата, settlement — расчёт. */
    purpose: text('purpose'),
    /** Неизменяемый снимок предпросмотра чека. */
    preview: jsonb('preview').$type<Record<string, unknown>>(),
    previewHash: text('preview_hash'),
    taskId: text('task_id'),
    providerState: text('provider_state'),
    fiscalData: jsonb('fiscal_data').$type<Record<string, unknown>>(),
    requestId: uuid('request_id'),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('fiscal_receipts_company_status_idx').on(table.companyId, table.status),
    index('fiscal_receipts_company_payment_idx').on(table.companyId, table.paymentId),
    uniqueIndex('fiscal_receipts_company_request_uq')
      .on(table.companyId, table.requestId)
      .where(sql`${table.requestId} is not null`),
    check('fiscal_receipts_provider_check', sql`${table.provider} = 'comitet'`),
    check('fiscal_receipts_kind_check', sql`${table.kind} in ('sale', 'refund')`),
    check(
      'fiscal_receipts_purpose_check',
      sql`${table.purpose} is null or ${table.purpose} in ('payment', 'settlement')`,
    ),
    check(
      'fiscal_receipts_status_check',
      sql`${table.status} in ('pending', 'queued', 'succeeded', 'failed', 'unknown', 'blocked_external')`,
    ),
    check('fiscal_receipts_amount_check', sql`${table.amountKopecks} > 0`),
  ],
);

export type FiscalReceipt = typeof fiscalReceipts.$inferSelect;
export type NewFiscalReceipt = typeof fiscalReceipts.$inferInsert;

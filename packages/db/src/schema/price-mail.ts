import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { priceReceivedFiles } from './price-import.js';
import { supplierPriceSources } from './price-import.js';

export const PRICE_MAIL_PROVIDERS = ['mail_ru', 'yandex', 'gmail'] as const;
export const PRICE_MAIL_CHECK_STATUSES = [
  'not_checked',
  'connected',
  'error',
  'blocked_external',
] as const;
export const PRICE_MAIL_EVENT_STATUSES = ['matched', 'ignored', 'error', 'duplicate'] as const;

/**
 * Почтовый ящик прайсов (10F2): один на компанию, пароль — в integration_secrets
 * (kind='mail'), фильтры обязательны, `*` — только полный wildcard без regex.
 */
export const priceMailboxes = pgTable(
  'price_mailboxes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull().default('mail_ru'),
    email: text('email').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    /** Обязательный список отправителей; элементы — литералы или `*`-wildcard. */
    senderFilters: jsonb('sender_filters').$type<string[]>().notNull(),
    subjectFilter: text('subject_filter').notNull(),
    filenameFilter: text('filename_filter').notNull(),
    /** Куда складывать полученный файл (если null — первый enabled-источник компании). */
    sourceId: uuid('source_id').references(() => supplierPriceSources.id, { onDelete: 'set null' }),
    /** Текущая позиция ящика: смена UIDVALIDITY останавливает автоприём. */
    lastUidValidity: bigint('last_uid_validity', { mode: 'number' }),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    lastCheckStatus: text('last_check_status').notNull().default('not_checked'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('price_mailboxes_company_uq').on(table.companyId),
    index('price_mailboxes_enabled_idx').on(table.enabled),
    check(
      'price_mailboxes_provider_check',
      sql`${table.provider} in ('mail_ru', 'yandex', 'gmail')`,
    ),
    check(
      'price_mailboxes_email_check',
      sql`${table.email} ~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'`,
    ),
    check(
      'price_mailboxes_sender_filters_check',
      sql`jsonb_typeof(${table.senderFilters}) = 'array' and jsonb_array_length(${table.senderFilters}) > 0`,
    ),
    check(
      'price_mailboxes_subject_filter_check',
      sql`length(btrim(${table.subjectFilter})) between 1 and 500`,
    ),
    check(
      'price_mailboxes_filename_filter_check',
      sql`length(btrim(${table.filenameFilter})) between 1 and 500`,
    ),
    check(
      'price_mailboxes_check_status_check',
      sql`${table.lastCheckStatus} in ('not_checked', 'connected', 'error', 'blocked_external')`,
    ),
    check(
      'price_mailboxes_uid_validity_check',
      sql`${table.lastUidValidity} is null or ${table.lastUidValidity} > 0`,
    ),
  ],
);

export type PriceMailbox = typeof priceMailboxes.$inferSelect;
export type NewPriceMailbox = typeof priceMailboxes.$inferInsert;

/** Журнал писем: дедуп по (mailbox, uid_validity, uid), .eml хранится приватно. */
export const priceMailEvents = pgTable(
  'price_mail_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    mailboxId: uuid('mailbox_id')
      .notNull()
      .references(() => priceMailboxes.id, { onDelete: 'cascade' }),
    uidValidity: bigint('uid_validity', { mode: 'number' }).notNull(),
    uid: bigint('uid', { mode: 'number' }).notNull(),
    fromAddr: text('from_addr').notNull(),
    subject: text('subject').notNull(),
    filename: text('filename'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    status: text('status').notNull(),
    sourceId: uuid('source_id').references(() => supplierPriceSources.id, { onDelete: 'set null' }),
    fileId: uuid('file_id').references(() => priceReceivedFiles.id, { onDelete: 'set null' }),
    /** Приватный .eml (скачивается только владельцем). */
    emlStorageKey: text('eml_storage_key'),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('price_mail_events_mailbox_uid_uq').on(
      table.mailboxId,
      table.uidValidity,
      table.uid,
    ),
    index('price_mail_events_company_created_idx').on(table.companyId, table.createdAt),
    index('price_mail_events_mailbox_status_idx').on(table.mailboxId, table.status),
    check(
      'price_mail_events_status_check',
      sql`${table.status} in ('matched', 'ignored', 'error', 'duplicate')`,
    ),
    check('price_mail_events_uid_check', sql`${table.uid} > 0`),
    check('price_mail_events_uid_validity_check', sql`${table.uidValidity} > 0`),
    check(
      'price_mail_events_message_check',
      sql`length(${table.fromAddr}) <= 254 and length(${table.subject}) <= 1000`,
    ),
  ],
);

export type PriceMailEvent = typeof priceMailEvents.$inferSelect;
export type NewPriceMailEvent = typeof priceMailEvents.$inferInsert;

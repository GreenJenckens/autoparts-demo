import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';

export const PHOTO_LIBRARY_CHECK_STATUSES = [
  'not_checked',
  'connected',
  'blocked_external',
  'error',
] as const;

/** Настройки фото-сервера: API-ключ хранится отдельно (integration_secrets kind='photo'). */
export const photoLibrarySettings = pgTable(
  'photo_library_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    enabled: boolean('enabled').notNull().default(false),
    /** Публичный HTTPS-origin без пути/query/учётных данных; проверяется сервисом. */
    url: text('url'),
    lastCheckStatus: text('last_check_status').notNull().default('not_checked'),
    lastCheckAt: timestamp('last_check_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('photo_library_settings_company_uq').on(table.companyId),
    check(
      'photo_library_settings_status_check',
      sql`${table.lastCheckStatus} in ('not_checked', 'connected', 'blocked_external', 'error')`,
    ),
  ],
);

export type PhotoLibrarySetting = typeof photoLibrarySettings.$inferSelect;
export type NewPhotoLibrarySetting = typeof photoLibrarySettings.$inferInsert;

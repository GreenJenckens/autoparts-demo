import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { companies } from './companies.js';

/**
 * Сотрудники компании. Пароль — Argon2id-хэш; email хранится в нижнем регистре.
 *
 * Приглашение и сброс пароля живут на одноразовых токенах: в БД только
 * SHA-256 хэши (миграция 0005, контракт среза 5 §2.2).
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    passwordHash: text('password_hash'),
    name: text('name').notNull(),
    role: text('role').notNull().default('manager'),
    status: text('status').notNull().default('active'),
    /** SHA-256 хэш одноразового токена приглашения (сырой токен в БД не хранится). */
    inviteTokenHash: text('invite_token_hash'),
    /** Приглашение живёт 7 суток; null для активных/деактивированных. */
    inviteExpiresAt: timestamp('invite_expires_at', { withTimezone: true }),
    /** SHA-256 хэш одноразового токена сброса пароля (сырой токен в БД не хранится). */
    resetTokenHash: text('reset_token_hash'),
    /** Сброс пароля живёт 1 час. */
    resetExpiresAt: timestamp('reset_expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Уникальность email без учёта регистра.
    uniqueIndex('users_email_lower_uq').on(sql`lower(${table.email})`),
    index('users_company_id_idx').on(table.companyId),
    check('users_role_check', sql`${table.role} in ('owner', 'manager', 'accountant')`),
    check('users_status_check', sql`${table.status} in ('active', 'invited', 'deactivated')`),
    check('users_email_normalized_check', sql`${table.email} = lower(btrim(${table.email}))`),
    check(
      'users_active_password_check',
      sql`${table.status} <> 'active' or ${table.passwordHash} is not null`,
    ),
    // Инвариант приглашения: invited требует и хэш токена, и срок действия.
    check(
      'users_invited_invite_check',
      sql`${table.status} <> 'invited' or (${table.inviteTokenHash} is not null and ${table.inviteExpiresAt} is not null)`,
    ),
    // Инвариант сброса: хэш и срок действия заполняются/обнуляются вместе.
    check(
      'users_reset_pair_check',
      sql`(${table.resetTokenHash} is null) = (${table.resetExpiresAt} is null)`,
    ),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './users.js';

/**
 * TOTP-секрет пользователя (2FA). Секрет хранится только в зашифрованном виде
 * (AES-256-GCM, AAD = user_id + purpose); сырой секрет в БД не попадает.
 */
export const userTotp = pgTable(
  'user_totp',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** v1.<iv>.<tag>.<ciphertext>; scope — user_id. */
    secretCiphertext: text('secret_ciphertext').notNull(),
    /** null — секрет выдан, но 2FA ещё не подтверждена кодом. */
    enabledAt: timestamp('enabled_at', { withTimezone: true }),
    /** Последний принятый шаг TOTP: защита от повторного использования кода. */
    lastAcceptedStep: bigint('last_accepted_step', { mode: 'number' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('user_totp_ciphertext_check', sql`length(${table.secretCiphertext}) between 10 and 4096`),
    check(
      'user_totp_last_step_check',
      sql`${table.lastAcceptedStep} is null or ${table.lastAcceptedStep} >= 0`,
    ),
  ],
);

/** Одноразовый challenge после пароля: в БД только SHA-256 хэш токена. */
export const userTotpChallenges = pgTable(
  'user_totp_challenges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('user_totp_challenges_token_uq').on(table.tokenHash),
    index('user_totp_challenges_user_idx').on(table.userId, table.createdAt),
    check('user_totp_challenges_token_check', sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check('user_totp_challenges_attempts_check', sql`${table.attempts} between 0 and 10`),
    check('user_totp_challenges_expiry_check', sql`${table.expiresAt} > ${table.createdAt}`),
  ],
);

/** Одноразовые recovery-коды: в БД только SHA-256 хэши. */
export const userRecoveryCodes = pgTable(
  'user_recovery_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('user_recovery_codes_user_hash_uq').on(table.userId, table.codeHash),
    index('user_recovery_codes_user_idx').on(table.userId, table.createdAt),
    check('user_recovery_codes_hash_check', sql`${table.codeHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

export type UserTotp = typeof userTotp.$inferSelect;
export type UserRecoveryCode = typeof userRecoveryCodes.$inferSelect;

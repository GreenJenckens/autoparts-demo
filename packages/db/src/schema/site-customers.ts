import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';

/** Покупатель публичного сайта — отдельный контур от CRM-пользователей. */
export const siteCustomers = pgTable(
  'site_customers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    phone: text('phone').notNull(),
    status: text('status').notNull().default('pending'),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('site_customers_company_email_uq').on(table.companyId, sql`lower(${table.email})`),
    index('site_customers_company_created_idx').on(table.companyId, table.createdAt),
    check(
      'site_customers_status_check',
      sql`${table.status} in ('pending', 'active', 'blocked')`,
    ),
    check('site_customers_email_check', sql`length(btrim(${table.email})) between 3 and 320`),
    check('site_customers_phone_check', sql`length(btrim(${table.phone})) between 5 and 40`),
    check('site_customers_name_check', sql`length(btrim(${table.firstName})) between 1 and 120`),
    check('site_customers_last_name_check', sql`length(btrim(${table.lastName})) between 1 and 120`),
  ],
);

export type SiteCustomer = typeof siteCustomers.$inferSelect;
export type NewSiteCustomer = typeof siteCustomers.$inferInsert;

/** Cookie-сессия покупателя: в БД только SHA-256 токена. */
export const siteCustomerSessions = pgTable(
  'site_customer_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => siteCustomers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('site_customer_sessions_token_uq').on(table.tokenHash),
    index('site_customer_sessions_customer_idx').on(table.customerId),
    index('site_customer_sessions_expires_idx').on(table.expiresAt),
  ],
);

export type SiteCustomerSession = typeof siteCustomerSessions.$inferSelect;

/** Одноразовые токены подтверждения email / сброса пароля. */
export const siteCustomerTokens = pgTable(
  'site_customer_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => siteCustomers.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('site_customer_tokens_hash_uq').on(table.tokenHash),
    index('site_customer_tokens_customer_kind_idx').on(table.customerId, table.kind),
    check(
      'site_customer_tokens_kind_check',
      sql`${table.kind} in ('email_verify', 'password_reset')`,
    ),
  ],
);

export type SiteCustomerToken = typeof siteCustomerTokens.$inferSelect;

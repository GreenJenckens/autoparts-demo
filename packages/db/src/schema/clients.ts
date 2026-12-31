import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';

/** Клиент. Поиск по имени (lower) и телефону; version — оптимистичная блокировка. */
export const clients = pgTable(
  'clients',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    email: text('email'),
    note: text('note'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('clients_company_name_lower_idx').on(table.companyId, sql`lower(${table.name})`),
    index('clients_company_phone_idx').on(table.companyId, table.phone),
    check('clients_name_not_empty_check', sql`length(btrim(${table.name})) > 0`),
    check('clients_phone_not_empty_check', sql`length(btrim(${table.phone})) > 0`),
    check('clients_version_check', sql`${table.version} >= 1`),
  ],
);

export type Client = typeof clients.$inferSelect;
export type NewClient = typeof clients.$inferInsert;

import { sql } from 'drizzle-orm';
import {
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

/**
 * Подключение поставщика (настройки компании). Секретов в БД нет:
 * `settings` содержит только нечувствительные параметры (флаги, id способа
 * получения). Ключи API живут в env/secret store.
 */
export const supplierConnections = pgTable(
  'supplier_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    supplierId: text('supplier_id').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('supplier_connections_company_supplier_uq').on(table.companyId, table.supplierId),
    index('supplier_connections_company_idx').on(table.companyId),
    check(
      'supplier_connections_supplier_id_check',
      sql`${table.supplierId} in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt')`,
    ),
  ],
);

export type SupplierConnection = typeof supplierConnections.$inferSelect;
export type NewSupplierConnection = typeof supplierConnections.$inferInsert;

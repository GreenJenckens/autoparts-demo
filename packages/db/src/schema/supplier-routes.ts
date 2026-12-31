import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  time,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';

/** Литеральный фильтр include/exclude (Unicode NFC, без regex). */
export interface SupplierRouteLiteralFilterStored {
  include: string[];
  exclude: string[];
}

/** Сохранённые условия маршрута (миграция 0013). */
export interface SupplierRouteFiltersStored {
  brands: SupplierRouteLiteralFilterStored;
  articles: SupplierRouteLiteralFilterStored;
  description: SupplierRouteLiteralFilterStored;
  /** Копейки: нижняя граница включена, верхняя — нет. */
  purchasePrice: { from: number | null; to: number | null };
  /** Часы исходного минимального срока: [from, to). */
  sourceMinHours: { from: number | null; to: number | null };
}

export const EMPTY_SUPPLIER_ROUTE_FILTERS: SupplierRouteFiltersStored = {
  brands: { include: [], exclude: [] },
  articles: { include: [], exclude: [] },
  description: { include: [], exclude: [] },
  purchasePrice: { from: null, to: null },
  sourceMinHours: { from: null, to: null },
};

export const SUPPLIER_ROUTE_DELIVERY_MODES = ['supplier', 'fixed', 'add', 'text'] as const;
export type SupplierRouteDeliveryModeStored = (typeof SUPPLIER_ROUTE_DELIVERY_MODES)[number];

const EMPTY_FILTERS_SQL = sql`'{"brands":{"include":[],"exclude":[]},"articles":{"include":[],"exclude":[]},"description":{"include":[],"exclude":[]},"purchasePrice":{"from":null,"to":null},"sourceMinHours":{"from":null,"to":null}}'::jsonb`;

/**
 * Маршрут поставщика: как предложения подключения выглядят в проценке
 * (название/цвет/срок) и какие проходят фильтры (склады, бренды/артикулы,
 * описание, цена, срок). Настройки CRM, не меняют подключение и котировки.
 */
export const supplierRoutes = pgTable(
  'supplier_routes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    supplierId: text('supplier_id').notNull(),
    /** Код правила (для импорта/различения), уникален в рамках поставщика. */
    code: text('code'),
    name: text('name').notNull(),
    /** Активность (новая модель); legacy-флаг `active` синхронизируется при записи. */
    enabled: boolean('enabled').notNull().default(true),
    priority: integer('priority').notNull().default(0),
    warehouseIds: text('warehouse_ids').array().notNull().default(sql`'{}'::text[]`),
    filters: jsonb('filters').$type<SupplierRouteFiltersStored>().notNull().default(EMPTY_FILTERS_SQL),
    color: text('color'),
    deliveryMode: text('delivery_mode').notNull().default('supplier'),
    deliveryMinHours: integer('delivery_min_hours'),
    deliveryMaxHours: integer('delivery_max_hours'),
    deliveryText: text('delivery_text').notNull().default(''),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    // Legacy-поля контракта среза 2: сохраняются и заполняются из delivery.
    deliveryDaysMin: integer('delivery_days_min').notNull(),
    deliveryDaysMax: integer('delivery_days_max').notNull(),
    cutoffTime: time('cutoff_time'),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('supplier_routes_company_supplier_idx').on(table.companyId, table.supplierId),
    index('supplier_routes_company_active_idx')
      .on(table.companyId, table.priority, table.createdAt)
      .where(
        sql`${table.enabled} and ${table.active} and ${table.archivedAt} is null`,
      ),
    uniqueIndex('supplier_routes_company_supplier_code_uq')
      .on(table.companyId, table.supplierId, sql`lower(${table.code})`)
      .where(sql`${table.code} is not null`),
    check(
      'supplier_routes_supplier_id_check',
      sql`${table.supplierId} in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt')`,
    ),
    check('supplier_routes_delivery_days_check', sql`${table.deliveryDaysMin} >= 0 and ${table.deliveryDaysMax} >= ${table.deliveryDaysMin}`),
    check('supplier_routes_name_not_empty_check', sql`length(btrim(${table.name})) > 0`),
    check(
      'supplier_routes_delivery_mode_check',
      sql`${table.deliveryMode} in ('supplier', 'fixed', 'add', 'text')`,
    ),
    check(
      'supplier_routes_color_check',
      sql`${table.color} is null or ${table.color} ~ '^#[0-9a-fA-F]{6}$'`,
    ),
    check('supplier_routes_version_check', sql`${table.version} >= 1`),
    check(
      'supplier_routes_delivery_hours_check',
      sql`(${table.deliveryMinHours} is null or ${table.deliveryMinHours} >= 0)
        and (${table.deliveryMaxHours} is null or ${table.deliveryMaxHours} >= 0)
        and (${table.deliveryMinHours} is null or ${table.deliveryMaxHours} is null or ${table.deliveryMaxHours} >= ${table.deliveryMinHours})`,
    ),
    check(
      'supplier_routes_delivery_mode_values_check',
      sql`(${table.deliveryMode} not in ('fixed', 'add') or (${table.deliveryMinHours} is not null and ${table.deliveryMaxHours} is not null))
        and (${table.deliveryMode} <> 'text' or length(btrim(${table.deliveryText})) > 0)`,
    ),
    check(
      'supplier_routes_code_check',
      sql`${table.code} is null or ${table.code} ~ '^[A-Za-z0-9_-]{1,64}$'`,
    ),
  ],
);

export type SupplierRoute = typeof supplierRoutes.$inferSelect;
export type NewSupplierRoute = typeof supplierRoutes.$inferInsert;

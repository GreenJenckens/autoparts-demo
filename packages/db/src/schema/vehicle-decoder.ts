import { sql } from 'drizzle-orm';
import {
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
import { siteCustomers } from './site-customers.js';

/**
 * Справочник кодов кузова (frame/шасси) для собственного декодера.
 * Один код может соответствовать нескольким моделям/кузовам — поэтому строк
 * может быть несколько, а клиент подтверждает вариант.
 */
export const vehicleFramePrefixes = pgTable(
  'vehicle_frame_prefixes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    prefix: text('prefix').notNull(),
    make: text('make').notNull(),
    model: text('model').notNull(),
    generation: text('generation').notNull().default(''),
    bodyType: text('body_type'),
    yearsFrom: integer('years_from'),
    yearsTo: integer('years_to'),
    engine: text('engine'),
    drive: text('drive'),
    transmission: text('transmission'),
    /** Подсказка для сопоставления с моделью FAPI (например, «PRIUS»). */
    fapiModelName: text('fapi_model_name'),
    /** Код поколения в FAPI (например, «W3», «GK», «C25»). */
    fapiGenerationCode: text('fapi_generation_code'),
    confidence: text('confidence').notNull().default('probable'),
    sourceUrl: text('source_url'),
    notes: text('notes'),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('vehicle_frame_prefixes_identity_uq').on(
      table.prefix,
      table.make,
      table.model,
      table.generation,
    ),
    index('vehicle_frame_prefixes_prefix_idx').on(table.prefix),
    check('vehicle_frame_prefixes_prefix_check', sql`${table.prefix} ~ '^[A-Z0-9]{2,15}$'`),
    check(
      'vehicle_frame_prefixes_confidence_check',
      sql`${table.confidence} in ('verified', 'probable')`,
    ),
    check(
      'vehicle_frame_prefixes_years_check',
      sql`(${table.yearsFrom} is null or ${table.yearsFrom} between 1950 and 2100) and (${table.yearsTo} is null or ${table.yearsTo} between 1950 and 2100) and (${table.yearsFrom} is null or ${table.yearsTo} is null or ${table.yearsFrom} <= ${table.yearsTo})`,
    ),
    check('vehicle_frame_prefixes_make_check', sql`length(btrim(${table.make})) between 1 and 80`),
    check('vehicle_frame_prefixes_model_check', sql`length(btrim(${table.model})) between 1 and 120`),
  ],
);

export type VehicleFramePrefix = typeof vehicleFramePrefixes.$inferSelect;
export type NewVehicleFramePrefix = typeof vehicleFramePrefixes.$inferInsert;

/** Кэш ответов бесплатных VIN-декодеров. В БД только SHA-256 VIN. */
export const vehicleVinCache = pgTable(
  'vehicle_vin_cache',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    vinHash: text('vin_hash').notNull(),
    provider: text('provider').notNull().default('nhtsa'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('vehicle_vin_cache_company_hash_uq').on(table.companyId, table.vinHash),
    index('vehicle_vin_cache_expires_idx').on(table.expiresAt),
    check('vehicle_vin_cache_hash_check', sql`${table.vinHash} ~ '^[a-f0-9]{64}$'`),
  ],
);

export type VehicleVinCacheEntry = typeof vehicleVinCache.$inferSelect;

/** Автомобили покупателя в гараже сайта. */
export const siteCustomerVehicles = pgTable(
  'site_customer_vehicles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => siteCustomers.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    inputHash: text('input_hash').notNull(),
    inputLabel: text('input_label').notNull(),
    chassisCode: text('chassis_code'),
    make: text('make').notNull(),
    model: text('model').notNull(),
    generation: text('generation').notNull().default(''),
    bodyType: text('body_type'),
    yearsFrom: integer('years_from'),
    yearsTo: integer('years_to'),
    engine: text('engine'),
    drive: text('drive'),
    transmission: text('transmission'),
    confidence: text('confidence').notNull().default('probable'),
    sourceUrl: text('source_url'),
    fapiMakeId: integer('fapi_make_id'),
    fapiModelName: text('fapi_model_name'),
    fapiGenerationCode: text('fapi_generation_code'),
    fapiModelId: integer('fapi_model_id'),
    fapiModificationId: integer('fapi_modification_id'),
    label: text('label').notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('site_customer_vehicles_customer_hash_uq').on(table.customerId, table.inputHash),
    index('site_customer_vehicles_customer_idx').on(table.customerId, table.createdAt),
    check(
      'site_customer_vehicles_kind_check',
      sql`${table.kind} in ('vin', 'frame', 'manual')`,
    ),
    check(
      'site_customer_vehicles_confidence_check',
      sql`${table.confidence} in ('decoded', 'verified', 'probable')`,
    ),
    check(
      'site_customer_vehicles_years_check',
      sql`(${table.yearsFrom} is null or ${table.yearsFrom} between 1950 and 2100) and (${table.yearsTo} is null or ${table.yearsTo} between 1950 and 2100) and (${table.yearsFrom} is null or ${table.yearsTo} is null or ${table.yearsFrom} <= ${table.yearsTo})`,
    ),
    check('site_customer_vehicles_label_check', sql`length(btrim(${table.label})) between 1 and 200`),
  ],
);

export type SiteCustomerVehicle = typeof siteCustomerVehicles.$inferSelect;
export type NewSiteCustomerVehicle = typeof siteCustomerVehicles.$inferInsert;

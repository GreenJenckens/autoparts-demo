import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';

/**
 * Ценовой профиль: наценка в базисных пунктах, фиксированная надбавка в
 * копейках (bigint в БД, integer в API), округление вверх.
 * Один профиль по умолчанию на компанию — partial unique index.
 */
export const priceProfiles = pgTable(
  'price_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    markupBp: integer('markup_bp').notNull(),
    fixedKopecks: bigint('fixed_kopecks', { mode: 'number' }).notNull().default(0),
    rounding: text('rounding').notNull(),
    active: boolean('active').notNull().default(true),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('price_profiles_company_idx').on(table.companyId),
    uniqueIndex('price_profiles_default_uq')
      .on(table.companyId)
      .where(sql`${table.isDefault}`),
    check('price_profiles_rounding_check', sql`${table.rounding} in ('none', 'up_1', 'up_10', 'up_100')`),
    check('price_profiles_name_not_empty_check', sql`length(btrim(${table.name})) > 0`),
    check('price_profiles_markup_bp_check', sql`${table.markupBp} >= -10000`),
    check('price_profiles_fixed_kopecks_check', sql`${table.fixedKopecks} >= 0`),
    check('price_profiles_version_check', sql`${table.version} >= 1`),
  ],
);

export type PriceProfile = typeof priceProfiles.$inferSelect;
export type NewPriceProfile = typeof priceProfiles.$inferInsert;

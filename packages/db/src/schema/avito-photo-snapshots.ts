import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { avitoExportProfiles, avitoGenerations } from './avito-export.js';

const HASH64 = sql`~ '^[0-9a-f]{64}$'`;

/** Фото, реально включённые в candidate XML конкретной генерации (10I2). */
export const avitoPhotoSnapshots = pgTable(
  'avito_photo_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => avitoExportProfiles.id, { onDelete: 'cascade' }),
    generationId: uuid('generation_id')
      .notNull()
      .references(() => avitoGenerations.id, { onDelete: 'cascade' }),
    sha256: text('sha256').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    article: text('article').notNull(),
    brand: text('brand').notNull(),
    photoId: text('photo_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('avito_photo_snapshots_generation_sha_uq').on(table.generationId, table.sha256),
    index('avito_photo_snapshots_profile_sha_idx').on(table.profileId, table.sha256),
    index('avito_photo_snapshots_company_generation_idx').on(table.companyId, table.generationId),
    check('avito_photo_snapshots_sha_check', sql`${table.sha256} ${HASH64}`),
    check('avito_photo_snapshots_mime_check', sql`${table.mime} in ('image/jpeg', 'image/png', 'image/webp')`),
    check('avito_photo_snapshots_size_check', sql`${table.sizeBytes} > 0`),
    check('avito_photo_snapshots_article_check', sql`length(btrim(${table.article})) between 1 and 240`),
    check('avito_photo_snapshots_brand_check', sql`length(btrim(${table.brand})) between 1 and 160`),
  ],
);

export type AvitoPhotoSnapshot = typeof avitoPhotoSnapshots.$inferSelect;
export type NewAvitoPhotoSnapshot = typeof avitoPhotoSnapshots.$inferInsert;

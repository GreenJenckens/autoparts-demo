import { index, jsonb, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { priceProfiles } from './price-profiles.js';
import { users } from './users.js';

/** История изменений ценовых профилей: кто, когда, было/стало. */
export const priceProfileHistory = pgTable(
  'price_profile_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => priceProfiles.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    before: jsonb('before'),
    after: jsonb('after'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('price_profile_history_profile_idx').on(table.profileId, table.createdAt)],
);

export type PriceProfileHistoryEntry = typeof priceProfileHistory.$inferSelect;
export type NewPriceProfileHistoryEntry = typeof priceProfileHistory.$inferInsert;

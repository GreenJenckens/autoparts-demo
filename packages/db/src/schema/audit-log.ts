import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { users } from './users.js';

/**
 * Неизменяемая история действий: кто, что, когда, основание.
 * Пишется только на добавление; обновление/удаление не предусмотрено.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('audit_log_company_created_idx').on(table.companyId, table.createdAt),
    index('audit_log_action_idx').on(table.action),
    // Фильтр «по сотруднику» в журнале аудита (срез 5, §2.4).
    index('audit_log_company_actor_created_idx').on(
      table.companyId,
      table.actorUserId,
      table.createdAt,
    ),
  ],
);

export type AuditLogEntry = typeof auditLog.$inferSelect;
export type NewAuditLogEntry = typeof auditLog.$inferInsert;

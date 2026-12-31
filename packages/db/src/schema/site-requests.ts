import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { siteCustomers } from './site-customers.js';

/** Заявка на подбор детали с сайта: уходит в CRM, товар не резервируется. */
export const siteRequests = pgTable(
  'site_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').references(() => siteCustomers.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    email: text('email'),
    /** Автомобиль: VIN, марка/модель/год — как указал клиент. */
    vehicle: text('vehicle'),
    /** Что нужно: артикул или описание детали. */
    part: text('part').notNull(),
    comment: text('comment'),
    status: text('status').notNull().default('new'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('site_requests_company_created_idx').on(table.companyId, table.createdAt),
    index('site_requests_company_status_idx').on(table.companyId, table.status),
    check('site_requests_status_check', sql`${table.status} in ('new', 'in_progress', 'done', 'cancelled')`),
    check('site_requests_name_check', sql`length(btrim(${table.name})) between 1 and 200`),
    check('site_requests_phone_check', sql`length(btrim(${table.phone})) between 5 and 40`),
    check('site_requests_part_check', sql`length(btrim(${table.part})) between 2 and 500`),
  ],
);

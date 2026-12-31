import { sql } from 'drizzle-orm';
import {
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
import { users } from './users.js';

/**
 * Логический терминал Альфа-Банка P8 Bio (срез 10C1).
 *
 * В 10C — один терминал на компанию (`unique(company_id)`); физический TID
 * (`bank_terminal_id`) приходит позже с агентом и не доказывает связь.
 */
export const terminalSettings = pgTable(
  'terminal_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    workstation: text('workstation').notNull().default(''),
    comPort: text('com_port'),
    bankTerminalId: text('bank_terminal_id'),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('terminal_settings_company_uq').on(table.companyId),
    check('terminal_settings_name_check', sql`length(btrim(${table.name})) between 1 and 120`),
    check('terminal_settings_workstation_check', sql`length(${table.workstation}) <= 160`),
    check('terminal_settings_com_port_check', sql`${table.comPort} is null or length(${table.comPort}) <= 32`),
    check(
      'terminal_settings_bank_terminal_id_check',
      sql`${table.bankTerminalId} is null or length(${table.bankTerminalId}) <= 64`,
    ),
    check('terminal_settings_version_check', sql`${table.version} >= 1`),
  ],
);

export type TerminalSettings = typeof terminalSettings.$inferSelect;
export type NewTerminalSettings = typeof terminalSettings.$inferInsert;

/**
 * Одноразовые коды привязки рабочего места (TTL 600 с).
 * В БД только sha256(code); сам код показывается один раз владельцу.
 */
export const terminalPairings = pgTable(
  'terminal_pairings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    terminalId: uuid('terminal_id')
      .notNull()
      .references(() => terminalSettings.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    installationNonce: text('installation_nonce'),
    workstation: text('workstation'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('terminal_pairings_code_hash_uq').on(table.codeHash),
    index('terminal_pairings_company_expires_idx').on(table.companyId, table.expiresAt),
    check('terminal_pairings_code_hash_check', sql`${table.codeHash} ~ '^[0-9a-f]{64}$'`),
    check('terminal_pairings_expires_check', sql`${table.expiresAt} > ${table.createdAt}`),
    check(
      'terminal_pairings_installation_nonce_check',
      sql`${table.installationNonce} is null or length(${table.installationNonce}) between 16 and 200`,
    ),
  ],
);

export type TerminalPairing = typeof terminalPairings.$inferSelect;
export type NewTerminalPairing = typeof terminalPairings.$inferInsert;

/**
 * Зарегистрированные агенты рабочего места. Токен — только sha256; у компании
 * на терминал не более одного активного агента (partial unique).
 */
export const terminalAgents = pgTable(
  'terminal_agents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    terminalId: uuid('terminal_id')
      .notNull()
      .references(() => terminalSettings.id, { onDelete: 'cascade' }),
    agentTokenHash: text('agent_token_hash').notNull(),
    installationNonce: text('installation_nonce').notNull(),
    workstation: text('workstation'),
    agentVersion: text('agent_version'),
    driver: jsonb('driver').$type<Record<string, unknown>>(),
    terminalFacts: jsonb('terminal_facts').$type<Record<string, unknown>>(),
    capabilities: text('capabilities').array(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('terminal_agents_token_hash_uq').on(table.agentTokenHash),
    uniqueIndex('terminal_agents_one_active_uq')
      .on(table.companyId, table.terminalId)
      .where(sql`${table.revokedAt} is null`),
    index('terminal_agents_company_last_seen_idx').on(table.companyId, table.lastSeenAt),
    check('terminal_agents_token_hash_check', sql`${table.agentTokenHash} ~ '^[0-9a-f]{64}$'`),
    check(
      'terminal_agents_installation_nonce_check',
      sql`length(${table.installationNonce}) between 16 and 200`,
    ),
    check(
      'terminal_agents_workstation_check',
      sql`${table.workstation} is null or length(${table.workstation}) <= 160`,
    ),
    check(
      'terminal_agents_agent_version_check',
      sql`${table.agentVersion} is null or length(${table.agentVersion}) <= 100`,
    ),
  ],
);

export type TerminalAgent = typeof terminalAgents.$inferSelect;
export type NewTerminalAgent = typeof terminalAgents.$inferInsert;

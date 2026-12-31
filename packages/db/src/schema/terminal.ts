import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  bigint,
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
import { orders } from './orders.js';
import { payments, refunds } from './payments.js';
import { terminalAgents, terminalSettings } from './terminal-agent.js';
import { users } from './users.js';

/** Денежные операции, которые сервер 10C1 создаёт для терминала. */
export const TERMINAL_PROTOCOL_KINDS = ['purchase_card', 'purchase_sbp', 'refund', 'cancel'] as const;
export const TERMINAL_AGENT_STATES = [
  'queued',
  'claimed',
  'started',
  'approved',
  'declined',
  'cancelled',
  'failed',
  'unknown',
  'unsupported',
] as const;

/**
 * Команды терминала Альфа-Банка. Без ключей/адаптера — `blocked_external`;
 * успех фиксируется только по подтверждённому ответу провайдера.
 *
 * Срез 10C1 расширяет таблицу nullable-полями агентского протокола:
 * `status` остаётся финансовым статусом, `agent_state` — протокольным.
 * Существующие поля, checks и индексы не удаляются и не переименовываются.
 */
export const terminalCommands = pgTable(
  'terminal_commands',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'set null' }),
    refundId: uuid('refund_id').references(() => refunds.id, { onDelete: 'set null' }),
    provider: text('provider').notNull().default('alfa'),
    kind: text('kind').notNull(),
    amountKopecks: bigint('amount_kopecks', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('pending'),
    providerRef: text('provider_ref'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    // 10C1: nullable agent protocol fields (старые строки не ломаются).
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    terminalId: uuid('terminal_id').references(() => terminalSettings.id, { onDelete: 'set null' }),
    agentId: uuid('agent_id').references(() => terminalAgents.id, { onDelete: 'set null' }),
    protocolKind: text('protocol_kind'),
    agentState: text('agent_state'),
    contractId: text('contract_id'),
    claimTokenHash: text('claim_token_hash'),
    claimExpiresAt: timestamp('claim_expires_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    result: jsonb('result').$type<Record<string, unknown>>(),
    resultHash: text('result_hash'),
    sourceCommandId: uuid('source_command_id').references((): AnyPgColumn => terminalCommands.id, {
      onDelete: 'set null',
    }),
    sourceBankOperation: jsonb('source_bank_operation').$type<Record<string, unknown>>(),
    reportType: text('report_type'),
    requestId: uuid('request_id'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('terminal_commands_company_status_idx').on(table.companyId, table.status),
    index('terminal_commands_payment_idx').on(table.paymentId),
    index('terminal_commands_company_order_created_idx').on(
      table.companyId,
      table.orderId,
      table.createdAt,
    ),
    index('terminal_commands_company_agent_state_idx').on(table.companyId, table.agentState),
    index('terminal_commands_agent_idx').on(table.agentId),
    // Один денежный полёт на терминал (claimed/started).
    uniqueIndex('terminal_commands_one_in_flight_uq')
      .on(table.terminalId)
      .where(sql`${table.agentState} in ('claimed', 'started')`),
    // Идемпотентность создания команды.
    uniqueIndex('terminal_commands_company_request_uq')
      .on(table.companyId, table.requestId)
      .where(sql`${table.requestId} is not null`),
    // Защита от повторного учёта банковского результата.
    uniqueIndex('terminal_commands_provider_ref_uq')
      .on(table.provider, table.providerRef)
      .where(sql`${table.providerRef} is not null`),
    check('terminal_commands_provider_check', sql`${table.provider} = 'alfa'`),
    check('terminal_commands_kind_check', sql`${table.kind} in ('charge', 'refund', 'cancel')`),
    check(
      'terminal_commands_status_check',
      sql`${table.status} in ('pending', 'sent', 'succeeded', 'failed', 'unknown', 'cancelled', 'blocked_external')`,
    ),
    check('terminal_commands_amount_check', sql`${table.amountKopecks} > 0`),
    check(
      'terminal_commands_protocol_kind_check',
      sql`${table.protocolKind} is null or ${table.protocolKind} in ('purchase_card', 'purchase_sbp', 'refund', 'cancel')`,
    ),
    check(
      'terminal_commands_agent_state_check',
      sql`${table.agentState} is null or ${table.agentState} in ('queued', 'claimed', 'started', 'approved', 'declined', 'cancelled', 'failed', 'unknown', 'unsupported')`,
    ),
    check(
      'terminal_commands_claim_token_hash_check',
      sql`${table.claimTokenHash} is null or ${table.claimTokenHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'terminal_commands_result_hash_check',
      sql`${table.resultHash} is null or ${table.resultHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export type TerminalCommand = typeof terminalCommands.$inferSelect;
export type NewTerminalCommand = typeof terminalCommands.$inferInsert;

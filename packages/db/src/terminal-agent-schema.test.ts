import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  terminalAgents,
  terminalPairings,
  terminalSettings,
} from './schema/terminal-agent.js';
import {
  TERMINAL_AGENT_STATES,
  TERMINAL_PROTOCOL_KINDS,
  terminalCommands,
} from './schema/terminal.js';

function configOf(table: PgTable) {
  return getTableConfig(table);
}

function columnOf(table: PgTable, name: string): PgColumn {
  const column = configOf(table).columns.find((candidate) => candidate.name === name);

  if (column === undefined) {
    throw new Error(`Колонка ${name} не найдена`);
  }

  return column;
}

describe('схема терминального агента (миграция 0012)', () => {
  it('создаёт terminal_settings / terminal_pairings / terminal_agents', () => {
    expect([terminalSettings, terminalPairings, terminalAgents].map((table) => configOf(table).name)).toEqual(
      ['terminal_settings', 'terminal_pairings', 'terminal_agents'],
    );

    expect(columnOf(terminalSettings, 'company_id').notNull).toBe(true);
    expect(columnOf(terminalSettings, 'name').notNull).toBe(true);
    expect(columnOf(terminalSettings, 'version').default).toBe(1);
    expect(columnOf(terminalPairings, 'code_hash').notNull).toBe(true);
    expect(columnOf(terminalPairings, 'expires_at').notNull).toBe(true);
    expect(columnOf(terminalAgents, 'agent_token_hash').notNull).toBe(true);
    expect(columnOf(terminalAgents, 'installation_nonce').notNull).toBe(true);
    expect(columnOf(terminalAgents, 'revoked_at').notNull).toBe(false);

    const settingsUnique = configOf(terminalSettings).indexes.some(
      (index) => index.config.name === 'terminal_settings_company_uq' && index.config.unique,
    );
    expect(settingsUnique).toBe(true);

    const pairingUnique = configOf(terminalPairings).indexes.some(
      (index) => index.config.name === 'terminal_pairings_code_hash_uq' && index.config.unique,
    );
    expect(pairingUnique).toBe(true);

    const oneActive = configOf(terminalAgents).indexes.find(
      (index) => index.config.name === 'terminal_agents_one_active_uq',
    );
    expect(oneActive?.config.unique).toBe(true);
    expect(oneActive?.config.where).toBeDefined();
    expect(oneActive?.config.columns.map((column) => (column as PgColumn).name)).toEqual([
      'company_id',
      'terminal_id',
    ]);
  });

  it('расширяет terminal_commands nullable-полями агентского протокола', () => {
    for (const name of [
      'order_id',
      'terminal_id',
      'agent_id',
      'protocol_kind',
      'agent_state',
      'contract_id',
      'claim_token_hash',
      'claim_expires_at',
      'expires_at',
      'started_at',
      'finished_at',
      'result',
      'result_hash',
      'source_command_id',
      'source_bank_operation',
      'report_type',
      'request_id',
      'created_by',
    ]) {
      expect(columnOf(terminalCommands, name).notNull).toBe(false);
    }

    expect(columnOf(terminalCommands, 'result').columnType).toBe('PgJsonb');
    expect(columnOf(terminalCommands, 'source_bank_operation').columnType).toBe('PgJsonb');
    expect(TERMINAL_PROTOCOL_KINDS).toEqual(['purchase_card', 'purchase_sbp', 'refund', 'cancel']);
    expect(TERMINAL_AGENT_STATES).toContain('queued');
    expect(TERMINAL_AGENT_STATES).toContain('unsupported');

    const uniqueIndexes = configOf(terminalCommands).indexes.filter((index) => index.config.unique);
    const names = uniqueIndexes.map((index) => index.config.name);

    expect(names).toEqual(
      expect.arrayContaining([
        'terminal_commands_one_in_flight_uq',
        'terminal_commands_company_request_uq',
        'terminal_commands_provider_ref_uq',
      ]),
    );
  });

  it('старые checks terminal_commands сохранены', () => {
    const checks = configOf(terminalCommands).checks.map((check) => check.name);

    expect(checks).toEqual(
      expect.arrayContaining([
        'terminal_commands_provider_check',
        'terminal_commands_kind_check',
        'terminal_commands_status_check',
        'terminal_commands_amount_check',
        'terminal_commands_protocol_kind_check',
        'terminal_commands_agent_state_check',
      ]),
    );
  });
});

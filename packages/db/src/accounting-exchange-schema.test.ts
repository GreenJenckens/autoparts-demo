import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  ACCOUNTING_EXCHANGE_STATUSES,
  accountingExchangePackages,
  accountingExchangeSettings,
} from './schema/accounting-exchange.js';

function configOf(table: PgTable) {
  return getTableConfig(table);
}

function columnOf(table: PgTable, name: string): PgColumn {
  const column = configOf(table).columns.find((candidate) => candidate.name === name);

  if (column === undefined) throw new Error(`Колонка ${name} не найдена`);

  return column;
}

function indexNames(table: PgTable): string[] {
  return configOf(table).indexes.map((index) => index.config.name ?? '');
}

describe('схема обмена с 1С (миграция 0018)', () => {
  it('создаёт settings и packages', () => {
    expect(
      [accountingExchangeSettings, accountingExchangePackages].map(
        (table) => configOf(table).name,
      ),
    ).toEqual(['accounting_exchange_settings', 'accounting_exchange_packages']);
    expect(ACCOUNTING_EXCHANGE_STATUSES).toEqual(['not_connected']);
  });

  it('settings: одна запись на company, revision, статус not_connected', () => {
    expect(indexNames(accountingExchangeSettings)).toContain(
      'accounting_exchange_settings_company_uq',
    );
    expect(columnOf(accountingExchangeSettings, 'revision').default).toBe(0);
    expect(columnOf(accountingExchangeSettings, 'definition').columnType).toBe('PgJsonb');
    expect(columnOf(accountingExchangeSettings, 'status').default).toBe('not_connected');
    expect(configOf(accountingExchangeSettings).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'accounting_exchange_settings_revision_check',
        'accounting_exchange_settings_status_check',
      ]),
    );
  });

  it('packages: idempotency unique(company,request), хэши, период, snapshot', () => {
    expect(indexNames(accountingExchangePackages)).toEqual(
      expect.arrayContaining([
        'accounting_exchange_packages_company_request_uq',
        'accounting_exchange_packages_company_created_idx',
      ]),
    );
    expect(columnOf(accountingExchangePackages, 'snapshot').columnType).toBe('PgJsonb');
    expect(columnOf(accountingExchangePackages, 'request_hash').columnType).toBe('PgText');
    expect(columnOf(accountingExchangePackages, 'period_from').columnType).toBe('PgDateString');
    expect(columnOf(accountingExchangePackages, 'event_count').notNull).toBe(true);
    expect(configOf(accountingExchangePackages).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'accounting_exchange_packages_request_hash_check',
        'accounting_exchange_packages_content_hash_check',
        'accounting_exchange_packages_period_check',
      ]),
    );
  });
});

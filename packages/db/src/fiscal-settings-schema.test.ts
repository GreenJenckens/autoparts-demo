import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { fiscalReceipts, fiscalSettings } from './schema/fiscal.js';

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

function indexColumnName(column: unknown): string | null {
  if (typeof column === 'object' && column !== null && 'name' in column) {
    const name = (column as { name?: unknown }).name;

    return typeof name === 'string' ? name : null;
  }

  return null;
}

describe('схема fiscal_settings (миграция 0011)', () => {
  it('таблица настроек с company_id как PK и version по умолчанию 1', () => {
    expect(configOf(fiscalSettings).name).toBe('fiscal_settings');
    expect(columnOf(fiscalSettings, 'company_id').primary).toBe(true);
    expect(columnOf(fiscalSettings, 'enabled').notNull).toBe(true);
    expect(columnOf(fiscalSettings, 'enabled').default).toBe(false);
    expect(columnOf(fiscalSettings, 'version').notNull).toBe(true);
    expect(columnOf(fiscalSettings, 'version').default).toBe(1);
    expect(columnOf(fiscalSettings, 'fiscal_responsibility').default).toBe('unset');
    expect(columnOf(fiscalSettings, 'payment_address').notNull).toBe(false);
    expect(columnOf(fiscalSettings, 'company_inn').notNull).toBe(false);
    expect(columnOf(fiscalSettings, 'sno').notNull).toBe(false);
    expect(columnOf(fiscalSettings, 'default_vat').notNull).toBe(false);
    expect(columnOf(fiscalSettings, 'last_checked_at').notNull).toBe(false);
  });

  it('CHECK-инварианты: ИНН, СНО, НДС, ответственность, статус проверки', () => {
    const checks = configOf(fiscalSettings).checks.map((check) => check.name);

    expect(checks).toEqual(
      expect.arrayContaining([
        'fiscal_settings_responsibility_check',
        'fiscal_settings_sno_check',
        'fiscal_settings_vat_check',
        'fiscal_settings_inn_check',
        'fiscal_settings_payment_address_check',
        'fiscal_settings_check_status_check',
        'fiscal_settings_version_check',
      ]),
    );
  });
});

describe('расширение fiscal_receipts (миграция 0011)', () => {
  it('новые поля журнала/предпросмотра/отправки nullable', () => {
    for (const name of [
      'purpose',
      'preview',
      'preview_hash',
      'task_id',
      'provider_state',
      'fiscal_data',
      'request_id',
      'dispatched_at',
      'last_synced_at',
      'error_message',
    ]) {
      expect(columnOf(fiscalReceipts, name).notNull).toBe(false);
    }

    expect(columnOf(fiscalReceipts, 'preview').columnType).toBe('PgJsonb');
    expect(columnOf(fiscalReceipts, 'fiscal_data').columnType).toBe('PgJsonb');
    expect(columnOf(fiscalReceipts, 'request_id').columnType).toBe('PgUUID');
  });

  it('partial unique(company_id, request_id) и расширенный status CHECK', () => {
    const uniqueIndex = configOf(fiscalReceipts).indexes.find(
      (index) => index.config.name === 'fiscal_receipts_company_request_uq',
    );

    expect(uniqueIndex?.config.unique).toBe(true);
    expect(uniqueIndex?.config.columns.map(indexColumnName)).toEqual(['company_id', 'request_id']);
    expect(uniqueIndex?.config.where).toBeDefined();

    const checks = configOf(fiscalReceipts).checks.map((check) => check.name);
    expect(checks).toEqual(
      expect.arrayContaining([
        'fiscal_receipts_status_check',
        'fiscal_receipts_purpose_check',
        'fiscal_receipts_amount_check',
        'fiscal_receipts_kind_check',
        'fiscal_receipts_provider_check',
      ]),
    );
  });
});

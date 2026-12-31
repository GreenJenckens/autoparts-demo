import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { integrationSecrets } from './schema/integration-secrets.js';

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

describe('схема integration_secrets (миграция 0010)', () => {
  it('таблица с обязательными полями и key_version по умолчанию 1', () => {
    expect(configOf(integrationSecrets).name).toBe('integration_secrets');
    expect(columnOf(integrationSecrets, 'company_id').notNull).toBe(true);
    expect(columnOf(integrationSecrets, 'kind').notNull).toBe(true);
    expect(columnOf(integrationSecrets, 'integration_id').notNull).toBe(true);
    expect(columnOf(integrationSecrets, 'ciphertext').notNull).toBe(true);
    expect(columnOf(integrationSecrets, 'key_version').notNull).toBe(true);
    expect(columnOf(integrationSecrets, 'key_version').default).toBe(1);
    expect(columnOf(integrationSecrets, 'created_at').notNull).toBe(true);
    expect(columnOf(integrationSecrets, 'updated_at').notNull).toBe(true);
  });

  it('unique(company, kind, integration_id) и индекс по company+kind', () => {
    const indexes = configOf(integrationSecrets).indexes;
    const unique = indexes.find(
      (index) => index.config.name === 'integration_secrets_company_kind_integration_uq',
    );
    expect(unique?.config.unique).toBe(true);
    expect(unique?.config.columns.map(indexColumnName)).toEqual([
      'company_id',
      'kind',
      'integration_id',
    ]);

    const lookup = indexes.find((index) => index.config.name === 'integration_secrets_company_kind_idx');
    expect(lookup?.config.unique).toBe(false);
    expect(lookup?.config.columns.map(indexColumnName)).toEqual(['company_id', 'kind']);
  });

  it('CHECK-инварианты: kind, integration_id, key_version, ciphertext', () => {
    const checks = configOf(integrationSecrets).checks.map((check) => check.name);

    expect(checks).toEqual(
      expect.arrayContaining([
        'integration_secrets_kind_check',
        'integration_secrets_integration_id_check',
        'integration_secrets_key_version_check',
        'integration_secrets_ciphertext_check',
      ]),
    );
  });
});

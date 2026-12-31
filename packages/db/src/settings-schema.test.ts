import { is } from 'drizzle-orm';
import { PgTable, getTableConfig, type PgColumn } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { apiKeys } from './schema/api-keys.js';
import { auditLog } from './schema/audit-log.js';
import { LEGAL_FORMS, companies } from './schema/companies.js';
import { users } from './schema/users.js';
import { schema } from './schema-registry.js';

function configOf(table: PgTable) {
  return getTableConfig(table);
}

function columnOf(table: PgTable, name: string): PgColumn {
  const column = configOf(table).columns.find((candidate) => candidate.name === name);

  if (column === undefined) {
    throw new Error(`Колонка ${name} не найдена в ${configOf(table).name}`);
  }

  return column;
}

function checkNames(table: PgTable): string[] {
  return configOf(table).checks.map((check) => check.name);
}

function timestampFlags(table: PgTable, name: string) {
  const column = columnOf(table, name) as unknown as { withTimezone: boolean; columnType: string };

  return { withTimezone: column.withTimezone, columnType: column.columnType };
}

describe('схема БД среза 5 — миграция 0005', () => {
  it('в реестре ровно 72 таблицы (71 + site_catalog_cache task-141)', () => {
    const tables: PgTable[] = [];

    for (const value of Object.values(schema)) {
      if (is(value as unknown, PgTable)) {
        tables.push(value as PgTable);
      }
    }

    const names = [...new Set(tables.map((table) => configOf(table).name))];

    expect(names).toHaveLength(72);
    expect(names).toContain('avito_photo_snapshots');
    expect(names).toContain('fapi_photo_cache');
    expect(names).toContain('site_customers');
    expect(names).toContain('site_customer_sessions');
    expect(names).toContain('site_customer_tokens');
    expect(names).toContain('site_catalog_cache');
    expect(names).toContain('photo_library_settings');
    expect(names).toContain('purchase_accounting_profiles');
    expect(names).toContain('finance_fee_settings');
    expect(names).toContain('accounting_exchange_settings');
    expect(names).toContain('avito_export_profiles');
    expect(names).toContain('price_mailboxes');
    expect(names).toContain('supplier_price_sources');
    expect(names).toContain('api_keys');
    expect(names).toContain('worker_heartbeats');
    expect(names).toContain('fiscal_settings');
  });

  it('companies: реквизиты ООО/ИП из §2.1 с типами и значениями по умолчанию', () => {
    expect(LEGAL_FORMS).toEqual(['ooo', 'ip']);
    expect(columnOf(companies, 'legal_form').columnType).toBe('PgText');
    expect(columnOf(companies, 'legal_form').notNull).toBe(true);
    expect(columnOf(companies, 'legal_form').default).toBe('ooo');
    expect(columnOf(companies, 'timezone').default).toBe('Etc/GMT-6');
    expect(columnOf(companies, 'timezone').notNull).toBe(true);
    expect(columnOf(companies, 'version').columnType).toBe('PgInteger');
    expect(columnOf(companies, 'version').notNull).toBe(true);
    expect(columnOf(companies, 'version').default).toBe(1);

    for (const nullable of [
      'full_name',
      'kpp',
      'ogrn',
      'ogrnip',
      'legal_address',
      'actual_address',
      'phone',
      'email',
      'website',
      'bank_name',
      'bank_bik',
      'bank_account',
      'bank_corr_account',
      'signatory_name',
      'signatory_title',
    ]) {
      expect(columnOf(companies, nullable).notNull).toBe(false);
    }

    expect(columnOf(companies, 'updated_at').notNull).toBe(true);
    expect(timestampFlags(companies, 'updated_at')).toEqual({
      withTimezone: true,
      columnType: 'PgTimestamp',
    });
  });

  it('companies: CHECK legal_form, version >= 1 и форматы реквизитов', () => {
    const names = checkNames(companies);

    expect(names).toEqual(
      expect.arrayContaining([
        'companies_legal_form_check',
        'companies_version_check',
        'companies_inn_format_check',
        'companies_kpp_format_check',
        'companies_ogrn_format_check',
        'companies_ogrnip_format_check',
        'companies_bank_bik_format_check',
        'companies_bank_account_format_check',
        'companies_bank_corr_account_format_check',
        'companies_email_normalized_check',
      ]),
    );
  });

  it('users: поля приглашения и сброса + инварианты §2.2', () => {
    for (const name of ['invite_expires_at', 'reset_token_hash', 'reset_expires_at']) {
      expect(columnOf(users, name).notNull).toBe(false);
    }

    expect(timestampFlags(users, 'invite_expires_at')).toEqual({
      withTimezone: true,
      columnType: 'PgTimestamp',
    });
    expect(timestampFlags(users, 'reset_expires_at')).toEqual({
      withTimezone: true,
      columnType: 'PgTimestamp',
    });
    expect(columnOf(users, 'reset_token_hash').columnType).toBe('PgText');

    expect(checkNames(users)).toEqual(
      expect.arrayContaining(['users_invited_invite_check', 'users_reset_pair_check']),
    );
  });

  it('api_keys: uuid pk, company cascade, created_by set null, unique key_hash, scopes text[]', () => {
    const cfg = configOf(apiKeys);

    expect(cfg.name).toBe('api_keys');
    expect(columnOf(apiKeys, 'id').primary).toBe(true);
    expect(columnOf(apiKeys, 'id').columnType).toBe('PgUUID');
    expect(columnOf(apiKeys, 'name').notNull).toBe(true);
    expect(columnOf(apiKeys, 'prefix').notNull).toBe(true);
    expect(columnOf(apiKeys, 'key_hash').notNull).toBe(true);
    expect(columnOf(apiKeys, 'scopes').columnType).toBe('PgArray');
    expect(columnOf(apiKeys, 'scopes').notNull).toBe(true);
    expect(columnOf(apiKeys, 'last_used_at').notNull).toBe(false);
    expect(columnOf(apiKeys, 'revoked_at').notNull).toBe(false);

    const hashIndex = cfg.indexes.find((index) => index.config.name === 'api_keys_key_hash_uq');
    expect(hashIndex?.config.unique).toBe(true);

    const companyIndex = cfg.indexes.find(
      (index) => index.config.name === 'api_keys_company_created_idx',
    );
    expect(companyIndex?.config.columns.map((column) => (column as PgColumn).name)).toEqual([
      'company_id',
      'created_at',
    ]);

    const companyFk = cfg.foreignKeys.find(
      (foreignKey) => foreignKey.getName() === 'api_keys_company_id_companies_id_fk',
    );
    expect(companyFk?.onDelete).toBe('cascade');
    expect(getTableConfig(companyFk?.reference().foreignTable as PgTable).name).toBe('companies');

    const authorFk = cfg.foreignKeys.find(
      (foreignKey) => foreignKey.getName() === 'api_keys_created_by_user_id_users_id_fk',
    );
    expect(authorFk?.onDelete).toBe('set null');
    expect(getTableConfig(authorFk?.reference().foreignTable as PgTable).name).toBe('users');

    expect(checkNames(apiKeys)).toEqual(
      expect.arrayContaining(['api_keys_name_not_empty_check', 'api_keys_scopes_not_empty_check']),
    );
  });

  it('audit_log: индекс фильтра по сотруднику (company_id, actor_user_id, created_at)', () => {
    const index = configOf(auditLog).indexes.find(
      (candidate) => candidate.config.name === 'audit_log_company_actor_created_idx',
    );

    expect(index).toBeDefined();
    expect(index?.config.columns.map((column) => (column as PgColumn).name)).toEqual([
      'company_id',
      'actor_user_id',
      'created_at',
    ]);
  });
});

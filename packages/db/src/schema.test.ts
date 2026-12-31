import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { auditLog, companies, jobQueue, sessions, users } from './schema/index.js';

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

function indexOf(table: PgTable, name: string) {
  const index = configOf(table).indexes.find((candidate) => candidate.config.name === name);

  if (index === undefined) {
    throw new Error(`Индекс ${name} не найден в ${configOf(table).name}`);
  }

  return index;
}

function timestampFlags(table: PgTable, name: string) {
  const column = columnOf(table, name) as unknown as { withTimezone: boolean; columnType: string };

  return { withTimezone: column.withTimezone, columnType: column.columnType };
}

describe('схема БД среза 1', () => {
  it('содержит ровно пять таблиц контракта', () => {
    expect([companies, users, sessions, auditLog, jobQueue].map((table) => configOf(table).name)).toEqual(
      ['companies', 'users', 'sessions', 'audit_log', 'job_queue'],
    );
  });

  it('companies: uuid pk, обязательное имя, nullable ИНН, timestamptz, singleton-индекс', () => {
    const cfg = configOf(companies);

    expect(columnOf(companies, 'id').primary).toBe(true);
    expect(columnOf(companies, 'id').columnType).toBe('PgUUID');
    expect(columnOf(companies, 'id').hasDefault).toBe(true);
    expect(columnOf(companies, 'name').notNull).toBe(true);
    expect(columnOf(companies, 'inn').notNull).toBe(false);
    expect(timestampFlags(companies, 'created_at')).toEqual({
      withTimezone: true,
      columnType: 'PgTimestamp',
    });
    expect(columnOf(companies, 'created_at').notNull).toBe(true);

    const singleton = indexOf(companies, 'companies_singleton_uq');
    expect(singleton.config.unique).toBe(true);
    expect(cfg.checks.map((check) => check.name)).toContain('companies_name_not_empty_check');
  });

  it('users: uuid, company_id fk cascade, password_hash nullable, role/status с CHECK', () => {
    const cfg = configOf(users);

    expect(columnOf(users, 'id').primary).toBe(true);
    expect(columnOf(users, 'id').columnType).toBe('PgUUID');
    expect(columnOf(users, 'id').hasDefault).toBe(true);
    expect(columnOf(users, 'password_hash').notNull).toBe(false);
    expect(columnOf(users, 'name').notNull).toBe(true);
    expect(columnOf(users, 'role').default).toBe('manager');
    expect(columnOf(users, 'status').default).toBe('active');

    expect(cfg.checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'users_role_check',
        'users_status_check',
        'users_email_normalized_check',
        'users_active_password_check',
      ]),
    );

    const fk = cfg.foreignKeys.find((foreignKey) => foreignKey.getName() === 'users_company_id_companies_id_fk');
    expect(fk).toBeDefined();
    expect(fk?.onDelete).toBe('cascade');
    expect(fk?.reference().columns.map((column) => column.name)).toEqual(['company_id']);
    expect(getTableConfig(fk?.reference().foreignTable as PgTable).name).toBe('companies');
  });

  it('users: уникальный индекс по lower(email)', () => {
    const emailIndex = indexOf(users, 'users_email_lower_uq');

    expect(emailIndex.config.unique).toBe(true);
    expect(emailIndex.config.columns).toHaveLength(1);
    // Выражение lower(email) задано через SQL, а не колонкой — это и есть
    // уникальность без учёта регистра.
    expect(emailIndex.config.columns[0]?.constructor.name).toBe('SQL');
  });

  it('users: created_at/updated_at — timestamptz not null', () => {
    for (const name of ['created_at', 'updated_at']) {
      expect(timestampFlags(users, name)).toEqual({ withTimezone: true, columnType: 'PgTimestamp' });
      expect(columnOf(users, name).notNull).toBe(true);
    }
  });

  it('sessions: уникальный token_hash, expires_at timestamptz, fk cascade, revoked_at nullable', () => {
    const cfg = configOf(sessions);
    const tokenIndex = indexOf(sessions, 'sessions_token_hash_uq');

    expect(tokenIndex.config.unique).toBe(true);
    expect(timestampFlags(sessions, 'expires_at')).toEqual({
      withTimezone: true,
      columnType: 'PgTimestamp',
    });
    expect(columnOf(sessions, 'expires_at').notNull).toBe(true);
    expect(columnOf(sessions, 'revoked_at').notNull).toBe(false);
    expect(columnOf(sessions, 'token_hash').notNull).toBe(true);

    const fk = cfg.foreignKeys.find((foreignKey) => foreignKey.getName() === 'sessions_user_id_users_id_fk');
    expect(fk?.onDelete).toBe('cascade');
  });

  it('audit_log: jsonb metadata по умолчанию {}, nullable actor, fk set null', () => {
    const cfg = configOf(auditLog);

    expect(columnOf(auditLog, 'metadata').columnType).toBe('PgJsonb');
    expect(columnOf(auditLog, 'metadata').default).toEqual({});
    expect(columnOf(auditLog, 'actor_user_id').notNull).toBe(false);

    const fk = cfg.foreignKeys.find(
      (foreignKey) => foreignKey.getName() === 'audit_log_actor_user_id_users_id_fk',
    );
    expect(fk?.onDelete).toBe('set null');
  });

  it('job_queue: заготовка очереди с attempts=0 и nullable locked_at', () => {
    expect(columnOf(jobQueue, 'attempts').columnType).toBe('PgInteger');
    expect(columnOf(jobQueue, 'attempts').default).toBe(0);
    expect(columnOf(jobQueue, 'attempts').notNull).toBe(true);
    expect(columnOf(jobQueue, 'locked_at').notNull).toBe(false);
    expect(timestampFlags(jobQueue, 'run_at')).toEqual({
      withTimezone: true,
      columnType: 'PgTimestamp',
    });
  });
});

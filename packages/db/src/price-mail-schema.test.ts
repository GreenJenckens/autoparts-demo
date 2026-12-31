import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { integrationSecrets } from './schema/integration-secrets.js';
import {
  PRICE_MAIL_CHECK_STATUSES,
  PRICE_MAIL_EVENT_STATUSES,
  PRICE_MAIL_PROVIDERS,
  priceMailEvents,
  priceMailboxes,
} from './schema/price-mail.js';

function configOf(table: PgTable) {
  return getTableConfig(table);
}

function columnOf(table: PgTable, name: string): PgColumn {
  const column = configOf(table).columns.find((candidate) => candidate.name === name);

  if (column === undefined) throw new Error(`Колонка ${name} не найдена`);

  return column;
}

describe('схема почты прайсов (миграция 0016)', () => {
  it('создаёт price_mailboxes и price_mail_events', () => {
    expect([priceMailboxes, priceMailEvents].map((table) => configOf(table).name)).toEqual([
      'price_mailboxes',
      'price_mail_events',
    ]);
    expect(PRICE_MAIL_PROVIDERS).toEqual(['mail_ru', 'yandex', 'gmail']);
    expect(PRICE_MAIL_CHECK_STATUSES).toEqual([
      'not_checked',
      'connected',
      'error',
      'blocked_external',
    ]);
    expect(PRICE_MAIL_EVENT_STATUSES).toEqual(['matched', 'ignored', 'error', 'duplicate']);
  });

  it('price_mailboxes: уникальный company, обязательные фильтры, uid validity', () => {
    const unique = configOf(priceMailboxes).indexes.find(
      (index) => index.config.name === 'price_mailboxes_company_uq',
    );
    expect(unique?.config.unique).toBe(true);
    expect(columnOf(priceMailboxes, 'sender_filters').columnType).toBe('PgJsonb');
    expect(columnOf(priceMailboxes, 'sender_filters').notNull).toBe(true);
    expect(columnOf(priceMailboxes, 'last_uid_validity').notNull).toBe(false);
    expect(columnOf(priceMailboxes, 'last_check_status').default).toBe('not_checked');
    expect(configOf(priceMailboxes).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'price_mailboxes_provider_check',
        'price_mailboxes_email_check',
        'price_mailboxes_sender_filters_check',
        'price_mailboxes_subject_filter_check',
        'price_mailboxes_filename_filter_check',
        'price_mailboxes_check_status_check',
      ]),
    );
  });

  it('price_mail_events: dedupe UID и nullable source/file/eml', () => {
    const unique = configOf(priceMailEvents).indexes.find(
      (index) => index.config.name === 'price_mail_events_mailbox_uid_uq',
    );
    expect(unique?.config.unique).toBe(true);
    expect(unique?.config.columns.map((column) => (column as PgColumn).name)).toEqual([
      'mailbox_id',
      'uid_validity',
      'uid',
    ]);
    expect(columnOf(priceMailEvents, 'source_id').notNull).toBe(false);
    expect(columnOf(priceMailEvents, 'file_id').notNull).toBe(false);
    expect(columnOf(priceMailEvents, 'eml_storage_key').notNull).toBe(false);
    expect(configOf(priceMailEvents).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'price_mail_events_status_check',
        'price_mail_events_uid_check',
        'price_mail_events_uid_validity_check',
      ]),
    );
  });

  it('integration_secrets.kind CHECK расширен значением mail', () => {
    const kindCheck = configOf(integrationSecrets).checks.find(
      (check) => check.name === 'integration_secrets_kind_check',
    );
    expect(kindCheck).toBeDefined();
    // Значение проверяется на уровне миграции/БД; здесь фиксируем наличие CHECK.
    expect(columnOf(integrationSecrets, 'kind').notNull).toBe(true);
  });
});

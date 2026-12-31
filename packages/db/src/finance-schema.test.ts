import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  FISCAL_STATUSES,
  FINANCIAL_ACCOUNTS,
  FINANCIAL_ENTRY_KINDS,
  MANUAL_PAYMENT_METHODS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_ACCOUNT,
  PAYMENT_STATUSES,
  REFUND_STATUSES,
  TERMINAL_COMMAND_STATUSES,
  TERMINAL_PROVIDERS,
} from './schema/finance-constants.js';
import {
  financialCategories,
  financialEntries,
  fiscalReceipts,
  payments,
  refunds,
  terminalCommands,
} from './schema/index.js';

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

function checkNames(table: PgTable): string[] {
  return configOf(table).checks.map((check) => check.name);
}

function indexColumnName(column: unknown): string | null {
  if (typeof column === 'object' && column !== null && 'name' in column) {
    const name = (column as { name?: unknown }).name;

    return typeof name === 'string' ? name : null;
  }

  return null;
}

function indexColumnNames(index: ReturnType<typeof indexOf>): Array<string | null> {
  return index.config.columns.map(indexColumnName);
}

describe('константы финансов', () => {
  it('методы, статусы и счета соответствуют контракту', () => {
    expect(PAYMENT_METHODS).toEqual([
      'cash',
      'bank_transfer',
      'terminal_card',
      'sbp',
      'online_acquiring',
    ]);
    expect(MANUAL_PAYMENT_METHODS).toEqual(['cash', 'bank_transfer']);
    expect(PAYMENT_STATUSES).toEqual(['pending', 'succeeded', 'failed', 'unknown', 'cancelled']);
    expect(REFUND_STATUSES).toContain('blocked_external');
    expect(TERMINAL_COMMAND_STATUSES).toContain('blocked_external');
    expect(FISCAL_STATUSES).toEqual(['pending', 'succeeded', 'failed', 'blocked_external']);
    expect(FINANCIAL_ENTRY_KINDS).toEqual(['income', 'expense', 'refund', 'reversal']);
    expect(FINANCIAL_ACCOUNTS).toEqual(['cash', 'bank', 'terminal', 'online']);
    expect(TERMINAL_PROVIDERS).toEqual(['alfa']);
    expect(PAYMENT_METHOD_ACCOUNT.cash).toBe('cash');
    expect(PAYMENT_METHOD_ACCOUNT.terminal_card).toBe('terminal');
    expect(PAYMENT_METHOD_ACCOUNT.sbp).toBe('online');
  });
});

describe('схема финансов (миграция 0003)', () => {
  it('содержит шесть таблиц контракта', () => {
    expect(
      [financialCategories, financialEntries, payments, refunds, terminalCommands, fiscalReceipts].map(
        (table) => configOf(table).name,
      ),
    ).toEqual([
      'financial_categories',
      'financial_entries',
      'payments',
      'refunds',
      'terminal_commands',
      'fiscal_receipts',
    ]);
  });

  it('financial_categories: unique(company, kind, lower(name)), CHECK kind', () => {
    const unique = indexOf(financialCategories, 'financial_categories_company_kind_name_uq');

    expect(unique.config.unique).toBe(true);
    expect(unique.config.columns[0]?.constructor.name).toBe('IndexedColumn');
    // Третья часть индекса — SQL-выражение lower(name).
    expect(unique.config.columns[2]?.constructor.name).toBe('SQL');
    expect(columnOf(financialCategories, 'active').default).toBe(true);
    expect(checkNames(financialCategories)).toEqual(
      expect.arrayContaining(['financial_categories_kind_check']),
    );
  });

  it('financial_entries: append-only поля, CHECK kind/account/source, reversal_of_id null', () => {
    expect(columnOf(financialEntries, 'amount_kopecks').columnType).toBe('PgBigInt53');
    expect(columnOf(financialEntries, 'occurred_at').columnType).toBe('PgDateString');
    expect(columnOf(financialEntries, 'reversal_of_id').notNull).toBe(false);
    expect(columnOf(financialEntries, 'payment_id').notNull).toBe(false);
    expect(checkNames(financialEntries)).toEqual(
      expect.arrayContaining([
        'financial_entries_kind_check',
        'financial_entries_account_check',
        'financial_entries_source_check',
        'financial_entries_amount_check',
        'financial_entries_reversal_check',
      ]),
    );
    expect(
      indexColumnNames(indexOf(financialEntries, 'financial_entries_company_occurred_idx')),
    ).toEqual(['company_id', 'occurred_at']);
  });

  it('payments: unique(company,request_id), CHECK method/status/amount, paid_at nullable', () => {
    const unique = indexOf(payments, 'payments_company_request_uq');
    expect(unique.config.unique).toBe(true);
    expect(indexColumnNames(unique)).toEqual(['company_id', 'request_id']);
    expect(indexColumnNames(indexOf(payments, 'payments_company_order_idx'))).toEqual([
      'company_id',
      'order_id',
    ]);
    expect(checkNames(payments)).toEqual(
      expect.arrayContaining(['payments_method_check', 'payments_status_check', 'payments_amount_check']),
    );
    expect(columnOf(payments, 'paid_at').notNull).toBe(false);
    expect(columnOf(payments, 'status').default).toBe('pending');
  });

  it('refunds: unique(company,request_id), amount/status/reason CHECK, payment FK', () => {
    const unique = indexOf(refunds, 'refunds_company_request_uq');
    expect(unique.config.unique).toBe(true);
    expect(indexColumnNames(unique)).toEqual(['company_id', 'request_id']);
    expect(checkNames(refunds)).toEqual(
      expect.arrayContaining(['refunds_method_check', 'refunds_status_check', 'refunds_amount_check']),
    );
    const paymentFk = configOf(refunds).foreignKeys.find(
      (fk) => fk.getName() === 'refunds_payment_id_payments_id_fk',
    );
    expect(paymentFk?.onDelete).toBe('cascade');
  });

  it('terminal_commands: provider/kind/status CHECK, blocked_external допустим', () => {
    expect(checkNames(terminalCommands)).toEqual(
      expect.arrayContaining([
        'terminal_commands_provider_check',
        'terminal_commands_kind_check',
        'terminal_commands_status_check',
      ]),
    );
    expect(
      indexColumnNames(indexOf(terminalCommands, 'terminal_commands_company_status_idx')),
    ).toEqual(['company_id', 'status']);
    expect(columnOf(terminalCommands, 'status').default).toBe('pending');
  });

  it('fiscal_receipts: provider comitet, status CHECK, fiscal_doc_no nullable', () => {
    expect(checkNames(fiscalReceipts)).toEqual(
      expect.arrayContaining([
        'fiscal_receipts_provider_check',
        'fiscal_receipts_kind_check',
        'fiscal_receipts_status_check',
      ]),
    );
    expect(columnOf(fiscalReceipts, 'fiscal_doc_no').notNull).toBe(false);
    expect(indexColumnNames(indexOf(fiscalReceipts, 'fiscal_receipts_company_status_idx'))).toEqual([
      'company_id',
      'status',
    ]);
  });
});

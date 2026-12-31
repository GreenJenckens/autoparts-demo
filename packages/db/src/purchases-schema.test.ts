import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  purchaseAccountingProfiles,
  purchaseDocumentVerifications,
  purchasePaymentAllocations,
} from './schema/purchases.js';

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

describe('схема закупочного учёта (миграция 0020)', () => {
  it('создаёт 3 таблицы 10J2', () => {
    expect(
      [
        purchaseAccountingProfiles,
        purchaseDocumentVerifications,
        purchasePaymentAllocations,
      ].map((table) => configOf(table).name),
    ).toEqual([
      'purchase_accounting_profiles',
      'purchase_document_verifications',
      'purchase_payment_allocations',
    ]);
  });

  it('profiles: append-only unique(company,version)', () => {
    expect(indexNames(purchaseAccountingProfiles)).toContain(
      'purchase_accounting_profiles_company_version_uq',
    );
    expect(columnOf(purchaseAccountingProfiles, 'definition').columnType).toBe('PgJsonb');
    expect(columnOf(purchaseAccountingProfiles, 'effective_at').notNull).toBe(true);
    expect(configOf(purchaseAccountingProfiles).checks.map((check) => check.name)).toContain(
      'purchase_accounting_profiles_version_check',
    );
  });

  it('verifications: unique(company,receipt,version)', () => {
    expect(indexNames(purchaseDocumentVerifications)).toContain(
      'purchase_document_verifications_company_receipt_version_uq',
    );
    expect(columnOf(purchaseDocumentVerifications, 'confirmed').notNull).toBe(true);
    expect(columnOf(purchaseDocumentVerifications, 'supplier_document_number').notNull).toBe(false);
    expect(configOf(purchaseDocumentVerifications).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'purchase_document_verifications_version_check',
        'purchase_document_verifications_reason_check',
      ]),
    );
  });

  it('allocations: amount>0, unique request, reversal self-FK', () => {
    expect(indexNames(purchasePaymentAllocations)).toEqual(
      expect.arrayContaining([
        'purchase_payment_allocations_company_request_uq',
        'purchase_payment_allocations_company_expense_idx',
        'purchase_payment_allocations_company_lot_idx',
      ]),
    );
    expect(columnOf(purchasePaymentAllocations, 'amount_kopecks').notNull).toBe(true);
    expect(columnOf(purchasePaymentAllocations, 'reversal_of').notNull).toBe(false);
    expect(configOf(purchasePaymentAllocations).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining(['purchase_payment_allocations_amount_check']),
    );
  });
});

import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  financeFeeAssessments,
  financeFeeSettings,
} from './schema/finance-fees.js';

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

describe('схема комиссий (миграция 0019)', () => {
  it('создаёт finance_fee_settings и finance_fee_assessments', () => {
    expect([financeFeeSettings, financeFeeAssessments].map((table) => configOf(table).name)).toEqual([
      'finance_fee_settings',
      'finance_fee_assessments',
    ]);
  });

  it('settings: одна запись на company, revision', () => {
    expect(indexNames(financeFeeSettings)).toContain('finance_fee_settings_company_uq');
    expect(columnOf(financeFeeSettings, 'revision').default).toBe(0);
    expect(columnOf(financeFeeSettings, 'definition').columnType).toBe('PgJsonb');
    expect(configOf(financeFeeSettings).checks.map((check) => check.name)).toContain(
      'finance_fee_settings_revision_check',
    );
  });

  it('assessments: ровно одна цель, partial unique, суммы и версия', () => {
    expect(indexNames(financeFeeAssessments)).toEqual(
      expect.arrayContaining([
        'finance_fee_assessments_company_payment_uq',
        'finance_fee_assessments_company_refund_uq',
        'finance_fee_assessments_company_expense_uq',
        'finance_fee_assessments_company_occurred_idx',
      ]),
    );
    expect(columnOf(financeFeeAssessments, 'payment_id').notNull).toBe(false);
    expect(columnOf(financeFeeAssessments, 'refund_id').notNull).toBe(false);
    expect(columnOf(financeFeeAssessments, 'estimated_kopecks').notNull).toBe(false);
    expect(columnOf(financeFeeAssessments, 'version').default).toBe(1);
    expect(configOf(financeFeeAssessments).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'finance_fee_assessments_target_check',
        'finance_fee_assessments_method_check',
        'finance_fee_assessments_gross_check',
        'finance_fee_assessments_estimated_check',
        'finance_fee_assessments_confirmed_check',
      ]),
    );
  });
});

import { describe, expect, it } from 'vitest';

import { todayFinanceTotals, type FinanceKindTotalRow } from './overview.js';

/** Тот же итог, что отдаёт finance.getSummary: income − expense − refunds + reversals. */
function netKopecks(rows: readonly FinanceKindTotalRow[]): number {
  const totals = todayFinanceTotals(rows);
  return (
    totals.todayIncomeKopecks -
    totals.todayExpenseKopecks -
    totals.todayRefundKopecks +
    totals.todayReversalKopecks
  );
}

describe('todayFinanceTotals: деньги за сегодня и знак сторно', () => {
  it('пустой день — честные нули, включая сторно', () => {
    expect(todayFinanceTotals([])).toEqual({
      todayIncomeKopecks: 0,
      todayExpenseKopecks: 0,
      todayRefundKopecks: 0,
      todayReversalKopecks: 0,
    });
  });

  it('доход 100 ₽ и сторно этого дохода сегодня дают итог 0', () => {
    const rows: FinanceKindTotalRow[] = [
      { kind: 'income', total: '10000' },
      { kind: 'reversal', total: '-10000' },
    ];
    const totals = todayFinanceTotals(rows);

    expect(totals).toEqual({
      todayIncomeKopecks: 10_000,
      todayExpenseKopecks: 0,
      todayRefundKopecks: 0,
      todayReversalKopecks: -10_000,
    });
    expect(netKopecks(rows)).toBe(0);
  });

  it('сторно дохода прошлого периода сегодня уменьшает сегодняшний итог на всю сумму', () => {
    const rows: FinanceKindTotalRow[] = [{ kind: 'reversal', total: '-10000' }];
    const totals = todayFinanceTotals(rows);

    // Прошлый доход в сегодняшние income не попадает, а сторно приходит со знаком «−».
    expect(totals.todayIncomeKopecks).toBe(0);
    expect(totals.todayReversalKopecks).toBe(-10_000);
    expect(netKopecks(rows)).toBe(-10_000);
  });

  it('сторно расхода и возврата приходит положительным и обнуляет их вклад', () => {
    const expenseRows: FinanceKindTotalRow[] = [
      { kind: 'expense', total: '3000' },
      { kind: 'reversal', total: '3000' },
    ];
    expect(todayFinanceTotals(expenseRows).todayReversalKopecks).toBe(3_000);
    expect(netKopecks(expenseRows)).toBe(0);

    const refundRows: FinanceKindTotalRow[] = [
      { kind: 'refund', total: '5000' },
      { kind: 'reversal', total: '5000' },
    ];
    expect(todayFinanceTotals(refundRows).todayReversalKopecks).toBe(5_000);
    expect(netKopecks(refundRows)).toBe(0);
  });
});

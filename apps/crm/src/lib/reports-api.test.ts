import { describe, expect, it } from 'vitest'

import { normalizeProfitReport } from './reports-api'

describe('normalizeProfitReport (A04)', () => {
  it('сохраняет отрицательные значения возвратов вместо обрезки в 0', () => {
    const report = normalizeProfitReport({
      from: '2026-12-01',
      to: '2026-12-31',
      salesKopecks: 0,
      returnsKopecks: 250_000,
      returnedFromPreviousPeriodsKopecks: 250_000,
      returnsQty: 1,
      revenueKopecks: -250_000,
      costKopecks: -100_000,
      grossMarginKopecks: -150_000,
      unknownCostQty: 0,
      partial: false,
      cashFlow: { incomeKopecks: 0, expenseKopecks: 0, refundKopecks: 0, netKopecks: 0 },
      byDay: [
        {
          date: '2026-12-02',
          salesKopecks: 0,
          returnsKopecks: 250_000,
          revenueKopecks: -250_000,
          costKopecks: -100_000,
          grossMarginKopecks: -150_000,
          netCashKopecks: 0,
        },
      ],
      notes: [],
    })

    expect(report.revenueKopecks).toBe(-250_000)
    expect(report.costKopecks).toBe(-100_000)
    expect(report.grossMarginKopecks).toBe(-150_000)
    expect(report.byDay[0]?.revenueKopecks).toBe(-250_000)
    expect(report.byDay[0]?.costKopecks).toBe(-100_000)
    expect(report.byDay[0]?.grossMarginKopecks).toBe(-150_000)
  })
})
import { describe, expect, it } from 'vitest'

import type { ProfitReportDto, SalesReportDto } from './reports-api'
import {
  MAX_REPORT_DAYS,
  formatPercentBp,
  formatReportDate,
  isEmptyProfitReport,
  isEmptySalesReport,
  marginPercentBp,
  periodPresetRange,
  previousPeriodsReturnLine,
  profitMetricCards,
  profitPartialWarning,
  resolveReportPeriod,
  salesCsvFileName,
  validateReportPeriod,
} from './reports-model'

/** Пятница 06.11.2026, 14:05 по локальной зоне. */
const NOW = new Date(2026, 10, 6, 14, 5)

function salesReport(overrides: Partial<SalesReportDto> = {}): SalesReportDto {
  return {
    from: '2026-11-01',
    to: '2026-11-06',
    groupBy: 'day',
    rows: [],
    totals: { salesQty: 0, salesKopecks: 0, returnsQty: 0, returnsKopecks: 0, netKopecks: 0 },
    ordersCount: 0,
    truncated: false,
    ...overrides,
  }
}

function profitReport(overrides: Partial<ProfitReportDto> = {}): ProfitReportDto {
  return {
    from: '2026-11-01',
    to: '2026-11-06',
    salesKopecks: 0,
    returnsKopecks: 0,
    returnedFromPreviousPeriodsKopecks: 0,
    returnsQty: 0,
    revenueKopecks: 0,
    costKopecks: 0,
    grossMarginKopecks: 0,
    unknownCostQty: 0,
    partial: false,
    cashFlow: { incomeKopecks: 0, expenseKopecks: 0, refundKopecks: 0, netKopecks: 0 },
    byDay: [],
    notes: [],
    ...overrides,
  }
}

describe('пресеты периода', () => {
  it('сегодня, неделя с понедельника, месяц с первого числа', () => {
    expect(periodPresetRange('today', NOW)).toEqual({ from: '2026-11-06', to: '2026-11-06' })
    expect(periodPresetRange('week', NOW)).toEqual({ from: '2026-11-02', to: '2026-11-06' })
    expect(periodPresetRange('month', NOW)).toEqual({ from: '2026-11-01', to: '2026-11-06' })
  })

  it('воскресенье относится к неделе с прошлого понедельника', () => {
    const sunday = new Date(2026, 10, 8, 10, 0)
    expect(periodPresetRange('week', sunday)).toEqual({ from: '2026-11-02', to: '2026-11-08' })
  })

  it('произвольный период возвращается как задан', () => {
    expect(resolveReportPeriod('custom', { from: '2026-10-01', to: '2026-10-31' }, NOW)).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
    })
    expect(resolveReportPeriod('today', { from: '', to: '' }, NOW)).toEqual({
      from: '2026-11-06',
      to: '2026-11-06',
    })
  })
})

describe('проверка периода', () => {
  it('обе даты обязательны, from <= to, не больше 366 дней', () => {
    expect(validateReportPeriod({ from: '', to: '' })).toContain('Укажите')
    expect(validateReportPeriod({ from: '2026-11-06', to: '2026-11-01' })).toContain('позже')
    expect(validateReportPeriod({ from: '2025-01-01', to: '2026-11-06' })).toContain('366')
    expect(validateReportPeriod({ from: '2026-01-01', to: '2026-12-31' })).toBeNull()
    expect(validateReportPeriod({ from: '2026-11-01', to: '2026-11-06' })).toBeNull()
    expect(MAX_REPORT_DAYS).toBe(366)
  })

  it('даты форматируются по-русски, некорректная строка остаётся как есть', () => {
    expect(formatReportDate('2026-11-06')).toBe('06.11.2026')
    expect(formatReportDate('not-a-date')).toBe('not-a-date')
  })
})

describe('CSV и маржа', () => {
  it('имя файла — серверное, иначе по контракту sales-<from>-<to>.csv', () => {
    expect(salesCsvFileName({ filename: 'sales-2026-11-01-2026-11-06.csv' }, '2026-11-01', '2026-11-06')).toBe(
      'sales-2026-11-01-2026-11-06.csv',
    )
    expect(salesCsvFileName({ filename: null }, '2026-11-01', '2026-11-06')).toBe('sales-2026-11-01-2026-11-06.csv')
    expect(salesCsvFileName({ filename: '  ' }, '2026-11-01', '2026-11-06')).toBe('sales-2026-11-01-2026-11-06.csv')
  })

  it('маржа в базисных пунктах: 500000 − 300000 = 40 %', () => {
    expect(marginPercentBp(500_000, 300_000)).toBe(4000)
    expect(formatPercentBp(4000)).toBe('40 %')
    expect(formatPercentBp(1250)).toBe('12,50 %')
    expect(marginPercentBp(0, 100)).toBeNull()
    expect(marginPercentBp(Number.NaN, 0)).toBeNull()
  })
})

describe('честные предупреждения и пустые состояния', () => {
  it('truncated и partial не скрываются', () => {
    const partial = profitReport({ partial: true, unknownCostQty: 2 })
    expect(profitPartialWarning(partial)).toContain('2 поз.')
    expect(profitPartialWarning(profitReport({ partial: true }))).toContain('частично')
    expect(profitPartialWarning(profitReport())).toBeNull()
  })

  it('пустой отчёт продаж — это нули, а не ошибка', () => {
    expect(isEmptySalesReport(salesReport())).toBe(true)
    expect(
      isEmptySalesReport(
        salesReport({ totals: { salesQty: 1, salesKopecks: 100, returnsQty: 0, returnsKopecks: 0, netKopecks: 100 } }),
      ),
    ).toBe(false)
  })

  it('пустой отчёт прибыли учитывает ДДС и byDay', () => {
    expect(isEmptyProfitReport(profitReport())).toBe(true)
    expect(
      isEmptyProfitReport(
        profitReport({ cashFlow: { incomeKopecks: 100, expenseKopecks: 0, refundKopecks: 0, netKopecks: 100 } }),
      ),
    ).toBe(false)
  })
})

describe('прибыль после возвратов (A04)', () => {
  const returned = profitReport({
    salesKopecks: 550_000,
    returnsKopecks: 50_000,
    returnsQty: 1,
    revenueKopecks: 500_000,
    costKopecks: 300_000,
    grossMarginKopecks: 200_000,
  })

  it('продажи, возвраты и итог после возвратов — отдельные карточки', () => {
    const cards = profitMetricCards(returned)
    const byKey = Object.fromEntries(cards.map((card) => [card.key, card]))

    expect(byKey['sales']?.label).toBe('Продажи')
    expect(byKey['sales']?.kopecks).toBe(550_000)
    expect(byKey['sales']?.hint).toBe('по дате выдачи')

    expect(byKey['returns']?.label).toBe('Возвраты')
    expect(byKey['returns']?.kopecks).toBe(50_000)
    expect(byKey['returns']?.hint).toBe('1 шт. по дате возврата')

    expect(byKey['revenue']?.label).toBe('Итог после возвратов')
    expect(byKey['revenue']?.kopecks).toBe(500_000)
    expect(byKey['revenue']?.hint).toBe('продажи − возвраты')

    expect(byKey['cost']?.kopecks).toBe(300_000)
    expect(byKey['margin']?.kopecks).toBe(200_000)
    expect(byKey['margin']?.hint).toBe('40 %')
    expect(byKey['unknownCost']?.text).toBe('0 шт.')
  })

  it('возврат по прошлым периодам — отдельная строка только при ненулевом значении', () => {
    expect(previousPeriodsReturnLine(returned)).toBeNull()
    expect(previousPeriodsReturnLine(profitReport({ returnedFromPreviousPeriodsKopecks: 120_000 }))).toEqual({
      label: 'Возврат по прошлым периодам',
      kopecks: 120_000,
    })
  })
})

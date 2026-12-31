import { describe, expect, it } from 'vitest'

import { normalizeOverview } from './overview-api'
import {
  financeAvailable,
  formatSignedKopecks,
  overviewGeneratedLabel,
  overviewQueues,
  overviewStatusRows,
  overviewSuppliersText,
  TODAY_NET_FORMULA,
  todayNetKopecks,
} from './overview-model'

const SAMPLE = {
  generatedAt: '2026-11-06T08:05:00.000Z',
  timezone: 'Etc/GMT-6',
  orders: { total: 12, byStatus: { new: 3, issued: 5, empty: 0 }, active: 7 },
  clients: { total: 8 },
  warehouse: { lotsWithStock: 4, remainingQty: 6 },
  receipts: { awaiting: 2 },
  documents: { last7Days: 5 },
  finance: {
    todayIncomeKopecks: 500_000,
    todayExpenseKopecks: 100_000,
    todayRefundKopecks: 50_000,
    todayReversalKopecks: 0,
    ordersWithDebt: 1,
  },
  suppliers: { ready: 0, blockedExternal: 7, error: 0 },
}

describe('нормализация обзора', () => {
  it('читает реальные счётчики и отбрасывает нулевые статусы', () => {
    const overview = normalizeOverview(SAMPLE)
    expect(overview.orders.total).toBe(12)
    expect(overview.orders.byStatus).toEqual({ new: 3, issued: 5 })
    expect(overview.warehouse).toEqual({ lotsWithStock: 4, remainingQty: 6 })
    expect(overview.documents.last7Days).toBe(5)
    expect(overview.suppliers.blockedExternal).toBe(7)
  })

  it('finance = null, если сервер не отдал блок (нет права finance:read)', () => {
    const overview = normalizeOverview({ ...SAMPLE, finance: null })
    expect(overview.finance).toBeNull()
    expect(financeAvailable(overview.finance)).toBe(false)
    expect(todayNetKopecks(overview.finance)).toBeNull()
  })

  it('нормализация сохраняет отрицательное и положительное сторно', () => {
    const withIncomeReversal = normalizeOverview({
      ...SAMPLE,
      finance: { ...SAMPLE.finance, todayReversalKopecks: -10_000 },
    })
    expect(withIncomeReversal.finance?.todayReversalKopecks).toBe(-10_000)

    const withExpenseReversal = normalizeOverview({
      ...SAMPLE,
      finance: { ...SAMPLE.finance, todayReversalKopecks: 3_000 },
    })
    expect(withExpenseReversal.finance?.todayReversalKopecks).toBe(3_000)
  })

  it('ответ старого API без todayReversalKopecks читается как сторно 0', () => {
    const overview = normalizeOverview({
      ...SAMPLE,
      finance: {
        todayIncomeKopecks: 10_000,
        todayExpenseKopecks: 0,
        todayRefundKopecks: 0,
        ordersWithDebt: 0,
      },
    })
    expect(overview.finance?.todayReversalKopecks).toBe(0)
    expect(todayNetKopecks(overview.finance)).toBe(10_000)
  })

  it('неожиданный ответ не превращается в нули-обманки', () => {
    expect(() => normalizeOverview(null)).toThrow()
  })
})

describe('модель обзора', () => {
  it('статусы заказов подписаны и без пустых значений', () => {
    const rows = overviewStatusRows({ new: 3, issued: 5 })
    expect(rows.map((row) => row.count)).toEqual([3, 5])
    expect(rows[0]?.label).toBeTruthy()
    expect(overviewStatusRows({})).toEqual([])
  })

  it('итог за сегодня без двойного вычитания', () => {
    expect(
      todayNetKopecks({
        todayIncomeKopecks: 500_000,
        todayExpenseKopecks: 100_000,
        todayRefundKopecks: 50_000,
        todayReversalKopecks: 0,
        ordersWithDebt: 1,
      }),
    ).toBe(350_000)
  })

  it('доход 100 ₽ и сторно этого дохода сегодня дают итог 0', () => {
    expect(
      todayNetKopecks({
        todayIncomeKopecks: 10_000,
        todayExpenseKopecks: 0,
        todayRefundKopecks: 0,
        todayReversalKopecks: -10_000,
        ordersWithDebt: 0,
      }),
    ).toBe(0)
  })

  it('сторно дохода прошлого периода сегодня уменьшает сегодняшний итог', () => {
    expect(
      todayNetKopecks({
        todayIncomeKopecks: 0,
        todayExpenseKopecks: 0,
        todayRefundKopecks: 0,
        todayReversalKopecks: -10_000,
        ordersWithDebt: 0,
      }),
    ).toBe(-10_000)
  })

  it('сторно расхода и возврата сегодня увеличивает итог обратно до нуля', () => {
    expect(
      todayNetKopecks({
        todayIncomeKopecks: 0,
        todayExpenseKopecks: 3_000,
        todayRefundKopecks: 0,
        todayReversalKopecks: 3_000,
        ordersWithDebt: 0,
      }),
    ).toBe(0)
    expect(
      todayNetKopecks({
        todayIncomeKopecks: 0,
        todayExpenseKopecks: 0,
        todayRefundKopecks: 5_000,
        todayReversalKopecks: 5_000,
        ordersWithDebt: 0,
      }),
    ).toBe(0)
  })

  it('подпись формулы называет сторно, а сумма сторно показывается со знаком', () => {
    expect(TODAY_NET_FORMULA).toBe('поступления − расходы − возвраты + сторно')
    expect(formatSignedKopecks(-10_000)).toBe('−100,00 ₽')
    expect(formatSignedKopecks(3_000)).toBe('+30,00 ₽')
    expect(formatSignedKopecks(0)).toBe('0,00 ₽')
  })

  it('поставщики и время обновления — честные подписи', () => {
    expect(overviewSuppliersText({ ready: 0, blockedExternal: 7, error: 0 })).toBe(
      'готовы 0 · без доступа 7 · ошибок 0',
    )
    expect(overviewGeneratedLabel(null)).toBe('время не передано сервером')
    expect(overviewGeneratedLabel('2026-11-06T08:05:00.000Z')).toMatch(/06\.11\.2026/)
  })

  it('очереди берут draft/ready и приёмку из реальных счётчиков', () => {
    const overview = normalizeOverview({
      ...SAMPLE,
      orders: { total: 4, byStatus: { draft: 2, ready: 1, issued: 1 }, active: 3 },
      receipts: { awaiting: 5 },
    })
    const queues = overviewQueues(overview)
    expect(queues.map((queue) => [queue.key, queue.count])).toEqual([
      ['orders', 2],
      ['receipts', 5],
      ['issue', 1],
    ])
  })

  it('очередь без нужного статуса — это 0, а не выдуманное число', () => {
    const overview = normalizeOverview({ ...SAMPLE, orders: { total: 0, byStatus: {}, active: 0 }, receipts: { awaiting: 0 } })
    expect(overviewQueues(overview).map((queue) => queue.count)).toEqual([0, 0, 0])
  })
})

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ProfitReportDto, SalesReportDto } from '../../lib/reports-api'
import { ProfitReportPanel, SalesReportPanel } from './ReportsPanels'

afterEach(() => {
  cleanup()
})

function salesReport(overrides: Partial<SalesReportDto> = {}): SalesReportDto {
  return {
    from: '2026-11-01',
    to: '2026-11-06',
    groupBy: 'day',
    rows: [
      {
        key: '2026-11-06',
        label: '06.11.2026',
        salesQty: 2,
        salesKopecks: 500_000,
        returnsQty: 1,
        returnsKopecks: 50_000,
        netKopecks: 450_000,
      },
    ],
    totals: { salesQty: 2, salesKopecks: 500_000, returnsQty: 1, returnsKopecks: 50_000, netKopecks: 450_000 },
    ordersCount: 1,
    truncated: false,
    ...overrides,
  }
}

function profitReport(overrides: Partial<ProfitReportDto> = {}): ProfitReportDto {
  return {
    from: '2026-11-01',
    to: '2026-11-06',
    salesKopecks: 550_000,
    returnsKopecks: 50_000,
    returnedFromPreviousPeriodsKopecks: 0,
    returnsQty: 1,
    revenueKopecks: 500_000,
    costKopecks: 300_000,
    grossMarginKopecks: 200_000,
    unknownCostQty: 0,
    partial: false,
    cashFlow: { incomeKopecks: 500_000, expenseKopecks: 0, refundKopecks: 0, netKopecks: 500_000 },
    byDay: [
      {
        date: '2026-11-06',
        salesKopecks: 550_000,
        returnsKopecks: 50_000,
        revenueKopecks: 500_000,
        costKopecks: 300_000,
        grossMarginKopecks: 200_000,
        netCashKopecks: 500_000,
      },
    ],
    notes: [],
    ...overrides,
  }
}

const salesProps = {
  report: salesReport(),
  isPending: false,
  error: null,
  groupBy: 'day' as const,
  periodError: null,
  exporting: false,
  exportError: null,
  exportNotice: null,
  onChangeGroupBy: () => undefined,
  onExport: () => undefined,
  onRetry: () => undefined,
}

describe('SalesReportPanel: итоги и предупреждения', () => {
  it('показывает продажи, возвраты, итог и количество', () => {
    render(<SalesReportPanel {...salesProps} />)
    expect(screen.getAllByText('5 000,00 ₽').length).toBeGreaterThan(0)
    expect(screen.getAllByText('500,00 ₽').length).toBeGreaterThan(0)
    expect(screen.getAllByText('4 500,00 ₽').length).toBeGreaterThan(0)
    expect(screen.getByText('2 / 1 шт.')).toBeTruthy()
    expect(screen.getByText(/Заказов в периоде: 1/)).toBeTruthy()
    expect(screen.getByText('06.11.2026')).toBeTruthy()
  })

  it('truncated честно предупреждает, что отчёт неполный', () => {
    render(<SalesReportPanel {...salesProps} report={salesReport({ truncated: true })} />)
    expect(screen.getByText('Отчёт усечён')).toBeTruthy()
    expect(screen.getByText(/это не полный отчёт/)).toBeTruthy()
  })

  it('пустой отчёт — «продаж нет», а не ошибка', () => {
    render(
      <SalesReportPanel
        {...salesProps}
        report={salesReport({
          rows: [],
          totals: { salesQty: 0, salesKopecks: 0, returnsQty: 0, returnsKopecks: 0, netKopecks: 0 },
          ordersCount: 0,
        })}
      />,
    )
    expect(screen.getByText('Продаж за период нет')).toBeTruthy()
  })

  it('группировка и CSV-экспорт вызывают обработчики', async () => {
    const user = userEvent.setup()
    const onChangeGroupBy = vi.fn()
    const onExport = vi.fn()
    render(<SalesReportPanel {...salesProps} onChangeGroupBy={onChangeGroupBy} onExport={onExport} />)

    await user.selectOptions(screen.getByLabelText('Группировка'), 'brand')
    expect(onChangeGroupBy).toHaveBeenCalledWith('brand')
    await user.click(screen.getByRole('button', { name: /Скачать CSV/ }))
    expect(onExport).toHaveBeenCalledTimes(1)
  })

  it('ошибка экспорта показывается, успех — честным сообщением', () => {
    const { rerender } = render(<SalesReportPanel {...salesProps} exportError="Нет связи с сервером" />)
    expect(screen.getByText('CSV не выгружен')).toBeTruthy()

    rerender(<SalesReportPanel {...salesProps} exportNotice="CSV сформирован сервером: sales-2026-11-01-2026-11-06.csv." />)
    expect(screen.getByText(/CSV сформирован сервером/)).toBeTruthy()
  })
})

describe('ProfitReportPanel: только владелец, partial честный', () => {
  it('показывает продажи, возвраты, итог после возвратов, себестоимость, маржу и ДДС', () => {
    render(<ProfitReportPanel report={profitReport()} isPending={false} error={null} onRetry={() => undefined} />)
    expect(screen.getByText('Продажи')).toBeTruthy()
    expect(screen.getByText('Возвраты')).toBeTruthy()
    expect(screen.getByText('Итог после возвратов')).toBeTruthy()
    expect(screen.getByText('Себестоимость')).toBeTruthy()
    expect(screen.getByText('40 %')).toBeTruthy()
    expect(screen.getByText('Движение денег')).toBeTruthy()
    expect(screen.getByText('Поступления')).toBeTruthy()
    expect(screen.getAllByText('5 500,00 ₽').length).toBeGreaterThan(0)
    expect(screen.getAllByText('500,00 ₽').length).toBeGreaterThan(0)
    expect(screen.getAllByText('5 000,00 ₽').length).toBeGreaterThan(0)
    expect(screen.getByText('По дням')).toBeTruthy()
  })

  it('по дням показывает продажи, возвраты и итог отдельными колонками', () => {
    render(<ProfitReportPanel report={profitReport()} isPending={false} error={null} onRetry={() => undefined} />)
    expect(screen.getByText('Продажи, ₽')).toBeTruthy()
    expect(screen.getByText('Возвраты, ₽')).toBeTruthy()
    expect(screen.getByText('Итог, ₽')).toBeTruthy()
    expect(screen.getByText('06.11.2026')).toBeTruthy()
  })

  it('возврат по прошлым периодам не скрывается', () => {
    render(
      <ProfitReportPanel
        report={profitReport({ returnedFromPreviousPeriodsKopecks: 120_000 })}
        isPending={false}
        error={null}
        onRetry={() => undefined}
      />,
    )
    expect(screen.getByText('Возврат по прошлым периодам:')).toBeTruthy()
    expect(screen.getByText('1 200,00 ₽')).toBeTruthy()
  })

  it('partial/unknownCostQty не превращаются в «нулевую себестоимость»', () => {
    render(
      <ProfitReportPanel
        report={profitReport({ partial: true, unknownCostQty: 2 })}
        isPending={false}
        error={null}
        onRetry={() => undefined}
      />,
    )
    expect(screen.getByText('Себестоимость неполная')).toBeTruthy()
    expect(screen.getByText(/у 2 поз\. нет закупочной цены/)).toBeTruthy()
    expect(screen.getByText('2 шт.')).toBeTruthy()
  })

  it('403 прибыли объясняется правами', () => {
    render(
      <ProfitReportPanel
        report={undefined}
        isPending={false}
        error={new Error('forbidden')}
        onRetry={() => undefined}
      />,
    )
    expect(screen.getByText('Отчёт прибыли не загружен')).toBeTruthy()
  })

  it('пустой период — «данных нет», без выдуманной прибыли', () => {
    render(
      <ProfitReportPanel
        report={profitReport({
          salesKopecks: 0,
          returnsKopecks: 0,
          returnsQty: 0,
          revenueKopecks: 0,
          costKopecks: 0,
          grossMarginKopecks: 0,
          cashFlow: { incomeKopecks: 0, expenseKopecks: 0, refundKopecks: 0, netKopecks: 0 },
          byDay: [],
        })}
        isPending={false}
        error={null}
        onRetry={() => undefined}
      />,
    )
    expect(screen.getByText('Данных за период нет')).toBeTruthy()
  })
})

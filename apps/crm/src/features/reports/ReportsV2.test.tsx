import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { normalizeProfitReport, normalizeSalesReport, type SalesReportDto } from '../../lib/reports-api'
import { PeriodFilter, ProfitReportPanel, SalesReportPanel } from './ReportsPanels'
import { ReportsV2Hero, ReportsV2Tabs } from './ReportsV2Layout'

afterEach(() => {
  cleanup()
})

const MONTH = { from: '2026-12-01', to: '2026-12-16' }

function rawSales(overrides: Record<string, unknown> = {}): unknown {
  return {
    from: '2026-12-01',
    to: '2026-12-16',
    groupBy: 'brand',
    rows: [
      {
        key: 'toyota',
        label: 'Toyota',
        salesQty: 3,
        salesKopecks: 1_137_000,
        returnsQty: 0,
        returnsKopecks: 0,
        netKopecks: 1_137_000,
      },
      {
        key: 'mann',
        label: 'Mann',
        salesQty: 2,
        salesKopecks: 178_000,
        returnsQty: 1,
        returnsKopecks: 89_000,
        netKopecks: 89_000,
      },
    ],
    totals: { salesQty: 5, salesKopecks: 1_315_000, returnsQty: 1, returnsKopecks: 89_000, netKopecks: 1_226_000 },
    ordersCount: 2,
    truncated: false,
    ...overrides,
  }
}

function rawProfit(overrides: Record<string, unknown> = {}): unknown {
  return {
    from: '2026-12-01',
    to: '2026-12-16',
    salesKopecks: 1_315_000,
    returnsKopecks: 89_000,
    returnedFromPreviousPeriodsKopecks: 0,
    returnsQty: 1,
    revenueKopecks: 1_226_000,
    costKopecks: 750_000,
    grossMarginKopecks: 476_000,
    unknownCostQty: 0,
    partial: false,
    cashFlow: { incomeKopecks: 1_315_000, expenseKopecks: 900_000, refundKopecks: 89_000, netKopecks: 326_000 },
    byDay: [
      {
        date: '2026-12-15',
        salesKopecks: 1_137_000,
        returnsKopecks: 0,
        revenueKopecks: 1_137_000,
        costKopecks: 700_000,
        grossMarginKopecks: 437_000,
        netCashKopecks: 237_000,
      },
      {
        date: '2026-12-16',
        salesKopecks: 178_000,
        returnsKopecks: 89_000,
        revenueKopecks: 89_000,
        costKopecks: 50_000,
        grossMarginKopecks: 39_000,
        netCashKopecks: 89_000,
      },
    ],
    notes: ['Возврат по прошлому периоду учтён отдельной строкой.'],
    ...overrides,
  }
}

function salesDto(overrides: Partial<SalesReportDto> = {}): SalesReportDto {
  return { ...normalizeSalesReport(rawSales()), ...overrides }
}

const salesBaseProps = {
  report: salesDto(),
  isPending: false,
  error: null,
  groupBy: 'brand' as const,
  periodError: null,
  exporting: false,
  exportError: null,
  exportNotice: null,
  onChangeGroupBy: () => undefined,
  onExport: () => undefined,
  onRetry: () => undefined,
}

const heroBaseProps = {
  role: 'owner' as const,
  canSeeProfit: true,
  preset: 'month' as const,
  period: MONTH,
  periodError: null,
  isRefreshing: false,
  onRefresh: () => undefined,
}

describe('ReportsV2Hero: шапка отчётов', () => {
  it('показывает H1 «Отчёты», лид, реальные часы, роль и бейдж периода', () => {
    render(<ReportsV2Hero {...heroBaseProps} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Отчёты' })).toBeTruthy()
    expect(screen.getByText(/Фактические продажи и возвраты за период/)).toBeTruthy()
    const clock = screen.getByRole('heading', { level: 1 }).closest('header')?.querySelector('time')
    expect(clock?.getAttribute('dateTime')).toBeTruthy()
    expect(clock?.textContent).toMatch(/^сейчас (утро|день|вечер|ночь), \d{2}\.\d{2}\.\d{4} · \d{2}:\d{2}$/)
    expect(screen.getByText(/часовой пояс UTC[+-]\d/)).toBeTruthy()
    expect(screen.getByText(/доступ: продажи, CSV и прибыль/)).toBeTruthy()
    expect(screen.getByText('Месяц')).toBeTruthy()
    expect(screen.getByText('01.12.2026 — 16.12.2026')).toBeTruthy()
  })

  it('без права прибыли честно пишет, что прибыль только владельцу', () => {
    render(<ReportsV2Hero {...heroBaseProps} role="manager" canSeeProfit={false} />)
    expect(screen.getByText(/прибыль только владельцу/)).toBeTruthy()
  })

  it('«Обновить» вызывает refetch и блокируется при ошибке периода', async () => {
    const user = userEvent.setup()
    const onRefresh = vi.fn()
    const { rerender } = render(<ReportsV2Hero {...heroBaseProps} onRefresh={onRefresh} />)
    await user.click(screen.getByRole('button', { name: 'Обновить' }))
    expect(onRefresh).toHaveBeenCalledTimes(1)

    rerender(<ReportsV2Hero {...heroBaseProps} periodError="Некорректная дата периода" onRefresh={onRefresh} />)
    expect(screen.getByRole('button', { name: 'Обновить' }).hasAttribute('disabled')).toBe(true)
  })
})

describe('ReportsV2Tabs: продажи всегда, прибыль только с правом', () => {
  it('владелец видит две вкладки, переключение и стрелки работают', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<ReportsV2Tabs activeTab="sales" canSeeProfit onChange={onChange} />)
    const tablist = screen.getByRole('tablist', { name: 'Отчёты' })
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'))
    expect(tabs.map((node) => node.textContent)).toEqual(['Продажи', 'Прибыль'])
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('false')
    expect(tabs[0]?.getAttribute('tabindex')).toBe('0')
    expect(tabs[1]?.getAttribute('tabindex')).toBe('-1')

    await user.click(screen.getByRole('tab', { name: 'Прибыль' }))
    expect(onChange).toHaveBeenCalledWith('profit')

    fireEvent.keyDown(tabs[0] as HTMLElement, { key: 'ArrowRight' })
    expect(onChange).toHaveBeenCalledWith('profit')
  })

  it('менеджер и бухгалтер видят только «Продажи»', () => {
    render(<ReportsV2Tabs activeTab="sales" canSeeProfit={false} onChange={() => undefined} />)
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((node) => node.textContent)).toEqual(['Продажи'])
    expect(screen.queryByRole('tab', { name: 'Прибыль' })).toBeNull()
  })
})

describe('PeriodFilter: только реальные пресеты модели', () => {
  it('показывает четыре пресета и не выдумывает «Вчера»/сравнение', () => {
    render(
      <PeriodFilter
        preset="month"
        period={MONTH}
        periodError={null}
        onChangePreset={() => undefined}
        onChangePeriod={() => undefined}
      />,
    )
    const group = screen.getByRole('group', { name: 'Период отчёта' })
    const labels = Array.from(group.querySelectorAll('button')).map((node) => node.textContent)
    expect(labels).toEqual(['Сегодня', 'Неделя', 'Месяц', 'Произвольный'])
    expect(group.querySelectorAll('button[aria-pressed="true"]')).toHaveLength(1)
    expect(screen.queryByText(/Вчера/)).toBeNull()
    expect(screen.queryByText(/Сравнить/)).toBeNull()
    expect(screen.getByLabelText('С даты')).toBeTruthy()
    expect(screen.getByLabelText('По дату')).toBeTruthy()
  })

  it('клик по пресету и правка даты вызывают колбэки', async () => {
    const user = userEvent.setup()
    const onChangePreset = vi.fn()
    const onChangePeriod = vi.fn()
    render(
      <PeriodFilter
        preset="month"
        period={MONTH}
        periodError={null}
        onChangePreset={onChangePreset}
        onChangePeriod={onChangePeriod}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Неделя' }))
    expect(onChangePreset).toHaveBeenCalledWith('week')

    fireEvent.change(screen.getByLabelText('С даты'), { target: { value: '2026-12-10' } })
    expect(onChangePreset).toHaveBeenLastCalledWith('custom')
    expect(onChangePeriod).toHaveBeenCalledWith({ from: '2026-12-10', to: '2026-12-16' })
  })

  it('ошибка периода помечается у полей и не даёт выгрузить CSV', () => {
    render(
      <PeriodFilter
        preset="custom"
        period={{ from: '2026-12-16', to: '2026-12-01' }}
        periodError="Дата «с» не может быть позже даты «по»"
        onChangePreset={() => undefined}
        onChangePeriod={() => undefined}
      />,
    )
    const from = screen.getByLabelText('С даты')
    expect(from.getAttribute('aria-invalid')).toBe('true')
    expect(from.getAttribute('aria-describedby')).toBe('report-period-error')
    expect(screen.getByText('Дата «с» не может быть позже даты «по»')).toBeTruthy()

    render(<SalesReportPanel {...salesBaseProps} periodError="Дата «с» не может быть позже даты «по»" />)
    expect(screen.getByRole('button', { name: 'Скачать CSV' }).hasAttribute('disabled')).toBe(true)
  })
})

describe('SalesReportPanel v2: DTO, состояния, регистр', () => {
  it('рисует тёмное табло и регистр из нормализованного DTO', () => {
    render(<SalesReportPanel {...salesBaseProps} />)
    expect(screen.getByRole('group', { name: 'Итоги продаж за период' })).toBeTruthy()
    expect(screen.getAllByText('13 150,00 ₽').length).toBeGreaterThan(0)
    expect(screen.getAllByText('11 370,00 ₽').length).toBeGreaterThan(0)
    expect(screen.getAllByText('890,00 ₽').length).toBeGreaterThan(0)
    expect(screen.getAllByText('12 260,00 ₽').length).toBeGreaterThan(0)
    expect(screen.getByText('5 / 1 шт.')).toBeTruthy()
    expect(screen.getByText('Заказов в периоде: 2')).toBeTruthy()
    expect(screen.getByRole('table')).toBeTruthy()
    expect(screen.getByText('Toyota')).toBeTruthy()
    expect(screen.getByText('Итого')).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: 'Итог, ₽' })).toBeTruthy()
    expect(screen.getByText(/Полоса под итогом группы показывает её долю/)).toBeTruthy()
  })

  it('селект группировки содержит только три реальные опции API', () => {
    render(<SalesReportPanel {...salesBaseProps} />)
    const options = Array.from(screen.getByLabelText('Группировка').querySelectorAll('option')).map(
      (node) => (node as HTMLOptionElement).value,
    )
    expect(options).toEqual(['day', 'brand', 'client'])
  })

  it('loading, error с повтором и отсутствие DTO — разные честные состояния', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    const { rerender } = render(<SalesReportPanel {...salesBaseProps} isPending report={undefined} />)
    expect(screen.getByText('Считаем продажи…')).toBeTruthy()

    rerender(
      <SalesReportPanel
        {...salesBaseProps}
        isPending={false}
        report={undefined}
        error={new Error('Нет связи с сервером')}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByText('Отчёт продаж не загружен')).toBeTruthy()
    expect(screen.getByText('Нет связи с сервером')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(onRetry).toHaveBeenCalledTimes(1)

    rerender(<SalesReportPanel {...salesBaseProps} report={undefined} error={null} />)
    expect(screen.getByText('Нет данных отчёта')).toBeTruthy()
  })

  it('фоновый refetch показывает статус, не подменяя уже полученные цифры', () => {
    render(<SalesReportPanel {...salesBaseProps} isFetching />)
    expect(screen.getByText('Обновляем данные отчёта…')).toBeTruthy()
    expect(screen.getAllByText('11 370,00 ₽').length).toBeGreaterThan(0)
  })

  it('truncated не скрывает итоги и честно предупреждает о неполноте', () => {
    render(<SalesReportPanel {...salesBaseProps} report={salesDto({ truncated: true })} />)
    expect(screen.getByText('Отчёт усечён')).toBeTruthy()
    expect(screen.getByText(/это не полный отчёт/)).toBeTruthy()
    expect(screen.getAllByText('13 150,00 ₽').length).toBeGreaterThan(0)
  })
})

describe('ProfitReportPanel v2: ДДС отдельно, partial/notes честно', () => {
  const base = { isPending: false, error: null, onRetry: () => undefined }

  it('табло, отдельный блок ДДС и дни из нормализованного DTO', () => {
    const report = normalizeProfitReport(rawProfit())
    render(<ProfitReportPanel {...base} report={report} />)
    expect(screen.getByRole('heading', { level: 2, name: 'Прибыль после возвратов' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Показатели прибыли за период' })).toBeTruthy()
    expect(screen.getByText('Маржа')).toBeTruthy()
    expect(screen.getByText('Возвраты денег')).toBeTruthy()
    expect(screen.getByText('это не прибыль')).toBeTruthy()
    expect(screen.getByText('15.12.2026')).toBeTruthy()
    expect(screen.getByText('16.12.2026')).toBeTruthy()
    expect(screen.getByText('2 370,00 ₽')).toBeTruthy()
    expect(screen.getByText('Возврат по прошлому периоду учтён отдельной строкой.')).toBeTruthy()
    expect(screen.queryByText('Возвраты прошлых периодов:')).toBeNull()
  })

  it('возврат по прошлым периодам — отдельной строкой, а notes — списком', () => {
    const report = normalizeProfitReport(rawProfit({ returnedFromPreviousPeriodsKopecks: 89_000 }))
    render(<ProfitReportPanel {...base} report={report} />)
    expect(screen.getByText('Возврат по прошлым периодам:')).toBeTruthy()
    expect(screen.getAllByText('890,00 ₽').length).toBeGreaterThan(0)
  })

  it('пустой отчёт не рисует нулевое табло и ДДС', () => {
    const report = normalizeProfitReport(
      rawProfit({
        salesKopecks: 0,
        returnsKopecks: 0,
        returnsQty: 0,
        revenueKopecks: 0,
        costKopecks: 0,
        grossMarginKopecks: 0,
        cashFlow: { incomeKopecks: 0, expenseKopecks: 0, refundKopecks: 0, netKopecks: 0 },
        byDay: [],
        notes: [],
      }),
    )
    render(<ProfitReportPanel {...base} report={report} />)
    expect(screen.getByText('Данных за период нет')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Показатели прибыли за период' })).toBeNull()
    expect(screen.queryByText('Движение денег')).toBeNull()
    expect(screen.getByText('По дням данных нет.')).toBeTruthy()
  })

  it('фоновый refetch показывает статус', () => {
    render(<ProfitReportPanel {...base} report={normalizeProfitReport(rawProfit())} isFetching />)
    expect(screen.getByText('Обновляем данные отчёта…')).toBeTruthy()
  })
})

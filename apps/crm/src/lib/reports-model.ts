/**
 * Модель отчётов: пресеты периода, проверка диапазона, подписи строк,
 * маржа и имя CSV-файла (контракт среза 5 §3.7, §4.5).
 *
 * Даты — календарные строки `YYYY-MM-DD` в локальной зоне сотрудника
 * (магазин работает в Etc/GMT-6); сервер считает отчёт по своим правилам.
 */

import type { DownloadedFile } from './api'
import type { ProfitReportDto, SalesReportDto, SalesTotalsDto } from './reports-api'

export const PERIOD_PRESETS = ['today', 'week', 'month', 'custom'] as const
export type PeriodPreset = (typeof PERIOD_PRESETS)[number]

export const PERIOD_PRESET_LABELS: Record<PeriodPreset, string> = {
  today: 'Сегодня',
  week: 'Неделя',
  month: 'Месяц',
  custom: 'Произвольный',
}

export interface PeriodRange {
  from: string
  to: string
}

export function isPeriodPreset(value: unknown): value is PeriodPreset {
  return typeof value === 'string' && (PERIOD_PRESETS as readonly string[]).includes(value)
}

/** Локальная календарная дата `YYYY-MM-DD` (без UTC-сдвига). */
export function localDateString(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** Пресет периода: «сегодня» / «неделя» (с понедельника) / «месяц» (с 1-го). */
export function periodPresetRange(preset: Exclude<PeriodPreset, 'custom'>, now: Date = new Date()): PeriodRange {
  const to = localDateString(now)
  if (preset === 'today') {
    return { from: to, to }
  }
  if (preset === 'month') {
    const first = new Date(now.getFullYear(), now.getMonth(), 1)
    return { from: localDateString(first), to }
  }
  // Понедельник текущей недели (getDay: 0 — воскресенье).
  const weekday = now.getDay()
  const offset = weekday === 0 ? 6 : weekday - 1
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset)
  return { from: localDateString(monday), to }
}

/** Итоговый диапазон с учётом пресета и ручных дат для «произвольного». */
export function resolveReportPeriod(
  preset: PeriodPreset,
  custom: PeriodRange,
  now: Date = new Date(),
): PeriodRange {
  if (preset === 'custom') {
    return { from: custom.from, to: custom.to }
  }
  return periodPresetRange(preset, now)
}

/** Разница дат включительно (06.11 − 01.11 = 6 дней). */
export function daysBetweenInclusive(from: string, to: string): number | null {
  const start = new Date(`${from}T00:00:00`)
  const end = new Date(`${to}T00:00:00`)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return null
  }
  return Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1
}

export const MAX_REPORT_DAYS = 366

/** Проверка периода: обе даты обязательны, `from <= to`, не больше 366 дней. */
export function validateReportPeriod(range: PeriodRange): string | null {
  if (!range.from || !range.to) {
    return 'Укажите начало и конец периода'
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(range.from) || !/^\d{4}-\d{2}-\d{2}$/.test(range.to)) {
    return 'Некорректная дата периода'
  }
  if (range.from > range.to) {
    return 'Дата «с» не может быть позже даты «по»'
  }
  const days = daysBetweenInclusive(range.from, range.to)
  if (days === null) {
    return 'Некорректная дата периода'
  }
  if (days > MAX_REPORT_DAYS) {
    return `Период — не больше ${MAX_REPORT_DAYS} дней`
  }
  return null
}

/** `2026-11-06` → `06.11.2026`; некорректная строка возвращается как есть. */
export function formatReportDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) {
    return value
  }
  return `${match[3]}.${match[2]}.${match[1]}`
}

/** Имя CSV по контракту: серверное из Content-Disposition, иначе `sales-<from>-<to>.csv`. */
export function salesCsvFileName(file: Pick<DownloadedFile, 'filename'>, from: string, to: string): string {
  const serverName = file.filename?.trim()
  if (serverName && serverName.length > 0) {
    return serverName
  }
  return `sales-${from}-${to}.csv`
}

/** Маржа в базисных пунктах: (выручка − себестоимость) / выручка × 10 000. */
export function marginPercentBp(revenueKopecks: number, costKopecks: number): number | null {
  if (!Number.isSafeInteger(revenueKopecks) || !Number.isSafeInteger(costKopecks) || revenueKopecks <= 0) {
    return null
  }
  return Math.round(((revenueKopecks - costKopecks) / revenueKopecks) * 10_000)
}

/** Базисные пункты → «40 %» / «12,50 %» (как в остальных экранах денег). */
export function formatPercentBp(value: number): string {
  const sign = value < 0 ? '-' : ''
  const absolute = Math.abs(Math.trunc(value))
  const whole = Math.trunc(absolute / 100)
  const fraction = absolute % 100
  const fractionText = fraction === 0 ? '' : `,${String(fraction).padStart(2, '0')}`
  return `${sign}${whole}${fractionText} %`
}

/** Текст честного предупреждения при `truncated` — не выдавать часть за весь отчёт. */
export const TRUNCATED_WARNING =
  'Строк больше лимита отчёта (1000): показаны не все. Уменьшите период или смените группировку — это не полный отчёт.'

/** Предупреждение о неполной себестоимости: без закупочной цены маржа не «ноль». */
export function profitPartialWarning(report: ProfitReportDto): string | null {
  if (!report.partial) {
    return null
  }
  if (report.unknownCostQty > 0) {
    return `Себестоимость неполная: у ${report.unknownCostQty} поз. нет закупочной цены в снимке. Маржа рассчитана частично.`
  }
  return 'Себестоимость неполная: часть позиций без закупочной цены. Маржа рассчитана частично.'
}

/** Пустой ли отчёт продаж (нет строк и нулевые итоги). */
export function isEmptySalesReport(report: SalesReportDto): boolean {
  return report.rows.length === 0 && report.totals.salesQty === 0 && report.totals.returnsQty === 0
}

/** Пустой ли отчёт прибыли (нет выручки, себестоимости и движения денег). */
export function isEmptyProfitReport(report: ProfitReportDto): boolean {
  return (
    report.revenueKopecks === 0 &&
    report.costKopecks === 0 &&
    report.cashFlow.incomeKopecks === 0 &&
    report.cashFlow.expenseKopecks === 0 &&
    report.cashFlow.refundKopecks === 0 &&
    report.byDay.length === 0
  )
}

export type ProfitMetricTone = 'success' | 'warning' | 'danger' | 'neutral'

export interface ProfitMetricCard {
  key: 'sales' | 'returns' | 'revenue' | 'cost' | 'margin' | 'unknownCost'
  label: string
  /** Денежная карточка: сумма в копейках. */
  kopecks?: number
  /** Недежная карточка (количество). */
  text?: string
  hint: string
  tone: ProfitMetricTone
}

/**
 * Верхний ряд отчёта прибыли (A04). Продажи и возвраты показываются отдельно,
 * «Итог после возвратов» — управленческая выручка, а не валовая до возвратов.
 * Деньги — только целые копейки; «%» считается из итога после возвратов.
 */
export function profitMetricCards(report: ProfitReportDto): ProfitMetricCard[] {
  const marginBp = marginPercentBp(report.revenueKopecks, report.costKopecks)

  return [
    {
      key: 'sales',
      label: 'Продажи',
      kopecks: report.salesKopecks,
      hint: 'по дате выдачи',
      tone: 'success',
    },
    {
      key: 'returns',
      label: 'Возвраты',
      kopecks: report.returnsKopecks,
      hint: report.returnsQty > 0 ? `${report.returnsQty} шт. по дате возврата` : 'возвратов не было',
      tone: 'warning',
    },
    {
      key: 'revenue',
      label: 'Итог после возвратов',
      kopecks: report.revenueKopecks,
      hint: 'продажи − возвраты',
      tone: 'neutral',
    },
    {
      key: 'cost',
      label: 'Себестоимость',
      kopecks: report.costKopecks,
      hint: report.partial ? 'неполная: часть позиций без закупки' : 'по снимку закупочных цен',
      tone: report.partial ? 'warning' : 'neutral',
    },
    {
      key: 'margin',
      label: 'Маржа',
      kopecks: report.grossMarginKopecks,
      hint: marginBp === null ? 'в % не рассчитана: нет итога' : formatPercentBp(marginBp),
      tone: report.grossMarginKopecks >= 0 ? 'success' : 'danger',
    },
    {
      key: 'unknownCost',
      label: 'Без закупочной цены',
      text: `${report.unknownCostQty} шт.`,
      hint: report.partial ? 'маржа частичная' : 'себестоимость полная',
      tone: report.partial ? 'warning' : 'neutral',
    },
  ]
}

/**
 * Строка «Возврат по прошлым периодам»: показывается только при ненулевом
 * значении. Прошлые периоды не пересчитываются — это отдельный факт периода.
 */
export function previousPeriodsReturnLine(report: ProfitReportDto): { label: string; kopecks: number } | null {
  if (report.returnedFromPreviousPeriodsKopecks <= 0) {
    return null
  }
  return { label: 'Возврат по прошлым периодам', kopecks: report.returnedFromPreviousPeriodsKopecks }
}

/** Сводные подписи итогов продаж для карточек. */
export function salesTotalsView(totals: SalesTotalsDto): {
  salesQty: number
  returnsQty: number
  netKopecks: number
} {
  return {
    salesQty: totals.salesQty,
    returnsQty: totals.returnsQty,
    netKopecks: totals.netKopecks,
  }
}

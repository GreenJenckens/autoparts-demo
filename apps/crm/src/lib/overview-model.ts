/**
 * Модель обзора: подписи статусов заказов, суммы «сегодня», честные нули.
 * Источник данных — `GET /overview`; здесь только чистые преобразования.
 */

import { formatSessionDateTime } from './settings-model'
import { safeFormatRub } from './money'
import type { OverviewDto, OverviewFinanceDto } from './overview-api'
import { ORDER_STATUS_META } from './order-model'

export interface OverviewStatusRow {
  status: string
  label: string
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'
  count: number
}

/** Статусы заказов с непустыми значениями; неизвестный статус показывается как есть. */
export function overviewStatusRows(byStatus: Record<string, number>): OverviewStatusRow[] {
  return Object.entries(byStatus)
    .filter(([, value]) => value > 0)
    .map(([status, value]) => {
      const meta = ORDER_STATUS_META[status as keyof typeof ORDER_STATUS_META]
      return {
        status,
        label: meta?.label ?? status,
        tone: meta?.tone ?? 'neutral',
        count: value,
      }
    })
}

/** Формула итога дня: сторно уже со знаком и прибавляется как есть. */
export const TODAY_NET_FORMULA = 'поступления − расходы − возвраты + сторно'

/**
 * Итог денег за сегодня: поступления − расходы − возвраты + сторно.
 * Сторно дохода отрицательное (уменьшает итог), сторно расхода или возврата —
 * положительное (увеличивает). Формула совпадает с backend `finance.getSummary`.
 */
export function todayNetKopecks(finance: OverviewFinanceDto | null): number | null {
  if (!finance) {
    return null
  }
  return (
    finance.todayIncomeKopecks -
    finance.todayExpenseKopecks -
    finance.todayRefundKopecks +
    (finance.todayReversalKopecks ?? 0)
  )
}

/** Знаковая сумма для строки «Сторно»: «+…», «−…», ноль без знака. */
export function formatSignedKopecks(kopecks: number): string {
  if (kopecks > 0) {
    return `+${safeFormatRub(kopecks)}`
  }
  if (kopecks < 0) {
    return `−${safeFormatRub(Math.abs(kopecks))}`
  }
  return safeFormatRub(0)
}

/** «Обновлено 06.11.2026, 14:05»; без даты — честное «время не передано». */
export function overviewGeneratedLabel(generatedAt: string | null): string {
  if (!generatedAt) {
    return 'время не передано сервером'
  }
  return formatSessionDateTime(generatedAt)
}

/** Поставщики: «готовы 0 · без доступа 7 · ошибок 0» — без «подключено». */
export function overviewSuppliersText(suppliers: OverviewDto['suppliers']): string {
  return `готовы ${suppliers.ready} · без доступа ${suppliers.blockedExternal} · ошибок ${suppliers.error}`
}

/** Счётчики без данных: сервер не прислал финансы — показываем «нет данных», а не 0 ₽. */
export function financeAvailable(finance: OverviewFinanceDto | null): boolean {
  return finance !== null
}

export type OverviewQueueKey = 'orders' | 'receipts' | 'issue'

export interface OverviewQueue {
  key: OverviewQueueKey
  label: string
  count: number
  hint: string
}

/**
 * Реальные очереди рабочего дня из `GET /overview`: черновики заказов,
 * незавершённая приёмка и готовые к выдаче заказы. Неизвестный статус — 0,
 * а не выдуманное число; очередь без данных не скрывается.
 */
export function overviewQueues(overview: OverviewDto): OverviewQueue[] {
  return [
    {
      key: 'orders',
      label: 'Ожидают заказа',
      count: overview.orders.byStatus['draft'] ?? 0,
      hint: 'Черновики: клиент и позиции уже есть',
    },
    {
      key: 'receipts',
      label: 'Ожидают приёмки',
      count: overview.receipts.awaiting,
      hint: 'Товар приняли не полностью',
    },
    {
      key: 'issue',
      label: 'Ожидают выдачи',
      count: overview.orders.byStatus['ready'] ?? 0,
      hint: 'Оплачены и готовы к выдаче клиенту',
    },
  ]
}

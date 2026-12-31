/**
 * Статусы источников проценки для UI.
 *
 * Контракт: `ready` | `blocked_external` | `error`. Отсутствие ключей —
 * нормальное честное состояние `blocked_external` с причиной, а не «пустой успех».
 */

import {
  SUPPLIER_IDS,
  supplierFallbackTitle,
  type QuoteSourceDto,
  type SourceStatus,
  type SupplierDto,
} from '../../lib/catalog-api'

export type SourceTone = 'success' | 'warning' | 'danger' | 'neutral'

/** Состояние чипа источника: серверный статус, загрузка или отключённый источник. */
export type SourceChipStatus = SourceStatus | 'loading' | 'disabled'

export interface SourceChipInput {
  supplierId: string
  title: string
  status: SourceChipStatus
  offerCount?: number
  errorCode?: string | null
  errorMessage?: string | null
  durationMs?: number
}

export interface SourceStatusView {
  tone: SourceTone
  label: string
  detail?: string
}

/** Чипы-заглушки, пока идёт POST /quotes (экран не блокируется, статусы «запрашиваем»). */
export function pendingSourceChips(): SourceChipInput[] {
  return SUPPLIER_IDS.map((supplierId) => ({
    supplierId,
    title: supplierFallbackTitle(supplierId),
    status: 'loading',
  }))
}

/** Статусы до первого поиска: из GET /catalog/suppliers (настроен/без ключа/ошибка). */
export function preflightChips(suppliers: readonly SupplierDto[]): SourceChipInput[] {
  if (suppliers.length === 0) {
    return pendingSourceChips()
  }
  return suppliers.map((supplier) => ({
    supplierId: supplier.id,
    title: supplier.title,
    status: supplier.enabled ? (supplier.status === 'disabled' ? 'disabled' : supplier.status) : 'disabled',
  }))
}

function durationDetail(durationMs: number | undefined): string | undefined {
  if (typeof durationMs !== 'number' || !Number.isSafeInteger(durationMs) || durationMs < 0) {
    return undefined
  }
  return `Ответ за ${durationMs} мс`
}

/** Представление статуса после ответа сервера. */
export function sourceStatusView(chip: SourceChipInput): SourceStatusView {
  switch (chip.status) {
    case 'loading':
      return { tone: 'neutral', label: 'запрашиваем…', detail: 'Ждём ответ источника' }
    case 'disabled':
      return { tone: 'neutral', label: 'отключён', detail: 'Источник отключён в настройках' }
    case 'ready': {
      const count = chip.offerCount ?? 0
      if (count > 0) {
        return { tone: 'success', label: `готово · ${count}`, detail: durationDetail(chip.durationMs) }
      }
      return { tone: 'neutral', label: 'пусто', detail: 'Источник ответил, но предложений нет' }
    }
    case 'blocked_external':
      return {
        tone: 'warning',
        label: 'нет доступа',
        detail: chip.errorMessage ?? 'Внешний API недоступен: не настроены ключи или доступ',
      }
    case 'error':
      return { tone: 'danger', label: 'ошибка', detail: chip.errorMessage ?? 'Источник вернул ошибку' }
    default:
      return { tone: 'neutral', label: 'неизвестно' }
  }
}

/** Представление до поиска: «настроен» вместо «пусто» (офферов ещё не запрашивали). */
export function sourcePreflightView(chip: SourceChipInput): SourceStatusView {
  if (chip.status === 'ready') {
    return { tone: 'success', label: 'настроен' }
  }
  return sourceStatusView(chip)
}

/** Короткая сводка по источникам для шапки результатов. */
export function sourceSummaryLine(sources: readonly QuoteSourceDto[]): string {
  if (sources.length === 0) {
    return 'Статусы источников ещё не получены'
  }
  const ready = sources.filter((source) => source.status === 'ready').length
  const blocked = sources.filter((source) => source.status === 'blocked_external').length
  const errors = sources.filter((source) => source.status === 'error').length

  const parts = [`ответили ${ready} из ${sources.length}`]
  if (blocked > 0) parts.push(`без доступа ${blocked}`)
  if (errors > 0) parts.push(`с ошибкой ${errors}`)
  return parts.join(' · ')
}

/** Есть ли хоть один источник, который реально ответил. */
export function hasReadySource(sources: readonly QuoteSourceDto[]): boolean {
  return sources.some((source) => source.status === 'ready')
}

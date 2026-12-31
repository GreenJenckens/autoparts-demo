import type { AvitoPhotoSource } from './avito-progress-api'

export type ProgressTone = 'success' | 'warning' | 'neutral' | 'info'

export interface SourceView {
  label: string
  tone: ProgressTone
  trustLabel: string | null
  trustTone: ProgressTone | null
  external: boolean
}

const SOURCE_VIEWS: Record<string, SourceView> = {
  library: { label: 'Наша библиотека', tone: 'neutral', trustLabel: null, trustTone: null, external: false },
  supplier: { label: 'Сайт поставщика', tone: 'info', trustLabel: 'Фото поставщика', trustTone: 'info', external: false },
  manufacturer: { label: 'Сайт производителя', tone: 'success', trustLabel: 'Подтверждено производителем', trustTone: 'success', external: false },
  google: { label: 'Google', tone: 'warning', trustLabel: 'Внешний источник — может быть недостоверным', trustTone: 'warning', external: true },
  yandex: { label: 'Яндекс', tone: 'warning', trustLabel: 'Внешний источник — может быть недостоверным', trustTone: 'warning', external: true },
}

/** Источник и trust в CRM. Для неизвестного источника trust не выдумываем. */
export function avitoSourceView(source: AvitoPhotoSource | string): SourceView {
  const known = SOURCE_VIEWS[source]
  if (known) return known
  return { label: source || 'Источник не указан', tone: 'neutral', trustLabel: null, trustTone: null, external: false }
}

export const AVITO_PROGRESS_SOURCE_ROWS: Array<{ key: 'library' | 'supplier' | 'google' | 'yandex'; label: string; color: string }> = [
  { key: 'library', label: 'Наша библиотека', color: 'var(--pulse-accent)' },
  { key: 'supplier', label: 'Сайты поставщиков', color: 'var(--pulse-info)' },
  { key: 'google', label: 'Google', color: 'var(--pulse-warning)' },
  { key: 'yandex', label: 'Яндекс', color: 'var(--pulse-accent-2)' },
]

export const ACTIVITY_FRESH_MS = 3 * 60_000

export function isProgressActive(lastActivityAt: string | null, now = Date.now()): boolean {
  if (!lastActivityAt) return false
  const value = Date.parse(lastActivityAt)
  return Number.isFinite(value) && now - value < ACTIVITY_FRESH_MS
}

export function formatCoveragePercent(value: number): string {
  return `${value.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} %`
}

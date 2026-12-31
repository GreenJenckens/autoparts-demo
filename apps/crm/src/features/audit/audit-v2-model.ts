/**
 * Модель экрана «Журнал» v2: клиентский поиск по уже загруженным событиям,
 * группировка по дням и подписи счётчиков. Данные не подменяются: функции
 * работают только с реальными AuditItemDto, полученными по курсору.
 */

import {
  auditActionLabel,
  auditEntityLabel,
  auditTargetLabel,
  formatAuditDateTime,
  metadataEntries,
  type AuditItemDto,
} from '../../lib/audit-model'

export interface AuditClockParts {
  /** «06.11.2026» или пустая строка, если дата не распознана. */
  date: string
  /** «14:05:09» или «—». */
  time: string
}

/** Нормализация поисковой строки: регистр, «ё» → «е», пробелы. */
export function normalizeAuditSearch(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Поисковый запрос → токены (все должны встретиться в одном событии). */
export function auditSearchTokens(query: string): string[] {
  const normalized = normalizeAuditSearch(query)
  return normalized ? normalized.split(' ').filter(Boolean) : []
}

/**
 * Время и дата события из того же форматтера, что и в v1
 * («06.11.2026, 14:05:09»), чтобы формат и часовой пояс не расходились.
 */
export function auditClockParts(createdAt: string | null | undefined): AuditClockParts {
  const full = formatAuditDateTime(createdAt)
  if (full === '—') {
    return { date: '', time: '—' }
  }
  const splitAt = full.lastIndexOf(', ')
  if (splitAt === -1) {
    return { date: full, time: '' }
  }
  return { date: full.slice(0, splitAt), time: full.slice(splitAt + 2) }
}

/**
 * Всё, что видно в строке события, плюс сырые коды и ключи metadata.
 * Поиск не ходит на сервер и не знает о незагруженных страницах.
 */
export function auditItemHaystack(item: AuditItemDto): string {
  const metadata = metadataEntries(item.metadata).flatMap((entry) => [entry.key, entry.label, entry.value])
  return normalizeAuditSearch(
    [
      item.action,
      auditActionLabel(item.action),
      item.entity,
      auditEntityLabel(item.entity),
      item.entityId ?? '',
      auditTargetLabel(item),
      item.actor?.name ?? 'система',
      item.actor?.email ?? '',
      formatAuditDateTime(item.createdAt),
      item.createdAt ?? '',
      ...metadata,
    ].join(' '),
  )
}

export function matchesAuditTokens(item: AuditItemDto, tokens: readonly string[]): boolean {
  if (tokens.length === 0) {
    return true
  }
  const haystack = auditItemHaystack(item)
  return tokens.every((token) => haystack.includes(token))
}

/** Фильтр загруженных событий по поисковой строке; пустой запрос — все. */
export function filterAuditItems(items: readonly AuditItemDto[], tokens: readonly string[]): AuditItemDto[] {
  if (tokens.length === 0) {
    return [...items]
  }
  return items.filter((item) => matchesAuditTokens(item, tokens))
}

const MONTHS_GENITIVE = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
] as const

const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'] as const

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** Ключ дня события в локальном времени браузера (как и форматтер v1). */
export function auditDayKey(createdAt: string | null | undefined): string {
  if (!createdAt) {
    return 'unknown'
  }
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) {
    return 'unknown'
  }
  return localDayKey(date)
}

function parseDayKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!match) {
    return null
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null
  }
  return date
}

/** Заголовок дня без точечной даты, чтобы она не дублировалась в строке события. */
export function auditDayTitle(key: string): string {
  const date = parseDayKey(key)
  if (!date) {
    return 'Дата не указана'
  }
  return `${date.getDate()} ${MONTHS_GENITIVE[date.getMonth()]} ${date.getFullYear()}`
}

/** Подпись дня: «пятница · сегодня» / «четверг · вчера» / «пятница». */
export function auditDaySubtitle(key: string, now: Date): string {
  const date = parseDayKey(key)
  if (!date) {
    return ''
  }
  const weekday = WEEKDAYS[date.getDay()] ?? ''
  const todayKey = localDayKey(now)
  const yesterdayKey = localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  let relative = ''
  if (key === todayKey) {
    relative = 'сегодня'
  } else if (key === yesterdayKey) {
    relative = 'вчера'
  }
  return relative ? `${weekday} · ${relative}` : weekday
}

export interface AuditDayGroup {
  key: string
  title: string
  subtitle: string
  items: AuditItemDto[]
}

/** Группировка ленты по дням с сохранением порядка событий внутри дня. */
export function groupAuditItemsByDay(items: readonly AuditItemDto[], now: Date): AuditDayGroup[] {
  const groups: AuditDayGroup[] = []
  const byKey = new Map<string, AuditDayGroup>()
  for (const item of items) {
    const key = auditDayKey(item.createdAt)
    let group = byKey.get(key)
    if (!group) {
      group = { key, title: auditDayTitle(key), subtitle: auditDaySubtitle(key, now), items: [] }
      byKey.set(key, group)
      groups.push(group)
    }
    group.items.push(item)
  }
  return groups
}

/** Русская форма множественного числа: 1 событие, 2 события, 5 событий. */
export function pluralRu(count: number, one: string, few: string, many: string): string {
  const mod10 = Math.abs(count) % 10
  const mod100 = Math.abs(count) % 100
  if (mod10 === 1 && mod100 !== 11) {
    return one
  }
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return few
  }
  return many
}

export function auditEventsLabel(count: number): string {
  return `${count} ${pluralRu(count, 'событие', 'события', 'событий')}`
}

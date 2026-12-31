/**
 * Модель экрана «Запросы подбора»: чистые функции над реальным PickRequestDto.
 *
 * Никаких вычисляемых «номеров», VIN, клиентов или менеджеров здесь нет —
 * только поля DTO: id, name, phone, email, vehicle, part, comment, status,
 * createdAt, updatedAt. Фильтры, поиск и счётчики работают по загруженной
 * выборке API (до 100 последних обращений), а не по всей базе.
 */
import type { PickRequestDto, PickRequestStatus } from '../../lib/requests-api'

export type RequestStatusFilter = 'all' | PickRequestStatus

/** Порядок воронки: все → новые → в работе → закрыты → отменены. */
export const REQUEST_STATUS_FILTERS: readonly RequestStatusFilter[] = [
  'all',
  'new',
  'in_progress',
  'done',
  'cancelled',
]

/** Подписи фильтров-воронки (множественное число, как в макете clients.html). */
export const REQUEST_FILTER_LABELS: Record<RequestStatusFilter, string> = {
  all: 'Все',
  new: 'Новые',
  in_progress: 'В работе',
  done: 'Закрыты',
  cancelled: 'Отменены',
}

/** Подписи статусов заявки в чипе строки/карточки. */
export const REQUEST_STATUS_LABELS: Record<PickRequestStatus, string> = {
  new: 'Новая',
  in_progress: 'В работе',
  done: 'Закрыта',
  cancelled: 'Отменена',
}

export type RequestStatusTone = 'info' | 'warning' | 'success' | 'neutral'

/** Тон чипа статуса: новая — info, в работе — warning, закрыта — success, отменена — neutral. */
export const REQUEST_STATUS_TONES: Record<PickRequestStatus, RequestStatusTone> = {
  new: 'info',
  in_progress: 'warning',
  done: 'success',
  cancelled: 'neutral',
}

export interface RequestCounts {
  all: number
  new: number
  in_progress: number
  done: number
  cancelled: number
}

export function emptyRequestCounts(): RequestCounts {
  return { all: 0, new: 0, in_progress: 0, done: 0, cancelled: 0 }
}

function isKnownStatus(value: string): value is PickRequestStatus {
  return value === 'new' || value === 'in_progress' || value === 'done' || value === 'cancelled'
}

/** Честные счётчики по загруженным заявкам: неизвестный статус не превращается в NaN. */
export function countRequests(items: readonly PickRequestDto[]): RequestCounts {
  const counts = emptyRequestCounts()
  for (const item of items) {
    counts.all += 1
    if (isKnownStatus(item.status)) {
      counts[item.status] += 1
    }
  }
  return counts
}

/** Русское склонение: «1 обращение», «2 обращения», «5 обращений». */
export function pluralRequests(count: number): string {
  const abs = Math.abs(count)
  const mod10 = abs % 10
  const mod100 = abs % 100
  if (mod10 === 1 && mod100 !== 11) return `${count} обращение`
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} обращения`
  return `${count} обращений`
}

/** Нормализация поискового запроса: регистр, «ё», лишние пробелы. */
export function normalizeRequestQuery(value: string): string {
  return value.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ')
}

function searchableText(item: PickRequestDto): string {
  return normalizeRequestQuery(
    [item.id, item.name, item.phone, item.email ?? '', item.vehicle ?? '', item.part, item.comment ?? ''].join(' '),
  )
}

/**
 * Совпадение заявки фильтру статуса и поисковому запросу.
 * Каждое слово запроса должно найтись в реальных полях DTO; для телефонных
 * слов дополнительно сравниваются только цифры (удобно искать «900 000»).
 */
export function matchesRequest(
  item: PickRequestDto,
  filter: RequestStatusFilter,
  query: string,
): boolean {
  if (filter !== 'all' && item.status !== filter) return false
  const tokens = normalizeRequestQuery(query).split(' ').filter(Boolean)
  if (tokens.length === 0) return true
  const haystack = searchableText(item)
  const phoneDigits = item.phone.replace(/\D/g, '')
  return tokens.every((token) => {
    if (haystack.includes(token)) return true
    const tokenDigits = token.replace(/\D/g, '')
    return tokenDigits.length > 0 && /^[+\d\s().-]+$/.test(token) && phoneDigits.includes(tokenDigits)
  })
}

export function filterRequests(
  items: readonly PickRequestDto[],
  filter: RequestStatusFilter,
  query: string,
): PickRequestDto[] {
  return items.filter((item) => matchesRequest(item, filter, query))
}

/** Короткая подпись реального UUID заявки (первые 8 символов); полный id — в title. */
export function shortRequestId(id: string): string {
  const trimmed = id.trim()
  if (!trimmed) return '—'
  return trimmed.length > 8 ? trimmed.slice(0, 8) : trimmed
}

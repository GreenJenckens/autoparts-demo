/**
 * История поисковых запросов на сайте (как в CRM): до 6 пар «артикул + бренд»
 * в localStorage, без персональных данных. Битый JSON и недоступное хранилище
 * не должны ломать поиск.
 */

export const SEARCH_HISTORY_KEY = 'autoparts-demo.invalid.search-history.v1'
export const SEARCH_HISTORY_LIMIT = 6
const ARTICLE_MAX_LENGTH = 80
const BRAND_MAX_LENGTH = 80

export interface SearchHistoryEntry {
  article: string
  brand: string
}

function clean(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, maxLength)
}

function normalizeEntry(value: unknown): SearchHistoryEntry | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const article = clean(record['article'], ARTICLE_MAX_LENGTH)
  if (article.length === 0) return null
  return { article, brand: clean(record['brand'], BRAND_MAX_LENGTH) }
}

function entryKey(entry: SearchHistoryEntry): string {
  return `${entry.article.toLowerCase()}\u0000${entry.brand.toLowerCase()}`
}

/** Читает историю из localStorage; повреждённые записи отбрасываются, дубли схлопываются. */
export function readSearchHistory(): SearchHistoryEntry[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(SEARCH_HISTORY_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    const entries: SearchHistoryEntry[] = []
    for (const item of parsed) {
      const entry = normalizeEntry(item)
      if (!entry) continue
      const key = entryKey(entry)
      if (seen.has(key)) continue
      seen.add(key)
      entries.push(entry)
      if (entries.length >= SEARCH_HISTORY_LIMIT) break
    }
    return entries
  } catch {
    return []
  }
}

export function writeSearchHistory(entries: readonly SearchHistoryEntry[]): void {
  if (typeof window === 'undefined') return
  const normalized: SearchHistoryEntry[] = []
  const seen = new Set<string>()
  for (const item of entries) {
    const entry = normalizeEntry(item)
    if (!entry) continue
    const key = entryKey(entry)
    if (seen.has(key)) continue
    seen.add(key)
    normalized.push(entry)
    if (normalized.length >= SEARCH_HISTORY_LIMIT) break
  }
  try {
    window.localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(normalized))
  } catch {
    // приватный режим или квота — история останется только в памяти страницы
  }
}

/** Запоминает удачный поиск в начало истории (до 6 записей) и возвращает новый список. */
export function rememberSearch(entry: SearchHistoryEntry): SearchHistoryEntry[] {
  const normalized = normalizeEntry(entry)
  const current = readSearchHistory()
  if (!normalized) return current
  const key = entryKey(normalized)
  const next = [normalized, ...current.filter((item) => entryKey(item) !== key)].slice(0, SEARCH_HISTORY_LIMIT)
  writeSearchHistory(next)
  return next
}

export function clearSearchHistory(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(SEARCH_HISTORY_KEY)
  } catch {
    // хранилище недоступно — очищать нечего
  }
}

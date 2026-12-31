/**
 * Сериализация search-параметров маршрутов CRM.
 *
 * Стандартный сериализатор TanStack Router прогоняет строки через JSON.parse,
 * из-за чего числовой артикул «77777» попадал в URL как `article="77777"`
 * (в кавычках) и ломал шаринговые ссылки. Здесь примитивы пишутся как есть,
 * а JSON используется только для сложных значений (массивы/объекты).
 */

/** Search-объект → строка `?a=1&b=2` (пустая строка, если параметров нет). */
export function stringifySearchParams(search: Record<string, unknown>): string {
  const params = new URLSearchParams()

  for (const [key, value] of Object.entries(search)) {
    if (value === undefined || value === null || value === false) {
      continue
    }
    if (value === true) {
      params.set(key, 'true')
      continue
    }
    if (typeof value === 'string') {
      if (value.length > 0) {
        params.set(key, value)
      }
      continue
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      params.set(key, String(value))
      continue
    }
    try {
      params.set(key, JSON.stringify(value))
    } catch {
      // Несериализуемое значение просто не попадает в URL.
    }
  }

  const result = params.toString()
  return result.length > 0 ? `?${result}` : ''
}

/** Строка `?a=1&b=2` → search-объект. Примитивы остаются строками (типы приводит validateSearch). */
export function parseSearchParams(searchString: string): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  const raw = searchString.startsWith('?') ? searchString.slice(1) : searchString
  const params = new URLSearchParams(raw)

  for (const [key, value] of params.entries()) {
    // JSON-fallback только для явно сложных значений; «77777» остаётся строкой.
    if (value.startsWith('{') || value.startsWith('[')) {
      try {
        result[key] = JSON.parse(value) as unknown
        continue
      } catch {
        result[key] = value
        continue
      }
    }
    result[key] = value
  }

  return result
}

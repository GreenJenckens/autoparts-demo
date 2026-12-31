/** Безопасный разбор JSON-ответов API: никаких падений на неожиданных типах. */

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** Число/строка → строка (bigint identity приходит как number или string). */
export function asLabel(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return null
}

export function asInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null
}

export function asNonNegativeInt(value: unknown): number | null {
  const parsed = asInt(value)
  return parsed !== null && parsed >= 0 ? parsed : null
}

export function asBool(value: unknown): boolean {
  return value === true
}

/** `{ items: [...] }` или голый массив → массив. */
export function readItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) {
    return payload
  }
  const record = asRecord(payload)
  return record ? asArray(record['items']) : []
}

/** Читает `{ client: {...} }` или сам объект. */
export function readNested(payload: unknown, key: string): Record<string, unknown> | null {
  const record = asRecord(payload)
  if (!record) {
    return null
  }
  return asRecord(record[key]) ?? record
}

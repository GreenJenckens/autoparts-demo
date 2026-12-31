/** Небольшие форматтеры, общие для оболочки и экранов. */

/** Инициалы из имени: «Иван Петров» → «ИП». */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  const letters = parts.slice(0, 2).map((part) => part.slice(0, 1).toUpperCase())
  return letters.join('') || 'ПА'
}

/** Время «ЧЧ:ММ» по локали пользователя (для статуса обновления health). */
export function formatTime(timestamp: number | null): string | null {
  if (timestamp === null) {
    return null
  }
  try {
    return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(timestamp))
  } catch {
    return null
  }
}

/**
 * Дата+время из ISO-строки: «06.11, 00:45». Некорректная/пустая дата → null,
 * чтобы история не показывала «Invalid Date».
 */
export function formatShortDateTime(value: string | null | undefined): string | null {
  if (!value) {
    return null
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return null
  }
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  } catch {
    return null
  }
}

/** Ввод сумм в рублях ↔ целые копейки. Float-арифметика не используется. */

import { formatRub, parseRubToKopecks } from '@autopartsdemo/core'

/**
 * Разбирает ввод суммы в рубли.
 * `undefined` — пусто, `null` — некорректно/отрицательно, иначе целые копейки.
 */
export function parseMoneyInput(input: string): number | undefined | null {
  const trimmed = input.trim()
  if (trimmed.length === 0) {
    return undefined
  }
  try {
    const kopecks = parseRubToKopecks(trimmed)
    return kopecks >= 0 && Number.isSafeInteger(kopecks) ? kopecks : null
  } catch {
    return null
  }
}

/** Показывает копейки в поле ввода без «₽»: 123456 → «1 234,56». */
export function formatMoneyInput(kopecks: number | undefined): string {
  if (kopecks === undefined) {
    return ''
  }
  try {
    return formatRub(kopecks).replace(/\s*₽\s*$/u, '')
  } catch {
    return ''
  }
}

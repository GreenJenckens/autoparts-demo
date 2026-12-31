/** Деньги и проценты для UI: только целые копейки, никакого float-накопления. */

import { formatRub } from '@autopartsdemo/core'

/** Безопасное форматирование копеек: некорректное значение не роняет экран. */
export function safeFormatRub(kopecks: number): string {
  try {
    return formatRub(kopecks)
  } catch {
    return '—'
  }
}

/** Процент в базисных пунктах → «25,50 %» (2550 = 25.50 %). Без float-«хвостов». */
export function formatMarginPercent(marginPercentBp: number): string {
  const sign = marginPercentBp < 0 ? '-' : ''
  const absolute = Math.abs(Math.trunc(marginPercentBp))
  const whole = Math.trunc(absolute / 100)
  const fraction = absolute % 100
  const fractionText = fraction === 0 ? '' : `,${String(fraction).padStart(2, '0')}`
  return `${sign}${whole}${fractionText} %`
}

/**
 * Наценка к закупке в базисных пунктах → «14,5 %» (1450 = 14.5 %).
 * Без float-«хвостов» и без лишних нулей: 1400 → «14 %», 1401 → «14,01 %».
 */
export function formatMarkupPercent(markupBp: number): string {
  const sign = markupBp < 0 ? '-' : ''
  const absolute = Math.abs(Math.trunc(markupBp))
  const whole = Math.trunc(absolute / 100)
  const fraction = absolute % 100
  const fractionText = fraction === 0 ? '' : `,${String(fraction).padStart(2, '0').replace(/0+$/u, '')}`
  return `${sign}${whole}${fractionText} %`
}

/** Сумма двух копеечных величин с проверкой безопасного диапазона. */
export function sumKopecks(values: readonly number[]): number {
  let total = 0
  for (const value of values) {
    if (!Number.isSafeInteger(value)) {
      return Number.NaN
    }
    total += value
    if (!Number.isSafeInteger(total)) {
      return Number.NaN
    }
  }
  return total
}

/** Безопасное умножение копеек на целое количество. */
export function multiplyKopecks(kopecks: number, quantity: number): number {
  if (!Number.isSafeInteger(kopecks) || !Number.isSafeInteger(quantity) || quantity < 0) {
    return Number.NaN
  }
  const result = kopecks * quantity
  return Number.isSafeInteger(result) ? result : Number.NaN
}

/**
 * Ручная позиция (срез 7, A03): продавец вводит деталь сам, когда источники
 * поставщиков не настроены или не вернули предложений.
 *
 * Модель чистая и тестируемая: поля формы → проверка → снимок для
 * `POST /cart/items { qty, snapshot }`. Закупочная цена входит в снимок только
 * при праве `catalog:price_purchase` — иначе сервер её не получит и не покажет.
 * Никаких значений по умолчанию «из головы»: пустое поле остаётся пустым.
 */

import { parseMoneyInput } from './money-input'
import type { CartSnapshotInput } from './orders-api'

export interface ManualItemValues {
  brand: string
  article: string
  name: string
  /** Ввод строкой: пустое/дробное значение — ошибка, а не 1 «по умолчанию». */
  qty: string
  deliveryDays: string
  retailPrice: string
  purchasePrice: string
}

export const EMPTY_MANUAL_ITEM: ManualItemValues = {
  brand: '',
  article: '',
  name: '',
  qty: '1',
  deliveryDays: '0',
  retailPrice: '',
  purchasePrice: '',
}

export type ManualItemField = keyof ManualItemValues

export type ManualItemErrors = Partial<Record<ManualItemField, string>>

export interface ManualItemDraft {
  qty: number
  snapshot: CartSnapshotInput
}

export type ManualItemValidation =
  | { ok: true; draft: ManualItemDraft }
  | { ok: false; errors: ManualItemErrors }

export interface ManualItemOptions {
  /** Показывать/отправлять закупочную цену может только роль с правом. */
  canSeePurchase: boolean
}

const MAX_QTY = 1000
const MAX_DELIVERY_DAYS = 365
const MAX_BRAND = 200
const MAX_ARTICLE = 256
const MAX_NAME = 1000

function isIntegerString(value: string, max: number): boolean {
  return /^\d{1,6}$/.test(value) && Number(value) <= max
}

/**
 * Проверка формы ручной позиции. `errors` — по полям, чтобы показать текст
 * рядом с вводом; снимок собирается только при полностью корректном вводе.
 */
export function validateManualItem(values: ManualItemValues, options: ManualItemOptions): ManualItemValidation {
  const errors: ManualItemErrors = {}

  const brand = values.brand.trim()
  const article = values.article.trim()
  const name = values.name.trim()
  const qtyText = values.qty.trim()
  const deliveryText = values.deliveryDays.trim()

  if (brand.length === 0) {
    errors.brand = 'Укажите бренд'
  } else if (brand.length > MAX_BRAND) {
    errors.brand = `Бренд — не больше ${MAX_BRAND} символов`
  }

  if (article.length === 0) {
    errors.article = 'Укажите артикул'
  } else if (article.length > MAX_ARTICLE) {
    errors.article = `Артикул — не больше ${MAX_ARTICLE} символов`
  }

  if (name.length === 0) {
    errors.name = 'Укажите название позиции'
  } else if (name.length > MAX_NAME) {
    errors.name = `Название — не больше ${MAX_NAME} символов`
  }

  let qty = 0
  if (!isIntegerString(qtyText, MAX_QTY) || Number(qtyText) < 1) {
    errors.qty = `Количество — целое число от 1 до ${MAX_QTY}`
  } else {
    qty = Number(qtyText)
  }

  let deliveryDays = 0
  if (deliveryText.length > 0) {
    if (!isIntegerString(deliveryText, MAX_DELIVERY_DAYS)) {
      errors.deliveryDays = `Срок — целое число дней от 0 до ${MAX_DELIVERY_DAYS}`
    } else {
      deliveryDays = Number(deliveryText)
    }
  }

  const retail = parseMoneyInput(values.retailPrice)
  if (retail === undefined) {
    errors.retailPrice = 'Укажите розничную цену'
  } else if (retail === null) {
    errors.retailPrice = 'Розничная цена — неотрицательное число'
  }

  // Закупка: поле есть только у ролей с правом. Пустое поле — «не указано»,
  // это честнее нуля и не ломает расчёт маржи отчёта.
  let purchase: number | undefined
  if (options.canSeePurchase) {
    const parsed = parseMoneyInput(values.purchasePrice)
    if (parsed === null) {
      errors.purchasePrice = 'Закупочная цена — неотрицательное число'
    } else {
      purchase = parsed
    }
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    draft: {
      qty,
      snapshot: {
        brand,
        article,
        name,
        retailPriceKopecks: retail as number,
        ...(purchase !== undefined ? { purchasePriceKopecks: purchase } : {}),
        deliveryDays,
      },
    },
  }
}

/** Текст успешной операции: без «успешно», но с тем, что именно добавилось. */
export function manualItemAddedText(draft: ManualItemDraft, totalQty: number): string {
  const { brand, article } = draft.snapshot
  return `Добавлено вручную: ${brand} ${article} · ${draft.qty} шт. В корзине всего ${totalQty} шт.`
}

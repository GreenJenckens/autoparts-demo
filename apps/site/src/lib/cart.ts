/** Корзина сайта: локальное состояние до оформления заказа. */

export const CART_STORAGE_KEY = 'autoparts-demo.invalid.v2'
const LEGACY_CART_STORAGE_KEY = 'autoparts-demo.invalid.v1'

export interface CartItem {
  brand: string
  article: string
  name: string
  priceKopecks: number
  deliveryDays: number
  quantity: number
  /** Last observed stock of this offer, never a substitute for server validation. */
  availableQuantity?: number
}

export interface CartSnapshot {
  items: CartItem[]
  legacySnapshot: string | null
}

/** Reading the storefront must not migrate or delete a cart an older build can still use. */
export function loadCart(): CartSnapshot {
  const empty = { items: [], legacySnapshot: null }
  if (typeof window === 'undefined') return empty
  try {
    const current = window.localStorage.getItem(CART_STORAGE_KEY)
    const legacySnapshot = current === null ? window.localStorage.getItem(LEGACY_CART_STORAGE_KEY) : null
    const raw = current ?? legacySnapshot
    if (raw === null) return empty
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return empty
    const items = parsed.filter(isCartItem)
    // Do not retire a partially readable snapshot on behalf of a client that could not import it.
    return { items, legacySnapshot: items.length === parsed.length ? legacySnapshot : null }
  } catch {
    return empty
  }
}

export function readCart(): CartItem[] {
  return loadCart().items
}

/** Persist only after an actual cart change. Never publish new terms under the old key. */
export function writeCart(items: readonly CartItem[], legacySnapshot: string | null = null): boolean {
  if (typeof window === 'undefined') return false
  try {
    window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(items))
    // Preserve any separate legacy cart created or changed by an older storefront.
    if (legacySnapshot !== null && window.localStorage.getItem(LEGACY_CART_STORAGE_KEY) === legacySnapshot) {
      window.localStorage.removeItem(LEGACY_CART_STORAGE_KEY)
    }
    return true
  } catch {
    return false
  }
}
function isCartItem(value: unknown): value is CartItem {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Record<string, unknown>
  return (
    typeof item['brand'] === 'string' &&
    typeof item['article'] === 'string' &&
    typeof item['name'] === 'string' &&
    typeof item['priceKopecks'] === 'number' &&
    Number.isSafeInteger(item['priceKopecks']) &&
    item['priceKopecks'] >= 0 &&
    typeof item['deliveryDays'] === 'number' &&
    Number.isSafeInteger(item['deliveryDays']) && item['deliveryDays'] >= 0 &&
    (item['availableQuantity'] === undefined || (typeof item['availableQuantity'] === 'number' && Number.isSafeInteger(item['availableQuantity']) && item['availableQuantity'] > 0)) &&
    typeof item['quantity'] === 'number' &&
    Number.isSafeInteger(item['quantity']) &&
    item['quantity'] >= 1
  )
}

export const MAX_CART_LINES = 20

export interface RemovedCartLine {
  item: CartItem
  index: number
}

/** Undo an explicit removal, including a legacy cart that already held more than 20 lines. */
export function restoreCartLine(items: readonly CartItem[], { item, index }: RemovedCartLine): CartItem[] {
  if (items.some(row => cartLineKey(row) === cartLineKey(item))) return [...items]
  const position = Math.max(0, Math.min(items.length, index))
  return [...items.slice(0, position), item, ...items.slice(position)]
}

export function cartCheckoutIssue(items: readonly CartItem[]): string | null {
  if (items.length > MAX_CART_LINES) {
    return `В одном заказе не больше ${MAX_CART_LINES} позиций. Сейчас в корзине ${items.length}. Уберите лишние позиции, чтобы продолжить.`
  }
  if (items.some(item => item.quantity > cartQuantityLimit(item))) {
    return 'В одной из позиций указан объём больше доступного. Уменьшите количество в корзине.'
  }
  return null
}

/** Published retail terms identify the row; do not merge a quick offer into a cheaper one. */
export function cartLineKey(item: Pick<CartItem, 'brand' | 'article' | 'priceKopecks' | 'deliveryDays'>): string {
  return JSON.stringify([item.brand.trim().toUpperCase(), item.article.trim().toUpperCase(), item.priceKopecks, item.deliveryDays])
}

export function cartQuantityLimit(item: Pick<CartItem, 'availableQuantity'>): number {
  return item.availableQuantity === undefined ? 99 : Math.max(0, Math.min(99, Math.floor(item.availableQuantity)))
}

export function offerEta(days: number): string {
  return days === 0 ? 'Поставка сегодня' : `Поставка: ${days} дн.`
}

export function addToCart(items: readonly CartItem[], next: CartItem): CartItem[] {
  const key = cartLineKey(next)
  const index = items.findIndex((item) => cartLineKey(item) === key)
  if (!Number.isSafeInteger(next.quantity) || next.quantity < 1 || cartQuantityLimit(next) < 1) return [...items]
  if (index < 0) return items.length >= MAX_CART_LINES ? [...items] : [...items, { ...next, quantity: Math.min(cartQuantityLimit(next), next.quantity) }]
  return items.map((item, i) => {
    if (i !== index) return item
    const latest = { ...item, ...next }
    return { ...latest, quantity: Math.min(cartQuantityLimit(latest), item.quantity + next.quantity) }
  })
}

export function updateCartQuantity(items: readonly CartItem[], key: string, quantity: number): CartItem[] {
  if (!Number.isSafeInteger(quantity)) return [...items]
  if (quantity <= 0) return removeFromCart(items, key)
  return items.map((item) => cartLineKey(item) === key
    ? { ...item, quantity: quantity < item.quantity ? quantity : Math.min(Math.max(item.quantity, cartQuantityLimit(item)), quantity) }
    : item)
}

export function removeFromCart(items: readonly CartItem[], key: string): CartItem[] {
  return items.filter((item) => cartLineKey(item) !== key)
}

export function cartCount(items: readonly CartItem[]): number {
  return items.reduce((sum, item) => sum + item.quantity, 0)
}

export function cartTotal(items: readonly CartItem[]): number {
  return items.reduce((sum, item) => sum + item.priceKopecks * item.quantity, 0)
}

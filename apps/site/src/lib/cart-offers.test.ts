import { describe, expect, it, vi } from 'vitest'
import { addToCart, offerEta, cartCheckoutIssue, CART_STORAGE_KEY, loadCart, readCart, restoreCartLine, writeCart, cartLineKey, MAX_CART_LINES, removeFromCart, updateCartQuantity, type CartItem } from './cart'

const fast:CartItem = {brand:'TEST',article:'A1',name:'Тест',priceKopecks:2300,deliveryDays:1,quantity:1}
const slow = {...fast,priceKopecks:1900,deliveryDays:4}
describe('строки розничных предложений', () => {
  it('не обозначает срок поставщика как наличие на местном складе', () => {
    expect(offerEta(0)).toBe('Поставка сегодня')
    expect(offerEta(2)).toBe('Поставка: 2 дн.')
  })
  it('изменение количества и удаление действуют на выбранную цену и срок', () => {
    const lines = addToCart(addToCart([fast],slow),{...fast,brand:' test '})
    expect(lines.map(l=>l.quantity)).toEqual([2,1])
    const updated = updateCartQuantity(lines,cartLineKey(slow),4)
    expect(updated.map(l=>l.quantity)).toEqual([2,4])
    expect(removeFromCart(updated,cartLineKey(fast))).toEqual([{...slow,quantity:4}])
  })
  it('разрешает 20 строк и увеличение существующей, но не 21-ю', () => {
    const full = Array.from({length:MAX_CART_LINES},(_,i)=>({...fast,article:String(i)}))
    expect(addToCart(full,fast)).toEqual(full)
    expect(addToCart(full,full[0]!).at(0)?.quantity).toBe(2)
    expect(updateCartQuantity(full,cartLineKey(full[1]!),100)[1]?.quantity).toBe(99)
  })
  it('moves a v1 cart without exposing v2 checkout lines to rollback and does not resurrect a stale snapshot', () => {
    const legacyKey = 'autoparts-demo.invalid.v1'
    window.localStorage.removeItem(CART_STORAGE_KEY)
    window.localStorage.setItem(legacyKey, JSON.stringify([fast]))
    try {
      const loaded = loadCart()
      expect(loaded.items).toEqual([fast])
      expect(window.localStorage.getItem(legacyKey)).toBe(JSON.stringify([fast]))
      expect(window.localStorage.getItem(CART_STORAGE_KEY)).toBeNull()
      expect(writeCart([fast, slow], loaded.legacySnapshot)).toBe(true)
      expect(window.localStorage.getItem(legacyKey)).toBeNull()
      expect(readCart()).toEqual([fast, slow])
      writeCart([])
      expect(readCart()).toEqual([])
    } finally {
      window.localStorage.removeItem(legacyKey)
      window.localStorage.removeItem(CART_STORAGE_KEY)
    }
  })

  it('leaves the old snapshot intact if the browser disallows allocating a new key', () => {
    const legacyKey = 'autoparts-demo.invalid.v1'
    window.localStorage.removeItem(CART_STORAGE_KEY)
    const original = JSON.stringify([fast])
    window.localStorage.setItem(legacyKey, original)
    const blockedWrite = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
    try {
      const loaded = loadCart()
      expect(loaded.items).toEqual([fast])
      expect(writeCart([fast, slow], loaded.legacySnapshot)).toBe(false)
      expect(window.localStorage.getItem(CART_STORAGE_KEY)).toBeNull()
      expect(window.localStorage.getItem(legacyKey)).toBe(original)
    } finally {
      blockedWrite.mockRestore()
      window.localStorage.removeItem(legacyKey)
    }
  })

  it('does not remove a changed legacy rollback cart or repopulate v2 from it', () => {
    const legacyKey = 'autoparts-demo.invalid.v1'
    window.localStorage.removeItem(CART_STORAGE_KEY)
    window.localStorage.setItem(legacyKey, JSON.stringify([fast]))
    try {
      const loaded = loadCart()
      const separate = JSON.stringify([{ ...fast, article: 'ROLLBACK-CART' }])
      window.localStorage.setItem(legacyKey, separate)
      expect(writeCart([], loaded.legacySnapshot)).toBe(true)
      expect(window.localStorage.getItem(legacyKey)).toBe(separate)
      expect(readCart()).toEqual([])
    } finally {
      window.localStorage.removeItem(legacyKey)
      window.localStorage.removeItem(CART_STORAGE_KEY)
    }
  })

  it('caps stock at the selected offer and carries forward older rows without stock', () => {
    const limited = {...fast, availableQuantity: 2}
    expect(updateCartQuantity([limited],cartLineKey(limited),4)[0]?.quantity).toBe(2)
    expect(addToCart(addToCart([limited],limited),limited)[0]?.quantity).toBe(2)
    expect(addToCart([{...fast,quantity:8}],limited)[0]).toMatchObject({quantity:2,availableQuantity:2})
    expect(updateCartQuantity([fast],cartLineKey(fast),8)[0]?.quantity).toBe(8)
    expect(addToCart([], {...limited,availableQuantity:0})).toEqual([])
  })

  it('preserves all legacy rows on mount/write and on undo, while blocking checkout or another distinct row', () => {
    const legacy = Array.from({length:21}, (_,i) => ({ ...fast, article:String(i), quantity:i === 0 ? 105 : 1 }))
    window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(legacy))
    try {
      const loaded = readCart()
      writeCart(loaded)
      expect(readCart()).toEqual(legacy)
      expect(cartCheckoutIssue(loaded)).toContain('Сейчас в корзине 21')
      expect(addToCart(loaded,{...fast,article:'new'})).toEqual(legacy)
      const removed = {item: loaded[5]!,index:5}
      const shortened = removeFromCart(loaded,cartLineKey(removed.item))
      expect(shortened).toHaveLength(20)
      expect(cartCheckoutIssue(shortened)).toContain('Уменьшите количество')
      const corrected = updateCartQuantity(shortened,cartLineKey(loaded[0]!),99)
      expect(cartCheckoutIssue(corrected)).toBeNull()
      writeCart(restoreCartLine(shortened,removed))
      expect(readCart()).toEqual(legacy)
    } finally {
      localStorage.removeItem(CART_STORAGE_KEY)
    }
  })

})

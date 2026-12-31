import { describe, expect, it } from 'vitest'

import {
  EMPTY_MANUAL_ITEM,
  manualItemAddedText,
  validateManualItem,
  type ManualItemValues,
} from './manual-item'

function values(overrides: Partial<ManualItemValues> = {}): ManualItemValues {
  return {
    ...EMPTY_MANUAL_ITEM,
    brand: 'BOSCH',
    article: '0 986 424 888',
    name: 'Колодки тормозные передние',
    qty: '2',
    deliveryDays: '1',
    retailPrice: '12 500,50',
    purchasePrice: '9 000',
    ...overrides,
  }
}

const WITH_PURCHASE = { canSeePurchase: true }
const WITHOUT_PURCHASE = { canSeePurchase: false }

describe('ручная позиция: проверка и снимок', () => {
  it('корректные поля превращаются в снимок POST /cart/items', () => {
    const result = validateManualItem(values(), WITH_PURCHASE)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.draft.qty).toBe(2)
    expect(result.draft.snapshot).toEqual({
      brand: 'BOSCH',
      article: '0 986 424 888',
      name: 'Колодки тормозные передние',
      retailPriceKopecks: 1_250_050,
      purchasePriceKopecks: 900_000,
      deliveryDays: 1,
    })
  })

  it('без права закупки поле не попадает в снимок, даже если введено', () => {
    const result = validateManualItem(values({ purchasePrice: '9 000' }), WITHOUT_PURCHASE)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect('purchasePriceKopecks' in result.draft.snapshot).toBe(false)
  })

  it('пустой срок — 0 дней, пустая закупка — не отправляется', () => {
    const result = validateManualItem(values({ deliveryDays: '', purchasePrice: '' }), WITH_PURCHASE)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.draft.snapshot.deliveryDays).toBe(0)
    expect('purchasePriceKopecks' in result.draft.snapshot).toBe(false)
  })

  it('пробелы по краям обрезаются, а не попадают в название', () => {
    const result = validateManualItem(values({ brand: '  BOSCH ', article: ' A-1 ', name: '  Деталь  ' }), WITHOUT_PURCHASE)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.draft.snapshot).toMatchObject({ brand: 'BOSCH', article: 'A-1', name: 'Деталь' })
  })
})

describe('ручная позиция: ошибки полей', () => {
  it('пустые обязательные поля дают ошибки у полей', () => {
    const result = validateManualItem(
      values({ brand: ' ', article: '', name: '', retailPrice: '' }),
      WITH_PURCHASE,
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors.brand).toContain('бренд')
    expect(result.errors.article).toContain('артикул')
    expect(result.errors.name).toContain('название')
    expect(result.errors.retailPrice).toContain('розничную')
  })

  it('количество — только целое 1..1000', () => {
    for (const qty of ['0', '-1', '1,5', 'abc', '1001', '']) {
      const result = validateManualItem(values({ qty }), WITH_PURCHASE)
      expect(result.ok, `qty=${qty}`).toBe(false)
      if (!result.ok) expect(result.errors.qty).toContain('1 до 1000')
    }
    expect(validateManualItem(values({ qty: '1' }), WITH_PURCHASE).ok).toBe(true)
    expect(validateManualItem(values({ qty: '1000' }), WITH_PURCHASE).ok).toBe(true)
  })

  it('срок — целое 0..365 дней', () => {
    for (const deliveryDays of ['-1', '1,5', '366', 'abc']) {
      const result = validateManualItem(values({ deliveryDays }), WITH_PURCHASE)
      expect(result.ok, `срок=${deliveryDays}`).toBe(false)
      if (!result.ok) expect(result.errors.deliveryDays).toContain('365')
    }
    expect(validateManualItem(values({ deliveryDays: '365' }), WITH_PURCHASE).ok).toBe(true)
  })

  it('некорректные цены не превращаются в ноль', () => {
    const retail = validateManualItem(values({ retailPrice: '12,3,4' }), WITH_PURCHASE)
    expect(retail.ok).toBe(false)
    if (!retail.ok) expect(retail.errors.retailPrice).toContain('неотрицательное')

    const purchase = validateManualItem(values({ purchasePrice: 'дорого' }), WITH_PURCHASE)
    expect(purchase.ok).toBe(false)
    if (!purchase.ok) expect(purchase.errors.purchasePrice).toContain('неотрицательное')
  })
})

describe('текст успеха', () => {
  it('называет позицию и общее количество в корзине', () => {
    expect(
      manualItemAddedText(
        {
          qty: 2,
          snapshot: { brand: 'BOSCH', article: 'A-1', name: 'Деталь', retailPriceKopecks: 1000 },
        },
        5,
      ),
    ).toBe('Добавлено вручную: BOSCH A-1 · 2 шт. В корзине всего 5 шт.')
  })
})

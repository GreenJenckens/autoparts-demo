import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CartDto } from '../../lib/orders-api'
import { CartPanel } from './CartPanel'

afterEach(() => {
  cleanup()
})

const CART: CartDto = {
  items: [
    {
      id: 'ci-1',
      position: 1,
      supplierId: 'rossko',
      brand: 'BOSCH',
      article: '04465-33450',
      name: 'Колодки тормозные передние',
      qty: 2,
      retailPriceKopecks: 100000,
      lineRetailKopecks: 200000,
      purchasePriceKopecks: 80000,
      marginKopecks: 20000,
      linePurchaseKopecks: 160000,
      lineMarginKopecks: 40000,
      deliveryDays: 2,
      isOriginal: true,
      quoteOfferId: 'offer-1',
      origin: 'supplier',
    },
  ],
  totals: {
    itemCount: 1,
    totalQty: 2,
    retailTotalKopecks: 200000,
    purchaseTotalKopecks: 160000,
    marginTotalKopecks: 40000,
  },
}

const noop = (): void => undefined

describe('CartPanel: позиции и маскировка закупки', () => {
  it('владелец видит розницу, закупку и маржу', () => {
    render(<CartPanel cart={CART} role="owner" onUpdateQty={noop} onRemove={noop} />)
    expect(screen.getByText('2 000,00 ₽')).toBeTruthy()
    expect(screen.getByText('04465-33450')).toBeTruthy()
    expect(screen.getByText(/закупка/)).toBeTruthy()
    expect(screen.getByText(/маржа/)).toBeTruthy()
  })

  it('бухгалтер не видит закупку/маржу, даже если поля в данных есть', () => {
    render(<CartPanel cart={CART} role="accountant" onUpdateQty={noop} onRemove={noop} />)
    expect(screen.queryByText(/закупка/)).toBeNull()
    expect(screen.queryByText(/маржа/)).toBeNull()
    expect(screen.getByText('2 000,00 ₽')).toBeTruthy()
  })

  it('кнопки количества и удаления доступны с клавиатуры и вызывают обработчики', () => {
    const onUpdateQty = vi.fn()
    const onRemove = vi.fn()
    render(<CartPanel cart={CART} role="manager" onUpdateQty={onUpdateQty} onRemove={onRemove} />)

    screen.getByRole('button', { name: 'Увеличить количество: 04465-33450' }).click()
    expect(onUpdateQty).toHaveBeenCalledWith(expect.objectContaining({ id: 'ci-1' }), 3)

    screen.getByRole('button', { name: 'Удалить позицию: 04465-33450' }).click()
    expect(onRemove).toHaveBeenCalledTimes(1)
  })

  it('показывает итоги позиций в шапке', () => {
    render(<CartPanel cart={CART} role="manager" onUpdateQty={noop} onRemove={noop} />)
    expect(screen.getByText('1 поз. · 2 шт.')).toBeTruthy()
  })

  it('ручная позиция помечена «Введено вручную», без выдуманного «аналог»', () => {
    const manualCart: CartDto = {
      items: [{ ...CART.items[0]!, id: 'ci-manual', quoteOfferId: null, origin: 'manual', isOriginal: false }],
      totals: CART.totals,
    }
    render(<CartPanel cart={manualCart} role="owner" onUpdateQty={noop} onRemove={noop} />)
    expect(screen.getByText('Введено вручную')).toBeTruthy()
    expect(screen.getByText('цены введены вручную')).toBeTruthy()
    expect(screen.queryByText('аналог')).toBeNull()
  })
})

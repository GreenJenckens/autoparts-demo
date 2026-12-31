import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CartDto, CartItemDto, ClientDto } from '../lib/orders-api'

const hoisted = vi.hoisted(() => ({
  navigate: vi.fn(),
  session: { status: 'authenticated', user: { role: 'owner' } },
  cartQuery: {
    data: undefined as CartDto | undefined,
    isPending: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
  updateMutation: { isPending: false, mutate: vi.fn() },
  removeMutation: { isPending: false, mutate: vi.fn() },
  clearMutation: { isPending: false, mutate: vi.fn() },
  createOrderMutation: { isPending: false, error: null as unknown, mutate: vi.fn() },
  clients: [] as ClientDto[],
}))

vi.mock('@tanstack/react-router', async () => {
  const { createElement } = await import('react')
  return {
    Link: ({ to, children, ...rest }: { to: string; children?: ReactNode; [key: string]: unknown }) =>
      createElement('a', { href: to, ...rest }, children),
    useNavigate: () => hoisted.navigate,
  }
})

vi.mock('../lib/session', () => ({
  useSession: () => hoisted.session,
}))

vi.mock('../features/orders/queries', () => ({
  useCartQuery: () => hoisted.cartQuery,
  useUpdateCartItemMutation: () => hoisted.updateMutation,
  useRemoveCartItemMutation: () => hoisted.removeMutation,
  useClearCartMutation: () => hoisted.clearMutation,
  useCreateOrderMutation: () => hoisted.createOrderMutation,
  useClientsQuery: () => ({ isPending: false, error: null, data: hoisted.clients }),
  useCreateClientMutation: () => ({ isPending: false, error: null, mutate: vi.fn(), reset: vi.fn() }),
}))

vi.mock('../features/orders/ManualItem', () => ({
  ManualItemDialog: () => null,
  useManualCartItem: () => ({ pending: false, error: null, submit: vi.fn(), resetError: vi.fn() }),
}))

import { CartPage } from './cart'

const CLIENT: ClientDto = {
  id: 'cl-1',
  name: 'Ирина Волкова',
  phone: '+7 000 000-00-12',
  email: null,
  note: null,
  version: 1,
}

function line(id: string, position: number, brand: string, article: string, qty: number, price: number): CartItemDto {
  return {
    id,
    position,
    supplierId: null,
    brand,
    article,
    name: `Позиция ${article}`,
    qty,
    retailPriceKopecks: price,
    lineRetailKopecks: price * qty,
    deliveryDays: 1,
    isOriginal: false,
    quoteOfferId: null,
    origin: 'manual',
  }
}

const ITEM_1 = line('ci-1', 1, 'BOSCH', '04465-33450', 2, 100_000)
const ITEM_2 = line('ci-2', 2, 'DENSO', 'DAN-3345', 1, 129_000)
const ITEM_3 = line('ci-3', 3, 'MANN', 'CUK-2934', 3, 50_000)

function makeCart(items: CartItemDto[]): CartDto {
  return {
    items,
    totals: {
      itemCount: items.length,
      totalQty: items.reduce((sum, item) => sum + item.qty, 0),
      retailTotalKopecks: items.reduce((sum, item) => sum + item.lineRetailKopecks, 0),
    },
  }
}

const CART = makeCart([ITEM_1, ITEM_2, ITEM_3])

const CHECK_1 = 'Выбрать позицию BOSCH 04465-33450'
const CHECK_2 = 'Выбрать позицию DENSO DAN-3345'
const CHECK_3 = 'Выбрать позицию MANN CUK-2934'
const CHECK_4 = 'Выбрать позицию NGK BKR6E-11'

function checkbox(name: string): HTMLInputElement {
  return screen.getByRole('checkbox', { name }) as HTMLInputElement
}

function checkout(): HTMLElement {
  const section = document.getElementById('cv2-checkout')
  if (!section) throw new Error('Панель оформления не отрисована')
  return section
}

function mobilebar(): HTMLElement {
  return screen.getByRole('region', { name: 'Итог выбранных позиций и переход к оформлению' })
}

function mobileText(selector: string): string {
  return (mobilebar().querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function submitButton(): HTMLButtonElement {
  // В мобильной полосе при пустом выборе тоже есть disabled-кнопка «Оформить заказ».
  return within(checkout()).getByRole('button', { name: 'Оформить заказ' }) as HTMLButtonElement
}

beforeEach(() => {
  hoisted.navigate.mockReset()
  hoisted.session = { status: 'authenticated', user: { role: 'owner' } }
  hoisted.cartQuery.data = CART
  hoisted.cartQuery.isPending = false
  hoisted.cartQuery.error = null
  hoisted.cartQuery.refetch = vi.fn()
  hoisted.updateMutation = { isPending: false, mutate: vi.fn() }
  hoisted.removeMutation = { isPending: false, mutate: vi.fn() }
  hoisted.clearMutation = { isPending: false, mutate: vi.fn() }
  hoisted.createOrderMutation = {
    isPending: false,
    error: null,
    mutate: vi.fn((_input: unknown, options?: { onSuccess?: (order: { id: string }) => void }) => {
      options?.onSuccess?.({ id: 'ord-1' })
    }),
  }
  hoisted.clients = [CLIENT]
})

afterEach(() => {
  cleanup()
})

describe('CartPage: выбор позиций корзины для частичного оформления', () => {
  it('3 позиции: по умолчанию отмечены все; снятая исключается из итогов и cartItemIds', async () => {
    const user = userEvent.setup()
    render(<CartPage />)

    expect([checkbox(CHECK_1).checked, checkbox(CHECK_2).checked, checkbox(CHECK_3).checked]).toEqual([true, true, true])
    expect(screen.getByText('3 из 3')).toBeTruthy()
    expect(mobileText('.cv2-mobilebar__label')).toBe('Итог корзины · 3 поз. · 6 шт.')
    expect(mobileText('.cv2-mobilebar__value')).toBe('4 790,00 ₽')
    expect(within(mobilebar()).getByRole('link', { name: 'Оформить заказ' }).getAttribute('href')).toBe('#cv2-checkout')

    await user.click(checkbox(CHECK_2))
    expect(checkbox(CHECK_2).checked).toBe(false)
    expect(checkbox(CHECK_1).checked).toBe(true)
    expect(checkbox(CHECK_3).checked).toBe(true)
    expect(screen.getByText('2 из 3')).toBeTruthy()
    expect(within(checkout()).getByText('3 500,00 ₽')).toBeTruthy()
    expect(within(checkout()).getByText('5 шт.')).toBeTruthy()
    expect(mobileText('.cv2-mobilebar__label')).toBe('Выбрано 2 из 3 · 5 шт.')
    expect(mobileText('.cv2-mobilebar__value')).toBe('3 500,00 ₽')
    expect(within(mobilebar()).getByRole('link', { name: 'Оформить заказ' }).getAttribute('href')).toBe('#cv2-checkout')

    await user.click(screen.getByRole('button', { name: /Ирина Волкова/ }))
    await user.click(submitButton())

    expect(hoisted.createOrderMutation.mutate).toHaveBeenCalledTimes(1)
    const [input] = hoisted.createOrderMutation.mutate.mock.calls[0] as [Record<string, unknown>]
    expect(input).toMatchObject({ clientId: 'cl-1', cartItemIds: ['ci-1', 'ci-3'] })
    expect(input['requestId']).toMatch(/^[0-9a-f-]{36}$/i)
    expect(input).not.toHaveProperty('comment')
    expect(hoisted.navigate).toHaveBeenCalledWith({
      to: '/orders/$orderId',
      params: { orderId: 'ord-1' },
      replace: true,
    })
  })

  it('сняты все: кнопка недоступна, заказ не уходит; обновление корзины не отмечает снятые заново', async () => {
    const user = userEvent.setup()
    const view = render(<CartPage />)

    for (const name of [CHECK_1, CHECK_2, CHECK_3]) {
      await user.click(checkbox(name))
    }
    expect(screen.getByText('0 из 3')).toBeTruthy()
    expect(submitButton().disabled).toBe(true)
    expect(mobileText('.cv2-mobilebar__label')).toBe('Выберите позиции · 0 шт.')
    expect(mobileText('.cv2-mobilebar__value')).toBe('0,00 ₽')
    expect(within(mobilebar()).queryByRole('link', { name: 'Оформить заказ' })).toBeNull()
    expect((within(mobilebar()).getByRole('button', { name: 'Оформить заказ' }) as HTMLButtonElement).disabled).toBe(true)

    await user.click(submitButton())
    expect(hoisted.createOrderMutation.mutate).not.toHaveBeenCalled()

    // Сервер вернул корзину с изменённым количеством — массив items новый.
    hoisted.cartQuery.data = makeCart([{ ...ITEM_1, qty: 3, lineRetailKopecks: 300_000 }, ITEM_2, ITEM_3])
    view.rerender(<CartPage />)

    expect([checkbox(CHECK_1).checked, checkbox(CHECK_2).checked, checkbox(CHECK_3).checked]).toEqual([false, false, false])
    expect(screen.getByText('0 из 3')).toBeTruthy()
    expect(submitButton().disabled).toBe(true)
    expect(mobileText('.cv2-mobilebar__label')).toBe('Выберите позиции · 0 шт.')
    expect(mobileText('.cv2-mobilebar__value')).toBe('0,00 ₽')

    // Новая позиция после снятия всех — отмечается только она.
    const item4 = line('ci-4', 4, 'NGK', 'BKR6E-11', 1, 30_000)
    hoisted.cartQuery.data = makeCart([ITEM_1, ITEM_2, ITEM_3, item4])
    view.rerender(<CartPage />)

    expect(checkbox(CHECK_4).checked).toBe(true)
    expect([checkbox(CHECK_1).checked, checkbox(CHECK_2).checked, checkbox(CHECK_3).checked]).toEqual([false, false, false])
    expect(screen.getByText('1 из 4')).toBeTruthy()
    expect(mobileText('.cv2-mobilebar__label')).toBe('Выбрано 1 из 4 · 1 шт.')
    expect(mobileText('.cv2-mobilebar__value')).toBe('300,00 ₽')
    expect(within(mobilebar()).getByRole('link', { name: 'Оформить заказ' }).getAttribute('href')).toBe('#cv2-checkout')
  })

  it('удаление выбранной позиции очищает её отметку; после частичного заказа остаток не отмечается сам', async () => {
    const user = userEvent.setup()
    const view = render(<CartPage />)

    // Снимаем DENSO → к заказу BOSCH + MANN.
    await user.click(checkbox(CHECK_2))
    expect(screen.getByText('2 из 3')).toBeTruthy()
    expect(mobileText('.cv2-mobilebar__label')).toBe('Выбрано 2 из 3 · 5 шт.')
    expect(mobileText('.cv2-mobilebar__value')).toBe('3 500,00 ₽')

    // BOSCH удалён из корзины → его отметка исчезает, MANN остаётся выбранным.
    hoisted.cartQuery.data = makeCart([ITEM_2, ITEM_3])
    view.rerender(<CartPage />)
    expect(screen.getByText('1 из 2')).toBeTruthy()
    expect(checkbox(CHECK_3).checked).toBe(true)
    expect(checkbox(CHECK_2).checked).toBe(false)
    expect(mobileText('.cv2-mobilebar__label')).toBe('Выбрано 1 из 2 · 3 шт.')
    expect(mobileText('.cv2-mobilebar__value')).toBe('1 500,00 ₽')

    await user.click(screen.getByRole('button', { name: /Ирина Волкова/ }))
    await user.click(submitButton())
    const [input] = hoisted.createOrderMutation.mutate.mock.calls[0] as [Record<string, unknown>]
    expect(input['cartItemIds']).toEqual(['ci-3'])

    // Заказ MANN успешен: в корзине остался только снятый DENSO — он не отмечается автоматически.
    hoisted.cartQuery.data = makeCart([ITEM_2])
    view.rerender(<CartPage />)
    expect(screen.getByText('0 из 1')).toBeTruthy()
    expect(checkbox(CHECK_2).checked).toBe(false)
    expect(submitButton().disabled).toBe(true)
    expect(mobileText('.cv2-mobilebar__label')).toBe('Выберите позиции · 0 шт.')
    expect(mobileText('.cv2-mobilebar__value')).toBe('0,00 ₽')
    expect((within(mobilebar()).getByRole('button', { name: 'Оформить заказ' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('очистка корзины сбрасывает выбор; новая позиция после очистки отмечается', async () => {
    const user = userEvent.setup()
    const view = render(<CartPage />)

    await user.click(checkbox(CHECK_2))
    hoisted.cartQuery.data = makeCart([])
    view.rerender(<CartPage />)
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByText('Корзина пуста')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Итог выбранных позиций и переход к оформлению' })).toBeNull()

    hoisted.cartQuery.data = makeCart([line('ci-9', 1, 'FEBI', 'FE-101', 1, 20_000)])
    view.rerender(<CartPage />)
    const restored = screen.getByRole('checkbox', { name: 'Выбрать позицию FEBI FE-101' }) as HTMLInputElement
    expect(restored.checked).toBe(true)
    expect(screen.getByText('1 из 1')).toBeTruthy()
    expect(mobileText('.cv2-mobilebar__label')).toBe('Итог корзины · 1 поз. · 1 шт.')
    expect(mobileText('.cv2-mobilebar__value')).toBe('200,00 ₽')
  })
})

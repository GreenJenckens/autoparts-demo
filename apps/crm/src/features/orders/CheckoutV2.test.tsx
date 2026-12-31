import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { CartDto, ClientDto } from '../../lib/orders-api'

type OrderMutation = {
  isPending: boolean
  error: unknown
  mutate: ReturnType<typeof vi.fn>
}

const hoisted = vi.hoisted(() => ({
  orderMutation: { isPending: false, error: null as unknown, mutate: vi.fn() } as OrderMutation,
  clients: [] as ClientDto[],
}))

vi.mock('./queries', () => ({
  useCreateOrderMutation: () => hoisted.orderMutation,
  useClientsQuery: () => ({ isPending: false, error: null, data: hoisted.clients }),
  useCreateClientMutation: () => ({ isPending: false, error: null, mutate: vi.fn(), reset: vi.fn() }),
}))

import { CheckoutPanel } from './CheckoutPanel'

afterEach(() => {
  cleanup()
})

beforeEach(() => {
  hoisted.clients = [CLIENT]
  hoisted.orderMutation.isPending = false
  hoisted.orderMutation.error = null
  hoisted.orderMutation.mutate = vi.fn()
})

const noop = (): void => undefined

const CLIENT: ClientDto = {
  id: 'cl-1',
  name: 'Ирина Волкова',
  phone: '+7 000 000-00-12',
  email: 'fixture-236@example.test',
  note: null,
  version: 1,
}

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
    {
      id: 'ci-2',
      position: 2,
      supplierId: null,
      brand: 'DENSO',
      article: 'DAN-3345',
      name: 'Фильтр салона угольный',
      qty: 1,
      retailPriceKopecks: 129000,
      lineRetailKopecks: 129000,
      purchasePriceKopecks: 82000,
      marginKopecks: 47000,
      linePurchaseKopecks: 82000,
      lineMarginKopecks: 47000,
      deliveryDays: 0,
      isOriginal: false,
      quoteOfferId: null,
      origin: 'manual',
    },
  ],
  totals: {
    itemCount: 2,
    totalQty: 3,
    retailTotalKopecks: 329000,
    purchaseTotalKopecks: 242000,
    marginTotalKopecks: 87000,
  },
}

describe('CheckoutPanel v2: итоги, клиент, идемпотентность', () => {
  it('владелец видит розницу, позиции, количество, закупку и маржу по всей корзине', () => {
    render(<CheckoutPanel cart={CART} role="owner" onCreated={noop} />)
    expect(screen.getByText('3 290,00 ₽')).toBeTruthy()
    expect(screen.getByText('2 из 2')).toBeTruthy()
    expect(screen.getByText('3 шт.')).toBeTruthy()
    expect(screen.getByText('2 420,00 ₽')).toBeTruthy()
    expect(screen.getByText('870,00 ₽')).toBeTruthy()
  })

  it('бухгалтер не видит закупку и маржу в табло оформления', () => {
    render(<CheckoutPanel cart={CART} role="accountant" onCreated={noop} />)
    expect(screen.queryByText('Закупка')).toBeNull()
    expect(screen.queryByText('Маржа')).toBeNull()
    expect(screen.getByText('3 290,00 ₽')).toBeTruthy()
  })

  it('без клиента заказ не отправляется: ошибка у поля и mutate не вызван', async () => {
    const user = userEvent.setup()
    render(<CheckoutPanel cart={CART} role="owner" onCreated={noop} />)

    await user.click(screen.getByRole('button', { name: 'Оформить заказ' }))

    expect(screen.getByRole('alert').textContent).toBe('Выберите или создайте клиента')
    expect(hoisted.orderMutation.mutate).not.toHaveBeenCalled()
  })

  it('выбор клиента + комментарий: requestId, clientId, onCreated(order.id)', async () => {
    const onCreated = vi.fn()
    hoisted.orderMutation.mutate = vi.fn((_input, options?: { onSuccess?: (order: { id: string }) => void }) => {
      options?.onSuccess?.({ id: 'ord-77' })
    })
    const user = userEvent.setup()
    render(<CheckoutPanel cart={CART} role="owner" onCreated={onCreated} />)

    await user.click(screen.getByRole('button', { name: /Ирина Волкова/ }))
    await user.type(screen.getByLabelText('Комментарий'), '  Клиент ждёт звонка  ')
    await user.click(screen.getByRole('button', { name: 'Оформить заказ' }))

    expect(hoisted.orderMutation.mutate).toHaveBeenCalledTimes(1)
    const [input] = hoisted.orderMutation.mutate.mock.calls[0] as [Record<string, unknown>]
    expect(input).toMatchObject({ clientId: 'cl-1', comment: 'Клиент ждёт звонка' })
    expect(input['requestId']).toMatch(/^[0-9a-f-]{36}$/i)
    expect(input).not.toHaveProperty('cartItemIds')
    expect(onCreated).toHaveBeenCalledWith('ord-77')
  })

  it('выбранные позиции: итоги и cartItemIds только по отмеченным', async () => {
    const user = userEvent.setup()
    render(<CheckoutPanel cart={CART} role="owner" selectedItemIds={['ci-2']} onCreated={noop} />)

    expect(screen.getByText('1 290,00 ₽')).toBeTruthy()
    expect(screen.getByText('1 из 2')).toBeTruthy()
    expect(screen.getByText('1 шт.')).toBeTruthy()
    expect(screen.queryByText('3 290,00 ₽')).toBeNull()
    expect(screen.getByText('820,00 ₽')).toBeTruthy()
    expect(screen.getByText('470,00 ₽')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: /Ирина Волкова/ }))
    await user.click(screen.getByRole('button', { name: 'Оформить заказ' }))

    const [input] = hoisted.orderMutation.mutate.mock.calls[0] as [Record<string, unknown>]
    expect(input['cartItemIds']).toEqual(['ci-2'])
    expect(input).not.toHaveProperty('comment')
  })

  it('ошибка API показывается честно: «Не получено подтверждение оформления» и текст ошибки', () => {
    hoisted.orderMutation.error = new ApiError({ code: 'INTERNAL', message: 'Сервер недоступен', status: 500 })
    render(<CheckoutPanel cart={CART} role="owner" onCreated={noop} />)

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Не получено подтверждение оформления')
    expect(alert.textContent).toContain('Сервер недоступен')
  })

  it('сохраняет ключ попытки при потере ответа, но не для изменённой заявки', async () => {
    const user = userEvent.setup()
    render(<CheckoutPanel cart={CART} role="owner" onCreated={noop} />)
    await user.click(screen.getByRole('button', { name: /Ирина Волкова/ }))
    const submit = screen.getByRole('button', { name: 'Оформить заказ' })
    await user.click(submit)
    await user.click(submit)
    const key = (n: number) => (hoisted.orderMutation.mutate.mock.calls[n]![0] as { requestId: string }).requestId
    expect(key(0)).toBe(key(1))
    await user.type(screen.getByLabelText('Комментарий'), 'изменение')
    await user.click(submit)
    expect(key(2)).not.toBe(key(0))
  })

  it('блокирует оформление при пересчёте корзины', () => {
    render(<CheckoutPanel cartUpdating cart={CART} role="owner" onCreated={noop} />)
    expect((screen.getByRole('button', { name: 'Оформить заказ' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('во время оформления кнопка и поля заблокированы, показан прогресс', () => {
    hoisted.orderMutation.isPending = true
    render(<CheckoutPanel cart={CART} role="owner" onCreated={noop} />)

    const submit = screen.getByRole('button', { name: /Оформить заказ/ })
    expect((submit as HTMLButtonElement).disabled).toBe(true)
    expect(submit.getAttribute('aria-busy')).toBe('true')
    expect(submit.textContent).toContain('Оформляем заказ')
    expect((screen.getByLabelText('Комментарий') as HTMLInputElement).disabled).toBe(true)
  })

  it('нет отмеченных позиций — кнопка оформления недоступна', () => {
    render(<CheckoutPanel cart={CART} role="owner" selectedItemIds={[]} onCreated={noop} />)
    expect((screen.getByRole('button', { name: 'Оформить заказ' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('0 из 2')).toBeTruthy()
  })
})

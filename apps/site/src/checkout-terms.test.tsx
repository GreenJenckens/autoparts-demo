import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CheckoutPage } from './pages/CheckoutPage'
import { SiteApiError, type Customer, type CreateOrderInput } from './lib/site-api'

const api = vi.hoisted(() => ({ create: vi.fn(), pay: vi.fn(), bonuses: vi.fn() }))
vi.mock('./lib/site-api', () => ({
  createSiteOrder: api.create,
  SiteApiError: class SiteApiError extends Error {
    status: number
    code: string
    constructor(input: { status: number; code: string; message: string }) {
      super(input.message)
      this.status = input.status
      this.code = input.code
    }
  },
  startOrderPayment: api.pay,
  getBonuses: api.bonuses,
  formatSiteRub: String,
  isUnauthorized: () => false,
  describeSiteError: (e: unknown) => String(e),
}))

describe('limited release checkout integration', () => {
  beforeEach(() => vi.clearAllMocks())
  it('sends independently selected same-article terms with the existing request and does not initiate payment', async () => {
    const customer = {
      id: 'customer-fixture', firstName: 'Buyer', lastName: 'Test',
      phone: '555555', email: 'buyer@example.test',
    } as Customer
    api.bonuses.mockResolvedValue({ balanceKopecks: 0 })
    api.create.mockImplementation(async (input: CreateOrderInput) => ({
      id: 'order-fixture', number: 'SA-FIXTURE', totalKopecks: 3_00,
      phone: input.phone, items: [],
    }))
    const first = { brand: 'Test', article: 'PART80', name: 'Part', quantity: 1, priceKopecks: 200, deliveryDays: 2 }
    const second = { ...first, priceKopecks: 100, deliveryDays: 8 }
    const created = vi.fn()
    render(<CheckoutPage customer={customer} items={[first, second]} onNavigate={vi.fn()}
      onUnauthorized={vi.fn()} onOrderCreated={created} />)
    await userEvent.setup().click(screen.getByRole('button', { name: /300/ }))
    expect(await screen.findByRole('heading', { name: /SA-FIXTURE/ })).toBeInTheDocument()
    expect(api.create).toHaveBeenCalledExactlyOnceWith({
      customerName: 'Buyer Test', phone: '555555', email: 'buyer@example.test', deliveryMethod: 'pickup',
      items: [
        { brand: 'Test', article: 'PART80', name: 'Part', quantity: 1, expectedPriceKopecks: 200, expectedDeliveryDays: 2 },
        { brand: 'Test', article: 'PART80', name: 'Part', quantity: 1, expectedPriceKopecks: 100, expectedDeliveryDays: 8 },
      ],
    })
    expect(created).toHaveBeenCalledOnce()
    expect(api.pay).not.toHaveBeenCalled()
  })

  it.each([
    { status: 400, code: 'VALIDATION_ERROR', message: 'old schema', alert: 'Корзина сохранена' },
    { status: 409, code: 'SITE_ORDER_ITEM_UNAVAILABLE', message: 'Срок изменился', alert: 'Срок изменился' },
  ])('recovers from failed confirmation ($status) without retrying or clearing the cart', async (failure) => {
    const customer = {
      id: 'customer-fixture', firstName: 'Buyer', lastName: 'Test',
      phone: '555555', email: 'buyer@example.test',
    } as Customer
    api.bonuses.mockResolvedValue({ balanceKopecks: 0 })
    api.create.mockRejectedValue(new SiteApiError(failure))
    const first = { brand: 'Test', article: 'PART80', name: 'Part', quantity: 1, priceKopecks: 200, deliveryDays: 2 }
    const created = vi.fn()
    render(<CheckoutPage customer={customer} items={[first]} onNavigate={vi.fn()}
      onUnauthorized={vi.fn()} onOrderCreated={created} />)
    await userEvent.setup().click(screen.getByRole('button', { name: /200/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent(failure.alert)
    expect(screen.getByRole('link', {name: 'Проверить предложения'})).toHaveAttribute('href', '/catalog')
    expect(screen.getByRole('button', { name: /200/ })).toBeEnabled()
    expect(api.create).toHaveBeenCalledOnce()
    expect(created).not.toHaveBeenCalled()
    expect(api.pay).not.toHaveBeenCalled()
  })
})

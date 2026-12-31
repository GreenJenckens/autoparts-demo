import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'

import { PaymentReturnPage } from './pages/PaymentReturnPage'

const getOrderPayment = vi.fn()
vi.mock('./lib/site-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/site-api')>()
  return { ...actual, getOrderPayment: (...args: unknown[]) => getOrderPayment(...args) }
})

beforeEach(() => {
  getOrderPayment.mockReset()
})

describe('Страница возврата с оплаты', () => {
  it('показывает успех, когда банк подтвердил платёж', async () => {
    getOrderPayment.mockResolvedValue({ status: 'paid', paid: true })
    render(<PaymentReturnPage orderId="order-1" onNavigate={() => undefined} />)

    expect(await screen.findByRole('heading', { name: 'Оплата прошла' })).toBeTruthy()
    expect(getOrderPayment).toHaveBeenCalledWith('order-1')
    expect(screen.getByText(/Платёж подтверждён банком/)).toBeTruthy()
  })

  it('на fail-странице сразу сообщает о неудаче и не спрашивает банк', async () => {
    render(<PaymentReturnPage orderId="order-1" failed onNavigate={() => undefined} />)

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Оплата не завершена' })).toBeTruthy(),
    )
    expect(getOrderPayment).not.toHaveBeenCalled()
  })
})

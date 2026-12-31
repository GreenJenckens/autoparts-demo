import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { OrderItemDto } from '../../lib/orders-api'
import { EditOrderItemDialog } from './OrderDialogs'

afterEach(() => cleanup())

const item: OrderItemDto = {
  id: '11111111-1111-4111-8111-111111111111',
  position: 1,
  supplierId: null,
  brand: 'Masuma',
  article: 'MIP-U500',
  name: 'Натяжитель ремня привода навесного оборудования',
  qty: 1,
  issuedQty: 0,
  returnedQty: 0,
  retailPriceKopecks: 308_400,
  deliveryDays: 0,
  isOriginal: false,
  quoteOfferId: null,
  origin: 'supplier',
}

function renderDialog(options: { canRemove?: boolean; priceOnly?: boolean } = {}) {
  const onSubmit = vi.fn()
  const onRemove = vi.fn()
  render(
    <EditOrderItemDialog
      open
      onOpenChange={() => undefined}
      item={item}
      totalRetailKopecks={308_400}
      canRemove={options.canRemove ?? true}
      priceOnly={options.priceOnly ?? false}
      pending={false}
      removing={false}
      error={null}
      onSubmit={onSubmit}
      onRemove={onRemove}
    />,
  )
  return { onSubmit, onRemove }
}

describe('EditOrderItemDialog', () => {
  it('подставляет текущие значения и отправляет новые количество и цену', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderDialog()
    const qtyInput = await screen.findByLabelText(/Количество/)
    const priceInput = screen.getByLabelText(/Розница за штуку/)
    expect((qtyInput as HTMLInputElement).value).toBe('1')
    expect((priceInput as HTMLInputElement).value).toBe('3 084,00')

    await user.clear(priceInput)
    await user.type(priceInput, '3000')
    await user.clear(qtyInput)
    await user.type(qtyInput, '2')
    expect(await screen.findByText(/заказ 3 084,00 ₽ → 6 000,00 ₽/)).toBeTruthy()

    await user.type(screen.getByLabelText(/Причина изменения/), 'Клиент попросил две штуки')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({ qty: 2, retailPriceKopecks: 300_000 }, 'Клиент попросил две штуки'),
    )
  })

  it('блокирует сохранение мусора и показывает подсказку', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderDialog()
    const priceInput = await screen.findByLabelText(/Розница за штуку/)

    await user.clear(priceInput)
    await user.type(priceInput, '12,345')

    expect(await screen.findByText(/Введите розничную цену/)).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    await user.click(button)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('удаляет позицию только после подтверждения', async () => {
    const user = userEvent.setup()
    const { onRemove } = renderDialog()

    await user.click(await screen.findByRole('button', { name: 'Удалить позицию' }))
    expect(onRemove).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Да, удалить' }))
    expect(onRemove).toHaveBeenCalledTimes(1)
  })

  it('скрывает удаление, когда позиция последняя', async () => {
    renderDialog({ canRemove: false })
    expect(screen.queryByRole('button', { name: 'Удалить позицию' })).toBeNull()
  })

  it('в режиме только розницы не показывает количество и удаление и не отправляет qty', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderDialog({ canRemove: false, priceOnly: true })

    expect(screen.queryByLabelText(/Количество/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Удалить позицию' })).toBeNull()

    const priceInput = await screen.findByLabelText(/Розница за штуку/)
    await user.clear(priceInput)
    await user.type(priceInput, '3000')
    expect(await screen.findByText(/Розница 3 084,00 ₽ → 3 000,00 ₽/)).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ retailPriceKopecks: 300_000 }, undefined))
  })
})

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ManualItemDialog } from './ManualItem'

afterEach(() => {
  cleanup()
})

const noop = (): void => undefined

function renderDialog(overrides: Partial<Parameters<typeof ManualItemDialog>[0]> = {}) {
  const onSubmit = vi.fn()
  const view = render(
    <ManualItemDialog
      open
      onOpenChange={noop}
      role="owner"
      pending={false}
      error={null}
      onSubmit={onSubmit}
      {...overrides}
    />,
  )
  return { onSubmit, ...view }
}

describe('ManualItemDialog: поля и права', () => {
  it('закупочная цена видна владельцу и скрыта без права', () => {
    renderDialog()
    expect(screen.getByLabelText(/Закупочная цена/)).toBeTruthy()

    cleanup()
    renderDialog({ role: 'accountant' })
    expect(screen.queryByLabelText(/Закупочная цена/)).toBeNull()
  })

  it('пустая форма не отправляется: ошибки у полей', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderDialog()

    await user.click(screen.getByRole('button', { name: 'Добавить в корзину' }))

    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('Укажите бренд')).toBeTruthy()
    expect(screen.getByText('Укажите артикул')).toBeTruthy()
    expect(screen.getByText('Укажите название позиции')).toBeTruthy()
    expect(screen.getByText('Укажите розничную цену')).toBeTruthy()
  })

  it('корректное заполнение отдаёт снимок с копейками и сроком', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderDialog()

    await user.type(screen.getByLabelText(/Бренд/), 'BOSCH')
    await user.type(screen.getByLabelText(/Артикул/), '0 986 424 888')
    await user.type(screen.getByLabelText(/Название/), 'Колодки тормозные')
    await user.clear(screen.getByLabelText(/Количество/))
    await user.type(screen.getByLabelText(/Количество/), '2')
    await user.clear(screen.getByLabelText(/Срок, дней/))
    await user.type(screen.getByLabelText(/Срок, дней/), '2')
    await user.type(screen.getByLabelText(/Розничная цена/), '12 500,50')
    await user.type(screen.getByLabelText(/Закупочная цена/), '9 000')

    await user.click(screen.getByRole('button', { name: 'Добавить в корзину' }))

    expect(onSubmit).toHaveBeenCalledWith({
      qty: 2,
      snapshot: {
        brand: 'BOSCH',
        article: '0 986 424 888',
        name: 'Колодки тормозные',
        retailPriceKopecks: 1_250_050,
        purchasePriceKopecks: 900_000,
        deliveryDays: 2,
      },
    })
  })

  it('повторное открытие начинает с чистых полей', async () => {
    const user = userEvent.setup()
    const { rerender } = renderDialog()

    await user.type(screen.getByLabelText(/Бренд/), 'BOSCH')
    expect((screen.getByLabelText(/Бренд/) as HTMLInputElement).value).toBe('BOSCH')

    rerender(
      <ManualItemDialog open={false} onOpenChange={noop} role="owner" pending={false} error={null} onSubmit={noop} />,
    )
    rerender(
      <ManualItemDialog open onOpenChange={noop} role="owner" pending={false} error={null} onSubmit={noop} />,
    )

    expect((screen.getByLabelText(/Бренд/) as HTMLInputElement).value).toBe('')
  })

  it('ошибка API показывается текстом сервера, без «успеха»', () => {
    renderDialog({ error: 'Количество должно быть больше нуля' })
    expect(screen.getByText('Позиция не добавлена')).toBeTruthy()
    expect(screen.getByText('Количество должно быть больше нуля')).toBeTruthy()
  })
})

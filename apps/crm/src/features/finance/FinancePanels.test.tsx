import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CategoryManager } from './FinancePanels'

afterEach(() => cleanup())

function renderManager(onCreate: (input: { kind: 'income' | 'expense'; name: string }) => Promise<boolean>) {
  render(
    <CategoryManager
      categories={[]}
      isPending={false}
      error={null}
      canEdit
      mutating={false}
      mutationError={null}
      onCreate={onCreate}
      onToggle={() => undefined}
      onRetry={() => undefined}
    />,
  )
}

describe('CategoryManager: черновик и лимит названия', () => {
  it('при отказе сохранения введённое название не стирается', async () => {
    const user = userEvent.setup()
    const onCreate = vi.fn().mockResolvedValue(false)
    renderManager(onCreate)
    const input = screen.getByPlaceholderText('Название категории')
    await user.type(input, 'Автомобильные запчасти')
    await user.click(screen.getByRole('button', { name: 'Добавить' }))
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ kind: 'expense', name: 'Автомобильные запчасти' }))
    expect((input as HTMLInputElement).value).toBe('Автомобильные запчасти')
  })

  it('после успеха очищает; длина ограничена 200 символами', async () => {
    const user = userEvent.setup()
    const onCreate = vi.fn().mockResolvedValue(true)
    renderManager(onCreate)
    const input = screen.getByPlaceholderText('Название категории') as HTMLInputElement
    expect(input.maxLength).toBe(200)
    await user.type(input, 'Продажи')
    await user.click(screen.getByRole('button', { name: 'Добавить' }))
    await waitFor(() => expect(onCreate).toHaveBeenCalled())
    await waitFor(() => expect((screen.getByPlaceholderText('Название категории') as HTMLInputElement).value).toBe(''))
  })

  it('слишком длинное имя не отправляется и показывает ошибку', async () => {
    const user = userEvent.setup()
    const onCreate = vi.fn().mockResolvedValue(true)
    renderManager(onCreate)
    const input = screen.getByPlaceholderText('Название категории') as HTMLInputElement
    // maxLength ограничивает ввод в браузере; проверяем клиентскую проверку при вставке программно.
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, 'x'.repeat(201))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await user.click(screen.getByRole('button', { name: 'Добавить' }))
    expect(onCreate).not.toHaveBeenCalled()
    expect(screen.getByText('Название категории — не длиннее 200 символов')).toBeTruthy()
  })
})

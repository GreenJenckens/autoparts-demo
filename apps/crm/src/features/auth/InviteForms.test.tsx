import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { InviteAcceptScreen, ResetPasswordScreen, TokenInvalidScreen } from './InviteForms'

afterEach(() => {
  cleanup()
})

describe('InviteAcceptScreen: имя, пароль и повтор', () => {
  it('короткий пароль не отправляется, ошибка видна у поля', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<InviteAcceptScreen pending={false} error={null} onSubmit={onSubmit} />)

    await user.type(screen.getByLabelText(/^Имя/), 'Иван Петров')
    await user.type(screen.getByLabelText(/^Пароль/), 'short')
    await user.type(screen.getByLabelText(/^Повторите пароль/), 'short')
    await user.click(screen.getByRole('button', { name: /Активировать аккаунт/ }))

    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText(/не короче 10 символов/)).toBeTruthy()
  })

  it('несовпадение паролей отклоняется', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<InviteAcceptScreen pending={false} error={null} onSubmit={onSubmit} />)

    await user.type(screen.getByLabelText(/^Имя/), 'Иван Петров')
    await user.type(screen.getByLabelText(/^Пароль/), 'password-123')
    await user.type(screen.getByLabelText(/^Повторите пароль/), 'password-124')
    await user.click(screen.getByRole('button', { name: /Активировать аккаунт/ }))

    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('Пароли не совпадают')).toBeTruthy()
  })

  it('корректные данные уходят на сервер', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<InviteAcceptScreen pending={false} error={null} onSubmit={onSubmit} />)

    await user.type(screen.getByLabelText(/^Имя/), ' Иван Петров ')
    await user.type(screen.getByLabelText(/^Пароль/), 'password-123')
    await user.type(screen.getByLabelText(/^Повторите пароль/), 'password-123')
    await user.click(screen.getByRole('button', { name: /Активировать аккаунт/ }))

    expect(onSubmit).toHaveBeenCalledWith({ name: 'Иван Петров', password: 'password-123' })
  })

  it('ошибка сервера показывается честно', () => {
    render(<InviteAcceptScreen pending={false} error="Приглашение недействительно" onSubmit={() => undefined} />)
    expect(screen.getByText('Приглашение не принято')).toBeTruthy()
    expect(screen.getByText('Приглашение недействительно')).toBeTruthy()
  })
})

describe('ResetPasswordScreen: новый пароль', () => {
  it('корректный пароль отправляется', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<ResetPasswordScreen pending={false} error={null} onSubmit={onSubmit} />)

    await user.type(screen.getByLabelText(/^Новый пароль/), 'new-password-1')
    await user.type(screen.getByLabelText(/^Повторите пароль/), 'new-password-1')
    await user.click(screen.getByRole('button', { name: /Сохранить пароль/ }))

    expect(onSubmit).toHaveBeenCalledWith({ newPassword: 'new-password-1' })
  })

  it('короткий пароль не отправляется', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<ResetPasswordScreen pending={false} error={null} onSubmit={onSubmit} />)

    await user.type(screen.getByLabelText(/^Новый пароль/), 'short')
    await user.type(screen.getByLabelText(/^Повторите пароль/), 'short')
    await user.click(screen.getByRole('button', { name: /Сохранить пароль/ }))

    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText(/не короче 10 символов/)).toBeTruthy()
  })
})

describe('TokenInvalidScreen: честное сообщение без деталей', () => {
  it('для приглашения и сброса — разные заголовки и одинаково нейтральный текст', () => {
    const { rerender } = render(<TokenInvalidScreen kind="invite" />)
    expect(screen.getByText('Приглашение недействительно')).toBeTruthy()
    expect(screen.getByText(/не уточняем причину/)).toBeTruthy()

    rerender(<TokenInvalidScreen kind="reset" />)
    expect(screen.getByText('Ссылка сброса недействительна')).toBeTruthy()
    expect(screen.getByText('Перейти ко входу')).toBeTruthy()
  })
})

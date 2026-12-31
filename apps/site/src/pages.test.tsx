import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  register: vi.fn(),
  resend: vi.fn(),
  verify: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  requestReset: vi.fn(),
  confirmReset: vi.fn(),
  orders: vi.fn(),
}))

vi.mock('./lib/site-api', () => ({
  registerCustomer: api.register,
  resendVerification: api.resend,
  verifyEmail: api.verify,
  loginCustomer: api.login,
  logoutCustomer: api.logout,
  requestPasswordReset: api.requestReset,
  confirmPasswordReset: api.confirmReset,
  listSiteOrders: api.orders,
  isUnauthorized: () => false,
  formatSiteRub: (kopecks: number) => `${(kopecks / 100).toFixed(2)} ₽`,
  describeSiteError: (error: unknown) => (error instanceof Error ? error.message : 'Ошибка сайта'),
}))

import { AccountPage } from './pages/AccountPage'
import { LoginPage } from './pages/LoginPage'
import { RegisterPage } from './pages/RegisterPage'
import { ResetConfirmPage, ResetRequestPage } from './pages/ResetPage'
import { VerifyPage } from './pages/VerifyPage'

const CUSTOMER = { id: 'c1', email: 'fixture-393@example.test', firstName: 'Пётр', lastName: 'Иванов', phone: '+7 000 000 0032', emailVerified: true }

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset()
  api.register.mockResolvedValue({ status: 'verification_sent', emailDelivery: { status: 'sent' } })
  api.resend.mockResolvedValue({ status: 'sent' })
  api.verify.mockResolvedValue(CUSTOMER)
  api.login.mockResolvedValue(CUSTOMER)
  api.logout.mockResolvedValue(undefined)
  api.requestReset.mockResolvedValue({ status: 'sent' })
  api.confirmReset.mockResolvedValue(undefined)
  api.orders.mockResolvedValue([])
})

describe('Регистрация', () => {
  it('валидирует обязательные поля и согласие', async () => {
    const user = userEvent.setup()
    render(<RegisterPage onNavigate={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    expect(screen.getAllByText(/Укажите имя/).length).toBeGreaterThan(0)
    expect(screen.getByText(/Подтвердите согласие/)).toBeTruthy()
    expect(api.register).not.toHaveBeenCalled()
  })

  it('успешная регистрация сохраняет исходную карточку и передаёт её для письма', async () => {
    const user = userEvent.setup()
    render(<RegisterPage onNavigate={vi.fn()} returnTo="/catalog/part/BOSCH/A1" />)
    await user.type(screen.getByLabelText(/^Имя/), 'Иван')
    await user.type(screen.getByLabelText(/Фамилия/), 'Петров')
    await user.type(screen.getByLabelText(/^Email/), 'fixture-570@example.test')
    await user.type(screen.getByLabelText(/Телефон/), '+7 000 000 0032')
    await user.type(screen.getByLabelText(/Пароль/), 'longpassword1')
    await user.click(screen.getByLabelText(/Согласен с офертой/))
    await user.click(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    await waitFor(() => expect(api.register).toHaveBeenCalledTimes(1))
    expect(screen.getByText('Проверьте почту')).toBeTruthy()
    expect(api.register).toHaveBeenCalledWith(expect.objectContaining({ returnTo: '/catalog/part/BOSCH/A1' }))
    expect(screen.getByRole('link', { name: 'Перейти ко входу' })).toHaveAttribute('href', '/login?returnTo=%2Fcatalog%2Fpart%2FBOSCH%2FA1')
    expect(screen.getByText(/Письмо приходит на fixture-570@example.test/)).toBeTruthy()
  })

  it('если письмо не ушло — честное предупреждение, не «проверьте почту»', async () => {
    const user = userEvent.setup()
    api.register.mockResolvedValue({ status: 'verification_sent', emailDelivery: { status: 'not_configured' } })
    render(<RegisterPage onNavigate={vi.fn()} />)
    await user.type(screen.getByLabelText(/^Имя/), 'Иван')
    await user.type(screen.getByLabelText(/Фамилия/), 'Петров')
    await user.type(screen.getByLabelText(/^Email/), 'fixture-570@example.test')
    await user.type(screen.getByLabelText(/Телефон/), '+7 000 000 0032')
    await user.type(screen.getByLabelText(/Пароль/), 'longpassword1')
    await user.click(screen.getByLabelText(/Согласен с офертой/))
    await user.click(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    expect(await screen.findByText('Аккаунт создан, но почта не настроена')).toBeTruthy()
  })
})

describe('Вход', () => {
  it('показывает ошибку сервера и не притворяется успехом', async () => {
    const user = userEvent.setup()
    api.login.mockRejectedValue(new Error('Неверный email или пароль'))
    render(<LoginPage onNavigate={vi.fn()} onAuthenticated={vi.fn()} />)
    await user.type(screen.getByLabelText(/^Email/), 'fixture-570@example.test')
    await user.type(screen.getByLabelText(/Пароль/), 'wrongpassword')
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    expect(await screen.findByText('Неверный email или пароль')).toBeTruthy()
  })

  it('после успешного входа вызывает onAuthenticated и уводит в кабинет', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    const onAuthenticated = vi.fn()
    render(<LoginPage onNavigate={onNavigate} onAuthenticated={onAuthenticated} />)
    await user.type(screen.getByLabelText(/^Email/), 'fixture-570@example.test')
    await user.type(screen.getByLabelText(/Пароль/), 'longpassword1')
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(CUSTOMER))
    expect(onNavigate).toHaveBeenCalledWith('/account')
  })
})

describe('Подтверждение email', () => {
  it('автоматически проверяет токен и показывает успех', async () => {
    render(<VerifyPage token="tok-1" onNavigate={vi.fn()} returnTo="/vehicle" />)
    expect(await screen.findByText('Email подтверждён')).toBeTruthy()
    expect(api.verify).toHaveBeenCalledWith('tok-1')
    expect(screen.getByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login?returnTo=%2Fvehicle')
  })
})

describe('Кабинет', () => {
  it('показывает данные и статус email; выход вызывает API', async () => {
    const user = userEvent.setup()
    const onLoggedOut = vi.fn()
    render(
      <AccountPage
        customer={CUSTOMER}
        garage={[]}
        onNavigate={vi.fn()}
        onLoggedOut={onLoggedOut}
        onRemoveVehicle={vi.fn()}
        onActivateVehicle={vi.fn()}
      />,
    )
    expect(screen.getByText('Пётр Иванов')).toBeTruthy()
    expect(screen.getByText('fixture-393@example.test')).toBeTruthy()
    expect(screen.getByText('Email подтверждён')).toBeTruthy()
    expect(screen.getByText('Каталог подбора')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Выйти' }))
    await waitFor(() => expect(api.logout).toHaveBeenCalledTimes(1))
    expect(onLoggedOut).toHaveBeenCalledTimes(1)
  })
})

describe('Сброс пароля', () => {
  it('запрос ссылки: показывает честный результат отправки', async () => {
    const user = userEvent.setup()
    api.requestReset.mockResolvedValue({ status: 'sent' })
    render(<ResetRequestPage onNavigate={vi.fn()} returnTo="/catalog/part/BOSCH/123" />)
    await user.type(screen.getByLabelText(/^Email/), 'fixture-393@example.test')
    await user.click(screen.getByRole('button', { name: 'Отправить ссылку' }))
    await waitFor(() => expect(api.requestReset).toHaveBeenCalledWith('fixture-393@example.test', '/catalog/part/BOSCH/123'))
    expect(screen.getByText('Проверьте почту')).toBeTruthy()
  })

  it('новый пароль по токену: успех', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    render(<ResetConfirmPage token="tok-reset" onNavigate={onNavigate} />)
    await user.type(document.getElementById('reset-password') as HTMLInputElement, 'longpassword1')
    await user.type(document.getElementById('reset-password-confirm') as HTMLInputElement, 'longpassword1')
    await user.click(screen.getByRole('button', { name: 'Сохранить пароль' }))
    await waitFor(() => expect(api.confirmReset).toHaveBeenCalledWith('tok-reset', 'longpassword1'))
    expect(await screen.findByText('Пароль изменён')).toBeTruthy()
  })

  it('несовпадающие пароли не отправляются', async () => {
    const user = userEvent.setup()
    render(<ResetConfirmPage token="tok-reset" onNavigate={vi.fn()} />)
    await user.type(document.getElementById('reset-password') as HTMLInputElement, 'longpassword1')
    await user.type(document.getElementById('reset-password-confirm') as HTMLInputElement, 'longpassword2')
    await user.click(screen.getByRole('button', { name: 'Сохранить пароль' }))
    expect(screen.getByText('Пароли не совпадают')).toBeTruthy()
    expect(api.confirmReset).not.toHaveBeenCalled()
  })

  it('если запрос сброса не отправился — предупреждение, не «проверьте почту»', async () => {
    const user = userEvent.setup()
    api.requestReset.mockResolvedValue({ status: 'not_configured' })
    render(<ResetRequestPage onNavigate={vi.fn()} />)
    await user.type(screen.getByLabelText(/^Email/), 'fixture-393@example.test')
    await user.click(screen.getByRole('button', { name: 'Отправить ссылку' }))
    expect(await screen.findByText('Письмо не отправлено')).toBeTruthy()
  })
})

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { MailSettingsDto } from '../../lib/mail-api'

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'manager',
  settings: { data: null as MailSettingsDto | null, isPending: false, isSuccess: true, isFetching: false, error: null as unknown, refetch: vi.fn() },
  save: { mutateAsync: vi.fn(), isPending: false },
  test: { mutateAsync: vi.fn(), isPending: false },
}))

vi.mock('../../lib/session', () => ({ useSession: () => ({ status: 'authenticated', user: { role: mocks.role } }) }))
vi.mock('./mail-queries', () => ({
  useMailSettingsQuery: () => mocks.settings,
  useSaveMailSettingsMutation: () => mocks.save,
  useTestMailMutation: () => mocks.test,
}))

import { MailSettingsCard } from './MailSettingsCard'

const CONFIGURED: MailSettingsDto = {
  configured: true,
  host: 'smtp.mail.ru',
  port: 465,
  secure: true,
  user: 'robot@autoparts-demo.invalid',
  from: 'robot@autoparts-demo.invalid',
  fromName: 'AutoParts Demo',
  passwordSet: true,
  updatedAt: '2026-11-16T06:00:00Z',
}

beforeEach(() => {
  mocks.role = 'owner'
  mocks.settings.data = CONFIGURED
  mocks.settings.isPending = false
  mocks.settings.error = null
  mocks.save.mutateAsync.mockReset().mockResolvedValue({ ...CONFIGURED, updatedAt: '2026-11-16T07:00:00Z' })
  mocks.test.mutateAsync.mockReset().mockResolvedValue({ sent: true })
})

afterEach(() => cleanup())

describe('MailSettingsCard: SMTP', () => {
  it('рендерит поля, маскирует пароль и сохраняет без изменения пароля', async () => {
    const user = userEvent.setup()
    render(<MailSettingsCard />)
    expect((screen.getByLabelText('SMTP-хост') as HTMLInputElement).value).toBe('smtp.mail.ru')
    const password = screen.getByLabelText('Пароль приложения SMTP') as HTMLInputElement
    expect(password.type).toBe('password')
    expect(password.placeholder).toBe('не менять')
    expect(password.value).toBe('')
    expect(screen.getByText(/Письма уходят с AutoParts Demo <robot@autoparts-demo.invalid>/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(mocks.save.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.save.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ host: 'smtp.mail.ru', port: 465, secure: true })
    expect(mocks.save.mutateAsync.mock.calls[0]?.[0]).not.toHaveProperty('password')
  })

  it('отправляет тестовое письмо на From по умолчанию и показывает успех', async () => {
    const user = userEvent.setup()
    render(<MailSettingsCard />)
    await user.click(screen.getByRole('button', { name: /Отправить тестовое письмо/ }))
    await waitFor(() => expect(mocks.test.mutateAsync).toHaveBeenCalledWith('robot@autoparts-demo.invalid'))
    expect(await screen.findByText(/Тестовое письмо отправлено на robot@autoparts-demo.invalid/)).toBeTruthy()
  })

  it('не настроено: честный warning, тест недоступен', () => {
    mocks.settings.data = { ...CONFIGURED, configured: false, passwordSet: false, host: '', user: '', from: '', fromName: '' }
    render(<MailSettingsCard />)
    expect(screen.getByText(/Почта не настроена/)).toBeTruthy()
    expect((screen.getByRole('button', { name: /Отправить тестовое письмо/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('manager/бухгалтер видит «Нет доступа»', () => {
    mocks.role = 'manager'
    render(<MailSettingsCard />)
    expect(screen.getByText('Нет доступа')).toBeTruthy()
  })

  it('пустой пароль при первичной настройке не отправляется', async () => {
    const user = userEvent.setup()
    mocks.settings.data = { ...CONFIGURED, passwordSet: false }
    mocks.settings.data = { ...mocks.settings.data, passwordSet: false }
    render(<MailSettingsCard />)
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(mocks.save.mutateAsync).not.toHaveBeenCalled()
    expect(screen.getByText('Укажите пароль приложения')).toBeTruthy()
  })
})

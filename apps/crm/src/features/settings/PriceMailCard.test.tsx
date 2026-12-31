import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { MailboxSettingsDto, MailEventDto } from '../../lib/price-mail-api'

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'manager',
  mailbox: { data: null as MailboxSettingsDto | null, isPending: false, isSuccess: true, error: null as unknown, refetch: vi.fn() },
  events: { data: { items: [] as MailEventDto[], total: 0 }, isPending: false, isFetching: false, error: null as unknown, refetch: vi.fn() },
  sources: { data: [] as Array<{ id: string; name: string }>, isPending: false, error: null },
  save: { mutateAsync: vi.fn(), isPending: false },
  del: { mutateAsync: vi.fn(), isPending: false },
  check: { mutateAsync: vi.fn(), isPending: false },
  poll: { mutateAsync: vi.fn(), isPending: false },
}))

vi.mock('../../lib/session', () => ({ useSession: () => ({ status: 'authenticated', user: { role: mocks.role } }) }))
vi.mock('./prices-queries', () => ({ usePriceSourcesQuery: () => mocks.sources }))
vi.mock('./price-mail-queries', () => ({
  useMailboxSettingsQuery: () => mocks.mailbox,
  useMailEventsQuery: () => mocks.events,
  useSaveMailboxSettingsMutation: () => mocks.save,
  useDeleteMailboxPasswordMutation: () => mocks.del,
  useCheckMailboxMutation: () => mocks.check,
  usePollMailboxMutation: () => mocks.poll,
}))

import { PriceMailCard } from './PriceMailCard'

const MAILBOX: MailboxSettingsDto = {
  id: 'mailbox-1',
  provider: 'mail_ru',
  email: 'fixture-417@example.test',
  enabled: true,
  senderFilters: ['*@rossko.ru'],
  subjectFilter: '*прайс*',
  filenameFilter: '*.csv',
  sourceId: null,
  lastUidValidity: null,
  lastCheckedAt: null,
  lastCheckStatus: 'blocked_external',
  lastError: null,
  secretConfigured: true,
  driver: { kind: 'imap', available: false, reason: 'IMAP-драйвер не установлен' },
  updatedAt: '2026-11-08T10:00:00Z',
}
const EVENT: MailEventDto = {
  id: 'event-1',
  mailboxId: 'mailbox-1',
  uidValidity: '42',
  uid: '7',
  from: 'fixture-418@example.test',
  subject: 'Прайс ROSSKO',
  filename: 'rossko.csv',
  receivedAt: '2026-11-08T10:00:00Z',
  status: 'matched',
  sourceId: null,
  fileId: 'file-1',
  hasEml: true,
  errorMessage: null,
  createdAt: '2026-11-08T10:00:00Z',
}

afterEach(() => {
  cleanup()
  mocks.role = 'owner'
  mocks.mailbox.data = null
  mocks.events.data = { items: [], total: 0 }
  for (const mutation of [mocks.save, mocks.del, mocks.check, mocks.poll]) mutation.mutateAsync.mockReset()
})

function setup(mailbox: MailboxSettingsDto | null = null): void {
  mocks.mailbox.data = mailbox
  mocks.save.mutateAsync.mockImplementation(async () => ({ ...MAILBOX, email: 'fixture-417@example.test' }))
  mocks.del.mutateAsync.mockResolvedValue(undefined)
  mocks.check.mutateAsync.mockResolvedValue({ status: 'blocked_external', reason: 'IMAP-драйвер не установлен', checkedAt: '2026-11-08T10:00:00Z' })
  mocks.poll.mutateAsync.mockResolvedValue({ status: 'blocked_external', reason: 'IMAP-драйвер не установлен', processed: 0, matched: 0, ignored: 0, errors: 0, duplicates: 0, emlStored: 0 })
}

describe('PriceMailCard: настройки и пароль', () => {
  it('пустая форма: валидация; пароль после сохранения не остаётся в DOM', async () => {
    const user = userEvent.setup()
    setup(null)
    render(<PriceMailCard />)
    expect(screen.getAllByText('ящик не настроен').length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByText('Некорректный email ящика')).toBeTruthy()
    expect(screen.getByText('Укажите хотя бы одного отправителя')).toBeTruthy()
    expect(mocks.save.mutateAsync).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('Email ящика прайсов'), 'fixture-417@example.test')
    await user.type(screen.getByLabelText('Отправители почты прайсов'), '*@rossko.ru')
    await user.type(screen.getByLabelText('Фильтр темы письма'), '*прайс*')
    await user.type(screen.getByLabelText('Фильтр имени вложения'), '*.csv')
    const password = screen.getByLabelText('Пароль приложения почты')
    await user.type(password, 'super-secret-app-password')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(mocks.save.mutateAsync).toHaveBeenCalledTimes(1))
    const payload = mocks.save.mutateAsync.mock.calls[0]?.[0] as Record<string, unknown>
    expect(payload).toMatchObject({ email: 'fixture-417@example.test', password: 'super-secret-app-password', senderFilters: ['*@rossko.ru'] })
    await waitFor(() => expect((screen.getByLabelText('Пароль приложения почты') as HTMLInputElement).value).toBe(''))
    expect(document.body.textContent ?? '').not.toContain('super-secret-app-password')
    expect(await screen.findByText(/Настройки почты сохранены/)).toBeTruthy()
  })

  it('503 SECRETS_KEY_MISSING показывается честно', async () => {
    const user = userEvent.setup()
    setup(MAILBOX)
    mocks.save.mutateAsync.mockRejectedValue(new ApiError({ code: 'SECRETS_KEY_MISSING', message: 'x', status: 503 }))
    render(<PriceMailCard />)
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText(/ключ шифрования/)).toBeTruthy()
  })

  it('удаление пароля с подтверждением', async () => {
    const user = userEvent.setup()
    setup(MAILBOX)
    render(<PriceMailCard />)
    expect(screen.getByText('пароль настроен')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Удалить пароль' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Удалить пароль' }))
    await waitFor(() => expect(mocks.del.mutateAsync).toHaveBeenCalled())
    expect(await screen.findByText(/Пароль приложения удалён/)).toBeTruthy()
  })

  it('реальный IMAP blocked_external — без фейкового connected', async () => {
    setup(MAILBOX)
    render(<PriceMailCard />)
    expect(screen.getAllByText('blocked_external').length).toBeGreaterThan(0)
    expect(screen.getByText(/IMAP-драйвер не установлен/)).toBeTruthy()
    expect(screen.queryByText('подключено')).toBeNull()
  })
})

describe('PriceMailCard: check/poll', () => {
  it('check: blocked_external с причиной; ошибка 403 честна', async () => {
    const user = userEvent.setup()
    setup(MAILBOX)
    render(<PriceMailCard />)
    await user.click(screen.getByRole('button', { name: 'Проверить подключение' }))
    expect(await screen.findByText(/Проверка: blocked_external/)).toBeTruthy()
    expect(mocks.check.mutateAsync).toHaveBeenCalled()

    mocks.check.mutateAsync.mockRejectedValue(new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 }))
    await user.click(screen.getByRole('button', { name: 'Проверить подключение' }))
    expect(await screen.findByText(/владельцу/)).toBeTruthy()
  })

  it('poll: итог и 409 без пароля; невалидный лимит', async () => {
    const user = userEvent.setup()
    setup(MAILBOX)
    render(<PriceMailCard />)
    await user.click(screen.getByRole('button', { name: /Забрать письма сейчас/ }))
    await waitFor(() => expect(mocks.poll.mutateAsync).toHaveBeenCalledWith(20))
    expect(await screen.findByText(/обработано 0/)).toBeTruthy()

    mocks.poll.mutateAsync.mockRejectedValue(new ApiError({ code: 'MAILBOX_PASSWORD_MISSING', message: 'x', status: 409 }))
    await user.click(screen.getByRole('button', { name: /Забрать письма сейчас/ }))
    expect(await screen.findByText(/Пароль приложения не сохранён/)).toBeTruthy()

    await user.clear(screen.getByLabelText('Лимит писем для poll'))
    await user.type(screen.getByLabelText('Лимит писем для poll'), '51')
    await user.click(screen.getByRole('button', { name: /Забрать письма сейчас/ }))
    expect(screen.getByText(/Лимит poll/)).toBeTruthy()
  })
})

describe('PriceMailCard: журнал и RBAC', () => {
  it('журнал: статусы/ошибки/фильтр/.eml только при наличии и owner', () => {
    setup(MAILBOX)
    mocks.events.data = {
      items: [EVENT, { ...EVENT, id: 'e2', status: 'ignored', subject: 'Реклама', hasEml: false, errorMessage: null }],
      total: 21,
    }
    render(<PriceMailCard />)
    expect(screen.getByText('Прайс ROSSKO')).toBeTruthy()
    expect(screen.getAllByText('принято').length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: /Скачать \.eml/ })).toHaveLength(1)
    expect(screen.getByText(/стр\. 1 из 3/)).toBeTruthy()
    expect(screen.getByLabelText('Фильтр журнала почты')).toBeTruthy()
    expect(screen.getByText('Реклама')).toBeTruthy()
  })

  it('менеджер не видит настройки почты (нет запросов)', () => {
    mocks.role = 'manager'
    setup(MAILBOX)
    render(<PriceMailCard />)
    expect(screen.getByText('Нет доступа')).toBeTruthy()
    expect(screen.queryByLabelText('Email ящика прайсов')).toBeNull()
  })
})

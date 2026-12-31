import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { PhotoSettingsDto } from '../../lib/photo-library-api'

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'manager',
  settings: { data: null as PhotoSettingsDto | null, isPending: false, isSuccess: true, error: null as unknown, refetch: vi.fn() },
  save: { mutateAsync: vi.fn(), isPending: false },
  del: { mutateAsync: vi.fn(), isPending: false },
  check: { mutateAsync: vi.fn(), isPending: false },
}))

vi.mock('../../lib/session', () => ({ useSession: () => ({ status: 'authenticated', user: { role: mocks.role } }) }))
vi.mock('./photo-library-queries', () => ({
  usePhotoSettingsQuery: () => mocks.settings,
  useSavePhotoSettingsMutation: () => mocks.save,
  useDeletePhotoApiKeyMutation: () => mocks.del,
  useCheckPhotoSettingsMutation: () => mocks.check,
}))

import { PhotoLibraryCard } from './PhotoLibraryCard'

const SETTINGS: PhotoSettingsDto = {
  enabled: true,
  url: 'https://photos.example.com',
  secretConfigured: true,
  lastCheckStatus: 'connected',
  lastCheckAt: '2026-11-08T10:00:00Z',
  lastError: null,
  allowPrivateOrigin: false,
}

afterEach(() => {
  cleanup()
  mocks.role = 'owner'
  mocks.settings.data = SETTINGS
  mocks.settings.isPending = false
  mocks.settings.error = null
  for (const mutation of [mocks.save, mocks.del, mocks.check]) mutation.mutateAsync.mockReset()
})

function setup(settings: PhotoSettingsDto | null = SETTINGS): void {
  mocks.settings.data = settings
  mocks.save.mutateAsync.mockResolvedValue({ ...SETTINGS, enabled: true })
  mocks.del.mutateAsync.mockResolvedValue(undefined)
  mocks.check.mutateAsync.mockResolvedValue({ status: 'blocked_external', reason: 'Фото-сервер не настроен', checkedAt: '2026-11-08T10:00:00Z', allowPrivateOrigin: false })
}

describe('PhotoLibraryCard: settings/save', () => {
  it('renders connected/secret/private proxy note', () => {
    setup()
    render(<PhotoLibraryCard />)
    expect(screen.getByRole('heading', { name: 'Фото-сервер' })).toBeTruthy()
    expect(screen.getAllByText('API-ключ настроен').length).toBeGreaterThan(0)
    expect(screen.getAllByText('connected').length).toBeGreaterThan(0)
    expect(screen.getByText(/publishable=false/)).toBeTruthy()
    expect((screen.getByLabelText('URL фото-сервера') as HTMLInputElement).value).toBe('https://photos.example.com')
  })

  it('validation: enabled без URL и невалидный origin; save success + ключ очищен', async () => {
    const user = userEvent.setup()
    setup({ ...SETTINGS, enabled: false, url: null, secretConfigured: false })
    render(<PhotoLibraryCard />)
    await user.click(screen.getByLabelText('Фото-сервер включён'))
    await user.type(screen.getByLabelText('URL фото-сервера'), 'http://bad')
    await user.click(screen.getByRole('button', { name: /Сохранить/ }))
    expect(screen.getAllByText(/HTTPS-origin/).length).toBeGreaterThan(0)
    expect(screen.getByText(/Для включения фото-сервера/)).toBeTruthy()
    expect(mocks.save.mutateAsync).not.toHaveBeenCalled()

    await user.clear(screen.getByLabelText('URL фото-сервера'))
    await user.type(screen.getByLabelText('URL фото-сервера'), 'https://photos.example.com')
    await user.type(screen.getByLabelText('API-ключ фото-сервера'), 'photo-secret')
    await user.click(screen.getByRole('button', { name: /Сохранить/ }))
    await waitFor(() => expect(mocks.save.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.save.mutateAsync.mock.calls[0]?.[0]).toEqual({ enabled: true, url: 'https://photos.example.com', apiKey: 'photo-secret' })
    expect(await screen.findByText(/Настройки фото-сервера сохранены/)).toBeTruthy()
    expect((screen.getByLabelText('API-ключ фото-сервера') as HTMLInputElement).value).toBe('')
  })

  it('503 SECRETS_KEY_MISSING показывается честно', async () => {
    const user = userEvent.setup()
    setup({ ...SETTINGS, enabled: false, url: null, secretConfigured: false })
    render(<PhotoLibraryCard />)
    await user.type(screen.getByLabelText('URL фото-сервера'), 'https://photos.example.com')
    mocks.save.mutateAsync.mockRejectedValue(new ApiError({ code: 'SECRETS_KEY_MISSING', message: 'x', status: 503 }))
    await user.click(screen.getByRole('button', { name: /Сохранить/ }))
    expect(await screen.findByText(/AUTOPARTS_DEMO_SECRETS_KEY/)).toBeTruthy()
  })

  it('delete API key с подтверждением', async () => {
    const user = userEvent.setup()
    setup()
    render(<PhotoLibraryCard />)
    await user.click(screen.getByRole('button', { name: 'Удалить API-ключ' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Удалить ключ' }))
    await waitFor(() => expect(mocks.del.mutateAsync).toHaveBeenCalled())
    expect(await screen.findByText(/API-ключ фото-сервера удалён/)).toBeTruthy()
  })
})

describe('PhotoLibraryCard: check/RBAC', () => {
  it('check blocked_external с причиной; без fake connected', async () => {
    const user = userEvent.setup()
    setup({ ...SETTINGS, lastCheckStatus: 'not_checked' })
    render(<PhotoLibraryCard />)
    await user.click(screen.getByRole('button', { name: /Проверить подключение/ }))
    expect((await screen.findAllByText(/blocked_external/)).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Фото-сервер не настроен/).length).toBeGreaterThan(0)
  })

  it('check connected показывает private proxy note', async () => {
    const user = userEvent.setup()
    setup()
    mocks.check.mutateAsync.mockResolvedValue({ status: 'connected', reason: '', checkedAt: '2026-11-08T10:00:00Z', allowPrivateOrigin: false })
    render(<PhotoLibraryCard />)
    await user.click(screen.getByRole('button', { name: /Проверить подключение/ }))
    expect(await screen.findByText(/Проверка: connected/)).toBeTruthy()
  })

  it('manager не имеет доступа', () => {
    mocks.role = 'manager'
    setup()
    render(<PhotoLibraryCard />)
    expect(screen.getByText('Нет доступа')).toBeTruthy()
    expect(screen.queryByLabelText('URL фото-сервера')).toBeNull()
  })
})

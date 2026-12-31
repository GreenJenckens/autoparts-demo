import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { FiscalCheckResultDto, FiscalSettingsDto } from '../../lib/fiscal-api'
import { KomtetSettingsCard, type KomtetSettingsCardProps } from './KomtetSettingsCard'

afterEach(() => {
  cleanup()
})

const SETTINGS: FiscalSettingsDto = {
  enabled: true,
  paymentAddress: 'г. Примероград, ул. Демонстрационная, 1',
  companyInn: '5501012345',
  sno: 5,
  defaultVat: '20',
  fiscalResponsibility: 'crm',
  version: 3,
  lastCheckedAt: null,
  lastCheckStatus: null,
  lastCheckError: null,
  secretConfigured: false,
  updatedAt: '2026-11-07T09:00:00.000Z',
}

const READY_CHECK: FiscalCheckResultDto = {
  provider: 'comitet',
  status: 'ready',
  at: '2026-11-07T10:05:00.000Z',
  queueId: 'queue-qa',
}

interface Handles {
  onSaveSettings: ReturnType<typeof vi.fn>
  onSaveSecret: ReturnType<typeof vi.fn>
  onDeleteSecret: ReturnType<typeof vi.fn>
  onCheck: ReturnType<typeof vi.fn>
  onReload: ReturnType<typeof vi.fn>
}

function renderCard(overrides: Partial<KomtetSettingsCardProps> = {}): Handles {
  const onSaveSettings = vi.fn().mockResolvedValue({ ...SETTINGS, version: 4 })
  const onSaveSecret = vi.fn().mockResolvedValue(undefined)
  const onDeleteSecret = vi.fn().mockResolvedValue(undefined)
  const onCheck = vi.fn().mockResolvedValue(READY_CHECK)
  const onReload = vi.fn()
  const props: KomtetSettingsCardProps = {
    settings: SETTINGS,
    isPending: false,
    loadError: null,
    canManage: true,
    onReload,
    onSaveSettings,
    onSaveSecret,
    onDeleteSecret,
    onCheck,
    ...overrides,
  }
  render(<KomtetSettingsCard {...props} />)
  return { onSaveSettings, onSaveSecret, onDeleteSecret, onCheck, onReload }
}

describe('KomtetSettingsCard: настройки', () => {
  it('показывает настройки, версию и бейджи секрета/проверки', () => {
    renderCard()
    expect(screen.getByRole('heading', { name: 'КОМТЕТ Касса' })).toBeTruthy()
    expect((screen.getByLabelText('ИНН организации') as HTMLInputElement).value).toBe('5501012345')
    expect((screen.getByLabelText('СНО') as HTMLSelectElement).value).toBe('5')
    expect((screen.getByLabelText('НДС по умолчанию') as HTMLSelectElement).value).toBe('20')
    expect(screen.getByText('секрет не настроен')).toBeTruthy()
    expect(screen.getByText('не проверялось')).toBeTruthy()
    expect(screen.getByText(/Версия записи: 3/)).toBeTruthy()
  })

  it('невалидный ИНН не отправляется', async () => {
    const user = userEvent.setup()
    const { onSaveSettings } = renderCard()
    const inn = screen.getByLabelText('ИНН организации')
    await user.clear(inn)
    await user.type(inn, '123')
    await user.click(screen.getByRole('button', { name: 'Сохранить настройки' }))
    expect(onSaveSettings).not.toHaveBeenCalled()
    expect(screen.getByText(/ИНН — 10 или 12 цифр/)).toBeTruthy()
  })

  it('сохранение отправляет expectedVersion и поля, показывает новую версию', async () => {
    const user = userEvent.setup()
    const { onSaveSettings } = renderCard()
    const address = screen.getByLabelText('Адрес расчётов')
    await user.clear(address)
    await user.type(address, 'г. Примероград, ул. Демонстрационная, 1')
    await user.click(screen.getByRole('button', { name: 'Сохранить настройки' }))

    await waitFor(() => expect(onSaveSettings).toHaveBeenCalledTimes(1))
    expect(onSaveSettings.mock.calls[0]?.[0]).toMatchObject({
      expectedVersion: 3,
      enabled: true,
      paymentAddress: 'г. Примероград, ул. Демонстрационная, 1',
      companyInn: '5501012345',
      sno: 5,
      defaultVat: '20',
      fiscalResponsibility: 'crm',
    })
    expect(await screen.findByText(/Настройки сохранены. Новая версия: 4/)).toBeTruthy()
  })

  it('409 VERSION_CONFLICT: понятное сообщение и «Обновить данные»', async () => {
    const user = userEvent.setup()
    const onSaveSettings = vi
      .fn()
      .mockRejectedValue(new ApiError({ code: 'VERSION_CONFLICT', message: 'conflict', status: 409 }))
    const { onReload } = renderCard({ onSaveSettings })
    await user.click(screen.getByRole('button', { name: 'Сохранить настройки' }))

    expect(await screen.findByText('Настройки уже изменены')).toBeTruthy()
    expect(screen.getAllByText(/Обновить данные/).length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Обновить данные' }))
    expect(onReload).toHaveBeenCalled()
  })

  it('ошибка загрузки: retry вызывает onReload', async () => {
    const user = userEvent.setup()
    const { onReload } = renderCard({ settings: undefined, loadError: new Error('boom') })
    expect(screen.getByText('Настройки КОМТЕТ не загружены')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(onReload).toHaveBeenCalled()
  })
})

describe('KomtetSettingsCard: проверка доступа', () => {
  it('ready показывает «доступ есть» и queueId', async () => {
    const user = userEvent.setup()
    const { onCheck } = renderCard()
    await user.click(screen.getByRole('button', { name: 'Проверить доступ' }))

    await waitFor(() => expect(onCheck).toHaveBeenCalled())
    expect(screen.getAllByText('доступ есть').length).toBeGreaterThan(0)
    expect(screen.getByText(/queue-qa/)).toBeTruthy()
    expect(screen.getByText(/read-only проверка/)).toBeTruthy()
  })

  it('blocked_external не выдаётся за успех', async () => {
    const user = userEvent.setup()
    const onCheck = vi.fn().mockResolvedValue({
      provider: 'comitet',
      status: 'blocked_external',
      at: '2026-11-07T10:05:00.000Z',
      reason: 'Проверка не выполнялась: фискальный контур не включён',
    })
    renderCard({ onCheck })
    await user.click(screen.getByRole('button', { name: 'Проверить доступ' }))

    expect(await screen.findByText(/фискальный контур не включён/)).toBeTruthy()
    expect(screen.getAllByText('проверка не выполнялась').length).toBeGreaterThan(0)
    expect(screen.queryByText('доступ есть')).toBeNull()
  })

  it('check error показывается как ошибка', async () => {
    const user = userEvent.setup()
    const onCheck = vi.fn().mockRejectedValue(new ApiError({ code: 'FORBIDDEN', message: 'no', status: 403 }))
    renderCard({ onCheck })
    await user.click(screen.getByRole('button', { name: 'Проверить доступ' }))
    expect(await screen.findByText('Проверка не выполнена')).toBeTruthy()
    expect(screen.getByText(/владельцу/)).toBeTruthy()
  })
})

describe('KomtetSettingsCard: секрет', () => {
  it('успешное сохранение секрета: бейдж и обещание не показывать значение', async () => {
    const user = userEvent.setup()
    const { onSaveSecret } = renderCard()
    await user.click(screen.getByRole('button', { name: 'Настроить секрет' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('shopId'), 'shop-1')
    await user.type(within(dialog).getByLabelText('Секретный ключ'), 'secret-key-value')
    await user.type(within(dialog).getByLabelText('queueId (очередь)'), 'queue-1')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить секрет' }))

    await waitFor(() =>
      expect(onSaveSecret).toHaveBeenCalledWith({ shopId: 'shop-1', secretKey: 'secret-key-value', queueId: 'queue-1' }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('секрет настроен')).toBeTruthy()
    expect(screen.getByText(/Секрет КОМТЕТ сохранён на сервере/)).toBeTruthy()
    expect(document.body.textContent ?? '').not.toContain('secret-key-value')
  })

  it('503 SECRETS_KEY_MISSING: понятная ошибка, без успеха', async () => {
    const user = userEvent.setup()
    const onSaveSecret = vi
      .fn()
      .mockRejectedValue(new ApiError({ code: 'SECRETS_KEY_MISSING', message: 'no key', status: 503 }))
    renderCard({ onSaveSecret })
    await user.click(screen.getByRole('button', { name: 'Настроить секрет' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('shopId'), 'shop-1')
    await user.type(within(dialog).getByLabelText('Секретный ключ'), 'secret')
    await user.type(within(dialog).getByLabelText('queueId (очередь)'), 'queue-1')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить секрет' }))

    expect(await within(dialog).findByText(/ключ шифрования секретов/)).toBeTruthy()
    expect(screen.queryByText(/Секрет КОМТЕТ сохранён на сервере/)).toBeNull()
  })

  it('удаление секрета: подтверждение и бейдж «не настроен»', async () => {
    const user = userEvent.setup()
    const { onDeleteSecret } = renderCard({ settings: { ...SETTINGS, secretConfigured: true } })
    await user.click(screen.getByRole('button', { name: 'Удалить секрет' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: /Удалить секрет/ }))

    await waitFor(() => expect(onDeleteSecret).toHaveBeenCalled())
    expect(await screen.findByText('секрет не настроен')).toBeTruthy()
    expect(screen.getByText(/Секрет КОМТЕТ удалён/)).toBeTruthy()
  })
})

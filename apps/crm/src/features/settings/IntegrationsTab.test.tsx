import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import { SUPPLIER_FALLBACK_TITLES, SUPPLIER_IDS, type SupplierDto } from '../../lib/catalog-api'
import {
  FAPI_STATIC_VIEW,
  providerIntegrationView,
  supplierIntegrationViews,
  type IntegrationView,
} from '../../lib/settings-model'
import type { IntegrationsSnapshot } from '../../lib/settings-api'
import { IntegrationsTab, type IntegrationsTabProps } from './IntegrationsTab'

afterEach(() => {
  cleanup()
})

function makeSnapshot(options: { configured?: Record<string, boolean> } = {}): IntegrationsSnapshot {
  const suppliers: SupplierDto[] = SUPPLIER_IDS.map((id) => ({
    id,
    title: SUPPLIER_FALLBACK_TITLES[id],
    status: 'blocked_external',
    enabled: true,
    settings: null,
    secretConfigured: options.configured?.[id] === true,
  }))
  const views: IntegrationView[] = [
    ...supplierIntegrationViews(suppliers),
    FAPI_STATIC_VIEW,
    providerIntegrationView('terminal', {
      status: 'blocked_external',
      reason: 'Ключи не заданы',
      missing: ['ALFA_TERMINAL_API_KEY'],
    }),
    providerIntegrationView('fiscal', {
      status: 'blocked_external',
      reason: 'Ключи не заданы',
      missing: ['KOMTET_FISCAL_API_KEY'],
    }),
  ]
  return { views, errors: [] }
}

interface Rendered {
  onSave: ReturnType<typeof vi.fn>
  onDelete: ReturnType<typeof vi.fn>
}

function renderTab(overrides: Partial<IntegrationsTabProps> = {}): Rendered {
  const onSave = vi.fn<(...args: [string, string, Record<string, string>]) => Promise<void>>().mockResolvedValue(undefined)
  const onDelete = vi.fn<(...args: [string, string]) => Promise<void>>().mockResolvedValue(undefined)
  const props: IntegrationsTabProps = {
    snapshot: makeSnapshot(),
    isPending: false,
    isFetching: false,
    error: null,
    onRetry: () => undefined,
    canManage: true,
    onSaveSecret: onSave as IntegrationsTabProps['onSaveSecret'],
    onDeleteSecret: onDelete as IntegrationsTabProps['onDeleteSecret'],
    ...overrides,
  }
  render(<IntegrationsTab {...props} />)
  return { onSave, onDelete }
}

describe('IntegrationsTab: карточки поставщиков и секреты', () => {
  it('показывает 10 поставщиков, статусы, бейджи секретов и disabled-проверку соединения', () => {
    renderTab()

    expect(screen.getByRole('heading', { name: 'Поставщики (10)' })).toBeTruthy()
    for (const id of SUPPLIER_IDS) {
      expect(screen.getByText(SUPPLIER_FALLBACK_TITLES[id])).toBeTruthy()
    }
    expect(screen.getAllByText('секрет не настроен')).toHaveLength(10)
    expect(screen.getAllByText('blocked_external').length).toBeGreaterThan(0)

    const checkButton = screen.getByRole('button', { name: 'Проверить соединение ROSSKO' }) as HTMLButtonElement
    expect(checkButton.disabled).toBe(true)
    expect(checkButton.title).toContain('Эндпоинт проверки соединения ещё не реализован')
  })

  it('открывает диалог и валидирует обязательные поля без запроса', async () => {
    const user = userEvent.setup()
    const { onSave } = renderTab()

    await user.click(screen.getByRole('button', { name: 'Настроить секрет Восход-Авто' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('API-ключ')).toBeTruthy()

    await user.click(within(dialog).getByRole('button', { name: 'Сохранить секрет' }))
    expect(await within(dialog).findByText(/Укажите: API-ключ/)).toBeTruthy()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('успешный PUT: бейдж «секрет настроен», значение не остаётся в DOM', async () => {
    const user = userEvent.setup()
    const { onSave } = renderTab()
    const secretValue = 'test-api-key-12345'

    await user.click(screen.getByRole('button', { name: 'Настроить секрет Восход-Авто' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('API-ключ'), secretValue)
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить секрет' }))

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith('supplier', 'voskhod', { apiKey: secretValue }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText(/Секрет Восход-Авто сохранён на сервере/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Удалить секрет Восход-Авто' })).toBeTruthy()
    expect(document.body.textContent ?? '').not.toContain(secretValue)
  })

  it('403 показывается честно, диалог не закрывается', async () => {
    const user = userEvent.setup()
    const forbidden = vi.fn().mockRejectedValue(
      new ApiError({ code: 'FORBIDDEN', message: 'Нет права', status: 403 }),
    )
    renderTab({ onSaveSecret: forbidden as IntegrationsTabProps['onSaveSecret'] })

    await user.click(screen.getByRole('button', { name: 'Настроить секрет ROSSKO' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('KEY1 (ключ доступа)'), 'key-1')
    await user.type(within(dialog).getByLabelText('KEY2 (секрет)'), 'key-2')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить секрет' }))

    expect(await within(dialog).findByText(/только владелец/)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('503 SECRETS_KEY_MISSING объясняет проблему сервера, не подменяя успех', async () => {
    const user = userEvent.setup()
    const missingKey = vi.fn().mockRejectedValue(
      new ApiError({ code: 'SECRETS_KEY_MISSING', message: 'Нет ключа', status: 503 }),
    )
    renderTab({ onSaveSecret: missingKey as IntegrationsTabProps['onSaveSecret'] })

    await user.click(screen.getByRole('button', { name: 'Настроить секрет Восход-Авто' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('API-ключ'), 'key')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить секрет' }))

    expect(await within(dialog).findByText(/ключ шифрования секретов/)).toBeTruthy()
    expect(screen.queryByText(/сохранён на сервере/)).toBeNull()
  })

  it('Юником: переключатель режимов и payload только выбранного способа', async () => {
    const user = userEvent.setup()
    const { onSave } = renderTab()

    await user.click(screen.getByRole('button', { name: 'Настроить секрет Юником' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Логин и пароль' }))
    await user.type(within(dialog).getByLabelText('Логин'), 'unicon-user')
    await user.type(within(dialog).getByLabelText('Пароль'), 'unicon-pass')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить секрет' }))

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith('supplier', 'unicon', { login: 'unicon-user', password: 'unicon-pass' }),
    )
    expect(document.body.textContent ?? '').not.toContain('unicon-pass')
  })

  it('удаление секрета: подтверждение и смена бейджа после DELETE', async () => {
    const user = userEvent.setup()
    const onDelete = vi.fn().mockResolvedValue(undefined)
    renderTab({
      snapshot: makeSnapshot({ configured: { rossko: true } }),
      onDeleteSecret: onDelete as IntegrationsTabProps['onDeleteSecret'],
    })

    await user.click(screen.getByRole('button', { name: 'Удалить секрет ROSSKO' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Секрет ROSSKO будет удалён/)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Удалить секрет' }))

    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('supplier', 'rossko'))
    expect(await screen.findByText(/Секрет ROSSKO удалён/)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Удалить секрет ROSSKO' })).toBeNull())
  })

  it('удаление с 404 объясняет, что секрет уже удалён', async () => {
    const user = userEvent.setup()
    const onDelete = vi.fn().mockRejectedValue(
      new ApiError({ code: 'NOT_FOUND', message: 'Нет', status: 404 }),
    )
    renderTab({
      snapshot: makeSnapshot({ configured: { rossko: true } }),
      onDeleteSecret: onDelete as IntegrationsTabProps['onDeleteSecret'],
    })

    await user.click(screen.getByRole('button', { name: 'Удалить секрет ROSSKO' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Удалить секрет' }))
    expect(await screen.findByText(/уже удалён/)).toBeTruthy()
  })

  it('FAPI: сохранение без выдуманного «подключено»', async () => {
    const user = userEvent.setup()
    const { onSave } = renderTab()

    await user.click(screen.getByRole('button', { name: 'Настроить секрет FAPI (аналоги)' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('API-ключ'), 'fapi-key')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить секрет' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledWith('fapi', 'fapi', { apiKey: 'fapi-key' }))
    expect(await screen.findByText(/Секрет FAPI сохранён на сервере/)).toBeTruthy()
    // Никакого бейджа «подключено» после сохранения секрета: статус FAPI отдельный.
    expect(screen.queryByText('подключено', { exact: true })).toBeNull()
  })

  it('без settings:manage — только чтение, кнопки недоступны', () => {
    renderTab({ canManage: false })

    const configure = screen.getByRole('button', { name: 'Настроить секрет ROSSKO' }) as HTMLButtonElement
    expect(configure.disabled).toBe(true)
    expect(screen.getByText(/Только чтение: сохранять и удалять секреты может владелец/)).toBeTruthy()
  })
})

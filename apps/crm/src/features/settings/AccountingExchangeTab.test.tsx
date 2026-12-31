import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { AccountingContextDto, AccountingPackageDto, AccountingSettingsDto } from '../../lib/accounting-api'
import { defaultPeriodDemoCity } from '../../lib/accounting-model'

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'manager',
  context: {
    data: null as AccountingContextDto | null,
    isPending: false,
    isFetching: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
  save: { mutateAsync: vi.fn(), isPending: false },
  create: { mutateAsync: vi.fn(), isPending: false },
  download: { mutateAsync: vi.fn(), isPending: false },
}))

vi.mock('../../lib/session', () => ({ useSession: () => ({ status: 'authenticated', user: { role: mocks.role } }) }))
vi.mock('./accounting-queries', () => ({
  useAccountingContextQuery: () => mocks.context,
  useSaveAccountingSettingsMutation: () => mocks.save,
  useCreateAccountingPackageMutation: () => mocks.create,
  useDownloadAccountingPackageMutation: () => mocks.download,
}))

import { AccountingExchangeTab } from './AccountingExchangeTab'

const SETTINGS: AccountingSettingsDto = {
  configuration: 'Бухгалтерия предприятия 3.0',
  targetName: 'ООО AutoParts Demo',
  startDate: '2026-01-01',
  bankSource: 'crm',
  cashSource: 'one_c',
  revision: 2,
  sourceInstanceId: 'autopartsdemo-co1',
  status: 'not_connected',
}
const PACKAGE: AccountingPackageDto = {
  id: '11111111-1111-4111-8111-111111111111',
  createdAt: '2026-11-08T10:00:00.000Z',
  from: '2026-11-01',
  to: '2026-11-08',
  eventCount: 7,
  contentHash: 'a'.repeat(64),
  state: 'prepared',
  warnings: ['Налоговые регистры не подтверждены'],
}
const CONTEXT: AccountingContextDto = {
  settings: SETTINGS,
  packages: [PACKAGE],
  limitations: ['1С не подключена: compatibleOneCAdapter=null', 'taxRegisterStatus=not_confirmed', '10J purchase facts not included'],
}

afterEach(() => {
  cleanup()
  mocks.role = 'owner'
  mocks.context.data = CONTEXT
  mocks.context.isPending = false
  mocks.context.error = null
  for (const mutation of [mocks.save, mocks.create, mocks.download]) mutation.mutateAsync.mockReset()
})

function setup(context: AccountingContextDto | null = CONTEXT): void {
  mocks.context.data = context
  mocks.save.mutateAsync.mockResolvedValue({ ...SETTINGS, revision: 3 })
  mocks.create.mutateAsync.mockResolvedValue(PACKAGE)
  mocks.download.mutateAsync.mockResolvedValue(`autopartsdemo-accounting-${PACKAGE.id}.json`)
}

describe('AccountingExchangeTab: настройки', () => {
  it('показывает honest-статус/ограничения/форму и историю', () => {
    setup()
    render(<AccountingExchangeTab />)
    expect(screen.getByRole('heading', { name: 'Обмен с 1С' })).toBeTruthy()
    expect(screen.getAllByText('1С не подключена').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/compatibleOneCAdapter=null/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/taxRegisterStatus=not_confirmed/).length).toBeGreaterThan(0)
    expect((screen.getByLabelText('Конфигурация 1С') as HTMLInputElement).value).toBe('Бухгалтерия предприятия 3.0')
    expect(screen.getByText('событий: 7')).toBeTruthy()
    expect(screen.getByText('История пакетов')).toBeTruthy()
  })

  it('save: валидация и успешное сохранение с revision', async () => {
    const user = userEvent.setup()
    setup({ ...CONTEXT, settings: { ...SETTINGS, configuration: '', targetName: '' } })
    render(<AccountingExchangeTab />)
    await user.click(screen.getByRole('button', { name: /Сохранить настройки/ }))
    expect(screen.getByText('Укажите конфигурацию 1С')).toBeTruthy()
    expect(screen.getByText('Укажите имя базы/цели')).toBeTruthy()
    expect(mocks.save.mutateAsync).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('Конфигурация 1С'), 'Розница 2.3')
    await user.type(screen.getByLabelText('Имя цели обмена с 1С'), 'ООО Тест')
    await user.click(screen.getByRole('button', { name: /Сохранить настройки/ }))
    await waitFor(() => expect(mocks.save.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.save.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ revision: 2, draft: { configuration: 'Розница 2.3', targetName: 'ООО Тест', bankSource: 'crm', cashSource: 'one_c' } })
    expect(await screen.findByText(/Настройки обмена сохранены \(revision 3\)/)).toBeTruthy()
  })

  it('409 revision: конфликт и «Обновить данные», без фейкового успеха', async () => {
    const user = userEvent.setup()
    setup()
    mocks.save.mutateAsync.mockRejectedValue(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))
    render(<AccountingExchangeTab />)
    await user.click(screen.getByRole('button', { name: /Сохранить настройки/ }))
    expect(await screen.findByText('Настройки изменились (revision)')).toBeTruthy()
    expect(screen.queryByText(/Настройки обмена сохранены/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Обновить данные' }))
    expect(mocks.context.refetch).toHaveBeenCalled()
  })
})

describe('AccountingExchangeTab: пакеты', () => {
  it('create: requestId/revision/период, результат и warnings', async () => {
    const user = userEvent.setup()
    setup()
    render(<AccountingExchangeTab />)
    await user.click(screen.getByRole('button', { name: /Сформировать пакет/ }))
    await waitFor(() => expect(mocks.create.mutateAsync).toHaveBeenCalledTimes(1))
    const call = mocks.create.mutateAsync.mock.calls[0]?.[0] as { requestId: string; revision: number; from: string; to: string }
    const period = defaultPeriodDemoCity()
    expect(call.requestId).toMatch(/^[0-9a-f-]{36}$/u)
    expect(call).toMatchObject({ revision: 2, from: period.from, to: period.to })
    expect(await screen.findByText(/Пакет подготовлен · state=подготовлен/)).toBeTruthy()
    expect(screen.getAllByText(/событий 7/).length).toBeGreaterThan(0)
    expect(screen.getByText(/Copy полный hash/)).toBeTruthy()
  })

  it('пустой период — honest warning, не ошибка', async () => {
    const user = userEvent.setup()
    setup({ ...CONTEXT, packages: [] })
    mocks.create.mutateAsync.mockResolvedValue({ ...PACKAGE, eventCount: 0, warnings: [] })
    render(<AccountingExchangeTab />)
    await user.click(screen.getByRole('button', { name: /Сформировать пакет/ }))
    expect(await screen.findByText(/событий нет: пакет подготовлен пустым/)).toBeTruthy()
    expect(screen.queryByText('Пакет не подготовлен')).toBeNull()
  })

  it('ошибка создания и тот же requestId при повторе', async () => {
    const user = userEvent.setup()
    setup()
    mocks.create.mutateAsync.mockRejectedValue(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))
    render(<AccountingExchangeTab />)
    await user.click(screen.getByRole('button', { name: /Сформировать пакет/ }))
    expect(await screen.findByText(/Настройки обмена изменились \(revision\)/)).toBeTruthy()
    const first = mocks.create.mutateAsync.mock.calls[0]?.[0] as { requestId: string }
    await user.click(screen.getByRole('button', { name: /Сформировать пакет/ }))
    await waitFor(() => expect(mocks.create.mutateAsync).toHaveBeenCalledTimes(2))
    const second = mocks.create.mutateAsync.mock.calls[1]?.[0] as { requestId: string }
    expect(second.requestId).toBe(first.requestId)
  })

  it('history: скачивание JSON и ошибка download', async () => {
    const user = userEvent.setup()
    setup()
    render(<AccountingExchangeTab />)
    const history = screen.getByLabelText('История пакетов 1С')
    await user.click(within(history).getByRole('button', { name: /Скачать JSON/ }))
    await waitFor(() => expect(mocks.download.mutateAsync).toHaveBeenCalledWith(PACKAGE.id))
    expect(await screen.findByText(new RegExp(`autopartsdemo-accounting-${PACKAGE.id}\\.json`))).toBeTruthy()

    mocks.download.mutateAsync.mockRejectedValue(new ApiError({ code: 'ACCOUNTING_PACKAGE_INTEGRITY', message: 'x', status: 409 }))
    await user.click(within(history).getByRole('button', { name: /Скачать JSON/ }))
    expect(await screen.findByText(/Контрольная сумма пакета не совпала/)).toBeTruthy()
  })
})

describe('AccountingExchangeTab: состояния/RBAC', () => {
  it('loading и error состояния', () => {
    mocks.context.isPending = true
    render(<AccountingExchangeTab />)
    expect(screen.getByText(/Загружаем контекст обмена/)).toBeTruthy()
    cleanup()
    mocks.context.isPending = false
    mocks.context.data = null
    mocks.context.error = new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 })
    render(<AccountingExchangeTab />)
    expect(screen.getByText(/Контекст обмена не загружен/)).toBeTruthy()
    expect(screen.getByText(/владельцу/)).toBeTruthy()
  })

  it('manager не имеет доступа', () => {
    mocks.role = 'manager'
    setup()
    render(<AccountingExchangeTab />)
    expect(screen.getByText('Нет доступа к обмену с 1С')).toBeTruthy()
    expect(screen.queryByLabelText('Конфигурация 1С')).toBeNull()
  })
})

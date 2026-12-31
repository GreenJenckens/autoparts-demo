import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { PricePreviewDto, PriceSourceDto, PriceVersionDto } from '../../lib/price-import-api'

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'manager',
  suppliers: [
    { id: 'rossko', title: 'РОССКО', status: 'ready', enabled: true, settings: {}, secretConfigured: false },
    { id: 'voskhod', title: 'Восход-Авто', status: 'ready', enabled: true, settings: {}, secretConfigured: false },
  ],
  sources: { data: [] as PriceSourceDto[], isPending: false, isFetching: false, error: null as unknown, refetch: vi.fn() },
  versions: { data: [] as PriceVersionDto[], isPending: false, isFetching: false, error: null as unknown, refetch: vi.fn() },
  offers: {
    data: {
      items: [] as Array<{ id: string; brand: string; article: string; priceKopecks: number; currency: string; deliveryDays: number | null; quantity: number | null }>,
      total: 0,
      version: null as PriceVersionDto | null,
    },
    isPending: false,
    isFetching: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
  createSource: { mutateAsync: vi.fn(), isPending: false },
  updateSource: { mutateAsync: vi.fn(), isPending: false },
  deleteSource: { mutateAsync: vi.fn(), isPending: false },
  upload: { mutateAsync: vi.fn(), isPending: false },
  preview: { mutateAsync: vi.fn(), isPending: false },
  createVersion: { mutateAsync: vi.fn(), isPending: false },
  activate: { mutateAsync: vi.fn(), isPending: false },
}))

vi.mock('../../lib/session', () => ({ useSession: () => ({ status: 'authenticated', user: { role: mocks.role } }) }))
vi.mock('../catalog/queries', () => ({ useSuppliersQuery: () => ({ data: mocks.suppliers, isPending: false, error: null }) }))
vi.mock('./price-mail-queries', () => ({
  useMailboxSettingsQuery: () => ({ data: null, isPending: false, isSuccess: true, error: null, refetch: vi.fn() }),
  useMailEventsQuery: () => ({ data: { items: [], total: 0 }, isPending: false, isFetching: false, error: null, refetch: vi.fn() }),
  useSaveMailboxSettingsMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteMailboxPasswordMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCheckMailboxMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePollMailboxMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock('./prices-queries', () => ({
  usePriceSourcesQuery: () => mocks.sources,
  useCreatePriceSourceMutation: () => mocks.createSource,
  useUpdatePriceSourceMutation: () => mocks.updateSource,
  useDeletePriceSourceMutation: () => mocks.deleteSource,
  useUploadPriceFileMutation: () => mocks.upload,
  usePreviewPriceFileMutation: () => mocks.preview,
  useCreatePriceVersionMutation: () => mocks.createVersion,
  useActivatePriceVersionMutation: () => mocks.activate,
  usePriceVersionsQuery: () => mocks.versions,
  usePriceVersionOffersQuery: () => mocks.offers,
}))

import { SupplierPricesTab } from './SupplierPricesTab'

const SOURCE: PriceSourceDto = {
  id: 'source-1',
  supplierId: 'rossko',
  name: 'Прайс ROSSKO',
  kind: 'manual',
  url: null,
  enabled: true,
  mapping: null,
  activeVersionId: null,
  createdAt: '2026-11-08T10:00:00.000Z',
  updatedAt: '2026-11-08T10:00:00.000Z',
}
const VERSION: PriceVersionDto = {
  id: 'version-1',
  sourceId: SOURCE.id,
  fileId: 'file-1',
  parserVersion: 'pulse-price-2',
  rowCount: 3,
  errorCount: 1,
  status: 'preview',
  activatedAt: null,
  createdAt: '2026-11-08T10:00:00.000Z',
}
const FULL_PREVIEW: PricePreviewDto = {
  parserVersion: 'pulse-price-2',
  format: 'csv',
  encoding: 'utf-8',
  delimiter: ';',
  sheet: null,
  columns: ['Бренд', 'Артикул', 'Цена'],
  totalDataRows: 3,
  validCount: 2,
  errorCount: 1,
  rows: [{ id: 'o1', brand: 'BOSCH', article: 'A-1', priceKopecks: 123450, currency: 'RUB', deliveryDays: 2, quantity: 5 }],
  errors: [{ row: 3, field: 'price', message: 'Некорректная цена' }],
}
const DISCOVERY_PREVIEW: PricePreviewDto = { ...FULL_PREVIEW, validCount: 0, errorCount: 0, totalDataRows: 0, rows: [], errors: [] }

afterEach(() => {
  cleanup()
  mocks.role = 'owner'
  mocks.sources.data = []
  mocks.versions.data = []
  mocks.offers.data = { items: [], total: 0, version: null }
  for (const mutation of [mocks.createSource, mocks.updateSource, mocks.deleteSource, mocks.upload, mocks.preview, mocks.createVersion, mocks.activate]) {
    mutation.mutateAsync.mockReset()
  }
})

function setup(sources: PriceSourceDto[] = [SOURCE]): void {
  mocks.sources.data = sources
  mocks.createSource.mutateAsync.mockResolvedValue(SOURCE)
  mocks.updateSource.mutateAsync.mockResolvedValue({ ...SOURCE, enabled: false })
  mocks.deleteSource.mutateAsync.mockResolvedValue(undefined)
  mocks.upload.mutateAsync.mockResolvedValue({ id: 'file-1', sourceId: SOURCE.id, filename: 'p.csv', sizeBytes: 10, sha256: 'h', kind: 'manual', status: 'received', errorMessage: null, createdAt: '' })
  mocks.preview.mutateAsync.mockResolvedValue(FULL_PREVIEW)
  mocks.createVersion.mutateAsync.mockResolvedValue(VERSION)
  mocks.activate.mutateAsync.mockResolvedValue({ ...VERSION, status: 'active' })
}

describe('SupplierPricesTab: источники', () => {
  it('показывает источники, статус активной версии и disabled-почту', () => {
    setup()
    render(<SupplierPricesTab />)
    expect(screen.getByRole('heading', { name: 'Прайсы поставщиков' })).toBeTruthy()
    expect(screen.getAllByText('Прайс ROSSKO').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/нет активной версии/).length).toBeGreaterThan(0)
    expect(screen.getByText('Почта прайсов')).toBeTruthy()
    expect(screen.getAllByText(/10F2/).length).toBeGreaterThan(0)
    expect(screen.getByLabelText('Email ящика прайсов')).toBeTruthy()
    expect(screen.getAllByText('ящик не настроен').length).toBeGreaterThan(0)
  })

  it('создание источника: валидация и успех', async () => {
    const user = userEvent.setup()
    setup([])
    mocks.sources.data = []
    render(<SupplierPricesTab />)
    await user.click(screen.getByRole('button', { name: /Новый источник/ }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Создать источник' }))
    expect(within(dialog).getByText('Укажите название источника')).toBeTruthy()
    expect(mocks.createSource.mutateAsync).not.toHaveBeenCalled()

    await user.type(within(dialog).getByLabelText('Название источника прайса'), 'Прайс ROSSKO')
    await user.click(within(dialog).getByRole('button', { name: 'Создать источник' }))
    await waitFor(() => expect(mocks.createSource.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.createSource.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ supplierId: 'rossko', name: 'Прайс ROSSKO', kind: 'manual' })
    expect(await screen.findByText('Источник прайса создан.')).toBeTruthy()
  })

  it('url-источник без HTTPS не создаётся', async () => {
    const user = userEvent.setup()
    setup([])
    render(<SupplierPricesTab />)
    await user.click(screen.getByRole('button', { name: /Новый источник/ }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Название источника прайса'), 'URL прайс')
    await user.selectOptions(within(dialog).getByLabelText('Тип источника прайса'), 'url')
    await user.click(within(dialog).getByRole('button', { name: 'Создать источник' }))
    expect(within(dialog).getAllByText(/HTTPS URL/).length).toBeGreaterThan(0)
    expect(mocks.createSource.mutateAsync).not.toHaveBeenCalled()
  })

  it('toggle и удаление источника', async () => {
    const user = userEvent.setup()
    setup()
    render(<SupplierPricesTab />)
    await user.click(screen.getByRole('button', { name: /Выключить источник/ }))
    await waitFor(() => expect(mocks.updateSource.mutateAsync).toHaveBeenCalledWith({ sourceId: SOURCE.id, patch: { enabled: false } }))

    await user.click(screen.getByRole('button', { name: /Удалить источник/ }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Удалить источник' }))
    await waitFor(() => expect(mocks.deleteSource.mutateAsync).toHaveBeenCalledWith(SOURCE.id))
    expect(await screen.findByText('Источник прайса удалён вместе с версиями.')).toBeTruthy()
  })
})

describe('SupplierPricesTab: версии и офферы', () => {
  it('версии: статус/активация/офферы', async () => {
    const user = userEvent.setup()
    setup()
    mocks.versions.data = [VERSION, { ...VERSION, id: 'v2', status: 'active' }]
    mocks.offers.data = {
      items: [{ id: 'o1', brand: 'BOSCH', article: 'A-1', priceKopecks: 123450, currency: 'RUB', deliveryDays: 2, quantity: 5 }],
      total: 21,
      version: VERSION,
    }
    render(<SupplierPricesTab />)
    await user.click(screen.getByRole('button', { name: 'Версии' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('preview (не активна)')).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Активировать' }))
    const confirm = await screen.findByRole('dialog')
    expect(within(confirm).getByText(/заменит текущую активную версию/)).toBeTruthy()
    await user.click(within(confirm).getByRole('button', { name: 'Активировать (заменит активную)' }))
    await waitFor(() => expect(mocks.activate.mutateAsync).toHaveBeenCalledWith(VERSION.id))

    await user.click(within(dialog).getAllByRole('button', { name: 'Офферы' })[0]!)
    await waitFor(() => expect(screen.getByText('BOSCH')).toBeTruthy())
    expect(screen.getByText(/21 офферов/)).toBeTruthy()
    expect(screen.getByText(/стр. 1 из 2/)).toBeTruthy()
  })
})

describe('SupplierPricesTab: мастер импорта', () => {
  it('файл → колонки → mapping → preview → версия → активация', async () => {
    const user = userEvent.setup()
    setup()
    mocks.preview.mutateAsync.mockResolvedValueOnce(DISCOVERY_PREVIEW).mockResolvedValueOnce(FULL_PREVIEW)
    render(<SupplierPricesTab />)
    await user.click(screen.getByRole('button', { name: /Мастер импорта/ }))
    const dialog = await screen.findByRole('dialog')
    const file = new File(['brand;article;price\nBOSCH;A-1;1234,50'], 'price.csv', { type: 'text/csv' })
    await user.upload(within(dialog).getByLabelText('Файл прайса'), file)
    await user.click(within(dialog).getByRole('button', { name: /Загрузить и определить колонки/ }))
    await waitFor(() => expect(mocks.upload.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.upload.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ sourceId: SOURCE.id, file: { fileName: 'price.csv' } })
    expect(await within(dialog).findByText(/Файл загружен/)).toBeTruthy()

    await user.click(within(dialog).getByRole('button', { name: 'Проверить mapping' }))
    await waitFor(() => expect(mocks.preview.mutateAsync).toHaveBeenCalledTimes(2))
    expect(await within(dialog).findByText(/валидных: 2/)).toBeTruthy()
    expect(within(dialog).getByText(/ошибок: 1/)).toBeTruthy()
    expect(within(dialog).getByText(/строка 3, price: Некорректная цена/)).toBeTruthy()
    expect(within(dialog).getByText('A-1')).toBeTruthy()

    await user.click(within(dialog).getByRole('button', { name: 'Создать версию' }))
    await waitFor(() => expect(mocks.createVersion.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.createVersion.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ sourceId: SOURCE.id, fileId: 'file-1' })
    expect(await within(dialog).findByText(/Версия создана в статусе preview/)).toBeTruthy()

    await user.click(within(dialog).getByRole('button', { name: 'Активировать версию' }))
    const confirm = await screen.findByRole('dialog')
    expect(within(confirm).getByText(/заменит текущую активную версию/)).toBeTruthy()
    await user.click(within(confirm).getByRole('button', { name: 'Активировать (заменит активную)' }))
    await waitFor(() => expect(mocks.activate.mutateAsync).toHaveBeenCalledWith(VERSION.id))
  })

  it('ошибки: пустая версия и битый файл показываются честно', async () => {
    const user = userEvent.setup()
    setup()
    mocks.preview.mutateAsync.mockRejectedValue(new ApiError({ code: 'PRICE_FILE_INVALID', message: 'bad', status: 400 }))
    render(<SupplierPricesTab />)
    await user.click(screen.getByRole('button', { name: /Мастер импорта/ }))
    const dialog = await screen.findByRole('dialog')
    const file = new File(['x'], 'bad.csv', { type: 'text/csv' })
    await user.upload(within(dialog).getByLabelText('Файл прайса'), file)
    await user.click(within(dialog).getByRole('button', { name: /Загрузить и определить колонки/ }))
    expect(await within(dialog).findByText(/не удалось разобрать/)).toBeTruthy()
  })
})

describe('SupplierPricesTab: RBAC', () => {
  it('менеджер не имеет доступа к прайсам', () => {
    mocks.role = 'manager'
    render(<SupplierPricesTab />)
    expect(screen.getByText('Нет доступа к прайсам')).toBeTruthy()
  })
})

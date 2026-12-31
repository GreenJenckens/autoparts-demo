import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { SupplierRouteDto } from '../../lib/supplier-routes-api'

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'manager',
  suppliers: [
    { id: 'rossko', title: 'РОССКО', status: 'ready', enabled: true, settings: {}, secretConfigured: false },
    { id: 'voskhod', title: 'Восход-Авто', status: 'blocked_external', enabled: true, settings: {}, secretConfigured: false },
  ],
  routes: {
    data: [] as SupplierRouteDto[],
    isPending: false,
    isFetching: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
  create: { mutateAsync: vi.fn(), isPending: false },
  patch: { mutateAsync: vi.fn(), isPending: false },
  copy: { mutateAsync: vi.fn(), isPending: false },
  archive: { mutateAsync: vi.fn(), isPending: false },
  remove: { mutateAsync: vi.fn(), isPending: false },
  bulk: { mutateAsync: vi.fn(), isPending: false },
}))

vi.mock('../../lib/session', () => ({
  useSession: () => ({ status: 'authenticated', user: { role: mocks.role } }),
}))
vi.mock('../catalog/queries', () => ({
  useSuppliersQuery: () => ({ data: mocks.suppliers, isPending: false, error: null }),
}))
vi.mock('./routes-queries', () => ({
  useSupplierRoutesQuery: () => mocks.routes,
  useCreateSupplierRouteMutation: () => mocks.create,
  usePatchSupplierRouteMutation: () => mocks.patch,
  useCopySupplierRouteMutation: () => mocks.copy,
  useArchiveSupplierRouteMutation: () => mocks.archive,
  useDeleteSupplierRouteMutation: () => mocks.remove,
  useBulkCreateSupplierRoutesMutation: () => mocks.bulk,
}))

import { SupplierRoutesTab } from './SupplierRoutesTab'

const ROUTE: SupplierRouteDto = {
  id: 'route-1',
  supplierId: 'rossko',
  code: 'FAST',
  name: 'РОССКО — быстрый',
  enabled: true,
  priority: 10,
  warehouseIds: ['msk'],
  filters: {
    brands: { include: ['BOSCH'], exclude: [] },
    articles: { include: [], exclude: [] },
    description: { include: [], exclude: ['б/у'] },
    purchasePrice: { from: 100000, to: 500000 },
    sourceMinHours: { from: 24, to: 96 },
  },
  color: '#2f7cf6',
  delivery: { mode: 'add', minHours: 24, maxHours: 48, text: '' },
  archivedAt: null,
  version: 3,
  createdAt: '2026-11-08T10:00:00.000Z',
  updatedAt: '2026-11-08T10:00:00.000Z',
}

afterEach(() => {
  cleanup()
  mocks.role = 'owner'
  mocks.routes.data = []
  mocks.routes.refetch.mockReset()
  for (const mutation of [mocks.create, mocks.patch, mocks.copy, mocks.archive, mocks.remove, mocks.bulk]) {
    mutation.mutateAsync.mockReset()
  }
})

function setup(routes: SupplierRouteDto[] = [ROUTE]): void {
  mocks.routes.data = routes
  mocks.create.mutateAsync.mockResolvedValue(ROUTE)
  mocks.patch.mutateAsync.mockResolvedValue({ ...ROUTE, version: 4 })
  mocks.copy.mutateAsync.mockResolvedValue({ ...ROUTE, id: 'copy-1' })
  mocks.archive.mutateAsync.mockResolvedValue({ ...ROUTE, archivedAt: '2026-11-08T11:00:00Z' })
  mocks.remove.mutateAsync.mockResolvedValue(undefined)
}

describe('SupplierRoutesTab: список и CRUD', () => {
  it('показывает маршрут: статус, приоритет, склады, фильтры, срок', () => {
    setup()
    render(<SupplierRoutesTab />)
    expect(screen.getByRole('heading', { name: 'Маршруты поставщиков' })).toBeTruthy()
    expect(screen.getByText('РОССКО — быстрый')).toBeTruthy()
    expect(screen.getByText('FAST')).toBeTruthy()
    expect(screen.getAllByText('включён').length).toBeGreaterThan(0)
    expect(screen.getByText(/priority 10/)).toBeTruthy()
    expect(screen.getByText(/Срок: \+24–48 ч/)).toBeTruthy()
    expect(screen.getByText(/Склады: msk/)).toBeTruthy()
    expect(screen.getByText('бренды +1')).toBeTruthy()
  })

  it('создание: валидация и успешный POST', async () => {
    const user = userEvent.setup()
    setup()
    render(<SupplierRoutesTab />)
    await user.click(screen.getByRole('button', { name: /Новый маршрут/ }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Создать маршрут' }))
    expect(within(dialog).getByText('Укажите название маршрута')).toBeTruthy()
    expect(mocks.create.mutateAsync).not.toHaveBeenCalled()

    await user.type(within(dialog).getByLabelText('Название маршрута'), 'Быстрый маршрут')
    await user.click(within(dialog).getByRole('button', { name: 'Создать маршрут' }))
    await waitFor(() => expect(mocks.create.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.create.mutateAsync.mock.calls[0]?.[0]).toMatchObject({
      name: 'Быстрый маршрут',
      enabled: true,
      priority: 0,
      delivery: { mode: 'supplier', minHours: null, maxHours: null, text: '' },
    })
    expect(await screen.findByText('Маршрут создан.')).toBeTruthy()
  })

  it('включение/выключение отправляет expectedVersion', async () => {
    const user = userEvent.setup()
    setup()
    render(<SupplierRoutesTab />)
    await user.click(screen.getByRole('button', { name: /Выключить маршрут/ }))
    await waitFor(() => expect(mocks.patch.mutateAsync).toHaveBeenCalledWith({ routeId: 'route-1', expectedVersion: 3, enabled: false }))
    expect(await screen.findByText('Маршрут выключен.')).toBeTruthy()
  })

  it('409 при редактировании: конфликт и «Обновить данные»', async () => {
    const user = userEvent.setup()
    setup()
    mocks.patch.mutateAsync.mockRejectedValue(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))
    render(<SupplierRoutesTab />)
    await user.click(screen.getByRole('button', { name: 'Изменить' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить изменения' }))
    expect(await within(dialog).findByText('Маршрут уже изменён')).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Обновить данные' }))
    expect(mocks.routes.refetch).toHaveBeenCalled()
  })

  it('копия и удаление', async () => {
    const user = userEvent.setup()
    setup()
    render(<SupplierRoutesTab />)
    await user.click(screen.getByRole('button', { name: 'Копия' }))
    const copyDialog = await screen.findByRole('dialog')
    await user.click(within(copyDialog).getByRole('button', { name: 'Создать копию' }))
    await waitFor(() =>
      expect(mocks.copy.mutateAsync).toHaveBeenCalledWith({ routeId: 'route-1', expectedVersion: 3, name: 'РОССКО — быстрый (копия)', code: undefined }),
    )

    await user.click(screen.getByRole('button', { name: /Удалить маршрут/ }))
    const deleteDialog = await screen.findByRole('dialog')
    await user.click(within(deleteDialog).getByRole('button', { name: 'Удалить навсегда' }))
    await waitFor(() => expect(mocks.remove.mutateAsync).toHaveBeenCalledWith('route-1'))
    expect(await screen.findByText('Маршрут удалён безвозвратно.')).toBeTruthy()
  })

  it('архив скрывает маршрут, «Показать архивные» показывает и восстанавливает', async () => {
    const user = userEvent.setup()
    setup([{ ...ROUTE, archivedAt: '2026-11-08T11:00:00.000Z' }])
    render(<SupplierRoutesTab />)
    expect(screen.queryByText('РОССКО — быстрый')).toBeNull()
    await user.click(screen.getByLabelText('Показать архивные маршруты'))
    expect(screen.getByText('РОССКО — быстрый')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /Восстановить маршрут/ }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Восстановить' }))
    await waitFor(() => expect(mocks.archive.mutateAsync).toHaveBeenCalledWith({ routeId: 'route-1', archived: false, expectedVersion: 3 }))
  })
})

describe('SupplierRoutesTab: импорт', () => {
  it('JSON-ошибка и частичный отчёт created/failed', async () => {
    const user = userEvent.setup()
    setup()
    mocks.bulk.mutateAsync.mockResolvedValue({
      created: 2,
      failed: [{ index: 1, error: 'Код маршрута уже используется этим поставщиком' }],
      routes: [],
    })
    render(<SupplierRoutesTab />)
    await user.click(screen.getByRole('button', { name: /Импорт \(до 100\)/ }))
    const dialog = await screen.findByRole('dialog')
    const textarea = within(dialog).getByLabelText('JSON маршрутов для импорта')
    await user.type(textarea, '{{')
    await user.click(within(dialog).getByRole('button', { name: 'Импортировать' }))
    expect(within(dialog).getByText(/Некорректный JSON/)).toBeTruthy()
    expect(mocks.bulk.mutateAsync).not.toHaveBeenCalled()

    fireEvent.change(textarea, { target: { value: JSON.stringify([{ name: 'A' }, { name: 'B' }]) } })
    await user.click(within(dialog).getByRole('button', { name: 'Импортировать' }))
    await waitFor(() => expect(mocks.bulk.mutateAsync).toHaveBeenCalledTimes(1))
    expect(within(dialog).getByText(/Создано: 2 · ошибок: 1/)).toBeTruthy()
    expect(within(dialog).getAllByText(/Код маршрута уже используется этим поставщиком/).length).toBeGreaterThan(0)
  })
})

describe('SupplierRoutesTab: RBAC и предпросмотр', () => {
  it('менеджеру вкладка недоступна', () => {
    mocks.role = 'manager'
    render(<SupplierRoutesTab />)
    expect(screen.getByText('Нет доступа к маршрутам')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Новый маршрут/ })).toBeNull()
  })

  it('предпросмотр отражает название/цвет/режим срока', async () => {
    const user = userEvent.setup()
    setup([])
    render(<SupplierRoutesTab />)
    await user.click(screen.getByRole('button', { name: /Новый маршрут/ }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Название маршрута'), 'Быстрый')
    await user.type(within(dialog).getByLabelText('Цвет маршрута'), '#2f7cf6')
    await user.selectOptions(within(dialog).getByLabelText('Режим срока'), 'add')
    await user.type(within(dialog).getByLabelText('Срок минимум часов'), '24')
    await user.type(within(dialog).getByLabelText('Срок максимум часов'), '48')
    expect(within(dialog).getByText('Быстрый')).toBeTruthy()
    expect(within(dialog).getByText('Срок: +24–48 ч')).toBeTruthy()
    expect(within(dialog).getByText(/реальные предложения и цены не меняются/)).toBeTruthy()
  })
})

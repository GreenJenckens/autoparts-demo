import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { AvitoCapabilitiesDto, AvitoFeedTokenStatusDto, AvitoGenerationDto, AvitoProfileDto } from '../../lib/avito-api'

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'manager',
  capabilities: {
    data: {
      storage: { ready: true, reason: null },
      scheduler: { ready: false, reason: '10G2 не реализован' },
      publicFeed: { ready: false, reason: 'нет AUTOPARTS_DEMO_AVITO_FEED_KEY' },
      contract: { verified: false, reason: 'Официальный контракт Авито не подтверждён; XML — черновик' },
      maxRows: 60_000,
    } as AvitoCapabilitiesDto,
    isPending: false, isFetching: false, error: null as unknown, refetch: vi.fn(),
  },
  profiles: { data: [] as AvitoProfileDto[], isPending: false, isFetching: false, error: null as unknown, refetch: vi.fn() },
  generations: { data: [] as AvitoGenerationDto[], isPending: false, isFetching: false, error: null as unknown, refetch: vi.fn() },
  feedToken: { data: { enabled: false, tokenVersion: null } as AvitoFeedTokenStatusDto, isPending: false, isFetching: false, error: null as unknown, refetch: vi.fn() },
  sources: { data: [{ id: 's1', supplierId: 'rossko', name: 'Прайс ROSSKO', kind: 'manual', url: null, enabled: true, mapping: null, activeVersionId: 'v1', createdAt: '', updatedAt: '' }], isPending: false, error: null },
  priceProfiles: { data: [{ id: 'pp1', name: 'Базовая цена', markupBp: 1450, fixedKopecks: 0, rounding: 'none', version: 2, isDefault: true, active: true }], isPending: false, error: null },
  createProfile: { mutateAsync: vi.fn(), isPending: false },
  updateProfile: { mutateAsync: vi.fn(), isPending: false },
  enableProfile: { mutateAsync: vi.fn(), isPending: false },
  copyProfile: { mutateAsync: vi.fn(), isPending: false },
  deleteProfile: { mutateAsync: vi.fn(), isPending: false },
  createGeneration: { mutateAsync: vi.fn(), isPending: false },
  activateGeneration: { mutateAsync: vi.fn(), isPending: false },
  feedTokenMutation: { mutateAsync: vi.fn(), isPending: false },
}))

vi.mock('../../lib/session', () => ({ useSession: () => ({ status: 'authenticated', user: { role: mocks.role } }) }))
vi.mock('../catalog/queries', () => ({ usePriceProfilesQuery: () => mocks.priceProfiles }))
vi.mock('../settings/prices-queries', () => ({ usePriceSourcesQuery: () => mocks.sources }))
vi.mock('./queries', () => ({
  useAvitoCapabilitiesQuery: () => mocks.capabilities,
  useAvitoProfilesQuery: () => mocks.profiles,
  useAvitoGenerationsQuery: () => mocks.generations,
  useAvitoFeedTokenQuery: () => mocks.feedToken,
  useCreateAvitoProfileMutation: () => mocks.createProfile,
  useUpdateAvitoProfileMutation: () => mocks.updateProfile,
  useEnableAvitoProfileMutation: () => mocks.enableProfile,
  useCopyAvitoProfileMutation: () => mocks.copyProfile,
  useDeleteAvitoProfileMutation: () => mocks.deleteProfile,
  useCreateAvitoGenerationMutation: () => mocks.createGeneration,
  useActivateAvitoGenerationMutation: () => mocks.activateGeneration,
  useChangeAvitoFeedTokenMutation: () => mocks.feedTokenMutation,
}))

import { AvitoPage } from './AvitoPage'

const PROFILE: AvitoProfileDto = {
  id: 'profile-1', name: 'Авито ads', format: 'ads', baseProfileId: null,
  definition: {
    priceProfileId: 'pp1', priceProfileVersion: 2,
    sources: [{ sourceId: 's1', warehouseIds: [] }],
    filters: { retailPriceMinKopecks: null, retailPriceMaxKopecks: null, brandsInclude: [], brandsExclude: [], minimumGuaranteedQuantity: null, maxSourceAgeHours: null },
    dedup: { mode: 'price_stock_delivery' },
    content: { category: 'Запчасти', goodsType: 'Автозапчасти', adType: 'Товар', condition: 'Новое', availability: 'В наличии', titleTemplate: '{brand} {article}', descriptionTemplate: '{brand} {article} {price}', managerName: '', contactPhone: '', address: 'Москва', ownStockConfirmed: false, photoSource: 'price', requirePhotos: false },
    maxDropPercent: 20,
  },
  version: 3, activeGenerationId: null, enabled: true, sourceIds: ['s1'],
  createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
}
const REPORT = {
  read: 10, eligible: 8, excluded: 2, invalid: 0, duplicates: 1, generated: 7,
  reasons: { brand_excluded: 2 }, issues: [{ rowId: 'r1', code: 'price_invalid', message: 'Некорректная цена' }],
  preview: [{ adId: 'a1', productKey: 'p1', price: '1234.00', title: 'BOSCH A-1', condition: 'Новое', availability: 'В наличии' }],
  diff: { added: 1, removed: 0, priceChanged: 2, previousCount: 6, dropPercent: 0 },
  guards: [] as Array<{ code: string; message: string }>,
  photoCounters: null,
}
const GENERATION = (overrides: Partial<AvitoGenerationDto> = {}): AvitoGenerationDto => ({
  id: 'gen-1', profileId: PROFILE.id, profileVersion: 3, format: 'ads', requestId: 'req-1', status: 'candidate',
  xmlSha256: 'a'.repeat(64), xmlSizeBytes: 2048, guards: [], report: REPORT, preview: REPORT.preview,
  failureMessage: null, createdAt: '2026-11-08T10:00:00Z', completedAt: '2026-11-08T10:01:00Z', activatedAt: null,
  ...overrides,
})

afterEach(() => {
  cleanup()
  mocks.role = 'owner'
  mocks.profiles.data = []
  mocks.generations.data = []
  mocks.feedToken.data = { enabled: false, tokenVersion: null }
  for (const mutation of [mocks.createProfile, mocks.updateProfile, mocks.enableProfile, mocks.copyProfile, mocks.deleteProfile, mocks.createGeneration, mocks.activateGeneration, mocks.feedTokenMutation]) mutation.mutateAsync.mockReset()
})

function setup(profiles: AvitoProfileDto[] = [PROFILE]): void {
  mocks.profiles.data = profiles
  mocks.createProfile.mutateAsync.mockResolvedValue({ ...PROFILE, id: 'new-profile' })
  mocks.updateProfile.mutateAsync.mockResolvedValue({ ...PROFILE, version: 4 })
  mocks.enableProfile.mutateAsync.mockResolvedValue({ ...PROFILE, enabled: false, version: 4 })
  mocks.copyProfile.mutateAsync.mockResolvedValue({ ...PROFILE, id: 'copy-1', name: 'Копия' })
  mocks.deleteProfile.mutateAsync.mockResolvedValue(undefined)
  mocks.createGeneration.mutateAsync.mockResolvedValue(GENERATION())
  mocks.feedTokenMutation.mutateAsync.mockResolvedValue({ version: 4, action: 'create', feedTokenVersion: 1, enabled: true, url: `https://feed.example/${'a'.repeat(64)}/feed.xml` })
  mocks.activateGeneration.mutateAsync.mockResolvedValue({ ...PROFILE, activeGenerationId: 'gen-1' })
  mocks.feedTokenMutation.mutateAsync.mockResolvedValue({ version: 4, action: 'create', feedTokenVersion: 1, enabled: true, url: `https://feed.example/${'a'.repeat(64)}/feed.xml` })
}

describe('AvitoPage: capabilities/empty/RBAC', () => {
  it('баннер honest-ограничений и пустое состояние профилей', () => {
    setup([])
    render(<AvitoPage />)
    expect(screen.getByRole('heading', { name: 'Авито' })).toBeTruthy()
    expect(screen.getByText('Контракт не подтверждён')).toBeTruthy()
    expect(screen.getByText('Планировщик: недоступен')).toBeTruthy()
    expect(screen.getByText('Хранилище: готово')).toBeTruthy()
    expect(screen.getByText('Публичная лента: недоступна')).toBeTruthy()
    expect(screen.getByText(/Лимит строк:\s*60\s*000/u)).toBeTruthy()
    expect(screen.queryByText(/contract\.verified=false/)).toBeNull()
    expect(screen.queryByText(/10G2/)).toBeNull()
    expect(screen.queryByText(/AUTOPARTS_DEMO_AVITO_FEED_KEY/)).toBeNull()
    expect(screen.getByText(/Профилей Авито нет/)).toBeTruthy()
    expect(screen.getByText(/XML — совместимый с образцом черновик/)).toBeTruthy()
  })

  it('manager видит 403-экран без профилей', () => {
    mocks.role = 'manager'
    setup()
    render(<AvitoPage />)
    expect(screen.getByText('Раздел доступен только владельцу')).toBeTruthy()
    expect(screen.queryByText('Авито ads')).toBeNull()
    expect(screen.queryByText(/manager\/accountant/)).toBeNull()
    expect(screen.getByText(/сотрудники с другими ролями получают отказ \(403\)/)).toBeTruthy()
  })
})

describe('AvitoPage: профили', () => {
  it('создание: валидация и успешный POST с definition', async () => {
    const user = userEvent.setup()
    setup([])
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: /Новый профиль/ }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Создать профиль' }))
    expect(within(dialog).getByText('Укажите название профиля')).toBeTruthy()
    expect(within(dialog).getByText(/Выберите от 1 до 20 источников/)).toBeTruthy()

    await user.type(within(dialog).getByLabelText('Название профиля Авито'), 'Новый Авито')
    await user.click(within(dialog).getByLabelText('Источник Прайс ROSSKO'))
    await user.click(within(dialog).getByRole('button', { name: 'Создать профиль' }))
    await waitFor(() => expect(mocks.createProfile.mutateAsync).toHaveBeenCalledTimes(1))
    const payload = mocks.createProfile.mutateAsync.mock.calls[0]?.[0] as { requestId: string; draft: Record<string, unknown> }
    expect(payload.requestId).toMatch(/^[0-9a-f-]{36}$/u)
    expect(payload.draft).toMatchObject({ name: 'Новый Авито', format: 'ads' })
    expect((payload.draft['definition'] as Record<string, unknown>)['sources']).toEqual([{ sourceId: 's1', warehouseIds: [] }])
    expect(await screen.findByText(/Профиль создан/)).toBeTruthy()
  })

  it('включение/выключение с version и копия/удаление', async () => {
    const user = userEvent.setup()
    setup()
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: /Выключить профиль/ }))
    await waitFor(() => expect(mocks.enableProfile.mutateAsync).toHaveBeenCalledWith({ profileId: 'profile-1', version: 3, enabled: false }))

    await user.click(screen.getByRole('button', { name: /Копировать профиль/ }))
    const copyDialog = await screen.findByRole('dialog')
    await user.click(within(copyDialog).getByRole('button', { name: 'Создать копию' }))
    await waitFor(() => expect(mocks.copyProfile.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.copyProfile.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ profileId: 'profile-1', name: 'Авито ads (копия)' })

    await user.click(screen.getByRole('button', { name: /Удалить профиль/ }))
    const deleteDialog = await screen.findByRole('dialog')
    await user.click(within(deleteDialog).getByRole('button', { name: 'Удалить профиль' }))
    await waitFor(() => expect(mocks.deleteProfile.mutateAsync).toHaveBeenCalledWith('profile-1'))
  })

  it('ошибка 403/409 показывается честно', async () => {
    const user = userEvent.setup()
    setup()
    mocks.enableProfile.mutateAsync.mockRejectedValue(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: /Выключить профиль/ }))
    expect(await screen.findByText(/Профиль уже изменён/)).toBeTruthy()
  })
})

describe('AvitoPage: генерации и feed', () => {
  it('отчёт/guards: активация disabled с причиной', () => {
    setup()
    mocks.generations.data = [GENERATION({ guards: [{ code: 'address_missing', message: 'Не задан адрес' }] })]
    render(<AvitoPage />)
    expect(screen.getByText('в XML: 7')).toBeTruthy()
    expect(screen.getByText('Активация запрещена')).toBeTruthy()
    expect(screen.getByText('Не задан адрес')).toBeTruthy()
    expect(screen.queryByText(/address_missing/)).toBeNull()
    expect(screen.queryByText(/Guards:/)).toBeNull()
    const activate = screen.getByRole('button', { name: 'Активировать' }) as HTMLButtonElement
    expect(activate.disabled).toBe(true)
    expect(screen.getByText(/Активация заблокирована запретами \(1\)/)).toBeTruthy()
  })

  it('разрешённая активация через подтверждение', async () => {
    const user = userEvent.setup()
    setup()
    mocks.generations.data = [GENERATION()]
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Активировать' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Активировать (заменит активную)' }))
    await waitFor(() => expect(mocks.activateGeneration.mutateAsync).toHaveBeenCalledWith({ profileId: 'profile-1', generationId: 'gen-1' }))
  })

  it('generation create: report/diff/notice и stale-ошибка', async () => {
    const user = userEvent.setup()
    setup()
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: /Сформировать/ }))
    await waitFor(() => expect(mocks.createGeneration.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.createGeneration.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ profileId: 'profile-1', version: 3 })
    expect(await screen.findByText(/Кандидат сформирован/)).toBeTruthy()

    mocks.createGeneration.mutateAsync.mockRejectedValue(new ApiError({ code: 'GENERATION_STALE', message: 'x', status: 409 }))
    await user.click(screen.getByRole('button', { name: /Сформировать/ }))
    expect(await screen.findByText(/Генерация устарела/)).toBeTruthy()
  })

  it('feed create: URL один раз; disable с подтверждением', async () => {
    const user = userEvent.setup()
    setup([{ ...PROFILE, activeGenerationId: 'gen-1' }])
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Создать ссылку' }))
    await waitFor(() => expect(mocks.feedTokenMutation.mutateAsync).toHaveBeenCalledWith({ profileId: 'profile-1', version: 3, action: 'create' }))
    expect((await screen.findAllByText(/Ссылка показана один раз/)).length).toBeGreaterThan(0)
    expect(screen.queryByText(/URL показан/)).toBeNull()
    expect((screen.getByLabelText('Ссылка автозагрузки Авито') as HTMLInputElement).value).toContain('https://feed.example/')

    cleanup()
    mocks.feedToken.data = { enabled: true, tokenVersion: 1, permanent: false, url: 'https://feed.example/active.xml' }
    setup([{ ...PROFILE, activeGenerationId: 'gen-1' }])
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Отключить' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Отключить токен' }))
    await waitFor(() => expect(mocks.feedTokenMutation.mutateAsync).toHaveBeenCalledWith({ profileId: 'profile-1', version: 3, action: 'disable' }))
  })

  it('feed 503 PUBLIC_FEED_NOT_CONFIGURED объясняется', async () => {
    const user = userEvent.setup()
    setup([{ ...PROFILE, activeGenerationId: 'gen-1' }])
    mocks.feedTokenMutation.mutateAsync.mockRejectedValue(new ApiError({ code: 'PUBLIC_FEED_NOT_CONFIGURED', message: 'x', status: 503 }))
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Создать ссылку' }))
    expect(await screen.findByText(/Публичная ссылка автозагрузки не настроена/)).toBeTruthy()
  })
})

describe('AvitoPage: фото 10I', () => {
  it('library без прав/requirePhotos не сохраняется; с правами уходит в definition', async () => {
    const user = userEvent.setup()
    setup()
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: /Изменить профиль/ }))
    const dialog = await screen.findByRole('dialog')
    await user.selectOptions(within(dialog).getByLabelText('Источник фото профиля Авито'), 'library')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(within(dialog).getByText(/Для фото из библиотеки включите «Требовать фото»/)).toBeTruthy()
    expect(within(dialog).getByText(/Подтвердите «права на фото подтверждены владельцем»/)).toBeTruthy()
    expect(mocks.updateProfile.mutateAsync).not.toHaveBeenCalled()

    await user.click(within(dialog).getByLabelText('Требовать фото для фото-библиотеки'))
    await user.click(within(dialog).getByLabelText('Права на фото подтверждены владельцем'))
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(mocks.updateProfile.mutateAsync).toHaveBeenCalledTimes(1))
    const payload = mocks.updateProfile.mutateAsync.mock.calls[0]?.[0] as { draft: { definition: { content: Record<string, unknown> } } }
    expect(payload.draft.definition.content).toMatchObject({ photoSource: 'library', requirePhotos: true, photoRightsConfirmed: true })
  })

  it('report photo counters показываются, если backend 10I2 их отдал', () => {
    setup()
    mocks.generations.data = [GENERATION({ report: { ...REPORT, photoCounters: { withPhotos: 4, photoMissing: 2, photoAmbiguous: 1, photoServerError: 0 } } })]
    render(<AvitoPage />)
    expect(screen.getByText('С фото: 4')).toBeTruthy()
    expect(screen.getByText('Без фото: 2')).toBeTruthy()
    expect(screen.getByText('Неоднозначные фото: 1')).toBeTruthy()
    expect(screen.getByText('Ошибка фотосервера: 0')).toBeTruthy()
    const text = document.body.textContent ?? ''
    for (const raw of ['withPhotos', 'photoMissing', 'photoAmbiguous', 'photoServerError']) {
      expect(text).not.toContain(raw)
    }
  })
})

describe('AvitoPage: постоянная ссылка автозагрузки (task-118)', () => {
  it('stock: постоянная ссылка, раз в сутки, без ротации и копирование', async () => {
    const user = userEvent.setup()
    const stock = { ...PROFILE, format: 'stock' as const, baseProfileId: 'ads-base' }
    setup([stock])
    mocks.feedToken.data = {
      enabled: true,
      tokenVersion: 2,
      permanent: true,
      url: `https://feed.example/${'b'.repeat(64)}/feed.xml`,
    }
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    render(<AvitoPage />)
    expect(screen.getByText('Постоянная')).toBeTruthy()
    expect(screen.getByText(/Обновляется автоматически раз в сутки \(03:00 МСК\)/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Перевыпустить ссылку/ })).toBeNull()
    expect((screen.getByLabelText('Ссылка автозагрузки Авито') as HTMLInputElement).value).toContain('https://feed.example/')
    await user.click(screen.getByRole('button', { name: 'Копировать' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('Скопировано')).toBeTruthy()
  })

  it('ads: перевыпуск только после подтверждения, url=null — предложение создать', async () => {
    const user = userEvent.setup()
    setup([PROFILE])
    mocks.feedToken.data = { enabled: true, tokenVersion: 1, permanent: false, url: null }
    render(<AvitoPage />)
    expect(screen.getByText(/Ссылка недоступна: пересоздайте токен/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Создать ссылку' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Перевыпустить ссылку/ })).toBeNull()

    cleanup()
    setup([PROFILE])
    mocks.feedToken.data = { enabled: true, tokenVersion: 1, permanent: false, url: 'https://feed.example/old.xml' }
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: /Перевыпустить ссылку/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/старая ссылка сразу перестанет работать/i)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Перевыпустить' }))
    await waitFor(() => expect(mocks.feedTokenMutation.mutateAsync).toHaveBeenCalledWith({ profileId: 'profile-1', version: 3, action: 'rotate' }))
  })

  it('старый API без url/permanent: «ссылка появится после обновления сервера», без фейка', () => {
    setup([PROFILE])
    mocks.feedToken.data = { enabled: false, tokenVersion: null }
    render(<AvitoPage />)
    expect(screen.getByPlaceholderText('Ссылка появится после обновления сервера')).toBeTruthy()
    expect(screen.getByText(/Сервер ещё не отдаёт постоянную ссылку/)).toBeTruthy()
  })
})

describe('AvitoPage: минимальная цена и ценовой профиль (task-127)', () => {
  it('показывает maxRows 60000 и наценку выбранного профиля 14,5 %', async () => {
    setup()
    render(<AvitoPage />)
    expect(screen.getByText(/Лимит строк:\s*60\s*000/u)).toBeTruthy()
    expect(screen.getByText(/до 60\s*000 строк в одной генерации/u)).toBeTruthy()
    expect(screen.queryByText(/maxRows/)).toBeNull()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Изменить профиль Авито ads' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Выбран: Базовая цена · наценка 14,5 % · версия 2/)).toBeTruthy()
    // Поля профиля — по-русски; английские технические имена не показываются.
    for (const label of [
      'Состояние',
      'Наличие',
      'Тип товара',
      'Тип объявления',
      'Максимальное снижение объявлений, % (0–100)',
      'Бренды для выгрузки (по одному в строке)',
      'Бренды-исключения (приоритетнее списка для выгрузки)',
      'Версия ценового профиля',
    ]) {
      expect(within(dialog).getByText(label)).toBeTruthy()
    }
    for (const raw of ['Condition', 'Availability', 'GoodsType', 'AdType', 'expectedVersion', 'maxDropPercent', 'include', 'exclude']) {
      expect(within(dialog).queryByText(new RegExp(raw))).toBeNull()
      expect(within(dialog).queryByLabelText(new RegExp(raw))).toBeNull()
    }
    expect(within(dialog).getByRole('option', { name: 'Объявления' })).toBeTruthy()
    expect(within(dialog).getByRole('option', { name: 'Остатки' })).toBeTruthy()
  })

  it('минимальная цена в рублях сохраняется в копейках; пусто — без минимума', async () => {
    const user = userEvent.setup()
    setup()
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Изменить профиль Авито ads' }))
    const dialog = await screen.findByRole('dialog')
    const minPrice = within(dialog).getByLabelText('Минимальная цена объявления, ₽')
    await user.clear(minPrice)
    await user.type(minPrice, '1 500,50')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(mocks.updateProfile.mutateAsync).toHaveBeenCalledTimes(1))
    const patch = mocks.updateProfile.mutateAsync.mock.calls[0]?.[0] as { draft: { definition: { filters: Record<string, unknown> } } }
    expect(patch.draft.definition.filters['retailPriceMinKopecks']).toBe(150050)
  })

  it('старый API без новых полей не рисует фейковую наценку/лимит', async () => {
    setup()
    mocks.capabilities.data = { ...mocks.capabilities.data, maxRows: 0 }
    mocks.priceProfiles.data = []
    render(<AvitoPage />)
    expect(screen.queryByText(/до 0 строк/)).toBeNull()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Изменить профиль Авито ads' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByText(/наценка 14,5/)).toBeNull()
  })
})

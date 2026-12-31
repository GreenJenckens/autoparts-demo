import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type {
  AvitoCapabilitiesDto,
  AvitoFeedTokenStatusDto,
  AvitoGenerationDto,
  AvitoProfileDto,
} from '../../lib/avito-api'

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'manager',
  capabilities: {
    data: undefined as AvitoCapabilitiesDto | undefined,
    isPending: false,
    isFetching: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
  profiles: {
    data: undefined as AvitoProfileDto[] | undefined,
    isPending: false,
    isFetching: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
  generations: {
    data: undefined as AvitoGenerationDto[] | undefined,
    isPending: false,
    isFetching: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
  feedToken: {
    data: { enabled: false, tokenVersion: null } as AvitoFeedTokenStatusDto | undefined,
    isPending: false,
    isFetching: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
  mutations: {
    createProfile: { mutateAsync: vi.fn(), isPending: false },
    updateProfile: { mutateAsync: vi.fn(), isPending: false },
    enableProfile: { mutateAsync: vi.fn(), isPending: false },
    copyProfile: { mutateAsync: vi.fn(), isPending: false },
    deleteProfile: { mutateAsync: vi.fn(), isPending: false },
    createGeneration: { mutateAsync: vi.fn(), isPending: false },
    activateGeneration: { mutateAsync: vi.fn(), isPending: false },
    changeFeedToken: { mutateAsync: vi.fn(), isPending: false },
  },
}))

vi.mock('../../lib/session', () => ({ useSession: () => ({ status: 'authenticated', user: { role: mocks.role } }) }))
vi.mock('../catalog/queries', () => ({ usePriceProfilesQuery: () => ({ data: [], isPending: false, error: null }) }))
vi.mock('../settings/prices-queries', () => ({ usePriceSourcesQuery: () => ({ data: [], isPending: false, error: null }) }))
vi.mock('./queries', () => ({
  useAvitoCapabilitiesQuery: () => mocks.capabilities,
  useAvitoProfilesQuery: () => mocks.profiles,
  useAvitoGenerationsQuery: () => mocks.generations,
  useAvitoFeedTokenQuery: () => mocks.feedToken,
  useCreateAvitoProfileMutation: () => mocks.mutations.createProfile,
  useUpdateAvitoProfileMutation: () => mocks.mutations.updateProfile,
  useEnableAvitoProfileMutation: () => mocks.mutations.enableProfile,
  useCopyAvitoProfileMutation: () => mocks.mutations.copyProfile,
  useDeleteAvitoProfileMutation: () => mocks.mutations.deleteProfile,
  useCreateAvitoGenerationMutation: () => mocks.mutations.createGeneration,
  useActivateAvitoGenerationMutation: () => mocks.mutations.activateGeneration,
  useChangeAvitoFeedTokenMutation: () => mocks.mutations.changeFeedToken,
}))

import { AvitoPage } from './AvitoPage'

const CAPABILITIES: AvitoCapabilitiesDto = {
  storage: { ready: true, reason: null },
  scheduler: { ready: false, reason: '10G2 не реализован' },
  publicFeed: { ready: true, reason: null },
  contract: { verified: false, reason: 'Официальный контракт Авито не подтверждён; XML — черновик' },
  maxRows: 60_000,
}

const PROFILE: AvitoProfileDto = {
  id: 'profile-1',
  name: 'Витрина Примероград',
  format: 'ads',
  baseProfileId: null,
  definition: {
    priceProfileId: 'pp1',
    priceProfileVersion: 2,
    sources: [{ sourceId: 's1', warehouseIds: [] }],
    filters: { retailPriceMinKopecks: null, retailPriceMaxKopecks: null, brandsInclude: [], brandsExclude: [], minimumGuaranteedQuantity: null, maxSourceAgeHours: null },
    dedup: { mode: 'price_stock_delivery' },
    content: {
      category: 'Запчасти',
      goodsType: 'Автозапчасти',
      adType: 'Товар',
      condition: 'Новое',
      availability: 'В наличии',
      titleTemplate: '{brand} {article}',
      descriptionTemplate: '{brand} {article} {price}',
      managerName: '',
      contactPhone: '',
      address: 'Примероград',
      ownStockConfirmed: false,
      photoSource: 'price',
      requirePhotos: false,
    },
    maxDropPercent: 20,
  },
  version: 7,
  activeGenerationId: 'gen-012',
  enabled: true,
  sourceIds: ['s1'],
  createdAt: '2026-12-10T08:00:00Z',
  updatedAt: '2026-12-15T10:15:00Z',
}

const GENERATION: AvitoGenerationDto = {
  id: 'gen-012',
  profileId: PROFILE.id,
  profileVersion: 7,
  format: 'ads',
  requestId: 'req-012',
  status: 'candidate',
  xmlSha256: 'a'.repeat(64),
  xmlSizeBytes: 48_120,
  guards: [],
  report: {
    read: 82,
    eligible: 24,
    excluded: 56,
    invalid: 2,
    duplicates: 3,
    generated: 21,
    reasons: { brand_excluded: 5 },
    issues: [],
    preview: [{ adId: 'PA-001', productKey: 'p1', price: '6490.00', title: 'Колодки тормозные', condition: 'Новое', availability: 'В наличии' }],
    diff: { added: 21, removed: 0, priceChanged: 3, previousCount: 0, dropPercent: 0 },
    guards: [],
    photoCounters: { withPhotos: 21, photoMissing: 3, photoAmbiguous: 0, photoServerError: 0 },
  },
  preview: [],
  failureMessage: null,
  createdAt: '2026-12-15T10:15:00Z',
  completedAt: '2026-12-15T10:16:00Z',
  activatedAt: null,
}

function resetMocks(): void {
  mocks.role = 'owner'
  mocks.capabilities.data = CAPABILITIES
  mocks.capabilities.isPending = false
  mocks.capabilities.isFetching = false
  mocks.capabilities.error = null
  mocks.profiles.data = [PROFILE]
  mocks.profiles.isPending = false
  mocks.profiles.isFetching = false
  mocks.profiles.error = null
  mocks.generations.data = [GENERATION]
  mocks.generations.isPending = false
  mocks.generations.isFetching = false
  mocks.generations.error = null
  mocks.feedToken.data = { enabled: true, tokenVersion: 2, permanent: false, url: 'https://feed.example/active.xml' }
  mocks.feedToken.isPending = false
  mocks.feedToken.isFetching = false
  mocks.feedToken.error = null
  mocks.capabilities.refetch.mockReset()
  mocks.profiles.refetch.mockReset()
  mocks.generations.refetch.mockReset()
  mocks.feedToken.refetch.mockReset()
  for (const mutation of Object.values(mocks.mutations)) {
    mutation.mutateAsync.mockReset()
    mutation.isPending = false
  }
  mocks.mutations.createProfile.mutateAsync.mockResolvedValue({ ...PROFILE, id: 'profile-new', name: 'Новый профиль' })
  mocks.mutations.updateProfile.mutateAsync.mockResolvedValue({ ...PROFILE, version: 8 })
  mocks.mutations.enableProfile.mutateAsync.mockResolvedValue({ ...PROFILE, enabled: false })
  mocks.mutations.copyProfile.mutateAsync.mockResolvedValue({ ...PROFILE, id: 'profile-copy', name: 'Копия' })
  mocks.mutations.deleteProfile.mutateAsync.mockResolvedValue(undefined)
  mocks.mutations.createGeneration.mutateAsync.mockResolvedValue(GENERATION)
  mocks.mutations.activateGeneration.mutateAsync.mockResolvedValue({ ...PROFILE, activeGenerationId: GENERATION.id })
  mocks.mutations.changeFeedToken.mutateAsync.mockResolvedValue({
    version: 2,
    action: 'create',
    feedTokenVersion: 1,
    enabled: true,
    url: `https://feed.example/${'a'.repeat(64)}/feed.xml`,
  })
}

afterEach(() => {
  cleanup()
  resetMocks()
})

describe('AvitoPage v2: загрузка, ошибки и повторы', () => {
  it('loading: скелеты и честный статус «загружаем», без выдуманных нулей', () => {
    resetMocks()
    mocks.capabilities.data = undefined
    mocks.capabilities.isPending = true
    mocks.capabilities.isFetching = true
    mocks.profiles.data = undefined
    mocks.profiles.isPending = true
    mocks.profiles.isFetching = true
    mocks.generations.data = undefined
    mocks.feedToken.data = undefined
    render(<AvitoPage />)

    expect(screen.getByRole('heading', { name: 'Авито' })).toBeTruthy()
    expect(screen.getByText('Загружаем возможности выгрузки на Авито…')).toBeTruthy()
    expect(screen.getByText('Загружаем профили…')).toBeTruthy()
    expect(screen.getByText('Только XML-черновик: публикация не выполняется')).toBeTruthy()
    expect(screen.queryByText('Профилей Авито нет')).toBeNull()

    const profilesCell = document.querySelector('[data-cell="profiles"]') as HTMLElement
    expect(profilesCell.querySelector('.av2-board__skel')).toBeTruthy()
    expect(profilesCell.querySelector('.av2-board__value')?.textContent).toBe('')
  })

  it('ошибка возможностей API: error-state и «Повторить» вызывает refetch', async () => {
    resetMocks()
    mocks.capabilities.data = undefined
    mocks.capabilities.error = new ApiError({ code: 'UNAVAILABLE', message: 'QA: capabilities недоступны', status: 503 })
    const user = userEvent.setup()
    render(<AvitoPage />)
    expect(screen.getByText('Возможности не загружены')).toBeTruthy()
    expect(screen.getByText(/Сервис временно недоступен \(503\): QA: capabilities недоступны/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(mocks.capabilities.refetch).toHaveBeenCalledTimes(1)
  })

  it('ошибка профилей: error-state и «Повторить» вызывает refetch, табло показывает «—»', async () => {
    resetMocks()
    mocks.profiles.data = undefined
    mocks.profiles.error = new ApiError({ code: 'UNAVAILABLE', message: 'QA: профили недоступны', status: 503 })
    const user = userEvent.setup()
    render(<AvitoPage />)
    expect(screen.getByText('Профили не загружены')).toBeTruthy()
    expect(screen.getByText(/Сервис временно недоступен \(503\): QA: профили недоступны/)).toBeTruthy()
    const cell = document.querySelector('[data-cell="profiles"]') as HTMLElement
    expect(cell.querySelector('.av2-board__value')?.textContent).toBe('—')
    expect(within(cell).getByText('профили недоступны')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(mocks.profiles.refetch).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Профилей Авито нет')).toBeNull()
  })

  it('ошибка генераций: error-state, retry и «—» в табло вместо нуля', async () => {
    resetMocks()
    mocks.generations.data = undefined
    mocks.generations.error = new ApiError({ code: 'UNAVAILABLE', message: 'QA: генерации недоступны', status: 503 })
    const user = userEvent.setup()
    render(<AvitoPage />)
    expect(screen.getByText('Генерации не загружены')).toBeTruthy()
    expect(screen.getByText(/Сервис временно недоступен \(503\): QA: генерации недоступны/)).toBeTruthy()
    const cell = document.querySelector('[data-cell="generations"]') as HTMLElement
    expect(cell.querySelector('.av2-board__value')?.textContent).toBe('—')
    expect(within(cell).getByText('генерации недоступны')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(mocks.generations.refetch).toHaveBeenCalledTimes(1)
  })

  it('ошибка ссылки автозагрузки: error-state и retry', async () => {
    resetMocks()
    mocks.feedToken.data = undefined
    mocks.feedToken.error = new ApiError({ code: 'UNAVAILABLE', message: 'QA: ссылка недоступна', status: 503 })
    const user = userEvent.setup()
    render(<AvitoPage />)
    expect(screen.getByText('Ссылка не загружена')).toBeTruthy()
    expect(screen.getByText(/Сервис временно недоступен \(503\): QA: ссылка недоступна/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(mocks.feedToken.refetch).toHaveBeenCalledTimes(1)
  })
})

describe('AvitoPage v2: реальные счётчики, черновик и диалог активации', () => {
  it('hero/табло/отчёт показывают реальные данные DTO по-русски и честный статус черновика', () => {
    resetMocks()
    render(<AvitoPage />)
    expect(screen.getByText('профилей 1 · включено 1 · активный XML 1')).toBeTruthy()
    expect(screen.getByText('Только XML-черновик: публикация не выполняется')).toBeTruthy()
    expect(screen.getByText(/Публикация и модерация объявлений на Авито/)).toBeTruthy()
    expect(screen.getByText('Контракт не подтверждён')).toBeTruthy()
    expect(screen.getByText('Планировщик: недоступен')).toBeTruthy()
    expect(screen.getByText('Хранилище: готово')).toBeTruthy()
    expect(screen.getByText('Публичная лента: готова')).toBeTruthy()
    expect(screen.getByText(/Лимит строк:\s*60\s*000/u)).toBeTruthy()
    expect(screen.getAllByText('Объявления').length).toBeGreaterThan(0)
    expect(screen.getByText('Активен (XML)')).toBeTruthy()
    expect(screen.getByText('версия 7')).toBeTruthy()

    const xmlCell = document.querySelector('[data-cell="xml"]') as HTMLElement
    expect(xmlCell.querySelector('.av2-board__value')?.textContent).toBe('21')
    expect(within(xmlCell).getByText('выбранная генерация · запретов 0 · с фото 21')).toBeTruthy()

    expect(screen.getByText('в XML: 21')).toBeTruthy()
    expect(screen.getByText('С фото: 21')).toBeTruthy()
    expect(screen.getByText('Без фото: 3')).toBeTruthy()
    expect(screen.getByText('Неоднозначные фото: 0')).toBeTruthy()
    expect(screen.getByText('Ошибка фотосервера: 0')).toBeTruthy()
    expect(screen.getByText('добавлено 21 · удалено 0 · цена изменилась 3 · было 0 · снижение 0%')).toBeTruthy()
    expect(screen.queryByText(/Активация заблокирована/)).toBeNull()

    // Предпросмотр: русские заголовки и подписи, значения DTO не подменяются.
    for (const header of ['ID объявления', 'Заголовок', 'Цена', 'Состояние', 'Наличие']) {
      expect(screen.getByRole('columnheader', { name: header })).toBeTruthy()
    }
    const table = screen.getByRole('table')
    expect(within(table).getByText('Колодки тормозные')).toBeTruthy()
    expect(within(table).getByText('Новое')).toBeTruthy()
    expect(within(table).getByText('В наличии')).toBeTruthy()

    // Сырые английские технические поля и коды не должны попадать в видимый текст.
    const visibleText = document.body.textContent ?? ''
    for (const raw of [
      'withPhotos',
      'photoMissing',
      'photoAmbiguous',
      'photoServerError',
      'Condition',
      'Availability',
      'contract.verified',
      'scheduler:',
      'storage:',
      'publicFeed:',
      'maxRows',
      'active XML',
      'guards',
      'profile v',
      'sha256',
    ]) {
      expect(visibleText).not.toContain(raw)
    }
    // Публикация не заявляется: есть явное предупреждение и заблокированного успеха нет.
    expect(screen.getByText('Что не выполняется')).toBeTruthy()
  })

  it('подтверждение активации — модалка v2 с честным «не публикация»', async () => {
    resetMocks()
    const user = userEvent.setup()
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Активировать' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: 'Активировать генерацию?' })).toBeTruthy()
    expect(within(dialog).getByText(/Это активация XML-версии, а не публикация на Авито/)).toBeTruthy()
    expect(within(dialog).getByText(/^Кандидат от /)).toBeTruthy()
    expect(within(dialog).getByText('Запретов активации: 0 · объявлений: 21')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Активировать (заменит активную)' })).toBeTruthy()
  })
})

describe('AvitoPage v2: ошибки модалочных действий видны внутри активного диалога', () => {
  it('копия: ошибка в role=alert внутри модалки, не в page-баннере; повтор и закрытие её очищают', async () => {
    resetMocks()
    mocks.mutations.copyProfile.mutateAsync.mockRejectedValueOnce(
      new ApiError({ code: 'CONFLICT', message: 'Имя занято', status: 409 }),
    )
    const user = userEvent.setup()
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Копировать профиль Витрина Примероград' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Создать копию' }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toContain('Конфликт: имя профиля занято')
    expect(within(dialog).getByText('Действие не выполнено')).toBeTruthy()
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(document.querySelector('.av2-notice--danger')).toBeNull()

    // Повторная попытка очищает ошибку сразу, не дожидаясь ответа сервера.
    mocks.mutations.copyProfile.mutateAsync.mockImplementationOnce(() => new Promise<AvitoProfileDto>(() => {}))
    await user.click(within(dialog).getByRole('button', { name: 'Создать копию' }))
    await waitFor(() => expect(within(dialog).queryByRole('alert')).toBeNull())
    expect(mocks.mutations.copyProfile.mutateAsync).toHaveBeenCalledTimes(2)

    // Закрытие и повторное открытие не показывают старую ошибку.
    await user.click(within(dialog).getByRole('button', { name: 'Отмена' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await user.click(screen.getByRole('button', { name: 'Копировать профиль Витрина Примероград' }))
    const reopened = await screen.findByRole('dialog')
    expect(within(reopened).queryByRole('alert')).toBeNull()
  })

  it('удаление: 409 PROFILE_IN_USE виден в модалке и очищается при закрытии', async () => {
    resetMocks()
    mocks.mutations.deleteProfile.mutateAsync.mockRejectedValueOnce(
      new ApiError({ code: 'PROFILE_IN_USE', message: 'x', status: 409 }),
    )
    const user = userEvent.setup()
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Удалить профиль Витрина Примероград' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Удалить профиль' }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toContain('Профиль используется как базовый для профиля остатков')
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(document.querySelector('.av2-notice--danger')).toBeNull()

    await user.click(within(dialog).getByRole('button', { name: 'Отмена' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await user.click(screen.getByRole('button', { name: 'Удалить профиль Витрина Примероград' }))
    const reopened = await screen.findByRole('dialog')
    expect(within(reopened).queryByRole('alert')).toBeNull()
  })

  it('активация: ACTIVATION_BLOCKED виден в модалке; успешный повтор закрывает её и показывает notice', async () => {
    resetMocks()
    mocks.mutations.activateGeneration.mutateAsync.mockRejectedValueOnce(
      new ApiError({ code: 'ACTIVATION_BLOCKED', message: 'x', status: 409 }),
    )
    const user = userEvent.setup()
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Активировать' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Активировать (заменит активную)' }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toContain('Активация запрещена')
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(document.querySelector('.av2-notice--danger')).toBeNull()

    await user.click(within(dialog).getByRole('button', { name: 'Активировать (заменит активную)' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mocks.mutations.activateGeneration.mutateAsync).toHaveBeenCalledTimes(2)
    expect(await screen.findByText(/Генерация активирована/)).toBeTruthy()
  })

  it('перевыпуск ссылки: ошибка остаётся в подтверждении, модалка не закрывается до успеха', async () => {
    resetMocks()
    mocks.mutations.changeFeedToken.mutateAsync.mockRejectedValueOnce(
      new ApiError({ code: 'PUBLIC_FEED_NOT_CONFIGURED', message: 'x', status: 503 }),
    )
    const user = userEvent.setup()
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Перевыпустить ссылку' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Перевыпустить' }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toContain('Публичная ссылка автозагрузки не настроена')
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(document.querySelector('.av2-notice--danger')).toBeNull()
    expect(mocks.mutations.changeFeedToken.mutateAsync).toHaveBeenCalledWith({
      profileId: PROFILE.id,
      version: PROFILE.version,
      action: 'rotate',
    })

    await user.click(within(dialog).getByRole('button', { name: 'Перевыпустить' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText(/Токен создан/)).toBeTruthy()
  })

  it('отключение токена: ошибка видна в модалке, повтор после неё срабатывает', async () => {
    resetMocks()
    mocks.mutations.changeFeedToken.mutateAsync.mockRejectedValueOnce(
      new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }),
    )
    const user = userEvent.setup()
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Отключить' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Отключить токен' }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toContain('Профиль уже изменён')
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(document.querySelector('.av2-notice--danger')).toBeNull()

    mocks.mutations.changeFeedToken.mutateAsync.mockResolvedValueOnce({
      version: 3,
      action: 'disable',
      feedTokenVersion: 2,
      enabled: false,
      url: null,
    })
    await user.click(within(dialog).getByRole('button', { name: 'Отключить токен' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText(/Токен автозагрузки отключён/)).toBeTruthy()
  })

  it('профиль: ошибка сохранения показывается внутри модалки и очищается повтором', async () => {
    resetMocks()
    mocks.mutations.updateProfile.mutateAsync.mockRejectedValueOnce(
      new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }),
    )
    const user = userEvent.setup()
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Изменить профиль Витрина Примероград' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toContain('Профиль уже изменён')
    expect(within(dialog).getByText('Профиль не сохранён')).toBeTruthy()
    expect(document.querySelector('.av2-notice--danger')).toBeNull()

    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText(/Профиль сохранён/)).toBeTruthy()
  })

  it('внемодальное действие по-прежнему показывает общий page alert', async () => {
    resetMocks()
    mocks.mutations.enableProfile.mutateAsync.mockRejectedValueOnce(
      new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }),
    )
    const user = userEvent.setup()
    render(<AvitoPage />)
    await user.click(screen.getByRole('button', { name: 'Выключить профиль Витрина Примероград' }))

    const pageAlert = await screen.findByRole('alert')
    expect(pageAlert.className).toContain('av2-notice--danger')
    expect(pageAlert.textContent).toContain('Профиль уже изменён')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

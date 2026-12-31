import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AvitoCapabilitiesDto, AvitoGenerationDto, AvitoProfileDto, AvitoReportDto } from '../../lib/avito-api'
import { AvitoV2Board, AvitoV2Capabilities, AvitoV2Hero, AvitoV2State } from './AvitoV2Layout'
import {
  avitoSliceState,
  buildAvitoV2BoardCells,
  summarizeAvitoGenerations,
  summarizeAvitoProfiles,
  type AvitoV2QuerySlice,
} from './AvitoV2Model'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function slice<T>(data: T | undefined, opts: { isPending?: boolean; error?: unknown } = {}): AvitoV2QuerySlice<T> {
  return { data, isPending: opts.isPending ?? false, error: opts.error ?? null }
}

const CAPABILITIES: AvitoCapabilitiesDto = {
  storage: { ready: true, reason: null },
  scheduler: { ready: false, reason: '10G2 не реализован' },
  publicFeed: { ready: false, reason: 'нет AUTOPARTS_DEMO_AVITO_FEED_KEY' },
  contract: { verified: false, reason: 'Официальный контракт Авито не подтверждён; XML — черновик' },
  maxRows: 60_000,
}

const REPORT: AvitoReportDto = {
  read: 82,
  eligible: 24,
  excluded: 56,
  invalid: 2,
  duplicates: 3,
  generated: 21,
  reasons: { brand_excluded: 5, price_invalid: 2 },
  issues: [],
  preview: [],
  diff: { added: 21, removed: 0, priceChanged: 3, previousCount: 0, dropPercent: 0 },
  guards: [],
  photoCounters: { withPhotos: 21, photoMissing: 3, photoAmbiguous: 0, photoServerError: 0 },
}

const PROFILE_ADS: AvitoProfileDto = {
  id: 'profile-ads',
  name: 'Витрина Примероград',
  format: 'ads',
  baseProfileId: null,
  definition: {},
  version: 7,
  activeGenerationId: 'gen-active',
  enabled: true,
  sourceIds: ['s1', 's2'],
  createdAt: '2026-12-10T08:00:00Z',
  updatedAt: '2026-12-15T10:15:00Z',
}

const PROFILE_STOCK: AvitoProfileDto = {
  ...PROFILE_ADS,
  id: 'profile-stock',
  name: 'Остатки Примероград',
  format: 'stock',
  baseProfileId: 'profile-ads',
  version: 2,
  activeGenerationId: null,
  enabled: false,
  sourceIds: ['s1'],
}

function generation(overrides: Partial<AvitoGenerationDto> = {}): AvitoGenerationDto {
  return {
    id: 'gen-012',
    profileId: PROFILE_ADS.id,
    profileVersion: 7,
    format: 'ads',
    requestId: 'req-012',
    status: 'candidate',
    xmlSha256: 'a'.repeat(64),
    xmlSizeBytes: 48_120,
    guards: [],
    report: REPORT,
    preview: [],
    failureMessage: null,
    createdAt: '2026-12-15T10:15:00Z',
    completedAt: '2026-12-15T10:16:00Z',
    activatedAt: null,
    ...overrides,
  }
}

describe('AvitoV2Model: честные срезы и агрегаты', () => {
  it('avitoSliceState: ошибка важнее pending, отсутствие данных без pending — не ready', () => {
    expect(avitoSliceState(slice([1]))).toBe('ready')
    expect(avitoSliceState(slice<number[]>(undefined, { isPending: true }))).toBe('loading')
    expect(avitoSliceState(slice([1], { error: new Error('boom') }))).toBe('error')
    expect(avitoSliceState(slice([1], { isPending: true, error: new Error('boom') }))).toBe('error')
    expect(avitoSliceState(slice<number[]>(undefined))).toBe('error')
  })

  it('summarizeAvitoProfiles считает включённые и профили с активным XML', () => {
    expect(summarizeAvitoProfiles([])).toEqual({ total: 0, enabled: 0, disabled: 0, withActiveXml: 0 })
    expect(summarizeAvitoProfiles([PROFILE_ADS, PROFILE_STOCK])).toEqual({
      total: 2,
      enabled: 1,
      disabled: 1,
      withActiveXml: 1,
    })
  })

  it('summarizeAvitoGenerations считает статусы и guards по реальным DTO', () => {
    const summary = summarizeAvitoGenerations([
      generation(),
      generation({ id: 'gen-active', status: 'active', guards: [{ code: 'address_missing', message: 'x' }] }),
      generation({ id: 'gen-arch', status: 'archived' }),
      generation({ id: 'gen-failed', status: 'failed', report: null, guards: [{ code: 'empty_result', message: 'x' }] }),
    ])
    expect(summary).toEqual({
      total: 4,
      candidate: 1,
      active: 1,
      archived: 1,
      failed: 1,
      guardsTotal: 2,
    })
  })

  it('табло: пока данные грузятся — скелеты (undefined), а не нули', () => {
    const cells = buildAvitoV2BoardCells({
      profiles: slice<AvitoProfileDto[]>(undefined, { isPending: true }),
      generations: slice<AvitoGenerationDto[]>(undefined, { isPending: true }),
      selectedProfile: PROFILE_ADS,
      selectedGeneration: null,
    })
    expect(cells.map((cell) => cell.key)).toEqual(['profiles', 'enabled', 'active', 'generations', 'xml'])
    expect(cells.every((cell) => cell.value === undefined)).toBe(true)
    expect(cells[0]?.note).toBe('загружаем профили…')
    expect(cells[3]?.note).toBe('загружаем генерации…')
  })

  it('табло: ошибка профилей даёт «—» и причину, а не ноль', () => {
    const boom = new Error('boom')
    const cells = buildAvitoV2BoardCells({
      profiles: slice<AvitoProfileDto[]>(undefined, { error: boom }),
      generations: slice<AvitoGenerationDto[]>(undefined, { isPending: true }),
      selectedProfile: null,
      selectedGeneration: null,
    })
    for (const cell of cells.slice(0, 3)) {
      expect(cell.value).toBeNull()
      expect(cell.note).toBe('профили недоступны')
    }
    expect(cells[3]).toMatchObject({ value: null, note: 'профиль не выбран' })
    expect(cells[4]).toMatchObject({ value: null, note: 'профиль не выбран' })
  })

  it('табло: ошибка генераций не подменяется нулём', () => {
    const cells = buildAvitoV2BoardCells({
      profiles: slice([PROFILE_ADS]),
      generations: slice<AvitoGenerationDto[]>(undefined, { error: new Error('boom') }),
      selectedProfile: PROFILE_ADS,
      selectedGeneration: null,
    })
    expect(cells[0]).toMatchObject({ key: 'profiles', value: 1, tone: 'ok' })
    expect(cells[3]).toMatchObject({ key: 'generations', value: null, note: 'генерации недоступны' })
    expect(cells[4]).toMatchObject({ key: 'xml', value: null, note: 'генерации недоступны' })
  })

  it('табло: реальные агрегаты, выбранная генерация и её guards/фото', () => {
    const cells = buildAvitoV2BoardCells({
      profiles: slice([PROFILE_ADS, PROFILE_STOCK]),
      generations: slice([generation(), generation({ id: 'gen-active', status: 'active' })]),
      selectedProfile: PROFILE_ADS,
      selectedGeneration: generation(),
    })
    expect(cells[0]).toMatchObject({ value: 2, note: 'включено 1 · выключено 1', tone: 'ok' })
    expect(cells[1]).toMatchObject({ value: 1, note: 'профилей всего 2', tone: undefined })
    expect(cells[2]).toMatchObject({ value: 1, note: 'активная генерация у 1 из 2', tone: 'signal' })
    expect(cells[3]).toMatchObject({
      value: 2,
      note: 'кандидатов 1 · активных 1 · архив 0',
      tone: 'ok',
    })
    expect(cells[4]).toMatchObject({
      value: 21,
      note: 'выбранная генерация · запретов 0 · с фото 21',
      tone: 'signal',
    })

    const guardedGeneration = generation({
      guards: [{ code: 'address_missing', message: 'x' }],
      report: { ...REPORT, photoCounters: null },
    })
    const guarded = buildAvitoV2BoardCells({
      profiles: slice([PROFILE_ADS]),
      generations: slice([guardedGeneration]),
      selectedProfile: PROFILE_ADS,
      selectedGeneration: guardedGeneration,
    })
    expect(guarded[4]).toMatchObject({ value: 21, tone: 'warn' })
    expect(guarded[4]?.note).toBe('выбранная генерация · запретов 1')
    expect(guarded[4]?.note).not.toContain('с фото')
  })

  it('табло: пустая генерация и генерация без отчёта — честные null/тон', () => {
    const emptyXml = generation({ report: { ...REPORT, generated: 0 } })
    const emptyCells = buildAvitoV2BoardCells({
      profiles: slice([PROFILE_ADS]),
      generations: slice([emptyXml]),
      selectedProfile: PROFILE_ADS,
      selectedGeneration: emptyXml,
    })
    expect(emptyCells[4]).toMatchObject({ value: 0, tone: 'danger' })

    const failed = generation({ status: 'failed', report: null })
    const failedCells = buildAvitoV2BoardCells({
      profiles: slice([PROFILE_ADS]),
      generations: slice([failed]),
      selectedProfile: PROFILE_ADS,
      selectedGeneration: failed,
    })
    expect(failedCells[3]).toMatchObject({
      value: 1,
      note: 'кандидатов 0 · активных 0 · архив 0 · ошибок 1',
      tone: 'warn',
    })
    expect(failedCells[4]).toMatchObject({ value: null, note: 'отчёт отсутствует · ошибка' })

    const noGenerations = buildAvitoV2BoardCells({
      profiles: slice([PROFILE_ADS]),
      generations: slice([]),
      selectedProfile: PROFILE_ADS,
      selectedGeneration: null,
    })
    expect(noGenerations[3]).toMatchObject({ value: 0, note: 'генераций пока нет' })
    expect(noGenerations[4]).toMatchObject({ value: null, note: 'генераций нет' })
  })
})

describe('AvitoV2Layout: табло, баннер, hero, состояния', () => {
  it('AvitoV2Board: скелет без чисел, «—» без данных, число с подписью', () => {
    render(
      <AvitoV2Board
        loading
        cells={[
          { key: 'loading', label: 'Профили', value: undefined, note: 'загружаем профили…' },
          { key: 'missing', label: 'Генерации', value: null, note: 'генерации недоступны' },
          { key: 'ready', label: 'В XML', value: 21, note: 'выбранная генерация', tone: 'signal' },
        ]}
      />,
    )
    const loadingCell = document.querySelector('[data-cell="loading"]') as HTMLElement
    expect(within(loadingCell).getByText('Профили')).toBeTruthy()
    expect(loadingCell.querySelector('.av2-board__skel')).toBeTruthy()
    expect(within(loadingCell).getByText('загружаем профили…')).toBeTruthy()
    expect(loadingCell.querySelector('.av2-board__value')?.textContent).toBe('')

    const missingCell = document.querySelector('[data-cell="missing"]') as HTMLElement
    expect(missingCell.querySelector('.av2-board__value')?.textContent).toBe('—')
    expect(within(missingCell).getByText('генерации недоступны')).toBeTruthy()

    const readyCell = document.querySelector('[data-cell="ready"]') as HTMLElement
    expect(readyCell.querySelector('.av2-board__value')?.textContent).toBe('21')
    expect(within(readyCell).getByText('выбранная генерация')).toBeTruthy()
    expect(document.querySelector('.av2-board')?.getAttribute('aria-busy')).toBe('true')
  })

  it('AvitoV2Capabilities: честный черновик, реальные возможности и лимит строк по-русски', () => {
    render(
      <AvitoV2Capabilities capabilities={CAPABILITIES} pending={false} error={null} onRetry={vi.fn()} retrying={false} />,
    )
    expect(screen.getByText('Только XML-черновик: публикация не выполняется')).toBeTruthy()
    expect(screen.getByText(/XML — совместимый с образцом черновик/)).toBeTruthy()
    expect(screen.getByText('Контракт не подтверждён')).toBeTruthy()
    expect(screen.getByText('Официальный контракт Авито не подтверждён; XML — черновик.')).toBeTruthy()
    expect(screen.getByText('Планировщик: недоступен')).toBeTruthy()
    expect(screen.getByText('Автоматическое расписание и автообновление ещё не реализованы.')).toBeTruthy()
    expect(screen.getByText('Хранилище: готово')).toBeTruthy()
    expect(screen.getByText('Публичная лента: недоступна')).toBeTruthy()
    expect(screen.getByText('Контракт: черновик')).toBeTruthy()
    expect(screen.getByText(/Лимит строк:\s*60\s*000/u)).toBeTruthy()
    expect(screen.getByText(/до 60\s*000 строк в одной генерации/u)).toBeTruthy()
    const text = document.body.textContent ?? ''
    for (const raw of [
      'contract.verified=false',
      'scheduler:',
      'storage:',
      'publicFeed:',
      'maxRows:',
      '10G2',
      'AUTOPARTS_DEMO_AVITO_FEED_KEY',
      'AUTOPARTS_DEMO_PUBLIC_ORIGIN',
    ]) {
      expect(text).not.toContain(raw)
    }
  })

  it('AvitoV2Capabilities: нет данных / pending / error с повтором', () => {
    const onRetry = vi.fn()
    const { rerender } = render(
      <AvitoV2Capabilities capabilities={null} pending={false} error={null} onRetry={onRetry} retrying={false} />,
    )
    expect(screen.getByText('Возможности не загружены — состояния скрывать не будем.')).toBeTruthy()

    rerender(<AvitoV2Capabilities capabilities={null} pending error={null} onRetry={onRetry} retrying={false} />)
    expect(screen.getByText('Загружаем возможности выгрузки на Авито…')).toBeTruthy()

    rerender(
      <AvitoV2Capabilities
        capabilities={null}
        pending={false}
        error={new Error('boom')}
        onRetry={onRetry}
        retrying={false}
      />,
    )
    expect(screen.getByText('Возможности не загружены')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('AvitoV2Capabilities: недоступные хранилище и публичная лента подписаны по-русски', () => {
    render(
      <AvitoV2Capabilities
        capabilities={{
          ...CAPABILITIES,
          storage: { ready: false, reason: 'EACCES: permission denied, mkdir' },
          publicFeed: { ready: false, reason: 'AUTOPARTS_DEMO_AVITO_FEED_KEY и AUTOPARTS_DEMO_PUBLIC_ORIGIN не настроены' },
        }}
        pending={false}
        error={null}
        onRetry={vi.fn()}
        retrying={false}
      />,
    )
    expect(screen.getByText('Хранилище: недоступно')).toBeTruthy()
    expect(screen.getByText('Публичная лента: недоступна')).toBeTruthy()
    expect(screen.getByText('На сервере не заданы ключ и публичный адрес для ссылок автозагрузки.')).toBeTruthy()
    expect(screen.getByText('Хранилище файлов недоступно: проверьте права на запись и свободное место.')).toBeTruthy()
    const text = document.body.textContent ?? ''
    for (const raw of ['EACCES', 'permission denied', 'AUTOPARTS_DEMO_AVITO_FEED_KEY', 'AUTOPARTS_DEMO_PUBLIC_ORIGIN']) {
      expect(text).not.toContain(raw)
    }
  })

  it('AvitoV2Hero: заголовок «Авито», реальные счётчики, время, роль и действия', () => {
    const onCreate = vi.fn()
    const onRefresh = vi.fn()
    const { rerender } = render(
      <AvitoV2Hero
        role="owner"
        profiles={slice([PROFILE_ADS, PROFILE_STOCK])}
        isRefreshing={false}
        onRefresh={onRefresh}
        onCreate={onCreate}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Авито' })).toBeTruthy()
    expect(screen.getByText('профилей 2 · включено 1 · активный XML 1')).toBeTruthy()
    expect(screen.getByText('роль: Владелец')).toBeTruthy()
    expect(screen.getByText(/местное время, UTC/)).toBeTruthy()
    expect(screen.getByText(/XML — черновик до подтверждения официального контракта/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Новый профиль' }))
    expect(onCreate).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Обновить Авито' }))
    expect(onRefresh).toHaveBeenCalledTimes(1)

    rerender(
      <AvitoV2Hero
        role="owner"
        profiles={slice<AvitoProfileDto[]>(undefined, { isPending: true })}
        isRefreshing
        onRefresh={onRefresh}
        onCreate={onCreate}
      />,
    )
    expect(screen.getByText('загружаем профили…')).toBeTruthy()

    rerender(
      <AvitoV2Hero
        role="owner"
        profiles={slice<AvitoProfileDto[]>(undefined, { error: new Error('boom') })}
        isRefreshing={false}
        onRefresh={onRefresh}
        onCreate={onCreate}
      />,
    )
    expect(screen.getByText('профили недоступны')).toBeTruthy()
  })

  it('AvitoV2State: error имеет role=alert, пустое состояние — status с действием', () => {
    const onAction = vi.fn()
    render(
      <AvitoV2State
        kind="error"
        title="Профили не загружены"
        description="Сервис недоступен"
        actions={
          <button type="button" onClick={onAction}>
            Повторить
          </button>
        }
      />,
    )
    expect(screen.getByRole('alert').textContent).toContain('Профили не загружены')
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(onAction).toHaveBeenCalledTimes(1)
    cleanup()

    render(<AvitoV2State kind="empty" title="Профилей Авито нет" description="Создайте первый профиль" />)
    expect(screen.getByRole('status').textContent).toContain('Профилей Авито нет')
  })
})

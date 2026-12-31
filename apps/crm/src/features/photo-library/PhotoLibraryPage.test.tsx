import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, ApiUnavailableError } from '../../lib/api'
import type { PhotoLibraryBrandsDto, PhotoLibraryItemDto, PhotoLibraryStatsDto } from './api'

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'accountant',
  lastQuery: null as unknown,
  stats: { data: null as PhotoLibraryStatsDto | null, isPending: false, error: null as unknown, refetch: vi.fn() },
  brands: { data: null as PhotoLibraryBrandsDto | null, isPending: false, error: null as unknown, refetch: vi.fn() },
  browse: {
    data: null as { pages: Array<{ items: PhotoLibraryItemDto[]; total: number; nextCursor: string | null; tookMs: number }> } | null,
    isPending: false,
    isError: false,
    error: null as unknown,
    hasNextPage: false,
    isFetching: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  },
}))

vi.mock('../../lib/session', () => ({ useSession: () => ({ status: 'authenticated', user: { role: mocks.role } }) }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, ...props }: { children?: React.ReactNode; to?: string }) => <a href={to} {...props}>{children}</a>,
}))
vi.mock('./queries', () => ({
  usePhotoLibraryStatsQuery: () => mocks.stats,
  usePhotoLibraryBrandsQuery: () => mocks.brands,
  usePhotoLibraryBrowseQuery: (query: unknown) => {
    mocks.lastQuery = query
    return mocks.browse
  },
}))

import { PhotoLibraryPage } from './PhotoLibraryPage'

const ITEM = (overrides: Partial<PhotoLibraryItemDto> = {}): PhotoLibraryItemDto => ({
  sha256: 'a'.repeat(64),
  brand: 'RUSH',
  article: 'RU-H403',
  confidence: 'published_catalogue_number',
  rightsStatus: ['unverified'],
  sourceIds: ['rf-rta-mcp-images-rush'],
  occurrences: 2,
  factoryOEVerified: false,
  size: 123456,
  mime: 'image/jpeg',
  width: 1500,
  height: 1000,
  createdAt: '2026-10-20T20:02:08+00:00',
  thumbUrl: null,
  ...overrides,
})
const STATS: PhotoLibraryStatsDto = { objects: 457498, occurrences: 1056451, brands: 1234, articles: 9999, sources: 8, rights: { unverified: 457498 }, updatedAt: '2026-11-09T00:00:00Z' }
const BRANDS: PhotoLibraryBrandsDto = { items: [{ brand: 'RUSH', photos: 1234 }, { brand: 'BOSCH', photos: 50 }], total: 2 }

function pageOf(items: PhotoLibraryItemDto[], total = items.length, nextCursor: string | null = null) {
  return { items, total, nextCursor, tookMs: 12 }
}

beforeEach(() => {
  mocks.role = 'owner'
  mocks.lastQuery = null
  mocks.stats.data = STATS
  mocks.stats.isPending = false
  mocks.stats.error = null
  mocks.brands.data = BRANDS
  mocks.brands.isPending = false
  mocks.brands.error = null
  mocks.browse.data = { pages: [pageOf([ITEM(), ITEM({ sha256: 'b'.repeat(64), article: 'RU-H404', rightsStatus: ['verified'], occurrences: 1 })], 10)] }
  mocks.browse.isPending = false
  mocks.browse.isError = false
  mocks.browse.error = null
  mocks.browse.hasNextPage = false
  mocks.browse.isFetching = false
  mocks.browse.isFetchingNextPage = false
  mocks.browse.fetchNextPage.mockReset()
  mocks.browse.refetch.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('PhotoLibraryPage: данные/сетка', () => {
  it('показывает статистику, сетку, миниатюры lazy и счётчик', () => {
    render(<PhotoLibraryPage />)
    expect(screen.getByRole('heading', { name: 'Фотобиблиотека' })).toBeTruthy()
    expect(screen.getByText('457 498')).toBeTruthy()
    expect(screen.getByText('1 056 451')).toBeTruthy()
    expect(screen.getByText('1 234')).toBeTruthy()
    expect(screen.getByText(/Показано 2 из 10/)).toBeTruthy()
    const images = screen.getAllByRole('img')
    expect(images).toHaveLength(2)
    expect(images[0]?.getAttribute('loading')).toBe('lazy')
    expect(images[0]?.getAttribute('src')).toContain(`/catalog/photos/${'a'.repeat(64)}/thumb?w=320`)
    expect(screen.getByText(/публичного URL нет/)).toBeTruthy()
  })

  it('loading: skeleton; пусто: «Ничего не найдено» + сброс', async () => {
    const user = userEvent.setup()
    mocks.browse.isPending = true
    mocks.browse.data = null
    render(<PhotoLibraryPage />)
    expect(screen.getByLabelText('Загрузка фотографий')).toBeTruthy()
    cleanup()

    mocks.browse.isPending = false
    mocks.browse.data = { pages: [pageOf([], 0)] }
    render(<PhotoLibraryPage />)
    expect(screen.getByText('Ничего не найдено')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    expect((screen.getByLabelText('Поиск по фотобиблиотеке') as HTMLInputElement).value).toBe('')
  })

  it('ошибка 503 показывается честно + повторить', async () => {
    const user = userEvent.setup()
    mocks.browse.isError = true
    mocks.browse.error = new ApiError({ code: 'PHOTO_LIBRARY_NOT_CONFIGURED', message: 'x', status: 503 })
    render(<PhotoLibraryPage />)
    expect(screen.getByText(/Фото-сервер не настроен/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(mocks.browse.refetch).toHaveBeenCalled()
  })

  it('сервер CRM недоступен — честное состояние', () => {
    mocks.browse.isError = true
    mocks.browse.error = new ApiUnavailableError()
    render(<PhotoLibraryPage />)
    expect(screen.getByText(/Сервер CRM недоступен/)).toBeTruthy()
  })
})

describe('PhotoLibraryPage: поиск/фильтры/пагинация', () => {
  it('поиск дебаунсится и передаётся в query', async () => {
    const user = userEvent.setup()
    render(<PhotoLibraryPage />)
    await user.type(screen.getByLabelText('Поиск по фотобиблиотеке'), 'RU-H403')
    await waitFor(() => expect((mocks.lastQuery as { q?: string }).q).toBe('RU-H403'), { timeout: 2000 })
    expect(screen.getByText('q: RU-H403')).toBeTruthy()
  })

  it('фильтр бренда и сортировка передаются в query', async () => {
    const user = userEvent.setup()
    render(<PhotoLibraryPage />)
    await user.selectOptions(screen.getByLabelText('Фильтр по бренду фото'), 'RUSH')
    await waitFor(() => expect((mocks.lastQuery as { brand?: string }).brand).toBe('RUSH'))
    await user.selectOptions(screen.getByLabelText('Сортировка фотобиблиотеки'), 'brand')
    await waitFor(() => expect((mocks.lastQuery as { sort?: string }).sort).toBe('brand'))
  })

  it('«Показать ещё» вызывает next page и показывает объединённый счётчик', async () => {
    const user = userEvent.setup()
    mocks.browse.hasNextPage = true
    render(<PhotoLibraryPage />)
    await user.click(screen.getByRole('button', { name: 'Показать ещё' }))
    expect(mocks.browse.fetchNextPage).toHaveBeenCalled()
    mocks.browse.data = {
      pages: [
        pageOf([ITEM()], 3),
        pageOf([ITEM({ sha256: 'b'.repeat(64), article: 'RU-H404' }), ITEM({ sha256: 'c'.repeat(64), article: 'RU-H405' })], 3),
      ],
    }
    mocks.browse.hasNextPage = false
    mocks.browse.isPending = false
    cleanup()
    render(<PhotoLibraryPage />)
    expect(screen.getByText(/Показано 3 из 3/)).toBeTruthy()
    expect(screen.getByText(/Это все фотографии/)).toBeTruthy()
  })
})

describe('PhotoLibraryPage: превью/RBAC', () => {
  it('клик открывает модалку с метаданными/sourceIds/SHA и «Скачать»', async () => {
    const user = userEvent.setup()
    render(<PhotoLibraryPage />)
    await user.click(screen.getByRole('button', { name: /Открыть фото RUSH RU-H403/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Source IDs')).toBeTruthy()
    expect(within(dialog).getByText('rf-rta-mcp-images-rush')).toBeTruthy()
    expect(within(dialog).getByText(new RegExp('a{64}'))).toBeTruthy()
    const download = within(dialog).getByRole('link', { name: /Скачать/ }) as HTMLAnchorElement
    expect(download.getAttribute('href')).toContain(`/catalog/photos/${'a'.repeat(64)}`)
    expect(download.getAttribute('download')).toContain('photo-')
    await user.click(within(dialog).getAllByRole('button', { name: 'Закрыть' })[0]!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('accountant без catalog:read видит нет доступа', () => {
    mocks.role = 'accountant'
    render(<PhotoLibraryPage />)
    expect(screen.queryByRole('heading', { name: 'Фотобиблиотека' })).toBeNull()
    expect(screen.getAllByText(/доступ/i).length).toBeGreaterThan(0)
  })
})

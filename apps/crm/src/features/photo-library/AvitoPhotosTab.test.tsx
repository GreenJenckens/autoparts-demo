import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { AvitoPhotoProgressDto } from './avito-progress-api'

const mocks = vi.hoisted(() => ({
  query: {
    data: null as AvitoPhotoProgressDto | null,
    isPending: false,
    isFetching: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
}))

vi.mock('./queries', () => ({
  useAvitoPhotoProgressQuery: () => mocks.query,
}))

import { AvitoPhotosTab } from './AvitoPhotosTab'

const SHA = 'a'.repeat(64)
const PROGRESS: AvitoPhotoProgressDto = {
  totalPairs: 1000,
  found: 600,
  notFound: 250,
  missing: 150,
  coveragePercent: 60,
  bySource: { library: 300, supplier: 200, google: 50, yandex: 50 },
  lastFetchedAt: '2026-11-16T02:00:00.000Z',
  lastActivityAt: new Date().toISOString(),
  recent: [
    { brand: 'BOSCH', article: 'A-1', source: 'manufacturer', sha256: SHA, thumbUrl: '/photo-library/thumbs/a.jpg', fetchedAt: '2026-11-16T02:00:00.000Z' },
    { brand: 'MANN', article: 'B-2', source: 'supplier', sha256: SHA, thumbUrl: '/photo-library/thumbs/b.jpg', fetchedAt: '2026-11-16T02:00:00.000Z' },
    { brand: 'FILTER', article: 'C-3', source: 'yandex', sha256: SHA, thumbUrl: 'https://cdn.example/c.jpg', fetchedAt: '2026-11-16T02:00:00.000Z' },
  ],
  feed: { adsCount: 100, photosCount: 85, photoMissing: 15, generatedAt: '2026-11-16T01:00:00.000Z' },
}

beforeEach(() => {
  mocks.query.data = PROGRESS
  mocks.query.isPending = false
  mocks.query.isFetching = false
  mocks.query.error = null
  mocks.query.refetch.mockReset()
})

afterEach(() => cleanup())

describe('AvitoPhotosTab: прогресс', () => {
  it('показывает coverage, найденные/всего/без фото/не найдено и источники', () => {
    render(<AvitoPhotosTab />)
    expect(screen.getByRole('progressbar', { name: 'Покрытие фото для Авито' }).getAttribute('aria-valuenow')).toBe('60')
    expect(screen.getByRole('progressbar').parentElement?.textContent).toContain('Покрытие фото: 60 %')
    expect(screen.getByText(/Найдено 600 из 1 000 позиций · Без фото: 150 · Не найдено: 250/)).toBeTruthy()
    expect(screen.getByText('Наша библиотека')).toBeTruthy()
    expect(screen.getByText('Сайты поставщиков')).toBeTruthy()
    expect(screen.getAllByText('Google').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Яндекс').length).toBeGreaterThan(0)
    expect(screen.getByText('Прогрев идёт')).toBeTruthy()
  })

  it('показывает фид Авито и последние фото с trust-бейджами', () => {
    render(<AvitoPhotosTab />)
    expect(screen.getByText('Объявлений')).toBeTruthy()
    expect(screen.getByText('85')).toBeTruthy()
    expect(screen.getByText('15')).toBeTruthy()
    expect(screen.getByText('Подтверждено производителем')).toBeTruthy()
    expect(screen.getByText('Фото поставщика')).toBeTruthy()
    expect(screen.getByText('Внешний источник — может быть недостоверным')).toBeTruthy()
    expect(screen.getByRole('list', { name: 'Последние фото для Авито' }).children).toHaveLength(3)
  })

  it('клик по внешнему фото открывает крупнее и показывает предупреждение', async () => {
    const user = userEvent.setup()
    render(<AvitoPhotosTab />)
    await user.click(screen.getByRole('button', { name: /Открыть фото FILTER C-3/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getAllByText(/Внешний источник — может быть недостоверным/).length).toBeGreaterThan(0)
    await user.click(within(dialog).getAllByRole('button', { name: 'Закрыть' })[0]!)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('пустое состояние: «Пока нет данных о фото-фолбэке»', () => {
    mocks.query.data = { ...PROGRESS, totalPairs: 0, found: 0, notFound: 0, missing: 0, coveragePercent: 0, recent: [], lastActivityAt: null, lastFetchedAt: null, feed: null }
    render(<AvitoPhotosTab />)
    expect(screen.getByText('Пока нет данных о фото-фолбэке')).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('нет доступа 403 — отдельное состояние', () => {
    mocks.query.data = null
    mocks.query.error = new ApiError({ code: 'FORBIDDEN', message: 'forbidden', status: 403 })
    render(<AvitoPhotosTab />)
    expect(screen.getByText(/Нет доступа к прогрессу фото/)).toBeTruthy()
  })

  it('старый API без эндпоинта — «сервер не поддерживает», без цифр', () => {
    mocks.query.data = null
    mocks.query.error = new ApiError({ code: 'HTTP_404', message: 'not found', status: 404 })
    render(<AvitoPhotosTab />)
    expect(screen.getByText('Сервер не поддерживает прогресс фото для Авито')).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('обычная ошибка — Status + «Повторить»', async () => {
    const user = userEvent.setup()
    mocks.query.data = null
    mocks.query.error = new ApiError({ code: 'INTERNAL', message: 'Сбой', status: 500 })
    render(<AvitoPhotosTab />)
    expect(screen.getByText('Прогресс фото не загружен')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(mocks.query.refetch).toHaveBeenCalledTimes(1)
  })

  it('кнопка «Обновить» вызывает refetch', async () => {
    const user = userEvent.setup()
    render(<AvitoPhotosTab />)
    await user.click(screen.getByRole('button', { name: 'Обновить прогресс фото для Авито' }))
    expect(mocks.query.refetch).toHaveBeenCalledTimes(1)
  })
})

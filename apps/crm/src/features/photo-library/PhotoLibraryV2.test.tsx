import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PhotoLibraryItemDto, PhotoLibraryStatsDto } from './api'
import {
  PhotoLibraryV2Board,
  PhotoLibraryV2Card,
  PhotoLibraryV2Hero,
  PhotoLibraryV2Rights,
  formatStatsUpdatedAt,
  pluralCount,
  rightsBreakdown,
} from './PhotoLibraryV2'

const ITEM: PhotoLibraryItemDto = {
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
}

const STATS: PhotoLibraryStatsDto = {
  objects: 457498,
  occurrences: 1056451,
  brands: 1234,
  articles: 9999,
  sources: 8,
  rights: { unverified: 457498, verified: 12, restricted: 0 },
  updatedAt: '2026-11-09T00:00:00Z',
}

const plain = (value: string | null | undefined): string => (value ?? '').replace(/\u00a0/g, ' ')

afterEach(() => {
  cleanup()
})

describe('PhotoLibraryV2: форматирование и реальные агрегаты', () => {
  it('pluralCount согласует русские числительные', () => {
    expect(plain(pluralCount(1, 'вхождение', 'вхождения', 'вхождений'))).toBe('1 вхождение')
    expect(plain(pluralCount(2, 'вхождение', 'вхождения', 'вхождений'))).toBe('2 вхождения')
    expect(plain(pluralCount(5, 'вхождение', 'вхождения', 'вхождений'))).toBe('5 вхождений')
    expect(plain(pluralCount(11, 'вхождение', 'вхождения', 'вхождений'))).toBe('11 вхождений')
    expect(plain(pluralCount(1056451, 'вхождение', 'вхождения', 'вхождений'))).toBe('1 056 451 вхождение')
  })

  it('formatStatsUpdatedAt не выдумывает время для пустой/битой даты', () => {
    expect(formatStatsUpdatedAt(null)).toBeNull()
    expect(formatStatsUpdatedAt('')).toBeNull()
    expect(formatStatsUpdatedAt('not-a-date')).toBeNull()
    expect(formatStatsUpdatedAt('2026-11-09T00:00:00Z')).toMatch(/\d{2}\.\d{2}\.\d{4}/)
  })

  it('rightsBreakdown показывает только реальные ненулевые категории в стабильном порядке', () => {
    expect(rightsBreakdown(undefined)).toEqual([])
    expect(rightsBreakdown({ restricted: 0 })).toEqual([])
    expect(rightsBreakdown({ unknown_x: 3, restricted: 2, unverified: 10, verified: 1 })).toEqual([
      { key: 'unverified', label: 'открытый каталог производителя', count: 10 },
      { key: 'verified', label: 'права подтверждены', count: 1 },
      { key: 'restricted', label: 'ограниченные права', count: 2 },
      { key: 'unknown_x', label: 'unknown_x', count: 3 },
    ])
  })

  it('табло выводит агрегаты из stats и честные состояния загрузки/ошибки', () => {
    const { rerender } = render(<PhotoLibraryV2Board stats={STATS} isPending={false} isError={false} />)
    const board = screen.getByRole('group', { name: 'Сводка фотобиблиотеки' })
    expect(plain(board.textContent)).toContain('457 498')
    expect(plain(board.textContent)).toContain('1 056 451')
    expect(plain(board.textContent)).toContain('1 234')
    expect(plain(board.textContent)).toContain('9 999 артикулов')
    expect(plain(board.textContent)).toContain('8')

    rerender(<PhotoLibraryV2Board stats={undefined} isPending isError={false} />)
    expect(board.getAttribute('aria-busy')).toBe('true')
    expect(board.textContent).not.toContain('457 498')
    expect(board.querySelectorAll('.ph2-board__skeleton')).toHaveLength(4)

    rerender(<PhotoLibraryV2Board stats={undefined} isPending={false} isError />)
    expect(board.textContent).not.toContain('457 498')
    expect(board.textContent).toContain('сводка не загружена — обновите экран')
  })

  it('разбивка прав выводит реальные counts и скрывается без данных', () => {
    const { rerender } = render(<PhotoLibraryV2Rights rights={STATS.rights} />)
    const list = screen.getByRole('list', { name: 'Права на фотографии в библиотеке' })
    expect(plain(list.textContent)).toContain('открытый каталог производителя')
    expect(plain(list.textContent)).toContain('457 498 фото')
    expect(plain(list.textContent)).toContain('12 фото')
    expect(plain(list.textContent)).not.toContain('ограниченные права')

    rerender(<PhotoLibraryV2Rights rights={{}} />)
    expect(screen.queryByRole('list', { name: 'Права на фотографии в библиотеке' })).toBeNull()
  })

  it('hero: H1, реальный счётчик и время сводки; при отсутствии stats — без выдуманных чисел', () => {
    const { rerender } = render(
      <PhotoLibraryV2Hero role="owner" stats={STATS} statsPending={false} isRefreshing={false} onRefresh={() => {}} />,
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Фотобиблиотека' })).toBeTruthy()
    expect(screen.getByText('457 498 фото · сводка на' , { exact: false })).toBeTruthy()
    expect(screen.getByText(/публичного URL нет/)).toBeTruthy()
    expect(screen.getByText(/Владелец/)).toBeTruthy()

    rerender(
      <PhotoLibraryV2Hero role="manager" stats={undefined} statsPending={false} isRefreshing={false} onRefresh={() => {}} />,
    )
    expect(screen.getByText('сводка недоступна')).toBeTruthy()
    expect(screen.queryByText(/457 498/)).toBeNull()
  })
})

describe('PhotoLibraryV2Card: метаданные, статусы и честный placeholder', () => {
  it('показывает бренд, артикул, размеры, размер, confidence, права и вхождения', () => {
    const onOpen = vi.fn()
    render(
      <ul>
        <PhotoLibraryV2Card item={ITEM} onOpen={onOpen} />
      </ul>,
    )
    expect(screen.getByText('RUSH')).toBeTruthy()
    expect(screen.getByText('RU-H403')).toBeTruthy()
    expect(screen.getByText('1 500×1 000 · 120,6 КБ')).toBeTruthy()
    expect(screen.getByText('каталожный номер')).toBeTruthy()
    expect(screen.getByText('открытый каталог производителя')).toBeTruthy()
    expect(screen.getByText('вхождений: 2')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Открыть фото RUSH RU-H403' })).toBeTruthy()
  })

  it('при ошибке загрузки миниатюры рисует placeholder, а не фиктивное фото', () => {
    render(
      <ul>
        <PhotoLibraryV2Card item={ITEM} onOpen={() => {}} />
      </ul>,
    )
    const image = screen.getByRole('img', { name: 'Фото RUSH RU-H403' })
    fireEvent.error(image)
    expect(screen.queryByRole('img', { name: 'Фото RUSH RU-H403' })).toBeNull()
    expect(screen.getByRole('img', { name: 'Миниатюра RUSH RU-H403 недоступна' })).toBeTruthy()
    expect(screen.getByText('Фото недоступно')).toBeTruthy()
  })

  it('показывает Factory OE только когда флаг реально true, и предупреждает об ограниченных правах', () => {
    const { rerender } = render(
      <ul>
        <PhotoLibraryV2Card item={{ ...ITEM, factoryOEVerified: true, rightsStatus: ['restricted'] }} onOpen={() => {}} />
      </ul>,
    )
    expect(screen.getByText('Factory OE подтверждён')).toBeTruthy()
    expect(screen.getByText('ограниченные права')).toBeTruthy()

    rerender(
      <ul>
        <PhotoLibraryV2Card item={{ ...ITEM, factoryOEVerified: false, rightsStatus: ['verified'] }} onOpen={() => {}} />
      </ul>,
    )
    expect(screen.queryByText('Factory OE подтверждён')).toBeNull()
    expect(screen.getByText('права подтверждены')).toBeTruthy()
  })
})

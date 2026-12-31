import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { FapiAnalogsResult } from '../../lib/catalog-api'

const mocks = vi.hoisted(() => ({
  data: null as FapiAnalogsResult | null,
  isFetching: false,
  isError: false,
  error: null as unknown,
  refetch: vi.fn(),
}))

vi.mock('./queries', () => ({
  useQuoteAnalogsQuery: () => mocks,
}))

import { AnalogsPanel } from './AnalogsPanel'

const READY: FapiAnalogsResult = {
  status: 'ready',
  article: '04465-33450',
  items: [
    { brand: 'BOSCH', article: 'A-1', name: 'Подтверждён производителем', isOriginal: false, rating: { positive: 4, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' } },
    { brand: 'MANN', article: 'A-2', name: 'Подойдёт', isOriginal: false, rating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' } },
    { brand: 'FILTER', article: 'A-3', name: 'Требует консультации', isOriginal: false, rating: { positive: 1, negative: 1, manufacturerConfirmed: false, level: 'consultation' } },
    { brand: 'OLD', article: 'A-4', name: 'Старый кэш без рейтинга', isOriginal: false },
  ],
}

beforeEach(() => {
  mocks.data = READY
  mocks.isFetching = false
  mocks.isError = false
  mocks.error = null
  mocks.refetch.mockReset()
})

afterEach(() => cleanup())

describe('AnalogsPanel: рейтинг FAPI', () => {
  it('показывает все три уровня + отсутствие рейтинга', () => {
    render(<AnalogsPanel searchId="quote-1" />)
    const list = screen.getByRole('list', { name: 'Аналоги FAPI' })
    expect(within(list).getByText('Подтверждено производителем')).toBeTruthy()
    expect(within(list).getByText('Подойдут')).toBeTruthy()
    expect(within(list).getByText('Только с консультацией специалиста')).toBeTruthy()
    expect(within(list).getByText('Рейтинг недоступен')).toBeTruthy()
  })

  it('счётчики доступны в aria-label/title, цвет не единственный носитель', () => {
    render(<AnalogsPanel searchId="quote-1" />)
    const suitable = screen.getByLabelText('Подойдут. Подтверждают: 2 · Возражают: 0')
    expect(suitable.getAttribute('title')).toBe('Подойдут. Подтверждают: 2 · Возражают: 0')
    expect(suitable.textContent).toContain('Подойдут')
    const manufacturer = screen.getByLabelText('Подтверждено производителем. Подтверждают: 4 · Возражают: 0')
    expect(manufacturer.textContent).toContain('Подтверждено производителем')
    expect(screen.getByLabelText('Рейтинг недоступен: FAPI не вернул оценку взаимозаменяемости.')).toBeTruthy()
  })

  it('легенда «Как читать аналоги» свёрнута и раскрывается с пояснениями', async () => {
    const user = userEvent.setup()
    render(<AnalogsPanel searchId="quote-1" />)
    const summary = screen.getByText('Как читать аналоги')
    const details = summary.closest('details')
    expect(details?.open).toBe(false)
    await user.click(summary)
    expect(details?.open).toBe(true)
    expect(screen.getByText(/Взаимозаменяемость подтверждает сам производитель/)).toBeTruthy()
    expect(screen.getByText(/Подтверждают два и более источника/)).toBeTruthy()
    expect(screen.getByText(/проверьте по VIN у специалиста/)).toBeTruthy()
    expect(screen.getAllByText(/Рейтинг недоступен/).length).toBeGreaterThanOrEqual(2)
  })

  it('длинные названия/артикулы и отсутствие rating не ломают рендер', () => {
    mocks.data = {
      status: 'ready',
      article: 'LONG',
      items: [{ brand: 'B'.repeat(80), article: 'A'.repeat(120), name: 'Очень длинное название '.repeat(20), isOriginal: false }],
    }
    render(<AnalogsPanel searchId="quote-1" />)
    const list = screen.getByRole('list', { name: 'Аналоги FAPI' })
    expect(within(list).getByText('A'.repeat(120))).toBeTruthy()
    expect(within(list).getByText('Рейтинг недоступен')).toBeTruthy()
  })
})

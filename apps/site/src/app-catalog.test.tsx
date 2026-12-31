import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from './App'
import { CART_STORAGE_KEY } from './lib/cart'

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const OFFERS = [
  {
    brand: 'Febest',
    article: 'TAB-551',
    name: 'Сайлентблок задней поперечной тяги',
    retailPriceKopecks: 68900,
    quantity: 5,
    deliveryDays: 0,
    isOriginal: false,
  },
  {
    brand: 'TOYOTA',
    article: '4851080494',
    name: 'Амортизатор подвески, оригинал',
    retailPriceKopecks: 2499000,
    quantity: 1,
    deliveryDays: 0,
    isOriginal: true,
  },
  {
    brand: 'KYB',
    article: '340086',
    name: 'Амортизатор передний, аналог усиленный',
    retailPriceKopecks: 1312000,
    quantity: 2,
    deliveryDays: 2,
    isOriginal: false,
  },
]

const SEARCH_RESULT = {
  availability: 'in_stock',
  offers: OFFERS,
  photo: null,
  yandexUrl: null,
  fetchedAt: '2026-12-18T08:05:00.000Z',
}

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>

function mockServer(handler: Handler): ReturnType<typeof vi.fn> {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/auth/me')) return Promise.resolve(json({ error: { code: 'UNAUTHENTICATED', message: 'Нужно войти' } }, 401))
    return Promise.resolve(handler(url, init ?? {}))
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

function requestUrl(call: unknown[]): URL {
  const raw = String(call[0])
  const relative = raw.includes('/api/site/v1') ? raw.slice(raw.indexOf('/api/site/v1')) : raw
  return new URL(relative, 'http://localhost')
}

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

it('leaves an old cart rollback-visible on read and retires it only after a real change', async () => {
  mockServer(() => json({}, 404))
  const key = 'autoparts-demo.invalid.v1'
  const item = { brand: 'TEST', article: 'LEGACY-1', name: 'Legacy part', priceKopecks: 1300, deliveryDays: 2, quantity: 1 }
  const original = JSON.stringify([item])
  window.localStorage.setItem(key, original)
  window.history.replaceState(null, '', '/cart')
  render(<App />)

  const plus = await screen.findByRole('button', { name: 'Увеличить количество' })
  expect(window.localStorage.getItem(key)).toBe(original)
  expect(window.localStorage.getItem(CART_STORAGE_KEY)).toBeNull()
  await userEvent.setup().click(plus)
  expect(window.localStorage.getItem(CART_STORAGE_KEY)).toBe(JSON.stringify([{ ...item, quantity: 2 }]))
  expect(window.localStorage.getItem(key)).toBeNull()
})

describe('App: публичный поиск запчастей для гостя', () => {
  it('гость открывает /catalog без входа: видит стартовую страницу поиска, а не CatalogGate', async () => {
    const mock = mockServer(() => json({}, 404))
    window.history.replaceState(null, '', '/catalog')
    render(<App />)

    expect(screen.getByRole('heading', { level: 1, name: 'Поиск запчастей' })).toBeTruthy()
    expect(screen.getByLabelText('Артикул или код детали')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Каталог доступен после входа' })).toBeNull()
    expect(await screen.findByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login')
    await waitFor(() => {
      const authCalls = mock.mock.calls.filter((call) => String(call[0]).includes('/auth/me'))
      expect(authCalls.length).toBeGreaterThan(0)
    })
  })

  it('гость открывает /catalog/search?article=...&brand=... без входа и получает выдачу', async () => {
    const mock = mockServer((url) => {
      if (url.includes('/catalog/search')) return json(SEARCH_RESULT)
      return json({ error: { code: 'NOT_FOUND', message: 'Нет такого маршрута' } }, 404)
    })
    window.history.replaceState(null, '', '/catalog/search?article=4851080494&brand=TOYOTA')
    render(<App />)

    expect(
      await screen.findByRole('heading', { level: 1, name: /TOYOTA\s+4851080494/ }),
    ).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Каталог доступен после входа' })).toBeNull()
    expect(await screen.findByRole('heading', { level: 2, name: 'Доступно у поставщиков' })).toBeTruthy()
    expect(await screen.findByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login')

    const searchCalls = mock.mock.calls.filter((call) => String(call[0]).includes('/catalog/search'))
    expect(searchCalls).toHaveLength(1)
    const url = requestUrl(searchCalls[0]!)
    expect(url.pathname).toBe('/api/site/v1/catalog/search')
    expect(url.searchParams.get('article')).toBe('4851080494')
    expect(url.searchParams.get('brand')).toBe('TOYOTA')
  })

  it('гость ищет с /catalog, добавляет предложение в локальную корзину — она сохраняется в localStorage', async () => {
    const user = userEvent.setup()
    const mock = mockServer((url) => {
      if (url.includes('/catalog/search')) return json(SEARCH_RESULT)
      return json({}, 404)
    })
    window.history.replaceState(null, '', '/catalog')
    const { container } = render(<App />)

    const pageForm = screen.getByRole('search', { name: 'Поиск запчастей по артикулу' })
    fireEvent.change(within(pageForm).getByLabelText('Артикул или код детали'), {
      target: { value: '4851080494' },
    })
    await user.click(within(pageForm).getByRole('button', { name: 'Найти' }))

    await waitFor(() =>
      expect(window.location.pathname + window.location.search).toBe(
        '/catalog/search?article=4851080494',
      ),
    )
    expect(
      await screen.findByRole('heading', { level: 1, name: /4851080494/ }),
    ).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Каталог доступен после входа' })).toBeNull()

    const row = container.querySelector('tr.sres-row[data-article="TAB-551"]') as HTMLElement
    expect(row).toBeTruthy()
    await user.click(within(row).getByRole('button', { name: /^Купить:/ }))

    expect(within(row).getByRole('button', { name: /^В корзине:/ })).toBeTruthy()
    expect(screen.getByText('Добавлено в корзину')).toBeTruthy()
    expect(screen.getByText('Febest TAB-551 · 1 шт.')).toBeTruthy()
    expect(within(screen.getByRole('navigation', { name: 'Разделы магазина' })).getByRole('link', { current: 'page' }).textContent).toBe('Поиск по артикулу')
    expect(await screen.findByLabelText('Товаров в корзине: 1')).toBeTruthy()
    await waitFor(() => {
      const stored = JSON.parse(window.localStorage.getItem(CART_STORAGE_KEY) ?? '[]') as unknown[]
      expect(stored).toEqual([
        {
          brand: 'Febest',
          article: 'TAB-551',
          name: 'Сайлентблок задней поперечной тяги',
          priceKopecks: 68900,
          availableQuantity: 5,
          deliveryDays: 0,
          quantity: 1,
        },
      ])
    })

    const searchCalls = mock.mock.calls.filter((call) => String(call[0]).includes('/catalog/search'))
    expect(requestUrl(searchCalls[0]!).searchParams.get('brand')).toBeNull()
  })

  it('/vehicle и /catalog/part по-прежнему требуют вход и показывают CatalogGate', async () => {
    mockServer(() => json({}, 404))
    window.history.replaceState(null, '', '/vehicle')
    const first = render(<App />)
    expect(
      await screen.findByRole('heading', { name: 'Войдите, чтобы воспользоваться ИИ-подбором' }),
    ).toBeTruthy()
    const vehicleGateLink = screen
      .getAllByRole('link', { name: 'Войти' })
      .find((link) => link.getAttribute('href')?.includes('returnTo='))
    expect(vehicleGateLink).toHaveAttribute('href', '/login?returnTo=%2Fvehicle')
    expect(screen.getByRole('link', { name: 'Регистрация' })).toHaveAttribute('href', '/register?returnTo=%2Fvehicle')
    expect(document.title).toBe('ИИ-подбор · AutoParts Demo')
    expect(first.container.querySelector('.header-action--cart')).toHaveAccessibleName('Корзина')
    first.unmount()

    window.history.replaceState(null, '', '/catalog/part/TOYOTA/4851080494')
    render(<App />)
    expect(
      await screen.findByRole('heading', { name: 'Войдите, чтобы открыть карточку детали' }),
    ).toBeTruthy()
    expect(document.title).toBe('Карточка детали · AutoParts Demo')
    const partGateLink = screen
      .getAllByRole('link', { name: 'Войти' })
      .find((link) => link.getAttribute('href')?.includes('returnTo='))
    expect(partGateLink).toHaveAttribute('href', '/login?returnTo=%2Fcatalog%2Fpart%2FTOYOTA%2F4851080494')
  })
})

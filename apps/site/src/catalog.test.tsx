import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SearchQueryForm } from './components/SearchQueryForm'
import { SEARCH_HISTORY_KEY, readSearchHistory } from './lib/search-history'
import {
  SiteApiError,
  getCatalogBrands,
  searchCatalog,
  type CatalogOffer,
  type CatalogResult,
} from './lib/site-api'
import { CatalogGate } from './pages/CatalogGate'
import { CatalogHomePage } from './pages/CatalogHomePage'
import { CatalogSearchPage } from './pages/CatalogSearchPage'

vi.mock('./lib/site-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/site-api')>()
  return { ...actual, searchCatalog: vi.fn(), getCatalogBrands: vi.fn() }
})

const mockSearch = vi.mocked(searchCatalog)
const mockBrands = vi.mocked(getCatalogBrands)

function makeOffers(): CatalogOffer[] {
  return [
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
      article: '340085',
      name: 'Амортизатор передний газомасляный',
      retailPriceKopecks: 1178400,
      quantity: 2,
      deliveryDays: 0,
      isOriginal: false,
    },
    {
      brand: 'TOYOTA',
      article: '4851080873',
      name: 'Амортизатор подвески, оригинал — замена',
      retailPriceKopecks: 1984000,
      quantity: 1,
      deliveryDays: 3,
      isOriginal: true,
    },
    {
      brand: 'Febest',
      article: 'TAB-552',
      name: 'Сайлентблок задней поперечной тяги',
      retailPriceKopecks: 75500,
      quantity: 9,
      deliveryDays: 1,
      isOriginal: false,
    },
  ]
}

function makeResult(overrides: Partial<CatalogResult> = {}): CatalogResult {
  return {
    availability: 'in_stock',
    offers: makeOffers(),
    photo: null,
    yandexUrl: null,
    fetchedAt: '2026-12-18T08:05:00.000Z',
    ...overrides,
  }
}

beforeEach(() => {
  mockSearch.mockReset()
  mockBrands.mockReset()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  window.history.replaceState(null, '', '/')
})

describe('CatalogHomePage: стартовая страница поиска', () => {
  it('показывает заголовок, форму поиска, подсказки и легенду без старой заглушки', () => {
    render(<CatalogHomePage onNavigate={() => undefined} />)

    expect(screen.getByRole('heading', { level: 1, name: 'Поиск запчастей' })).toBeTruthy()
    expect(screen.getByLabelText('Артикул или код детали')).toBeTruthy()
    expect(screen.getByLabelText('Бренд')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Найти' })).toBeTruthy()
    expect(screen.getByText(/Поиск точный: по паре «бренд \+ номер»/)).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Как работает поиск' })).toBeTruthy()
    expect(screen.getByText(/Сегодня — срок поставки по данным поставщика/)).toBeTruthy()
    expect(screen.getByText(/1–2 дня — ближайший транзит/)).toBeTruthy()
    expect(screen.getByText(/3–5 дней — поставка под заказ/)).toBeTruthy()
    expect(screen.getByText(/6\+ дней — дальняя поставка/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Подобрать по VIN или фото СТС' })).toHaveAttribute('href', '/vehicle')
    expect(screen.getByText(/Менеджер: \+7 000 000 00 00/)).toBeTruthy()
    // Старой заглушки и гейта больше нет
    expect(screen.queryByText(/Расширенный поиск/)).toBeNull()
    expect(screen.queryByText(/Мои заказы/)).toBeNull()
    expect(screen.queryByText(/Каталог доступен после входа/)).toBeNull()
    // Подсказки брендов не запрашиваются, пока артикул не введён
    expect(mockBrands).not.toHaveBeenCalled()
    expect(mockSearch).not.toHaveBeenCalled()
  })

  it('пустой артикул: не ведёт в поиск, показывает ошибку и фокус в поле', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    render(<CatalogHomePage onNavigate={onNavigate} />)

    await user.click(screen.getByRole('button', { name: 'Найти' }))

    expect(onNavigate).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Введите артикул или код детали.')
    expect(screen.getByLabelText('Артикул или код детали')).toHaveFocus()
  })

  it('ведёт на страницу результатов с артикулом и выбранным брендом', async () => {
    mockBrands.mockResolvedValue([
      { brand: 'KYB', count: 2, minRetailPriceKopecks: 1178400 },
      { brand: 'Febest', count: 1, minRetailPriceKopecks: 68900 },
    ])
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    render(<CatalogHomePage onNavigate={onNavigate} />)

    await user.type(screen.getByLabelText('Артикул или код детали'), '4851080494')
    const brandSelect = screen.getByLabelText('Бренд')
    await screen.findByRole('option', { name: 'KYB · 2 предложения' })
    await user.selectOptions(brandSelect, 'KYB')
    await user.click(screen.getByRole('button', { name: 'Найти' }))

    expect(onNavigate).toHaveBeenCalledTimes(1)
    expect(onNavigate).toHaveBeenCalledWith('/catalog/search?article=4851080494&brand=KYB')
  })

  it('без бренда ведёт с одним article', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    render(<CatalogHomePage onNavigate={onNavigate} />)

    await user.type(screen.getByLabelText('Артикул или код детали'), '0 986 494 585')
    await user.click(screen.getByRole('button', { name: 'Найти' }))

    expect(onNavigate).toHaveBeenCalledWith('/catalog/search?article=0+986+494+585')
  })

  it('показывает «Последние поиски» из localStorage и повторяет запрос по клику', async () => {
    window.localStorage.setItem(
      SEARCH_HISTORY_KEY,
      JSON.stringify([
        { article: '4851080494', brand: 'TOYOTA' },
        { article: 'TAB-551', brand: '' },
      ]),
    )
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    render(<CatalogHomePage onNavigate={onNavigate} />)

    expect(screen.getByRole('heading', { level: 2, name: 'Последние поиски' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /^TOYOTA.*4851080494/ }))
    expect(onNavigate).toHaveBeenCalledWith('/catalog/search?article=4851080494&brand=TOYOTA')
    await user.click(screen.getByRole('button', { name: 'TAB-551' }))
    expect(onNavigate).toHaveBeenCalledWith('/catalog/search?article=TAB-551')
  })

  it('битая история в localStorage не ломает стартовую страницу', () => {
    window.localStorage.setItem(SEARCH_HISTORY_KEY, '{broken json')
    render(<CatalogHomePage onNavigate={() => undefined} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Поиск запчастей' })).toBeTruthy()
    expect(screen.queryByText('Последние поиски')).toBeNull()
  })
})

describe('CatalogGate: возврат после входа', () => {
  it('по умолчанию ведёт в каталог, а для ИИ-подбора возвращает на /vehicle', () => {
    const first = render(<CatalogGate onNavigate={() => undefined} />)
    expect(screen.getByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login?returnTo=%2Fcatalog')
    first.unmount()

    render(<CatalogGate onNavigate={() => undefined} returnTo="/vehicle" />)
    expect(screen.getByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login?returnTo=%2Fvehicle')
  })
})

describe('SearchQueryForm: подсказки брендов', () => {
  it('запрашивает бренды после ввода артикула, показывает «BRAND · N предложений» и передаёт пару в onSearch', async () => {
    mockBrands.mockResolvedValue([
      { brand: 'KYB', count: 2, minRetailPriceKopecks: 1178400 },
      { brand: 'Febest', count: 1, minRetailPriceKopecks: 68900 },
    ])
    const onSearch = vi.fn()
    render(<SearchQueryForm onSearch={onSearch} />)

    const input = screen.getByLabelText('Артикул или код детали')
    fireEvent.change(input, { target: { value: '48' } })
    expect(mockBrands).not.toHaveBeenCalled()

    await waitFor(() => expect(mockBrands).toHaveBeenCalledTimes(1), { timeout: 2000 })
    expect(mockBrands).toHaveBeenCalledWith('48', expect.objectContaining({ signal: expect.any(AbortSignal) }))
    const kybOption = await screen.findByRole('option', { name: 'KYB · 2 предложения' })
    expect(kybOption).toHaveValue('KYB')
    expect(screen.getByRole('option', { name: 'Febest · 1 предложение' })).toHaveValue('Febest')
    expect(screen.getByRole('option', { name: 'Все бренды' })).toHaveValue('')

    fireEvent.change(screen.getByLabelText('Бренд'), { target: { value: 'Febest' } })
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }))
    expect(onSearch).toHaveBeenCalledWith('48', 'Febest')
  })

  it('debounce 400 мс и минимум 2 символа: короткий ввод не запрашивает подсказки, серия вводов — один запрос', async () => {
    vi.useFakeTimers()
    mockBrands.mockResolvedValue([{ brand: 'KYB', count: 3, minRetailPriceKopecks: 100 }])
    render(<SearchQueryForm onSearch={vi.fn()} />)
    const input = screen.getByLabelText('Артикул или код детали')

    fireEvent.change(input, { target: { value: '7' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600)
    })
    expect(mockBrands).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: '78' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(399)
    })
    expect(mockBrands).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: '789' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(399)
    })
    expect(mockBrands).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2)
    })
    expect(mockBrands).toHaveBeenCalledTimes(1)
    expect(mockBrands).toHaveBeenCalledWith('789', expect.anything())
    expect(screen.getByRole('option', { name: 'KYB · 3 предложения' })).toBeTruthy()
  })

  it('ошибку подсказок глотает молча: поиск продолжает работать, в списке только «Все бренды»', async () => {
    mockBrands.mockRejectedValue(new SiteApiError({ code: 'HTTP_500', message: 'Ошибка', status: 500 }))
    const onSearch = vi.fn()
    render(<SearchQueryForm onSearch={onSearch} />)

    fireEvent.change(screen.getByLabelText('Артикул или код детали'), { target: { value: '4851080494' } })
    await waitFor(() => expect(mockBrands).toHaveBeenCalledTimes(1), { timeout: 2000 })
    await act(async () => {
      await Promise.resolve()
    })
    const select = screen.getByLabelText('Бренд') as HTMLSelectElement
    await waitFor(() => expect(select).not.toHaveAttribute('aria-busy'))
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['Все бренды'])
    expect(screen.queryByRole('alert')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Найти' }))
    expect(onSearch).toHaveBeenCalledWith('4851080494', '')
  })

  it('сохраняет выбранный бренд отдельной опцией, если его нет в новых подсказках, и не дублирует бренд из подсказок', async () => {
    mockBrands.mockResolvedValue([{ brand: 'KYB', count: 2, minRetailPriceKopecks: 1178400 }])
    const first = render(<SearchQueryForm initialArticle="4851080494" initialBrand="TOYOTA" onSearch={vi.fn()} />)

    await waitFor(() => expect(mockBrands).toHaveBeenCalled(), { timeout: 2000 })
    const select = screen.getByLabelText('Бренд') as HTMLSelectElement
    await waitFor(() => expect(select.value).toBe('TOYOTA'))
    expect(screen.getByRole('option', { name: 'TOYOTA' })).toHaveValue('TOYOTA')
    expect(screen.getByRole('option', { name: 'KYB · 2 предложения' })).toHaveValue('KYB')
    first.unmount()

    mockBrands.mockClear()
    mockBrands.mockResolvedValue([
      { brand: 'TOYOTA', count: 4, minRetailPriceKopecks: 1984000 },
      { brand: 'KYB', count: 2, minRetailPriceKopecks: 1178400 },
    ])
    render(<SearchQueryForm initialArticle="4851080494" initialBrand="TOYOTA" onSearch={vi.fn()} />)
    await screen.findByRole('option', { name: 'TOYOTA · 4 предложения' }, { timeout: 2000 })
    const toyotaOptions = screen.getAllByRole('option').filter((option) => (option as HTMLOptionElement).value === 'TOYOTA')
    expect(toyotaOptions).toHaveLength(1)
    expect(screen.getByLabelText('Бренд')).toHaveValue('TOYOTA')
  })
})

describe('CatalogSearchPage: загрузка, ошибка, пустая выдача', () => {
  it('без артикула не запрашивает API и показывает подсказку', () => {
    render(
      <CatalogSearchPage article="" brand="" onNavigate={vi.fn()} onAddToCart={vi.fn()} />,
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Поиск по артикулу' })).toBeTruthy()
    expect(screen.getByText(/Введите артикул или OEM-номер детали/)).toBeTruthy()
    expect(mockSearch).not.toHaveBeenCalled()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('показывает честный статус загрузки «Ищем предложения…», затем результат и пишет историю', async () => {
    let resolveSearch!: (value: CatalogResult) => void
    mockSearch.mockReturnValue(
      new Promise<CatalogResult>((resolve) => {
        resolveSearch = resolve
      }),
    )
    render(
      <CatalogSearchPage
        article="4851080494"
        brand="TOYOTA"
        onNavigate={vi.fn()}
        onAddToCart={vi.fn()}
      />,
    )

    expect(screen.getByRole('status')).toHaveTextContent('Ищем предложения…')
    expect(mockSearch).toHaveBeenCalledTimes(1)
    expect(mockSearch).toHaveBeenCalledWith('4851080494', 'TOYOTA')

    await act(async () => {
      resolveSearch(makeResult())
    })

    expect(
      await screen.findByRole('heading', { level: 1, name: /TOYOTA\s+4851080494/ }),
    ).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Доступно у поставщиков' })).toBeTruthy()
    expect(screen.queryByText('Ищем предложения…')).toBeNull()
    expect(readSearchHistory()).toEqual([{ article: '4851080494', brand: 'TOYOTA' }])
    expect(screen.getByRole('heading', { level: 2, name: 'Последние поиски' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^TOYOTA.*4851080494/ })).toBeTruthy()
  })

  it('сетевая ошибка и ошибка сервера показывают сообщение и «Повторить», повтор загружает выдачу', async () => {
    const user = userEvent.setup()
    mockSearch
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new SiteApiError({ code: 'HTTP_500', message: 'Сервер временно недоступен. Попробуйте позже.', status: 500 }))
      .mockResolvedValueOnce(makeResult())
    render(
      <CatalogSearchPage article="4851080494" brand="" onNavigate={vi.fn()} onAddToCart={vi.fn()} />,
    )

    const firstAlert = await screen.findByRole('alert')
    expect(firstAlert).toHaveTextContent('Нет связи с сайтом. Проверьте интернет и повторите.')
    expect(screen.getByRole('heading', { level: 1, name: 'Не удалось загрузить предложения' })).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Сервер временно недоступен. Попробуйте позже.'),
    )
    expect(mockSearch).toHaveBeenCalledTimes(2)

    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { level: 1, name: /4851080494/ })).toBeTruthy()
    expect(mockSearch).toHaveBeenCalledTimes(3)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('пустой offers: VIN/менеджер-фолбэк вместо таблицы и фильтров', async () => {
    mockSearch.mockResolvedValue(makeResult({ offers: [] }))
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    render(
      <CatalogSearchPage article="00000" brand="TOYOTA" onNavigate={onNavigate} onAddToCart={vi.fn()} />,
    )

    expect(
      await screen.findByRole('heading', { level: 2, name: 'По артикулу ничего не нашли' }),
    ).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: /TOYOTA\s+00000/ })).toBeTruthy()
    expect(document.querySelector('.sres-head__meta')).toHaveTextContent('0 предложений')
    expect(screen.getByText(/среди доступных поставщиков предложений нет/)).toBeTruthy()
    const cta = screen.getByRole('link', { name: 'Подобрать по VIN или фото СТС' })
    expect(cta).toHaveAttribute('href', '/vehicle')
    const phone = screen.getByRole('link', { name: /Позвонить менеджеру \+7 000 000 00 00/ })
    expect(phone).toHaveAttribute('href', "#demo-contact")
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('button', { name: /Фильтры/ })).toBeNull()
    expect(screen.queryByText('Лучшая цена')).toBeNull()

    await user.click(cta)
    expect(onNavigate).toHaveBeenCalledWith('/vehicle')
  })

  it('отправка формы с новым запросом ведёт через onNavigate, а повтор того же — перезапрашивает', async () => {
    mockSearch.mockResolvedValue(makeResult())
    mockBrands.mockResolvedValue([{ brand: 'Febest', count: 1, minRetailPriceKopecks: 75500 }])
    const onNavigate = vi.fn()
    render(
      <CatalogSearchPage article="4851080494" brand="" onNavigate={onNavigate} onAddToCart={vi.fn()} />,
    )
    await screen.findByRole('heading', { level: 1, name: /4851080494/ })

    const submit = screen.getByRole('button', { name: 'Найти' })
    fireEvent.click(submit)
    await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(2))
    expect(onNavigate).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Артикул или код детали'), { target: { value: 'TAB-551' } })
    await screen.findByRole('option', { name: 'Febest · 1 предложение' }, { timeout: 2000 })
    fireEvent.change(screen.getByLabelText('Бренд'), { target: { value: 'Febest' } })
    fireEvent.click(submit)
    expect(onNavigate).toHaveBeenCalledWith('/catalog/search?article=TAB-551&brand=Febest')
  })

  it('чипы истории на странице результата показывают прошлые поиски и ведут по клику', async () => {
    window.localStorage.setItem(
      SEARCH_HISTORY_KEY,
      JSON.stringify([{ article: 'TAB-551', brand: 'Febest' }]),
    )
    mockSearch.mockResolvedValue(makeResult())
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    render(
      <CatalogSearchPage article="4851080494" brand="" onNavigate={onNavigate} onAddToCart={vi.fn()} />,
    )
    await screen.findByRole('heading', { level: 1, name: /4851080494/ })

    // Успешный поиск добавлен в начало истории
    expect(readSearchHistory()).toEqual([
      { article: '4851080494', brand: '' },
      { article: 'TAB-551', brand: 'Febest' },
    ])
    await user.click(screen.getByRole('button', { name: /Febest.*TAB-551/ }))
    expect(onNavigate).toHaveBeenCalledWith('/catalog/search?article=TAB-551&brand=Febest')
  })
})

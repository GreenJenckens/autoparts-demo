import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  getAiSelectionStatus: vi.fn(),
  runAiSelection: vi.fn(),
}))

vi.mock('./lib/site-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/site-api')>()
  return {
    ...actual,
    getAiSelectionStatus: (...args: unknown[]) => api.getAiSelectionStatus(...args),
    runAiSelection: (...args: unknown[]) => api.runAiSelection(...args),
    sitePhotoUrl: (sha256: string) => `/api/site/v1/photos/${encodeURIComponent(sha256)}`,
  }
})

import { AiSelectionPage } from './pages/AiSelectionPage'
import {
  SiteApiError,
  formatSiteRub,
  type AiAnalogGroup,
  type AiSelectionResult,
  type AiSelectionStatus,
} from './lib/site-api'

const VIN = '000DEMAE8T0000005'

const STATUS: AiSelectionStatus = {
  available: true,
  model: 'deepseek-flash-4.1',
  modelLabel: 'DeepSeek Flash 4.1',
  inputModes: ['vin', 'photo'],
  photo: { maxBytes: 8 * 1024 * 1024, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] },
  query: { minLength: 2, maxLength: 300 },
}

const BEST_FILTER = {
  brand: 'TOYOTA',
  article: '04152-YZZA1',
  name: 'Фильтр масляный',
  retailPriceKopecks: 129000,
  quantity: 3,
  deliveryDays: 1,
  isOriginal: true,
}

const MANN_FILTER = {
  ...BEST_FILTER,
  brand: 'MANN',
  article: 'W 610/9',
  name: 'Фильтр масляный MANN',
  retailPriceKopecks: 89000,
  quantity: 0,
  deliveryDays: 5,
  isOriginal: false,
}

const PADS_OFFER = {
  brand: 'NISSAN',
  article: 'AY040-NS028',
  name: 'Колодки тормозные передние',
  retailPriceKopecks: 249000,
  quantity: 0,
  deliveryDays: 5,
  isOriginal: false,
}

const FILTER_ITEM = {
  id: 'item-1',
  brand: 'TOYOTA',
  article: '04152-YZZA1',
  name: 'Фильтр масляный',
  kind: 'oem' as const,
  reason: 'Подходит для планового ТО двигателя 1.8',
  confidence: 'high' as const,
  availability: 'in_stock' as const,
  offers: [MANN_FILTER, BEST_FILTER],
  bestOffer: BEST_FILTER,
  photo: { sha256: 'abc123', mime: 'image/jpeg' },
  yandexUrl: 'https://yandex.ru/search/?text=04152-YZZA1',
}

const PADS_ITEM = {
  id: 'item-2',
  brand: 'NISSAN',
  article: 'AY040-NS028',
  name: 'Колодки тормозные передние',
  kind: 'aftermarket' as const,
  reason: 'Аналог с подходящими характеристиками',
  confidence: 'medium' as const,
  availability: 'order' as const,
  offers: [PADS_OFFER],
  bestOffer: PADS_OFFER,
  photo: null,
  yandexUrl: null,
}

const RESULT: AiSelectionResult = {
  requestId: 'req-1',
  model: 'deepseek-flash-4.1',
  modelLabel: 'DeepSeek Flash 4.1',
  inputType: 'vin',
  vehicle: {
    vinMasked: '000DEMAE*********',
    make: 'Toyota',
    model: 'Corolla',
    year: 2012,
    engine: '1.8 л',
    bodyType: 'Седан',
    confidence: 'high',
    notes: ['VIN распознан полностью'],
  },
  query: 'масляный фильтр',
  items: [FILTER_ITEM, PADS_ITEM],
  warnings: ['Цены и наличие проверены на момент запроса'],
  fetchedAt: '2026-12-17T02:45:00.000Z',
}

function renderPage() {
  const props = {
    onNavigate: vi.fn(),
    onUnauthorized: vi.fn(),
    onAddToCart: vi.fn(),
  }
  render(<AiSelectionPage {...props} />)
  return props
}

async function fillVinForm(user: ReturnType<typeof userEvent.setup>, query = 'масляный фильтр'): Promise<void> {
  await user.type(screen.getByLabelText(/VIN автомобиля/), VIN)
  await user.type(screen.getByLabelText(/Что нужно подобрать/), query)
}

beforeEach(() => {
  api.getAiSelectionStatus.mockReset()
  api.runAiSelection.mockReset()
  api.getAiSelectionStatus.mockResolvedValue(STATUS)
  Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:preview-1'), configurable: true, writable: true })
  Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true, writable: true })
})

describe('AiSelectionPage: доступность сервиса', () => {
  it('показывает загрузку статуса, затем hero, бейдж модели и форму с непредустановленным согласием', async () => {
    let resolveStatus!: (status: AiSelectionStatus) => void
    api.getAiSelectionStatus.mockReturnValue(new Promise<AiSelectionStatus>((resolve) => { resolveStatus = resolve }))
    renderPage()

    expect(screen.getByRole('heading', { level: 1, name: 'Подберём запчасти по автомобилю' })).toBeTruthy()
    expect(screen.getByText('AutoPartsDemo AI')).toBeTruthy()
    expect(screen.getByText('Проверяем доступность ИИ-подбора…')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Подобрать с ИИ/ })).toBeNull()

    await act(async () => { resolveStatus(STATUS) })

    expect(await screen.findByRole('button', { name: /Подобрать с ИИ/ })).toBeTruthy()
    expect(screen.getByText('DeepSeek Flash 4.1')).toBeTruthy()
    const consent = screen.getByRole('checkbox', { name: /Даю отдельное согласие на передачу данных для ИИ-подбора/ })
    expect(consent).not.toBeChecked()
    const vin = screen.getByLabelText(/VIN автомобиля/)
    expect(vin).toHaveAttribute('placeholder', 'Например, 000DEMAE…')
    expect(screen.getByLabelText(/Что нужно подобрать/)).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'По VIN' })).toBeChecked()
  })

  it('при available=false честно показывает недоступность, не даёт форму и ведёт в каталог/на главную', async () => {
    api.getAiSelectionStatus.mockResolvedValue({ ...STATUS, available: false })
    const props = renderPage()

    expect(await screen.findByRole('heading', { name: 'ИИ-подбор временно недоступен' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Подобрать с ИИ/ })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText(/Сервис DeepSeek Flash 4.1 сейчас не подключён или временно недоступен/)).toBeTruthy()
    expect(screen.queryByText(/Фильтр масляный/)).toBeNull()

    const catalogLink = screen.getByRole('link', { name: 'Найти по артикулу в каталоге' })
    expect(catalogLink).toHaveAttribute('href', '/catalog')
    const homeLink = screen.getByRole('link', { name: 'На главную' })
    expect(homeLink).toHaveAttribute('href', '/')
    await userEvent.setup().click(homeLink)
    expect(props.onNavigate).toHaveBeenCalledWith('/')
    expect(api.runAiSelection).not.toHaveBeenCalled()
  })

  it('ошибка проверки статуса показывает alert и позволяет повторить запрос', async () => {
    api.getAiSelectionStatus.mockRejectedValueOnce(new SiteApiError({ code: 'HTTP_503', message: 'Сервис недоступен', status: 503 }))
    api.getAiSelectionStatus.mockResolvedValueOnce(STATUS)
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Не удалось проверить доступность ИИ-подбора' })).toBeTruthy()
    const retry = screen.getByRole('button', { name: 'Повторить' })
    await userEvent.setup().click(retry)

    expect(await screen.findByRole('button', { name: /Подобрать с ИИ/ })).toBeTruthy()
    expect(api.getAiSelectionStatus).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('heading', { name: 'Не удалось проверить доступность ИИ-подбора' })).toBeNull()
  })
})

describe('AiSelectionPage: валидация формы', () => {
  it('пустая форма: ошибки VIN, запроса и согласия; API не вызывается', async () => {
    const user = userEvent.setup()
    renderPage()
    const submit = await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await user.click(submit)

    expect(screen.getByText('Укажите VIN автомобиля.')).toBeTruthy()
    expect(screen.getByText('Опишите, что нужно подобрать.')).toBeTruthy()
    expect(screen.getByText('Нужно согласие на ИИ-обработку данных')).toBeTruthy()
    expect(api.runAiSelection).not.toHaveBeenCalled()
  })

  it('VIN: 17 символов, без I/O/Q, авто-верхний регистр и удаление пробелов', async () => {
    const user = userEvent.setup()
    renderPage()
    const submit = await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    const vin = screen.getByLabelText(/VIN автомобиля/)

    await user.type(vin, '000demae8t000000')
    expect(vin).toHaveValue('000DEMAE8T000000')
    await user.click(submit)
    expect(screen.getByText('VIN должен состоять из 17 символов — сейчас 16.')).toBeTruthy()
    expect(vin).toHaveAttribute('aria-invalid', 'true')

    await user.clear(vin)
    await user.type(vin, '000demae8t000000i')
    await user.click(submit)
    expect(screen.getByText('В VIN допустимы латинские буквы и цифры, без I, O и Q.')).toBeTruthy()

    await user.clear(vin)
    await user.type(vin, '000de mae 8t0000005')
    expect(vin).toHaveValue(VIN)
    expect(api.runAiSelection).not.toHaveBeenCalled()
  })

  it('запрос: минимум 2 символа и максимум 300, счётчик и ошибка длины', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await user.type(screen.getByLabelText(/VIN автомобиля/), VIN)
    const query = screen.getByLabelText(/Что нужно подобрать/)
    const submit = screen.getByRole('button', { name: /Подобрать с ИИ/ })

    await user.type(query, 'а')
    expect(screen.getByText('1 / 300')).toBeTruthy()
    await user.click(submit)
    expect(screen.getByText('Опишите, что нужно подобрать — минимум 2 символа.')).toBeTruthy()

    fireEvent.change(query, { target: { value: 'а'.repeat(301) } })
    expect(screen.getByText('301 / 300')).toBeTruthy()
    await user.click(submit)
    expect(screen.getByText('Слишком длинный запрос: сократите до 300 символов.')).toBeTruthy()
    expect(api.runAiSelection).not.toHaveBeenCalled()
  })
})

describe('AiSelectionPage: успешный подбор по VIN', () => {
  it('показывает стадии, затем результат с ценой/наличием/уверенностью, кладёт bestOffer в корзину и сбрасывает согласие', async () => {
    const user = userEvent.setup()
    let resolveRun!: (result: AiSelectionResult) => void
    api.runAiSelection.mockReturnValue(new Promise<AiSelectionResult>((resolve) => { resolveRun = resolve }))
    const props = renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })

    await fillVinForm(user)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))

    expect(api.runAiSelection).toHaveBeenCalledTimes(1)
    expect(api.runAiSelection).toHaveBeenCalledWith(
      { inputType: 'vin', vin: VIN, query: 'масляный фильтр', consent: true },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )

    const pendingButton = screen.getByRole('button', { name: /Подбираем…/ })
    expect(pendingButton).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Расшифровываем VIN и данные автомобиля…')
    expect(screen.getByText('ИИ рассуждает, ищет OEM-номера и кроссы FAPI…')).toBeTruthy()
    expect(screen.getByText('Проверяем предложения поставщиков…')).toBeTruthy()
    expect(
      screen.getByText('ИИ рассуждает и проверяет источники — это может занять до 2–3 минут.'),
    ).toBeTruthy()
    expect(
      screen.getAllByText(/ИИ рассуждает и проверяет источники — это может занять до 2–3 минут/).length,
    ).toBeGreaterThan(0)
    expect(document.body.textContent).not.toMatch(/\d+\s?%/)

    // Повторная отправка во время запроса заблокирована.
    fireEvent.submit(pendingButton.closest('form') as HTMLFormElement)
    expect(api.runAiSelection).toHaveBeenCalledTimes(1)

    await act(async () => { resolveRun(RESULT) })

    expect(await screen.findByRole('heading', { name: 'Варианты для Toyota Corolla' })).toBeTruthy()
    expect(screen.getByText(/Найдено позиций/).textContent).toContain('2')
    expect(screen.getByRole('heading', { name: 'Toyota Corolla, 2012' })).toBeTruthy()
    expect(screen.getByText('000DEMAE*********')).toBeTruthy()
    expect(screen.getAllByText('VIN').length).toBeGreaterThan(0)
    expect(screen.getByText('1.8 л')).toBeTruthy()
    expect(screen.getByText('Седан')).toBeTruthy()
    expect(screen.getByText('VIN распознан полностью')).toBeTruthy()
    expect(screen.getByText('Цены и наличие проверены на момент запроса')).toBeTruthy()

    // Карточка оригинальной детали с фото и лучшим предложением.
    expect(screen.getByRole('heading', { name: 'Фильтр масляный' })).toBeTruthy()
    expect(screen.getByText('TOYOTA')).toBeTruthy()
    expect(screen.getByText('04152-YZZA1')).toBeTruthy()
    expect(screen.getByText('Оригинал (OEM)')).toBeTruthy()
    expect(screen.getByText('Уверенность ИИ: высокая')).toBeTruthy()
    expect(screen.getAllByText(/Почему подходит:/)).toHaveLength(2)
    expect(screen.getByText(/Подходит для планового ТО двигателя 1.8/)).toBeTruthy()
    const prices = Array.from(document.querySelectorAll('.ai-item__price')).map((node) => node.textContent)
    expect(prices).toContain(formatSiteRub(129000))
    expect(prices).not.toContain(formatSiteRub(89000))
    expect(screen.getByText('В наличии: 3 шт.')).toBeTruthy()
    expect(screen.getByText('Ещё предложений: 1')).toBeTruthy()
    const photo = screen.getByAltText('Фото TOYOTA 04152-YZZA1')
    expect(photo).toHaveAttribute('src', '/api/site/v1/photos/abc123')

    // Карточка аналога без фото.
    expect(screen.getByRole('heading', { name: 'Колодки тормозные передние' })).toBeTruthy()
    expect(screen.getByText('Аналог')).toBeTruthy()
    expect(screen.getByText('Уверенность ИИ: средняя')).toBeTruthy()
    expect(screen.getByText('Под заказ · 5 дн.')).toBeTruthy()
    expect(screen.getByText('Фото по запросу')).toBeTruthy()
    expect(prices).toContain(formatSiteRub(249000))

    // Дисклеймер и модель.
    expect(screen.getByText(/ИИ подбирает предварительно: перед покупкой сверьте применимость детали по VIN или номеру у менеджера/)).toBeTruthy()
    expect(screen.getByText(/из предложений поставщиков на момент проверки/)).toBeTruthy()
    expect(screen.getByText(/Модель: DeepSeek Flash 4.1\. Ответ ИИ может содержать ошибки\./)).toBeTruthy()
    expect(screen.getByText('Высокая уверенность ИИ')).toBeTruthy()

    // В корзину уходит именно bestOffer (TOYOTA), а не первый в массиве аналог MANN.
    const addButton = screen.getByRole('button', { name: 'Добавить TOYOTA 04152-YZZA1 в корзину' })
    await user.click(addButton)
    expect(props.onAddToCart).toHaveBeenCalledTimes(1)
    expect(props.onAddToCart).toHaveBeenCalledWith({
      brand: 'TOYOTA',
      article: '04152-YZZA1',
      name: 'Фильтр масляный',
      priceKopecks: 129000,
      availableQuantity: 3,
      deliveryDays: 1,
      quantity: 1,
    })
    expect(screen.getByText('Добавлено в корзину')).toBeTruthy()

    // Ссылка «Все предложения» ведёт в карточку каталога через onNavigate.
    const allOffers = screen.getAllByRole('link', { name: 'Все предложения' })[0] as HTMLAnchorElement
    expect(allOffers.getAttribute('href')).toBe('/catalog/part/TOYOTA/04152-YZZA1')
    await user.click(allOffers)
    expect(props.onNavigate).toHaveBeenCalledWith('/catalog/part/TOYOTA/04152-YZZA1')

    // Согласие сброшено после ответа: без новой галочки повторный запрос не уходит.
    const consent = screen.getByRole('checkbox') as HTMLInputElement
    expect(consent).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))
    expect(await screen.findByText('Нужно согласие на ИИ-обработку данных')).toBeTruthy()
    expect(api.runAiSelection).toHaveBeenCalledTimes(1)

    // Новая галочка — новый запрос; после него согласие снова снимается.
    await user.click(consent)
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))
    await waitFor(() => expect(api.runAiSelection).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeChecked())
    expect(props.onUnauthorized).not.toHaveBeenCalled()
  })

  it('стадии переключаются по таймеру, без процентов и выдуманного прогресса', async () => {
    vi.useFakeTimers()
    try {
      api.runAiSelection.mockReturnValue(new Promise<AiSelectionResult>(() => undefined))
      render(
        <AiSelectionPage onNavigate={vi.fn()} onUnauthorized={vi.fn()} onAddToCart={vi.fn()} />,
      )
      await act(async () => { await Promise.resolve() })
      fireEvent.change(screen.getByLabelText(/VIN автомобиля/), { target: { value: VIN } })
      fireEvent.change(screen.getByLabelText(/Что нужно подобрать/), { target: { value: 'масляный фильтр' } })
      fireEvent.click(screen.getByRole('checkbox'))
      fireEvent.submit(screen.getByRole('button', { name: /Подобрать с ИИ/ }).closest('form') as HTMLFormElement)

      expect(screen.getByRole('status')).toHaveTextContent('Расшифровываем VIN и данные автомобиля…')
      await act(async () => { vi.advanceTimersByTime(1100) })
      expect(screen.getByRole('status')).toHaveTextContent('ИИ рассуждает, ищет OEM-номера и кроссы FAPI…')
      await act(async () => { vi.advanceTimersByTime(1700) })
      expect(screen.getByRole('status')).toHaveTextContent('Проверяем предложения поставщиков…')
      expect(document.body.textContent).not.toMatch(/\d+\s?%/)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('AiSelectionPage: как проверялся подбор (research)', () => {
  const RESEARCH: NonNullable<AiSelectionResult['research']> = {
    reasoningEnabled: true,
    steps: 4,
    toolCalls: 6,
    toolsUsed: ['decode_vin', 'web_search', 'fapi_get_crosses', 'check_offers'],
    sources: [
      { title: 'Каталог OEM-номеров', url: 'https://catalog.example.com/oem' },
      { title: '', url: 'https://no-title.example.org/page' },
      { title: 'JS-ссылка', url: 'javascript:alert(1)' },
      { title: 'Повтор', url: 'https://catalog.example.com/oem' },
      { title: 'FTP', url: 'ftp://files.example.com/a' },
      { title: 'Второй источник', url: 'https://second.example.net/a' },
      { title: 'Третий', url: 'https://third.example.net/a' },
      { title: 'Четвёртый', url: 'https://fourth.example.net/a' },
      { title: 'Пятый', url: 'https://fifth.example.net/a' },
      { title: 'Шестой', url: 'https://sixth.example.net/a' },
      { title: 'Седьмой', url: 'https://seventh.example.net/a' },
      { title: 'Восьмой', url: 'https://eighth.example.net/a' },
    ],
    reasoningTokens: 980,
    fapiCredits: 3,
  }

  async function submitWithResearch(
    user: ReturnType<typeof userEvent.setup>,
    research: AiSelectionResult['research'],
  ): Promise<HTMLElement> {
    api.runAiSelection.mockResolvedValue({ ...RESULT, research })
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await fillVinForm(user)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))
    expect(await screen.findByRole('heading', { name: 'Варианты для Toyota Corolla' })).toBeTruthy()
    return document.querySelector('.ai-research') as HTMLElement
  }

  it('показывает только использованные инструменты, шаги/инструменты и до 8 безопасных источников', async () => {
    const user = userEvent.setup()
    const block = await submitWithResearch(user, RESEARCH)

    expect(block).toBeTruthy()
    expect(screen.getByRole('heading', { level: 3, name: 'Как проверялся подбор' })).toBeTruthy()
    const text = (block.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
    expect(text).toContain('Рассуждения включены · шагов: 4 · инструментов: 6')
    expect(text).toContain('VIN-декодер')
    expect(text).toContain('Поиск в интернете')
    expect(text).toContain('FAPI-кроссы')
    expect(text).toContain('Проверка предложений')
    expect(text).not.toContain('Чтение страниц')
    expect(text).not.toContain('кредит')

    const tools = Array.from(block.querySelectorAll('.ai-research__tool')).map((node) => node.textContent)
    expect(tools).toEqual(['VIN-декодер', 'Поиск в интернете', 'FAPI-кроссы', 'Проверка предложений'])

    const links = Array.from(block.querySelectorAll<HTMLAnchorElement>('.ai-research__source'))
    expect(links).toHaveLength(8)
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://catalog.example.com/oem',
      'https://no-title.example.org/page',
      'https://second.example.net/a',
      'https://third.example.net/a',
      'https://fourth.example.net/a',
      'https://fifth.example.net/a',
      'https://sixth.example.net/a',
      'https://seventh.example.net/a',
    ])
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    }
    expect(links[0]).toHaveTextContent('Каталог OEM-номеров')
    expect(links[1]).toHaveTextContent('no-title.example.org')
    expect(block.querySelector('a[href^="javascript"]')).toBeNull()
    expect(block.innerHTML).not.toContain('javascript:')
    expect(block.innerHTML).not.toContain('ftp://')
    expect(screen.getByRole('heading', { level: 4, name: 'Источники' })).toBeTruthy()
    expect(screen.getByRole('list', { name: 'Источники' })).toBeTruthy()
  })

  it('без research блока нет — старые ответы работают как раньше', async () => {
    const user = userEvent.setup()
    api.runAiSelection.mockResolvedValue(RESULT)
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await fillVinForm(user)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))
    expect(await screen.findByRole('heading', { name: 'Варианты для Toyota Corolla' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Как проверялся подбор' })).toBeNull()
    expect(document.querySelector('.ai-research')).toBeNull()
  })

  it('research с пустым toolsUsed не рисует пустую коробку даже при наличии sources', async () => {
    const user = userEvent.setup()
    await submitWithResearch(user, {
      ...RESEARCH,
      toolsUsed: [],
      sources: [{ title: 'Пример', url: 'https://example.com/' }],
    })
    expect(screen.queryByRole('heading', { name: 'Как проверялся подбор' })).toBeNull()
    expect(screen.queryByText('Источники')).toBeNull()
    expect(document.querySelector('.ai-research')).toBeNull()
  })
})

describe('AiSelectionPage: фото СТС', () => {
  it('принимает PNG, показывает превью, валидирует тип/размер и отправляет base64 без data-префикса', async () => {
    const user = userEvent.setup()
    api.runAiSelection.mockResolvedValue({ ...RESULT, requestId: 'req-photo', inputType: 'photo' })
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })

    await user.click(screen.getByRole('radio', { name: /Фото СТС/ }))
    expect(screen.getByRole('radio', { name: /Фото СТС/ })).toBeChecked()
    expect(screen.queryByLabelText(/VIN автомобиля/)).toBeNull()

    const input = screen.getByLabelText(/Фото СТС/, { selector: 'input[type="file"]' }) as HTMLInputElement
    expect(input).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp')
    expect(input).not.toHaveAttribute('capture')
    expect(screen.getByText(/Сфотографируйте фрагмент СТС с VIN и характеристиками автомобиля/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Удалить фото' })).toBeNull()

    await user.type(screen.getByLabelText(/Что нужно подобрать/), 'масляный фильтр')

    // Без фото отправка заблокирована.
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))
    expect(await screen.findByText(/Добавьте фото СТС/)).toBeTruthy()
    expect(api.runAiSelection).not.toHaveBeenCalled()

    // Неверный MIME-тип, даже с расширением .jpg.
    const wrongType = new File([new Uint8Array([1, 2, 3])], 'stc.jpg', { type: 'application/pdf' })
    fireEvent.change(input, { target: { files: [wrongType] } })
    expect(await screen.findByText('Поддерживаются JPEG, PNG или WebP до 8 МБ')).toBeTruthy()
    expect(screen.queryByAltText('Предпросмотр фото СТС')).toBeNull()

    // Файл больше 8 МБ.
    const tooBig = new File([new Uint8Array([137, 80, 78, 71])], 'big.png', { type: 'image/png' })
    Object.defineProperty(tooBig, 'size', { value: 8 * 1024 * 1024 + 1 })
    fireEvent.change(input, { target: { files: [tooBig] } })
    expect(await screen.findByText('Поддерживаются JPEG, PNG или WebP до 8 МБ')).toBeTruthy()
    expect(screen.queryByAltText('Предпросмотр фото СТС')).toBeNull()

    // Корректный PNG.
    const png = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])], 'stc.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [png] } })
    const preview = await screen.findByAltText('Предпросмотр фото СТС')
    expect(preview).toHaveAttribute('src', 'blob:preview-1')
    expect(screen.getByText('stc.png')).toBeTruthy()
    expect(screen.getByText(/PNG/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Заменить' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Удалить фото' })).toBeTruthy()
    expect(screen.queryByText('Поддерживаются JPEG, PNG или WebP до 8 МБ')).toBeNull()

    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))
    await waitFor(() => expect(api.runAiSelection).toHaveBeenCalledTimes(1))
    const payload = api.runAiSelection.mock.calls[0]?.[0] as {
      inputType: string
      image: { mediaType: string; dataBase64: string }
      query: string
      consent: boolean
    }
    expect(payload.inputType).toBe('photo')
    expect(payload.query).toBe('масляный фильтр')
    expect(payload.consent).toBe(true)
    expect(payload).not.toHaveProperty('vin')
    expect(payload.image.mediaType).toBe('image/png')
    expect(payload.image.dataBase64.length).toBeGreaterThan(0)
    expect(payload.image.dataBase64.startsWith('data:')).toBe(false)

    expect(await screen.findByRole('heading', { name: 'Варианты для Toyota Corolla' })).toBeTruthy()
    expect(screen.getByRole('checkbox')).not.toBeChecked()
  })

  it('при смене VIN и фото React не переиспользует текстовое поле как выбор файла', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    const vin = screen.getByLabelText(/VIN автомобиля/)
    await user.click(screen.getByRole('radio', { name: /Фото СТС/ }))
    const file = screen.getByLabelText(/Фото СТС/, { selector: 'input[type="file"]' })
    expect(file).not.toBe(vin)
    await user.click(screen.getByRole('radio', { name: 'По VIN' }))
    expect(screen.getByLabelText(/VIN автомобиля/)).not.toBe(file)
  })

  it('поддерживает drag&drop, удаление и замену фото', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <AiSelectionPage onNavigate={vi.fn()} onUnauthorized={vi.fn()} onAddToCart={vi.fn()} />,
    )
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await user.click(screen.getByRole('radio', { name: /Фото СТС/ }))

    const dropzone = container.querySelector('.ai-dropzone') as HTMLElement
    const jpeg = new File([new Uint8Array([255, 216, 255, 224])], 'stс.jpeg', { type: 'image/jpeg' })
    fireEvent.dragOver(dropzone, { dataTransfer: { files: [jpeg] } })
    expect(dropzone.className).toContain('is-dragging')
    fireEvent.drop(dropzone, { dataTransfer: { files: [jpeg] } })
    expect(await screen.findByAltText('Предпросмотр фото СТС')).toBeTruthy()
    expect(screen.getByText('stс.jpeg')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Удалить фото' }))
    expect(screen.queryByAltText('Предпросмотр фото СТС')).toBeNull()
    expect(screen.getByText('Перетащите фото СТС сюда')).toBeTruthy()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-1')
  })
})

describe('AiSelectionPage: пустой результат, наличие и ошибки', () => {
  it('пустой результат: честная заглушка без фейковых деталей, «Изменить запрос» фокусирует поле', async () => {
    const user = userEvent.setup()
    api.runAiSelection.mockResolvedValue({
      ...RESULT,
      requestId: 'req-empty',
      vehicle: {
        vinMasked: null,
        make: null,
        model: null,
        year: null,
        engine: null,
        bodyType: null,
        confidence: 'low',
        notes: [],
      },
      items: [],
      warnings: ['Не удалось уверенно распознать модель по фото'],
    })
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await fillVinForm(user)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))

    expect(await screen.findByRole('heading', { name: 'ИИ не нашёл позиции с подтверждённой ценой и наличием' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Автомобиль не определён' })).toBeTruthy()
    expect(screen.getByText('VIN скрыт')).toBeTruthy()
    expect(screen.getByText('Требует проверки')).toBeTruthy()
    expect(screen.getByText('Не удалось уверенно распознать модель по фото')).toBeTruthy()
    expect(screen.getByText(/уточнить запрос — например, указать название детали или двигатель/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /В корзину/ })).toBeNull()
    expect(screen.getByRole('link', { name: 'Поиск по артикулу' })).toHaveAttribute('href', '/catalog')

    await user.click(screen.getByRole('button', { name: 'Изменить запрос' }))
    expect(screen.getByLabelText(/Что нужно подобрать/)).toHaveFocus()
    expect(screen.getByRole('checkbox')).not.toBeChecked()
  })

  it('правила наличия для bestOffer и фолбэк «Фото по запросу» при ошибке загрузки картинки', async () => {
    const user = userEvent.setup()
    const withOffer = (id: string, article: string, quantity: number, deliveryDays: number) => {
      const offer = { ...BEST_FILTER, article, quantity, deliveryDays }
      return { ...FILTER_ITEM, id, article, offers: [offer], bestOffer: offer }
    }
    api.runAiSelection.mockResolvedValue({
      ...RESULT,
      requestId: 'req-availability',
      items: [
        withOffer('a', 'A-1', 2, 4),
        withOffer('b', 'B-2', 0, 0),
        withOffer('c', 'C-3', 1, 0),
      ],
    })
    const { container } = render(
      <AiSelectionPage onNavigate={vi.fn()} onUnauthorized={vi.fn()} onAddToCart={vi.fn()} />,
    )
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await fillVinForm(user)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))

    expect(await screen.findByText('Под заказ · 4 дн.')).toBeTruthy()
    expect(screen.getByText('Уточняйте наличие')).toBeTruthy()
    expect(screen.getByText('В наличии: 1 шт.')).toBeTruthy()
    expect(screen.queryByText('Фото по запросу')).toBeNull()

    const photos = container.querySelectorAll<HTMLImageElement>('.ai-item__media img')
    expect(photos).toHaveLength(3)
    const firstPhoto = photos[0]
    if (firstPhoto) fireEvent.error(firstPhoto)
    expect(screen.getByText('Фото по запросу')).toBeTruthy()
    expect(container.querySelectorAll('.ai-item__media img')).toHaveLength(2)
    const yandex = screen.getByRole('link', { name: 'Найти фото в Яндексе' })
    expect(yandex).toHaveAttribute('href', 'https://yandex.ru/search/?text=04152-YZZA1')
    expect(yandex).toHaveAttribute('target', '_blank')
    expect(yandex).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('401 вызывает onUnauthorized и не показывает пользователю техническую ошибку', async () => {
    const user = userEvent.setup()
    api.runAiSelection.mockRejectedValue(new SiteApiError({ code: 'UNAUTHORIZED', message: 'Нужно войти в аккаунт.', status: 401 }))
    const props = renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await fillVinForm(user)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))

    await waitFor(() => expect(props.onUnauthorized).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Не удалось выполнить ИИ-подбор' })).toBeNull()
  })

  it.each([429, 503, 504])('%i: понятное сообщение о перегрузке, согласие сбрасывается, можно повторить', async (status) => {
    const user = userEvent.setup()
    api.runAiSelection.mockRejectedValue(new SiteApiError({ code: 'AI_RATE_LIMITED', message: 'raw server detail', status }))
    const props = renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await fillVinForm(user)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('ИИ-подбор временно недоступен или перегружен. Попробуйте ещё раз через минуту.')
    expect(screen.queryByText('raw server detail')).toBeNull()
    expect(screen.getByRole('checkbox')).not.toBeChecked()
    expect(screen.getByRole('button', { name: /Подобрать с ИИ/ })).toBeEnabled()
    expect(props.onUnauthorized).not.toHaveBeenCalled()
  })

  it('AI_PHOTO_INVALID 400: сообщение сервера показывается у поля фото с role=alert', async () => {
    const user = userEvent.setup()
    api.runAiSelection.mockRejectedValue(new SiteApiError({
      code: 'AI_PHOTO_INVALID',
      message: 'Не удалось распознать фото СТС. Загрузите другой снимок.',
      status: 400,
    }))
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await user.click(screen.getByRole('radio', { name: /Фото СТС/ }))
    const input = screen.getByLabelText(/Фото СТС/, { selector: 'input[type="file"]' })
    const png = new File([new Uint8Array([137, 80, 78, 71])], 'stc.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [png] } })
    await screen.findByAltText('Предпросмотр фото СТС')
    await user.type(screen.getByLabelText(/Что нужно подобрать/), 'масляный фильтр')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))

    const alert = await screen.findByText('Не удалось распознать фото СТС. Загрузите другой снимок.')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(alert).toHaveAttribute('id', 'ai-photo-error')
    expect(screen.getByRole('checkbox')).not.toBeChecked()
    expect(screen.queryByText(/AI_PHOTO_INVALID/)).toBeNull()
  })

  it('сетевая ошибка: понятный текст и сохранённые поля формы', async () => {
    const user = userEvent.setup()
    api.runAiSelection.mockRejectedValue(new TypeError('Failed to fetch'))
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await fillVinForm(user)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))

    expect(await screen.findByText('Не удалось связаться с сервером. Проверьте интернет и повторите попытку.')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Не удалось выполнить ИИ-подбор' })).toBeTruthy()
    expect(screen.getByLabelText(/VIN автомобиля/)).toHaveValue(VIN)
    expect(screen.getByLabelText(/Что нужно подобрать/)).toHaveValue('масляный фильтр')
    expect(screen.queryByText('Failed to fetch')).toBeNull()
  })

  it('ссылка на политику открывается в новой вкладке и не сбрасывает введённые данные', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await fillVinForm(user)
    const policy = screen.getByRole('link', { name: 'Политика обработки персональных данных' })
    expect(policy).toHaveAttribute('href', '/privacy')
    expect(policy).toHaveAttribute('target', '_blank')
    expect(policy).toHaveAttribute('rel', 'noreferrer')
    expect(screen.getByLabelText(/VIN автомобиля/)).toHaveValue(VIN)
    expect(screen.getByLabelText(/Что нужно подобрать/)).toHaveValue('масляный фильтр')
  })
})

describe('AiSelectionPage: приватность, фокус и отмена', () => {
  it('до отправки показывает предупреждение о трансграничной передаче и не обещает гарантию совместимости', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })

    const consent = screen.getByRole('checkbox')
    expect(consent).not.toBeChecked()
    expect(consent).toHaveAccessibleName(/Даю отдельное согласие на передачу данных для ИИ-подбора запчастей/)
    expect(consent).toHaveAccessibleName(/через ИИ-сервис OpenCode Go/)
    expect(consent).toHaveAccessibleName(/для обработки моделью DeepSeek/)
    expect(consent).toHaveAccessibleName(/NHTSA vPIC, Auto\.dev при наличии/)
    expect(consent).toHaveAccessibleName(
      /производные запросы и артикулы без VIN и персональных данных — в публичные поисковые сервисы \(включая DuckDuckGo\) и автокаталоги \(Exist, Emex, Autopiter и другие открытые сайты\)/,
    )
    expect(consent).toHaveAccessibleName(/включая чтение найденных страниц/)
    expect(consent).toHaveAccessibleName(/артикулы и бренды — в FAPI; предложения — поставщикам/)
    expect(screen.getByText(/согласие нужно отметить перед каждым запросом/)).toBeTruthy()
    expect(consent).toHaveAccessibleDescription(/Трансграничная передача/)
    expect(consent).toHaveAccessibleDescription(/Не указывайте в запросе ФИО, телефон, адрес/)
    expect(consent).toHaveAccessibleDescription(/не нужны для подбора, не извлекаются из фото и не должны передаваться/)
    const warning = document.getElementById('ai-consent-warning')
    expect(warning?.textContent).toMatch(/передаются за пределы РФ ИИ-сервису OpenCode Go для обработки моделью DeepSeek/)
    expect(warning?.textContent).toMatch(/по правилам провайдеров/)
    expect(warning?.textContent).toMatch(/NHTSA vPIC \(США\) и Auto\.dev/)
    expect(warning?.textContent).toMatch(
      /производные запросы и артикулы без\s+VIN и персональных данных — в публичные поисковые сервисы \(включая DuckDuckGo\) и автокаталоги\s+\(Exist, Emex, Autopiter и другие открытые сайты\)/,
    )
    expect(warning?.textContent).toMatch(/Не указывайте в запросе ФИО, телефон, адрес и паспортные данные/)
    expect(warning?.textContent).toMatch(/не нужны для подбора, не извлекаются из фото и не должны передаваться/)
    expect(warning?.textContent).toMatch(/фото не сохраняется, результаты не используются для обучения модели/)
    expect(warning?.textContent).not.toMatch(/https?:\/\//)
    expect(document.querySelector('.ai-page')?.textContent).not.toMatch(/гарантир/i)

    // В режиме фото — отдельная рекомендация не отправлять лишние данные и кадрировать СТС.
    await user.click(screen.getByRole('radio', { name: /Фото СТС/ }))
    expect(screen.getByText(/Не отправляйте лишние данные: ФИО, адрес и другие сведения можно закрыть или обрезать/)).toBeTruthy()
  })

  it('после выбора файла фокус переходит на «Заменить», после удаления — на «Выбрать фото»', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await user.click(screen.getByRole('radio', { name: /Фото СТС/ }))

    const input = screen.getByLabelText(/Фото СТС/, { selector: 'input[type="file"]' })
    const png = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'stc.png', { type: 'image/png' })
    await user.click(screen.getByRole('button', { name: /Выбрать фото/ }))
    fireEvent.change(input, { target: { files: [png] } })
    await screen.findByAltText('Предпросмотр фото СТС')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Заменить' })).toHaveFocus())
    expect(screen.getByRole('status')).toHaveTextContent('Фото «stc.png» выбрано.')

    await user.click(screen.getByRole('button', { name: 'Удалить фото' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Выбрать фото/ })).toHaveFocus())
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('счётчик запроса считает значимые символы без пробелов по краям (как и валидация)', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await user.type(screen.getByLabelText(/VIN автомобиля/), VIN)
    const query = screen.getByLabelText(/Что нужно подобрать/)
    fireEvent.change(query, { target: { value: '  аб  ' } })
    expect(screen.getByText('2 / 300')).toBeTruthy()
    expect(screen.getByText('2 / 300').className).not.toContain('is-over')
  })

  it('при размонтировании отменяет незавершённый запрос и не показывает ошибку отмены', async () => {
    const user = userEvent.setup()
    let rejectRun!: (error: unknown) => void
    api.runAiSelection.mockImplementation((_input: unknown, options?: { signal?: AbortSignal }) =>
      new Promise<AiSelectionResult>((_resolve, reject) => {
        rejectRun = reject
        options?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      }),
    )
    const props = { onNavigate: vi.fn(), onUnauthorized: vi.fn(), onAddToCart: vi.fn() }
    const { unmount } = render(<AiSelectionPage {...props} />)
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await fillVinForm(user)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))
    await waitFor(() => expect(api.runAiSelection).toHaveBeenCalledTimes(1))
    expect(props.onUnauthorized).not.toHaveBeenCalled()

    const options = api.runAiSelection.mock.calls[0]?.[1] as { signal: AbortSignal }
    expect(options.signal).toBeInstanceOf(AbortSignal)
    expect(options.signal.aborted).toBe(false)
    unmount()
    expect(options.signal.aborted).toBe(true)
    await act(async () => { rejectRun(new DOMException('Aborted', 'AbortError')) })
    expect(props.onUnauthorized).not.toHaveBeenCalled()
  })

  it('502 AI_INVALID_RESPONSE: понятное сообщение и сброс согласия', async () => {
    const user = userEvent.setup()
    api.runAiSelection.mockRejectedValue(new SiteApiError({ code: 'AI_INVALID_RESPONSE', message: 'raw provider body', status: 502 }))
    renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await fillVinForm(user)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('ИИ вернул неожиданный ответ. Попробуйте повторить подбор.')
    expect(screen.queryByText('raw provider body')).toBeNull()
    expect(screen.getByRole('checkbox')).not.toBeChecked()
  })
})

describe('AiSelectionPage: оригинал → аналоги FAPI (analogGroups)', () => {
  const ANALOGS = [
    {
      brand: 'BILSTEIN',
      article: '24-184991',
      name: 'Амортизатор газомасляный',
      rating: { positive: 4, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' as const },
      isOriginal: false as const,
    },
    {
      brand: 'SACHS',
      article: '315 001',
      name: 'Амортизатор',
      rating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' as const },
      isOriginal: false as const,
    },
    {
      brand: 'MONROE',
      article: 'G-1234',
      name: 'Амортизатор',
      rating: { positive: 1, negative: 1, manufacturerConfirmed: false, level: 'consultation' as const },
      isOriginal: false as const,
    },
    { brand: 'KAYABA', article: '333000', name: 'Амортизатор', rating: null, isOriginal: false as const },
  ]

  function makeGroup(overrides: Partial<AiAnalogGroup> = {}): AiAnalogGroup {
    return {
      id: 'analog-1',
      itemId: 'item-1',
      brand: 'TOYOTA',
      article: '04152-YZZA1',
      name: 'Фильтр масляный',
      reason: 'Оригинальный номер подтверждён каталогом',
      confidence: 'high',
      analogsStatus: 'ready',
      analogs: ANALOGS,
      analogsTotal: ANALOGS.length,
      analogsTruncated: false,
      ...overrides,
    }
  }

  const normalizeText = (value: string | null | undefined): string =>
    (value ?? '').replace(/\u00a0/g, ' ').replace(/\u202f/g, ' ').replace(/\s+/g, ' ').trim()

  async function submitResult(result: AiSelectionResult) {
    const user = userEvent.setup()
    api.runAiSelection.mockResolvedValue(result)
    const props = renderPage()
    await screen.findByRole('button', { name: /Подобрать с ИИ/ })
    await fillVinForm(user)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Подобрать с ИИ/ }))
    expect(await screen.findByRole('heading', { name: 'Варианты для Toyota Corolla' })).toBeTruthy()
    return { user, props }
  }

  it('группа с itemId: оригинал с оффером/корзиной, аналоги — только рейтинг и ссылки без цен', async () => {
    const { user, props } = await submitResult({
      ...RESULT,
      items: [FILTER_ITEM],
      analogGroups: [makeGroup()],
    })

    expect(screen.getByText('Оригинал (OEM)')).toBeTruthy()
    expect(document.querySelector('.ai-result__count')?.textContent).toMatch(/1/)
    // Оригинал рендерится один раз — items не дублируются.
    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(screen.getAllByRole('heading', { level: 3, name: 'Фильтр масляный' })).toHaveLength(1)

    expect(document.querySelector('.ai-item__price')?.textContent).toBe(formatSiteRub(129000))
    expect(screen.getByText('В наличии: 3 шт.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Все предложения' })).toHaveAttribute(
      'href',
      '/catalog/part/TOYOTA/04152-YZZA1',
    )
    await user.click(screen.getByRole('button', { name: 'Добавить TOYOTA 04152-YZZA1 в корзину' }))
    expect(props.onAddToCart).toHaveBeenCalledWith({
      brand: 'TOYOTA',
      article: '04152-YZZA1',
      name: 'Фильтр масляный',
      priceKopecks: 129000,
      availableQuantity: 3,
      deliveryDays: 1,
      quantity: 1,
    })
    expect(screen.getByText('Добавлено в корзину')).toBeTruthy()

    const region = screen.getByRole('region', { name: 'Аналоги оригинала' })
    expect(within(region).getByRole('heading', { level: 4, name: 'Аналоги оригинала (FAPI)' })).toBeTruthy()
    expect(within(region).getByText('Найдено аналогов: 4')).toBeTruthy()
    const list = within(region).getByRole('list', { name: 'Аналоги FAPI' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
    expect(within(list).queryAllByRole('article')).toHaveLength(0)
    expect(within(list).getByText('BILSTEIN')).toBeTruthy()
    expect(within(list).getByText('24-184991')).toBeTruthy()
    expect(within(list).getByText('Амортизатор газомасляный')).toBeTruthy()
    expect(within(list).getByText('Подтверждено производителем')).toHaveAttribute(
      'title',
      'Подтверждено производителем. Подтверждают: 4 · Возражают: 0',
    )
    expect(within(list).getByText('Подойдут')).toBeTruthy()
    expect(within(list).getByText('Только с консультацией специалиста')).toBeTruthy()
    expect(within(list).getByText('Рейтинг недоступен')).toBeTruthy()
    expect(within(list).getByLabelText('Подойдут. Подтверждают: 2 · Возражают: 0')).toBeTruthy()
    expect(
      within(list).getByLabelText('Рейтинг недоступен: FAPI не вернул оценку взаимозаменяемости.'),
    ).toBeTruthy()

    // У аналогов нет цен, наличия и корзины.
    expect(normalizeText(region.textContent)).not.toContain(normalizeText(formatSiteRub(129000)))
    expect(within(region).queryByRole('button', { name: /В корзину/ })).toBeNull()
    expect(region.querySelector('.ai-item__price')).toBeNull()
    expect(
      within(region).getByText(
        'FAPI отдаёт номера и названия; цены и наличие не проверены — откройте поиск предложений.',
      ),
    ).toBeTruthy()

    const analogLink = within(list).getByRole('link', { name: 'Найти предложения: BILSTEIN 24-184991' })
    expect(analogLink).toHaveAttribute('href', '/catalog/search?article=24-184991&brand=BILSTEIN')
    expect(analogLink).toHaveTextContent('Найти предложения')
    await user.click(analogLink)
    expect(props.onNavigate).toHaveBeenCalledWith('/catalog/search?article=24-184991&brand=BILSTEIN')
  })

  it('показывает первые 5 аналогов, раскрывает остальные и выводит «Показано X из Y» при усечении', async () => {
    const seven = Array.from({ length: 7 }, (_, index) => ({
      brand: 'ANALOG',
      article: `A-${index + 1}`,
      name: `Аналог ${index + 1}`,
      rating: null,
      isOriginal: false as const,
    }))
    const { user } = await submitResult({
      ...RESULT,
      items: [FILTER_ITEM],
      analogGroups: [
        makeGroup({
          analogs: seven,
          analogsTotal: 12,
          analogsTruncated: true,
        }),
      ],
    })

    const region = screen.getByRole('region', { name: 'Аналоги оригинала' })
    const list = within(region).getByRole('list', { name: 'Аналоги FAPI' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(5)
    expect(within(list).getByText('Аналог 5')).toBeTruthy()
    expect(within(list).queryByText('Аналог 6')).toBeNull()
    const toggle = within(region).getByRole('button', { name: 'Показать ещё 2' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(within(region).queryByText('Показано 7 из 12 аналогов FAPI')).toBeNull()

    await user.click(toggle)
    expect(within(list).getAllByRole('listitem')).toHaveLength(7)
    expect(within(list).getByText('Аналог 6')).toBeTruthy()
    expect(within(list).getByText('Аналог 7')).toBeTruthy()
    expect(within(region).getByRole('button', { name: 'Свернуть' })).toHaveAttribute('aria-expanded', 'true')
    expect(within(region).getByText('Показано 7 из 12 аналогов FAPI')).toBeTruthy()

    await user.click(within(region).getByRole('button', { name: 'Свернуть' }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(5)
    expect(within(region).getByRole('button', { name: 'Показать ещё 2' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('itemId null и пустые items: нет глобального empty-state, нет цены/корзины, ссылка ведёт в поиск каталога', async () => {
    const { user } = await submitResult({
      ...RESULT,
      items: [],
      analogGroups: [
        makeGroup({
          id: 'analog-null',
          itemId: null,
          brand: 'TOYOTA',
          article: '90919-01253',
          name: null,
          reason: 'Оригинальный номер из FAPI',
          confidence: 'medium',
          analogs: [ANALOGS[0]!],
          analogsTotal: 1,
        }),
      ],
    })

    expect(screen.queryByRole('heading', { name: 'ИИ не нашёл позиции с подтверждённой ценой и наличием' })).toBeNull()
    expect(screen.getByRole('heading', { level: 3, name: '90919-01253' })).toBeTruthy()
    expect(screen.getByText('Уверенность ИИ: средняя')).toBeTruthy()
    expect(
      screen.getByText(
        'Оригинальный номер найден. Предложений поставщиков по нему сейчас нет — проверьте в поиске или у менеджера.',
      ),
    ).toBeTruthy()
    const searchLink = screen.getByRole('link', { name: 'Найти предложения' })
    expect(searchLink).toHaveAttribute('href', '/catalog/search?article=90919-01253&brand=TOYOTA')
    expect(screen.queryByRole('button', { name: /В корзину/ })).toBeNull()
    expect(document.querySelector('.ai-item__price')).toBeNull()
    expect(screen.getByRole('region', { name: 'Аналоги оригинала' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Найти предложения: BILSTEIN 24-184991' })).toHaveAttribute(
      'href',
      '/catalog/search?article=24-184991&brand=BILSTEIN',
    )
    await user.click(searchLink)
  })

  it('ready без аналогов показывает честное сообщение FAPI и не рисует пустой список', async () => {
    await submitResult({
      ...RESULT,
      items: [FILTER_ITEM],
      analogGroups: [makeGroup({ analogs: [], analogsTotal: 0, analogsTruncated: false })],
    })
    const region = screen.getByRole('region', { name: 'Аналоги оригинала' })
    expect(
      within(region).getByText('Аналоги не найдены: FAPI не вернул аналогов для этого оригинального номера.'),
    ).toBeTruthy()
    expect(within(region).queryByRole('list')).toBeNull()
    expect(within(region).queryByRole('button', { name: /Показать ещё/ })).toBeNull()
  })

  it('blocked_external: показывает warning из ответа, а без warning — безопасный fallback', async () => {
    await submitResult({
      ...RESULT,
      items: [FILTER_ITEM],
      analogGroups: [
        makeGroup({
          analogs: [],
          analogsTotal: 0,
          analogsStatus: 'blocked_external',
          warning: 'FAPI-ключ не настроен: аналоги недоступны.',
        }),
      ],
    })
    const region = screen.getByRole('region', { name: 'Аналоги оригинала' })
    expect(within(region).getByRole('status')).toHaveTextContent('FAPI-ключ не настроен: аналоги недоступны.')
    expect(within(region).queryByRole('list')).toBeNull()
  })

  it('error без warning: безопасный fallback про FAPI и предложение проверить в проценке', async () => {
    await submitResult({
      ...RESULT,
      items: [FILTER_ITEM],
      analogGroups: [
        makeGroup({
          analogs: [],
          analogsTotal: 0,
          analogsStatus: 'error',
        }),
      ],
    })
    const region = screen.getByRole('region', { name: 'Аналоги оригинала' })
    expect(within(region).getByRole('status')).toHaveTextContent(
      'Не удалось проверить аналоги в FAPI. Проверьте номер в проценке или повторите позже.',
    )
    expect(within(region).queryByRole('list')).toBeNull()
  })

  it('warning при ready со списком: показывает и предупреждение, и аналоги', async () => {
    await submitResult({
      ...RESULT,
      items: [FILTER_ITEM],
      analogGroups: [
        makeGroup({
          analogs: [ANALOGS[0]!],
          analogsTotal: 1,
          warning: 'Часть аналогов не проверена.',
        }),
      ],
    })
    const region = screen.getByRole('region', { name: 'Аналоги оригинала' })
    expect(within(region).getByRole('status')).toHaveTextContent('Часть аналогов не проверена.')
    expect(within(region).getByRole('list', { name: 'Аналоги FAPI' })).toBeTruthy()
    expect(within(region).getByText('BILSTEIN')).toBeTruthy()
  })

  it('legacy без analogGroups рендерит старые карточки items и не показывает блок аналогов', async () => {
    await submitResult(RESULT)
    expect(screen.getAllByRole('article')).toHaveLength(2)
    expect(screen.queryByRole('region', { name: 'Аналоги оригинала' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Аналоги оригинала (FAPI)' })).toBeNull()
  })

  it('глобальный empty-state только когда и items, и analogGroups пусты', async () => {
    await submitResult({ ...RESULT, items: [], analogGroups: [] })
    expect(screen.getByRole('heading', { name: 'ИИ не нашёл позиции с подтверждённой ценой и наличием' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Аналоги оригинала' })).toBeNull()
  })
})

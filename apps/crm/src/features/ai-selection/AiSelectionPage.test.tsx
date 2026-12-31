import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, ApiUnavailableError } from '../../lib/api'
import { safeFormatRub } from '../../lib/money'

const hoisted = vi.hoisted(() => ({
  statusQuery: {} as Record<string, unknown>,
  run: vi.fn(),
}))

vi.mock('./queries', () => ({
  useAiSelectionStatusQuery: () => hoisted.statusQuery,
}))

vi.mock('../../lib/ai-selection-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/ai-selection-api')>()
  return {
    ...actual,
    runCrmAiSelection: (...args: unknown[]) => hoisted.run(...args),
  }
})

vi.mock('@tanstack/react-router', async () => {
  const { createElement } = await import('react')
  return {
    Link: ({
      to,
      search,
      children,
      ...rest
    }: {
      to: string
      search?: Record<string, unknown>
      children?: ReactNode
      [key: string]: unknown
    }) => {
      const params = new URLSearchParams()
      if (search) {
        for (const [key, value] of Object.entries(search)) {
          if (value !== undefined && value !== null && value !== false) {
            params.set(key, String(value))
          }
        }
      }
      const qs = params.toString()
      return createElement('a', { href: qs ? `${to}?${qs}` : to, ...rest }, children)
    },
  }
})

import type { AiAnalogGroup, AiSelectionResult, AiSelectionStatus } from '../../lib/ai-selection-api'
import { AiSelectionPage } from './AiSelectionPage'

const VALID_VIN = '000DEMAA5T0000001'
const QUERY = 'масляный фильтр'
const STATUS: AiSelectionStatus = {
  available: true,
  model: 'deepseek-flash',
  modelLabel: 'DeepSeek Flash 4.1',
  inputModes: ['vin', 'photo'],
  photo: { maxBytes: 8_388_608, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] },
  query: { minLength: 2, maxLength: 300 },
}

const OFFER_1 = {
  brand: 'BOSCH',
  article: 'F-1',
  name: 'Фильтр масляный Bosch F-1',
  retailPriceKopecks: 120000,
  quantity: 4,
  deliveryDays: 2,
  isOriginal: false,
}
const OFFER_2 = {
  brand: 'MANN-FILTER',
  article: 'W-1',
  name: 'Фильтр MANN W-1',
  retailPriceKopecks: 135000,
  quantity: 1,
  deliveryDays: 1,
  isOriginal: true,
}

const RESULT_VIN: AiSelectionResult = {
  requestId: 'req-ai-1',
  model: 'deepseek-flash',
  modelLabel: 'DeepSeek Flash 4.1',
  inputType: 'vin',
  vehicle: {
    vinMasked: '000D•••••••••0001',
    make: 'Honda',
    model: 'Accord',
    year: 2009,
    engine: '2.4 K24Z2',
    bodyType: 'седан',
    confidence: 'high',
    notes: ['Поколение VIII'],
  },
  query: QUERY,
  items: [
    {
      id: 'ai-1',
      brand: 'BOSCH',
      article: 'F-1',
      name: 'Фильтр масляный Bosch F-1',
      kind: 'aftermarket',
      reason: 'Подходит по двигателю и году выпуска.',
      confidence: 'high',
      availability: 'in_stock',
      offers: [OFFER_1, OFFER_2],
      bestOffer: OFFER_1,
      photo: { sha256: 'a'.repeat(64), mime: 'image/jpeg' },
      yandexUrl: 'https://yandex.ru/images/search?text=BOSCH%20F-1',
    },
    {
      id: 'ai-2',
      brand: 'MANN-FILTER',
      article: 'HU-1',
      name: 'Фильтр масляный MANN HU-1',
      kind: 'oem',
      reason: '',
      confidence: 'low',
      availability: 'unknown',
      offers: [
        {
          brand: 'MANN-FILTER',
          article: 'HU-1',
          name: 'Фильтр масляный MANN HU-1',
          retailPriceKopecks: 99000,
          quantity: 0,
          deliveryDays: 0,
          isOriginal: true,
        },
      ],
      bestOffer: {
        brand: 'MANN-FILTER',
        article: 'HU-1',
        name: 'Фильтр масляный MANN HU-1',
        retailPriceKopecks: 99000,
        quantity: 0,
        deliveryDays: 0,
        isOriginal: true,
      },
      photo: null,
      yandexUrl: null,
    },
  ],
  warnings: ['Часть вариантов не удалось проверить у поставщиков.'],
  fetchedAt: '2026-12-17T10:00:00.000Z',
}

const EMPTY_RESULT: AiSelectionResult = {
  ...RESULT_VIN,
  items: [],
  warnings: ['Все предложения проверены: подтверждённых офферов нет.'],
}

const plain = (value: string | null | undefined): string =>
  (value ?? '').replace(/\u00a0/g, ' ').replace(/\u202f/g, ' ').replace(/\s+/g, ' ').trim()

function setStatus(overrides: Record<string, unknown> = {}): void {
  hoisted.statusQuery = {
    data: STATUS,
    isPending: false,
    isError: false,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
    ...overrides,
  }
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function getVinInput(): HTMLInputElement {
  return screen.getByLabelText(/VIN автомобиля/) as HTMLInputElement
}

function getQueryInput(): HTMLTextAreaElement {
  return screen.getByLabelText(/Что нужно подобрать/) as HTMLTextAreaElement
}

function getConsent(): HTMLInputElement {
  return screen.getByRole('checkbox', { name: /Подтверждаю/ }) as HTMLInputElement
}

function getSubmit(): HTMLButtonElement {
  return screen.getByRole('button', { name: /Подобрать с ИИ|Подбираем…/ }) as HTMLButtonElement
}

async function fillVinForm(
  user: ReturnType<typeof userEvent.setup>,
  options: { vin?: string; query?: string; consent?: boolean } = {},
): Promise<void> {
  const { vin = VALID_VIN, query = QUERY, consent = true } = options
  if (vin) await user.type(getVinInput(), vin)
  if (query) await user.type(getQueryInput(), query)
  if (consent) await user.click(getConsent())
}

async function switchToPhoto(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('tab', { name: /Фото СТС/ }))
}

function deferredFile(name = 'sts.jpg', type = 'image/jpeg', content = 'abc'): File {
  return new File([content], name, { type })
}

beforeEach(() => {
  hoisted.run.mockReset()
  setStatus()
  let previewCounter = 0
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(() => `blob:preview-${++previewCounter}`),
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(),
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Reflect.deleteProperty(URL, 'createObjectURL')
  Reflect.deleteProperty(URL, 'revokeObjectURL')
  Reflect.deleteProperty(navigator, 'clipboard')
  Reflect.deleteProperty(document, 'execCommand')
})

describe('AiSelectionPage: доступность статуса', () => {
  it('показывает loading доступности, пока статус не получен', () => {
    setStatus({ data: undefined, isPending: true })
    render(<AiSelectionPage />)

    expect(screen.getByRole('heading', { name: 'ИИ-подбор запчастей' })).toBeTruthy()
    expect(screen.getByText('Проверяем доступность ИИ-подбора…')).toBeTruthy()
    expect(screen.getByRole('status', { name: 'Загрузка доступности ИИ-подбора' }).getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('button', { name: /Подобрать с ИИ/ })).toBeNull()
  })

  it('available:false — честная карточка «ИИ-подбор временно недоступен» с повтором, без формы и фейков', async () => {
    const user = userEvent.setup()
    const refetch = vi.fn()
    setStatus({ data: { ...STATUS, available: false }, refetch })
    render(<AiSelectionPage />)

    expect(screen.getByRole('heading', { name: 'ИИ-подбор временно недоступен' })).toBeTruthy()
    expect(screen.getByText(/Сервис ИИ-подбора сейчас отключён или не настроен/)).toBeTruthy()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByText(/Найдено \d/)).toBeNull()
    expect(screen.queryByRole('article')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('ошибка запроса статуса — alert с человеческим описанием и кнопкой повтора', async () => {
    const user = userEvent.setup()
    const refetch = vi.fn()
    setStatus({
      data: undefined,
      isPending: false,
      isError: true,
      error: new ApiUnavailableError(),
      refetch,
    })
    render(<AiSelectionPage />)

    const alert = screen.getByRole('alert')
    expect(plain(alert.textContent)).toContain('ИИ-подбор временно недоступен')
    expect(plain(alert.textContent)).toContain('Не удалось проверить доступность ИИ-подбора')
    expect(plain(alert.textContent)).toContain('Нет связи с сервером API')
    expect(screen.queryByRole('tablist')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('во время повторной проверки кнопка «Повторить» показывает «Проверяем…» и disabled', () => {
    setStatus({ data: { ...STATUS, available: false }, isFetching: true })
    render(<AiSelectionPage />)
    const button = screen.getByRole('button', { name: 'Проверяем…' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
  })
})

describe('AiSelectionPage: форма, вкладки и валидация', () => {
  it('hero, eyebrow, подзаголовок и доступная форма без предусмотренного consent', () => {
    render(<AiSelectionPage />)

    expect(screen.getByText('Продажи · ИИ-подбор')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'ИИ-подбор запчастей' })).toBeTruthy()
    expect(
      plain(document.body.textContent),
    ).toContain(
      'DeepSeek Flash 4.1 по VIN или фото СТС. Цены и наличие — только из подтверждённых офферов поставщиков; розница предварительная (+14% к закупке сайта), для точной проценки откройте “Проверить в проценке”.',
    )
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['VIN', 'Фото СТС'])
    expect(screen.getByRole('tab', { name: 'VIN' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe('crm-ai-tab-vin')
    expect(getConsent().checked).toBe(false)
    expect(getQueryInput().getAttribute('aria-describedby')).toContain('crm-ai-query-counter')
    expect(screen.getByText('0 / 300')).toBeTruthy()
    expect(getVinInput().getAttribute('aria-describedby')).toBe('crm-ai-vin-hint')
    expect(plain(screen.getByText(/Подтверждаю, что владелец автомобиля/).textContent)).toContain('OpenCode Go')
    expect(plain(screen.getByText(/Подтверждаю, что владелец автомобиля/).textContent)).toContain('DeepSeek Flash 4.1')
    const consentText = plain(screen.getByText(/Подтверждаю, что владелец автомобиля/).textContent)
    expect(consentText).toContain('NHTSA vPIC, Auto.dev при наличии')
    expect(consentText).toContain('производные запросы и артикулы без VIN и персональных данных')
    expect(consentText).toContain('публичные поисковые сервисы (включая DuckDuckGo)')
    expect(consentText).toContain('автокаталоги (Exist, Emex, Autopiter и другие открытые сайты)')
    expect(consentText).toContain('включая чтение найденных страниц')
    expect(consentText).toContain('FAPI')
    expect(consentText).toContain('поставщикам')
    expect(consentText).toContain('Не указывайте в запросе ФИО, адрес и паспортные данные')
    expect(screen.getByText(/ИИ рассуждает и проверяет источники — это может занять до 2–3 минут/)).toBeTruthy()
  })

  it('вкладки переключаются кликом и стрелками, roving tabindex и aria-labelledby корректны', async () => {
    const user = userEvent.setup()
    render(<AiSelectionPage />)
    const vinTab = screen.getByRole('tab', { name: 'VIN' })
    vinTab.focus()
    await user.keyboard('{ArrowRight}')

    const photoTab = screen.getByRole('tab', { name: /Фото СТС/ })
    expect(photoTab.getAttribute('aria-selected')).toBe('true')
    expect(photoTab.getAttribute('tabindex')).toBe('0')
    expect(vinTab.getAttribute('aria-selected')).toBe('false')
    expect(vinTab.getAttribute('tabindex')).toBe('-1')
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe('crm-ai-tab-photo')
    expect(screen.getByRole('button', { name: 'Выбрать фото' })).toBeTruthy()
    expect(screen.queryByLabelText(/VIN автомобиля/)).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(photoTab))

    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'VIN' }).getAttribute('aria-selected')).toBe('true')
    expect(getVinInput()).toBeTruthy()
  })

  it('пустая отправка показывает ошибки VIN, запроса и согласия, фокусирует VIN и не вызывает API', async () => {
    const user = userEvent.setup()
    render(<AiSelectionPage />)
    await user.click(getSubmit())

    expect(screen.getByText('Введите VIN автомобиля — 17 символов.')).toBeTruthy()
    expect(screen.getByText('Опишите, что нужно подобрать.')).toBeTruthy()
    expect(screen.getByText('Подтвердите согласие на передачу данных в ИИ-сервис.')).toBeTruthy()
    expect(getVinInput().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(getVinInput())
    expect(hoisted.run).not.toHaveBeenCalled()
  })

  it('VIN с недопустимыми I/O/Q и неверной длиной не отправляется', async () => {
    const user = userEvent.setup()
    render(<AiSelectionPage />)
    await user.type(getVinInput(), '000DEMAI5T0000001')
    await user.type(getQueryInput(), QUERY)
    await user.click(getConsent())
    await user.click(getSubmit())
    expect(screen.getByText('VIN может содержать только латинские буквы и цифры, кроме I, O и Q.')).toBeTruthy()
    expect(hoisted.run).not.toHaveBeenCalled()

    await user.clear(getVinInput())
    await user.type(getVinInput(), '000DEMAA5T000000')
    await user.click(getSubmit())
    expect(screen.getByText('VIN должен содержать ровно 17 символов (сейчас 16).')).toBeTruthy()
    expect(hoisted.run).not.toHaveBeenCalled()
  })

  it('запрос короче 2 и длиннее 300 символов валидируется, счётчик показывает превышение', async () => {
    const user = userEvent.setup()
    render(<AiSelectionPage />)
    await user.type(getVinInput(), VALID_VIN)
    await user.type(getQueryInput(), 'а')
    await user.click(getConsent())
    await user.click(getSubmit())
    expect(screen.getByText('Добавьте описание детали: минимум 2 символа.')).toBeTruthy()
    expect(hoisted.run).not.toHaveBeenCalled()

    fireEvent.change(getQueryInput(), { target: { value: 'а'.repeat(301) } })
    expect(screen.getByText('301 / 300')).toBeTruthy()
    await user.click(getSubmit())
    expect(screen.getByText(/Запрос длиннее 300 символов/)).toBeTruthy()
    expect(hoisted.run).not.toHaveBeenCalled()
  })

  it('без согласия валидная форма не отправляется и фокусирует чекбокс', async () => {
    const user = userEvent.setup()
    render(<AiSelectionPage />)
    await fillVinForm(user, { consent: false })
    await user.click(getSubmit())
    expect(screen.getByText('Подтвердите согласие на передачу данных в ИИ-сервис.')).toBeTruthy()
    expect(document.activeElement).toBe(getConsent())
    expect(hoisted.run).not.toHaveBeenCalled()
  })

  it('ошибка валидации снимается при исправлении поля', async () => {
    const user = userEvent.setup()
    render(<AiSelectionPage />)
    await user.click(getSubmit())
    expect(screen.getByText('Введите VIN автомобиля — 17 символов.')).toBeTruthy()
    await user.type(getVinInput(), VALID_VIN)
    expect(screen.queryByText('Введите VIN автомобиля — 17 символов.')).toBeNull()
    expect(getVinInput().getAttribute('aria-describedby')).toBe('crm-ai-vin-hint')
  })
})

describe('AiSelectionPage: фото СТС', () => {
  it('dropzone показывает лимиты из статуса; неподдерживаемый формат и размер отклоняются', async () => {
    const user = userEvent.setup({ applyAccept: false })
    setStatus({
      data: {
        ...STATUS,
        photo: { maxBytes: 1_048_576, mediaTypes: ['image/png'] },
        query: { minLength: 3, maxLength: 40 },
      },
    })
    render(<AiSelectionPage />)
    await switchToPhoto(user)

    const input = screen.getByLabelText('Выбрать файл СТС') as HTMLInputElement
    expect(input.getAttribute('accept')).toBe('image/png')
    expect(plain(document.body.textContent)).toContain('PNG · до 1 МБ')
    expect(screen.getByText('0 / 40')).toBeTruthy()

    await user.upload(input, deferredFile('doc.jpg', 'image/jpeg'))
    expect(screen.getByText(/Формат не поддерживается. Загрузите PNG/)).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Предпросмотр фото СТС' })).toBeNull()

    const big = deferredFile('big.png', 'image/png')
    Object.defineProperty(big, 'size', { value: 1_048_577 })
    await user.upload(input, big)
    expect(screen.getByText(/Файл больше 1 МБ. Уменьшите фото и повторите/)).toBeTruthy()
    expect(hoisted.run).not.toHaveBeenCalled()
  })

  it('без фото отправка даёт inline-ошибку и фокус на кнопке выбора', async () => {
    const user = userEvent.setup()
    render(<AiSelectionPage />)
    await switchToPhoto(user)
    await user.type(getQueryInput(), QUERY)
    await user.click(getConsent())
    await user.click(getSubmit())

    expect(screen.getByText('Прикрепите фото СТС.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Выбрать фото' }))
    expect(hoisted.run).not.toHaveBeenCalled()
  })

  it('валидное фото показывает preview, переводит фокус на «Заменить», удаление очищает blob и возвращает фокус', async () => {
    const user = userEvent.setup()
    const revoke = URL.revokeObjectURL as ReturnType<typeof vi.fn>
    render(<AiSelectionPage />)
    await switchToPhoto(user)
    const input = screen.getByLabelText('Выбрать файл СТС') as HTMLInputElement

    await user.upload(input, deferredFile('sts.png', 'image/png'))
    const preview = screen.getByRole('img', { name: 'Предпросмотр фото СТС' }) as HTMLImageElement
    expect(preview.getAttribute('src')).toBe('blob:preview-1')
    expect(plain(document.body.textContent)).toContain('sts.png')
    const replace = screen.getByRole('button', { name: 'Заменить фото' })
    const remove = screen.getByRole('button', { name: 'Удалить фото' })
    await waitFor(() => expect(document.activeElement).toBe(replace))

    await user.click(remove)
    expect(screen.queryByRole('img', { name: 'Предпросмотр фото СТС' })).toBeNull()
    const choose = screen.getByRole('button', { name: 'Выбрать фото' })
    await waitFor(() => expect(document.activeElement).toBe(choose))
    expect(revoke).toHaveBeenCalledWith('blob:preview-1')
  })

  it('замена фото отменяет старый preview-url', async () => {
    const user = userEvent.setup()
    const revoke = URL.revokeObjectURL as ReturnType<typeof vi.fn>
    render(<AiSelectionPage />)
    await switchToPhoto(user)
    const input = screen.getByLabelText('Выбрать файл СТС') as HTMLInputElement
    await user.upload(input, deferredFile('first.png', 'image/png'))
    await user.upload(input, deferredFile('second.png', 'image/png'))

    const preview = screen.getByRole('img', { name: 'Предпросмотр фото СТС' }) as HTMLImageElement
    expect(preview.getAttribute('src')).toBe('blob:preview-2')
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:preview-1'))
    expect(plain(document.body.textContent)).toContain('second.png')
  })

  it('отправляет фото как base64 без data-префикса и mediaType из файла, затем показывает результат', async () => {
    const user = userEvent.setup()
    const pending = deferred<AiSelectionResult>()
    hoisted.run.mockReturnValue(pending.promise)
    render(<AiSelectionPage />)
    await switchToPhoto(user)
    const input = screen.getByLabelText('Выбрать файл СТС') as HTMLInputElement
    await user.upload(input, deferredFile('sts.png', 'image/png', 'abc'))
    await user.type(getQueryInput(), 'колодки передние')
    await user.click(getConsent())
    await user.click(getSubmit())

    await waitFor(() => expect(hoisted.run).toHaveBeenCalledTimes(1))
    const [body, options] = hoisted.run.mock.calls[0] as [
      {
        inputType: string
        image?: { mediaType: string; dataBase64: string }
        query: string
        consent: boolean
      },
      { signal: AbortSignal },
    ]
    expect(body).toEqual({
      inputType: 'photo',
      image: { mediaType: 'image/png', dataBase64: 'YWJj' },
      query: 'колодки передние',
      consent: true,
    })
    expect(body.image?.dataBase64.startsWith('data:')).toBe(false)
    expect(options.signal).toBeInstanceOf(AbortSignal)

    pending.resolve({ ...RESULT_VIN, inputType: 'photo', items: [RESULT_VIN.items[0]!] })
    expect(await screen.findByRole('heading', { name: 'Найдено 1 позиция' })).toBeTruthy()
    expect(screen.getByText('По фото СТС')).toBeTruthy()
  })
})

describe('AiSelectionPage: результат VIN', () => {
  it('успешный VIN: vehicle, notes, warnings, карточки, reason, офферы, цена, доступность и ссылка в проценку', async () => {
    const user = userEvent.setup()
    hoisted.run.mockResolvedValue(RESULT_VIN)
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())

    expect(await screen.findByRole('heading', { name: 'Найдено 2 позиции' })).toBeTruthy()
    expect(hoisted.run).toHaveBeenCalledTimes(1)
    expect(hoisted.run.mock.calls[0]?.[0]).toEqual({
      inputType: 'vin',
      vin: VALID_VIN,
      query: QUERY,
      consent: true,
    })

    const bodyText = plain(document.body.textContent)
    expect(bodyText).toContain('Honda Accord')
    expect(bodyText).toContain('000D•••••••••0001')
    expect(bodyText).toContain('2009')
    expect(bodyText).toContain('2.4 K24Z2')
    expect(bodyText).toContain('седан')
    expect(bodyText).toContain('Поколение VIII')
    expect(bodyText).toContain('Высокая уверенность ИИ')
    expect(bodyText).toContain('Часть вариантов не удалось проверить у поставщиков.')
    expect(bodyText).toContain('DeepSeek Flash 4.1')
    expect(bodyText).toContain('По VIN')
    expect(bodyText).toContain('Предварительный подбор ИИ; проверьте применимость по VIN/номеру детали; розница сайта +14%, не закупочная цена.')

    const cards = screen.getAllByRole('article')
    expect(cards).toHaveLength(2)
    const first = cards[0] as HTMLElement
    const firstText = plain(first.textContent)
    expect(firstText).toContain('BOSCH')
    expect(firstText).toContain('F-1')
    expect(firstText).toContain('Фильтр масляный Bosch F-1')
    expect(firstText).toContain('Аналог')
    expect(firstText).toContain('Высокая уверенность ИИ')
    expect(firstText).toContain('Почему подходит')
    expect(firstText).toContain('Подходит по двигателю и году выпуска.')
    expect(firstText).toContain(plain(safeFormatRub(120000)))
    expect(firstText).toContain('Под заказ · 2 дн.')
    expect(firstText).toContain('Ещё 1 предложение')
    expect(firstText).toContain('MANN-FILTER W-1')
    expect(firstText).toContain(plain(safeFormatRub(135000)))
    expect(firstText).toContain('В наличии: 1 шт.')
    expect(firstText).toContain('Фото по запросу')
    expect(within(first).getByRole('heading', { level: 3, name: 'Фильтр масляный Bosch F-1' })).toBeTruthy()

    const yandex = within(first).getByRole('link', { name: /Открыть на Яндексе/ }) as HTMLAnchorElement
    expect(yandex.getAttribute('href')).toBe('https://yandex.ru/images/search?text=BOSCH%20F-1')
    expect(yandex.getAttribute('target')).toBe('_blank')
    expect(yandex.getAttribute('rel')).toBe('noopener noreferrer')

    const procenka = within(first).getByRole('link', { name: 'Проверить в проценке' }) as HTMLAnchorElement
    const href = procenka.getAttribute('href') ?? ''
    expect(href.startsWith('/procenka?')).toBe(true)
    const params = new URLSearchParams(href.slice(href.indexOf('?') + 1))
    expect(params.get('article')).toBe('F-1')
    expect(params.get('brand')).toBe('BOSCH')
    expect(procenka.className).toContain('src2-btn')

    const secondText = plain((cards[1] as HTMLElement).textContent)
    expect(secondText).toContain('OEM')
    expect(secondText).toContain('Требует проверки')
    expect(secondText).toContain('Уточняйте наличие')
    expect(secondText).toContain('Модель не пояснила выбор')
    expect(secondText).not.toContain('Ещё 1 предложение')
    expect(within(cards[1] as HTMLElement).queryByRole('link', { name: /Открыть на Яндексе/ })).toBeNull()
  })

  it('успешный запрос сбрасывает consent, сохраняет поля и не добавляет позиции в корзину', async () => {
    const user = userEvent.setup()
    hoisted.run.mockResolvedValue(RESULT_VIN)
    render(<AiSelectionPage />)
    await fillVinForm(user)
    expect(getConsent().checked).toBe(true)
    await user.click(getSubmit())
    await screen.findByRole('heading', { name: 'Найдено 2 позиции' })

    expect(getConsent().checked).toBe(false)
    expect(getVinInput().value).toBe(VALID_VIN)
    expect(getQueryInput().value).toBe(QUERY)
    expect(screen.queryByText(/Корзина ·/)).toBeNull()
  })

  it('«Скопировать артикул» использует clipboard.writeText и показывает доступный статус', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    hoisted.run.mockResolvedValue(RESULT_VIN)
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())
    await screen.findByRole('heading', { name: 'Найдено 2 позиции' })

    const first = screen.getAllByRole('article')[0] as HTMLElement
    await user.click(within(first).getByRole('button', { name: 'Скопировать артикул' }))
    expect(writeText).toHaveBeenCalledWith('F-1')
    expect(await screen.findByText('Артикул BOSCH F-1 скопирован.')).toBeTruthy()
    expect(screen.getByText('Артикул BOSCH F-1 скопирован.').closest('[role="status"]')).toBeTruthy()
  })

  it('при отказе clipboard использует fallback; при неудаче fallback показывает понятное сообщение', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockRejectedValue(new Error('clipboard denied'))
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => true) })
    hoisted.run.mockResolvedValue(RESULT_VIN)
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())
    await screen.findByRole('heading', { name: 'Найдено 2 позиции' })
    const first = screen.getAllByRole('article')[0] as HTMLElement
    await user.click(within(first).getByRole('button', { name: 'Скопировать артикул' }))
    expect(writeText).toHaveBeenCalledWith('F-1')
    expect(document.execCommand).toHaveBeenCalledWith('copy')
    expect(await screen.findByText('Артикул BOSCH F-1 скопирован.')).toBeTruthy()

    cleanup()
    Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => false) })
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())
    await screen.findByRole('heading', { name: 'Найдено 2 позиции' })
    const again = screen.getAllByRole('article')[0] as HTMLElement
    await user.click(within(again).getByRole('button', { name: 'Скопировать артикул' }))
    expect(
      await screen.findByText('Не удалось скопировать артикул BOSCH F-1. Выделите его вручную.'),
    ).toBeTruthy()
  })

  it('пустой результат: честный заголовок, warnings и совет по запросу; ссылка ведёт в проценку', async () => {
    const user = userEvent.setup()
    hoisted.run.mockResolvedValue(EMPTY_RESULT)
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())

    expect(await screen.findByRole('heading', { name: 'Подходящих позиций не найдено' })).toBeTruthy()
    expect(screen.getByText('Все предложения проверены: подтверждённых офферов нет.')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Попробуйте описать деталь точнее' })).toBeTruthy()
    expect(screen.getByText(/Это не значит, что детали нет в наличии/)).toBeTruthy()
    expect(screen.queryAllByRole('article')).toHaveLength(0)
    const link = screen.getByRole('link', { name: 'Перейти в проценку' }) as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('/procenka')
    // vehicle всё равно показывается, даже если позиций нет
    expect(screen.getByRole('heading', { name: 'Honda Accord' })).toBeTruthy()
  })

  it('показывает «Проверка ИИ»: только использованные инструменты, токены и безопасные источники', async () => {
    const user = userEvent.setup()
    hoisted.run.mockResolvedValue({
      ...RESULT_VIN,
      research: {
        reasoningEnabled: true as const,
        steps: 4,
        toolCalls: 6,
        toolsUsed: ['decode_vin', 'web_search', 'web_fetch', 'check_offers', 'decode_vin', 'unknown_tool'],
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
        reasoningTokens: 1234,
        fapiCredits: 3,
      },
    })
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())
    expect(await screen.findByRole('heading', { name: 'Найдено 2 позиции' })).toBeTruthy()

    const block = document.querySelector('.crm-ai-research') as HTMLElement
    expect(block).toBeTruthy()
    expect(screen.getByRole('heading', { level: 3, name: 'Проверка ИИ' })).toBeTruthy()
    const text = plain(block.textContent)
    expect(text).toContain(
      'Рассуждения включены · шагов: 4 · инструментов: 6 · токенов рассуждений: 1 234',
    )
    expect(text).toContain('VIN-декодер')
    expect(text).toContain('Поиск в интернете')
    expect(text).toContain('Чтение страниц')
    expect(text).toContain('Проверка предложений')
    expect(text).not.toContain('FAPI-кроссы')
    expect(text).not.toContain('кредит')
    expect(Array.from(block.querySelectorAll('.crm-ai-research__tool')).map((node) => node.textContent)).toEqual([
      'VIN-декодер',
      'Поиск в интернете',
      'Чтение страниц',
      'Проверка предложений',
    ])

    expect(screen.getByRole('heading', { level: 4, name: 'Открытые источники' })).toBeTruthy()
    const links = Array.from(block.querySelectorAll<HTMLAnchorElement>('.crm-ai-research__source'))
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
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    }
    expect(plain(links[0]?.textContent)).toContain('Каталог OEM-номеров')
    expect(plain(links[1]?.textContent)).toContain('no-title.example.org')
    expect(block.querySelector('a[href^="javascript"]')).toBeNull()
    expect(block.innerHTML).not.toContain('javascript:')
    expect(block.innerHTML).not.toContain('ftp://')
  })

  it('без research блок «Проверка ИИ» не выводится; пустой toolsUsed тоже скрывает блок', async () => {
    const user = userEvent.setup()
    hoisted.run.mockResolvedValueOnce(RESULT_VIN)
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())
    await screen.findByRole('heading', { name: 'Найдено 2 позиции' })
    expect(screen.queryByRole('heading', { name: 'Проверка ИИ' })).toBeNull()
    expect(document.querySelector('.crm-ai-research')).toBeNull()

    cleanup()
    hoisted.run.mockResolvedValueOnce({
      ...RESULT_VIN,
      research: {
        reasoningEnabled: true as const,
        steps: 1,
        toolCalls: 0,
        toolsUsed: [],
        sources: [{ title: 'Пример', url: 'https://example.com/' }],
        reasoningTokens: 0,
        fapiCredits: 0,
      },
    })
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())
    await screen.findByRole('heading', { name: 'Найдено 2 позиции' })
    expect(screen.queryByRole('heading', { name: 'Проверка ИИ' })).toBeNull()
    expect(screen.queryByText('Открытые источники')).toBeNull()
  })
})

describe('AiSelectionPage: pending, гонки, consent и ошибки API', () => {
  it('pending: кнопка disabled, повторный клик не дублирует запрос, видны этапы ожидания', async () => {
    const user = userEvent.setup()
    const pending = deferred<AiSelectionResult>()
    hoisted.run.mockReturnValue(pending.promise)
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())

    expect(hoisted.run).toHaveBeenCalledTimes(1)
    expect(getSubmit().disabled).toBe(true)
    expect(getSubmit().getAttribute('aria-busy')).toBe('true')
    expect(getSubmit().textContent).toContain('Подбираем…')
    expect(screen.getByText('Расшифровываем VIN и проверяем автомобиль…')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Идёт ИИ-подбор' })).toBeTruthy()
    expect(screen.getAllByText(/это может занять до 2–3 минут/).length).toBeGreaterThanOrEqual(2)
    expect(screen.getByRole('tab', { name: 'VIN' }).hasAttribute('disabled')).toBe(true)
    expect(getConsent().disabled).toBe(true)
    expect(getConsent().checked).toBe(false)

    await user.click(getSubmit())
    expect(hoisted.run).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve(RESULT_VIN)
      await pending.promise
    })
    expect(await screen.findByRole('heading', { name: 'Найдено 2 позиции' })).toBeTruthy()
    expect(getSubmit().disabled).toBe(false)
    expect(screen.queryByText('Расшифровываем VIN и проверяем автомобиль…')).toBeNull()
  })

  it('этапы ожидания меняются по таймеру и не являются серверным прогрессом', async () => {
    vi.useFakeTimers()
    setStatus()
    const pending = deferred<AiSelectionResult>()
    hoisted.run.mockReturnValue(pending.promise)
    render(<AiSelectionPage />)

    fireEvent.change(getVinInput(), { target: { value: VALID_VIN } })
    fireEvent.change(getQueryInput(), { target: { value: QUERY } })
    fireEvent.click(getConsent())
    fireEvent.click(getSubmit())
    expect(hoisted.run).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Расшифровываем VIN и проверяем автомобиль…')).toBeTruthy()

    await act(async () => {
      vi.advanceTimersByTime(1200)
    })
    expect(screen.getByText('ИИ рассуждает, ищет OEM-номера и кроссы FAPI…')).toBeTruthy()

    await act(async () => {
      vi.advanceTimersByTime(2300)
    })
    expect(screen.getByText('Проверяем предложения поставщиков…')).toBeTruthy()

    await act(async () => {
      pending.resolve(EMPTY_RESULT)
      await pending.promise
    })
    vi.useRealTimers()
  })

  it('новый запрос очищает старый результат до ответа и показывает новый', async () => {
    const user = userEvent.setup()
    hoisted.run.mockResolvedValueOnce(RESULT_VIN)
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())
    await screen.findByRole('heading', { name: 'Найдено 2 позиции' })

    const second = deferred<AiSelectionResult>()
    hoisted.run.mockReturnValueOnce(second.promise)
    await user.clear(getQueryInput())
    await user.type(getQueryInput(), 'воздушный фильтр')
    await user.click(getConsent())
    await user.click(getSubmit())

    expect(screen.queryByRole('heading', { name: 'Найдено 2 позиции' })).toBeNull()
    expect(screen.queryAllByRole('article')).toHaveLength(0)
    expect(screen.getByRole('heading', { name: 'Идёт ИИ-подбор' })).toBeTruthy()
    expect(hoisted.run).toHaveBeenCalledTimes(2)
    expect(hoisted.run.mock.calls[1]?.[0]).toMatchObject({ inputType: 'vin', query: 'воздушный фильтр' })

    await act(async () => {
      second.resolve({ ...RESULT_VIN, query: 'воздушный фильтр', items: [RESULT_VIN.items[1]!] })
      await second.promise
    })
    expect(await screen.findByRole('heading', { name: 'Найдено 1 позиция' })).toBeTruthy()
    expect(plain(document.body.textContent)).toContain('воздушный фильтр')
  })

  it('при ошибке API consent сбрасывается, введённые поля сохраняются, ошибка показывается в role=alert', async () => {
    const user = userEvent.setup()
    hoisted.run.mockRejectedValue(new ApiError({ code: 'AI_PHOTO_INVALID', message: 'Фото не распознано', status: 400 }))
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())

    const alert = await screen.findByRole('alert')
    expect(plain(alert.textContent)).toContain('Фото не удалось обработать')
    expect(plain(alert.textContent)).toContain('Фото не распознано')
    expect(getConsent().checked).toBe(false)
    expect(getVinInput().value).toBe(VALID_VIN)
    expect(getQueryInput().value).toBe(QUERY)
    expect(getSubmit().disabled).toBe(false)
    expect(screen.queryByText('Идёт ИИ-подбор')).toBeNull()
  })

  it.each([
    { label: '401', status: 401, code: 'UNAUTHORIZED', expected: 'Сессия истекла' },
    { label: '403', status: 403, code: 'FORBIDDEN', expected: 'Недостаточно прав' },
    { label: '429 RATE_LIMITED', status: 429, code: 'RATE_LIMITED', expected: 'Слишком много запросов' },
    {
      label: '429 AI_PROVIDER_RATE_LIMITED',
      status: 429,
      code: 'AI_PROVIDER_RATE_LIMITED',
      expected: 'Слишком много запросов',
    },
    {
      label: '503 AI_NOT_CONFIGURED',
      status: 503,
      code: 'AI_NOT_CONFIGURED',
      expected: 'ИИ-подбор временно недоступен',
    },
    { label: '503 AI_PROVIDER_AUTH', status: 503, code: 'AI_PROVIDER_AUTH', expected: 'ИИ-сервис временно недоступен' },
    { label: '504 AI_TIMEOUT', status: 504, code: 'AI_TIMEOUT', expected: 'ИИ-сервис не ответил вовремя' },
    {
      label: '503 AI_SUPPLIER_CHECK_FAILED',
      status: 503,
      code: 'AI_SUPPLIER_CHECK_FAILED',
      expected: 'Не удалось проверить предложения поставщиков',
    },
  ])('$label — человеческий alert и форма остаётся рабочей', async ({ status, code, expected }) => {
    const user = userEvent.setup()
    hoisted.run.mockRejectedValue(new ApiError({ code, message: 'сырой текст', status }))
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())

    const alert = await screen.findByRole('alert')
    expect(plain(alert.textContent)).toContain(expected)
    expect(plain(alert.textContent)).not.toContain('сырой текст')
    expect(getConsent().checked).toBe(false)
    expect(getSubmit().disabled).toBe(false)
  })

  it('сетевой сбой показывает человеческий alert, а не падает', async () => {
    const user = userEvent.setup()
    hoisted.run.mockRejectedValue(new ApiUnavailableError())
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())
    const alert = await screen.findByRole('alert')
    expect(plain(alert.textContent)).toContain('Нет связи с сервером')
    expect(alert.getAttribute('role')).toBe('alert')
  })

  it('unmount во время запроса вызывает AbortController.abort()', async () => {
    const user = userEvent.setup()
    const pending = deferred<AiSelectionResult>()
    hoisted.run.mockReturnValue(pending.promise)
    const view = render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())
    expect(hoisted.run).toHaveBeenCalledTimes(1)
    const signal = (hoisted.run.mock.calls[0]?.[1] as { signal: AbortSignal }).signal
    expect(signal.aborted).toBe(false)

    view.unmount()
    expect(signal.aborted).toBe(true)
  })

  it('unmount освобождает blob-превью выбранного фото', async () => {
    const user = userEvent.setup()
    const revoke = URL.revokeObjectURL as ReturnType<typeof vi.fn>
    const view = render(<AiSelectionPage />)
    await switchToPhoto(user)
    await user.upload(screen.getByLabelText('Выбрать файл СТС'), deferredFile('sts.png', 'image/png'))
    expect(screen.getByRole('img', { name: 'Предпросмотр фото СТС' })).toBeTruthy()
    view.unmount()
    expect(revoke).toHaveBeenCalledWith('blob:preview-1')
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
      itemId: 'ai-1',
      brand: 'BOSCH',
      article: 'F-1',
      name: 'Фильтр масляный Bosch F-1',
      reason: 'Оригинальный номер подтверждён каталогом',
      confidence: 'high',
      analogsStatus: 'ready',
      analogs: ANALOGS,
      analogsTotal: ANALOGS.length,
      analogsTruncated: false,
      ...overrides,
    }
  }

  async function submitResult(result: AiSelectionResult) {
    const user = userEvent.setup()
    hoisted.run.mockResolvedValue(result)
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())
    expect(await screen.findByRole('heading', { name: /Найдено \d+ позиц/ })).toBeTruthy()
    return user
  }

  it('группа с itemId: оригинал с оффером/проценкой/копированием, аналоги — рейтинг и ссылки без цен', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const result: AiSelectionResult = {
      ...RESULT_VIN,
      items: [RESULT_VIN.items[0]!],
      analogGroups: [makeGroup()],
    }
    const user = await submitResult(result)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    expect(screen.getByRole('heading', { name: 'Найдено 1 позиция' })).toBeTruthy()
    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(screen.getByText('Оригинал (OEM)')).toBeTruthy()
    const bodyText = plain(document.body.textContent)
    expect(bodyText).toContain('BOSCH')
    expect(bodyText).toContain('F-1')
    expect(bodyText).toContain('Фильтр масляный Bosch F-1')
    expect(bodyText).toContain(plain(safeFormatRub(120000)))
    expect(bodyText).toContain('Под заказ · 2 дн.')
    expect(bodyText).toContain('Ещё 1 предложение')
    expect(bodyText).toContain('MANN-FILTER W-1')

    // У оригинала ровно одна exact-ссылка «Проверить в проценке» — аналоги называются иначе.
    const originLink = screen.getByRole('link', { name: 'Проверить в проценке' })
    expect(originLink.getAttribute('href')).toBe('/procenka?article=F-1&brand=BOSCH')
    await user.click(screen.getByRole('button', { name: 'Скопировать артикул' }))
    expect(writeText).toHaveBeenCalledWith('F-1')
    expect(await screen.findByText('Артикул BOSCH F-1 скопирован.')).toBeTruthy()

    const region = screen.getByRole('region', { name: 'Аналоги оригинала' })
    expect(within(region).getByRole('heading', { level: 4, name: 'Аналоги оригинала (FAPI)' })).toBeTruthy()
    expect(within(region).getByText('Найдено аналогов: 4')).toBeTruthy()
    const list = within(region).getByRole('list', { name: 'Аналоги FAPI' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
    expect(within(list).queryAllByRole('article')).toHaveLength(0)
    expect(within(list).getByText('BILSTEIN')).toBeTruthy()
    expect(within(list).getByText('24-184991')).toBeTruthy()
    expect(within(list).getByText('Амортизатор газомасляный')).toBeTruthy()
    expect(within(list).getByText('Подтверждено производителем').getAttribute('title')).toBe(
      'Подтверждено производителем. Подтверждают: 4 · Возражают: 0',
    )
    expect(within(list).getByText('Подойдут')).toBeTruthy()
    expect(within(list).getByText('Только с консультацией специалиста')).toBeTruthy()
    expect(within(list).getByText('Рейтинг недоступен')).toBeTruthy()
    expect(within(list).getByLabelText('Подойдут. Подтверждают: 2 · Возражают: 0')).toBeTruthy()
    expect(
      within(list).getByLabelText('Рейтинг недоступен: FAPI не вернул оценку взаимозаменяемости.'),
    ).toBeTruthy()

    // У аналогов нет цен, оффера, наличия и корзины.
    expect(region.querySelector('.crm-ai-offer')).toBeNull()
    expect(plain(region.textContent)).not.toContain(plain(safeFormatRub(120000)))
    expect(within(region).queryByRole('button', { name: /Скопировать/ })).toBeNull()
    expect(within(region).getByText(/FAPI отдаёт номера и названия; цены и наличие не проверены/)).toBeTruthy()

    const analogLink = within(list).getByRole('link', { name: 'Проверить в проценке: BILSTEIN 24-184991' })
    expect(analogLink.getAttribute('href')).toBe('/procenka?article=24-184991&brand=BILSTEIN')
    expect(plain(analogLink.textContent)).toBe('Проверить в проценке: BILSTEIN 24-184991')
    expect(screen.getAllByRole('link', { name: 'Проверить в проценке' })).toHaveLength(1)
  })

  it('показывает первые 5 аналогов, раскрывает остальные и выводит «Показано X из Y» при усечении', async () => {
    const seven = Array.from({ length: 7 }, (_, index) => ({
      brand: 'ANALOG',
      article: `A-${index + 1}`,
      name: `Аналог ${index + 1}`,
      rating: null,
      isOriginal: false as const,
    }))
    const user = await submitResult({
      ...RESULT_VIN,
      items: [RESULT_VIN.items[0]!],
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
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(within(region).queryByText('Показано 7 из 12 аналогов FAPI')).toBeNull()

    await user.click(toggle)
    expect(within(list).getAllByRole('listitem')).toHaveLength(7)
    expect(within(list).getByText('Аналог 6')).toBeTruthy()
    expect(within(list).getByText('Аналог 7')).toBeTruthy()
    expect(within(region).getByRole('button', { name: 'Свернуть' }).getAttribute('aria-expanded')).toBe('true')
    expect(within(region).getByText('Показано 7 из 12 аналогов FAPI')).toBeTruthy()

    await user.click(within(region).getByRole('button', { name: 'Свернуть' }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(5)
    expect(within(region).getByRole('button', { name: 'Показать ещё 2' }).getAttribute('aria-expanded')).toBe('false')
  })

  it('itemId null и пустые items: нет глобального empty-state, нет оффера, ссылка ведёт в проценку', async () => {
    await submitResult({
      ...RESULT_VIN,
      items: [],
      analogGroups: [
        makeGroup({
          id: 'analog-null',
          itemId: null,
          brand: 'BOSCH',
          article: 'F-999',
          name: null,
          reason: '',
          confidence: 'medium',
          analogs: [ANALOGS[0]!],
          analogsTotal: 1,
        }),
      ],
    })

    expect(screen.queryByRole('heading', { name: 'Подходящих позиций не найдено' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Найдено 1 позиция' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 3, name: 'F-999' })).toBeTruthy()
    expect(screen.getByText('Оригинальный номер найден, предложений поставщиков по нему сейчас нет.')).toBeTruthy()
    const procenkaLink = screen.getByRole('link', { name: 'Проверить в проценке' })
    expect(procenkaLink.getAttribute('href')).toBe('/procenka?article=F-999&brand=BOSCH')
    expect(document.querySelector('.crm-ai-offer')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Скопировать артикул' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Аналоги оригинала' })).toBeTruthy()
    expect(
      screen.getByRole('link', { name: 'Проверить в проценке: BILSTEIN 24-184991' }).getAttribute('href'),
    ).toBe('/procenka?article=24-184991&brand=BILSTEIN')
  })

  it('ready без аналогов показывает честное сообщение FAPI и не рисует пустой список', async () => {
    await submitResult({
      ...RESULT_VIN,
      items: [RESULT_VIN.items[0]!],
      analogGroups: [makeGroup({ analogs: [], analogsTotal: 0, analogsTruncated: false })],
    })
    const region = screen.getByRole('region', { name: 'Аналоги оригинала' })
    expect(
      within(region).getByText('Аналоги не найдены: FAPI не вернул аналогов для этого оригинального номера.'),
    ).toBeTruthy()
    expect(within(region).queryByRole('list')).toBeNull()
    expect(within(region).queryByRole('button', { name: /Показать ещё/ })).toBeNull()
  })

  it('blocked_external: показывает warning из ответа', async () => {
    await submitResult({
      ...RESULT_VIN,
      items: [RESULT_VIN.items[0]!],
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
    expect(plain(within(region).getByRole('status').textContent)).toBe('FAPI-ключ не настроен: аналоги недоступны.')
    expect(within(region).queryByRole('list')).toBeNull()
  })

  it('error без warning: безопасный fallback про FAPI', async () => {
    await submitResult({
      ...RESULT_VIN,
      items: [RESULT_VIN.items[0]!],
      analogGroups: [
        makeGroup({
          analogs: [],
          analogsTotal: 0,
          analogsStatus: 'error',
        }),
      ],
    })
    const region = screen.getByRole('region', { name: 'Аналоги оригинала' })
    expect(plain(within(region).getByRole('status').textContent)).toBe(
      'Не удалось проверить аналоги в FAPI. Проверьте номер в проценке или повторите позже.',
    )
    expect(within(region).queryByRole('list')).toBeNull()
  })

  it('warning при ready со списком: показывает и предупреждение, и аналоги', async () => {
    await submitResult({
      ...RESULT_VIN,
      items: [RESULT_VIN.items[0]!],
      analogGroups: [
        makeGroup({
          analogs: [ANALOGS[0]!],
          analogsTotal: 1,
          warning: 'Часть аналогов не проверена.',
        }),
      ],
    })
    const region = screen.getByRole('region', { name: 'Аналоги оригинала' })
    expect(plain(within(region).getByRole('status').textContent)).toBe('Часть аналогов не проверена.')
    expect(within(region).getByRole('list', { name: 'Аналоги FAPI' })).toBeTruthy()
    expect(within(region).getByText('BILSTEIN')).toBeTruthy()
  })

  it('legacy без analogGroups рендерит старые карточки items и не показывает блок аналогов', async () => {
    await submitResult(RESULT_VIN)
    expect(screen.getAllByRole('article')).toHaveLength(2)
    expect(screen.queryByRole('region', { name: 'Аналоги оригинала' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Аналоги оригинала (FAPI)' })).toBeNull()
  })

  it('глобальный empty-state только когда и items, и analogGroups пусты', async () => {
    const user = userEvent.setup()
    hoisted.run.mockResolvedValue({ ...RESULT_VIN, items: [], analogGroups: [] })
    render(<AiSelectionPage />)
    await fillVinForm(user)
    await user.click(getSubmit())
    expect(await screen.findByRole('heading', { name: 'Подходящих позиций не найдено' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Аналоги оригинала' })).toBeNull()
  })
})

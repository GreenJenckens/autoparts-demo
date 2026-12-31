import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PickRequestDto } from '../../lib/requests-api'

const hoisted = vi.hoisted(() => ({
  session: {
    status: 'authenticated' as const,
    user: {
      id: 'u-1',
      email: 'demo@example.test',
      name: 'Демо Пользователь',
      role: 'owner' as 'owner' | 'manager' | 'accountant',
    },
    company: { id: 'c-1', name: 'ООО «Демо»', inn: '5500000000' },
  },
}))

vi.mock('../../lib/session', () => ({ useSession: () => hoisted.session }))
vi.mock('../../lib/requests-api', () => ({
  listPickRequests: vi.fn(),
  setPickRequestStatus: vi.fn(),
}))

import { listPickRequests, setPickRequestStatus } from '../../lib/requests-api'
import { RequestsScreen } from '../../routes/requests'
import { RequestsV2Screen, type RequestsV2ScreenProps } from './RequestsV2'

function request(overrides: Partial<PickRequestDto> & Pick<PickRequestDto, 'id'>): PickRequestDto {
  return {
    name: 'Иван Тестов',
    phone: '+7 000 000-00-03',
    email: null,
    vehicle: null,
    part: 'Колодки тормозные',
    comment: null,
    status: 'new',
    createdAt: '2026-12-16T12:00:00+06:00',
    updatedAt: '2026-12-16T12:00:00+06:00',
    ...overrides,
  }
}

function pageOf(items: PickRequestDto[]) {
  const counts = { all: items.length, new: 0, in_progress: 0, done: 0, cancelled: 0 }
  for (const item of items) counts[item.status]++
  return { items, counts, nextCursor: items.length === 100 ? items[99]!.id : null }
}
const ROWS: PickRequestDto[] = [
  request({
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Анна Петрова',
    phone: '+7 000 000-00-17',
    email: 'anna@example.test',
    vehicle: 'Toyota Camry XV70',
    part: 'Колодки тормозные передние',
    comment: 'Нужны сегодня после 18:00',
    status: 'new',
    createdAt: '2026-12-16T18:40:00+06:00',
  }),
  request({
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Сергей Волков',
    phone: '+7 000 000-00-20',
    part: 'Фильтр масляный 90915-YZZE1',
    status: 'in_progress',
    createdAt: '2026-12-16T15:05:00+06:00',
  }),
  request({
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Мария Лебедева',
    phone: '+7 000 000-00-23',
    email: 'maria@example.test',
    vehicle: 'Lada Vesta SW Cross',
    part: 'Щётки стеклоочистителя',
    comment: 'Комплект',
    status: 'done',
    createdAt: '2026-12-15T10:20:00+06:00',
  }),
  request({
    id: '44444444-4444-4444-8444-444444444444',
    name: 'Пётр Смирнов',
    phone: '+7 000 000-00-24',
    vehicle: 'Kia Rio IV',
    part: 'Амортизатор задний',
    status: 'cancelled',
    createdAt: '2026-12-14T09:10:00+06:00',
  }),
]

function renderScreen(overrides: Partial<RequestsV2ScreenProps> = {}) {
  const props: RequestsV2ScreenProps = {
    items: ROWS,
    loading: false,
    error: null,
    actionError: null,
    failedAction: null,
    canWrite: true,
    userName: 'Демо Пользователь',
    roleLabel: 'Владелец',
    pendingById: {},
    onRefresh: vi.fn(),
    onRetry: vi.fn(),
    onSetStatus: vi.fn(),
    onRetryAction: vi.fn(),
    onDismissActionError: vi.fn(),
    ...overrides,
  }
  return { props, ...render(<RequestsV2Screen {...props} />) }
}

function rows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('tbody tr.req2-row'))
}

function compactText(element: Element | null): string {
  return (element?.textContent ?? '').replace(/\s+/g, '')
}

function stubCompactViewport(): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query === '(max-width: 1199px)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  )
}

beforeEach(() => {
  hoisted.session.user.role = 'owner'
  vi.mocked(listPickRequests).mockReset().mockResolvedValue(pageOf(ROWS))
  vi.mocked(setPickRequestStatus).mockReset().mockImplementation(async (id, status) => request({ id, status }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('RequestsV2Screen: hero, табло и реестр на реальных полях DTO', () => {
  it('hero показывает H1, кикер, честный чип, время и роль', () => {
    const { container } = renderScreen()
    expect(screen.getByRole('heading', { level: 1, name: 'Запросы подбора' })).toBeTruthy()
    expect(screen.getByText('Обращения с сайта', { selector: '.req2-hero__kicker' })).toBeTruthy()
    expect(screen.getByText('в выборке 4 обращения')).toBeTruthy()
    expect(screen.getByText(/Демо Пользователь · владелец/)).toBeTruthy()

    const heroTime = container.querySelector('.req2-hero__meta time')
    expect(heroTime?.textContent ?? '').toMatch(/^\d{2}:\d{2}, \d{2}\.\d{2}\.\d{4}$/)
    expect(heroTime?.getAttribute('datetime')).toBeTruthy()
    expect(screen.getByText(/^местное время, UTC(?:[+-]\d+(?::\d{2})?)?$/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Обновить' })).toBeTruthy()
  })

  it('табло считает статусы загруженной выборки, а таблица показывает реальные поля', () => {
    const { container } = renderScreen()
    const board = screen.getByRole('region', { name: 'Сводка обращений' })
    const disclosure = board.querySelector('details')!
    expect(disclosure.open).toBe(false)
    fireEvent.click(within(board).getByText('Сводка и пояснения к статусам'))
    expect(disclosure.open).toBe(true)
    expect(
      Array.from(board.querySelectorAll('.req2-board__value')).map((node) => node.textContent),
    ).toEqual(['4', '1', '1', '1', '1'])
    for (const label of ['По запросу', 'Новые', 'В работе', 'Закрыты', 'Отменены']) {
      expect(within(board).getByText(label)).toBeTruthy()
    }

    const table = screen.getByRole('table')
    expect(within(table).getByText('Анна Петрова')).toBeTruthy()
    expect(within(table).getByText('Сергей Волков')).toBeTruthy()
    expect(within(table).getByText('Мария Лебедева')).toBeTruthy()
    expect(within(table).getByText('Пётр Смирнов')).toBeTruthy()
    expect(within(table).getByText('Toyota Camry XV70')).toBeTruthy()
    expect(within(table).getByText('Колодки тормозные передние')).toBeTruthy()
    expect(within(table).getByText('Нужны сегодня после 18:00')).toBeTruthy()
    for (const label of ['Новая', 'В работе', 'Закрыта', 'Отменена']) {
      expect(within(table).getByText(label)).toBeTruthy()
    }

    const phone = within(table).getByRole('link', { name: '+7 000 000-00-17' })
    expect(phone.getAttribute('href')).toBe('tel:+70000000017')
    const email = within(table).getByRole('link', { name: 'anna@example.test' })
    expect(email.getAttribute('href')).toBe('mailto:anna@example.test')
    expect(within(table).getByText('ID 11111111').getAttribute('title')).toBe(
      'ID обращения: 11111111-1111-4111-8111-111111111111',
    )

    const bodyRows = rows(container)
    expect(bodyRows).toHaveLength(4)
    // У Сергея нет email и автомобиля: прочерк и только телефон, без выдуманных значений.
    const sergeyRow = bodyRows[1]!
    expect(within(sergeyRow).getByText('—')).toBeTruthy()
    expect(within(sergeyRow).getAllByRole('link')).toHaveLength(1)
    // Даты — настоящие <time> из createdAt.
    expect(Array.from(table.querySelectorAll('tbody time')).map((node) => node.getAttribute('datetime'))).toEqual(
      ROWS.map((item) => item.createdAt),
    )
    // Никаких полей, которых нет в PickRequestDto.
    expect(container.textContent).not.toMatch(/VIN|менеджер|сумма|оплата|номер заказа|заказ №/i)
  })
})

describe('RequestsV2Screen: воронка, поиск и сброс', () => {
  it('фильтр по статусу меняет только показанные строки; счётчики остаются по всей выборке', () => {
    const { container } = renderScreen()
    const funnel = screen.getByRole('group', { name: 'Воронка обращений: фильтр по статусу' })
    const btn = (name: RegExp): HTMLButtonElement => within(funnel).getByRole('button', { name }) as HTMLButtonElement

    expect(compactText(btn(/Все/))).toBe('Все4')
    expect(compactText(btn(/Новые/))).toBe('Новые1')
    expect(compactText(btn(/В работе/))).toBe('Вработе1')
    expect(compactText(btn(/Закрыты/))).toBe('Закрыты1')
    expect(compactText(btn(/Отменены/))).toBe('Отменены1')
    expect(btn(/Все/).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(btn(/В работе/))
    expect(btn(/В работе/).getAttribute('aria-pressed')).toBe('true')
    expect(btn(/Все/).getAttribute('aria-pressed')).toBe('false')
    expect(rows(container).map((row) => row.textContent)).toHaveLength(1)
    expect(screen.getByText('Сергей Волков')).toBeTruthy()
    expect(screen.getByText('4 обращения · показано 1')).toBeTruthy()
    // Счётчики воронки не сузились от фильтра.
    expect(compactText(btn(/Новые/))).toBe('Новые1')
    expect(compactText(btn(/Все/))).toBe('Все4')

    fireEvent.click(btn(/Все/))
    expect(rows(container)).toHaveLength(4)
    expect(screen.getByText('4 обращения · показано 4')).toBeTruthy()
  })

  it('поиск идёт по имени, телефону, email, авто, запросу и комментарию; «Сбросить» очищает всё', () => {
    const { container } = renderScreen()
    const input = screen.getByLabelText('Поиск по обращениям') as HTMLInputElement

    fireEvent.change(input, { target: { value: '0020' } })
    expect(rows(container)).toHaveLength(1)
    expect(screen.getByText('Сергей Волков')).toBeTruthy()
    const matched = ROWS.find(item => item.name === 'Сергей Волков')!
    expect(screen.getByText(matched.phone)).toBeTruthy()
    expect(screen.getByText(matched.part)).toBeTruthy()
    if (matched.comment) expect(screen.getByText(matched.comment)).toBeTruthy()

    fireEvent.change(input, { target: { value: 'колодки' } })
    expect(rows(container)).toHaveLength(1)
    expect(screen.getByText('Анна Петрова')).toBeTruthy()

    fireEvent.change(input, { target: { value: 'смирнов' } })
    expect(screen.getByText('Пётр Смирнов')).toBeTruthy()
    expect(rows(container)).toHaveLength(1)

    fireEvent.change(input, { target: { value: 'vesta' } })
    expect(screen.getByText('Мария Лебедева')).toBeTruthy()
    expect(rows(container)).toHaveLength(1)

    fireEvent.change(input, { target: { value: 'example.test' } })
    expect(rows(container)).toHaveLength(2)

    // Комбинация фильтра и поиска, которая ничего не находит.
    const funnel = screen.getByRole('group', { name: 'Воронка обращений: фильтр по статусу' })
    fireEvent.click(within(funnel).getByRole('button', { name: /Закрыты/ }))
    fireEvent.change(input, { target: { value: 'Анна' } })
    expect(rows(container)).toHaveLength(0)
    expect(screen.getByText('Ничего не найдено')).toBeTruthy()
    expect(screen.getByText(/Обращения не удалены — измените запрос или снимите фильтр/)).toBeTruthy()
    expect(screen.getByText('статус «Закрыты» · поиск «Анна»')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    expect(rows(container)).toHaveLength(4)
    expect(input.value).toBe('')
    expect(within(funnel).getByRole('button', { name: /Все/ }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByText('Активно:')).toBeNull()

    // Пустой результат поиска и сброс из состояния «Ничего не найдено».
    fireEvent.change(input, { target: { value: 'нет такого' } })
    expect(screen.getByText('Ничего не найдено')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтр и поиск' }))
    expect(rows(container)).toHaveLength(4)
    expect(input.value).toBe('')
  })
})

describe('RequestsV2Screen: действия статусов и права', () => {
  it('сохраняет прежние переходы: new — «В работу»/«Закрыть», in_progress и cancelled — «Закрыть», done — без действий', () => {
    const onSetStatus = vi.fn()
    const { container } = renderScreen({ onSetStatus })
    const bodyRows = rows(container)
    const names = (index: number): string[] =>
      within(bodyRows[index]!).queryAllByRole('button').map((button) => button.textContent?.trim() ?? '')

    expect(names(0)).toEqual(['В работу', 'Закрыть'])
    expect(names(1)).toEqual(['Закрыть'])
    expect(names(2)).toEqual([])
    expect(names(3)).toEqual(['Закрыть'])

    fireEvent.click(within(bodyRows[0]!).getByRole('button', { name: 'В работу' }))
    expect(onSetStatus).toHaveBeenLastCalledWith(ROWS[0]!.id, 'in_progress')
    fireEvent.click(within(bodyRows[0]!).getByRole('button', { name: 'Закрыть' }))
    fireEvent.click(within(bodyRows[0]!).getByRole('button', { name: 'Да, закрыть' }))
    expect(onSetStatus).toHaveBeenLastCalledWith(ROWS[0]!.id, 'done')
    fireEvent.click(within(bodyRows[1]!).getByRole('button', { name: 'Закрыть' }))
    fireEvent.click(within(bodyRows[1]!).getByRole('button', { name: 'Да, закрыть' }))
    expect(onSetStatus).toHaveBeenLastCalledWith(ROWS[1]!.id, 'done')
    fireEvent.click(within(bodyRows[3]!).getByRole('button', { name: 'Закрыть' }))
    fireEvent.click(within(bodyRows[3]!).getByRole('button', { name: 'Да, закрыть' }))
    expect(onSetStatus).toHaveBeenLastCalledWith(ROWS[3]!.id, 'done')
    expect(within(bodyRows[2]!).getByLabelText('Обращение закрыто')).toBeTruthy()
  })

  it('во время сохранения строка блокирует кнопки и помечает активную aria-busy', () => {
    const { container } = renderScreen({ pendingById: { [ROWS[0]!.id]: 'in_progress' } })
    const bodyRows = rows(container)
    const work = within(bodyRows[0]!).getByRole('button', { name: 'В работу' }) as HTMLButtonElement
    const close = within(bodyRows[0]!).getByRole('button', { name: 'Закрыть' }) as HTMLButtonElement

    expect(work.disabled).toBe(true)
    expect(close.disabled).toBe(true)
    expect(work.getAttribute('aria-busy')).toBe('true')
    expect(close.getAttribute('aria-busy')).toBeNull()
    expect(work.querySelector('.req2-spin')).not.toBeNull()
    // Другая строка остаётся доступной.
    expect((within(bodyRows[1]!).getByRole('button', { name: 'Закрыть' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('без orders:write реестр доступен только для чтения', () => {
    renderScreen({ canWrite: false })
    expect(screen.getByText('только чтение')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'В работу' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Закрыть' })).toBeNull()
    expect(screen.getByText('Ваша роль — только чтение: изменять статус обращений нельзя.')).toBeTruthy()
    expect(screen.getByRole('table')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Сводка обращений' })).toBeTruthy()
  })
})

describe('RequestsV2Screen: честные loading / error / empty / retry', () => {
  it('первичная загрузка — скелет и «—» в воронке, без выдуманных строк', () => {
    const { container } = renderScreen({ items: null, loading: true })
    expect(screen.getByText('Загружаем обращения…')).toBeTruthy()
    expect(screen.getAllByText('загружаем обращения…').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Сводка обращений' })).toBeNull()
    expect(container.querySelectorAll('.req2-row')).toHaveLength(0)

    const funnel = screen.getByRole('group', { name: 'Воронка обращений: фильтр по статусу' })
    for (const button of within(funnel).getAllByRole('button')) {
      expect((button as HTMLButtonElement).disabled).toBe(true)
      expect(button.textContent).toContain('—')
    }
    expect((screen.getByRole('button', { name: 'Обновить' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('ошибка первичной загрузки — alert с текстом ошибки и «Повторить», без пустого реестра', () => {
    const onRetry = vi.fn()
    renderScreen({ items: null, loading: false, error: 'Сервис недоступен', onRetry })
    expect(screen.getAllByText('выборка недоступна').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Не удалось загрузить обращения')).toBeTruthy()
    expect(screen.getByText('Проверьте соединение с сервером и повторите попытку.')).toBeTruthy()
    expect(screen.getByText('Сервис недоступен')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByText('Обращений пока нет')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Сводка обращений' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('пустая выборка — «Обращений пока нет» с прежним текстом и нулями в воронке', () => {
    renderScreen({ items: [] })
    expect(screen.getByText('Обращений пока нет')).toBeTruthy()
    expect(screen.getByText('Когда клиент отправит запрос подбора с сайта, он появится здесь.')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Сводка обращений' })).toBeNull()
    expect(screen.getByText('0 обращений · показано 0')).toBeTruthy()
    const funnel = screen.getByRole('group', { name: 'Воронка обращений: фильтр по статусу' })
    expect(within(funnel).getAllByRole('button').map((button) => compactText(button))).toEqual([
      'Все0',
      'Новые0',
      'Вработе0',
      'Закрыты0',
      'Отменены0',
    ])
  })

  it('ошибка обновления при уже загруженном списке — уведомление и «Повторить», таблица остаётся', () => {
    const { container } = renderScreen({ error: 'Сеть недоступна' })
    expect(screen.getByRole('table')).toBeTruthy()
    expect(rows(container)).toHaveLength(4)
    expect(screen.getByText('Не удалось обновить список обращений')).toBeTruthy()
    expect(screen.getByText('Сеть недоступна')).toBeTruthy()
    expect(screen.getByText('в выборке 4 обращения · ошибка обновления')).toBeTruthy()
    expect(screen.getByText('4 обращения · показано 4 · обновление не удалось')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Сводка обращений' })).toBeTruthy()
  })

  it('ошибка действия — alert с сообщением, «Повторить» и «Скрыть»', () => {
    const onRetryAction = vi.fn()
    const onDismissActionError = vi.fn()
    renderScreen({
      actionError: 'Сервер отклонил статус',
      failedAction: { id: ROWS[0]!.id, status: 'in_progress' },
      onRetryAction,
      onDismissActionError,
    })
    const alert = screen.getByRole('alert')
    expect(within(alert).getByText('Не удалось обновить заявку')).toBeTruthy()
    expect(within(alert).getByText('Сервер отклонил статус')).toBeTruthy()
    // Список и действия при этом не подменяются.
    expect(screen.getByRole('table')).toBeTruthy()
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' }))
    expect(onRetryAction).toHaveBeenCalledTimes(1)
    fireEvent.click(within(alert).getByRole('button', { name: 'Скрыть' }))
    expect(onDismissActionError).toHaveBeenCalledTimes(1)
  })

  it('обновление при уже загруженном списке — без скелета, с подписью «обновляем…»', () => {
    renderScreen({ loading: true })
    expect(screen.getByRole('table')).toBeTruthy()
    expect(screen.queryByText('Загружаем обращения…')).toBeNull()
    expect(screen.getByText('в выборке 4 обращения · обновляем…')).toBeTruthy()
    expect(screen.getByText('4 обращения · показано 4 · обновляем…')).toBeTruthy()
    const refresh = screen.getByRole('button', { name: 'Обновить' }) as HTMLButtonElement
    expect(refresh.disabled).toBe(true)
    expect(refresh.getAttribute('aria-busy')).toBe('true')
  })
})

describe('RequestsV2Screen: карточки на узком экране', () => {
  it('< 1200 px показывает карточки с теми же реальными полями, статусами и действиями', () => {
    stubCompactViewport()
    const onSetStatus = vi.fn()
    const { container } = renderScreen({ onSetStatus })
    expect(screen.queryByRole('table')).toBeNull()
    const cards = Array.from(container.querySelectorAll<HTMLElement>('.req2-card'))
    expect(cards).toHaveLength(4)
    expect(screen.getByRole('heading', { level: 3, name: 'Анна Петрова' })).toBeTruthy()

    const first = cards[0]!
    expect(within(first).getByText('Toyota Camry XV70')).toBeTruthy()
    expect(within(first).getByText('Колодки тормозные передние')).toBeTruthy()
    expect(within(first).getByText('Нужны сегодня после 18:00')).toBeTruthy()
    expect(within(first).getByRole('link', { name: '+7 000 000-00-17' }).getAttribute('href')).toBe(
      'tel:+70000000017',
    )
    expect(within(first).getByRole('link', { name: 'anna@example.test' }).getAttribute('href')).toBe(
      'mailto:anna@example.test',
    )
    expect(within(first).getByText('Новая')).toBeTruthy()

    fireEvent.click(within(first).getByRole('button', { name: 'В работу' }))
    expect(onSetStatus).toHaveBeenLastCalledWith(ROWS[0]!.id, 'in_progress')
    fireEvent.click(within(first).getByRole('button', { name: 'Закрыть' }))
    fireEvent.click(within(first).getByRole('button', { name: 'Да, закрыть' }))
    expect(onSetStatus).toHaveBeenLastCalledWith(ROWS[0]!.id, 'done')

    // Закрытая карточка: заметка вместо действий.
    const doneCard = cards[2]!
    expect(within(doneCard).queryByRole('button')).toBeNull()
    expect(within(doneCard).getByText('Обращение закрыто; действий нет.')).toBeTruthy()
    // Отменённая сохраняет прежнюю кнопку «Закрыть».
    expect(within(cards[3]!).getByRole('button', { name: 'Закрыть' })).toBeTruthy()
  })

  it('на узком экране без orders:write карточки без кнопок и без заметки о закрытии', () => {
    stubCompactViewport()
    const { container } = renderScreen({ canWrite: false })
    expect(container.querySelectorAll('.req2-card')).toHaveLength(4)
    expect(screen.queryByRole('button', { name: 'В работу' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Закрыть' })).toBeNull()
    expect(screen.getByText('Ваша роль — только чтение: изменять статус обращений нельзя.')).toBeTruthy()
    expect(screen.getByText('только чтение')).toBeTruthy()
    expect(screen.queryByText('Обращение закрыто; действий нет.')).toBeNull()
  })

  it('скелет на узком экране — карточный', () => {
    stubCompactViewport()
    const { container } = renderScreen({ items: null, loading: true })
    expect(screen.getByText('Загружаем обращения…')).toBeTruthy()
    expect(container.querySelector('.req2-skeleton--cards')).not.toBeNull()
    expect(container.querySelectorAll('.req2-skeleton__row')).toHaveLength(3)
  })
})

describe('RequestsScreen: контейнер, API и права', () => {
  it('обновляет строку второй страницы по ответу PATCH и сохраняет курсор следующей', async () => {
    const first = Array.from({ length: 100 }, (_, i) => request({ id: `latest-${i}`, status: 'done' }))
    const second = [ROWS[0]!, ...Array.from({ length: 99 }, (_, i) => request({ id: `older-${i}`, status: 'done' }))]
    const saved = { ...ROWS[0]!, status: 'in_progress' as const, part: 'Уточнено сервером' }
    vi.mocked(listPickRequests).mockResolvedValueOnce(pageOf(first)).mockResolvedValueOnce(pageOf(second)).mockResolvedValueOnce(pageOf([ROWS[1]!]))
    vi.mocked(setPickRequestStatus).mockResolvedValueOnce(saved)

    const { container } = render(<RequestsScreen />)
    const olderButton = await screen.findByRole('button', { name: 'Загрузить более ранние обращения' })
    fireEvent.click(olderButton)
    const row = (await screen.findByText(saved.name)).closest('tr')!
    fireEvent.click(within(row).getByRole('button', { name: 'В работу' }))

    await within(row).findByText('Уточнено сервером')
    expect(within(row).getByText('В работе')).toBeTruthy()
    expect(setPickRequestStatus).toHaveBeenCalledWith(saved.id, 'in_progress')
    expect(rows(container)).toHaveLength(200)
    expect(listPickRequests).toHaveBeenCalledTimes(2)
    fireEvent.click(olderButton)
    await screen.findByText(ROWS[1]!.name)
    expect(listPickRequests).toHaveBeenLastCalledWith(second[99]!.id, {query: '', filter: 'all'})
    expect(rows(container)).toHaveLength(201)
  })

  it('показывает ошибку загрузки и повторяет запрос по «Повторить»', async () => {
    vi.mocked(listPickRequests)
      .mockReset()
      .mockRejectedValueOnce(new Error('API недоступен'))
      .mockResolvedValueOnce(pageOf(ROWS))

    render(<RequestsScreen />)
    await screen.findByText('Не удалось загрузить обращения')
    expect(screen.getByText('API недоступен')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    await screen.findByRole('table')
    expect(listPickRequests).toHaveBeenCalledTimes(2)
  })

  it('при ошибке PATCH показывает уведомление и повторяет действие', async () => {
    vi.mocked(setPickRequestStatus)
      .mockReset()
      .mockRejectedValueOnce(new Error('Статус не сохранён'))
      .mockResolvedValueOnce({ ...ROWS[0]!, status: 'done' })

    const { container } = render(<RequestsScreen />)
    await screen.findByRole('table')
    const firstRow = rows(container)[0]!
    fireEvent.click(within(firstRow).getByRole('button', { name: 'Закрыть' }))
    fireEvent.click(within(firstRow).getByRole('button', { name: 'Да, закрыть' }))

    await screen.findByText('Не удалось обновить заявку')
    expect(screen.getByText('Статус не сохранён')).toBeTruthy()
    expect(firstRow.getAttribute('data-status')).toBe('new')
    expect(setPickRequestStatus).toHaveBeenCalledTimes(1)
    expect(listPickRequests).toHaveBeenCalledTimes(1)

    const alert = screen.getByRole('alert')
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' }))
    await waitFor(() => expect(setPickRequestStatus).toHaveBeenCalledTimes(2))
    expect(setPickRequestStatus).toHaveBeenLastCalledWith(ROWS[0]!.id, 'done')
    await waitFor(() => expect(screen.queryByText('Не удалось обновить заявку')).toBeNull())
    await waitFor(() => expect(firstRow.getAttribute('data-status')).toBe('done'))
    expect(listPickRequests).toHaveBeenCalledTimes(1)
  })

  it('блокирует кнопки строки, пока PATCH выполняется, и разблокирует по ответу', async () => {
    let finishPatch: ((item: PickRequestDto) => void) | undefined
    vi.mocked(setPickRequestStatus).mockReset().mockImplementation(
      () =>
        new Promise<PickRequestDto>((resolve) => {
          finishPatch = resolve
        }),
    )

    const { container } = render(<RequestsScreen />)
    await screen.findByRole('table')
    const firstRow = rows(container)[0]!
    fireEvent.click(within(firstRow).getByRole('button', { name: 'В работу' }))

    await waitFor(() => expect(within(firstRow).getByRole('button', { name: 'В работу' })).toHaveProperty('disabled', true))
    expect(within(firstRow).getByRole('button', { name: 'Закрыть' })).toHaveProperty('disabled', true)
    expect(within(firstRow).getByRole('button', { name: 'В работу' }).getAttribute('aria-busy')).toBe('true')

    finishPatch?.({ ...ROWS[0]!, status: 'in_progress' })
    await within(firstRow).findByText('В работе')
    expect(within(firstRow).getByRole('button', { name: 'Закрыть' })).toHaveProperty('disabled', false)
    expect(listPickRequests).toHaveBeenCalledTimes(1)
  })

  it('не затирает результат PATCH устаревшим ответом уже начатого обновления', async () => {
    let finishRead: ((items: PickRequestDto[]) => void) | undefined
    vi.mocked(listPickRequests).mockResolvedValueOnce(pageOf(ROWS)).mockImplementationOnce(
      () => new Promise(resolve => { finishRead = items => resolve(pageOf(items)) }),
    )
    vi.mocked(setPickRequestStatus).mockResolvedValueOnce({ ...ROWS[0]!, status: 'in_progress', updatedAt: '2026-12-19T12:00:00Z' })
    const { container } = render(<RequestsScreen />)
    const refresh = await screen.findByRole('button', { name: 'Обновить' })
    const row = (await screen.findByText(ROWS[0]!.name)).closest('tr')!
    fireEvent.click(refresh)
    fireEvent.click(within(row).getByRole('button', { name: 'В работу' }))
    await within(row).findByText('В работе')
    finishRead?.(ROWS)
    await waitFor(() => expect(refresh).toHaveProperty('disabled', false))
    expect(rows(container)[0]!.getAttribute('data-status')).toBe('in_progress')
  })

  it('роль без orders:write (бухгалтер) получает реестр только для чтения', async () => {
    hoisted.session.user.role = 'accountant'
    render(<RequestsScreen />)
    await screen.findByRole('table')
    expect(screen.getByText(/Демо Пользователь · бухгалтер/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'В работу' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Закрыть' })).toBeNull()
    expect(screen.getByText('Ваша роль — только чтение: изменять статус обращений нельзя.')).toBeTruthy()
    expect(setPickRequestStatus).not.toHaveBeenCalled()
  })
})

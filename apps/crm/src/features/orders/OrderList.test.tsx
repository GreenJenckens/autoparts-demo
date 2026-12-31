import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { AnchorHTMLAttributes, ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { safeFormatRub } from '../../lib/money'
import type { OrderSummaryDto } from '../../lib/orders-api'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    children,
    params: _params,
    ...props
  }: { to: string; params?: unknown; children?: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}))

import { OrderList, type OrderListProps } from './OrderList'

afterEach(() => cleanup())

function order(overrides: Partial<OrderSummaryDto> & Pick<OrderSummaryDto, 'id' | 'number'>): OrderSummaryDto {
  return {
    clientId: `client-${overrides.id}`,
    clientName: 'Иван Тестов',
    clientPhone: '+7 000 000-00-03',
    status: 'confirmed',
    totalRetailKopecks: 123400,
    createdAt: '2026-12-16T12:00:00+06:00',
    updatedAt: '2026-12-16T12:00:00+06:00',
    version: 1,
    ...overrides,
  }
}

const ROWS: OrderSummaryDto[] = [
  order({
    id: 'order-a',
    number: '1048',
    clientName: 'Ирина Соколова',
    clientPhone: '+7 000 000-00-03',
    status: 'ready',
    totalRetailKopecks: 987000,
    totalPurchaseKopecks: 612000,
    createdAt: '2026-12-16T20:10:00+06:00',
  }),
  order({
    id: 'order-b',
    number: '1047',
    clientName: 'Андрей Волков',
    clientPhone: '+7 000 000-00-04',
    status: 'draft',
    totalRetailKopecks: 527000,
    createdAt: '2026-12-15T11:54:00+06:00',
  }),
]

function renderList(overrides: Partial<OrderListProps> = {}) {
  const props: OrderListProps = {
    orders: [],
    filters: { search: '' },
    isPending: false,
    isFetching: false,
    error: null,
    onChangeFilters: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  }
  return { props, ...render(<OrderList {...props} />) }
}

function rowNumbers(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.ov-row__number')].map((node) => node.textContent ?? '')
}

describe('OrderList v2: реальные поля DTO и никаких выдуманных денег', () => {
  it('таблица показывает номер, клиента, телефон, статус, розницу, дату и опциональную закупку', () => {
    const { container } = renderList({ orders: ROWS })
    const table = screen.getByRole('table')

    expect(within(table).getByText('№ 1048')).toBeTruthy()
    expect(within(table).getByText('№ 1047')).toBeTruthy()
    expect(within(table).getByText('Ирина Соколова')).toBeTruthy()
    expect(within(table).getByText('+7 000 000-00-03')).toBeTruthy()
    expect(within(table).getByText('Готов к выдаче')).toBeTruthy()
    expect(within(table).getByText('Черновик')).toBeTruthy()
    expect(within(table).getAllByText(safeFormatRub(987000)).length).toBeGreaterThanOrEqual(1)
    expect(within(table).getAllByText(safeFormatRub(527000)).length).toBeGreaterThanOrEqual(1)
    // Закупка есть только у заказа, которому её вернул API.
    expect(within(table).getByText(`закупка ${safeFormatRub(612000)}`)).toBeTruthy()
    expect(within(table).getAllByText(/закупка/)).toHaveLength(1)

    // Ссылки ведут на карточку заказа.
    const links = within(table).getAllByRole('link')
    expect(links.some((link) => link.getAttribute('href') === '/orders/$orderId')).toBe(true)
    expect(within(table).getByRole('link', { name: 'Открыть заказ № 1048' })).toBeTruthy()

    // В разметке нет полей, которых нет в OrderSummaryDto.
    expect(container.textContent).not.toMatch(/оплачен|долг|остаток|следующий шаг|автомобил|госномер|маржа/i)
  })

  it('hero показывает счётчик загруженного и действия роли; табло — честные счётчики выборки', () => {
    renderList({
      orders: ROWS,
      headerActions: <a href="/procenka">Подобрать запчасть</a>,
    })
    expect(screen.getByRole('heading', { level: 1, name: 'Заказы' })).toBeTruthy()
    expect(screen.getByText('загружено 2 заказа')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Подобрать запчасть' })).toBeTruthy()

    const board = screen.getByRole('region', { name: 'Счётчики по загруженной выборке заказов' })
    expect(within(board).getByText('В работе')).toBeTruthy()
    expect(within(board).getByText('Выдано')).toBeTruthy()
    expect(within(board).getByText('Розница выборки')).toBeTruthy()
    // 987 000 + 527 000: розница загруженных, без отменённых.
    expect(within(board).getByText(safeFormatRub(1514000))).toBeTruthy()
    expect(within(board).queryByText(/оплачен|долг|остаток/i)).toBeNull()
  })

  it('с canLoadMore hero говорит «есть ещё», а без него — нет', () => {
    const { rerender } = renderList({ orders: ROWS, canLoadMore: true })
    expect(screen.getByText('загружено 2 заказа · есть ещё')).toBeTruthy()
    rerender(
      <OrderList
        orders={ROWS}
        filters={{ search: '' }}
        isPending={false}
        isFetching={false}
        error={null}
        onChangeFilters={vi.fn()}
        onRetry={vi.fn()}
      />,
    )
    expect(screen.getByText('загружено 2 заказа')).toBeTruthy()
  })
})

describe('OrderList v2: контролы и сохранённая логика', () => {
  it('поиск и статус вызывают onChangeFilters с реальными значениями', () => {
    const { props } = renderList({ orders: ROWS })
    fireEvent.change(screen.getByLabelText('Поиск по заказам'), { target: { value: 'Сок' } })
    const searchCall = (props.onChangeFilters as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as {
      search: string
      status?: string
    }
    expect(searchCall.search).toBe('Сок')

    const select = screen.getByLabelText('Фильтр по статусу заказа') as HTMLSelectElement
    expect([...select.options].map((option) => option.textContent)).toEqual([
      'Все статусы',
      'Черновик',
      'Подтверждён',
      'Заказан у поставщика',
      'Принят',
      'Готов к выдаче',
      'Выдан',
      'Отменён',
    ])
    fireEvent.change(select, { target: { value: 'ready' } })
    const statusCall = (props.onChangeFilters as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as {
      search: string
      status?: string
    }
    expect(statusCall).toMatchObject({ status: 'ready', search: '' })
  })

  it('сортировка переставляет только загруженные строки: новые, старые, сумма ↑/↓', () => {
    const a = order({ id: 'a', number: '1', status: 'confirmed', totalRetailKopecks: 500000, createdAt: '2026-12-15T12:00:00+06:00' })
    const b = order({ id: 'b', number: '2', status: 'ready', totalRetailKopecks: 700000, createdAt: '2026-12-16T12:00:00+06:00' })
    const c = order({ id: 'c', number: '3', status: 'draft', totalRetailKopecks: 900000, createdAt: '2026-12-14T12:00:00+06:00' })
    const { container } = renderList({ orders: [a, b, c] })
    const sort = screen.getByLabelText('Сортировка заказов')

    expect(rowNumbers(container)).toEqual(['№ 2', '№ 1', '№ 3'])
    fireEvent.change(sort, { target: { value: 'old' } })
    expect(rowNumbers(container)).toEqual(['№ 3', '№ 1', '№ 2'])
    fireEvent.change(sort, { target: { value: 'amount-desc' } })
    expect(rowNumbers(container)).toEqual(['№ 3', '№ 2', '№ 1'])
    fireEvent.change(sort, { target: { value: 'amount-asc' } })
    expect(rowNumbers(container)).toEqual(['№ 1', '№ 2', '№ 3'])
  })

  it('активные фильтры показываются, «Сбросить фильтры» очищает и поиск, и статус', () => {
    const { props } = renderList({ orders: [], filters: { status: 'cancelled', search: 'нет' } })
    expect(screen.getByText('Заказы не найдены')).toBeTruthy()
    expect(screen.getByText('поиск «нет» · статус «Отменён»')).toBeTruthy()
    expect(screen.getByText(/Под выбранные условия ничего не подходит/)).toBeTruthy()
    // Табло и строки при пустом результате не показываются.
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Счётчики по загруженной выборке заказов' })).toBeNull()

    const resetButtons = screen.getAllByRole('button', { name: 'Сбросить фильтры' })
    expect(resetButtons.length).toBeGreaterThanOrEqual(1)
    fireEvent.click(resetButtons[0]!)
    const cleared = (props.onChangeFilters as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as {
      search: string
      status?: string
    }
    expect(cleared.search).toBe('')
    expect(cleared.status).toBeUndefined()
  })
})

describe('OrderList v2: честные состояния', () => {
  it('первичная загрузка — скелет, без выдуманных строк', () => {
    const { container } = renderList({ isPending: true })
    expect(screen.getByText('Загружаем заказы…')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(container.querySelectorAll('.ov-row')).toHaveLength(0)
    const board=screen.getByRole('region', {name:'Счётчики по загруженной выборке заказов'})
    expect(board.getAttribute('aria-busy')).toBe('true')
    expect(Array.from(board.querySelectorAll('.ov-board__value'),n=>n.textContent)).toEqual(['—','—','—','—','—'])

  })

  it('ошибка — сообщение и «Повторить» вызывает onRetry; список не подменяется', () => {
    const { props } = renderList({ error: new Error('boom') })
    expect(screen.getByText('Не удалось загрузить заказы')).toBeTruthy()
    expect(screen.getByText('Проверьте соединение с сервером и повторите попытку.')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(props.onRetry).toHaveBeenCalledTimes(1)
  })

  it('пусто без фильтров — «Заказов пока нет», emptyHint и emptyAction роли', () => {
    renderList({
      emptyHint: 'Создание заказа вашей роли недоступно.',
      emptyAction: <button type="button">Обновить список</button>,
    })
    expect(screen.getByText('Заказов пока нет')).toBeTruthy()
    expect(screen.getByText('Создание заказа вашей роли недоступно.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Обновить список' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Сбросить фильтры/ })).toBeNull()
  })

  it('«Показать ещё» вызывает onLoadMore, во время загрузки блокируется и меняет подпись', () => {
    const onLoadMore = vi.fn()
    const { rerender } = renderList({ orders: ROWS, canLoadMore: true, onLoadMore })
    expect(screen.getByText(/можно запросить следующую порцию/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }))
    expect(onLoadMore).toHaveBeenCalledTimes(1)

    rerender(
      <OrderList
        orders={ROWS}
        filters={{ search: '' }}
        isPending={false}
        isFetching
        error={null}
        onChangeFilters={vi.fn()}
        onRetry={vi.fn()}
        canLoadMore
        onLoadMore={onLoadMore}
      />,
    )
    const loadingButton = screen.getByRole('button', { name: 'Загружаем…' }) as HTMLButtonElement
    expect(loadingButton.disabled).toBe(true)
    expect(screen.getByText('показано 2 заказа · обновляем…')).toBeTruthy()
  })

  it('без canLoadMore кнопки «Показать ещё» нет', () => {
    const onLoadMore = vi.fn()
    renderList({ orders: ROWS, canLoadMore: false, onLoadMore })
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull()
    expect(screen.queryByText(/следующую порцию/)).toBeNull()
  })
})

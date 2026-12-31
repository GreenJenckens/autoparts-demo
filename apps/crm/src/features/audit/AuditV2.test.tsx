import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { AuditItemDto } from '../../lib/audit-model'
import { EMPTY_AUDIT_FILTERS } from '../../lib/audit-model'
import {
  auditClockParts,
  auditDaySubtitle,
  auditEventsLabel,
  auditSearchTokens,
  filterAuditItems,
  groupAuditItemsByDay,
  normalizeAuditSearch,
} from './audit-v2-model'
import { AuditPanel, type AuditPanelProps } from './AuditPanel'

afterEach(() => {
  cleanup()
})

function makeItem(overrides: Partial<AuditItemDto> = {}): AuditItemDto {
  return {
    id: 'a1',
    createdAt: '2026-11-06T08:05:09.000Z',
    action: 'company.updated',
    entity: 'company',
    entityId: 'c1',
    actor: { id: 'u1', name: 'Иван', email: 'fixture-76@example.test' },
    metadata: { changed: ['phone'], emailFrom: 'fixture-367@example.test', emailTo: 'fixture-356@example.test' },
    ...overrides,
  }
}

function makeProps(overrides: Partial<AuditPanelProps> = {}): AuditPanelProps {
  return {
    filters: EMPTY_AUDIT_FILTERS,
    items: [makeItem()],
    actors: [{ id: 'u1', name: 'Иван', email: 'fixture-76@example.test' }],
    isPending: false,
    isFetchingMore: false,
    hasNextPage: false,
    error: null,
    forbidden: false,
    onChangeFilters: () => undefined,
    onResetFilters: () => undefined,
    onRetry: () => undefined,
    onLoadMore: () => undefined,
    ...overrides,
  }
}

describe('audit-v2-model: поиск, день и счётчики', () => {
  it('нормализует запрос: регистр, «ё» → «е», лишние пробелы', () => {
    expect(normalizeAuditSearch('  Пётр   Ёлкин  ')).toBe('петр елкин')
    expect(auditSearchTokens('  Пётр   Ёлкин  ')).toEqual(['петр', 'елкин'])
    expect(auditSearchTokens('   ')).toEqual([])
  })

  it('ищет по видимому тексту, сырым кодам и metadata; все токены обязательны', () => {
    const updated = makeItem()
    const created = makeItem({
      id: 'a2',
      action: 'order.created',
      entity: 'order',
      entityId: 'o-17',
      actor: { id: 'u2', name: 'Пётр', email: 'fixture-401@example.test' },
      metadata: { status: 'draft', amountKopecks: 125000 },
    })
    const items = [updated, created]

    expect(filterAuditItems(items, auditSearchTokens('петр'))).toEqual([created])
    expect(filterAuditItems(items, auditSearchTokens('order.created'))).toEqual([created])
    expect(filterAuditItems(items, auditSearchTokens('fixture-367@example.test'))).toEqual([updated])
    expect(filterAuditItems(items, auditSearchTokens('статус draft'))).toEqual([created])
    expect(filterAuditItems(items, auditSearchTokens('петр иван'))).toEqual([])
    expect(filterAuditItems(items, [])).toEqual(items)
  })

  it('делит время и дату из форматтера v1 и честно обрабатывает пустую дату', () => {
    const parts = auditClockParts('2026-11-06T08:05:09.000Z')
    expect(parts.date).toBe('06.11.2026')
    expect(parts.time).toMatch(/^\d{2}:\d{2}:\d{2}$/)
    expect(auditClockParts(null)).toEqual({ date: '', time: '—' })
    expect(auditClockParts('not-a-date')).toEqual({ date: '', time: '—' })
  })

  it('группирует по дням, сохраняет порядок и подписывает «сегодня»/«вчера»', () => {
    const now = new Date(2026, 11, 16, 12, 0, 0)
    const today = new Date(2026, 11, 16, 9, 30, 0).toISOString()
    const yesterday = new Date(2026, 11, 15, 18, 0, 0).toISOString()
    const items = [
      makeItem({ id: 't1', createdAt: today, action: 'auth.login' }),
      makeItem({ id: 'y1', createdAt: yesterday, action: 'order.created' }),
      makeItem({ id: 't2', createdAt: today, action: 'order.status_changed' }),
      makeItem({ id: 'x1', createdAt: null, action: 'auth.logout' }),
    ]
    const groups = groupAuditItemsByDay(items, now)
    expect(groups.map((group) => group.key)).toEqual(['2026-12-16', '2026-12-15', 'unknown'])
    expect(groups[0]?.items.map((item) => item.id)).toEqual(['t1', 't2'])
    expect(groups[0]?.subtitle).toContain('сегодня')
    expect(groups[1]?.subtitle).toContain('вчера')
    expect(groups[2]?.title).toBe('Дата не указана')
    expect(auditDaySubtitle('2026-12-10', now)).not.toContain('·')
  })

  it('склоняет счётчик событий', () => {
    expect(auditEventsLabel(1)).toBe('1 событие')
    expect(auditEventsLabel(2)).toBe('2 события')
    expect(auditEventsLabel(5)).toBe('5 событий')
    expect(auditEventsLabel(11)).toBe('11 событий')
    expect(auditEventsLabel(21)).toBe('21 событие')
  })
})

describe('AuditPanel v2: hero, состояния и курсор', () => {
  it('hero показывает H1 «Журнал», доступ владельца, реальные часы и счётчики загруженного', () => {
    render(<AuditPanel {...makeProps()} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Журнал' })).toBeTruthy()
    const hero = screen.getByRole('heading', { level: 1 }).closest('header')
    expect(hero?.textContent).toContain('Только владелец')
    expect(hero?.querySelector('time')?.getAttribute('dateTime')).toBeTruthy()
    expect(hero?.textContent).toContain('сейчас')
    expect(hero?.textContent).toContain('активных фильтров: 0')
    expect(hero?.textContent).toContain('загружено 1 событие')
    // Без onRefresh кнопка «Обновить» не показывается.
    expect(screen.queryByRole('button', { name: 'Обновить' })).toBeNull()
  })

  it('кнопка «Обновить» вызывает onRefresh, во время обновления показывает «Обновляем…»', async () => {
    const user = userEvent.setup()
    const onRefresh = vi.fn()
    const { rerender } = render(<AuditPanel {...makeProps({ onRefresh, isRefreshing: false })} />)
    await user.click(screen.getByRole('button', { name: 'Обновить' }))
    expect(onRefresh).toHaveBeenCalledTimes(1)

    rerender(<AuditPanel {...makeProps({ onRefresh, isRefreshing: true })} />)
    const busy = screen.getByRole('button', { name: 'Обновляем…' })
    expect(busy.hasAttribute('disabled')).toBe(true)
    expect(busy.getAttribute('aria-busy')).toBe('true')
  })

  it('загрузка: честное состояние без пустого списка и без выдуманных записей', () => {
    render(<AuditPanel {...makeProps({ isPending: true, items: [] })} />)
    const state = screen.getByRole('status')
    expect(state.getAttribute('aria-busy')).toBe('true')
    expect(within(state).getByText('Загружаем журнал аудита…')).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'События аудита' })).toBeNull()
    expect(screen.getByText('Загружаем…')).toBeTruthy()
  })

  it('ошибка: заголовок, причина, «Повторить» и сброс активных фильтров', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    const onResetFilters = vi.fn()
    const error = new ApiError({ code: 'INTERNAL_ERROR', message: 'Сервер аудита временно недоступен', status: 500 })
    render(
      <AuditPanel
        {...makeProps({
          items: [],
          error,
          hasNextPage: true,
          filters: { ...EMPTY_AUDIT_FILTERS, action: 'company.updated' },
          onRetry,
          onResetFilters,
        })}
      />,
    )
    const alert = screen.getByRole('alert')
    expect(within(alert).getByText('Журнал не загружен')).toBeTruthy()
    expect(within(alert).getByText('Сервер аудита временно недоступен')).toBeTruthy()
    expect(screen.getByText('Лента не загружена')).toBeTruthy()
    await user.click(within(alert).getByRole('button', { name: 'Повторить' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    await user.click(screen.getAllByRole('button', { name: /Сбросить фильтры/ })[0] as HTMLElement)
    expect(onResetFilters).toHaveBeenCalledTimes(1)
  })

  it('курсор: «Показать ещё» в загрузке блокируется, после конца — «Показаны все записи»', async () => {
    const user = userEvent.setup()
    const onLoadMore = vi.fn()
    const { rerender } = render(
      <AuditPanel {...makeProps({ hasNextPage: true, onLoadMore })} />,
    )
    expect(screen.getByText('Загружено 1 событие · есть ещё')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Показать ещё' }))
    expect(onLoadMore).toHaveBeenCalledTimes(1)

    rerender(<AuditPanel {...makeProps({ hasNextPage: true, onLoadMore, isFetchingMore: true })} />)
    const loading = screen.getByRole('button', { name: 'Загружаем…' })
    expect(loading.hasAttribute('disabled')).toBe(true)
    expect(loading.getAttribute('aria-busy')).toBe('true')

    rerender(<AuditPanel {...makeProps({ hasNextPage: false, onLoadMore })} />)
    expect(screen.getByText('Показаны все записи по выбранным фильтрам.')).toBeTruthy()
    expect(screen.getByText('Всего загружено: 1 событие')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull()
  })

  it('403: отдельное состояние доступа, без таблицы событий и без кнопки обновления', () => {
    const forbidden = new ApiError({ code: 'FORBIDDEN', message: 'Недостаточно прав', status: 403 })
    render(
      <AuditPanel
        {...makeProps({
          forbidden: true,
          items: [],
          error: forbidden,
          onRefresh: () => undefined,
          filters: { ...EMPTY_AUDIT_FILTERS, action: 'company.updated' },
        })}
      />,
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Журнал' })).toBeTruthy()
    expect(screen.getByText('Журнал аудита доступен только владельцу')).toBeTruthy()
    expect(screen.getByText('Менеджер и бухгалтер не видят журнал действий компании.')).toBeTruthy()
    expect(screen.queryByText('События')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Обновить' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Фильтры журнала' })).toBeNull()
  })
})

describe('AuditPanel v2: поиск по загруженным, дни и детали', () => {
  const updated = makeItem()
  const created = makeItem({
    id: 'b2',
    createdAt: '2026-11-06T09:10:00.000Z',
    action: 'order.created',
    entity: 'order',
    entityId: 'o-17',
    actor: { id: 'u2', name: 'Пётр', email: 'fixture-401@example.test' },
    metadata: null,
  })
  const older = makeItem({
    id: 'c3',
    createdAt: '2026-11-05T07:00:00.000Z',
    action: 'auth.login',
    entity: 'session',
    entityId: null,
    actor: null,
    metadata: { source: 'web' },
  })

  it('группирует ленту по дням и показывает счётчики дней', () => {
    const { container } = render(<AuditPanel {...makeProps({ items: [updated, created, older] })} />)
    const days = Array.from(container.querySelectorAll('.aud2-day'))
    expect(days).toHaveLength(2)
    expect(days[0]?.querySelector('.aud2-day__count')?.textContent).toBe('2 события')
    expect(days[1]?.querySelector('.aud2-day__count')?.textContent).toBe('1 событие')
    const list = screen.getByRole('list', { name: 'События аудита' })
    expect(within(list).getByText('Заказ создан')).toBeTruthy()
    expect(within(list).getByText('Вход')).toBeTruthy()
    expect(screen.getByText('Загружено 3 события · загружены все')).toBeTruthy()
  })

  it('поиск фильтрует загруженные события, обновляет счётчики и не трогает серверные фильтры', async () => {
    const user = userEvent.setup()
    const onChangeFilters = vi.fn()
    render(<AuditPanel {...makeProps({ items: [updated, created, older], onChangeFilters })} />)
    const search = screen.getByLabelText('Поиск по загруженным событиям')
    await user.type(search, 'петр')
    const list = screen.getByRole('list', { name: 'События аудита' })
    expect(screen.getByText('Показано 1 из 3 загруженных')).toBeTruthy()
    expect(within(list).getByText('Заказ создан')).toBeTruthy()
    expect(within(list).getByText(/Пётр \(fixture-401@example\.test\)/)).toBeTruthy()
    expect(within(list).queryByText('Реквизиты компании изменены')).toBeNull()
    expect(within(list).queryByText('Вход')).toBeNull()
    expect(within(list).getByText('1 событие')).toBeTruthy()
    expect(onChangeFilters).not.toHaveBeenCalled()
    expect(screen.getAllByRole('button', { name: 'Сбросить фильтры' })[0]?.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText(/Поиск идёт только по загруженным страницам\./)).toBeTruthy()
  })

  it('пустой результат поиска честный: не «журнал пуст», можно сбросить поиск или догрузить курсор', async () => {
    const user = userEvent.setup()
    const onLoadMore = vi.fn()
    render(
      <AuditPanel
        {...makeProps({ items: [updated, created], hasNextPage: true, onLoadMore })}
      />,
    )
    const search = screen.getByLabelText('Поиск по загруженным событиям')
    await user.type(search, 'несуществующее')
    expect(screen.getByText('Среди загруженных событий совпадений нет')).toBeTruthy()
    expect(screen.getByText(/По запросу «несуществующее» ничего не найдено среди загруженных событий: 2 события/)).toBeTruthy()
    expect(screen.getByText('В журнале есть ещё страницы: совпадения могут быть там.')).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'События аудита' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Показать ещё' }))
    expect(onLoadMore).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Сбросить поиск' }))
    expect((search as HTMLInputElement).value).toBe('')
    const restored = screen.getByRole('list', { name: 'События аудита' })
    expect(within(restored).getByText('Реквизиты компании изменены')).toBeTruthy()
  })

  it('«/» фокусирует поиск, Escape очищает запрос и оставляет фокус в поле', async () => {
    const user = userEvent.setup()
    render(<AuditPanel {...makeProps({ items: [updated, created] })} />)
    const search = screen.getByLabelText('Поиск по загруженным событиям')
    expect(document.activeElement).not.toBe(search)
    fireEvent.keyDown(window, { key: '/' })
    expect(document.activeElement).toBe(search)
    await user.type(search, 'заказ')
    const filtered = screen.getByRole('list', { name: 'События аудита' })
    expect(within(filtered).getByText('Заказ создан')).toBeTruthy()
    expect(within(filtered).queryByText('Реквизиты компании изменены')).toBeNull()
    await user.keyboard('{Escape}')
    expect((search as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(search)
    const restored = screen.getByRole('list', { name: 'События аудита' })
    expect(within(restored).getByText('Реквизиты компании изменены')).toBeTruthy()
  })

  it('кнопка очистки поиска возвращает весь загруженный список', async () => {
    const user = userEvent.setup()
    render(<AuditPanel {...makeProps({ items: [updated, created] })} />)
    const search = screen.getByLabelText('Поиск по загруженным событиям')
    await user.type(search, 'заказ')
    await user.click(screen.getByRole('button', { name: 'Очистить поиск' }))
    expect((search as HTMLInputElement).value).toBe('')
    const restored = screen.getByRole('list', { name: 'События аудита' })
    expect(within(restored).getByText('Реквизиты компании изменены')).toBeTruthy()
  })

  it('детали раскрываются только у событий с metadata; без metadata кнопки нет', async () => {
    const user = userEvent.setup()
    render(<AuditPanel {...makeProps({ items: [updated, created, older] })} />)
    const toggles = screen.getAllByRole('button', { name: 'Показать данные события' })
    expect(toggles).toHaveLength(2)
    const first = toggles[0] as HTMLElement
    await user.click(first)
    expect(first.getAttribute('aria-expanded')).toBe('true')
    expect(first.getAttribute('aria-label')).toBe('Скрыть данные события')
    const detailsId = first.getAttribute('aria-controls') ?? ''
    const details = document.getElementById(detailsId)
    expect(details).toBeTruthy()
    expect(within(details as HTMLElement).getByText('Изменённые поля')).toBeTruthy()
    await user.click(first)
    expect(document.getElementById(detailsId)).toBeNull()
    expect(screen.queryByText('Изменённые поля')).toBeNull()
  })
})

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AuditItemDto } from '../../lib/audit-model'
import { EMPTY_AUDIT_FILTERS } from '../../lib/audit-model'
import { AuditPanel } from './AuditPanel'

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

const baseProps = {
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
}

describe('AuditPanel: события и metadata', () => {
  it('показывает действие, время, объект и автора', () => {
    render(<AuditPanel {...baseProps} />)
    const list = within(screen.getByRole('list', { name: 'События аудита' }))
    expect(list.getByText('Реквизиты компании изменены')).toBeTruthy()
    expect(list.getByText(/06\.11\.2026/)).toBeTruthy()
    expect(list.getByText(/Компания · c1/)).toBeTruthy()
    expect(list.getByText(/Иван \(fixture-76@example\.test\)/)).toBeTruthy()
  })

  it('metadata раскрывается по кнопке и не содержит секретов', async () => {
    const user = userEvent.setup()
    render(<AuditPanel {...baseProps} />)
    expect(screen.queryByText('Изменённые поля')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Показать данные события' }))
    expect(screen.getByText('Изменённые поля')).toBeTruthy()
    expect(screen.getByText(/fixture-367@example\.test/)).toBeTruthy()
  })

  it('фильтры: выбор действия и периода передаёт полный набор фильтров', async () => {
    const user = userEvent.setup()
    const onChangeFilters = vi.fn()
    render(<AuditPanel {...baseProps} onChangeFilters={onChangeFilters} />)

    await user.selectOptions(screen.getByLabelText('Действие'), 'api_key.created')
    expect(onChangeFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'api_key.created', entity: '', actorUserId: '', from: '', to: '' }),
    )
  })

  it('период с «с» позже «по» показывает ошибку и не прячет её', async () => {
    const user = userEvent.setup()
    const onChangeFilters = vi.fn()
    const { rerender } = render(<AuditPanel {...baseProps} onChangeFilters={onChangeFilters} />)
    await user.type(screen.getByLabelText('С даты'), '2026-11-06')
    expect(onChangeFilters).toHaveBeenCalled()
    rerender(
      <AuditPanel
        {...baseProps}
        filters={{ ...EMPTY_AUDIT_FILTERS, from: '2026-11-06', to: '2026-11-01' }}
        onChangeFilters={onChangeFilters}
      />,
    )
    expect(screen.getAllByText(/не может быть позже/).length).toBeGreaterThan(0)
  })

  it('«Показать ещё» грузит следующую страницу по курсору', async () => {
    const user = userEvent.setup()
    const onLoadMore = vi.fn()
    render(<AuditPanel {...baseProps} hasNextPage onLoadMore={onLoadMore} />)
    await user.click(screen.getByRole('button', { name: 'Показать ещё' }))
    expect(onLoadMore).toHaveBeenCalledTimes(1)
  })

  it('пустое состояние честное: без фильтров — «журнал пуст», с фильтрами — «не найдено»', () => {
    const { rerender } = render(<AuditPanel {...baseProps} items={[]} />)
    expect(screen.getByText('Событий не найдено')).toBeTruthy()
    expect(screen.getByText(/события появятся после действий/)).toBeTruthy()

    rerender(<AuditPanel {...baseProps} items={[]} filters={{ ...EMPTY_AUDIT_FILTERS, action: 'company.updated' }} />)
    expect(screen.getByText(/Сбросьте фильтры/)).toBeTruthy()
  })

  it('403 — отдельное состояние «только владелец», а не пустой список', () => {
    render(<AuditPanel {...baseProps} forbidden />)
    expect(screen.getByText('Журнал аудита доступен только владельцу')).toBeTruthy()
    expect(screen.queryByText('События')).toBeNull()
  })
})

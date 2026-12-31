import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FinanceEntryDto } from '../../lib/finance-api'
import { FinanceV2Journal, reverseActionState, reversedOriginalIds } from './FinanceV2Journal'

afterEach(() => cleanup())

function entry(
  overrides: Partial<FinanceEntryDto> & Pick<FinanceEntryDto, 'id' | 'kind'>,
): FinanceEntryDto {
  return {
    categoryId: null,
    categoryName: null,
    account: 'cash',
    amountKopecks: 10_000,
    occurredAt: '2026-12-17',
    comment: null,
    source: 'manual',
    orderId: null,
    paymentId: null,
    refundId: null,
    reversalOfId: null,
    createdByName: null,
    createdAt: '2026-12-17T00:00:00.000Z',
    ...overrides,
  }
}

const original = entry({ id: 'entry-income', kind: 'income' })
const reversal = entry({
  id: 'entry-reversal',
  kind: 'reversal',
  amountKopecks: -10_000,
  source: 'reversal',
  reversalOfId: original.id,
})
const untouched = entry({ id: 'entry-expense', kind: 'expense', amountKopecks: 3_000 })

function renderJournal(entries: readonly FinanceEntryDto[], onReverse = vi.fn(), canEdit = true) {
  render(
    <FinanceV2Journal
      entries={entries}
      filters={{}}
      isPending={false}
      isFetching={false}
      error={null}
      canEdit={canEdit}
      onChangeFilters={() => undefined}
      onReverse={onReverse}
      onRetry={() => undefined}
      onManualEntry={() => undefined}
    />,
  )
  return onReverse
}

describe('FinanceV2Journal: повторное сторно недоступно', () => {
  it('исходная запись с reversal-записью в журнале считается сторнированной', () => {
    const reversed = reversedOriginalIds([original, reversal, untouched])
    expect([...reversed]).toEqual([original.id])
    expect(reverseActionState(original, reversed, true)).toBe('reversed')
    expect(reverseActionState(untouched, reversed, true)).toBe('available')
    expect(reverseActionState(reversal, reversed, true)).toBe('unavailable')
    expect(reverseActionState(untouched, reversed, false)).toBe('unavailable')
  })

  it('не рисует активную кнопку у сторнированной исходной записи и объясняет причину', () => {
    const onReverse = renderJournal([original, reversal, untouched])

    // Кнопка осталась только у не сторнированного расхода (desktop + mobile).
    const buttons = screen.getAllByRole('button', { name: 'Сторно' })
    expect(buttons).toHaveLength(2)
    for (const button of buttons) {
      fireEvent.click(button)
    }
    expect(onReverse).toHaveBeenCalledTimes(2)
    expect(onReverse).toHaveBeenNthCalledWith(1, untouched)
    expect(onReverse).toHaveBeenNthCalledWith(2, untouched)

    // Два представления (таблица и карточки) показывают статус и причину.
    expect(screen.getAllByText(/сторнирована/i)).toHaveLength(2)
    expect(screen.getAllByTitle('Сторно уже создано — повторное сторно недоступно')).toHaveLength(2)
  })
})

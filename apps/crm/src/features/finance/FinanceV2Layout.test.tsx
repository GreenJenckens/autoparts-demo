import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import type { FinanceSummaryDto } from '../../lib/finance-api'
import { FinanceV2Board } from './FinanceV2Layout'

afterEach(() => cleanup())

function renderBoard(summary: FinanceSummaryDto | undefined) {
  return render(
    <FinanceV2Board
      summary={summary}
      isPending={false}
      error={null}
      from="2026-12-17"
      to="2026-12-17"
      onRetry={() => undefined}
    />,
  )
}

function boardText(container: HTMLElement): string {
  return (container.textContent ?? '').replace(/\s+/g, ' ')
}

describe('FinanceV2Board: итог учитывает сторно', () => {
  it('показывает серверный netKopecks: сторно дохода прошлого периода сегодня = −100,00 ₽', () => {
    const { container } = renderBoard({
      incomeKopecks: 0,
      expenseKopecks: 0,
      refundsKopecks: 0,
      netKopecks: -10_000,
    })
    const text = boardText(container)

    // Если бы табло считало «доходы − расходы − возвраты» само, получилось бы 0,00 ₽.
    expect(text).toContain('−100,00 ₽')
    expect(text).toContain('доходы − расходы − возвраты + сторно')
    expect(text).toContain('сторно дохода уменьшает итог')
    expect(text).toContain('сторно расхода или возврата увеличивает')
  })

  it('доход 100 ₽ и сторно этого дохода сегодня дают итог 0,00 ₽', () => {
    const { container } = renderBoard({
      incomeKopecks: 10_000,
      expenseKopecks: 0,
      refundsKopecks: 0,
      netKopecks: 0,
    })
    const text = boardText(container)

    expect(text).toContain('0,00 ₽')
    expect(text).not.toContain('+0,00 ₽')
    expect(text).toContain('доходы − расходы − возвраты + сторно')
  })
})

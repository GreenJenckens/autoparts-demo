import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PrintTemplateDto } from '../../lib/documents-api'
import { DocumentsCatalog } from './DocumentsCatalog'

afterEach(() => {
  cleanup()
})

function template(code: string, over: Partial<PrintTemplateDto> = {}): PrintTemplateDto {
  return { code, name: `Форма ${code}`, base: 'Заказ', formats: ['pdf'], status: 'implemented', version: 1, ...over }
}

const FROM_CATALOG_CODES = ['02', '05', '55'] as const
const FROM_ORDER_ONLY_CODES = ['06', '07', '15', '21'] as const
const TEMPLATES: PrintTemplateDto[] = [
  ...FROM_CATALOG_CODES.map((code) => template(code)),
  ...FROM_ORDER_ONLY_CODES.map((code) => template(code)),
  template('01', { status: 'not_started', name: 'Нереализованная форма' }),
]

function renderCatalog(overrides: Partial<ComponentProps<typeof DocumentsCatalog>> = {}) {
  const onIssue = vi.fn()
  render(
    <DocumentsCatalog
      templates={TEMPLATES}
      filters={{ query: '', status: 'all' }}
      isPending={false}
      isFetching={false}
      error={null}
      canIssue
      onChangeFilters={() => undefined}
      onIssue={onIssue}
      onRetry={() => undefined}
      {...overrides}
    />,
  )
  return { onIssue }
}

function rowOf(code: string): HTMLElement {
  const row = screen.getByText(code, { selector: '.doc2-code' }).closest('tr')
  if (!row) throw new Error(`Нет строки формы ${code}`)
  return row
}

describe('DocumentsCatalog: действие в каталоге зависит от формы', () => {
  it('разрешённые формы 02/05/55 по-прежнему выпускаются кнопкой «Выпустить»', async () => {
    const user = userEvent.setup()
    const { onIssue } = renderCatalog()
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('button', { name: 'Выпустить' })).toHaveLength(FROM_CATALOG_CODES.length)

    for (const code of FROM_CATALOG_CODES) {
      const row = rowOf(code)
      expect(within(row).queryByText('Только из заказа')).toBeNull()
      await user.click(within(row).getByRole('button', { name: 'Выпустить' }))
    }
    expect(onIssue).toHaveBeenCalledTimes(FROM_CATALOG_CODES.length)
    for (const [index, code] of FROM_CATALOG_CODES.entries()) {
      expect(onIssue.mock.calls[index]?.[0]).toMatchObject({ code })
    }
  })

  it('формы 06/07/15/21 не получают ложную кнопку «Выпустить» — только нейтральный бейдж «Только из заказа»', () => {
    renderCatalog()
    for (const code of FROM_ORDER_ONLY_CODES) {
      const row = rowOf(code)
      expect(within(row).queryByRole('button')).toBeNull()
      const badge = within(row).getByText('Только из заказа')
      expect(badge.tagName).toBe('SPAN')
      expect(badge.closest('button')).toBeNull()
      expect(badge.getAttribute('title')).toContain('только из карточки заказа')
      // Подсказка в строке остаётся: форма реализована, но контекст выпуска — заказ.
      expect(within(row).getByText('Выпуск — из карточки заказа')).toBeTruthy()
    }
  })

  it('нереализованная форма остаётся «не выпускается» без кнопки и бейджа заказа', () => {
    renderCatalog()
    const row = rowOf('01')
    expect(within(row).getByText('не выпускается')).toBeTruthy()
    expect(within(row).queryByRole('button')).toBeNull()
    expect(within(row).queryByText('Только из заказа')).toBeNull()
  })

  it('при canIssue=false разрешённые формы дают disabled-кнопку, а формы из заказа — тот же бейдж', () => {
    renderCatalog({ canIssue: false })
    const allowed = within(rowOf('02')).getByRole('button', { name: 'Выпустить' }) as HTMLButtonElement
    expect(allowed.disabled).toBe(true)
    expect(allowed.getAttribute('title')).toBe('Выпуск документов недоступен вашей роли')
    const badge = within(rowOf('06')).getByText('Только из заказа')
    expect(badge.closest('button')).toBeNull()
  })
})

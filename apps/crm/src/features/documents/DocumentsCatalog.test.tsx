import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PrintTemplateDto } from '../../lib/documents-api'
import { CreateDocumentDialog, DOCUMENTS_TIME_ZONE, defaultReportPeriod } from './DocumentsCatalog'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('DocumentsCatalog: период отчёта 55 по часовому поясу магазина', () => {
  it('использует Etc/GMT-6 (UTC+6) как договор документов', () => {
    expect(DOCUMENTS_TIME_ZONE).toBe('Etc/GMT-6')
  })

  it('00:00–05:59 по Примероград: «По дату» — уже сегодня, а не вчера по UTC', () => {
    // 2026-12-16 18:00 UTC = 2026-12-17 00:00 DemoCity
    expect(defaultReportPeriod(new Date('2026-12-16T18:00:00.000Z'))).toEqual({
      from: '2026-12-01',
      to: '2026-12-17',
    })
    // 2026-12-16 23:59:59.999 UTC = 2026-12-17 05:59:59.999 DemoCity
    expect(defaultReportPeriod(new Date('2026-12-16T23:59:59.999Z'))).toEqual({
      from: '2026-12-01',
      to: '2026-12-17',
    })
    // 2026-12-17 00:00 UTC = 06:00 DemoCity — прежняя UTC-дата уже совпадает с локальной
    expect(defaultReportPeriod(new Date('2026-12-17T00:00:00.000Z'))).toEqual({
      from: '2026-12-01',
      to: '2026-12-17',
    })
  })

  it('1-е число: «С даты» — 1-е число нового месяца по Примероград, а не прошлого по UTC', () => {
    // 2026-11-30 18:00 UTC = 2026-12-01 00:00 DemoCity
    expect(defaultReportPeriod(new Date('2026-11-30T18:00:00.000Z'))).toEqual({
      from: '2026-12-01',
      to: '2026-12-01',
    })
    // 2026-11-30 23:59:59.999 UTC = 2026-12-01 05:59:59.999 DemoCity
    expect(defaultReportPeriod(new Date('2026-11-30T23:59:59.999Z'))).toEqual({
      from: '2026-12-01',
      to: '2026-12-01',
    })
  })

  it('за секунду до локальной полуночи период ещё относится к прошлому дню/месяцу', () => {
    // 2026-11-30 17:59:59.999 UTC = 2026-11-30 23:59:59.999 DemoCity
    expect(defaultReportPeriod(new Date('2026-11-30T17:59:59.999Z'))).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
    })
    // 2026-12-16 17:59:59.999 UTC = 2026-12-16 23:59:59.999 DemoCity
    expect(defaultReportPeriod(new Date('2026-12-16T17:59:59.999Z'))).toEqual({
      from: '2026-12-01',
      to: '2026-12-16',
    })
  })

  it('граница года и летнее время: Примероград всегда UTC+6 без перевода часов', () => {
    // 2026-12-31 18:30 UTC = 2027-01-01 00:30 DemoCity
    expect(defaultReportPeriod(new Date('2026-12-31T18:30:00.000Z'))).toEqual({
      from: '2027-01-01',
      to: '2027-01-01',
    })
    // 2026-07-31 18:30 UTC = 2026-08-01 00:30 DemoCity (в июле UTC+6, а не UTC+7)
    expect(defaultReportPeriod(new Date('2026-07-31T18:30:00.000Z'))).toEqual({
      from: '2026-08-01',
      to: '2026-08-01',
    })
  })

  it('диалог отчёта 55 по умолчанию подставляет локальный период Примероград и отправляет его в params', () => {
    vi.useFakeTimers()
    // 2026-11-30 18:30 UTC = 2026-12-01 00:30 DemoCity: старый UTC-код дал бы 2026-11-30 и ноябрь.
    vi.setSystemTime(new Date('2026-11-30T18:30:00.000Z'))
    const onSubmit = vi.fn()
    const template: PrintTemplateDto = {
      code: '55',
      name: 'Отчёт по продажам',
      base: 'Выданные заказы за период',
      formats: ['pdf'],
      status: 'implemented',
      version: 1,
    }
    render(
      <CreateDocumentDialog
        open
        onOpenChange={() => undefined}
        template={template}
        orders={[]}
        ordersLoading={false}
        pending={false}
        error={null}
        onSubmit={onSubmit}
      />,
    )
    const dialog = screen.getByRole('dialog')
    const from = within(dialog).getByLabelText(/С даты/) as HTMLInputElement
    const to = within(dialog).getByLabelText(/По дату/) as HTMLInputElement
    expect(from.value).toBe('2026-12-01')
    expect(to.value).toBe('2026-12-01')
    expect(within(dialog).getByText('Период: 01.12.2026 — 01.12.2026')).toBeTruthy()

    fireEvent.change(from, { target: { value: '2026-12-01' } })
    fireEvent.change(to, { target: { value: '2026-12-15' } })
    expect(within(dialog).getByText('Период: 01.12.2026 — 15.12.2026')).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Выпустить' }))
    expect(onSubmit).toHaveBeenCalledWith({
      templateCode: '55',
      entityType: 'report_sales',
      format: 'pdf',
      params: { from: '2026-12-01', to: '2026-12-15' },
    })
  })
})

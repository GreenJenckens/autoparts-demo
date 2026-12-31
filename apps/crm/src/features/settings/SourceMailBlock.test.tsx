import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { PriceSourceDto } from '../../lib/price-import-api'
import { SourceMailBlock } from './SourceMailBlock'

afterEach(() => cleanup())

const SOURCE: PriceSourceDto = {
  id: 'src-1',
  supplierId: 'rossko',
  name: 'Прайс ROSSKO',
  kind: 'manual',
  url: null,
  enabled: true,
  mapping: null,
  activeVersionId: 'v1',
  createdAt: '',
  updatedAt: '',
  channel: 'mail',
  automaticImport: true,
  mail: { senders: ['fixture-418@example.test'], subjectFilter: '*прайс*', filenameFilter: '*.xlsx' },
  lastMailAt: '2026-11-15T09:00:00.000Z',
}

function renderBlock(overrides: Partial<PriceSourceDto> = {}, onSave = vi.fn().mockResolvedValue(undefined), onCheck = vi.fn().mockResolvedValue({ found: false })) {
  render(<SourceMailBlock source={{ ...SOURCE, ...overrides }} canManage onSave={onSave} onCheck={onCheck} />)
  return { onSave, onCheck }
}

describe('SourceMailBlock: настройки и проверка почты', () => {
  it('показывает фильтры, сохраняет mail-поля и дату последнего письма', async () => {
    const user = userEvent.setup()
    const { onSave } = renderBlock()
    expect(screen.getByLabelText('Отправители писем с прайсами')).toBeTruthy()
    expect(screen.getByText(/Последнее подходящее письмо/)).toBeTruthy()
    const subject = screen.getByLabelText('Фильтр темы письма')
    await user.clear(subject)
    await user.type(subject, 'прайс ROSSKO')
    await user.click(screen.getByRole('button', { name: /Сохранить приём по почте/ }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0]?.[1]).toMatchObject({
      enabled: true,
      automaticImport: true,
      senders: 'fixture-418@example.test',
      subjectFilter: 'прайс ROSSKO',
      filenameFilter: '*.xlsx',
    })
    expect(await screen.findByText(/Настройки приёма по почте сохранены/)).toBeTruthy()
  })

  it('валидация: пустые отправители/тема/файл не отправляются', async () => {
    const user = userEvent.setup()
    const { onSave } = renderBlock()
    await user.clear(screen.getByLabelText('Отправители писем с прайсами'))
    await user.clear(screen.getByLabelText('Фильтр темы письма'))
    await user.clear(screen.getByLabelText('Фильтр имени вложения'))
    await user.click(screen.getByRole('button', { name: /Сохранить приём по почте/ }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('Укажите хотя бы одного отправителя')).toBeTruthy()
  })

  it('«Проверить почту»: найдено письмо с метаданными', async () => {
    const user = userEvent.setup()
    const { onCheck } = renderBlock({}, undefined, vi.fn().mockResolvedValue({
      found: true,
      from: 'fixture-418@example.test',
      subject: 'Прайс ROSSKO',
      receivedAt: '2026-11-15T09:00:00.000Z',
      filename: 'rossko.xlsx',
    }))
    await user.click(screen.getByRole('button', { name: /Проверить почту/ }))
    expect(await screen.findByText('Найдено подходящее письмо')).toBeTruthy()
    expect(screen.getByText('От: fixture-418@example.test')).toBeTruthy()
    expect(screen.getByText('Файл: rossko.xlsx')).toBeTruthy()
    expect(onCheck).toHaveBeenCalledWith(expect.objectContaining({ id: 'src-1' }))
  })

  it('«Проверить почту»: пусто — честный результат', async () => {
    const user = userEvent.setup()
    renderBlock()
    await user.click(screen.getByRole('button', { name: /Проверить почту/ }))
    expect(await screen.findByText(/Подходящих писем нет/)).toBeTruthy()
  })

  it('ошибка 502 показывается, 404 — «сервер не поддерживает»', async () => {
    const user = userEvent.setup()
    renderBlock({}, undefined, vi.fn().mockRejectedValue(new ApiError({ code: 'PHOTO_UPSTREAM', message: 'Почта недоступна', status: 502 })))
    await user.click(screen.getByRole('button', { name: /Проверить почту/ }))
    expect(await screen.findByText('Почта не проверена')).toBeTruthy()

    cleanup()
    renderBlock({}, undefined, vi.fn().mockRejectedValue(new ApiError({ code: 'NOT_FOUND', message: 'not found', status: 404 })))
    await user.click(screen.getByRole('button', { name: /Проверить почту/ }))
    expect(await screen.findByText(/Сервер не поддерживает проверку почты/)).toBeTruthy()
  })

  it('плоские поля фактического API (mailSenders/mailSubjectFilter) тоже читаются', () => {
    renderBlock({
      mail: undefined,
      mailSenders: ['fixture-418@example.test'],
      mailSubjectFilter: '*прайс*',
      mailFilenameFilter: '*.xlsx',
    })
    expect((screen.getByLabelText('Отправители писем с прайсами') as HTMLTextAreaElement).value).toBe('fixture-418@example.test')
    expect((screen.getByLabelText('Фильтр темы письма') as HTMLInputElement).value).toBe('*прайс*')
  })

  it('старый API без channel — честно «не поддерживает», без полей', () => {
    renderBlock({ channel: undefined })
    expect(screen.getByText(/Сервер не поддерживает настройку приёма прайсов по почте/)).toBeTruthy()
    expect(screen.queryByLabelText('Отправители писем с прайсами')).toBeNull()
  })
})

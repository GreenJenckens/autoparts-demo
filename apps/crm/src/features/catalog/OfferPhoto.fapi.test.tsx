import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'

const mocks = vi.hoisted(() => ({
  local: { data: { status: 'empty', photos: [] }, isPending: false, isError: false, error: null } as unknown,
  cache: { data: undefined as { status: string; url?: string; reason?: string } | undefined, isPending: false, isError: false, error: null as unknown },
  request: { mutateAsync: vi.fn(), isPending: false, data: undefined as { url: string } | undefined },
}))

vi.mock('./photo-lookup-queries', () => ({
  useOfferPhotoLookupQuery: () => mocks.local,
}))
vi.mock('./fapi-photo-queries', () => ({
  useFapiPhotoCacheQuery: (_brand: string, _article: string, enabled: boolean) =>
    enabled ? mocks.cache : { data: undefined, isPending: false, isError: false, error: null },
  useRequestFapiPhotoMutation: () => mocks.request,
}))

import { OfferPhoto } from './OfferPhoto'

beforeEach(() => {
  mocks.cache = { data: undefined, isPending: false, isError: false, error: null }
  mocks.request.mutateAsync.mockReset()
  mocks.request.isPending = false
  mocks.request.data = undefined
})

afterEach(() => cleanup())

describe('OfferPhoto: фото из FAPI', () => {
  it('placeholder без локального фото содержит компактную кнопку «Фото из FAPI»', () => {
    render(<OfferPhoto brand="BOSCH" article="A-1" size="compact" />)
    expect(screen.getByRole('button', { name: 'Фото из FAPI для BOSCH A-1' })).toBeTruthy()
  })

  it('кеш GET: фото показывается без диалога и без кредита', async () => {
    const user = userEvent.setup()
    mocks.cache = { data: { status: 'cached', url: 'blob:fapi-cached' }, isPending: false, isError: false, error: null }
    render(<OfferPhoto brand="BOSCH" article="A-1" size="compact" />)
    await user.click(screen.getByRole('button', { name: 'Фото из FAPI для BOSCH A-1' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('img', { name: 'Фото FAPI BOSCH A-1' })).toBeTruthy()
    expect(mocks.request.mutateAsync).not.toHaveBeenCalled()
  })

  it('кеш пуст → подтверждение «спишется 50 кредитов», POST только по кнопке', async () => {
    const user = userEvent.setup()
    mocks.cache = { data: { status: 'not_fetched' }, isPending: false, isError: false, error: null }
    mocks.request.mutateAsync.mockResolvedValue({ url: 'blob:fapi-paid', creditsSpent: 50 })
    render(<OfferPhoto brand="BOSCH" article="A-1" size="compact" />)
    await user.click(screen.getByRole('button', { name: 'Фото из FAPI для BOSCH A-1' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Спишется 50 кредитов FAPI')
    expect(mocks.request.mutateAsync).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Запросить' }))
    await waitFor(() => expect(mocks.request.mutateAsync).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it.each([
    [new ApiError({ code: 'FAPI_CREDITS_REQUIRED', message: 'x', status: 402 }), 'Закончились кредиты FAPI'],
    [new ApiError({ code: 'FAPI_PHOTO_NOT_FOUND', message: 'x', status: 404 }), 'У FAPI нет фото'],
    [new ApiError({ code: 'FAPI_MANUFACTURER_UNKNOWN', message: 'x', status: 409 }), 'Нет данных производителя FAPI'],
    [new ApiError({ code: 'FAPI_PHOTO_UNAVAILABLE', message: 'x', status: 503 }), 'FAPI недоступен'],
  ])('ошибка запроса показывается честно: %s', async (error, text) => {
    const user = userEvent.setup()
    mocks.cache = { data: { status: 'not_fetched' }, isPending: false, isError: false, error: null }
    mocks.request.mutateAsync.mockRejectedValue(error)
    render(<OfferPhoto brand="BOSCH" article="A-1" size="compact" />)
    await user.click(screen.getByRole('button', { name: 'Фото из FAPI для BOSCH A-1' }))
    await user.click(await screen.findByRole('button', { name: 'Запросить' }))
    expect((await screen.findAllByText(new RegExp(text))).length).toBeGreaterThan(0)
  })
})

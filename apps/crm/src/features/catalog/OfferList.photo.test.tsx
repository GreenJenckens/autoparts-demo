import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL } from '../../lib/api'
import type { OfferDto } from '../../lib/catalog-api'
import type { OfferPhotoLookupDto } from './photo-lookup-api'

const mocks = vi.hoisted(() => ({
  data: { status: 'ok', photos: [] } as OfferPhotoLookupDto,
}))

vi.mock('./photo-lookup-queries', () => ({
  useOfferPhotoLookupQuery: () => ({ data: mocks.data, isPending: false, isError: false }),
}))

vi.mock('./fapi-photo-queries', () => ({
  useFapiPhotoCacheQuery: () => ({ data: undefined, isPending: false, isError: false, error: null }),
  useRequestFapiPhotoMutation: () => ({ mutateAsync: vi.fn(), isPending: false, data: undefined }),
}))

import { OfferList } from './OfferList'

afterEach(() => {
  cleanup()
  mocks.data = { status: 'ok', photos: [] }
})

const SHA = 'b'.repeat(64)
const OFFER: OfferDto = {
  id: 'offer-1',
  supplierId: 'rossko',
  supplierTitle: 'ROSSKO',
  brand: 'BOSCH',
  article: '04465-33450',
  name: 'Колодки тормозные передние',
  quantity: 4,
  deliveryDays: 2,
  isOriginal: false,
  crossSource: null,
  retailPriceKopecks: 123456,
}

function renderOffers(offers: readonly OfferDto[] = [OFFER]) {
  return render(<OfferList offers={offers} totalOffers={offers.length} role="manager" filtered={false} />)
}

describe('OfferList: фото оффера из библиотеки', () => {
  it('миниатюра 44px с lazy/async и открытие крупнее по клику', async () => {
    const user = userEvent.setup()
    mocks.data = {
      status: 'ok',
      photos: [{ sha256: SHA, thumbUrl: `/catalog/photos/${SHA}/thumb?w=320`, width: 640, height: 480, brand: 'BOSCH', article: '04465-33450' }],
    }
    renderOffers()
    const button = screen.getByRole('button', { name: /Открыть фото BOSCH 04465-33450/ })
    const img = within(button).getByRole('img', { name: /Фото BOSCH/ }) as HTMLImageElement
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(img.getAttribute('decoding')).toBe('async')
    expect(img.getAttribute('width')).toBe('44')
    expect(img.src).toBe(`${API_BASE_URL}/catalog/photos/${SHA}/thumb?w=320`)

    await user.click(button)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Фото: BOSCH 04465-33450/)).toBeTruthy()
    const large = within(dialog).getByRole('img', { name: /Фото BOSCH/ }) as HTMLImageElement
    expect(large.src).toBe(`${API_BASE_URL}/catalog/photos/${SHA}`)
    await user.click(within(dialog).getAllByRole('button', { name: 'Закрыть' })[0]!)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('нет фото/библиотека выключена — аккуратный placeholder без ошибки', () => {
    mocks.data = { status: 'empty', photos: [] }
    renderOffers()
    expect(screen.queryByRole('button', { name: /Открыть фото/ })).toBeNull()
    expect(screen.getByLabelText('Фото нет в библиотеке')).toBeTruthy()
    expect(screen.getByText('Колодки тормозные передние')).toBeTruthy()
  })

  it('disabled — placeholder, не падает', () => {
    mocks.data = { status: 'disabled', photos: [] }
    renderOffers()
    expect(screen.getByLabelText('Фото нет в библиотеке')).toBeTruthy()
  })

  it('разные офферы с одинаковыми brand/article переиспользуют кэш (хук вызывается для строки)', () => {
    mocks.data = { status: 'empty', photos: [] }
    renderOffers([OFFER, { ...OFFER, id: 'offer-2', supplierTitle: 'UNICON' }])
    expect(screen.getAllByLabelText('Фото нет в библиотеке')).toHaveLength(2)
  })
})

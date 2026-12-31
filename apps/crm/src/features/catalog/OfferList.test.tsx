import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { OfferDto } from '../../lib/catalog-api'
vi.mock('./fapi-photo-queries', () => ({
  useFapiPhotoCacheQuery: () => ({ data: undefined, isPending: false, isError: false, error: null }),
  useRequestFapiPhotoMutation: () => ({ mutateAsync: vi.fn(), isPending: false, data: undefined }),
}))

import { OfferList } from './OfferList'

vi.mock('./photo-lookup-queries', () => ({
  useOfferPhotoLookupQuery: () => ({ data: undefined, isPending: true, isError: false }),
}))

afterEach(() => {
  cleanup()
})

function makeOffer(overrides: Partial<OfferDto> = {}): OfferDto {
  return {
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
    ...overrides,
  }
}

describe('OfferList: розничная цена и офферы', () => {
  it('показывает артикул, бренд, срок, наличие и розничную цену', () => {
    render(<OfferList offers={[makeOffer()]} totalOffers={1} role="manager" filtered={false} />)

    expect(screen.getByText('04465-33450')).toBeTruthy()
    expect(screen.getByText('BOSCH')).toBeTruthy()
    expect(screen.getByText('Колодки тормозные передние')).toBeTruthy()
    expect(screen.getByText('2 дн.')).toBeTruthy()
    expect(screen.getByText('у поставщика: 4 шт.')).toBeTruthy()
    expect(screen.getByText('1 234,56 ₽')).toBeTruthy()
    expect(screen.getAllByText('1 предложение').length).toBeGreaterThan(0)
  })

  it('«под заказ» при нулевом количестве — без выдуманного наличия', () => {
    render(<OfferList offers={[makeOffer({ quantity: 0 })]} totalOffers={1} role="manager" filtered={false} canAddToCart onAddToCart={() => {}} />)
    expect(screen.getByText('нет подтверждённого остатка')).toBeTruthy()
    expect((screen.getByRole('button', { name: /В корзину/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('OfferList: маскировка закупки и наценки к закупке', () => {
  const offerWithPurchase = makeOffer({
    purchasePriceKopecks: 90000,
    marginKopecks: 33456,
    marginPercentBp: 3717,
  })
  const markupTitle = 'Наценка к закупке: (розница − закупка) ÷ закупка'
  const markupSubTitle = 'Фактическая наценка к закупке с учётом округления розницы'

  it('менеджер видит закупку и наценку к закупке, когда сервер их прислал', () => {
    render(<OfferList offers={[offerWithPurchase]} totalOffers={1} role="manager" filtered={false} />)
    expect(screen.getByText('закупка')).toBeTruthy()
    expect(screen.getByText('Наценка, ₽')).toBeTruthy()
    expect(screen.getByText('наценка к закупке')).toBeTruthy()
    expect(screen.getByText('334,56 ₽')).toBeTruthy()
    expect(screen.getByText('37,17 %')).toBeTruthy()
    expect(screen.getByText(/900,00 ₽/)).toBeTruthy()
    // Старое имя «маржа» в проценке больше не показывается: это наценка к закупке.
    expect(screen.queryByText(/маржа/i)).toBeNull()
    expect(screen.getByTitle(markupTitle)).toBeTruthy()
    expect(screen.getByText('37,17 %').getAttribute('title')).toBe(markupSubTitle)
  })

  it('показывает серверную наценку 14 % и 14,01 % (1400/1401 bp) без пересчёта из цены', () => {
    render(
      <OfferList
        offers={[
          makeOffer({
            id: 'offer-1400',
            retailPriceKopecks: 642732,
            purchasePriceKopecks: 563800,
            marginKopecks: 78932,
            marginPercentBp: 1400,
          }),
          makeOffer({
            id: 'offer-1401',
            article: '04465-33451',
            retailPriceKopecks: 642732,
            purchasePriceKopecks: 563800,
            marginKopecks: 78932,
            marginPercentBp: 1401,
          }),
        ]}
        totalOffers={2}
        role="manager"
        filtered={false}
      />,
    )

    expect(screen.getByText('Наценка, ₽')).toBeTruthy()
    expect(screen.getAllByText('наценка к закупке')).toHaveLength(2)
    expect(screen.getAllByText('6 427,32 ₽')).toHaveLength(2)
    expect(screen.getAllByText('5 638,00 ₽')).toHaveLength(2)
    expect(screen.getAllByText('789,32 ₽')).toHaveLength(2)
    expect(screen.getByText('14 %')).toBeTruthy()
    expect(screen.getByText('14,01 %')).toBeTruthy()
    expect(screen.queryByText(/маржа/i)).toBeNull()
    expect(screen.getAllByTitle(markupTitle)).toHaveLength(2)
    expect(screen.getByText('14 %').getAttribute('title')).toBe(markupSubTitle)
    expect(screen.getByText('14,01 %').getAttribute('title')).toBe(markupSubTitle)
  })

  it('без процента от сервера показывает только сумму наценки, не подставляя 14 %', () => {
    render(
      <OfferList
        offers={[makeOffer({ purchasePriceKopecks: 90000, marginKopecks: 33456 })]}
        totalOffers={1}
        role="manager"
        filtered={false}
      />,
    )
    expect(screen.getByText('наценка к закупке')).toBeTruthy()
    expect(screen.getByText('334,56 ₽')).toBeTruthy()
    expect(screen.queryByText(/%/)).toBeNull()
    expect(screen.queryByTitle(markupSubTitle)).toBeNull()
  })

  it('бухгалтер не видит ни закупку, ни наценку, даже если поля есть в объекте', () => {
    render(<OfferList offers={[offerWithPurchase]} totalOffers={1} role="accountant" filtered={false} />)
    expect(screen.queryByText(/закупка/i)).toBeNull()
    expect(screen.queryByText(/наценк/i)).toBeNull()
    expect(screen.queryByText(/маржа/i)).toBeNull()
    expect(screen.queryByTitle(markupTitle)).toBeNull()
    expect(screen.queryByTitle(markupSubTitle)).toBeNull()
    // Розничная цена остаётся видимой — это не секрет.
    expect(screen.getByText('1 234,56 ₽')).toBeTruthy()
  })

  it('без полей закупки (сервер замаскировал) ничего не досчитывается', () => {
    render(<OfferList offers={[makeOffer()]} totalOffers={1} role="owner" filtered={false} />)
    expect(screen.queryByText(/закупка/i)).toBeNull()
    expect(screen.queryByText(/наценк/i)).toBeNull()
    expect(screen.queryByText(/маржа/i)).toBeNull()
    expect(screen.queryByTitle(markupTitle)).toBeNull()
  })
})

describe('OfferList: общая выдача и происхождение кросса', () => {
  const offers = [
    makeOffer({ id: 'a', article: 'OC90-A', isOriginal: true, deliveryDays: 0 }),
    makeOffer({ id: 'b', article: 'OC90-B', isOriginal: true, deliveryDays: 3 }),
    makeOffer({
      id: 'c',
      article: 'FILTER-FAPI',
      isOriginal: false,
      deliveryDays: 5,
      crossSource: 'fapi',
      crossRating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
    }),
    makeOffer({
      id: 'd',
      article: 'NO-FAPI',
      isOriginal: false,
      deliveryDays: 4,
      crossSource: 'supplier',
      crossRating: null,
    }),
    makeOffer({ id: 'e', article: 'FAST-ANALOG', isOriginal: false, deliveryDays: 1 }),
  ]

  it('сортирует между типами и поставщиками, при равенстве по цене, пустой остаток / неизвестный срок внизу', () => {
    const fixture = [
      makeOffer({ id: '8', article: 'ORIGINAL-8', deliveryDays: 8, isOriginal: true, retailPriceKopecks: 10 }),
      makeOffer({ id: '2b', article: 'CROSS-2B', deliveryDays: 2, retailPriceKopecks: 15 }),
      makeOffer({ id: 'today', article: 'TODAY', deliveryDays: 0, retailPriceKopecks: 99 }),
      makeOffer({ id: 'empty', article: 'EMPTY', deliveryDays: 0, quantity: 0, retailPriceKopecks: 1 }),
      makeOffer({ id: 'unknown', article: 'UNKNOWN', deliveryDays: null, retailPriceKopecks: 2 }),
      makeOffer({ id: '2a', supplierId: 'tiss', article: 'CROSS-2A', deliveryDays: 2, retailPriceKopecks: 11 }),
    ]
    const rowArticles = () => screen.getAllByRole('listitem').map(row => row.querySelector('.src2-offer__article')?.textContent)
    const view = render(<OfferList offers={fixture} totalOffers={fixture.length} role="manager" filtered={false} />)
    expect(rowArticles()).toEqual(['TODAY', 'CROSS-2A', 'CROSS-2B', 'ORIGINAL-8', 'UNKNOWN', 'EMPTY'])
    expect(within(screen.getByText('EMPTY').closest('li')!).queryByText('сегодня')).toBeNull()
    expect(within(screen.getByText('UNKNOWN').closest('li')!).getByText('срок не подтверждён')).toBeTruthy()
    view.rerender(<OfferList offers={fixture} totalOffers={fixture.length} role="manager" filtered sort="price_asc" />)
    expect(rowArticles()).toEqual(['EMPTY', 'UNKNOWN', 'ORIGINAL-8', 'CROSS-2A', 'CROSS-2B', 'TODAY'])
    view.rerender(<OfferList offers={fixture} totalOffers={fixture.length} role="manager" filtered sort="delivery_desc" />)
    expect(rowArticles()).toEqual(['ORIGINAL-8', 'CROSS-2A', 'CROSS-2B', 'TODAY', 'UNKNOWN', 'EMPTY'])
  })

  it('у аналогов виден рейтинг FAPI/«не подтверждён»; у оригинала метки нет', () => {
    render(
      <OfferList
        offers={offers}
        totalOffers={offers.length}
        role="manager"
        filtered={false}
        fapi={{ status: 'ready', analogCount: 2, matchedCount: 1 }}
      />,
    )

    const analogs = screen.getByRole('region', { name: 'Варианты поставки' })
    expect(within(analogs).getByText('Подойдёт')).toBeTruthy()
    expect(within(screen.getByText('NO-FAPI').closest('li')!).getByText('Кросс не подтверждён')).toBeTruthy()
    expect(within(analogs).getByLabelText('Подойдёт. Подтверждают: 2 · Возражают: 0 · источник: FAPI')).toBeTruthy()
    expect(within(analogs).getByLabelText('Кросс не подтверждён FAPI · источник: поставщик')).toBeTruthy()

    const exact = screen.getByText('OC90-B').closest('li')!
    expect(within(exact).queryByText(/Подтверждено производителем|Подойдёт|Кросс не подтверждён/u)).toBeNull()
  })

  it('строка сводки FAPI показывает количество аналогов и подтверждённых кроссов', () => {
    render(
      <OfferList
        offers={offers}
        totalOffers={offers.length}
        role="manager"
        filtered={false}
        fapi={{ status: 'ready', analogCount: 3597, matchedCount: 12 }}
      />,
    )
    expect(screen.getByText(/FAPI: 3597 аналогов/u)).toBeTruthy()
    expect(screen.getByText(/подтверждено кроссов: 12/u)).toBeTruthy()
  })
})

describe('OfferList: пустые и загрузочные состояния', () => {
  it('пустой результат без фильтров — честное «Предложений нет»', () => {
    render(<OfferList offers={[]} totalOffers={0} role="manager" filtered={false} />)
    expect(screen.getByText('Предложений нет')).toBeTruthy()
  })

  it('пустой результат с фильтрами — «ничего не найдено» и сброс фильтров', async () => {
    const user = userEvent.setup()
    const onResetFilters = vi.fn()
    render(
      <OfferList offers={[]} totalOffers={12} role="manager" filtered onResetFilters={onResetFilters} />,
    )

    expect(screen.getByText('Ничего не найдено по фильтрам')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    expect(onResetFilters).toHaveBeenCalledTimes(1)
  })

  it('во время загрузки показывает скелетон, а не ложное «нет предложений»', () => {
    render(<OfferList offers={[]} totalOffers={0} role="manager" filtered={false} pending />)
    expect(screen.queryByText('Предложений нет')).toBeNull()
  })
})

describe('OfferList: рейтинг FAPI в строке аналога', () => {
  it('показывает manufacturer/suitable/consultation, null и не показывает у оригинала', () => {
    render(
      <OfferList
        offers={[
          makeOffer({ id: 'm', article: 'MANUF', isOriginal: false, deliveryDays: 4, crossRating: { positive: 5, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' } }),
          makeOffer({ id: 's', article: 'SUIT', isOriginal: false, deliveryDays: 4, crossRating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' } }),
          makeOffer({ id: 'c', article: 'CONSULT', isOriginal: false, deliveryDays: 4, crossRating: { positive: 1, negative: 1, manufacturerConfirmed: false, level: 'consultation' } }),
          makeOffer({ id: 'n', article: 'NORATE', isOriginal: false, deliveryDays: 4, crossRating: null }),
          makeOffer({ id: 'o', article: 'ORIGINAL-RATED', isOriginal: true, deliveryDays: 4, crossRating: { positive: 9, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' } }),
        ]}
        totalOffers={5}
        role="manager"
        filtered={false}
      />,
    )
    const analogs = screen.getByRole('region', { name: 'Варианты поставки' })
    expect(within(analogs).getByText('Подтверждено производителем')).toBeTruthy()
    expect(within(analogs).getByText('Подойдёт')).toBeTruthy()
    expect(within(analogs).getByText('Нужна консультация')).toBeTruthy()
    expect(within(analogs).getByText('Кросс не подтверждён')).toBeTruthy()
    expect(within(analogs).getByLabelText('Подтверждено производителем. Подтверждают: 5 · Возражают: 0')).toBeTruthy()
    expect(within(analogs).getByLabelText('Нужна консультация. Подтверждают: 1 · Возражают: 1')).toBeTruthy()
    expect(within(screen.getByText('ORIGINAL-RATED').closest('li')!).queryByText('Подтверждено производителем')).toBeNull()
  })
})

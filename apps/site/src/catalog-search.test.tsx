import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CatalogOffer, CatalogResult } from './lib/site-api'
import { CatalogResultView } from './pages/CatalogSearchPage'

function baseOffer(
  input: Pick<CatalogOffer, 'brand' | 'article' | 'name' | 'retailPriceKopecks' | 'quantity' | 'deliveryDays' | 'isOriginal'>,
): CatalogOffer {
  return { ...input }
}

const OFFERS: CatalogOffer[] = [
  // «На складе»: quantity>0 (срок поставки любой) — оригинал и аналоги вместе
  baseOffer({
    brand: 'Febest',
    article: 'TAB-551',
    name: 'Сайлентблок задней поперечной тяги',
    retailPriceKopecks: 68900,
    quantity: 5,
    deliveryDays: 0,
    isOriginal: false,
  }),
  baseOffer({
    brand: 'KYB',
    article: '340085',
    name: 'Амортизатор передний газомасляный, правый/левый',
    retailPriceKopecks: 1178400,
    quantity: 2,
    deliveryDays: 0,
    isOriginal: false,
  }),
  baseOffer({
    brand: 'TOYOTA',
    article: '4851080494',
    name: 'Амортизатор подвески, оригинал',
    retailPriceKopecks: 2499000,
    quantity: 1,
    deliveryDays: 0,
    isOriginal: true,
  }),
  // Оригинальная замена: остаток 1, срок 3 дня — попадает в «На складе»
  baseOffer({
    brand: 'TOYOTA',
    article: '4851080873',
    name: 'Амортизатор подвески, оригинал — замена по каталогу',
    retailPriceKopecks: 1984000,
    quantity: 1,
    deliveryDays: 3,
    isOriginal: true,
  }),
  baseOffer({
    brand: 'TOYOTA',
    article: '4851080495',
    name: 'Амортизатор подвески, оригинал — замена по каталогу 2',
    retailPriceKopecks: 2143000,
    quantity: 0,
    deliveryDays: 7,
    isOriginal: true,
  }),
  // Аналоги с остатком — тоже «На складе»
  baseOffer({
    brand: 'Febest',
    article: 'TAB-552',
    name: 'Сайлентблок задней поперечной тяги, усиленный',
    retailPriceKopecks: 75500,
    quantity: 9,
    deliveryDays: 1,
    isOriginal: false,
  }),
  baseOffer({
    brand: 'KYB',
    article: '340086',
    name: 'Амортизатор передний, аналог усиленный',
    retailPriceKopecks: 1312000,
    quantity: 2,
    deliveryDays: 2,
    isOriginal: false,
  }),
  baseOffer({
    brand: 'GSP',
    article: '512345',
    name: 'Опора шаровая переднего рычага',
    retailPriceKopecks: 57900,
    quantity: 16,
    deliveryDays: 4,
    isOriginal: false,
  }),
  baseOffer({
    brand: 'LYNXauto',
    article: 'G121208LR',
    name: 'Амортизатор передний, газомасляный',
    retailPriceKopecks: 481200,
    quantity: 6,
    deliveryDays: 6,
    isOriginal: false,
  }),
  // 0 дней, но quantity=0 — не «На складе»: аналог с бейджем «0 дн»
  baseOffer({
    brand: 'MANN',
    article: 'W 610/9',
    name: 'Фильтр масляный',
    retailPriceKopecks: 89000,
    quantity: 0,
    deliveryDays: 0,
    isOriginal: false,
  }),
]

function makeResult(offers: CatalogOffer[] = OFFERS): CatalogResult {
  return {
    availability: 'in_stock',
    offers,
    photo: null,
    yandexUrl: null,
    fetchedAt: '2026-12-18T08:05:00.000Z',
  }
}

function makeManyOffers(count: number): CatalogOffer[] {
  const brands = ['TOYOTA', 'KYB', 'Febest', 'GSP', 'LYNXauto', 'MANN']
  return Array.from({ length: count }, (_, index) => ({
    brand: brands[index % brands.length]!,
    article: `ART-${String(index).padStart(3, '0')}`,
    name: `Деталь ${index}`,
    retailPriceKopecks: 100000 + (index % 13) * 5000 + index * 10,
    quantity: index % 4 === 0 ? 0 : (index % 5) + 1,
    deliveryDays: index % 6,
    isOriginal: index % 3 === 0,
  }))
}

function setup(result: CatalogResult = makeResult()) {
  const onAddToCart = vi.fn()
  const onNavigate = vi.fn()
  const utils = render(
    <CatalogResultView
      result={result}
      article="4851080494"
      brand="TOYOTA"
      onNavigate={onNavigate}
      onAddToCart={onAddToCart}
    />,
  )
  return { onAddToCart, onNavigate, ...utils }
}

function allRows(container: HTMLElement): HTMLTableRowElement[] {
  return Array.from(container.querySelectorAll<HTMLTableRowElement>('tr.sres-row'))
}

function sectionRows(container: HTMLElement, key: string): HTMLTableRowElement[] {
  return Array.from(container.querySelectorAll<HTMLTableRowElement>(`tbody[data-section="${key}"] tr.sres-row`))
}

function articles(container: HTMLElement, key?: string): string[] {
  const rows = key ? sectionRows(container, key) : allRows(container)
  return rows.map((row) => row.dataset.article ?? '')
}

function rowByArticle(container: HTMLElement, article: string): HTMLTableRowElement {
  const row = container.querySelector<HTMLTableRowElement>(`tr.sres-row[data-article="${article}"]`)
  if (!row) throw new Error(`Строка ${article} не найдена`)
  return row
}

function plain(value: string | null | undefined): string {
  return (value ?? '').replace(/[\u00a0\u202f]/g, ' ')
}

function sectionCounts(container: HTMLElement): number[] {
  return Array.from(container.querySelectorAll('.sres-section__count')).map((node) => Number(node.textContent))
}

function hint(container: HTMLElement): string {
  return container.querySelector('.sres-toolbar__hint')?.textContent ?? ''
}

function progress(container: HTMLElement): string {
  return container.querySelector('.sres-more__stat')?.textContent ?? ''
}

function columnsWithAriaSort(container: HTMLElement): Record<string, string | null> {
  const result: Record<string, string | null> = {}
  for (const th of Array.from(container.querySelectorAll('thead th'))) {
    const text = (th.textContent ?? '').replace(/[↑↓]/g, '').trim()
    result[text] = th.getAttribute('aria-sort')
  }
  return result
}

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState(null, '', '/catalog/search?article=4851080494')
})

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe('CatalogResultView: заголовок, мета, сводные карточки и секции', () => {
  it('h1 «БРЕНД АРТИКУЛ», мета из реальных offers и две сводные карточки', () => {
    const { container } = setup()

    const title = screen.getByRole('heading', { level: 1 })
    expect(title).toHaveTextContent(/^TOYOTA\s+4851080494$/)
    // Подзаголовок — одно название: приоритет у предложения с запрошенным артикулом.
    expect(container.querySelector('.sres-head__sub')?.textContent).toBe('Амортизатор подвески, оригинал')

    const meta = container.querySelector('.sres-head__meta')
    expect(plain(meta?.textContent)).toContain('10 предложений')
    expect(plain(meta?.textContent)).toContain('6 брендов')
    expect(plain(meta?.textContent)).toContain('лучший срок — сегодня')
    const expectedTime = new Date('2026-12-18T08:05:00.000Z').toLocaleTimeString('ru-RU', {
      hour: '2-digit',
      minute: '2-digit',
    })
    expect(plain(meta?.textContent)).toContain(`обновлено ${expectedTime}`)

    const priceCard = container.querySelector('[data-best="price"]') as HTMLElement
    expect(within(priceCard).getByText('Лучшая цена')).toBeTruthy()
    expect(plain(priceCard.textContent)).toContain('GSP')
    expect(plain(priceCard.textContent)).toContain('512345')
    expect(plain(priceCard.textContent)).toContain('579 ₽')
    expect(priceCard.tagName).toBe('BUTTON')
    expect(plain(priceCard.textContent)).toContain('4 дн')

    const deliveryCard = container.querySelector('[data-best="delivery"]') as HTMLElement
    expect(within(deliveryCard).getByText('Лучший срок поставки')).toBeTruthy()
    expect(plain(deliveryCard.textContent)).toContain('Febest')
    expect(plain(deliveryCard.textContent)).toContain('TAB-551')
    expect(plain(deliveryCard.textContent)).toContain('689 ₽')
    expect(plain(deliveryCard.textContent)).toContain('Сегодня')
  })

  it('группирует предложения в 3 секции по правилам, скрывает пустые и считает видимые строки', () => {
    const { container } = setup()

    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'Доступно у поставщиков', 'Нет в наличии',
    ])
    expect(screen.getByText('по сроку поставки')).toBeTruthy()
    expect(screen.getByText('заказ недоступен')).toBeTruthy()
    const bodies = Array.from(container.querySelectorAll('tbody')).map(body => body.dataset.section)
    expect(bodies).toEqual(['stock', 'unavailable'])

    // default sort: срок↑ (deliveryDays asc, затем price asc)
    expect(articles(container, 'stock')).toEqual([
      'TAB-551',
      '340085',
      '4851080494',
      'TAB-552',
      '340086',
      '4851080873',
      '512345',
      'G121208LR',
    ])
    expect(articles(container, 'unavailable')).toEqual(['W 610/9', '4851080495'])
    expect(sectionCounts(container)).toEqual([8, 2])
    expect(allRows(container)).toHaveLength(10)
    // счётчики секций совпадают с числом видимых строк в каждой секции
    sectionCounts(container).forEach((count, index) => {
      const rows = container.querySelectorAll('tbody')[index]?.querySelectorAll('tr.sres-row').length ?? 0
      expect(count).toBe(rows)
    })
    expect(hint(container)).toBe('Все предложения · показано 10 из 10')
    expect(progress(container)).toBe('Показано 10 из 10 · показываем по 30')
  })

  it('строка: бренд, артикул, описание, наличие, бейдж срока, цена, рельс срока', () => {
    const { container } = setup()

    const stockRow = rowByArticle(container, '340085')
    expect(within(stockRow).getByText('KYB')).toBeTruthy()
    expect(within(stockRow).getByText('340085')).toBeTruthy()
    expect(within(stockRow).getByText('Амортизатор передний газомасляный, правый/левый')).toBeTruthy()
    expect(within(stockRow).getByText('2 шт')).toBeTruthy()
    expect(within(stockRow).getByText('Сегодня')).toHaveClass('sres-badge', 'sres-badge--stock')
    expect(plain(within(stockRow).getByText('11 784 ₽').textContent)).toBe('11 784 ₽')
    expect(within(stockRow).getByRole('button', { name: /^Купить:/ })).toBeTruthy()
    expect(stockRow.querySelector('.sres-rail__bar')).toHaveClass('sres-rail__bar--1')

    // оригинал под заказ: янтарный бейдж «3 дн» и тон 3 (3–5 дней)
    const waitRow = rowByArticle(container, '4851080873')
    expect(within(waitRow).getByText('3 дн')).toHaveClass('sres-badge--wait')
    expect(waitRow.querySelector('.sres-rail__bar')).toHaveClass('sres-rail__bar--3')
    expect(within(waitRow).getByText('Амортизатор подвески, оригинал — замена по каталогу')).toBeTruthy()
    // 2 дня → тон 2
    expect(rowByArticle(container, '340086').querySelector('.sres-rail__bar')).toHaveClass('sres-rail__bar--2')

    // 0 дней, но quantity=0: не «На складе», а «0 дн» в аналоги
    const zeroRow = rowByArticle(container, 'W 610/9')
    expect(zeroRow.closest('tbody')?.getAttribute('data-section')).toBe('unavailable')
    expect(within(zeroRow).getByText('Нет остатка')).toHaveClass('sres-badge--wait')
    expect(within(zeroRow).getByText('0 шт')).toBeTruthy()
    expect(zeroRow.querySelector('.sres-rail__bar')).toHaveClass('sres-rail__bar--1')

    // тоны рельсов: 4 дня → 3, 6 дней → 4
    expect(rowByArticle(container, '512345').querySelector('.sres-rail__bar')).toHaveClass('sres-rail__bar--3')
    expect(rowByArticle(container, 'G121208LR').querySelector('.sres-rail__bar')).toHaveClass('sres-rail__bar--4')
  })

  it('не предлагает купить отсутствующий остаток и различает сроки одного артикула', async () => {
    const user = userEvent.setup()
    const base = OFFERS[0]!
    const {container,onAddToCart} = setup({...makeResult(),offers:[
      {...base,quantity:1,deliveryDays:0}, {...base,quantity:1,deliveryDays:7},
      {...base,article:'EMPTY',quantity:0,deliveryDays:3},
    ]})
    const unavailable = within(rowByArticle(container,'EMPTY')).getByRole('button',{name:/^Нет в наличии:/})
    expect(unavailable).toBeDisabled()
    await user.click(unavailable)
    expect(onAddToCart).not.toHaveBeenCalled()
    const rows = allRows(container).filter(r=>r.dataset.article===base.article)
    expect(rows).toHaveLength(2)
    await user.click(within(rows[0]!).getByRole('button',{name:/^Купить:/}))
    expect(within(rows[0]!).getByRole('button',{name:/^В корзине:/})).toBeTruthy()
    expect(within(rows[1]!).getByRole('button',{name:/^Купить:/})).toBeTruthy()
  })

  it('«Купить» кладёт предложение в корзину через onAddToCart и помечает строку «В корзине»', async () => {
    const user = userEvent.setup()
    const { container, onAddToCart } = setup()

    const row = rowByArticle(container, 'TAB-551')
    const buy = within(row).getByRole('button', { name: /^Купить:/ })
    await user.click(buy)

    expect(onAddToCart).toHaveBeenCalledTimes(1)
    expect(onAddToCart).toHaveBeenCalledWith({
      brand: 'Febest',
      article: 'TAB-551',
      name: 'Сайлентблок задней поперечной тяги',
      priceKopecks: 68900,
      deliveryDays: 0,
      quantity: 1, availableQuantity: 5,
    })
    const added = within(row).getByRole('button', { name: /^В корзине:/ })
    expect(added).toHaveAttribute('data-state', 'added')
    expect(added).toHaveAttribute('aria-disabled', 'true')
    expect(row).toHaveAttribute('data-state', 'added')

    // повторный клик не добавляет дубль
    await user.click(added)
    expect(onAddToCart).toHaveBeenCalledTimes(1)

    // другие строки остаются доступными
    const otherRow = rowByArticle(container, '4851080873')
    expect(within(otherRow).getByRole('button', { name: /^Купить:/ })).toBeTruthy()
    await user.click(within(otherRow).getByRole('button', { name: /^Купить:/ }))
    expect(onAddToCart).toHaveBeenCalledTimes(2)
    expect(onAddToCart).toHaveBeenLastCalledWith({
      brand: 'TOYOTA',
      article: '4851080873',
      name: 'Амортизатор подвески, оригинал — замена по каталогу',
      priceKopecks: 1984000,
      deliveryDays: 3,
      quantity: 1, availableQuantity: 1,
    })
  })
})

describe('CatalogResultView: фильтры', () => {
  it('бренд: multi checkbox, «Все бренды», цена «от N ₽», сброс и активные состояния', async () => {
    const user = userEvent.setup()
    const { container } = setup()

    const toyota = screen.getByRole('checkbox', { name: /^TOYOTA/ })
    const febest = screen.getByRole('checkbox', { name: /^Febest/ })
    expect(toyota).not.toBeChecked()
    expect(within(febest.closest('label') as HTMLElement).getByText('от 689 ₽')).toBeTruthy()
    expect(within(toyota.closest('label') as HTMLElement).getByText('от 19 840 ₽')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Все бренды' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Сбросить всё' })).toBeDisabled()

    await user.click(toyota)
    await user.click(febest)

    expect(toyota).toBeChecked()
    expect(febest).toBeChecked()
    expect(screen.getByRole('button', { name: 'Все бренды' })).toHaveAttribute('aria-pressed', 'false')
    expect(articles(container, 'stock')).toEqual(['TAB-551', '4851080494', 'TAB-552', '4851080873'])
    expect(articles(container, 'unavailable')).toEqual(['4851080495'])
    expect(articles(container, 'analog')).toEqual([])
    expect(sectionCounts(container)).toEqual([4, 1])
    expect(hint(container)).toBe('Подходящие предложения · показано 5 из 5')
    expect(window.location.hash).toBe('#brands=TOYOTA;Febest')
    expect(screen.getByRole('button', { name: 'Сбросить всё' })).toBeEnabled()

    // снятие одного чекбокса оставляет второй
    await user.click(toyota)
    expect(articles(container, 'stock')).toEqual(['TAB-551', 'TAB-552'])
    expect(articles(container, 'unavailable')).toEqual([])
    expect(articles(container, 'analog')).toEqual([])
    expect(sectionCounts(container)).toEqual([2])
    expect(screen.queryByRole('heading', { level: 2, name: 'Искомый артикул' })).toBeNull()

    // «Все бренды» очищает выбор
    await user.click(screen.getByRole('button', { name: 'Все бренды' }))
    expect(allRows(container)).toHaveLength(10)
    expect(screen.getByRole('checkbox', { name: /^Febest/ })).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Сбросить всё' })).toBeDisabled()
  })

  it('срок: chips aria-pressed; «На складе» и «Сегодня» различаются при quantity=0', async () => {
    const user = userEvent.setup()
    const { container } = setup()

    const anyChip = screen.getByRole('button', { name: 'Любой срок' })
    const stockChip = screen.getByRole('button', { name: 'Есть у поставщика' })
    const todayChip = screen.getByRole('button', { name: 'Сегодня' })
    expect(anyChip).toHaveAttribute('aria-pressed', 'true')
    expect(stockChip).toHaveAttribute('aria-pressed', 'false')

    await user.click(stockChip)
    expect(stockChip).toHaveAttribute('aria-pressed', 'true')
    expect(anyChip).toHaveAttribute('aria-pressed', 'false')
    expect(articles(container)).toEqual([
      'TAB-551',
      '340085',
      '4851080494',
      'TAB-552',
      '340086',
      '4851080873',
      '512345',
      'G121208LR',
    ])
    expect(sectionCounts(container)).toEqual([8])
    expect(hint(container)).toBe('Подходящие предложения · показано 8 из 8')
    expect(window.location.hash).toBe('#deadline=stock')

    await user.click(todayChip)
    expect(todayChip).toHaveAttribute('aria-pressed', 'true')
    expect(stockChip).toHaveAttribute('aria-pressed', 'false')
    expect(articles(container)).toHaveLength(3)
    expect(articles(container)).not.toContain('W 610/9')
    expect(sectionCounts(container)).toEqual([3])
    expect(window.location.hash).toBe('#deadline=today')

    await user.click(screen.getByRole('button', { name: 'до 1 дн' }))
    expect(articles(container)).toHaveLength(4)
    await user.click(screen.getByRole('button', { name: 'до 2 дн' }))
    expect(articles(container)).toHaveLength(5)
    await user.click(screen.getByRole('button', { name: 'до 3 дн' }))
    expect(articles(container)).toHaveLength(6)
    expect(window.location.hash).toBe('#deadline=d3')

    await user.click(anyChip)
    expect(allRows(container)).toHaveLength(10)
    expect(window.location.hash).toBe('')
  })

  it('наличие: минимум штук; пустое значение снимает фильтр', async () => {
    const user = userEvent.setup()
    const { container } = setup()
    const avail = screen.getByLabelText('Минимальное наличие, шт')

    fireEvent.change(avail, { target: { value: '5' } })
    await waitFor(() => expect(allRows(container)).toHaveLength(4))
    expect(articles(container)).toEqual(['TAB-551', 'TAB-552', '512345', 'G121208LR'])
    expect(sectionCounts(container)).toEqual([4])
    expect(hint(container)).toBe('Подходящие предложения · показано 4 из 4')
    expect(window.location.hash).toBe('#availability=5')

    fireEvent.change(avail, { target: { value: '' } })
    await waitFor(() => expect(allRows(container)).toHaveLength(10))
    expect(window.location.hash).toBe('')

    // 0 — не фильтр
    fireEvent.change(avail, { target: { value: '0' } })
    expect(allRows(container)).toHaveLength(10)
    expect(window.location.hash).toBe('')
    expect(screen.getByLabelText('Минимальное наличие, шт')).toHaveValue(null)
    await user.click(screen.getByRole('button', { name: 'до 1 дн' }))
    expect(allRows(container)).toHaveLength(4)
    expect(screen.getByLabelText('Минимальное наличие, шт')).toHaveValue(null)
    expect(window.location.hash).toBe('#deadline=d1')
  })

  it('цена: min/max в рублях, подсказка диапазона, комбинирование с другими фильтрами', async () => {
    const user = userEvent.setup()
    const { container } = setup()
    expect(screen.getByText('в выдаче 579 ₽ – 24 990 ₽')).toBeTruthy()

    const priceMin = screen.getByLabelText('Цена от, ₽')
    const priceMax = screen.getByLabelText('Цена до, ₽')
    fireEvent.change(priceMin, { target: { value: '1000' } })
    await waitFor(() => expect(window.location.hash).toContain('price=1000-'))
    fireEvent.change(priceMax, { target: { value: '15000' } })
    await waitFor(() => expect(allRows(container)).toHaveLength(3))

    expect(articles(container)).toEqual(['340085', '340086', 'G121208LR'])
    expect(sectionCounts(container)).toEqual([3])
    expect(hint(container)).toBe('Подходящие предложения · показано 3 из 3')
    expect(window.location.hash).toBe('#price=1000-15000')

    // комбинируем с типом «Аналоги»: остаются только аналоги
    await user.click(screen.getByRole('button', { name: 'Аналоги' }))
    expect(articles(container)).toEqual(['340085', '340086', 'G121208LR'])
    expect(sectionCounts(container)).toEqual([3])

    // сброс всего возвращает выдачу и очищает адрес
    await user.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    expect(allRows(container)).toHaveLength(10)
    expect(sectionCounts(container)).toEqual([8, 2])
    expect(screen.getByLabelText('Цена от, ₽')).toHaveValue(null)
    expect(screen.getByLabelText('Цена до, ₽')).toHaveValue(null)
    expect(screen.getByRole('button', { name: 'Сбросить всё' })).toBeDisabled()
    expect(window.location.hash).toBe('')
    expect(screen.getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Сортировка')).toHaveValue('deadline-asc')
  })

  it('тип предложения: Все / Оригинал / Аналоги', async () => {
    const user = userEvent.setup()
    const { container } = setup()
    expect(screen.getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: 'Оригинал' }))
    expect(screen.getByRole('button', { name: 'Оригинал' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'false')
    expect(articles(container)).toEqual(['4851080494', '4851080873', '4851080495'])
    expect(sectionCounts(container)).toEqual([2, 1])
    expect(screen.queryByRole('heading', { level: 2, name: 'Аналоги' })).toBeNull()
    expect(window.location.hash).toBe('#kind=original')

    await user.click(screen.getByRole('button', { name: 'Аналоги' }))
    expect(articles(container)).toHaveLength(7)
    expect(sectionCounts(container)).toEqual([6, 1])
    expect(screen.queryByRole('heading', { level: 2, name: 'Искомый артикул' })).toBeNull()
    expect(window.location.hash).toBe('#kind=analog')

    await user.click(screen.getByRole('button', { name: 'Все' }))
    expect(allRows(container)).toHaveLength(10)
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(2)
    expect(window.location.hash).toBe('')
  })

  it('если фильтры отсекли всё: пустое состояние «Под фильтры ничего не подошло» и сброс', async () => {
    const user = userEvent.setup()
    const { container } = setup()

    await user.click(screen.getByRole('checkbox', { name: /^MANN/ }))
    await user.click(screen.getByRole('button', { name: 'Есть у поставщика' }))

    expect(screen.getByRole('heading', { level: 2, name: 'Под фильтры ничего не подошло' })).toBeTruthy()
    expect(screen.getByText(/в выдаче 10 предложений по этому номеру/)).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(hint(container)).toBe('Подходящие предложения · показано 0 из 0')
    expect(window.location.hash).toBe('#brands=MANN,deadline=stock')

    await user.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    expect(allRows(container)).toHaveLength(10)
    expect(screen.queryByRole('heading', { level: 2, name: 'Под фильтры ничего не подошло' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Сбросить всё' })).toBeDisabled()
    expect(window.location.hash).toBe('')
  })
})

describe('CatalogResultView: сортировка', () => {
  it('сортирует внутри каждой секции: срок↑, цена↑, цена↓, бренд', async () => {
    const user = userEvent.setup()
    const { container } = setup()
    const sortSelect = screen.getByLabelText('Сортировка')
    expect(sortSelect).toHaveValue('deadline-asc')

    for (const [sort, column, expected] of [
      ['price-asc', 'Цена', ['512345','TAB-551','TAB-552','W 610/9','G121208LR','340085','340086','4851080873','4851080495','4851080494']],
      ['price-desc', 'Цена', ['4851080494','4851080495','4851080873','340086','340085','G121208LR','W 610/9','TAB-552','TAB-551','512345']],
      ['brand-asc', 'Бренд', ['TAB-551','TAB-552','512345','340085','340086','G121208LR','W 610/9','4851080873','4851080495','4851080494']],
    ] as const) {
      await user.selectOptions(sortSelect, sort)
      expect(articles(container)).toEqual(expected)
      expect(window.location.hash).toBe(`#sort=${sort}`)
      expect(columnsWithAriaSort(container)[column]).toBe(sort === 'price-desc' ? 'descending' : 'ascending')
    }
    await user.selectOptions(sortSelect, 'deadline-asc')
    expect(articles(container, 'unavailable')).toEqual(['W 610/9','4851080495'])
    expect(columnsWithAriaSort(container)).toMatchObject({ Срок: 'ascending', Цена: 'none', Бренд: 'none' })
    expect(window.location.hash).toBe('')
  })

  it('заголовки таблицы сортируют по клику и выставляют aria-sort', async () => {
    const user = userEvent.setup()
    const { container } = setup()
    expect(columnsWithAriaSort(container)).toMatchObject({ Срок: 'ascending', Цена: 'none', Бренд: 'none' })

    await user.click(screen.getByRole('button', { name: /^Цена/ }))
    expect(columnsWithAriaSort(container)).toMatchObject({ Цена: 'ascending', Срок: 'none' })
    expect(screen.getByLabelText('Сортировка')).toHaveValue('price-asc')

    await user.click(screen.getByRole('button', { name: /^Цена/ }))
    expect(columnsWithAriaSort(container)).toMatchObject({ Цена: 'descending', Срок: 'none' })
    expect(screen.getByLabelText('Сортировка')).toHaveValue('price-desc')

    await user.click(screen.getByRole('button', { name: /^Бренд/ }))
    expect(columnsWithAriaSort(container)).toMatchObject({ Бренд: 'ascending', Цена: 'none' })
    expect(screen.getByLabelText('Сортировка')).toHaveValue('brand-asc')

    await user.click(screen.getByRole('button', { name: /^Срок/ }))
    expect(columnsWithAriaSort(container)).toMatchObject({ Срок: 'ascending', Бренд: 'none' })
    expect(screen.getByLabelText('Сортировка')).toHaveValue('deadline-asc')
  })
})

describe('CatalogResultView: «Показать ещё», лимит 30 и сброс лимита', () => {
  it('показывает по 30, кнопка «Показать ещё N», счётчики секций = видимым строкам, после всех — disabled', async () => {
    const user = userEvent.setup()
    const many = makeManyOffers(75)
    const { container } = setup(makeResult(many))

    expect(allRows(container)).toHaveLength(30)
    // 56 предложений с остатком, 7 оригиналов под заказ, 12 аналогов под заказ
    expect(sectionCounts(container)).toEqual([30])
    expect(sectionCounts(container).reduce((sum, value) => sum + value, 0)).toBe(30)
    expect(hint(container)).toBe('Все предложения · показано 30 из 75')
    expect(progress(container)).toBe('Показано 30 из 75 · показываем по 30')
    const moreButton = screen.getByRole('button', { name: 'Показать ещё 30' })
    expect(moreButton).toBeEnabled()

    await user.click(moreButton)
    expect(allRows(container)).toHaveLength(60)
    expect(sectionCounts(container).reduce((sum, value) => sum + value, 0)).toBe(60)
    expect(sectionCounts(container)).toEqual([56, 4])
    expect(hint(container)).toBe('Все предложения · показано 60 из 75')
    expect(progress(container)).toBe('Показано 60 из 75 · показываем по 30')
    const moreButton15 = screen.getByRole('button', { name: 'Показать ещё 15' })
    expect(moreButton15).toBeEnabled()

    await user.click(moreButton15)
    expect(allRows(container)).toHaveLength(75)
    expect(sectionCounts(container)).toEqual([56, 19])
    expect(hint(container)).toBe('Все предложения · показано 75 из 75')
    expect(progress(container)).toBe('Показано 75 из 75 · показываем по 30')
    const doneButton = screen.getByRole('button', { name: 'Все предложения показаны' })
    expect(doneButton).toBeDisabled()
  })

  it('сортировка и фильтры сбрасывают лимит на 30; счётчики и строки согласованы', async () => {
    const user = userEvent.setup()
    const many = makeManyOffers(75)
    const { container } = setup(makeResult(many))
    await user.click(screen.getByRole('button', { name: 'Показать ещё 30' }))
    expect(allRows(container)).toHaveLength(60)

    await user.selectOptions(screen.getByLabelText('Сортировка'), 'price-asc')
    expect(allRows(container)).toHaveLength(30)
    expect(sectionCounts(container).reduce((sum, value) => sum + value, 0)).toBe(30)
    expect(hint(container)).toBe('Все предложения · показано 30 из 75')
    expect(screen.getByRole('button', { name: 'Показать ещё 30' })).toBeEnabled()

    // фильтр по бренду: подходящих 13 < 30
    await user.click(screen.getByRole('checkbox', { name: /^TOYOTA/ }))
    expect(allRows(container)).toHaveLength(13)
    expect(sectionCounts(container).reduce((sum, value) => sum + value, 0)).toBe(13)
    expect(sectionCounts(container)).toEqual([13])
    expect(hint(container)).toBe('Подходящие предложения · показано 13 из 13')
    expect(screen.getByRole('button', { name: 'Все предложения показаны' })).toBeDisabled()

    // снятие фильтра возвращает лимит 30, а не 60/75
    await user.click(screen.getByRole('button', { name: 'Все бренды' }))
    expect(allRows(container)).toHaveLength(30)
    expect(hint(container)).toBe('Все предложения · показано 30 из 75')

    // «Сбросить всё» тоже сбрасывает лимит
    await user.click(screen.getByRole('button', { name: 'Показать ещё 30' }))
    expect(allRows(container)).toHaveLength(60)
    await user.click(screen.getByRole('checkbox', { name: /^KYB/ }))
    expect(allRows(container)).toHaveLength(13)
    await user.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    expect(allRows(container)).toHaveLength(30)
    expect(screen.getByLabelText('Сортировка')).toHaveValue('deadline-asc')
  })
})

describe('CatalogResultView: синхронизация фильтров с location.hash', () => {
  it('читает фильтры из hash при монтировании (включая кодированные бренды)', () => {
    window.history.replaceState(
      null,
      '',
      '/catalog/search?article=4851080494#brands=KYB,deadline=stock,sort=price-desc',
    )
    const { container } = setup()

    expect(articles(container)).toEqual(['340086', '340085'])
    expect(screen.getByRole('checkbox', { name: /^KYB/ })).toBeChecked()
    expect(screen.getByRole('button', { name: 'Есть у поставщика' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Сортировка')).toHaveValue('price-desc')
    expect(columnsWithAriaSort(container)).toMatchObject({ Цена: 'descending' })
    expect(hint(container)).toBe('Подходящие предложения · показано 2 из 2')
    expect(sectionCounts(container)).toEqual([2])
    // при монтировании адрес не перезаписывается
    expect(window.location.hash).toBe('#brands=KYB,deadline=stock,sort=price-desc')
  })

  it('игнорирует мусорные значения hash и не считает их активными фильтрами', () => {
    window.history.replaceState(
      null,
      '',
      '/catalog/search?article=4851080494#deadline=bogus,kind=zzz,price=abc-1,availability=-5,sort=nope,brands=',
    )
    const { container } = setup()
    expect(allRows(container)).toHaveLength(10)
    expect(screen.getByRole('button', { name: 'Сбросить всё' })).toBeDisabled()
    expect(screen.getByLabelText('Сортировка')).toHaveValue('deadline-asc')
  })

  it('реагирует на hashchange: читает новые фильтры из адреса и сохраняет SPA-путь', async () => {
    const { container } = setup()

    window.history.replaceState(
      null,
      '',
      `/catalog/search?article=4851080494#brands=${encodeURIComponent('Febest')},deadline=d1,kind=analog,sort=price-desc`,
    )
    window.dispatchEvent(new HashChangeEvent('hashchange'))

    await waitFor(() => expect(allRows(container)).toHaveLength(2))
    expect(articles(container)).toEqual(['TAB-552', 'TAB-551'])
    expect(sectionCounts(container)).toEqual([2])
    expect(screen.getByRole('checkbox', { name: /^Febest/ })).toBeChecked()
    expect(screen.getByRole('button', { name: 'до 1 дн' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Аналоги' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Сортировка')).toHaveValue('price-desc')
    expect(window.location.pathname).toBe('/catalog/search')
    expect(window.location.search).toBe('?article=4851080494')

    // hashchange на пустой hash возвращает значения по умолчанию
    window.history.replaceState(null, '', '/catalog/search?article=4851080494')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await waitFor(() => expect(allRows(container)).toHaveLength(10))
    expect(screen.getByRole('button', { name: 'Сбросить всё' })).toBeDisabled()
    expect(screen.getByLabelText('Сортировка')).toHaveValue('deadline-asc')
    expect(screen.getByRole('checkbox', { name: /^Febest/ })).not.toBeChecked()
  })

  it('изменения UI пишут hash через history.replaceState и не ломают pathname/search', async () => {
    const user = userEvent.setup()
    const replaceSpy = vi.spyOn(window.history, 'replaceState')
    const { container } = setup()

    await user.click(screen.getByRole('button', { name: 'до 3 дн' }))
    expect(window.location.pathname).toBe('/catalog/search')
    expect(window.location.search).toBe('?article=4851080494')
    expect(window.location.hash).toBe('#deadline=d3')
    expect(replaceSpy).toHaveBeenCalled()
    expect(articles(container)).toHaveLength(6)

    await user.selectOptions(screen.getByLabelText('Сортировка'), 'brand-asc')
    expect(window.location.hash).toBe('#deadline=d3,sort=brand-asc')
    expect(replaceSpy).toHaveBeenCalledTimes(2)
    replaceSpy.mockRestore()
  })
})

describe('CatalogResultView: адаптивная кнопка «Фильтры»', () => {
  it('aria-expanded/aria-controls, badge активных фильтров и раскрытие блока фильтров', async () => {
    const user = userEvent.setup()
    const { container } = setup()
    const toggle = screen.getByRole('button', { name: /Фильтры/ })
    const panel = screen.getByRole('complementary', { name: 'Фильтры выдачи' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAttribute('aria-controls', panel.id)
    expect(panel).toHaveAttribute('data-open', 'false')
    expect(toggle.querySelector('.sres-filters-toggle__badge')).toBeNull()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(panel).toHaveAttribute('data-open', 'true')

    await user.click(screen.getByRole('button', { name: 'до 3 дн' }))
    await user.click(screen.getByRole('checkbox', { name: /^TOYOTA/ }))
    const badge = toggle.querySelector('.sres-filters-toggle__badge')
    expect(badge).toHaveTextContent('2')
    expect(badge).toHaveAttribute('aria-label', 'Активных фильтров: 2')
    // фильтры остаются раскрытыми после выбора
    expect(panel).toHaveAttribute('data-open', 'true')
    expect(allRows(container)).toHaveLength(2)
    expect(sectionCounts(container)).toEqual([2])

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(panel).toHaveAttribute('data-open', 'false')
  })
})

it('summary reveals the cheapest matching offer on a later page without changing the sort', async () => {
  const user = userEvent.setup()
  const list = makeManyOffers(45).map((o,i) => ({ ...o, quantity: 1, deliveryDays: i, retailPriceKopecks: 50000-i }))
  const { container } = setup(makeResult(list))
  expect(allRows(container)).toHaveLength(30)
  await user.click(screen.getByRole('button',{name:/Лучшая цена/}))
  expect(allRows(container)).toHaveLength(45)
  expect(rowByArticle(container,'ART-044')).toHaveFocus()
  expect(screen.getByLabelText('Сортировка')).toHaveValue('deadline-asc')
})

it('не объявляет ограниченную выдачу полной даже при пустом результате', () => {
  const view=setup({...makeResult(),partial:true})
  expect(screen.getByText(/Выдача неполная/)).toBeVisible()
  view.unmount()
  setup({...makeResult([]),partial:true})
  expect(screen.getByRole('heading',{name:'Пока нет подтверждённых предложений'})).toBeVisible()
})


describe('Сравнение видимых условий R4: без изменения выбора в корзине', () => {
  it('ограничивает выбор двумя; сохраняет состояние записи истории и подтверждённые условия', () => {
    const view = setup()
    const choices = screen.getAllByRole('button', { name: /^Сравнить условия:/ })
    fireEvent.click(choices[0]!)
    fireEvent.click(choices[1]!)
    expect(screen.getByRole('region', { name: 'Сравнение условий' }).querySelectorAll('li')).toHaveLength(2)
    expect(choices[2]).toBeDisabled()
    expect(view.onAddToCart).not.toHaveBeenCalled()
    expect(view.onNavigate).not.toHaveBeenCalled()
    const links = screen.getByRole('region', { name: 'Сравнение условий' })
    expect(links).not.toHaveTextContent(/поставщик|склад №/i)
    view.unmount()
    const back = setup()
    expect(screen.getAllByRole('button',{name:/^Убрать из сравнения/})).toHaveLength(2)
    fireEvent.click(screen.getByRole('button',{name:'Очистить сравнение'}))
    expect(screen.queryByRole('region',{name:'Сравнение условий'})).toBeNull()
    expect(window.history.state.pulseCompare).toEqual([])
    expect(back.onAddToCart).not.toHaveBeenCalled()
  })
  it('изолирует разделы по запросу и не подставляет изменившееся предложение', () => {
    const fixture = makeResult([OFFERS[0]!])
    const view = setup(fixture)
    fireEvent.click(screen.getByRole('button',{name:/^Сравнить условия/}))
    view.unmount()
    const unrelated = render(<CatalogResultView result={fixture} article="OTHER" brand="OTHER" onNavigate={vi.fn()} onAddToCart={vi.fn()} />)
    expect(screen.queryByRole('region',{name:'Сравнение условий'})).toBeNull()
    unrelated.unmount()
    setup(makeResult([{...OFFERS[0]!,retailPriceKopecks:OFFERS[0]!.retailPriceKopecks+1}]))
    expect(screen.queryByRole('region',{name:'Сравнение условий'})).toBeNull()
  })
  it('один победитель имеет одно действие, а частичная выдача не выдаётся за сбой или конкретный лимит', () => {
    const view=setup({...makeResult([OFFERS[0]!]),partial:true})
    expect(screen.getByText('Лучшая цена и срок поставки')).toBeVisible()
    expect(view.container.querySelectorAll('.sres-best__card')).toHaveLength(1)
    expect(screen.getByText(/Выдача неполная/)).not.toHaveTextContent(/лимит|ошибка|недоступны/)
  })
})

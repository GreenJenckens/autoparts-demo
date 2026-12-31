import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import {
  ArrowRight,
  CircleAlert,
  CircleCheck,
  LoaderCircle,
  PackageSearch,
  Plus,
  RefreshCw,
  ShoppingCart,
  TriangleAlert,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'

import { RequirePermission } from '../components/RequirePermission'
import {
  EMPTY_FILTERS,
  activeFilterCount,
  filtersFromSearch,
  procenkaSearchFromForm,
  quoteStatusLabel,
  searchFormValuesFromSearch,
  searchWithFilters,
  type QuoteFilters,
} from '../features/catalog/filters'
import { AnalogsPanel } from '../features/catalog/AnalogsPanel'
import { HistoryPanel } from '../features/catalog/HistoryPanel'
import { OfferFilters } from '../features/catalog/OfferFilters'
import { OfferList } from '../features/catalog/OfferList'
import { fetchBrandSuggestions } from '../lib/catalog-api'
import { SearchForm, type SearchFormValues } from '../features/catalog/SearchForm'
import { SourceStatuses } from '../features/catalog/SourceStatuses'
import {
  pendingSourceChips,
  preflightChips,
  sourceSummaryLine,
  type SourceChipInput,
} from '../features/catalog/source-status'
import { useCreateQuoteMutation, useQuoteHistoryQuery, useQuoteQuery, useSuppliersQuery } from '../features/catalog/queries'
import { useAddCartItemMutation, useCartQuery } from '../features/orders/queries'
import { ManualItemDialog, useManualCartItem } from '../features/orders/ManualItem'
import { formatMarkupPercent, pluralOffers, safeFormatRub } from '../features/catalog/purchase'
import { describeApiError } from '../lib/api'
import { createRequestId, SUPPLIER_IDS, type OfferDto, type QuoteHistoryItem } from '../lib/catalog-api'
import { describeOrderError, type CartDto } from '../lib/orders-api'
import { can } from '../lib/rbac'
import { useSession } from '../lib/session'
import '../features/catalog/sourcing-v2.css'

/** Русское склонение для числа позиций корзины. */
function positionsLabel(count: number): string {
  const mod10 = count % 10
  const mod100 = count % 100
  if (mod10 === 1 && mod100 !== 11) return `${count} позиция`
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} позиции`
  return `${count} позиций`
}

/**
 * Карточка корзины (сметы) в правой рейке. Ничего не пересчитывает и не редактирует:
 * показывает реальные итоги из GET /orders/cart и ведёт на /cart, где живёт оформление.
 */
function SourcingCartCard({
  cart,
  isPending,
  isFetching,
  error,
  canSeePurchase,
  onRetry,
}: {
  cart: CartDto | undefined
  isPending: boolean
  isFetching: boolean
  error: unknown
  canSeePurchase: boolean
  onRetry: () => void
}) {
  const hasItems = cart !== undefined && cart.items.length > 0
  const purchaseTotal = hasItems && canSeePurchase ? cart.totals.purchaseTotalKopecks : undefined
  const marginTotal = hasItems && canSeePurchase ? cart.totals.marginTotalKopecks : undefined

  return (
    <section className="src2-sheet src2-cart" aria-labelledby="src2-cart-title">
      <div className="src2-sheet__head">
        <div className="src2-cart__titlewrap">
          <ShoppingCart aria-hidden="true" />
          <h2 className="src2-sheet__title" id="src2-cart-title">
            Корзина
          </h2>
        </div>
        {hasItems ? (
          <span className="src2-sheet__meta">
            {positionsLabel(cart.totals.itemCount)} · {cart.totals.totalQty} шт.
          </span>
        ) : null}
      </div>

      {isPending ? (
        <div className="src2-cart__loading" aria-live="polite">
          <span className="src2-skel" style={{ width: '44%', height: 12 }} />
          <span className="src2-skel" style={{ width: '72%', height: 22 }} />
          <span className="src2-cart__loadingtext">Загружаем корзину…</span>
        </div>
      ) : error ? (
        <div className="src2-cart__err">
          <p className="src2-cart__errtext">
            Не удалось загрузить корзину. {describeApiError(error)}
          </p>
          <button
            type="button"
            className="src2-btn src2-btn--secondary src2-btn--sm"
            onClick={onRetry}
            disabled={isFetching}
            aria-busy={isFetching || undefined}
          >
            <RefreshCw aria-hidden="true" />
            Повторить
          </button>
        </div>
      ) : hasItems ? (
        <>
          <div className="src2-cart__amount">
            <span className="src2-cart__label">Итого по корзине</span>
            <span className="src2-cart__sum">{safeFormatRub(cart.totals.retailTotalKopecks)}</span>
          </div>
          {purchaseTotal !== undefined || marginTotal !== undefined ? (
            <p className="src2-cart__costs">
              {purchaseTotal !== undefined ? (
                <>
                  закупка <span className="src2-mono">{safeFormatRub(purchaseTotal)}</span>
                </>
              ) : null}
              {purchaseTotal !== undefined && marginTotal !== undefined ? ' · ' : null}
              {marginTotal !== undefined ? (
                <>
                  маржа <span className="src2-mono">{safeFormatRub(marginTotal)}</span>
                </>
              ) : null}{' '}
              по позициям корзины.
            </p>
          ) : null}
          <div className="src2-cart__actions">
            <Link to="/cart" className="src2-btn src2-btn--primary src2-btn--block">
              Открыть корзину
              <ArrowRight aria-hidden="true" />
            </Link>
          </div>
          <p className="src2-cart__hint">
            Цены и количество редактируются в корзине; там же — оформление заказа.
          </p>
        </>
      ) : (
        <>
          <p className="src2-cart__empty">
            В корзине пока нет позиций. Добавьте предложение из подбора или позицию вручную — итог посчитается в корзине.
          </p>
          <div className="src2-cart__actions">
            <Link to="/cart" className="src2-btn src2-btn--secondary src2-btn--block">
              Открыть корзину
            </Link>
          </div>
        </>
      )}
    </section>
  )
}

/** Внутренний экран: сессия уже гарантирована layout-гардом и RequirePermission. */
function ProcenkaScreen() {
  const session = useSession()
  const search = useSearch({ from: '/app/procenka' })
  const navigate = useNavigate({ from: '/procenka' })

  const filters = filtersFromSearch(search)
  const quoteId = search.q
  const role = session.status === 'authenticated' ? session.user.role : null

  const suppliersQuery = useSuppliersQuery()
  const historyQuery = useQuoteHistoryQuery(20)
  const cartQuery = useCartQuery()
  const createSearch = useCreateQuoteMutation()
  const quoteQuery = useQuoteQuery(quoteId, filters)

  /** Бренды для мультивыбора: из нефильтрованного результата, стабильны при сужении. */
  const [brandOptions, setBrandOptions] = useState<string[]>([])
  useEffect(() => {
    const data = quoteQuery.data
    if (data && filters.brands.length === 0) {
      setBrandOptions(Array.from(new Set(data.offers.map((offer) => offer.brand))).sort((a, b) => a.localeCompare(b, 'ru')))
    }
    // Намеренно не зависим от filters.brands: при активном фильтре список брендов не должен «схлопываться».
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteQuery.data])

  const initialValues: SearchFormValues = searchFormValuesFromSearch(search)

  const addToCart = useAddCartItemMutation()
  const [cartNotice, setCartNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [addingOfferId, setAddingOfferId] = useState<string | null>(null)
  const [manualOpen, setManualOpen] = useState(false)
  const manualItem = useManualCartItem(() => {
    setManualOpen(false)
    // Ручная позиция становится снимком в корзине — показываем её сразу.
    void navigate({ to: '/cart' })
  })

  function openManualDialog(): void {
    manualItem.resetError()
    setManualOpen(true)
  }

  function addOfferToCart(offer: OfferDto): void {
    setCartNotice(null)
    setAddingOfferId(offer.id)
    addToCart.mutate(
      { quoteOfferId: offer.id, qty: 1 },
      {
        onSuccess: (cart) => {
          setCartNotice({
            kind: 'success',
            text: `Добавлено в корзину: ${offer.brand} ${offer.article} · всего ${cart.totals.totalQty} шт.`,
          })
        },
        onError: (error) => {
          setCartNotice({ kind: 'error', text: describeOrderError(error) })
        },
        onSettled: () => setAddingOfferId(null),
      },
    )
  }

  function runSearch(values: SearchFormValues): void {
    createSearch.mutate(
      {
        article: values.article,
        ...(values.brand ? { brand: values.brand } : {}),
        ...(values.exactOnly ? { exactOnly: true } : {}),
        requestId: createRequestId(),
      },
      {
        onSuccess: (dto) => {
          void navigate({
            to: '/procenka',
            search: procenkaSearchFromForm(values, dto.id),
          })
        },
      },
    )
  }

  function rerunCurrentQuote(): void {
    const data = quoteQuery.data
    if (!data) {
      return
    }
    runSearch({ article: data.article, brand: data.brand ?? '', exactOnly: data.exactOnly })
  }

  function applyFilters(next: QuoteFilters): void {
    if (!search.q) {
      return
    }
    void navigate({ to: '/procenka', search: searchWithFilters(search, next), replace: true })
  }

  function resetFilters(): void {
    applyFilters(EMPTY_FILTERS)
  }

  function selectHistory(item: QuoteHistoryItem): void {
    void navigate({
      to: '/procenka',
      search: {
        article: item.article,
        ...(item.brand ? { brand: item.brand } : {}),
        ...(item.exactOnly ? { exact: true } : {}),
        q: item.id,
      },
    })
  }

  function startNewSearch(): void {
    void navigate({ to: '/procenka', search: {} })
  }

  const quote = quoteQuery.data
  const searching = createSearch.isPending
  const initialQuoteLoading = Boolean(quoteId) && quoteQuery.isPending && !searching
  const filterBusy = quoteQuery.isFetching && !quoteQuery.isPending
  const profile = quote?.profile ?? null
  const profileMarkupBp =
    profile !== null && typeof profile.markupBp === 'number' && Number.isFinite(profile.markupBp)
      ? profile.markupBp
      : null

  // Чипы статусов: во время POST — «запрашиваем», после — реальные статусы источников.
  let sourceChips: SourceChipInput[] = pendingSourceChips()
  let sourceChipsSummary: string | undefined
  let preflight = false

  if (searching) {
    sourceChips = pendingSourceChips()
    sourceChipsSummary = `Опрашиваем ${SUPPLIER_IDS.length} источников — каждый ответит отдельно`
  } else if (initialQuoteLoading) {
    sourceChips = pendingSourceChips()
    sourceChipsSummary = 'Загружаем сохранённый поиск и статусы источников'
  } else if (quote) {
    sourceChips = quote.sources.map((source) => ({
      supplierId: source.supplierId,
      title: source.title,
      status: source.status,
      offerCount: source.offerCount,
      errorCode: source.errorCode,
      errorMessage: source.errorMessage,
      durationMs: source.durationMs,
    }))
    sourceChipsSummary = sourceSummaryLine(quote.sources)
  } else if (suppliersQuery.data) {
    sourceChips = preflightChips(suppliersQuery.data)
    preflight = true
    const configured = suppliersQuery.data.filter((supplier) => supplier.enabled && supplier.status === 'ready').length
    sourceChipsSummary = `До запроса: настроено ${configured} из ${suppliersQuery.data.length} источников`
  }

  const canSeePurchase = role !== null && can(role, 'catalog:price_purchase')
  const canAddToCart = role !== null && can(role, 'orders:write')
  const canManageSettings = role !== null && can(role, 'settings:manage')
  const hasAnySearch = Boolean(quoteId)
  const filtersActive = activeFilterCount(filters) > 0

  const searchErrorMessage = createSearch.error ? describeApiError(createSearch.error) : null
  const quoteError = quoteQuery.error
  const suppliersError = suppliersQuery.isError && !hasAnySearch && !searching
  // «Не подключены» — только когда список источников реально получен и ни один не готов.
  const suppliersNotConnected =
    !hasAnySearch &&
    !suppliersError &&
    suppliersQuery.data !== undefined &&
    !suppliersQuery.data.some((supplier) => supplier.enabled && supplier.status === 'ready')

  if (role === null) {
    return null
  }

  const cart = cartQuery.data
  const cartQty = cart?.totals.totalQty ?? 0
  const showSourceStatuses = searching || initialQuoteLoading || Boolean(quote) || Boolean(suppliersQuery.data)

  const manualButton = canAddToCart ? (
    <button type="button" className="src2-btn src2-btn--secondary src2-btn--sm" onClick={openManualDialog}>
      <Plus aria-hidden="true" />
      Добавить вручную
    </button>
  ) : null

  return (
    <div className="src2">
      <header className="src2-head">
        <div className="src2-head__main">
          <h1 className="src2-h1">Подбор</h1>
          <p className="src2-lede">
            Найдите деталь у поставщиков и сравните предложения по цене, сроку и наличию. Каждый источник отвечает
            отдельно — недоступный не скрывает остальные. Выбранные позиции собираются в корзине.
          </p>
        </div>
        <div className="src2-head__actions">
          {canAddToCart ? (
            <Link to="/cart" className="src2-btn src2-btn--secondary src2-btn--sm">
              <ShoppingCart aria-hidden="true" />
              {cartQty > 0 ? `Корзина · ${cartQty} шт.` : 'Корзина'}
            </Link>
          ) : null}
          {hasAnySearch ? (
            <button type="button" className="src2-btn src2-btn--ghost src2-btn--sm" onClick={startNewSearch}>
              <X aria-hidden="true" />
              Новый поиск
            </button>
          ) : null}
        </div>
      </header>

      <div className="src2-stack">
        <SearchForm
          initial={initialValues}
          pending={searching}
          errorMessage={searchErrorMessage}
          onSearch={runSearch}
          brandSuggestions={brandOptions}
          loadBrands={fetchBrandSuggestions}
        />

        {suppliersError ? (
          <div className="src2-notice src2-notice--warn" role="status">
            <span className="src2-notice__icon">
              <TriangleAlert aria-hidden="true" />
            </span>
            <div className="src2-notice__body">
              <p className="src2-notice__title">Не удалось получить список источников</p>
              <p className="src2-notice__text">{describeApiError(suppliersQuery.error)}</p>
              <div className="src2-notice__actions">
                <button
                  type="button"
                  className="src2-btn src2-btn--secondary src2-btn--sm"
                  onClick={() => void suppliersQuery.refetch()}
                >
                  <RefreshCw aria-hidden="true" />
                  Повторить
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {suppliersNotConnected ? (
          <div className="src2-notice src2-notice--warn" role="status">
            <span className="src2-notice__icon">
              <TriangleAlert aria-hidden="true" />
            </span>
            <div className="src2-notice__body">
              <p className="src2-notice__title">Поставщики не подключены</p>
              <p className="src2-notice__text">
                Ни один источник не настроен, поэтому цены поставщиков недоступны. Можно подключить поставщика или
                ввести позицию вручную — продажа не блокируется.
              </p>
              <div className="src2-notice__actions">
                {canManageSettings ? (
                  <Link to="/settings" search={{ tab: 'integrations' }} className="src2-btn src2-btn--primary src2-btn--sm">
                    Подключить поставщика
                  </Link>
                ) : (
                  <>
                    <button type="button" className="src2-btn src2-btn--secondary src2-btn--sm" disabled>
                      Подключить поставщика
                    </button>
                    <span className="src2-notice__hint">Подключение настраивает владелец в настройках.</span>
                  </>
                )}
                {canAddToCart ? (
                  <button type="button" className="src2-btn src2-btn--secondary src2-btn--sm" onClick={openManualDialog}>
                    <Plus aria-hidden="true" />
                    Добавить вручную
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}

        {showSourceStatuses ? (
          <SourceStatuses
            chips={sourceChips}
            preflight={preflight}
            summary={sourceChipsSummary}
            onRetry={hasAnySearch || searching ? rerunCurrentQuote : undefined}
            retrying={searching}
          />
        ) : null}

        {quote && !searching && !initialQuoteLoading && !quoteError ? (
          <p className="src2-quotemeta" aria-live="polite">
            <span>
              Статус поиска:{' '}
              <strong className={`src2-quotemeta__status src2-quotemeta__status--${quote.status}`}>
                {quoteStatusLabel(quote.status)}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>{pluralOffers(quote.totalOffers)} до фильтров</span>
            {profile ? (
              <>
                <span aria-hidden="true">·</span>
                <span
                  title={
                    profileMarkupBp === null
                      ? 'Ценовой профиль, по которому посчитана розничная цена'
                      : 'Наценка по ценовому профилю; фактический процент в строке — с учётом округления'
                  }
                >
                  профиль «{profile.name}»
                  {profileMarkupBp === null ? null : ` · наценка ${formatMarkupPercent(profileMarkupBp)} к закупке`}
                </span>
              </>
            ) : null}
            {filterBusy ? (
              <>
                <span aria-hidden="true">·</span>
                <span>обновляем по фильтрам…</span>
              </>
            ) : null}
          </p>
        ) : null}

        <div className="src2-layout">
          <div className="src2-main">
            {quoteError ? (
              <div className="src2-notice src2-notice--danger" role="alert">
                <span className="src2-notice__icon">
                  <CircleAlert aria-hidden="true" />
                </span>
                <div className="src2-notice__body">
                  <p className="src2-notice__title">Не удалось получить результаты поиска</p>
                  <p className="src2-notice__text">{describeApiError(quoteError)}</p>
                  <div className="src2-notice__actions">
                    <button
                      type="button"
                      className="src2-btn src2-btn--secondary src2-btn--sm"
                      onClick={() => void quoteQuery.refetch()}
                    >
                      <RefreshCw aria-hidden="true" />
                      Повторить
                    </button>
                    <button type="button" className="src2-btn src2-btn--ghost src2-btn--sm" onClick={startNewSearch}>
                      Новый поиск
                    </button>
                  </div>
                </div>
              </div>
            ) : initialQuoteLoading || searching ? (
              <div className="src2-sheet">
                <div className="src2-loading" role="status" aria-live="polite">
                  <p className="src2-loading__title">
                    <LoaderCircle aria-hidden="true" className="src2-spin" />
                    {searching ? 'Ищем у поставщиков…' : 'Открываем сохранённый поиск…'}
                  </p>
                  <p className="src2-loading__text">
                    Источники опрашиваются параллельно; результат появится сразу после ответа.
                  </p>
                </div>
                <div className="src2-skel-list" aria-hidden="true">
                  {[0, 1, 2].map((index) => (
                    <div key={index} className="src2-skel-row">
                      <span className="src2-skel" style={{ flex: 'none', width: 44, height: 44 }} />
                      <div className="src2-skel-row__body">
                        <span className="src2-skel" style={{ width: '44%', height: 14 }} />
                        <span className="src2-skel" style={{ width: '72%', height: 12 }} />
                        <span className="src2-skel" style={{ width: '36%', height: 12 }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : quote ? (
              <>
                {cartNotice ? (
                  cartNotice.kind === 'success' ? (
                    <div className="src2-notice src2-notice--ok" role="status">
                      <span className="src2-notice__icon">
                        <CircleCheck aria-hidden="true" />
                      </span>
                      <div className="src2-notice__body">
                        <p className="src2-notice__text">
                          {cartNotice.text}{' '}
                          <Link to="/cart" className="src2-link">
                            Перейти в корзину
                          </Link>
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="src2-notice src2-notice--danger" role="alert">
                      <span className="src2-notice__icon">
                        <CircleAlert aria-hidden="true" />
                      </span>
                      <div className="src2-notice__body">
                        <p className="src2-notice__title">Не удалось добавить в корзину</p>
                        <p className="src2-notice__text">{cartNotice.text}</p>
                      </div>
                    </div>
                  )
                ) : null}

                <OfferFilters
                  filters={filters}
                  brandOptions={brandOptions}
                  disabled={filterBusy}
                  onChange={applyFilters}
                  onReset={resetFilters}
                />
                <OfferList
                  offers={quote.offers}
                  sort={filters.sort}
                  totalOffers={quote.totalOffers}
                  role={role}
                  filtered={filtersActive}
                  fapi={quote.fapi}
                  onResetFilters={resetFilters}
                  canAddToCart={canAddToCart}
                  onAddToCart={addOfferToCart}
                  addingOfferId={addingOfferId}
                  onRetrySearch={rerunCurrentQuote}
                  retrying={searching}
                  manualAction={manualButton ?? undefined}
                />
              </>
            ) : (
              <div className="src2-sheet src2-start">
                <span className="src2-start__icon" aria-hidden="true">
                  <PackageSearch />
                </span>
                <div className="src2-start__body">
                  <h2 className="src2-start__title">Начните с поиска</h2>
                  <p className="src2-start__text">
                    Введите артикул и бренд: CRM опросит все доступные источники. Поиск сохраняется в
                    истории, ссылкой с фильтрами можно поделиться.
                  </p>
                  <div className="src2-start__hint">
                    <p className="src2-start__hint-title">Результатов пока нет</p>
                    <p className="src2-start__hint-text">
                      Это не ошибка и не «нет в наличии»: поиск ещё не выполнялся. Первый поиск появится в истории, и
                      его можно будет повторить одним кликом.
                    </p>
                  </div>
                  {canAddToCart ? (
                    <div className="src2-start__actions">
                      <button type="button" className="src2-btn src2-btn--secondary src2-btn--sm" onClick={openManualDialog}>
                        <Plus aria-hidden="true" />
                        Добавить вручную
                      </button>
                      <span className="src2-hint">
                        Если детали нет у поставщиков — введите её сами, продажа не блокируется.
                      </span>
                    </div>
                  ) : null}
                </div>
              </div>
            )}
          </div>

          <aside className="src2-aside" aria-label="Корзина, история поисков и аналоги FAPI">
            <SourcingCartCard
              cart={cart}
              isPending={cartQuery.isPending}
              isFetching={cartQuery.isFetching}
              error={cartQuery.error}
              canSeePurchase={canSeePurchase}
              onRetry={() => void cartQuery.refetch()}
            />
            <HistoryPanel
              items={historyQuery.data ?? []}
              activeId={quoteId}
              isPending={historyQuery.isPending}
              isFetching={historyQuery.isFetching}
              error={historyQuery.error}
              onSelect={selectHistory}
              onRetry={() => void historyQuery.refetch()}
            />
            <AnalogsPanel searchId={quoteId ?? null} />
            <p className="src2-aside__note">
              {canSeePurchase
                ? 'Закупочные цены и наценка к закупке видны вам как сотруднику с доступом к закупке.'
                : 'Закупочные цены и наценка к закупке скрыты для вашей роли.'}{' '}
              Недоступный источник показывается честно и не скрывает ответы остальных.
            </p>
          </aside>
        </div>
      </div>

      <ManualItemDialog
        open={manualOpen}
        onOpenChange={setManualOpen}
        role={role}
        pending={manualItem.pending}
        error={manualItem.error}
        onSubmit={manualItem.submit}
      />
    </div>
  )
}

/** Маршрут /procenka: доступен только роли с правом чтения каталога. */
export function ProcenkaPage() {
  return (
    <RequirePermission permission="catalog:read">
      <ProcenkaScreen />
    </RequirePermission>
  )
}

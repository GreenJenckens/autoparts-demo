import { comparisonKey, readVisibleComparison } from '../lib/visible-comparison'
import { cartItemForOffer } from '../lib/catalog-cart'
import { useEffect, useMemo, useRef, useState } from 'react'

import { SiteLink } from '../components/Form'
import { SearchHistoryChips } from '../components/SearchHistoryChips'
import { SearchQueryForm } from '../components/SearchQueryForm'
import { cartLineKey, type CartItem } from '../lib/cart'
import { readSearchHistory, rememberSearch, type SearchHistoryEntry } from '../lib/search-history'
import {
  DEADLINE_OPTIONS,
  DELIVERY_LEGEND,
  KIND_OPTIONS,
  SEARCH_PAGE_SIZE,
  SORT_OPTIONS,
  activeFilterCount,
  availabilityNote,
  bestDeliveryOffer,
  bestPriceOffer,
  brandFacets,
  buildVisibleSections,
  cleanOfferName,
  defaultSearchFilters,
  deliveryBadge,
  deliveryTone,
  formatRubles,
  formatUpdatedTime,
  hasActiveFilters,
  filterOffers,
  isRequestedArticle,
  sortOffers,
  normalizeArticle,
  normalizeBrand,
  parseSearchHash,
  pluralRu,
  priceRange,
  searchFiltersToHash,
  uniqueBrandCount,
  type DeadlineFilter,
  type KindFilter,
  type SearchFilters,
  type SortKey,
} from '../lib/search-model'
import {
  describeSiteError,
  searchCatalog,
  type CatalogOffer,
  type CatalogResult,
} from '../lib/site-api'

const PHONE_HREF = "#demo-contact"
const PHONE_LABEL = "+7 000 000 00 00"

function parseNonNegativeInt(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value < 0) return null
  return Math.floor(value)
}

function offerKey(offer: CatalogOffer): string {
  return cartLineKey({ ...offer, priceKopecks: offer.retailPriceKopecks })
}

function buildSearchHref(article: string, brand: string): string {
  const params = new URLSearchParams()
  params.set('article', article)
  if (brand) params.set('brand', brand)
  return `/catalog/search?${params.toString()}`
}

function readFiltersFromLocation(): SearchFilters {
  if (typeof window === 'undefined') return defaultSearchFilters()
  return parseSearchHash(window.location.hash)
}

// ── строка предложения (десктоп-таблица и мобильная карточка — один DOM) ───

function OfferRow({
  offer,
  added,
  id,
  query,
  onNavigate,
  onAdd,
  compared,
  comparisonFull,
  onCompare,
}: {
  offer: CatalogOffer
  added: boolean
  id: string
  query: string
  onNavigate: (to: string) => void
  onAdd: (offer: CatalogOffer) => void
  compared: boolean
  comparisonFull: boolean
  onCompare: (offer: CatalogOffer) => void
}) {
  const badge = deliveryBadge(offer)
  const tone = deliveryTone(offer.deliveryDays)
  return (
    <tr
      className="sres-row"
      id={id}
      tabIndex={-1}
      data-brand={offer.brand}
      data-article={offer.article}
      data-original={offer.isOriginal ? 'true' : 'false'}
      data-state={added ? 'added' : undefined}
    >
      <td className="sres-rail" aria-hidden="true">
        <span className={`sres-rail__bar sres-rail__bar--${tone}`} />
      </td>
      <td className="sres-brand">{offer.brand}</td>
      <td className="sres-article">{offer.article}</td>
      <td className="sres-desc">
        <SiteLink href={`/catalog/part/${encodeURIComponent(offer.brand)}/${encodeURIComponent(offer.article)}`} onNavigate={onNavigate}>{cleanOfferName(offer.name)}</SiteLink>
        <button type="button" className="sres-compare-toggle" aria-pressed={compared}
          aria-label={`${compared ? 'Убрать из сравнения' : 'Сравнить условия'}: ${offer.brand} ${offer.article}, ${formatRubles(offer.retailPriceKopecks)}, ${availabilityNote(offer)}`}
          disabled={!compared && comparisonFull} onClick={() => onCompare(offer)}>
          {compared ? 'В сравнении' : 'Сравнить'}
        </button>
        <small className="sres-kind">{isRequestedArticle(offer, query) ? 'Искомый артикул' : 'Аналог'}</small>
      </td>
      <td className="sres-qty">{offer.quantity} шт</td>
      <td className="sres-dl">
        <span className={`sres-badge sres-badge--${badge.tone}`}>{badge.label}</span>
      </td>
      <td className="sres-price">{formatRubles(offer.retailPriceKopecks)}</td>
      <td className="sres-buy">
        <button
          type="button"
          className="sres-buybtn"
          data-state={added ? 'added' : undefined}
          aria-label={`${offer.quantity < 1 ? 'Нет в наличии' : added ? 'В корзине' : 'Купить'}: ${offer.brand} ${offer.article}, ${formatRubles(offer.retailPriceKopecks)}, ${availabilityNote(offer)}`}
          disabled={offer.quantity < 1}
          aria-disabled={added || offer.quantity < 1 || undefined}
          onClick={() => {
            if (!added && offer.quantity > 0) onAdd(offer)
          }}
        >
          {offer.quantity < 1 ? 'Нет в наличии' : added ? 'В корзине' : 'Купить'}
        </button>
      </td>
    </tr>
  )
}

// ── панель фильтров ────────────────────────────────────────────────────────

function FiltersPanel({
  id,
  open,
  filters,
  offers,
  onApply,
  onReset,
}: {
  id: string
  open: boolean
  filters: SearchFilters
  offers: readonly CatalogOffer[]
  onApply: (next: SearchFilters) => void
  onReset: () => void
}) {
  const facets = useMemo(() => brandFacets(offers), [offers])
  const range = useMemo(() => priceRange(offers), [offers])
  const activeCount = activeFilterCount(filters)
  const knownBrands = new Set(facets.map((facet) => normalizeBrand(facet.brand)))
  const extraSelected = filters.brands.filter((brand) => !knownBrands.has(normalizeBrand(brand)))

  function toggleBrand(brand: string, checked: boolean): void {
    const key = normalizeBrand(brand)
    const nextBrands = checked
      ? filters.brands.some((item) => normalizeBrand(item) === key)
        ? filters.brands
        : [...filters.brands, brand]
      : filters.brands.filter((item) => normalizeBrand(item) !== key)
    onApply({ ...filters, brands: nextBrands })
  }

  return (
    <aside
      className="sres-filters"
      id={id}
      data-open={open ? 'true' : 'false'}
      aria-label="Фильтры выдачи"
    >
      <div className="sres-filters__head">
        <span className="sres-filters__title">Фильтры</span>
        <button
          type="button"
          className="sres-reset"
          onClick={onReset}
          disabled={activeCount === 0}
        >
          Сбросить всё
        </button>
      </div>

      <fieldset className="sres-fgroup">
        <legend className="sres-flegend">
          Бренд
          {filters.brands.length > 0 ? <span className="sres-fcount">{filters.brands.length}</span> : null}
        </legend>
        <div className="sres-fbody">
          <div className="sres-chips">
            <button
              type="button"
              className="sres-chip"
              aria-pressed={filters.brands.length === 0}
              onClick={() => onApply({ ...filters, brands: [] })}
            >
              Все бренды
            </button>
          </div>
          <div className="sres-checklist" role="group" aria-label="Бренды">
            {extraSelected.map((brand) => (
              <label className="sres-check" key={brand}>
                <input
                  type="checkbox"
                  checked
                  onChange={(event) => toggleBrand(brand, event.target.checked)}
                />
                <span className="sres-check__name">{brand}</span>
              </label>
            ))}
            {facets.map((facet) => (
              <label className="sres-check" key={facet.brand}>
                <input
                  type="checkbox"
                checked={filters.brands.some((item) => normalizeBrand(item) === normalizeBrand(facet.brand))}
                  onChange={(event) => toggleBrand(facet.brand, event.target.checked)}
                />
                <span className="sres-check__name">{facet.brand}</span>
                <span className="sres-check__price">{facet.minPriceKopecks === null ? 'нет остатка' : `от ${formatRubles(facet.minPriceKopecks)}`}</span>
              </label>
            ))}
          </div>
        </div>
      </fieldset>

      <fieldset className="sres-fgroup">
        <legend className="sres-flegend">Срок</legend>
        <div className="sres-chips" role="group" aria-label="Срок поставки">
          {DEADLINE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`sres-chip${option.value === 'stock' ? ' sres-chip--stock' : ''}`}
              aria-pressed={filters.deadline === option.value}
              onClick={() => onApply({ ...filters, deadline: option.value as DeadlineFilter })}
            >
              {option.label}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="sres-fgroup">
        <legend className="sres-flegend">Наличие</legend>
        <div className="sres-fbody">
          <div className="sres-range">
            <span className="sres-range__cap">не меньше</span>
            <span className="sres-range__box">
              <input
                className="sres-input sres-input--num"
                type="number"
                min={0}
                max={9999}
                step={1}
                inputMode="numeric"
                placeholder="0"
                aria-label="Минимальное наличие, шт"
                value={filters.availability ?? ''}
                onChange={(event) => {
                  const parsed = parseNonNegativeInt(event.target.value)
                  onApply({ ...filters, availability: parsed !== null && parsed > 0 ? parsed : null })
                }}
              />
              <span className="sres-range__unit">шт</span>
            </span>
          </div>
        </div>
      </fieldset>

      <fieldset className="sres-fgroup">
        <legend className="sres-flegend">Цена</legend>
        <div className="sres-fbody">
          <div className="sres-range">
            <input
              className="sres-input sres-input--num"
              type="number"
              min={0}
              step={10}
              inputMode="numeric"
              placeholder="от"
              aria-label="Цена от, ₽"
              value={filters.priceMin ?? ''}
              onChange={(event) =>
                onApply({ ...filters, priceMin: parseNonNegativeInt(event.target.value) })
              }
            />
            <i aria-hidden="true">—</i>
            <input
              className="sres-input sres-input--num"
              type="number"
              min={0}
              step={10}
              inputMode="numeric"
              placeholder="до"
              aria-label="Цена до, ₽"
              value={filters.priceMax ?? ''}
              onChange={(event) =>
                onApply({ ...filters, priceMax: parseNonNegativeInt(event.target.value) })
              }
            />
          </div>
          {range ? (
            <p className="sres-range__hint">
              в выдаче {formatRubles(range.minKopecks)} – {formatRubles(range.maxKopecks)}
            </p>
          ) : null}
        </div>
      </fieldset>

      <fieldset className="sres-fgroup">
        <legend className="sres-flegend">Тип предложения</legend>
        <div className="sres-chips" role="group" aria-label="Тип предложения">
          {KIND_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className="sres-chip"
              aria-pressed={filters.kind === option.value}
              onClick={() => onApply({ ...filters, kind: option.value as KindFilter })}
            >
              {option.label}
            </button>
          ))}
        </div>
      </fieldset>

      <details className="sres-details">
        <summary className="sres-details__summary">Сроки поставки</summary>
        <ul className="sres-legend">
          {DELIVERY_LEGEND.map((item) => (
            <li key={item.tone}>
              <i className={`sres-rail__bar sres-rail__bar--${item.tone}`} aria-hidden="true" />
              <span>{item.label}</span>
            </li>
          ))}
        </ul>
      </details>
    </aside>
  )
}

// ── результат поиска ───────────────────────────────────────────────────────

export interface CatalogResultViewProps {
  result: CatalogResult
  article: string
  brand: string
  onNavigate: (to: string) => void
  onAddToCart: (item: CartItem) => boolean | void
}

/**
 * Выдача по артикулу: заголовок, сводные карточки, фильтры и плотный лист
 * предложений (таблица на десктопе, карточки на ширине ≤1180px).
 */
export function CatalogResultView({
  result,
  article,
  brand,
  onNavigate,
  onAddToCart,
}: CatalogResultViewProps) {
  const offers = result.offers
  const total = offers.length
  const [filters, setFilters] = useState<SearchFilters>(readFiltersFromLocation)
  const [limit, setLimit] = useState(SEARCH_PAGE_SIZE)
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set<string>())
  const [filtersOpen, setFiltersOpen] = useState(false)
  const scope = JSON.stringify([normalizeArticle(article), normalizeBrand(brand)])
  const [compareKeys, setCompareKeys] = useState<string[]>(() =>
    typeof window === 'undefined' ? [] : readVisibleComparison(window.history.state, scope))
  const comparisonOffers = useMemo(() => {
    const byKey = new Map(offers.map(o => [comparisonKey(o), o] as const))
    return compareKeys.flatMap(key => { const row = byKey.get(key); return row ? [row] : [] })
  }, [offers, compareKeys])
  function updateComparison(keys: string[]): void {
    setCompareKeys(keys)
    try {
      window.history.replaceState({ ...window.history.state, pulseCompareScope: scope, pulseCompare: keys }, '')
    } catch { /* memory-only in browsers where History is unavailable */ }
  }
  function toggleComparison(offer: CatalogOffer): void {
    const key = comparisonKey(offer)
    const current = comparisonOffers.map(comparisonKey)
    if (current.includes(key)) updateComparison(current.filter(k => k !== key))
    else if (current.length < 2) updateComparison([...current, key])
  }
  const [now] = useState(() => new Date())
  const filtersId = 'sres-filters'
  const titleId = 'sres-title'
  const lastHashRef = useRef<string | null>(null)

  // Любое изменение фильтров/сортировки сбрасывает лимит показа на 30.
  useEffect(() => {
    setLimit(SEARCH_PAGE_SIZE)
  }, [filters])

  // Нативный hashchange (правка адреса, «назад»): читаем фильтры из адреса.
  useEffect(() => {
    function onHashChange(): void {
      const hash = window.location.hash
      if (hash === lastHashRef.current) return
      lastHashRef.current = hash
      setFilters(parseSearchHash(hash))
      setLimit(SEARCH_PAGE_SIZE)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  function applyFilters(next: SearchFilters): void {
    setFilters(next)
    setLimit(SEARCH_PAGE_SIZE)
    if (typeof window === 'undefined') return
    try {
      const hash = searchFiltersToHash(next)
      lastHashRef.current = hash
      const url = `${window.location.pathname}${window.location.search}${hash}`
      window.history.replaceState(window.history.state, '', url)
    } catch {
      // history API недоступна — фильтры продолжат работать в памяти
    }
  }

  function resetFilters(): void {
    applyFilters(defaultSearchFilters())
  }

  const visible = useMemo(
    () => buildVisibleSections(offers, filters, limit),
    [offers, filters, limit],
  )

  const activeCount = activeFilterCount(filters)
  const filtered = hasActiveFilters(filters)
  const matches = useMemo(() => filterOffers(offers, filters), [offers, filters])
  const bestPrice = useMemo(() => bestPriceOffer(matches), [matches])
  const bestDelivery = useMemo(() => bestDeliveryOffer(matches), [matches])
  const offerIds = useMemo(() => new Map(offers.map((offer, i) => [offer, `sres-offer-${i}`])), [offers])
  const [jump, setJump] = useState<CatalogOffer | null>(null)
  function reveal(offer: CatalogOffer): void {
    const index = sortOffers(matches, filters.sort).indexOf(offer)
    if (index < 0) return
    setLimit(current => Math.max(current, Math.ceil((index + 1) / SEARCH_PAGE_SIZE) * SEARCH_PAGE_SIZE))
    setJump(offer)
  }
  useEffect(() => {
    if (!jump) return
    const row = document.getElementById(offerIds.get(jump) ?? '')
    row?.focus({ preventScroll: true })
    row?.scrollIntoView?.({ block: 'center', behavior: 'instant' })
    setJump(null)
  }, [jump, offerIds])
  const brandCount = useMemo(() => uniqueBrandCount(offers), [offers])
  /**
   * Одно название для подзаголовка: сначала предложение с запрошенным артикулом,
   * иначе самое дешёвое. Склейка названий разных поставщиков читается как мусор.
   */
  const subtitle = useMemo(() => {
    const wanted = normalizeArticle(article)
    const exact = offers.find((offer) => normalizeArticle(offer.article) === wanted && offer.name)
    const source = exact ?? bestPriceOffer(offers) ?? offers.find((offer) => offer.name)
    const name = source?.name ? cleanOfferName(source.name) : ''
    return name.length > 120 ? `${name.slice(0, 117).trimEnd()}…` : name
  }, [offers, article])

  const updatedLabel = formatUpdatedTime(result.fetchedAt, now)
  const bestDeliveryLabel = bestDelivery
    ? bestDelivery.quantity > 0 && bestDelivery.deliveryDays === 0
      ? 'сегодня'
      : `${bestDelivery.deliveryDays} дн`
    : ''
  const hintText = `${filtered ? 'Подходящие предложения' : result.partial ? 'Полученные предложения' : 'Все предложения'} · показано ${visible.shown} из ${visible.matched}`
  const remaining = Math.max(0, visible.matched - visible.shown)
  const moreLabel =
    remaining > 0
      ? `Показать ещё ${Math.min(SEARCH_PAGE_SIZE, remaining)}`
      : result.partial ? 'Все полученные предложения показаны' : 'Все предложения показаны'

  function addToCart(offer: CatalogOffer): void {
    const key = offerKey(offer)
    if (added.has(key)) return
    const accepted = onAddToCart(cartItemForOffer(offer))
    if (accepted === false) return
    setAdded((current) => {
      const next = new Set(current)
      next.add(key)
      return next
    })
  }

  const head = (
    <section className="sres-head" aria-labelledby={titleId}>
      <div>
        <h1 className="sres-head__title" id={titleId}>
          {brand ? (
            <>
              <span className="sres-head__brand">{brand}</span>{' '}
            </>
          ) : null}
          <span className="sres-head__num">{article}</span>
        </h1>
        <p className="sres-head__sub">
          {total > 0 && subtitle.length > 0 ? subtitle : 'По этому артикулу предложений не найдено'}
        </p>
      </div>
      <div className="sres-head__meta">
        <span>
          <b>{total}</b> {pluralRu(total, 'предложение', 'предложения', 'предложений')}
        </span>
        {total > 0 ? (
          <>
            <span>
              <b>{brandCount}</b> {pluralRu(brandCount, 'бренд', 'бренда', 'брендов')}
            </span>
            <span>
              лучший срок — <b>{bestDeliveryLabel || 'нет предложения'}</b>
            </span>
          </>
        ) : null}
        <span>обновлено {updatedLabel}</span>
        {result.partial ? <span className="sres-head__partial">Выдача неполная. Ниже только полученные предложения.</span> : null}
      </div>
    </section>
  )

  // API вернул пустой offers: честный фолбэк на подбор по VIN / менеджера.
  if (total === 0) {
    return (
      <div className="sres-result">
        {head}
        <section className="sres-vin" aria-labelledby="sres-vin-title">
          <h2 id="sres-vin-title">{result.partial ? 'Пока нет подтверждённых предложений' : 'По артикулу ничего не нашли'}</h2>
          <p>
            По запросу {brand ? `${brand} ` : ''}
            {article} {result.partial ? 'часть результатов не получена.' : 'среди доступных поставщиков предложений нет.'} Пришлите VIN или фото СТС — подберём деталь по
            каталогу и уточним применимость. Можно также позвонить менеджеру: {PHONE_LABEL}.
          </p>
          <div className="sres-vin__row">
            <SiteLink href="/vehicle" onNavigate={onNavigate} className="sres-btn sres-btn--dark">
              Подобрать по VIN или фото СТС
            </SiteLink>
            <a className="sres-btn sres-btn--quiet" href={PHONE_HREF}>
              Позвонить менеджеру {PHONE_LABEL}
            </a>
          </div>
        </section>
      </div>
    )
  }

  return (
    <div className="sres-result">
      {head}

      <div className="sres-best" aria-label="Лучшие предложения">
        {(bestPrice && bestDelivery === bestPrice
          ? [['combined', 'Лучшая цена и срок поставки', bestPrice]] as const
          : [['price', 'Лучшая цена', bestPrice], ['delivery', 'Лучший срок поставки', bestDelivery]] as const).map(
          ([key, label, offer]) => offer ? (
            <button key={key} type="button" className="sres-best__card" data-best={key} onClick={() => reveal(offer)}>
              <span className="sres-best__k">{label} <span aria-hidden="true">↓</span></span>
              <span className="sres-best__row"><strong className="sres-best__price">{formatRubles(offer.retailPriceKopecks)}</strong> <span className={`sres-badge sres-badge--${deliveryBadge(offer).tone}`}>{deliveryBadge(offer).label}</span></span>
              <span className="sres-best__note">{offer.brand} · {offer.article}</span>
            </button>
          ) : null
        )}
      </div>

      {comparisonOffers.length > 0 ? (
        <section className="sres-comparison" aria-label="Сравнение условий">
          <header><h2>Сравнение условий</h2><button type="button" className="sres-compare-clear"
            onClick={() => {
              const target = document.querySelector<HTMLButtonElement>('.sres-compare-toggle[aria-pressed="true"]')
                ?? document.querySelector<HTMLInputElement>('.sres-input--article')
              updateComparison([])
              target?.focus({ preventScroll: true })
            }}>Очистить сравнение</button></header>
          <ul>{comparisonOffers.map(offer => (
            <li key={comparisonKey(offer)}><strong>{offer.brand} · {offer.article}</strong>
              <span>{cleanOfferName(offer.name)}</span>
              <span>{formatRubles(offer.retailPriceKopecks)} · {offer.quantity} шт · {deliveryBadge(offer).label}</span></li>
          ))}</ul>
          {comparisonOffers.length === 1 ? <p>Можно добавить ещё одно предложение.</p> : null}
        </section>
      ) : null}
      <button
        type="button"
        className="sres-filters-toggle"
        aria-expanded={filtersOpen}
        aria-controls={filtersId}
        onClick={() => setFiltersOpen((open) => !open)}
      >
        <span>Фильтры</span>
        {activeCount > 0 ? (
          <span className="sres-filters-toggle__badge" aria-label={`Активных фильтров: ${activeCount}`}>
            {activeCount}
          </span>
        ) : null}
        <span className="sres-filters-toggle__hint">бренд · срок · цена · наличие</span>
        <span className="sres-filters-toggle__chevron" aria-hidden="true">
          ▾
        </span>
      </button>

      <div className="sres-layout">
        <FiltersPanel
          id={filtersId}
          open={filtersOpen}
          filters={filters}
          offers={offers}
          onApply={applyFilters}
          onReset={resetFilters}
        />

        <section className="sres-results" aria-label="Предложения">
          <div className="sres-toolbar">
            <p className="sres-toolbar__hint" role="status" aria-live="polite">
              {hintText}
            </p>
            <label className="sres-sortsel" htmlFor="sres-sort">
              Сортировка
              <select
                id="sres-sort"
                value={filters.sort}
                onChange={(event) =>
                  applyFilters({ ...filters, sort: event.target.value as SortKey })
                }
              >
                {SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {visible.matched === 0 ? (
            <div className="sres-empty">
              <h2>Под фильтры ничего не подошло</h2>
              <p>
                Снимите часть условий или сбросьте фильтры — в выдаче {total}{' '}
                {pluralRu(total, 'предложение', 'предложения', 'предложений')} по этому номеру.
              </p>
              <button type="button" className="sres-btn sres-btn--dark" onClick={resetFilters}>
                Сбросить фильтры
              </button>
            </div>
          ) : (
            <div className="sres-tablewrap">
              <table className="sres-table">
                <caption className="sres-sr">
                  Предложения поставщиков: {[brand, article].filter(Boolean).join(' ')}
                </caption>
                <colgroup>
                  <col className="sres-col-rail" />
                  <col className="sres-col-brand" />
                  <col className="sres-col-article" />
                  <col className="sres-col-desc" />
                  <col className="sres-col-qty" />
                  <col className="sres-col-dl" />
                  <col className="sres-col-price" />
                  <col className="sres-col-buy" />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col" className="sres-th--rail">
                      <span className="sres-sr">Срок поставки</span>
                    </th>
                    <th
                      scope="col"
                      aria-sort={filters.sort === 'brand-asc' ? 'ascending' : 'none'}
                    >
                      <button
                        type="button"
                        className="sres-sortbtn"
                        onClick={() => applyFilters({ ...filters, sort: 'brand-asc' })}
                      >
                        Бренд
                        <span className="sres-sortbtn__mark" aria-hidden="true">
                          {filters.sort === 'brand-asc' ? '↑' : ''}
                        </span>
                      </button>
                    </th>
                    <th scope="col">Артикул</th>
                    <th scope="col">Описание</th>
                    <th scope="col" className="sres-th--num">
                      Наличие
                    </th>
                    <th
                      scope="col"
                      aria-sort={filters.sort === 'deadline-asc' ? 'ascending' : 'none'}
                    >
                      <button
                        type="button"
                        className="sres-sortbtn"
                        onClick={() => applyFilters({ ...filters, sort: 'deadline-asc' })}
                      >
                        Срок
                        <span className="sres-sortbtn__mark" aria-hidden="true">
                          {filters.sort === 'deadline-asc' ? '↑' : ''}
                        </span>
                      </button>
                    </th>
                    <th
                      scope="col"
                      className="sres-th--num"
                      aria-sort={
                        filters.sort === 'price-asc'
                          ? 'ascending'
                          : filters.sort === 'price-desc'
                            ? 'descending'
                            : 'none'
                      }
                    >
                      <button
                        type="button"
                        className="sres-sortbtn"
                        onClick={() =>
                          applyFilters({
                            ...filters,
                            sort: filters.sort === 'price-asc' ? 'price-desc' : 'price-asc',
                          })
                        }
                      >
                        Цена
                        <span className="sres-sortbtn__mark" aria-hidden="true">
                          {filters.sort === 'price-asc'
                            ? '↑'
                            : filters.sort === 'price-desc'
                              ? '↓'
                              : ''}
                        </span>
                      </button>
                    </th>
                    <th scope="col" className="sres-th--buy">
                      Заказ
                    </th>
                  </tr>
                </thead>
                {visible.sections.map((section) => (
                  <tbody key={section.meta.key} data-section={section.meta.key}>
                    <tr className="sres-section-row">
                      <td className="sres-section-cell" colSpan={8}>
                        <div className="sres-section">
                          <h2 className="sres-section__title">{section.meta.title}</h2>
                          <span className="sres-section__count">{section.items.length}</span>
                          <span className="sres-section__rule" aria-hidden="true" />
                          <span className="sres-section__tag">{section.meta.tag}</span>
                        </div>
                      </td>
                    </tr>
                    {section.items.map((offer) => {
                      const key = offerKey(offer)
                      return (
                        <OfferRow
                          key={`${offerIds.get(offer)}|${key}|${offer.deliveryDays}|${offer.retailPriceKopecks}|${offer.quantity}|${offer.isOriginal ? 'o' : 'a'}|${offer.name}`}
                          id={offerIds.get(offer)!}
                          query={article}
                          onNavigate={onNavigate}
                          offer={offer}
                          added={added.has(key)}
                          onAdd={addToCart}
                          compared={comparisonOffers.some(o => comparisonKey(o) === comparisonKey(offer))}
                          comparisonFull={comparisonOffers.length >= 2}
                          onCompare={toggleComparison}
                        />
                      )
                    })}
                  </tbody>
                ))}
              </table>
              <div className="sres-more">
                <button
                  type="button"
                  className="sres-more__btn"
                  disabled={remaining === 0}
                  onClick={() => setLimit((current) => current + SEARCH_PAGE_SIZE)}
                >
                  {moreLabel}
                </button>
                <span className="sres-more__stat">
                  Показано {visible.shown} из {visible.matched} · показываем по {SEARCH_PAGE_SIZE}
                </span>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

// ── страница поиска ────────────────────────────────────────────────────────

export function CatalogSearchPage({
  article,
  brand,
  onNavigate,
  onAddToCart,
}: {
  article: string
  brand: string
  onNavigate: (to: string) => void
  onAddToCart: (item: CartItem) => boolean | void
}) {
  const queryArticle = article.trim()
  const queryBrand = brand.trim()
  const [result, setResult] = useState<CatalogResult | null>(null)
  const [loading, setLoading] = useState(queryArticle.length > 0)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [history, setHistory] = useState<SearchHistoryEntry[]>(() => readSearchHistory())

  useEffect(() => {
    setHistory(readSearchHistory())
  }, [])

  useEffect(() => {
    if (queryArticle.length === 0) {
      setResult(null)
      setLoading(false)
      setError(null)
      return
    }
    let active = true
    setLoading(true)
    setError(null)
    searchCatalog(queryArticle, queryBrand || undefined)
      .then((value) => {
        if (!active) return
        setResult(value)
        setHistory(rememberSearch({ article: queryArticle, brand: queryBrand }))
      })
      .catch((err: unknown) => {
        if (!active) return
        setResult(null)
        setError(describeSiteError(err))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [queryArticle, queryBrand, reload])

  function runSearch(nextArticle: string, nextBrand: string): void {
    const code = nextArticle.trim()
    const nextBrandValue = nextBrand.trim()
    if (!code) return
    if (code === queryArticle && nextBrandValue === queryBrand) {
      setReload((value) => value + 1)
      return
    }
    onNavigate(buildSearchHref(code, nextBrandValue))
  }

  return (
    <div className="sres-page">
      <div className="sres-wrap">
        <section className="sres-search-band" aria-label="Поиск запчастей">
          {queryArticle && <p className="sres-search__heading">Поиск по артикулу</p>}
          <SearchQueryForm
            initialArticle={article}
            initialBrand={brand}
            onSearch={runSearch}
          />
          <SearchHistoryChips
            entries={history}
            onPick={(entry) => runSearch(entry.article, entry.brand)}
          />
        </section>

        {queryArticle.length === 0 ? (
          <section className="sres-hint" aria-labelledby="sres-hint-title">
            <h1 className="sres-hint__title" id="sres-hint-title">
              Поиск по артикулу
            </h1>
            <p>
              Введите артикул или OEM-номер детали в строке поиска — покажем предложения поставщиков с ценой,
              наличием и сроком поставки. Бренд можно выбрать в списке или искать по всем брендам сразу.
            </p>
          </section>
        ) : loading ? (
          <section className="sres-loading" aria-labelledby="sres-loading-title" aria-busy="true">
            <h1 className="sres-loading__title" id="sres-loading-title">
              {queryBrand ? `${queryBrand} ` : ''}
              {queryArticle}
            </h1>
            <p className="sres-loading__label" role="status">
              Ищем предложения…
            </p>
            <div className="sres-skeleton" aria-hidden="true">
              <div className="sres-skeleton__best">
                <span className="sres-skeleton__bar sres-skeleton__bar--best" />
                <span className="sres-skeleton__bar sres-skeleton__bar--best" />
              </div>
              <span className="sres-skeleton__bar sres-skeleton__bar--toolbar" />
              <span className="sres-skeleton__bar" />
              <span className="sres-skeleton__bar" />
              <span className="sres-skeleton__bar" />
              <span className="sres-skeleton__bar" />
              <span className="sres-skeleton__bar sres-skeleton__bar--short" />
            </div>
          </section>
        ) : error ? (
          <section className="sres-error" aria-labelledby="sres-error-title">
            <h1 className="sres-error__title" id="sres-error-title">
              Не удалось загрузить предложения
            </h1>
            <div className="sres-error__body" role="alert">
              <p>{error}</p>
              <button
                type="button"
                className="sres-btn sres-btn--dark"
                onClick={() => setReload((value) => value + 1)}
              >
                Повторить
              </button>
            </div>
          </section>
        ) : result ? (
          <CatalogResultView
            key={`${queryArticle}\u0000${queryBrand}`}
            result={result}
            article={queryArticle}
            brand={queryBrand}
            onNavigate={onNavigate}
            onAddToCart={onAddToCart}
          />
        ) : null}
      </div>
    </div>
  )
}

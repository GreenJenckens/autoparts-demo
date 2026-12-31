import { ChevronDown, ListFilter, RotateCcw, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import {
  DEFAULT_SORT,
  DELIVERY_MAX_OPTIONS,
  KIND_OPTIONS,
  SORT_OPTIONS,
  activeFilterCount,
  deliverySummary,
  formatPriceInput,
  formatPriceRange,
  hasActiveFilters,
  parsePriceInput,
  type OfferKind,
  type QuoteFilters,
  type QuoteSort,
} from './filters'

export interface OfferFiltersProps {
  filters: QuoteFilters
  /** Все бренды из текущего результата (для мультивыбора). */
  brandOptions: readonly string[]
  disabled?: boolean
  onChange: (filters: QuoteFilters) => void
  onReset: () => void
}

interface ActiveChip {
  key: string
  label: string
  onRemove: () => void
}

/**
 * Фильтры проценки. Применяются на сервере и сохраняются в URL (ссылку можно шарить).
 * Изменения сразу уходят в запрос; цена применяется по blur/Enter, чтобы не дёргать API на каждый символ.
 *
 * v2: плоский лист с плотной сеткой полей, чипы бренда и типа — с явным aria-pressed.
 */
export function OfferFilters({ filters, brandOptions, disabled = false, onChange, onReset }: OfferFiltersProps) {
  const [minPriceInput, setMinPriceInput] = useState(formatPriceInput(filters.minPriceKopecks))
  const [maxPriceInput, setMaxPriceInput] = useState(formatPriceInput(filters.maxPriceKopecks))
  const [priceError, setPriceError] = useState<string | null>(null)

  useEffect(() => {
    setMinPriceInput(formatPriceInput(filters.minPriceKopecks))
    setMaxPriceInput(formatPriceInput(filters.maxPriceKopecks))
  }, [filters.minPriceKopecks, filters.maxPriceKopecks])

  const brands = useMemo(
    () => Array.from(new Set([...brandOptions, ...filters.brands])).sort((a, b) => a.localeCompare(b, 'ru')),
    [brandOptions, filters.brands],
  )

  const activeCount = activeFilterCount(filters)

  function toggleBrand(brand: string): void {
    const next = filters.brands.includes(brand)
      ? filters.brands.filter((entry) => entry !== brand)
      : [...filters.brands, brand]
    onChange({ ...filters, brands: next })
  }

  function commitPriceRange(): void {
    const min = parsePriceInput(minPriceInput)
    const max = parsePriceInput(maxPriceInput)

    if (min === null || max === null) {
      setPriceError('Цена — число в рублях, например 1 500 или 1500,50')
      return
    }
    if (min !== undefined && max !== undefined && min > max) {
      setPriceError('Минимум больше максимума')
      return
    }

    setPriceError(null)
    if (min !== filters.minPriceKopecks || max !== filters.maxPriceKopecks) {
      const next: QuoteFilters = { ...filters }
      if (min === undefined) delete next.minPriceKopecks
      else next.minPriceKopecks = min
      if (max === undefined) delete next.maxPriceKopecks
      else next.maxPriceKopecks = max
      onChange(next)
    }
  }

  const activeChips: ActiveChip[] = []
  for (const brand of filters.brands) {
    activeChips.push({ key: `brand:${brand}`, label: brand, onRemove: () => toggleBrand(brand) })
  }
  const delivery = deliverySummary(filters)
  if (delivery) {
    activeChips.push({
      key: 'delivery',
      label: `срок ${delivery}`,
      onRemove: () => {
        const next = { ...filters }
        delete next.minDeliveryDays
        delete next.maxDeliveryDays
        onChange(next)
      },
    })
  }
  const priceRange = formatPriceRange(filters.minPriceKopecks, filters.maxPriceKopecks)
  if (priceRange) {
    activeChips.push({
      key: 'price',
      label: `цена ${priceRange}`,
      onRemove: () => {
        const next = { ...filters }
        delete next.minPriceKopecks
        delete next.maxPriceKopecks
        onChange(next)
      },
    })
  }
  if (filters.inStock) {
    activeChips.push({
      key: 'stock',
      label: 'в наличии',
      onRemove: () => onChange({ ...filters, inStock: false }),
    })
  }
  if (filters.kind) {
    activeChips.push({
      key: 'kind',
      label: filters.kind === 'original' ? 'оригинал' : 'аналог',
      onRemove: () => {
        const next = { ...filters }
        delete next.kind
        onChange(next)
      },
    })
  }
  if (filters.sort !== DEFAULT_SORT) {
    const sortLabel = SORT_OPTIONS.find((option) => option.value === filters.sort)?.label ?? filters.sort
    activeChips.push({
      key: 'sort',
      label: sortLabel,
      onRemove: () => onChange({ ...filters, sort: DEFAULT_SORT }),
    })
  }

  return (
    <section className="src2-sheet src2-filters" aria-labelledby="src2-filters-title">
      <div className="src2-filters__head">
        <div className="src2-filters__title">
          <ListFilter aria-hidden="true" />
          <h2 className="src2-sheet__title" id="src2-filters-title">
            Фильтры
          </h2>
          {activeCount > 0 ? (
            <span className="src2-filtercount" aria-label={`Активно фильтров: ${activeCount}`}>
              {activeCount}
            </span>
          ) : null}
        </div>
        {hasActiveFilters(filters) ? (
          <button
            type="button"
            className="src2-btn src2-btn--ghost src2-btn--sm"
            onClick={onReset}
            disabled={disabled}
          >
            <RotateCcw aria-hidden="true" />
            Сбросить
          </button>
        ) : null}
      </div>

      <p className="src2-sheet__lead">
        Применяются на сервере и сохраняются в ссылке — поиск можно открыть на другом устройстве.
      </p>

      <div className="src2-filters__grid">
        <div className="src2-field">
          <span className="src2-field__label">Бренд</span>
          {brands.length > 0 ? (
            <ul className="src2-brandchips" aria-label="Фильтр по бренду">
              {brands.map((brand) => {
                const selected = filters.brands.includes(brand)
                return (
                  <li key={brand}>
                    <button
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleBrand(brand)}
                      disabled={disabled}
                      title={brand}
                      className="src2-brandchip"
                    >
                      {brand}
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="src2-field__hint">Бренды появятся, когда источники вернут предложения.</p>
          )}
        </div>

        <label className="src2-field">
          <span className="src2-field__label">Срок поставки</span>
          <span className="src2-selectwrap">
            <select
              className="src2-select"
              value={filters.maxDeliveryDays === undefined ? '' : String(filters.maxDeliveryDays)}
              onChange={(event) => {
                const next = { ...filters }
                if (event.target.value === '') delete next.maxDeliveryDays
                else next.maxDeliveryDays = Number(event.target.value)
                onChange(next)
              }}
              disabled={disabled}
            >
              <option value="">Любой</option>
              {DELIVERY_MAX_OPTIONS.map((days) => (
                <option key={days} value={days}>
                  до {days} дн.
                </option>
              ))}
            </select>
            <ChevronDown aria-hidden="true" className="src2-selectwrap__icon" />
          </span>
        </label>

        <label className="src2-field">
          <span className="src2-field__label">Сортировка</span>
          <span className="src2-selectwrap">
            <select
              className="src2-select"
              value={filters.sort}
              onChange={(event) => onChange({ ...filters, sort: event.target.value as QuoteSort })}
              disabled={disabled}
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <ChevronDown aria-hidden="true" className="src2-selectwrap__icon" />
          </span>
        </label>
      </div>

      <div className="src2-filters__grid">
        <div className="src2-field">
          <span className="src2-field__label" id="src2-price-label">
            Цена, ₽
          </span>
          <div className="src2-price-range" role="group" aria-labelledby="src2-price-label">
            <input
              type="text"
              name="minPrice"
              inputMode="decimal"
              placeholder="от"
              className={`src2-input${priceError ? ' src2-input--invalid' : ''}`}
              value={minPriceInput}
              onChange={(event) => setMinPriceInput(event.target.value)}
              onBlur={commitPriceRange}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitPriceRange()
                }
              }}
              disabled={disabled}
              aria-invalid={priceError ? true : undefined}
              aria-label="Минимальная розничная цена, рублей"
            />
            <span aria-hidden="true" className="src2-price-range__sep">
              —
            </span>
            <input
              type="text"
              name="maxPrice"
              inputMode="decimal"
              placeholder="до"
              className={`src2-input${priceError ? ' src2-input--invalid' : ''}`}
              value={maxPriceInput}
              onChange={(event) => setMaxPriceInput(event.target.value)}
              onBlur={commitPriceRange}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitPriceRange()
                }
              }}
              disabled={disabled}
              aria-invalid={priceError ? true : undefined}
              aria-label="Максимальная розничная цена, рублей"
            />
          </div>
          {priceError ? (
            <p role="alert" className="src2-field__error">
              {priceError}
            </p>
          ) : (
            <p className="src2-field__hint">Розничная цена; можно 1 500 или 1500,50</p>
          )}
        </div>

        <div className="src2-field">
          <span className="src2-field__label">Тип</span>
          <div role="group" aria-label="Тип предложения" className="src2-segment">
            {KIND_OPTIONS.map((option) => {
              const active = option.value === 'all' ? filters.kind === undefined : filters.kind === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  disabled={disabled}
                  onClick={() => {
                    const next = { ...filters }
                    if (option.value === 'all') delete next.kind
                    else next.kind = option.value as OfferKind
                    onChange(next)
                  }}
                  className="src2-segment__btn"
                >
                  {option.label}
                </button>
              )
            })}
          </div>
        </div>

        <label className="src2-check src2-filters__instock">
          <input
            type="checkbox"
            name="inStock"
            checked={filters.inStock}
            onChange={(event) => onChange({ ...filters, inStock: event.target.checked })}
            disabled={disabled}
          />
          <span>
            Только в наличии
            <span className="src2-check__hint">Количество больше нуля</span>
          </span>
        </label>
      </div>

      {activeChips.length > 0 ? (
        <ul className="src2-activefilters" aria-label="Активные фильтры">
          {activeChips.map((chip) => (
            <li key={chip.key}>
              <button
                type="button"
                onClick={chip.onRemove}
                disabled={disabled}
                aria-label={`Убрать фильтр: ${chip.label}`}
                className="src2-chipbtn"
              >
                <span>{chip.label}</span>
                <X aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

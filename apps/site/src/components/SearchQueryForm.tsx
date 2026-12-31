import { useEffect, useId, useRef, useState, type FormEvent } from 'react'

import { pluralRu } from '../lib/search-model'
import { getCatalogBrands, type CatalogBrandSuggestion } from '../lib/site-api'

/** Задержка подсказок брендов после ввода артикула. */
export const SEARCH_SUGGEST_DEBOUNCE_MS = 400
/** Минимальная длина артикула для запроса подсказок. */
export const SEARCH_SUGGEST_MIN_LENGTH = 2

export interface SearchQueryFormProps {
  initialArticle?: string
  initialBrand?: string
  onSearch: (article: string, brand: string) => void
  submitLabel?: string
  /** Автофокус на поле артикула (стартовая страница поиска). */
  autoFocus?: boolean
}

/**
 * Строка поиска запчастей: артикул + бренд (с подсказками из публичного API).
 * Подсказки брендов запрашиваются с задержкой ~400 мс; их ошибки не мешают поиску.
 */
export function SearchQueryForm({
  initialArticle = '',
  initialBrand = '',
  onSearch,
  submitLabel = 'Найти',
  autoFocus = false,
}: SearchQueryFormProps) {
  const baseId = useId()
  const articleId = `${baseId}-article`
  const brandId = `${baseId}-brand`
  const errorId = `${baseId}-error`
  const inputRef = useRef<HTMLInputElement>(null)

  const [article, setArticle] = useState(initialArticle)
  const [brand, setBrand] = useState(initialBrand)
  const [suggestions, setSuggestions] = useState<CatalogBrandSuggestion[]>([])
  const [suggestLoading, setSuggestLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Переход по новому запросу (URL → props) обновляет поля формы.
  useEffect(() => {
    setArticle(initialArticle)
    setBrand(initialBrand)
    setError(null)
  }, [initialArticle, initialBrand])

  useEffect(() => {
    const code = article.trim()
    if (code.length < SEARCH_SUGGEST_MIN_LENGTH) {
      setSuggestions([])
      setSuggestLoading(false)
      return
    }
    const controller = new AbortController()
    setSuggestLoading(true)
    const timer = setTimeout(() => {
      getCatalogBrands(code, { signal: controller.signal })
        .then((items) => {
          if (controller.signal.aborted) return
          setSuggestions(items)
          setSuggestLoading(false)
        })
        .catch(() => {
          // Ошибку подсказок глотаем молча: поиск работает и без них.
          if (!controller.signal.aborted) setSuggestLoading(false)
        })
    }, SEARCH_SUGGEST_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [article])

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const code = article.trim()
    if (code.length === 0) {
      setError('Введите артикул или код детали.')
      inputRef.current?.focus()
      return
    }
    setError(null)
    onSearch(code, brand.trim())
  }

  const hasSelectedBrand = brand !== '' && !suggestions.some((item) => item.brand === brand)

  return (
    <form
      className="sres-search"
      onSubmit={handleSubmit}
      role="search"
      aria-label="Поиск запчастей по артикулу"
      noValidate
    >
      <div className="sres-search__row">
        <div className="sres-field sres-field--article">
          <label htmlFor={articleId}>Артикул или код детали</label>
          <input
            ref={inputRef}
            id={articleId}
            className="sres-input sres-input--article"
            type="text"
            name="article"
            value={article}
            onChange={(event) => {
              setArticle(event.target.value)
              if (error) setError(null)
            }}
            placeholder="Например, 4851080494"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            enterKeyHint="search"
            autoFocus={autoFocus}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
          />
        </div>
        <div className="sres-field sres-field--brand">
          <label htmlFor={brandId}>Бренд</label>
          <select
            id={brandId}
            className="sres-select"
            name="brand"
            value={brand}
            onChange={(event) => setBrand(event.target.value)}
            aria-busy={suggestLoading || undefined}
          >
            <option value="">Все бренды</option>
            {hasSelectedBrand ? <option value={brand}>{brand}</option> : null}
            {suggestions.map((item) => (
              <option key={item.brand} value={item.brand}>
                {`${item.brand} · ${item.count} ${pluralRu(item.count, 'предложение', 'предложения', 'предложений')}`}
              </option>
            ))}
          </select>
        </div>
        <button className="sres-btn sres-btn--dark sres-search__submit" type="submit">
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" />
          </svg>
          {submitLabel}
        </button>
      </div>
      {error ? (
        <p className="sres-search__error" id={errorId} role="alert">
          {error}
        </p>
      ) : null}
      <p className="sres-search__note">
        Поиск точный: по паре «бренд + номер». Без бренда ищем номер у всех производителей.
      </p>
    </form>
  )
}

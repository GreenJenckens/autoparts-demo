import { CircleAlert, LoaderCircle, PackageSearch, Search } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'

/** Значения формы поиска; совпадают с URL-параметрами `article`/`brand`/`exact`. */
export interface SearchFormValues {
  article: string
  brand: string
  exactOnly: boolean
}

export interface SearchFormProps {
  initial: SearchFormValues
  pending: boolean
  /** Ошибка последнего поиска (API/сеть), показывается под формой. */
  errorMessage?: string | null
  onSearch: (values: SearchFormValues) => void
  /** Подсказки брендов: из прошлой выдачи и типовые. */
  brandSuggestions?: readonly string[]
  /** Загрузить бренды по артикулу (подсказка до поиска). */
  loadBrands?: (article: string) => Promise<string[]>
}

/**
 * Форма поиска проценки: артикул (обязателен), бренд (необязателен),
 * «только точный артикул». Enter отправляет форму; состояние кнопки честное.
 *
 * v2: компактная поисковая полоса-лист — артикул, бренд и кнопка в один ряд
 * на десктопе, подсказки брендов и ошибки раскрываются под полями.
 */
export function SearchForm({ initial, pending, errorMessage, onSearch, brandSuggestions = [], loadBrands }: SearchFormProps) {
  const [article, setArticle] = useState(initial.article)
  const [brand, setBrand] = useState(initial.brand)
  const [exactOnly, setExactOnly] = useState(initial.exactOnly)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [brandError, setBrandError] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<string[]>([])

  // Переход из истории/ссылки обновляет поля формы.
  useEffect(() => {
    setArticle(initial.article)
    setBrand(initial.brand)
    setExactOnly(initial.exactOnly)
  }, [initial.article, initial.brand, initial.exactOnly])

  useEffect(() => {
    const value = article.trim()
    if (loadBrands === undefined || value.length < 3) {
      setSuggestions([])
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      loadBrands(value)
        .then((items) => { if (!cancelled) setSuggestions(items) })
        .catch(() => { if (!cancelled) setSuggestions([]) })
    }, 600)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [article, loadBrands])

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const trimmedArticle = article.trim()
    const trimmedBrand = brand.trim()
    if (trimmedArticle.length === 0) {
      setFieldError('Укажите артикул — без него поиск по поставщикам невозможен')
      return
    }
    if (trimmedBrand.length === 0) {
      setBrandError('Сначала выберите бренд: многие поставщики ищут только в паре артикул + бренд')
      return
    }
    setFieldError(null)
    setBrandError(null)
    onSearch({ article: trimmedArticle, brand: trimmedBrand, exactOnly })
  }

  return (
    <section className="src2-sheet src2-search" aria-labelledby="src2-search-title">
      <div className="src2-search__head">
        <h2 className="src2-search__title" id="src2-search-title">
          <PackageSearch aria-hidden="true" />
          Поиск по артикулу
        </h2>
        <p className="src2-search__lead">
          Один запрос — все источники. Каждый отвечает отдельно: недоступный источник не скрывает готовые предложения.
        </p>
      </div>

      <form
        className="src2-search__form"
        onSubmit={handleSubmit}
        noValidate
        role="search"
        aria-label="Поиск предложений поставщиков"
      >
        <datalist id="procenka-brand-suggestions">
          {brandSuggestions.map((item) => <option key={item} value={item} />)}
        </datalist>

        <div className="src2-search__row">
          <div className="src2-field">
            <label className="src2-field__label" htmlFor="procenka-article">
              Артикул
              <span className="src2-field__req" aria-hidden="true">*</span>
              <span className="src2-sr-only">обязательно для заполнения</span>
            </label>
            <div className="src2-searchbox">
              <Search aria-hidden="true" />
              <input
                id="procenka-article"
                name="article"
                type="text"
                className={`src2-input src2-input--mono${fieldError ? ' src2-input--invalid' : ''}`}
                value={article}
                onChange={(event) => {
                  setArticle(event.target.value)
                  if (fieldError) setFieldError(null)
                }}
                placeholder="Например, 04465-33450"
                autoComplete="off"
                autoFocus
                disabled={pending}
                aria-invalid={fieldError ? true : undefined}
                aria-describedby={fieldError ? 'procenka-article-error' : 'procenka-article-hint'}
              />
            </div>
            {fieldError ? (
              <p id="procenka-article-error" role="alert" className="src2-field__error">
                {fieldError}
              </p>
            ) : (
              <p id="procenka-article-hint" className="src2-field__hint">
                Enter — найти по всем источникам.
              </p>
            )}
          </div>

          <div className="src2-field">
            <label className="src2-field__label" htmlFor="procenka-brand">
              Бренд
              <span className="src2-field__req" aria-hidden="true">*</span>
              <span className="src2-sr-only">обязательно для заполнения</span>
            </label>
            <input
              id="procenka-brand"
              name="brand"
              type="text"
              className={`src2-input${brandError ? ' src2-input--invalid' : ''}`}
              value={brand}
              onChange={(event) => {
                setBrand(event.target.value)
                if (brandError) setBrandError(null)
              }}
              list="procenka-brand-suggestions"
              placeholder="Например, BOSCH"
              autoComplete="off"
              disabled={pending}
              aria-invalid={brandError ? true : undefined}
              aria-describedby={brandError ? 'procenka-brand-error' : 'procenka-brand-hint'}
            />
            {brandError ? (
              <p id="procenka-brand-error" role="alert" className="src2-field__error">
                {brandError}
              </p>
            ) : (
              <p id="procenka-brand-hint" className="src2-field__hint">
                Обязателен: большинство поставщиков ищут в паре артикул + бренд.
              </p>
            )}
            {suggestions.length > 0 && brand.trim().length === 0 ? (
              <ul className="src2-suggest" aria-label="Подсказки брендов">
                {suggestions.slice(0, 10).map((item) => (
                  <li key={item}>
                    <button
                      type="button"
                      className="src2-suggest__btn"
                      onClick={() => { setBrand(item); setSuggestions([]); setBrandError(null) }}
                    >
                      {item}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          <div className="src2-search__submit">
            <button
              type="submit"
              className="src2-btn src2-btn--primary"
              disabled={pending}
              aria-busy={pending || undefined}
            >
              {pending ? (
                <LoaderCircle aria-hidden="true" className="src2-spin" />
              ) : (
                <Search aria-hidden="true" />
              )}
              {pending ? 'Ищем…' : 'Найти'}
              {pending ? <span className="src2-sr-only">Ищем у поставщиков</span> : null}
            </button>
          </div>
        </div>

        <div className="src2-search__foot">
          <label className="src2-check">
            <input
              type="checkbox"
              name="exactOnly"
              checked={exactOnly}
              onChange={(event) => setExactOnly(event.target.checked)}
              disabled={pending}
            />
            <span>
              Только точный артикул
              <span className="src2-check__hint">Без похожих артикулов и кросс-номеров</span>
            </span>
          </label>
        </div>

        {errorMessage ? (
          <div className="src2-search__error" role="alert">
            <CircleAlert aria-hidden="true" />
            <span>
              <strong>Поиск не выполнен.</strong> {errorMessage}
            </span>
          </div>
        ) : null}
      </form>
    </section>
  )
}

import {
  CircleAlert,
  CircleCheck,
  CircleHelp,
  ExternalLink,
  LoaderCircle,
  RotateCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { useEffect, useState } from 'react'

import { describeApiError } from '../../lib/api'
import { ANALOG_RATING_META, ANALOG_RATING_UNKNOWN, analogRatingView, type AnalogRatingView } from './analog-rating'
import { useQuoteAnalogsQuery } from './queries'

/** FAPI может вернуть тысячи аналогов: рендерим первые N, остальные — по счётчику. */
const ANALOG_RENDER_LIMIT = 200

function RatingIcon({ icon }: { icon: AnalogRatingView['icon'] }) {
  const Icon = icon === 'shield' ? ShieldCheck : icon === 'check' ? CircleCheck : icon === 'alert' ? CircleAlert : CircleHelp
  return <Icon aria-hidden="true" className="size-3.5 shrink-0" />
}

function ratingChipClass(tone: 'success' | 'warning' | 'neutral'): string {
  return tone === 'success' ? 'src2-chip--ok' : tone === 'warning' ? 'src2-chip--warn' : 'src2-chip--neutral'
}

/**
 * Аналоги FAPI. Запрос платный, поэтому только по кнопке.
 * Без ключей сервер честно отвечает `blocked_external` с причиной и missing-полями —
 * UI не придумывает аналоги и не показывает фиктивные цены (FAPI их и не отдаёт).
 */
export function AnalogsPanel({ searchId }: { searchId: string | null }) {
  // FAPI теперь запрашивается автоматически вместе с поиском: панель читает
  // уже оплаченный кэш и не тратит кредит. Кнопка — только для повтора.
  const [requested, setRequested] = useState(true)
  const query = useQuoteAnalogsQuery(searchId, requested)

  // Новый поиск — аналоги уже запрошены сервером.
  useEffect(() => {
    setRequested(true)
  }, [searchId])

  const result = query.data
  const loading = requested && query.isFetching
  const noSearch = searchId === null

  function loadAnalogs(): void {
    if (requested) {
      void query.refetch()
      return
    }
    setRequested(true)
  }

  return (
    <section className="src2-sheet src2-analogs" aria-labelledby="src2-analogs-title">
      <div className="src2-sheet__head">
        <div className="src2-analogs__titlewrap">
          <Sparkles aria-hidden="true" />
          <h2 className="src2-sheet__title" id="src2-analogs-title">
            Аналоги FAPI
          </h2>
        </div>
      </div>
      <p className="src2-sheet__lead">
        Каталог FAPI запрашивается при каждом поиске автоматически и служит основным источником
        достоверных кроссов. Повторный просмотр — из кэша, без кредита. Цены и наличие FAPI не отдаёт.
      </p>

      <div className="src2-analogs__actions">
        <button
          type="button"
          className="src2-btn src2-btn--secondary src2-btn--sm"
          onClick={loadAnalogs}
          disabled={noSearch || loading}
          aria-busy={loading || undefined}
        >
          {loading ? (
            <LoaderCircle aria-hidden="true" className="src2-spin" />
          ) : (
            <Sparkles aria-hidden="true" />
          )}
          {requested ? 'Обновить аналоги' : 'Показать аналоги'}
          {loading ? <span className="src2-sr-only">Запрашиваем аналоги</span> : null}
        </button>
      </div>

      <details className="src2-details">
        <summary>Как читать аналоги</summary>
        <div className="src2-details__body">
          <ul className="src2-legend" aria-label="Легенда рейтинга аналогов">
            {(['manufacturer', 'suitable', 'consultation'] as const).map((level) => {
              const meta = ANALOG_RATING_META[level]
              return (
                <li key={level} className="src2-legend__item">
                  <span className={`src2-chip ${ratingChipClass(meta.tone)}`}>
                    <RatingIcon icon={meta.icon} />
                    {meta.label}
                  </span>
                  <span className="src2-legend__text">{meta.legend}</span>
                </li>
              )
            })}
            <li className="src2-legend__item">
              <span className={`src2-chip ${ratingChipClass(ANALOG_RATING_UNKNOWN.tone)}`}>
                <RatingIcon icon={ANALOG_RATING_UNKNOWN.icon} />
                {ANALOG_RATING_UNKNOWN.label}
              </span>
              <span className="src2-legend__text">{ANALOG_RATING_UNKNOWN.legend}</span>
            </li>
          </ul>
        </div>
      </details>

      {noSearch ? (
        <p className="src2-sheet__lead">Сначала выполните поиск — аналоги строятся по найденному артикулу.</p>
      ) : null}

      <div className="src2-analogs__body">
        {requested && query.isError ? (
          <div className="src2-notice src2-notice--danger" role="alert">
            <span className="src2-notice__icon">
              <CircleAlert aria-hidden="true" />
            </span>
            <div className="src2-notice__body">
              <p className="src2-notice__title">Не удалось получить аналоги</p>
              <p className="src2-notice__text">{describeApiError(query.error)}</p>
              <div className="src2-notice__actions">
                <button
                  type="button"
                  className="src2-btn src2-btn--secondary src2-btn--sm"
                  onClick={() => void query.refetch()}
                >
                  <RotateCw aria-hidden="true" />
                  Повторить
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {loading && !result ? (
          <p className="src2-analogs__loading" role="status">
            <LoaderCircle aria-hidden="true" className="src2-spin" />
            Запрашиваем аналоги…
          </p>
        ) : null}

        {!loading && result?.status === 'ready' ? (
          result.items.length === 0 ? (
            <div className="src2-state src2-state--compact" role="status">
              <p className="src2-state__title">Аналогов не найдено</p>
              <p className="src2-state__text">FAPI не вернул аналогов по этому артикулу.</p>
            </div>
          ) : (
            <>
              <p className="src2-analogs__count">
                Найдено {result.items.length}. FAPI отдаёт только номера и названия — цену и срок уточнит менеджер.
                {result.items.length > ANALOG_RENDER_LIMIT ? ` Показаны первые ${ANALOG_RENDER_LIMIT}.` : ''}
              </p>
              <ul className="src2-analoglist" aria-label="Аналоги FAPI">
                {result.items.slice(0, ANALOG_RENDER_LIMIT).map((item) => {
                  const rating = analogRatingView(item.rating)
                  return (
                    <li key={`${item.brand}:${item.article}`} className="src2-analog">
                      <div className="src2-analog__head">
                        <span className="src2-chip src2-chip--neutral src2-analog__article">{item.article}</span>
                        <span className="src2-analog__brand">{item.brand}</span>
                        <span className={item.isOriginal ? 'src2-chip src2-chip--ink' : 'src2-chip src2-chip--neutral'}>
                          {item.isOriginal ? 'оригинал' : 'аналог'}
                        </span>
                        <span
                          className={`src2-chip ${ratingChipClass(rating.tone)}`}
                          title={rating.detail}
                          aria-label={rating.detail}
                        >
                          <RatingIcon icon={rating.icon} />
                          {rating.label}
                        </span>
                      </div>
                      {item.name ? <p className="src2-analog__name">{item.name}</p> : null}
                    </li>
                  )
                })}
              </ul>
            </>
          )
        ) : null}

        {!loading && result?.status === 'blocked_external' ? (
          <div className="src2-notice src2-notice--warn" role="status">
            <span className="src2-notice__icon">
              <ExternalLink aria-hidden="true" />
            </span>
            <div className="src2-notice__body">
              <p className="src2-notice__title">Аналоги недоступны</p>
              <p className="src2-notice__text">{result.reason}</p>
            </div>
          </div>
        ) : null}

        {!loading && result?.status === 'error' ? (
          <div className="src2-notice src2-notice--danger" role="alert">
            <span className="src2-notice__icon">
              <CircleAlert aria-hidden="true" />
            </span>
            <div className="src2-notice__body">
              <p className="src2-notice__title">Ошибка сервиса аналогов</p>
              <p className="src2-notice__text">{result.error.message}</p>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}

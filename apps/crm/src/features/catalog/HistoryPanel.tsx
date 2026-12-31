import { CircleAlert, History, LoaderCircle, RotateCw } from 'lucide-react'

import { describeApiError } from '../../lib/api'
import type { QuoteHistoryItem } from '../../lib/catalog-api'
import { formatShortDateTime } from '../../lib/format'
import { QUOTE_STATUS_LABELS, QUOTE_STATUS_TONES } from './filters'
import { pluralOffers } from './purchase'

export interface HistoryPanelProps {
  items: readonly QuoteHistoryItem[]
  activeId?: string
  isPending: boolean
  isFetching: boolean
  error: unknown
  onSelect: (item: QuoteHistoryItem) => void
  onRetry: () => void
}

function HistorySkeleton() {
  return (
    <div className="src2-hist-skel" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <div key={index} className="src2-hist-skel__row">
          <span className="src2-skel" style={{ width: '46%', height: 13 }} />
          <span className="src2-skel" style={{ width: '72%', height: 11 }} />
          <span className="src2-skel" style={{ width: '92%', height: 10 }} />
        </div>
      ))}
    </div>
  )
}

function statusChipClass(tone: 'success' | 'warning' | 'danger'): string {
  return tone === 'success' ? 'src2-chip--ok' : tone === 'warning' ? 'src2-chip--warn' : 'src2-chip--danger'
}

/**
 * История поисков: клик открывает сохранённый снимок (и повторяет запрос).
 * Показывает только сохранённые снимки (ничего не досчитывает на клиенте)
 * и честные статусы completed/partial/failed.
 */
export function HistoryPanel({
  items,
  activeId,
  isPending,
  isFetching,
  error,
  onSelect,
  onRetry,
}: HistoryPanelProps) {
  return (
    <section className="src2-sheet src2-history" aria-labelledby="src2-history-title">
      <div className="src2-sheet__head">
        <div className="src2-history__titlewrap">
          <History aria-hidden="true" />
          <h2 className="src2-sheet__title" id="src2-history-title">
            История поисков
          </h2>
        </div>
        {isFetching && !isPending ? (
          <span className="src2-sheet__meta" aria-live="polite">
            обновляем…
          </span>
        ) : null}
      </div>
      <p className="src2-sheet__lead">Новые сверху. Клик — повторить запрос с теми же артикулом и брендом.</p>

      {isPending ? (
        <HistorySkeleton />
      ) : error ? (
        <div className="src2-state src2-state--compact" role="alert">
          <span className="src2-state__icon src2-state__icon--danger">
            <CircleAlert aria-hidden="true" />
          </span>
          <p className="src2-state__title">История недоступна</p>
          <p className="src2-state__text">{describeApiError(error)}</p>
          <div className="src2-state__actions">
            <button type="button" className="src2-btn src2-btn--secondary src2-btn--sm" onClick={onRetry}>
              <RotateCw aria-hidden="true" />
              Повторить
            </button>
          </div>
        </div>
      ) : items.length === 0 ? (
        <div className="src2-state src2-state--compact" role="status">
          <span className="src2-state__icon">
            <History aria-hidden="true" />
          </span>
          <p className="src2-state__title">История пуста</p>
          <p className="src2-state__text">Каждый выполненный поиск сохраняется здесь — повторять ввод не придётся.</p>
        </div>
      ) : (
        <div className="src2-history__scroll">
          <ul className="src2-histlist" aria-label="История поисков">
            {items.map((item) => {
              const tone = QUOTE_STATUS_TONES[item.status]
              const status = { label: QUOTE_STATUS_LABELS[item.status], tone }
              const time = formatShortDateTime(item.createdAt)
              const active = item.id === activeId
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(item)}
                    aria-label={`Повторить поиск: ${item.article}${item.brand ? `, ${item.brand}` : ''}`}
                    aria-current={active ? 'true' : undefined}
                    className={`src2-histitem${active ? ' is-active' : ''}`}
                  >
                    <span className="src2-histitem__top">
                      <span className="src2-histitem__article">{item.article}</span>
                      <span className={`src2-chip ${statusChipClass(status.tone)}`}>{status.label}</span>
                    </span>
                    {item.brand ? (
                      <span className="src2-histitem__brand" title={item.brand}>
                        {item.brand}
                        {item.exactOnly ? ' · точный артикул' : ''}
                      </span>
                    ) : (
                      <span className="src2-histitem__brand">{item.exactOnly ? 'точный артикул' : 'без бренда'}</span>
                    )}
                    <span className="src2-histitem__meta">
                      {time ? <span>{time}</span> : null}
                      {time ? <span aria-hidden="true">·</span> : null}
                      <span>{pluralOffers(item.totalOffers)}</span>
                      <span aria-hidden="true">·</span>
                      <span title="Сколько источников ответило / без доступа / с ошибкой">
                        источники: {item.sourcesReady} / {item.sourcesBlocked} / {item.sourcesError}
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </section>
  )
}

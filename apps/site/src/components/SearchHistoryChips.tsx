import type { SearchHistoryEntry } from '../lib/search-history'

/** Чипы «Последние поиски» для быстрого повтора запроса. */
export function SearchHistoryChips({
  entries,
  onPick,
}: {
  entries: readonly SearchHistoryEntry[]
  onPick: (entry: SearchHistoryEntry) => void
}) {
  if (entries.length === 0) return null
  return (
    <section className="sres-history" aria-labelledby="sres-history-title">
      <h2 className="sres-history__title" id="sres-history-title">
        Последние поиски
      </h2>
      <ul className="sres-history__list">
        {entries.map((entry) => (
          <li key={`${entry.brand}\u0000${entry.article}`}>
            <button
              type="button"
              className="sres-chip sres-chip--history"
              onClick={() => onPick(entry)}
              title={`Повторить поиск: ${entry.article}${entry.brand ? ` · ${entry.brand}` : ''}`}
            >
              {entry.brand ? <span className="sres-chip__brand">{entry.brand}</span> : null}
              {entry.brand ? (
                <span className="sres-chip__dot" aria-hidden="true">
                  ·
                </span>
              ) : null}
              <span className="sres-chip__article">{entry.article}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

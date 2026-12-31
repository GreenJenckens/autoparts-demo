import { Check, ExternalLink, LoaderCircle, Minus, RotateCw, TriangleAlert } from 'lucide-react'

import {
  sourcePreflightView,
  sourceStatusView,
  type SourceChipInput,
  type SourceStatusView,
  type SourceTone,
} from './source-status'

const toneClass: Record<SourceTone, string> = {
  success: 'src2-source--success',
  warning: 'src2-source--warning',
  danger: 'src2-source--danger',
  neutral: 'src2-source--neutral',
}

export interface SourceStatusesProps {
  /** Статусы источников (или чипы-заглушки «запрашиваем»). */
  chips: readonly SourceChipInput[]
  /** До первого поиска источник «настроен», а не «пусто». */
  preflight?: boolean
  /** Сводка: «ответили 5 из 7 · без доступа 2». */
  summary?: string
  onRetry?: () => void
  retrying?: boolean
}

function SourceIcon({ chip, tone }: { chip: SourceChipInput; tone: SourceTone }) {
  if (chip.status === 'loading') return <LoaderCircle aria-hidden="true" className="src2-spin" />
  if (chip.status === 'blocked_external') return <ExternalLink aria-hidden="true" />
  if (chip.status === 'error') return <TriangleAlert aria-hidden="true" />
  if (chip.status === 'ready') {
    return tone === 'success' ? <Check aria-hidden="true" /> : <Minus aria-hidden="true" />
  }
  return <Minus aria-hidden="true" />
}

/**
 * Статусы источников по текущему запросу: готово / пусто / ошибка / нет доступа
 * (с причиной). Готовые источники — компактные чипы в строку, проблемные
 * раскрываются по ширине и показывают причину. Экран не блокируется: готовые
 * предложения видны рядом, пока часть источников недоступна.
 */
export function SourceStatuses({ chips, preflight = false, summary, onRetry, retrying = false }: SourceStatusesProps) {
  const hasProblems = chips.some((chip) => chip.status === 'blocked_external' || chip.status === 'error')

  return (
    <section className="src2-sheet src2-sources-sheet" aria-labelledby="src2-sources-title">
      <div className="src2-sheet__head">
        <h2 className="src2-sheet__title" id="src2-sources-title">
          Источники
        </h2>
        <span className="src2-sheet__meta">{summary ?? 'Статусы поставщиков по текущему запросу.'}</span>
      </div>

      <ul className="src2-sources" aria-label="Статусы источников">
        {chips.map((chip) => {
          const view: SourceStatusView = preflight ? sourcePreflightView(chip) : sourceStatusView(chip)
          const showDetail = Boolean(view.detail) && view.tone !== 'success' && chip.status !== 'loading'
          return (
            <li
              key={chip.supplierId}
              title={view.detail}
              className={`src2-source ${toneClass[view.tone]}`}
            >
              <span className="src2-source__icon">
                <SourceIcon chip={chip} tone={view.tone} />
              </span>
              <span className="src2-source__body">
                <span className="src2-source__top">
                  <span className="src2-source__name" title={chip.title}>
                    {chip.title}
                  </span>
                  <span className="src2-source__status">{view.label}</span>
                  {view.detail && !showDetail ? <span className="src2-sr-only">, {view.detail}</span> : null}
                </span>
                {showDetail ? (
                  <span className="src2-source__detail" title={view.detail}>
                    {view.detail}
                  </span>
                ) : null}
              </span>
            </li>
          )
        })}
      </ul>

      {hasProblems && onRetry ? (
        <div className="src2-sources__foot">
          <button
            type="button"
            className="src2-btn src2-btn--secondary src2-btn--sm"
            onClick={onRetry}
            disabled={retrying}
            aria-busy={retrying || undefined}
          >
            {retrying ? (
              <RotateCw aria-hidden="true" className="src2-spin" />
            ) : (
              <RotateCw aria-hidden="true" />
            )}
            Повторить поиск
          </button>
          <p className="src2-sources__hint">
            Повтор опрашивает все источники заново. Отсутствие ключей — честное состояние, а не сбой интерфейса.
          </p>
        </div>
      ) : null}
    </section>
  )
}

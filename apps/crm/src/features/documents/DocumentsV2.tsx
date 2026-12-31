import { FilePlus2, RefreshCw } from 'lucide-react'
import { useRef, type ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import { handleTabKeyDown } from '../../components/tabs-nav'
import type { PrintDocumentDto, PrintTemplateDto } from '../../lib/documents-api'
import { templateStatusCounts } from '../../lib/documents-model'

import './documents-v2.css'

/** Вкладки экрана «Бумаги»: каталог печатных форм и выпущенные документы. */
export type DocumentsV2Tab = 'catalog' | 'issued'

/** Размер файла в КБ по реальному полю `fileSize`; null — размер не передан. */
export function formatDocumentSize(fileSize: number | null): string | null {
  if (fileSize === null || !Number.isFinite(fileSize) || fileSize <= 0) return null
  return `${Math.max(1, Math.round(fileSize / 1024))} КБ`
}

/** Короткая подпись SHA-256 для плотной таблицы; полный хеш остаётся в title. */
export function shortenSha256(sha: string | null): string | null {
  if (!sha) return null
  if (sha.length <= 14) return sha
  return `${sha.slice(0, 8)}…${sha.slice(-4)}`
}

export function DocumentsV2Hero({
  userName,
  roleLabel,
  canIssue,
  templates,
  isRefreshing,
  onRefresh,
  onIssueForm,
}: {
  userName: string
  roleLabel: string
  canIssue: boolean
  templates: readonly PrintTemplateDto[] | undefined
  isRefreshing: boolean
  onRefresh: () => void
  onIssueForm: () => void
}) {
  const now = useMinuteClock()
  const clock = formatShellClock(now)
  const availableCount = templates ? templates.filter((template) => template.status === 'implemented').length : null
  const canUseIssueAction = canIssue && templates !== undefined && (availableCount ?? 0) > 0

  return (
    <header className="doc2-hero">
      <div className="doc2-hero__main">
        <h1 className="doc2-hero__title">
          <span className="doc2-hero__kicker">Документы</span>
          <span className="doc2-hero__name">Бумаги</span>
        </h1>
        <p className="doc2-hero__lede">
          Печатные формы и выпущенные документы: что можно выпустить сейчас, на каком основании и что уже готово к
          скачиванию.
        </p>
        <p className="doc2-hero__meta">
          {templates && availableCount !== null ? (
            <span className="doc2-hero__available">
              {availableCount} из {templates.length} доступно
            </span>
          ) : null}
          <span>Сегодня</span>
          <span aria-hidden="true" className="doc2-hero__dot">
            ·
          </span>
          <time className="doc2-hero__date doc2-mono" dateTime={now.toISOString()}>
            {clock.fullDate}
          </time>
          <span aria-hidden="true" className="doc2-hero__dot">
            ·
          </span>
          <span className="doc2-hero__time doc2-mono">{clock.time}</span>
          <span aria-hidden="true" className="doc2-hero__dot">
            ·
          </span>
          <span>{clock.timeZone}</span>
          {userName ? (
            <>
              <span aria-hidden="true" className="doc2-hero__dot">
                ·
              </span>
              <span>
                {userName} · {roleLabel.toLowerCase()}
              </span>
            </>
          ) : null}
          {!canIssue ? <span className="doc2-hero__ro">только чтение</span> : null}
        </p>
      </div>
      <div className="doc2-hero__actions">
        <button
          type="button"
          className="doc2-btn doc2-btn--secondary"
          onClick={onRefresh}
          disabled={isRefreshing}
          aria-busy={isRefreshing || undefined}
        >
          <RefreshCw aria-hidden="true" className={isRefreshing ? 'doc2-spin' : undefined} />
          Обновить
        </button>
        {canIssue ? (
          <button
            type="button"
            className="doc2-btn doc2-btn--primary"
            onClick={onIssueForm}
            disabled={!canUseIssueAction}
            title={
              canUseIssueAction
                ? 'Выпустить документ из каталога'
                : templates === undefined
                  ? 'Каталог форм ещё загружается или недоступен'
                  : 'В каталоге нет доступных для выпуска форм'
            }
          >
            <FilePlus2 aria-hidden="true" />
            Выпустить форму
          </button>
        ) : null}
      </div>
    </header>
  )
}

interface BoardCell {
  key: string
  label: string
  value: number | null | undefined
  note: string
  loading: boolean
  error: boolean
  modifier?: 'signal'
}

/**
 * Тёмное табло: реальные счётчики каталога и последних выпусков. Если запрос
 * упал, ячейка честно показывает «—» и причину, а не ноль.
 */
export function DocumentsV2Board({
  templates,
  templatesPending,
  templatesError,
  documents,
  documentsPending,
  documentsError,
  documentsLimit = 20,
}: {
  templates: readonly PrintTemplateDto[] | undefined
  templatesPending: boolean
  templatesError: unknown
  documents: readonly PrintDocumentDto[] | undefined
  documentsPending: boolean
  documentsError: unknown
  documentsLimit?: number
}) {
  const counts = templates ? templateStatusCounts(templates) : null
  const documentsList = documents ?? []
  const templatesUnavailable = Boolean(templatesError) || (!templatesPending && templates === undefined)
  const documentsUnavailable = Boolean(documentsError) || (!documentsPending && documents === undefined)
  const documentsReady = documentsList.filter((document) => document.status === 'ready').length
  const documentsFailed = documentsList.filter((document) => document.status === 'failed').length
  const documentsNote = documentsUnavailable
    ? 'лента выпусков недоступна'
    : documentsPending
      ? 'загружаем последние выпуски…'
      : documentsList.length === 0
        ? 'выпусков пока нет'
        : documentsFailed > 0
          ? `готово ${documentsReady} · ошибок ${documentsFailed} · лента до ${documentsLimit}`
          : 'готовы к скачиванию'

  const cells: BoardCell[] = [
    {
      key: 'total',
      label: 'Форм в каталоге',
      value: templatesUnavailable ? null : templates ? templates.length : undefined,
      note: templatesUnavailable
        ? 'каталог форм недоступен'
        : templatesPending
          ? 'загружаем каталог…'
          : 'все статусы из каталога форм',
      loading: templatesPending && !templatesUnavailable,
      error: templatesUnavailable,
    },
    {
      key: 'available',
      label: 'Доступно к выпуску',
      value: templatesUnavailable ? null : counts ? counts.implemented : undefined,
      note: templatesUnavailable ? 'нет данных каталога' : templatesPending ? 'загружаем статусы…' : 'реализованные формы',
      loading: templatesPending && !templatesUnavailable,
      error: templatesUnavailable,
      modifier: 'signal',
    },
    {
      key: 'legal',
      label: 'Требуют юрпроверки',
      value: templatesUnavailable ? null : counts ? counts.requires_legal_review : undefined,
      note: templatesUnavailable ? 'нет данных каталога' : templatesPending ? 'загружаем статусы…' : 'нужна проверка юристом',
      loading: templatesPending && !templatesUnavailable,
      error: templatesUnavailable,
    },
    {
      key: 'issued',
      label: 'Документов в ленте',
      value: documentsUnavailable ? null : documentsPending ? undefined : documentsList.length,
      note: documentsNote,
      loading: documentsPending && !documentsUnavailable,
      error: documentsUnavailable,
    },
  ]

  return (
    <section className="doc2-board-wrap" aria-label="Сводка по формам и выпускам">
      <div
        className="doc2-board"
        role="group"
        aria-label="Счётчики каталога печатных форм и последних выпусков"
        aria-busy={templatesPending || documentsPending || undefined}
      >
        {cells.map((cell) => (
          <div
            key={cell.key}
            className={`doc2-board__cell${cell.modifier ? ` doc2-board__cell--${cell.modifier}` : ''}`}
          >
            <span className="doc2-board__label">{cell.label}</span>
            <span className={`doc2-board__value${cell.error ? ' doc2-board__value--empty' : ''}`}>
              {cell.loading ? (
                <span className="doc2-skel doc2-skel--board" aria-hidden="true" />
              ) : cell.value === null || cell.value === undefined ? (
                '—'
              ) : (
                cell.value
              )}
            </span>
            <span className="doc2-board__note">{cell.note}</span>
          </div>
        ))}
      </div>
      <p className="doc2-board__caption">
        Счётчики собраны из каталога печатных форм и последних выпусков. Это не бухгалтерский итог и не оплата.
      </p>
    </section>
  )
}

export function DocumentsV2Tabs({
  activeTab,
  catalogCount,
  issuedCount,
  onChange,
}: {
  activeTab: DocumentsV2Tab
  catalogCount: number | null
  issuedCount: number | null
  onChange: (tab: DocumentsV2Tab) => void
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const tabs: Array<{ id: DocumentsV2Tab; label: string; count: number | null }> = [
    { id: 'catalog', label: 'Каталог форм', count: catalogCount },
    { id: 'issued', label: 'Выпущенные', count: issuedCount },
  ]

  return (
    <div role="tablist" aria-label="Разделы документов" className="doc2-tabs">
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          ref={(node) => {
            tabRefs.current[index] = node
          }}
          id={`documents-tab-${tab.id}`}
          aria-controls={`documents-panel-${tab.id}`}
          aria-selected={activeTab === tab.id}
          tabIndex={activeTab === tab.id ? 0 : -1}
          className="doc2-tab"
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) =>
            handleTabKeyDown(
              event,
              index,
              tabs.length,
              (nextIndex) => {
                const next = tabs[nextIndex]
                if (next) onChange(next.id)
              },
              tabRefs,
            )
          }
        >
          {tab.label}
          {tab.count !== null ? <span className="doc2-tab__count">{tab.count}</span> : null}
        </button>
      ))}
    </div>
  )
}

export type DocumentsV2StateKind = 'empty' | 'error' | 'info' | 'warning'

/** Честное состояние раздела: пусто, ошибка, пояснение или предупреждение. */
export function DocumentsV2State({
  kind,
  title,
  description,
  actions,
  meta,
}: {
  kind: DocumentsV2StateKind
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  meta?: ReactNode
}) {
  return (
    <div className={`doc2-state doc2-state--${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <p className="doc2-state__title">{title}</p>
      {description ? <p className="doc2-state__text">{description}</p> : null}
      {meta ? <p className="doc2-state__meta">{meta}</p> : null}
      {actions ? <div className="doc2-state__actions">{actions}</div> : null}
    </div>
  )
}

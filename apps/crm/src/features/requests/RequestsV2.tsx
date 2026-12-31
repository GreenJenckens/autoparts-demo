import {
  Clock3,
  Inbox,
  Loader2,
  RefreshCw,
  RotateCw,
  Search,
  SearchX,
  TriangleAlert,
} from 'lucide-react'
import { useMemo, useRef, useState, type ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import { formatShortDateTime } from '../../lib/format'
import type { PickRequestDto, PickRequestStatus } from '../../lib/requests-api'
import {
  REQUEST_FILTER_LABELS,
  REQUEST_STATUS_FILTERS,
  REQUEST_STATUS_LABELS,
  REQUEST_STATUS_TONES,
  countRequests,
  filterRequests,
  pluralRequests,
  shortRequestId,
  type RequestCounts,
  type RequestStatusFilter,
} from './RequestsV2Model'
import { useRequestsV2Compact } from './RequestsV2Viewport'

import './requests-v2.css'

/** Ошибка действия, которую можно повторить с теми же id и статусом. */
export interface FailedRequestAction {
  id: string
  status: PickRequestStatus
}

export interface RequestsV2ScreenProps {
  /** Загруженная выборка API; null — ещё ни одного успешного ответа. */
  items: readonly PickRequestDto[] | null
  /** Идёт запрос списка (первичная загрузка или обновление). */
  loading: boolean
  /** Последняя ошибка загрузки/обновления списка. */
  error: string | null
  /** Ошибка последнего действия со статусом. */
  actionError: string | null
  failedAction: FailedRequestAction | null
  /** Роль имеет orders:write; иначе экран только для чтения. */
  canWrite: boolean
  userName: string
  roleLabel: string
  /** id заявки → статус, который сейчас сохраняется на сервере. */
  pendingById: Readonly<Record<string, PickRequestStatus>>
  onLoadOlder?: (() => void) | undefined
  onRefresh: () => void
  onRetry: () => void
  onSetStatus: (id: string, status: PickRequestStatus) => void
  onRetryAction?: () => void
  onDismissActionError?: () => void
  remote?: { criteria: { query: string; filter: RequestStatusFilter }; counts: RequestCounts | null;
    setCriteria: (next: { query: string; filter: RequestStatusFilter }) => void }
  failures?: Readonly<Record<string, FailedRequestAction & { error: string }>>
  clearFailure?: (id: string) => void
  success?: PickRequestDto | null
  onDismissSuccess?: () => void
}

function RequestDate({ value }: { value: string }) {
  const label = formatShortDateTime(value)
  if (!label) return <span>—</span>
  return <time dateTime={value}>{label}</time>
}

function RequestStatusChip({ status }: { status: PickRequestStatus }) {
  const tone = REQUEST_STATUS_TONES[status] ?? 'neutral'
  const label = REQUEST_STATUS_LABELS[status] ?? status
  return <span className={`req2-chip req2-chip--${tone}`}>{label}</span>
}

function RequestContacts({ item }: { item: PickRequestDto }) {
  const phone = item.phone.trim()
  const email = item.email?.trim() ?? ''
  if (!phone && !email) return <span className="req2-row__muted">—</span>
  return (
    <>
      {phone ? (
        <a
          className="req2-contact-link req2-contact-link--phone"
          href={`tel:${phone.replace(/[^\d+]/g, '')}`}
        >
          {item.phone}
        </a>
      ) : null}
      {email ? (
        <a
          className="req2-contact-link req2-contact-link--email"
          href={`mailto:${email}`}
          title={item.email ?? undefined}
        >
          {item.email}
        </a>
      ) : null}
    </>
  )
}

export interface RequestsV2HeroProps {
  /** Сколько заявок реально пришло в загруженной выборке; null — данных ещё нет. */
  loadedCount: number | null
  loading: boolean
  error: boolean
  userName: string
  roleLabel: string
  canWrite: boolean
  onRefresh: () => void
}

/**
 * Hero v2: крупный H1 «Запросы подбора», кикер «Обращения с сайта», честный
 * чип по загруженной выборке, реальные местные часы и действия роли.
 */
export function RequestsV2Hero({
  loadedCount,
  loading,
  error,
  userName,
  roleLabel,
  canWrite,
  onRefresh,
}: RequestsV2HeroProps) {
  const now = useMinuteClock()
  const clock = formatShellClock(now)

  let chipState: 'pending' | 'error' | 'ready'
  let chipLabel: string
  if (loadedCount === null) {
    if (error && !loading) {
      chipState = 'error'
      chipLabel = 'выборка недоступна'
    } else {
      chipState = 'pending'
      chipLabel = 'загружаем обращения…'
    }
  } else {
    chipState = error ? 'error' : loading ? 'pending' : 'ready'
    chipLabel = `в выборке ${pluralRequests(loadedCount)}`
    if (error) chipLabel += ' · ошибка обновления'
    else if (loading) chipLabel += ' · обновляем…'
  }

  return (
    <header className="req2-hero">
      <div className="req2-hero__main">
        <p className="req2-hero__kicker">
          <span className="req2-hero__tick" aria-hidden="true" />
          Обращения с сайта
        </p>
        <div className="req2-hero__title-row">
          <h1 className="req2-hero__title">Запросы подбора</h1>
          <span className="req2-hero__chip" data-state={chipState}>
            {chipLabel}
          </span>
        </div>
        <p className="req2-hero__lead">
          Заявки с сайта: клиент не нашёл деталь и попросил подобрать. Позвоните, переведите обращение в работу и
          закройте, когда подбор завершён.
        </p>
        <p className="req2-hero__meta">
          <Clock3 aria-hidden="true" className="req2-ico" />
          <time className="req2-mono" dateTime={now.toISOString()}>
            {clock.time}, {clock.fullDate}
          </time>
          <span aria-hidden="true" className="req2-hero__dot">
            ·
          </span>
          <span>местное время, {clock.timeZone}</span>
          {userName ? (
            <>
              <span aria-hidden="true" className="req2-hero__dot">
                ·
              </span>
              <span>
                {userName} · {roleLabel.toLowerCase()}
              </span>
            </>
          ) : null}
          {!canWrite ? <span className="req2-hero__access">только чтение</span> : null}
        </p>
      </div>
      <div className="req2-hero__actions">
        <button
          type="button"
          className="req2-btn req2-btn--secondary"
          onClick={onRefresh}
          disabled={loading}
          aria-busy={loading || undefined}
        >
          <RefreshCw aria-hidden="true" className={loading ? 'req2-spin' : undefined} />
          Обновить
        </button>
      </div>
    </header>
  )
}

/**
 * Тёмное табло v2. Значения — честные счётчики по загруженной выборке API,
 * а не по всей базе; при загрузке/ошибке табло не показывается.
 */
export function RequestsV2Board({ counts }: { counts: RequestCounts }) {
  return (
    <section className="req2-board-wrap" aria-label="Сводка обращений">
      <details className="req2-board-disclosure">
        <summary>Сводка и пояснения к статусам</summary>
        <dl className="req2-board">
        <div className="req2-board__cell req2-board__cell--total">
          <dt className="req2-board__label">По запросу</dt>
          <dd className="req2-board__value">{counts.all}</dd>
          <dd className="req2-board__note">все статусы</dd>
        </div>
        <div className="req2-board__cell req2-board__cell--signal">
          <dt className="req2-board__label">Новые</dt>
          <dd className="req2-board__value">{counts.new}</dd>
          <dd className="req2-board__note">ещё не взяты в работу</dd>
        </div>
        <div className="req2-board__cell">
          <dt className="req2-board__label">В работе</dt>
          <dd className="req2-board__value">{counts.in_progress}</dd>
          <dd className="req2-board__note">подбор идёт</dd>
        </div>
        <div className="req2-board__cell req2-board__cell--ok">
          <dt className="req2-board__label">Закрыты</dt>
          <dd className="req2-board__value">{counts.done}</dd>
          <dd className="req2-board__note">работа завершена</dd>
        </div>
        <div className="req2-board__cell req2-board__cell--muted">
          <dt className="req2-board__label">Отменены</dt>
          <dd className="req2-board__value">{counts.cancelled}</dd>
          <dd className="req2-board__note">не в работе</dd>
        </div>
        </dl>
      </details>
    </section>
  )
}

function RequestsV2Funnel({
  filter,
  counts,
  disabled,
  onChange,
}: {
  filter: RequestStatusFilter
  counts: RequestCounts | null
  disabled: boolean
  onChange: (filter: RequestStatusFilter) => void
}) {
  return (
    <div className="req2-funnel" role="group" aria-label="Воронка обращений: фильтр по статусу">
      {REQUEST_STATUS_FILTERS.map((id) => (
        <button
          key={id}
          type="button"
          className="req2-funnel__cell"
          aria-pressed={filter === id}
          disabled={disabled}
          onClick={() => onChange(id)}
        >
          <span className="req2-funnel__label">{REQUEST_FILTER_LABELS[id]}</span>
          <span className="req2-funnel__num">{counts ? counts[id] : '—'}</span>
        </button>
      ))}
    </div>
  )
}

function RequestActions({
  item,
  canWrite,
  pending,
  onSetStatus,
}: {
  item: PickRequestDto
  canWrite: boolean
  pending: PickRequestStatus | undefined
  onSetStatus: (id: string, status: PickRequestStatus) => void
}) {
  const [confirming, setConfirming] = useState<'pointer' | 'keyboard' | null>(null)
  const close = useRef<HTMLButtonElement>(null)
  if (!canWrite || item.status === 'done') return null
  const busy = pending !== undefined
  if (confirming) return <div className="req2-confirm" data-trigger={confirming} role="group" aria-label="Подтверждение закрытия" onKeyDown={e => {
    if (e.key === 'Escape') { setConfirming(null); requestAnimationFrame(() => close.current?.focus()) }
  }}>
    <p className="req2-confirm__title">Завершить подбор?</p>
    <p className="req2-confirm__context">{item.name} · {item.part}</p>
    <div className="req2-confirm__actions">
    <button autoFocus type="button" className="req2-btn req2-btn--secondary req2-btn--sm" onClick={() => { setConfirming(null); requestAnimationFrame(() => close.current?.focus()) }}>Отмена</button>
    <button type="button" className="req2-btn req2-btn--primary req2-btn--sm" onClick={() => { setConfirming(null); onSetStatus(item.id, 'done') }}>Да, закрыть</button>
    </div>
  </div>
  return (
    <div className="req2-actions">
      {item.status === 'new' ? (
        <button
          type="button"
          className="req2-btn req2-btn--primary req2-btn--sm"
          onClick={() => onSetStatus(item.id, 'in_progress')}
          disabled={busy}
          aria-busy={pending === 'in_progress' || undefined}
        >
          {pending === 'in_progress' ? <Loader2 aria-hidden="true" className="req2-ico req2-spin" /> : null}
          В работу
        </button>
      ) : null}
      <button
        type="button"
        ref={close}
        className="req2-btn req2-btn--secondary req2-btn--sm"
        onClick={event => setConfirming(event.detail > 0 ? 'pointer' : 'keyboard')}
        disabled={busy}
        aria-busy={pending === 'done' || undefined}
      >
        {pending === 'done' ? <Loader2 aria-hidden="true" className="req2-ico req2-spin" /> : null}
        Закрыть
      </button>
    </div>
  )
}

export interface RequestsV2RegistryProps {
  feedback?: (item: PickRequestDto) => ReactNode
  items: readonly PickRequestDto[]
  canWrite: boolean
  pendingById: Readonly<Record<string, PickRequestStatus>>
  onSetStatus: (id: string, status: PickRequestStatus) => void
}

/** Плотная таблица реестра для широкого экрана (≥ 1200 px). */
export function RequestsV2Table({ items, canWrite, pendingById, onSetStatus, feedback }: RequestsV2RegistryProps) {
  return (
    <div className="req2-table-wrap">
      <table className="req2-table">
        <caption className="req2-sr-only">
          Обращения с сайта: имя и дата, связь, автомобиль, запрос, статус и действия
        </caption>
        <colgroup>
          <col className="req2-col-who" />
          <col className="req2-col-contact" />
          <col className="req2-col-vehicle" />
          <col className="req2-col-part" />
          <col className="req2-col-status" />
          <col className="req2-col-actions" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Обращение</th>
            <th scope="col">Связь</th>
            <th scope="col">Авто</th>
            <th scope="col">Запрос</th>
            <th scope="col">Статус</th>
            <th scope="col" className="req2-table__actions-head">
              Действия
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} className="req2-row" data-status={item.status}>
              <td>
                <span className="req2-row__name">{item.name}</span>
                <span className="req2-row__sub">
                  <RequestDate value={item.createdAt} />
                  {' · '}
                  <span className="req2-mono" title={item.id ? `ID обращения: ${item.id}` : undefined}>
                    ID {shortRequestId(item.id)}
                  </span>
                </span>
              </td>
              <td>
                <RequestContacts item={item} />
              </td>
              <td>
                {item.vehicle ? (
                  <span className="req2-row__vehicle">{item.vehicle}</span>
                ) : (
                  <span className="req2-row__muted">—</span>
                )}
              </td>
              <td>
                <span className="req2-row__part">{item.part}</span>
                {item.comment ? <span className="req2-row__comment">{item.comment}</span> : null}
              </td>
              <td>
                <RequestStatusChip status={item.status} />
              </td>
              <td className="req2-table__actions">
                {feedback?.(item)}
                {canWrite && item.status !== 'done' ? (
                  <RequestActions
                    item={item}
                    canWrite={canWrite}
                    pending={pendingById[item.id]}
                    onSetStatus={onSetStatus}
                  />
                ) : (
                  <span
                    className="req2-row__muted"
                    title={!canWrite ? 'Изменение статуса недоступно вашей роли' : 'Обращение закрыто'}
                    aria-label={!canWrite ? 'Изменение статуса недоступно' : 'Обращение закрыто'}
                  >
                    —
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Карточки того же реестра для узких экранов (< 1200 px), без горизонтального скролла. */
export function RequestsV2Cards({ items, canWrite, pendingById, onSetStatus, feedback }: RequestsV2RegistryProps) {
  return (
    <ul className="req2-cards" aria-label="Обращения с сайта">
      {items.map((item) => (
        <li key={item.id}>
          <article className="req2-card" data-status={item.status}>
            <div className="req2-card__head">
              <div className="req2-card__ident">
                <h3 className="req2-card__name">{item.name}</h3>
                <p className="req2-card__meta">
                  <RequestDate value={item.createdAt} />
                  <span aria-hidden="true">·</span>
                  <span className="req2-mono" title={item.id ? `ID обращения: ${item.id}` : undefined}>
                    ID {shortRequestId(item.id)}
                  </span>
                </p>
              </div>
              <RequestStatusChip status={item.status} />
            </div>
            <dl className="req2-card__kv">
              <div className="req2-card__row">
                <dt className="req2-card__key">Связь</dt>
                <dd className="req2-card__val">
                  <RequestContacts item={item} />
                </dd>
              </div>
              <div className="req2-card__row">
                <dt className="req2-card__key">Авто</dt>
                <dd className="req2-card__val">
                  {item.vehicle ? item.vehicle : <span className="req2-row__muted">—</span>}
                </dd>
              </div>
              <div className="req2-card__row">
                <dt className="req2-card__key">Запрос</dt>
                <dd className="req2-card__val">
                  <span className="req2-card__part">{item.part}</span>
                  {item.comment ? <span className="req2-card__comment">{item.comment}</span> : null}
                </dd>
              </div>
            </dl>
            {feedback?.(item)}
            {canWrite ? (
              item.status === 'done' ? (
                <p className="req2-card__note">Обращение закрыто; действий нет.</p>
              ) : (
                <RequestActions
                  item={item}
                  canWrite={canWrite}
                  pending={pendingById[item.id]}
                  onSetStatus={onSetStatus}
                />
              )
            ) : null}
          </article>
        </li>
      ))}
    </ul>
  )
}

/** Скелет загрузки: те же строки/карточки, без выдуманных данных. */
export function RequestsV2Skeleton({ cards = false }: { cards?: boolean }) {
  const rows = cards ? [0, 1, 2] : [0, 1, 2, 3, 4]
  return (
    <div className={cards ? 'req2-skeleton req2-skeleton--cards' : 'req2-skeleton'} role="status" aria-live="polite">
      <span className="req2-sr-only">Загружаем обращения…</span>
      <div className="req2-skeleton__rows" aria-hidden="true">
        {rows.map((row) => (
          <div key={row} className="req2-skeleton__row">
            <span className="req2-skeleton__bar req2-skeleton__bar--who" />
            <span className="req2-skeleton__bar req2-skeleton__bar--contact" />
            <span className="req2-skeleton__bar req2-skeleton__bar--part" />
            <span className="req2-skeleton__bar req2-skeleton__bar--chip" />
            <span className="req2-skeleton__bar req2-skeleton__bar--action" />
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * Экран «Запросы подбора» v2 «Сигнальный лист»: hero с реальным временем и
 * лидом, тёмное табло честных счётчиков выборки, лист «Обращения с сайта» с
 * воронкой-фильтром, поиском, плотным реестром (≥ 1200 px) или карточками,
 * действиями статусов по праву orders:write и честными loading/error/empty/retry.
 */
export function RequestsV2Screen({
  items,
  loading,
  error,
  actionError,
  failedAction,
  canWrite,
  userName,
  roleLabel,
  pendingById,
  onLoadOlder,
  onRefresh,
  onRetry,
  onSetStatus,
  onRetryAction,
  onDismissActionError, remote, success, onDismissSuccess, failures, clearFailure,
}: RequestsV2ScreenProps) {
  const [localFilter, changeFilter] = useState<RequestStatusFilter>('all')
  const [localQuery, changeQuery] = useState('')
  const filter = remote?.criteria.filter ?? localFilter
  const query = remote?.criteria.query ?? localQuery
  const setFilter = (value: RequestStatusFilter) => remote ? remote.setCriteria({ filter: value, query }) : changeFilter(value)
  const setQuery = (value: string) => remote ? remote.setCriteria({ filter, query: value }) : changeQuery(value)
  const compact = useRequestsV2Compact()

  const localCounts = useMemo(() => (items ? countRequests(items) : null), [items])
  const counts = remote ? remote.counts : localCounts
  const visible = useMemo(() => (items ? remote ? items.filter(item => filter === 'all' || filter === item.status) : filterRequests(items, filter, query) : []), [items, filter, query, remote])
  const emptyTitle = remote && filter !== 'all' ? `В статусе «${REQUEST_FILTER_LABELS[filter]}» обращений нет` : 'Ничего не найдено'
  const trimmedQuery = query.trim()
  const hasActiveFilters = filter !== 'all' || trimmedQuery.length > 0


  const pendingFirst = items === null && (loading || error === null)
  const errorFirst = items === null && !loading && error !== null
  const loadedEmpty = items !== null && items.length === 0
  const showRows = items !== null && items.length > 0
  const showBoard = showRows && counts !== null
  const staleLoadError = items !== null && error !== null
  const visibleEmpty = showRows && visible.length === 0

  let meta: string
  if (items === null) {
    meta = loading || error === null ? 'загружаем обращения…' : 'выборка недоступна'
  } else {
    meta = remote && counts ? `Показано ${visible.length} из ${counts[filter]}` : `${pluralRequests(items.length)} · показано ${visible.length}`
    if (loading) meta += ' · обновляем…'
    else if (error) meta += ' · обновление не удалось'
  }

  const activeLabels: string[] = []
  if (filter !== 'all') activeLabels.push(`статус «${REQUEST_FILTER_LABELS[filter]}»`)
  if (trimmedQuery) activeLabels.push(`поиск «${trimmedQuery}»`)

  const feedback = (item: PickRequestDto) => {
    const failure = failures?.[item.id] ?? (failedAction?.id === item.id && actionError ? { ...failedAction, error: actionError } : null)
    if (!failure) return null
    return <div className="req2-inline-error" role="alert"><strong>Не удалось обновить заявку</strong>
      <p>{failure.error}</p>
      <button type="button" className="req2-linkbtn" disabled={!!pendingById[item.id]} onClick={() => onRetryAction ? onRetryAction() : onSetStatus(item.id, failure.status)}>Повторить</button>
      <button type="button" className="req2-linkbtn" onClick={() => clearFailure ? clearFailure(item.id) : onDismissActionError?.()}>Скрыть</button>
    </div>
  }

  function resetFilters(): void {
    if (remote) remote.setCriteria({ filter: 'all', query: '' })
    else { changeFilter('all'); changeQuery('') }
  }

  return (
    <div className="req2" data-screen="requests">
      <RequestsV2Hero
        loadedCount={items === null ? null : items.length}
        loading={loading}
        error={error !== null}
        userName={userName}
        roleLabel={roleLabel}
        canWrite={canWrite}
        onRefresh={onRefresh}
      />

      {showBoard && counts ? <RequestsV2Board counts={counts} /> : null}

      <section className="req2-sheet" aria-labelledby="req2-sheet-title" aria-busy={loading || undefined}>
        <div className="req2-sheet__head">
          <h2 className="req2-sheet__title" id="req2-sheet-title">
            Обращения с сайта
          </h2>
          <p className="req2-sheet__meta" role="status" aria-live="polite">
            {meta}
          </p>
        </div>

        {success && <div className="req2-success" role="status">
          <div><strong>{success.status === 'done' ? 'Обращение закрыто' : 'Переведено в работу'}</strong><p>{success.name} · {success.part}</p></div>
          {filter !== 'all' && filter !== success.status && <button className="req2-linkbtn" type="button" onClick={() => { setFilter(success.status); onDismissSuccess?.(); document.getElementById('req2-sheet-title')?.scrollIntoView({block:'start'}) }}>Показать в «{REQUEST_FILTER_LABELS[success.status]}»</button>}
          <button className="req2-linkbtn" type="button" aria-label="Скрыть подтверждение" onClick={onDismissSuccess}>Скрыть</button>
        </div>}
        {staleLoadError && error ? (
          <div className="req2-notice req2-notice--error" role="alert">
            <TriangleAlert aria-hidden="true" className="req2-ico req2-notice__icon" />
            <div className="req2-notice__body">
              <p className="req2-notice__title">Не удалось обновить список обращений</p>
              <p className="req2-notice__text">{error}</p>
              <div className="req2-notice__actions">
                <button
                  type="button"
                  className="req2-btn req2-btn--secondary req2-btn--sm"
                  onClick={onRetry}
                  disabled={loading}
                  aria-busy={loading || undefined}
                >
                  {loading ? (
                    <Loader2 aria-hidden="true" className="req2-ico req2-spin" />
                  ) : (
                    <RotateCw aria-hidden="true" className="req2-ico" />
                  )}
                  Повторить
                </button>
              </div>
            </div>
          </div>
        ) : null}

        <RequestsV2Funnel
          filter={filter}
          counts={counts}
          disabled={!remote && items === null}
          onChange={setFilter}
        />

        <div className="req2-toolbar">
          <label className="req2-search">
            <span className="req2-sr-only">Поиск по обращениям</span>
            <Search aria-hidden="true" className="req2-search__icon" />
            <input
              type="search"
              maxLength={160}
              name="requestSearch"
              className="req2-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Поиск по всем обращениям"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        </div>

        {hasActiveFilters ? (
          <p className="req2-active">
            <span className="req2-active__label">Активно:</span>{' '}
            <strong className="req2-active__value">{activeLabels.join(' · ')}</strong>{' '}
            <button type="button" className="req2-linkbtn" onClick={resetFilters}>
              Сбросить фильтры
            </button>
          </p>
        ) : null}

        {pendingFirst ? (
          <RequestsV2Skeleton cards={compact} />
        ) : errorFirst ? (
          <div className="req2-state req2-state--error" role="alert">
            <span className="req2-state__icon" aria-hidden="true">
              <TriangleAlert className="req2-ico" />
            </span>
            <div className="req2-state__body">
              <p className="req2-state__title">Не удалось загрузить обращения</p>
              <p className="req2-state__text">Проверьте соединение с сервером и повторите попытку.</p>
              {error ? <p className="req2-state__detail">{error}</p> : null}
              <div className="req2-state__actions">
                <button
                  type="button"
                  className="req2-btn req2-btn--secondary req2-btn--sm"
                  onClick={onRetry}
                  disabled={loading}
                  aria-busy={loading || undefined}
                >
                  <RotateCw aria-hidden="true" className="req2-ico" />
                  Повторить
                </button>
              </div>
            </div>
          </div>
        ) : loadedEmpty ? (
          hasActiveFilters ? (
            <div className="req2-state req2-state--empty" role="status">
              <span className="req2-state__icon" aria-hidden="true">
                <SearchX className="req2-ico" />
              </span>
              <div className="req2-state__body">
                <p className="req2-state__title">{emptyTitle}</p>
                <p className="req2-state__text">
                  {remote ? 'Выберите другой статус или измените поисковый запрос.' : `Обращения не удалены — измените запрос или снимите фильтр. Всего в выборке ${pluralRequests(items.length)}.`}
                </p>
                <div className="req2-state__actions">
                  <button type="button" className="req2-btn req2-btn--secondary req2-btn--sm" onClick={resetFilters}>
                    Сбросить фильтр и поиск
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="req2-state req2-state--empty" role="status">
              <span className="req2-state__icon" aria-hidden="true">
                <Inbox className="req2-ico" />
              </span>
              <div className="req2-state__body">
                <p className="req2-state__title">Обращений пока нет</p>
                <p className="req2-state__text">Когда клиент отправит запрос подбора с сайта, он появится здесь.</p>
              </div>
            </div>
          )
        ) : visibleEmpty ? (
          <div className="req2-state req2-state--empty" role="status">
            <span className="req2-state__icon" aria-hidden="true">
              <SearchX className="req2-ico" />
            </span>
            <div className="req2-state__body">
              <p className="req2-state__title">{emptyTitle}</p>
              <p className="req2-state__text">
                {remote ? 'Выберите другой статус или измените поисковый запрос.' : `Обращения не удалены — измените запрос или снимите фильтр. Всего в выборке ${pluralRequests(items?.length ?? 0)}.`}
              </p>
              <div className="req2-state__actions">
                <button type="button" className="req2-btn req2-btn--secondary req2-btn--sm" onClick={resetFilters}>
                  Сбросить фильтр и поиск
                </button>
              </div>
            </div>
          </div>
        ) : showRows ? (
          compact ? (
            <RequestsV2Cards
              feedback={feedback}
              items={visible}
              canWrite={canWrite}
              pendingById={pendingById}
              onSetStatus={onSetStatus}
            />
          ) : (
            <RequestsV2Table
              feedback={feedback}
              items={visible}
              canWrite={canWrite}
              pendingById={pendingById}
              onSetStatus={onSetStatus}
            />
          )
        ) : null}

        <div className="req2-sheet__foot">
          {onLoadOlder ? <button type="button" className="req2-btn req2-btn--secondary" disabled={loading} onClick={onLoadOlder}>Загрузить более ранние обращения</button> : null}
          <p className="req2-sheet__note">
            Поиск охватывает все обращения вашей компании. Счётчики учитывают текст поиска, а выбранный статус ограничивает список.
          </p>
          <p className="req2-sheet__note">
            {canWrite
              ? 'Действия «В работу» и «Закрыть» меняют статус обращения на сервере.'
              : 'Ваша роль — только чтение: изменять статус обращений нельзя.'}
          </p>
        </div>
      </section>
    </div>
  )
}

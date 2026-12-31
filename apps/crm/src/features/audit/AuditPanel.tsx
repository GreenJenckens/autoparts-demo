import {
  ChevronDown,
  Clock3,
  FilterX,
  Inbox,
  Info,
  Loader2,
  Lock,
  RotateCw,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import { describeAuditError } from '../../lib/audit-api'
import {
  AUDIT_ACTION_OPTIONS,
  AUDIT_ENTITY_OPTIONS,
  activeAuditFilterCount,
  auditActionLabel,
  auditTargetLabel,
  metadataEntries,
  validateAuditPeriod,
  type AuditFilters,
  type AuditItemDto,
} from '../../lib/audit-model'
import {
  auditClockParts,
  auditEventsLabel,
  auditSearchTokens,
  filterAuditItems,
  groupAuditItemsByDay,
  pluralRu,
} from './audit-v2-model'

import './audit-v2.css'

export interface AuditActorOption {
  id: string
  name: string
  email: string
}

export interface AuditPanelProps {
  filters: AuditFilters
  items: readonly AuditItemDto[]
  actors: readonly AuditActorOption[]
  isPending: boolean
  isFetchingMore: boolean
  hasNextPage: boolean
  error: unknown
  forbidden: boolean
  onChangeFilters: (filters: AuditFilters) => void
  onResetFilters: () => void
  onRetry: () => void
  onLoadMore: () => void
  /** Идёт фоновое обновление загруженных страниц (кнопка «Обновить»). */
  isRefreshing?: boolean
  /** Перечитать журнал; без обработчика кнопка «Обновить» не показывается. */
  onRefresh?: () => void
}

type StateKind = 'loading' | 'error' | 'empty'

const STATE_ICONS: Record<StateKind, typeof Search> = {
  loading: Loader2,
  error: TriangleAlert,
  empty: Inbox,
}

interface AuditStateProps {
  kind: StateKind
  title: ReactNode
  description?: ReactNode
  meta?: ReactNode
  actions?: ReactNode
}

/** Честное состояние ленты: загрузка, ошибка с повтором или пустой результат. */
function AuditState({ kind, title, description, meta, actions }: AuditStateProps) {
  const Icon = STATE_ICONS[kind]
  return (
    <div
      className={`aud2-state aud2-state--${kind}`}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-busy={kind === 'loading' ? true : undefined}
    >
      <span className="aud2-state__icon" aria-hidden="true">
        <Icon className={kind === 'loading' ? 'aud2-spin' : undefined} />
      </span>
      <div className="aud2-state__body">
        <p className="aud2-state__title">{title}</p>
        {description ? <p className="aud2-state__text">{description}</p> : null}
        {meta ? <p className="aud2-state__meta">{meta}</p> : null}
        {actions ? <div className="aud2-state__actions">{actions}</div> : null}
      </div>
    </div>
  )
}

interface AuditHeroProps {
  now: Date
  isForbidden: boolean
  activeCount: number
  counter: string | null
  isRefreshing: boolean
  refreshDisabled: boolean
  onRefresh?: (() => void) | undefined
}

/**
 * Шапка «Журнала»: H1, чип доступа, реальные часы браузера, часовой пояс и
 * счётчики загруженных событий/фильтров. Никаких выдуманных «всего в журнале».
 */
function AuditHero({ now, isForbidden, activeCount, counter, isRefreshing, refreshDisabled, onRefresh }: AuditHeroProps) {
  const clock = formatShellClock(now)
  return (
    <header className="aud2-hero">
      <div className="aud2-hero__main">
        <p className="aud2-hero__kicker">
          <span className="aud2-hero__tick" aria-hidden="true" />
          <span>Система</span>
          <span className="aud2-hero__dot" aria-hidden="true">
            ·
          </span>
          <span>Журнал аудита</span>
        </p>
        <div className="aud2-hero__title-row">
          <h1 className="aud2-hero__title">Журнал</h1>
          <span className="aud2-chip aud2-chip--owner">
            <Lock aria-hidden="true" />
            Только владелец
          </span>
        </div>
        <p className="aud2-hero__lede">
          Журнал действий компании: только чтение, доступ у владельца. Фильтры по событию, сущности, сотруднику и периоду,
          загрузка по курсору.
        </p>
        <p className="aud2-hero__meta">
          <span className="aud2-hero__clock">
            <Clock3 aria-hidden="true" />
            <time dateTime={now.toISOString()}>
              сейчас {clock.period}, {clock.fullDate} · {clock.time}
            </time>
          </span>
          <span className="aud2-hero__dot" aria-hidden="true">
            ·
          </span>
          <span>часовой пояс {clock.timeZone}</span>
          <span className="aud2-hero__dot" aria-hidden="true">
            ·
          </span>
          <span>только чтение</span>
          {!isForbidden ? (
            <>
              <span className="aud2-hero__dot" aria-hidden="true">
                ·
              </span>
              <span>активных фильтров: {activeCount}</span>
              {counter ? (
                <>
                  <span className="aud2-hero__dot" aria-hidden="true">
                    ·
                  </span>
                  <span>{counter}</span>
                </>
              ) : null}
            </>
          ) : null}
        </p>
      </div>
      {!isForbidden && onRefresh ? (
        <div className="aud2-hero__actions">
          <button
            type="button"
            className="aud2-btn aud2-btn--secondary"
            onClick={onRefresh}
            disabled={refreshDisabled || isRefreshing}
            aria-busy={isRefreshing || undefined}
          >
            <RotateCw aria-hidden="true" className={isRefreshing ? 'aud2-spin' : undefined} />
            {isRefreshing ? 'Обновляем…' : 'Обновить'}
          </button>
        </div>
      ) : null}
    </header>
  )
}

function MetadataBlock({ item }: { item: AuditItemDto }) {
  const entries = metadataEntries(item.metadata)
  if (entries.length === 0) {
    return <p className="aud2-detail__empty">У события нет дополнительных данных.</p>
  }
  return (
    <dl className="aud2-kv">
      {entries.map((entry) => (
        <div key={entry.key} className="aud2-kv__row">
          <dt className="aud2-kv__key">{entry.label}</dt>
          <dd className="aud2-kv__val">{entry.value}</dd>
        </div>
      ))}
    </dl>
  )
}

function AuditRow({ item }: { item: AuditItemDto }) {
  const [expanded, setExpanded] = useState(false)
  const hasMetadata = item.metadata !== null && Object.keys(item.metadata).length > 0
  const clock = auditClockParts(item.createdAt)
  const detailsId = `aud2-details-${item.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`

  return (
    <li className="aud2-event">
      <div className="aud2-event__time">
        <time className="aud2-event__clock" dateTime={item.createdAt ?? undefined}>
          {clock.time}
        </time>
        {clock.date ? <span className="aud2-event__date">{clock.date}</span> : null}
      </div>
      <div className="aud2-event__main">
        <div className="aud2-event__headline">
          <span className="aud2-event__action">{auditActionLabel(item.action)}</span>
          <code className="aud2-event__code" title="Код события">
            {item.action}
          </code>
        </div>
        <p className="aud2-event__meta">
          <span className="aud2-event__target">{auditTargetLabel(item)}</span>
          <span className="aud2-event__sep" aria-hidden="true">
            ·
          </span>
          <span className="aud2-event__actor">
            {item.actor ? `${item.actor.name} (${item.actor.email})` : 'система'}
          </span>
        </p>
        {hasMetadata ? (
          <>
            <div className="aud2-event__foot">
              <button
                type="button"
                className="aud2-event__toggle"
                onClick={() => setExpanded((value) => !value)}
                aria-expanded={expanded}
                aria-controls={detailsId}
                aria-label={expanded ? 'Скрыть данные события' : 'Показать данные события'}
              >
                <ChevronDown aria-hidden="true" className="aud2-event__chevron" />
                <span>{expanded ? 'Скрыть данные' : 'Показать данные'}</span>
              </button>
            </div>
            {expanded ? (
              <div id={detailsId} className="aud2-detail">
                <MetadataBlock item={item} />
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </li>
  )
}

/**
 * Журнал аудита v2: фильтры по действию/сущности/сотруднику/периоду,
 * клиентский поиск по загруженным страницам, лента по дням с раскрытием
 * metadata и курсор «Показать ещё». 403 — отдельное состояние, не пустой список.
 */
export function AuditPanel({
  filters,
  items,
  actors,
  isPending,
  isFetchingMore,
  hasNextPage,
  error,
  forbidden,
  onChangeFilters,
  onResetFilters,
  onRetry,
  onLoadMore,
  isRefreshing = false,
  onRefresh,
}: AuditPanelProps) {
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const now = useMinuteClock()
  const tokens = useMemo(() => auditSearchTokens(query), [query])
  const visibleItems = useMemo(() => filterAuditItems(items, tokens), [items, tokens])
  const groups = useMemo(() => groupAuditItemsByDay(visibleItems, now), [visibleItems, now])

  // «/» — фокус в поиск по журналу, когда пользователь не печатает в другом поле.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
        return
      }
      if (event.key !== '/') {
        return
      }
      const target = event.target as HTMLElement | null
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
        return
      }
      if (forbidden) {
        return
      }
      event.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [forbidden])

  const periodError = validateAuditPeriod(filters.from, filters.to)
  const activeCount = activeAuditFilterCount(filters)
  const searching = tokens.length > 0

  function patch(next: Partial<AuditFilters>): void {
    onChangeFilters({ ...filters, ...next })
  }

  function clearSearch(): void {
    setQuery('')
    searchRef.current?.focus()
  }

  function handleSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Escape' && query !== '') {
      event.preventDefault()
      setQuery('')
    }
  }

  if (forbidden) {
    return (
      <div className="aud2" data-screen="audit">
        <AuditHero
          now={now}
          isForbidden
          activeCount={0}
          counter={null}
          isRefreshing={false}
          refreshDisabled
          onRefresh={undefined}
        />
        <div className="aud2-access" role="status">
          <span className="aud2-access__icon" aria-hidden="true">
            <Lock />
          </span>
          <div className="aud2-access__body">
            <h2 className="aud2-access__title">Журнал аудита доступен только владельцу</h2>
            <p className="aud2-access__text">Менеджер и бухгалтер не видят журнал действий компании.</p>
            <p className="aud2-access__meta">
              <span className="aud2-chip aud2-chip--warn">только владелец</span>
            </p>
          </div>
        </div>
      </div>
    )
  }

  let summaryText: string
  if (isPending) {
    summaryText = 'Загружаем…'
  } else if (error) {
    summaryText = 'Лента не загружена'
  } else if (items.length === 0) {
    summaryText = '0 событий'
  } else if (searching) {
    summaryText = `Показано ${visibleItems.length} из ${items.length} загруженных`
  } else {
    summaryText = `Загружено ${auditEventsLabel(items.length)}${hasNextPage ? ' · есть ещё' : ' · загружены все'}`
  }

  let heroCounter: string | null
  if (isPending) {
    heroCounter = 'загружаем журнал…'
  } else if (error) {
    heroCounter = 'журнал не загружен'
  } else {
    heroCounter = `загружено ${auditEventsLabel(items.length)}${hasNextPage ? ' · есть ещё' : items.length > 0 ? ' · загружены все' : ''}`
  }

  let body: ReactNode
  if (isPending) {
    body = (
      <AuditState
        kind="loading"
        title="Загружаем журнал аудита…"
        description="Запрашиваем первую страницу по курсору. Данные не подменяются демонстрационными записями."
      />
    )
  } else if (error) {
    body = (
      <AuditState
        kind="error"
        title="Журнал не загружен"
        description={describeAuditError(error)}
        meta="Записи не подменяются: повторите запрос или сбросьте фильтры."
        actions={
          <>
            <button type="button" className="aud2-btn aud2-btn--primary aud2-btn--sm" onClick={onRetry}>
              <RotateCw aria-hidden="true" />
              Повторить
            </button>
            {activeCount > 0 ? (
              <button type="button" className="aud2-btn aud2-btn--ghost aud2-btn--sm" onClick={onResetFilters}>
                <FilterX aria-hidden="true" />
                Сбросить фильтры
              </button>
            ) : null}
          </>
        }
      />
    )
  } else if (items.length === 0) {
    body = (
      <AuditState
        kind="empty"
        title="Событий не найдено"
        description={
          activeCount > 0
            ? 'По выбранным фильтрам записей нет. Сбросьте фильтры, чтобы увидеть журнал целиком.'
            : 'Журнал аудита пока пуст: события появятся после действий в CRM.'
        }
        meta={activeCount > 0 ? `Активных фильтров: ${activeCount}.` : undefined}
        actions={
          activeCount > 0 ? (
            <button type="button" className="aud2-btn aud2-btn--secondary aud2-btn--sm" onClick={onResetFilters}>
              <FilterX aria-hidden="true" />
              Сбросить фильтры
            </button>
          ) : undefined
        }
      />
    )
  } else if (visibleItems.length === 0) {
    body = (
      <AuditState
        kind="empty"
        title="Среди загруженных событий совпадений нет"
        description={`По запросу «${query.trim()}» ничего не найдено среди загруженных событий: ${auditEventsLabel(items.length)}. Поиск идёт по действию, коду, объекту, автору и данным события и не видит страницы, которые ещё не загружены.`}
        meta={
          hasNextPage
            ? 'В журнале есть ещё страницы: совпадения могут быть там.'
            : 'Загружены все страницы по выбранным фильтрам.'
        }
        actions={
          <>
            <button type="button" className="aud2-btn aud2-btn--primary aud2-btn--sm" onClick={clearSearch}>
              <X aria-hidden="true" />
              Сбросить поиск
            </button>
            {hasNextPage ? (
              <button
                type="button"
                className="aud2-btn aud2-btn--secondary aud2-btn--sm"
                onClick={onLoadMore}
                disabled={isFetchingMore}
                aria-busy={isFetchingMore || undefined}
              >
                {isFetchingMore ? (
                  <Loader2 aria-hidden="true" className="aud2-spin" />
                ) : (
                  <ChevronDown aria-hidden="true" />
                )}
                {isFetchingMore ? 'Загружаем…' : 'Показать ещё'}
              </button>
            ) : null}
          </>
        }
      />
    )
  } else {
    body = (
      <>
        <ul className="aud2-feed" aria-label="События аудита">
          {groups.map((group) => (
            <li key={group.key} className="aud2-day" data-audit-day={group.key}>
              <div className="aud2-day__head">
                <h3 className="aud2-day__title">
                  {group.title}
                  {group.subtitle ? <span className="aud2-day__sub">{group.subtitle}</span> : null}
                </h3>
                <span className="aud2-day__count">{auditEventsLabel(group.items.length)}</span>
              </div>
              <ul className="aud2-day__list">
                {group.items.map((item) => (
                  <AuditRow key={item.id} item={item} />
                ))}
              </ul>
            </li>
          ))}
        </ul>
        <div className="aud2-foot">
          {hasNextPage ? (
            <button
              type="button"
              className="aud2-btn aud2-btn--secondary"
              onClick={onLoadMore}
              disabled={isFetchingMore}
              aria-busy={isFetchingMore || undefined}
            >
              {isFetchingMore ? (
                <Loader2 aria-hidden="true" className="aud2-spin" />
              ) : (
                <ChevronDown aria-hidden="true" />
              )}
              {isFetchingMore ? 'Загружаем…' : 'Показать ещё'}
            </button>
          ) : (
            <p className="aud2-foot__all">Показаны все записи по выбранным фильтрам.</p>
          )}
          <p className="aud2-foot__count">
            Всего загружено: {items.length} {pluralRu(items.length, 'событие', 'события', 'событий')}
          </p>
        </div>
        {searching ? (
          <p className="aud2-foot__note">
            Поиск идёт только по загруженным страницам
            {hasNextPage ? ': в журнале есть ещё записи — загрузите следующую страницу, чтобы искать по ним.' : '.'}
          </p>
        ) : null}
      </>
    )
  }

  return (
    <div className="aud2" data-screen="audit">
      <AuditHero
        now={now}
        isForbidden={false}
        activeCount={activeCount}
        counter={heroCounter}
        isRefreshing={isRefreshing}
        refreshDisabled={isPending || isFetchingMore}
        onRefresh={onRefresh}
      />

      <aside className="aud2-notice" aria-label="Правила журнала">
        <span className="aud2-notice__icon" aria-hidden="true">
          <Info />
        </span>
        <div className="aud2-notice__body">
          <p className="aud2-notice__title">Только чтение: записи не редактируются и не удаляются</p>
          <p className="aud2-notice__text">
            Журнал append-only: в этом срезе доступно только чтение — редактирования и удаления записей нет. Экспорт аудита
            не реализован.
          </p>
        </div>
      </aside>

      <section className="aud2-sheet" aria-labelledby="aud2-events-title">
        <div className="aud2-sheet__head">
          <div className="aud2-sheet__heading">
            <h2 className="aud2-sheet__title" id="aud2-events-title">
              События
            </h2>
            <p className="aud2-sheet__lead">
              Свежие сверху. Раскройте «Показать данные», чтобы увидеть metadata без секретов. Поиск идёт по уже загруженным
              страницам и не меняет запрос к серверу.
            </p>
          </div>
          <p className="aud2-sheet__summary" aria-live="polite">
            {summaryText}
          </p>
        </div>

        <div className="aud2-toolbar">
          <div className="aud2-search">
            <label className="aud2-sr-only" htmlFor="aud2-q">
              Поиск по загруженным событиям
            </label>
            <Search aria-hidden="true" className="aud2-search__icon" />
            <input
              ref={searchRef}
              id="aud2-q"
              name="auditSearch"
              type="search"
              className="aud2-search__input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder="Действие, код, объект, автор"
              autoComplete="off"
              enterKeyHint="search"
            />
            {query ? (
              <button type="button" className="aud2-search__clear" aria-label="Очистить поиск" onClick={clearSearch}>
                <X aria-hidden="true" />
              </button>
            ) : (
              <kbd className="aud2-kbd aud2-search__kbd" aria-hidden="true">
                /
              </kbd>
            )}
          </div>
          <div className="aud2-toolbar__actions">
            <button
              type="button"
              className="aud2-btn aud2-btn--secondary aud2-btn--sm"
              onClick={onResetFilters}
              disabled={activeCount === 0}
            >
              <FilterX aria-hidden="true" />
              Сбросить фильтры
            </button>
          </div>
        </div>

        <div className="aud2-filters" role="group" aria-label="Фильтры журнала">
          <div className="aud2-field">
            <label className="aud2-field__label" htmlFor="audit-action">
              Действие
            </label>
            <div className="aud2-select">
              <select
                id="audit-action"
                className="aud2-input aud2-select__control"
                value={filters.action}
                onChange={(event) => patch({ action: event.target.value })}
              >
                <option value="">Все действия</option>
                {AUDIT_ACTION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <ChevronDown aria-hidden="true" className="aud2-select__chevron" />
            </div>
          </div>

          <div className="aud2-field">
            <label className="aud2-field__label" htmlFor="audit-entity">
              Сущность
            </label>
            <div className="aud2-select">
              <select
                id="audit-entity"
                className="aud2-input aud2-select__control"
                value={filters.entity}
                onChange={(event) => patch({ entity: event.target.value })}
              >
                <option value="">Все сущности</option>
                {AUDIT_ENTITY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <ChevronDown aria-hidden="true" className="aud2-select__chevron" />
            </div>
          </div>

          <div className="aud2-field">
            <label className="aud2-field__label" htmlFor="audit-actor">
              Сотрудник
            </label>
            <div className="aud2-select">
              <select
                id="audit-actor"
                className="aud2-input aud2-select__control"
                value={filters.actorUserId}
                onChange={(event) => patch({ actorUserId: event.target.value })}
              >
                <option value="">Все сотрудники</option>
                {actors.map((actor) => (
                  <option key={actor.id} value={actor.id}>
                    {actor.name}
                  </option>
                ))}
              </select>
              <ChevronDown aria-hidden="true" className="aud2-select__chevron" />
            </div>
          </div>

          <div className="aud2-period">
            <div className="aud2-field">
              <label className="aud2-field__label" htmlFor="audit-from">
                С даты
              </label>
              <input
                id="audit-from"
                className="aud2-input aud2-input--date"
                type="date"
                value={filters.from}
                onChange={(event) => patch({ from: event.target.value })}
                aria-invalid={periodError ? true : undefined}
                aria-describedby={periodError ? 'audit-period-error' : undefined}
              />
            </div>
            <div className="aud2-field">
              <label className="aud2-field__label" htmlFor="audit-to">
                По дату
              </label>
              <input
                id="audit-to"
                className="aud2-input aud2-input--date"
                type="date"
                value={filters.to}
                onChange={(event) => patch({ to: event.target.value })}
                aria-invalid={periodError ? true : undefined}
                aria-describedby={periodError ? 'audit-period-error' : undefined}
              />
            </div>
          </div>
        </div>

        {periodError ? (
          <p className="aud2-filters__error" id="audit-period-error" role="alert">
            {periodError}
          </p>
        ) : null}
        <p className="aud2-filters__note">
          Активных фильтров: {activeCount}. Период — включительно; даты трактуются в зоне компании.
        </p>

        <div className="aud2-divider" aria-hidden="true" />

        {body}
      </section>
    </div>
  )
}

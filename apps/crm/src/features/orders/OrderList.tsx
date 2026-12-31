import { ChevronDown, Inbox, Search, SearchX, TriangleAlert } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'

import { ORDER_STATUS_META, pluralOrders } from '../../lib/order-model'
import type { OrderStatus, OrderSummaryDto } from '../../lib/orders-api'
import { OrdersV2Board } from './OrdersV2Board'
import { OrdersV2Hero } from './OrdersV2Hero'
import {
  ORDERS_V2_DEFAULT_SORT,
  ORDERS_V2_SORT_LABELS,
  ORDERS_V2_SORTS,
  isOrdersV2Sort,
  sortOrdersV2,
  summarizeOrdersV2,
  type OrdersV2Sort,
} from './OrdersV2Model'
import { OrdersV2Registry, OrdersV2Skeleton } from './OrdersV2Registry'
import { useOrdersV2Compact } from './OrdersV2Viewport'
import { ORDER_FILTER_STATUSES } from './queries'

import './orders-v2.css'

export interface OrderRegistryFilters {
  status?: OrderStatus
  search: string
}

export interface OrderListProps {
  orders: readonly OrderSummaryDto[]
  filters: OrderRegistryFilters
  isPending: boolean
  isFetching: boolean
  error: unknown
  /** Действие пустого реестра, доступное текущей роли. */
  emptyAction?: ReactNode
  /** Текст пустого реестра: без подсказок, которые роли недоступны. */
  emptyHint?: string
  /** Кнопки-ссылки hero («Подобрать запчасть», «Корзина») с учётом прав роли. */
  headerActions?: ReactNode
  onChangeFilters: (filters: OrderRegistryFilters) => void
  onRetry: () => void
  /** Вернулась полная страница — можно запросить следующую порцию. */
  canLoadMore?: boolean
  onLoadMore?: () => void
}

/**
 * Реестр заказов v2 «Сигнальный лист»: hero со счётчиком загруженного и
 * реальным временем, табло честных счётчиков выборки, поиск/статус/сортировка,
 * плотная таблица (≥ 1200 px) или карточки, честные loading/error/empty.
 * Фильтры, URL, запросы, пагинация и права остались прежними.
 */
export function OrderList({
  orders,
  filters,
  isPending,
  isFetching,
  error,
  emptyAction,
  emptyHint,
  headerActions,
  onChangeFilters,
  onRetry,
  canLoadMore = false,
  onLoadMore,
}: OrderListProps) {
  const [sort, setSort] = useState<OrdersV2Sort>(ORDERS_V2_DEFAULT_SORT)
  const compact = useOrdersV2Compact()
  const sortedOrders = useMemo(() => sortOrdersV2(orders, sort), [orders, sort])
  const summary = useMemo(() => summarizeOrdersV2(orders), [orders])

  const searchTerm = filters.search.trim()
  const hasActiveFilters = Boolean(searchTerm || filters.status)
  const hasError = Boolean(error)
  const showRows = !isPending && !hasError && orders.length > 0
  const updating = isFetching && !isPending

  const activeLabels: string[] = []
  if (searchTerm) activeLabels.push(`поиск «${searchTerm}»`)
  if (filters.status) activeLabels.push(`статус «${ORDER_STATUS_META[filters.status].label}»`)

  const resultMeta = isPending
    ? 'загружаем реестр…'
    : hasError
      ? 'реестр недоступен'
      : `показано ${pluralOrders(orders.length)}${updating ? ' · обновляем…' : ''}`

  function resetFilters(): void {
    onChangeFilters({ search: '', status: undefined })
  }

  return (
    <div className="ov">
      <OrdersV2Hero
        loadedCount={orders.length}
        canLoadMore={canLoadMore && !isPending && !hasError}
        isPending={isPending}
        isError={hasError}
        actions={headerActions}
      />

      {showRows || isPending ? <OrdersV2Board summary={isPending ? null : summary} /> : null}

      <section className="ov-sheet" aria-labelledby="ov-registry-title" aria-busy={updating || undefined}>
        <div className="ov-sheet__head">
          <h2 className="ov-sheet__title" id="ov-registry-title">
            Реестр заказов
          </h2>
          <p className="ov-sheet__meta" role="status" aria-live="polite">
            {resultMeta}
          </p>
        </div>

        <div className="ov-toolbar">
          <div className="ov-toolbar__fields">
            <label className="ov-field ov-field--search">
              <span className="ov-field__label">Поиск</span>
              <span className="ov-search">
                <Search aria-hidden="true" className="ov-search__icon" />
                <input
                  type="text"
                  name="orderSearch"
                  className="ov-input"
                  value={filters.search}
                  onChange={(event) => onChangeFilters({ ...filters, search: event.target.value })}
                  placeholder="Номер, имя или телефон клиента"
                  aria-label="Поиск по заказам"
                  autoComplete="off"
                  spellCheck={false}
                />
              </span>
            </label>

            <label className="ov-field">
              <span className="ov-field__label">Статус</span>
              <span className="ov-select-wrap">
                <select
                  className="ov-select"
                  value={filters.status ?? ''}
                  onChange={(event) =>
                    onChangeFilters({
                      ...filters,
                      status: event.target.value ? (event.target.value as OrderStatus) : undefined,
                    })
                  }
                  aria-label="Фильтр по статусу заказа"
                >
                  <option value="">Все статусы</option>
                  {ORDER_FILTER_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {ORDER_STATUS_META[status].label}
                    </option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="ov-select__chevron" />
              </span>
            </label>

            <label className="ov-field">
              <span className="ov-field__label">Сортировка</span>
              <span className="ov-select-wrap">
                <select
                  className="ov-select"
                  value={sort}
                  onChange={(event) => {
                    if (isOrdersV2Sort(event.target.value)) {
                      setSort(event.target.value)
                    }
                  }}
                  aria-label="Сортировка заказов"
                >
                  {ORDERS_V2_SORTS.map((value) => (
                    <option key={value} value={value}>
                      {ORDERS_V2_SORT_LABELS[value]}
                    </option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="ov-select__chevron" />
              </span>
            </label>
          </div>
        </div>

        {hasActiveFilters ? (
          <p className="ov-active">
            <span className="ov-active__label">Активно:</span>{' '}
            <strong className="ov-active__value">{activeLabels.join(' · ')}</strong>
            <button type="button" className="ov-linkbtn" onClick={resetFilters}>
              Сбросить фильтры
            </button>
          </p>
        ) : null}

        {isPending ? (
          <OrdersV2Skeleton cards={compact} />
        ) : hasError ? (
          <div className="ov-state ov-state--error" role="alert">
            <span className="ov-state__icon" aria-hidden="true">
              <TriangleAlert className="ov-ico" />
            </span>
            <div className="ov-state__body">
              <p className="ov-state__title">Не удалось загрузить заказы</p>
              <p className="ov-state__text">Проверьте соединение с сервером и повторите попытку.</p>
              <div className="ov-state__actions">
                <button type="button" className="ov-btn ov-btn--secondary ov-btn--sm" onClick={onRetry}>
                  Повторить
                </button>
              </div>
            </div>
          </div>
        ) : orders.length === 0 ? (
          <div className="ov-state ov-state--empty" role="status">
            <span className="ov-state__icon" aria-hidden="true">
              {hasActiveFilters ? <SearchX className="ov-ico" /> : <Inbox className="ov-ico" />}
            </span>
            <div className="ov-state__body">
              <p className="ov-state__title">{hasActiveFilters ? 'Заказы не найдены' : 'Заказов пока нет'}</p>
              <p className="ov-state__text">
                {hasActiveFilters
                  ? 'Под выбранные условия ничего не подходит. Сбросьте фильтры или измените поиск.'
                  : (emptyHint ??
                    'Первый заказ создаётся из корзины: выберите позиции в проценке и оформите заказ клиенту.')}
              </p>
              {hasActiveFilters ? (
                <div className="ov-state__actions">
                  <button type="button" className="ov-btn ov-btn--secondary ov-btn--sm" onClick={resetFilters}>
                    Сбросить фильтры
                  </button>
                </div>
              ) : emptyAction ? (
                <div className="ov-state__actions">{emptyAction}</div>
              ) : null}
            </div>
          </div>
        ) : (
          <OrdersV2Registry orders={sortedOrders} cards={compact} />
        )}

        {showRows ? (
          <div className="ov-sheet__foot">
            {canLoadMore && onLoadMore ? (
              <div className="ov-more">
                <p className="ov-more__hint">
                  Загружено {pluralOrders(orders.length)} · можно запросить следующую порцию
                </p>
                <button
                  type="button"
                  className="ov-btn ov-btn--secondary ov-btn--sm"
                  onClick={onLoadMore}
                  disabled={isFetching}
                  aria-busy={isFetching || undefined}
                >
                  {isFetching ? 'Загружаем…' : 'Показать ещё'}
                </button>
              </div>
            ) : null}
            <p className="ov-sheet__note">
              Суммы — розничные; закупочные цены видны не всем ролям. Сортировка применяется к загруженным
              заказам
              {canLoadMore ? '; «Показать ещё» расширит выборку.' : '.'}
            </p>
          </div>
        ) : null}
      </section>
    </div>
  )
}

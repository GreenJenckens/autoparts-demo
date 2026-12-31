import { ChevronDown, Images, RotateCw, Search, SlidersHorizontal, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { RequirePermission } from '../../components/RequirePermission'
import { ApiError } from '../../lib/api'
import { useSession } from '../../lib/session'
import { AvitoPhotosTab } from './AvitoPhotosTab'
import {
  describePhotoLibraryError,
  type PhotoLibraryItemDto,
  type PhotoLibraryQuery,
} from './api'
import {
  PhotoLibraryV2Board,
  PhotoLibraryV2Card,
  PhotoLibraryV2Hero,
  PhotoLibraryV2Notice,
  PhotoLibraryV2PreviewDialog,
  PhotoLibraryV2Rights,
  PhotoLibraryV2Skeleton,
  PhotoLibraryV2State,
  PhotoLibraryV2Tabs,
  formatCount,
  pluralCount,
  type PhotoLibraryTab,
} from './PhotoLibraryV2'
import {
  usePhotoLibraryBrandsQuery,
  usePhotoLibraryBrowseQuery,
  usePhotoLibraryStatsQuery,
} from './queries'

const SEARCH_DEBOUNCE_MS = 300

function PhotoLibraryContent() {
  const session = useSession()
  const role = session.status === 'authenticated' ? session.user.role : null
  const [searchInput, setSearchInput] = useState('')
  const [q, setQ] = useState('')
  const [brand, setBrand] = useState('')
  const [sort, setSort] = useState<'new' | 'brand'>('new')
  const [selected, setSelected] = useState<PhotoLibraryItemDto | null>(null)
  const [activeTab, setActiveTab] = useState<PhotoLibraryTab>('library')

  const statsQuery = usePhotoLibraryStatsQuery()
  const brandsQuery = usePhotoLibraryBrandsQuery('')
  const browseQuery = usePhotoLibraryBrowseQuery({ q, brand, sort, limit: 48 })

  useEffect(() => {
    const timeout = window.setTimeout(() => setQ(searchInput.trim()), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timeout)
  }, [searchInput])

  const items = useMemo(
    () => (browseQuery.data?.pages ?? []).flatMap((page) => page.items),
    [browseQuery.data],
  )
  const firstPage = browseQuery.data?.pages[0]
  const total = firstPage?.total ?? 0

  // Причина ошибки в UI: PHOTO_LIBRARY_NOT_CONFIGURED/502 и т.п. — честный текст.
  const errorDescription = browseQuery.error ? describePhotoLibraryError(browseQuery.error) : null
  const isNoAccess =
    browseQuery.error instanceof ApiError && (browseQuery.error.status === 403 || browseQuery.error.status === 401)
  const isRefreshing = Boolean(browseQuery.isFetching && !browseQuery.isFetchingNextPage)

  const stats = statsQuery.data
  const statsPending = Boolean(statsQuery.isPending)
  const statsError = Boolean(statsQuery.error)
  const statsLine = stats
    ? [
        `${formatCount(stats.objects)} фото`,
        pluralCount(stats.occurrences, 'вхождение', 'вхождения', 'вхождений'),
        pluralCount(stats.brands, 'бренд', 'бренда', 'брендов'),
        pluralCount(stats.sources, 'источник', 'источника', 'источников'),
      ].join(' · ')
    : statsPending
      ? 'сводка загружается…'
      : 'сводка не загружена'

  function resetFilters(): void {
    setSearchInput('')
    setQ('')
    setBrand('')
    setSort('new')
  }

  function refreshAll(): void {
    void statsQuery.refetch()
    void browseQuery.refetch()
    void brandsQuery.refetch()
  }

  return (
    <div className="ph2" data-screen="photo-library">
      <PhotoLibraryV2Hero
        role={role}
        stats={stats}
        statsPending={statsPending}
        isRefreshing={isRefreshing}
        onRefresh={refreshAll}
      />

      <PhotoLibraryV2Tabs activeTab={activeTab} onChange={setActiveTab} />

      <div
        role="tabpanel"
        id={`photo-panel-${activeTab}`}
        aria-labelledby={`photo-tab-${activeTab}`}
        tabIndex={0}
        className="ph2-panel"
      >
        {activeTab === 'library' ? (
          <>
            <PhotoLibraryV2Board stats={stats} isPending={statsPending} isError={statsError} />
            <PhotoLibraryV2Rights rights={stats?.rights} />
            <PhotoLibraryV2Notice />

            <section className="ph2-sheet" aria-labelledby="ph2-library-title">
              <header className="ph2-sheet__head">
                <div className="ph2-sheet__heading">
                  <p className="ph2-sheet__kicker">Фотобиблиотека</p>
                  <h2 id="ph2-library-title" className="ph2-sheet__title">
                    Каталог фотографий
                  </h2>
                </div>
                <p className="ph2-sheet__meta">{statsLine}</p>
              </header>

              <div className="ph2-toolbar">
                <label className="ph2-field ph2-toolbar__search">
                  <span className="ph2-field__label">Поиск по бренду или артикулу</span>
                  <span className="ph2-search">
                    <Search aria-hidden="true" className="ph2-search__icon" />
                    <input
                      type="search"
                      className="ph2-input"
                      value={searchInput}
                      onChange={(event) => setSearchInput(event.target.value)}
                      placeholder="например RU-H403 или RUSH"
                      aria-label="Поиск по фотобиблиотеке"
                      autoComplete="off"
                    />
                  </span>
                </label>

                <label className="ph2-field ph2-toolbar__brand">
                  <span className="ph2-field__label">Бренд</span>
                  <span className="ph2-select">
                    <select
                      className="ph2-select__control"
                      value={brand}
                      onChange={(event) => setBrand(event.target.value)}
                      aria-label="Фильтр по бренду фото"
                    >
                      <option value="">Все бренды</option>
                      {(brandsQuery.data?.items ?? []).map((entry) => (
                        <option key={entry.brand} value={entry.brand}>
                          {entry.brand} ({formatCount(entry.photos)})
                        </option>
                      ))}
                    </select>
                    <ChevronDown aria-hidden="true" className="ph2-select__chevron" />
                  </span>
                  {brandsQuery.isPending ? <span className="ph2-field__hint">Загружаем бренды…</span> : null}
                  {brandsQuery.error ? (
                    <span className="ph2-field__hint ph2-field__hint--warn">
                      Бренды не загружены — фильтр доступен вручную через поиск.
                    </span>
                  ) : null}
                </label>

                <label className="ph2-field ph2-toolbar__sort">
                  <span className="ph2-field__label">Сортировка</span>
                  <span className="ph2-select">
                    <select
                      className="ph2-select__control"
                      value={sort}
                      onChange={(event) => setSort(event.target.value === 'brand' ? 'brand' : 'new')}
                      aria-label="Сортировка фотобиблиотеки"
                    >
                      <option value="new">Сначала новые</option>
                      <option value="brand">По бренду</option>
                    </select>
                    <ChevronDown aria-hidden="true" className="ph2-select__chevron" />
                  </span>
                </label>

                <div className="ph2-toolbar__reset">
                  <button
                    type="button"
                    className="ph2-btn ph2-btn--ghost ph2-btn--sm"
                    onClick={resetFilters}
                    aria-label="Сбросить фильтры фотобиблиотеки"
                  >
                    <X aria-hidden="true" />
                    Сбросить
                  </button>
                </div>
              </div>

              <div className="ph2-summary">
                <p className="ph2-summary__main">
                  <SlidersHorizontal aria-hidden="true" className="ph2-summary__icon" />
                  <span className="ph2-summary__count">
                    Показано {formatCount(items.length)} из {formatCount(total)}
                  </span>
                  {q ? <span className="ph2-chip ph2-chip--filter">q: {q}</span> : null}
                  {brand ? <span className="ph2-chip ph2-chip--filter">brand: {brand}</span> : null}
                  {firstPage?.tookMs ? (
                    <span className="ph2-summary__server">сервер {firstPage.tookMs} мс</span>
                  ) : null}
                </p>
              </div>

              {browseQuery.isPending ? (
                <PhotoLibraryV2Skeleton />
              ) : isNoAccess ? (
                <PhotoLibraryV2State
                  kind="no-access"
                  title="Нет доступа к фотобиблиотеке"
                  description="Нужно право catalog:read; сервер вернул 401/403."
                />
              ) : browseQuery.isError ? (
                <PhotoLibraryV2State
                  kind="error"
                  title="Фотобиблиотека не загружена"
                  description={errorDescription ?? describePhotoLibraryError(browseQuery.error)}
                  actions={
                    <button
                      type="button"
                      className="ph2-btn ph2-btn--secondary ph2-btn--sm"
                      onClick={() => void browseQuery.refetch()}
                    >
                      Повторить
                    </button>
                  }
                />
              ) : items.length === 0 ? (
                <PhotoLibraryV2State
                  kind="empty"
                  title="Ничего не найдено"
                  description="Измените запрос или бренд. Библиотека не подставляет демонстрационные фото."
                  actions={
                    <button
                      type="button"
                      className="ph2-btn ph2-btn--secondary ph2-btn--sm"
                      onClick={resetFilters}
                    >
                      Сбросить фильтры
                    </button>
                  }
                />
              ) : (
                <div className="ph2-results">
                  <ul className="ph2-grid" aria-label="Фотографии">
                    {items.map((item) => (
                      <PhotoLibraryV2Card key={item.sha256} item={item} onOpen={() => setSelected(item)} />
                    ))}
                  </ul>
                  <div className="ph2-pager">
                    {browseQuery.hasNextPage ? (
                      <button
                        type="button"
                        className="ph2-btn ph2-btn--secondary"
                        onClick={() => void browseQuery.fetchNextPage()}
                        disabled={browseQuery.isFetchingNextPage}
                        aria-busy={browseQuery.isFetchingNextPage || undefined}
                      >
                        {browseQuery.isFetchingNextPage ? (
                          <RotateCw aria-hidden="true" className="ph2-spin" />
                        ) : null}
                        {browseQuery.isFetchingNextPage ? 'Загружаем ещё…' : 'Показать ещё'}
                      </button>
                    ) : (
                      <span className="ph2-pager__done">Это все фотографии по текущему фильтру.</span>
                    )}
                    {browseQuery.isFetchingNextPage ? (
                      <span className="ph2-pager__meta">
                        Показано {formatCount(items.length)} из {formatCount(total)}…
                      </span>
                    ) : null}
                  </div>
                </div>
              )}

              <p className="ph2-foot">
                <Images aria-hidden="true" />
                <span>
                  Фото не публикуются наружу: UI и Авито получают их через приватный прокси CRM. Ошибки сервера не
                  подменяются демо-фото.
                </span>
              </p>
            </section>
          </>
        ) : (
          <AvitoPhotosTab />
        )}
      </div>

      <PhotoLibraryV2PreviewDialog item={selected} onClose={() => setSelected(null)} />
    </div>
  )
}

/** /photo-library — приватная фотобиблиотека (catalog:read). */
export function PhotoLibraryPage() {
  return (
    <RequirePermission permission="catalog:read">
      <PhotoLibraryContent />
    </RequirePermission>
  )
}

// Тип нужен для совместимости с useInfiniteQuery/DTO при обновлении T3.
export type { PhotoLibraryQuery }

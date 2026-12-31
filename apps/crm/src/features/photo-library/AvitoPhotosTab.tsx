import * as Dialog from '@radix-ui/react-dialog'
import { ImageOff, RefreshCw, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { ApiError } from '../../lib/api'
import { formatShortDateTime } from '../../lib/format'
import {
  avitoPhotoThumbUrl,
  isAvitoProgressUnsupported,
  type AvitoPhotoProgressDto,
  type AvitoRecentPhotoDto,
} from './avito-progress-api'
import {
  ACTIVITY_FRESH_MS,
  AVITO_PROGRESS_SOURCE_ROWS,
  avitoSourceView,
  formatCoveragePercent,
  isProgressActive,
} from './avito-progress-model'
import { PhotoLibraryV2State, formatCount } from './PhotoLibraryV2'
import { useAvitoPhotoProgressQuery } from './queries'

function tagClass(tone: 'success' | 'warning' | 'neutral' | 'info'): string {
  if (tone === 'success') return 'ph2-tag ph2-tag--ok'
  if (tone === 'warning') return 'ph2-tag ph2-tag--warn'
  if (tone === 'info') return 'ph2-tag ph2-tag--info'
  return 'ph2-tag'
}

function ProgressSkeleton() {
  return (
    <div className="ph2-avito__skeleton" aria-busy="true" aria-label="Загрузка прогресса фото для Авито">
      {Array.from({ length: 4 }, (_, index) => (
        <span key={index} className="ph2-avito__skeleton-block" aria-hidden="true" />
      ))}
    </div>
  )
}

function RecentThumb({ photo, onOpen }: { photo: AvitoRecentPhotoDto; onOpen: () => void }) {
  const [failed, setFailed] = useState(false)
  const source = avitoSourceView(photo.source)

  return (
    <button
      type="button"
      onClick={onOpen}
      className="ph2-avito__recent-card"
      aria-label={`Открыть фото ${photo.brand} ${photo.article}, ${source.label}`}
    >
      <span className="ph2-avito__thumb">
        {failed ? (
          <span
            className="ph2-card__placeholder"
            role="img"
            aria-label={`Фото ${photo.brand} ${photo.article} недоступно`}
          >
            <ImageOff aria-hidden="true" />
            <span>Фото недоступно</span>
          </span>
        ) : (
          <img
            src={avitoPhotoThumbUrl(photo.thumbUrl)}
            alt={`Фото ${photo.brand} ${photo.article}`}
            loading="lazy"
            decoding="async"
            width={120}
            height={90}
            onError={() => setFailed(true)}
          />
        )}
      </span>
      <span className="ph2-avito__recent-body">
        <span className="ph2-avito__recent-title">
          {photo.brand} · {photo.article}
        </span>
        <span className="ph2-avito__recent-tags">
          <span className={tagClass(source.tone)}>{source.label}</span>
          {source.trustLabel ? (
            <span className={tagClass(source.trustTone ?? 'neutral')}>{source.trustLabel}</span>
          ) : null}
        </span>
      </span>
    </button>
  )
}

function RecentPhotoModal({ photo, onClose }: { photo: AvitoRecentPhotoDto | null; onClose: () => void }) {
  const source = photo ? avitoSourceView(photo.source) : null
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!photo) return
    const active = document.activeElement
    if (active instanceof HTMLElement) returnFocusRef.current = active
  }, [photo])

  return (
    <Dialog.Root
      open={photo !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="ph2-dialog__overlay" />
        <Dialog.Content
          className="ph2-dialog"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const target = returnFocusRef.current
            if (target && target.isConnected) target.focus()
          }}
        >
          <div className="ph2-dialog__head">
            <div className="ph2-dialog__heading">
              <p className="ph2-dialog__kicker">Фото для Авито · превью</p>
              <Dialog.Title className="ph2-dialog__title">
                {photo ? `${photo.brand} ${photo.article}` : 'Фото для Авито'}
              </Dialog.Title>
              <Dialog.Description className="ph2-dialog__desc">
                Фото показывается в CRM по данным фонового поиска; на Авито пометки о внешнем источнике не выгружаются.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="ph2-dialog__close" aria-label="Закрыть">
                <X aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>
          {photo && source ? (
            <>
              <div className="ph2-dialog__body">
                <img
                  src={avitoPhotoThumbUrl(photo.thumbUrl)}
                  alt={`Фото ${photo.brand} ${photo.article}`}
                  className="ph2-preview__img"
                  onError={(event) => {
                    event.currentTarget.style.display = 'none'
                  }}
                />
                <div className="ph2-avito__recent-tags">
                  <span className={tagClass(source.tone)}>{source.label}</span>
                  {source.trustLabel ? (
                    <span className={tagClass(source.trustTone ?? 'neutral')}>{source.trustLabel}</span>
                  ) : null}
                </div>
                {photo.fetchedAt ? (
                  <p className="ph2-dialog__note">Получено: {formatShortDateTime(photo.fetchedAt)}</p>
                ) : null}
                {photo.sha256 ? (
                  <p className="ph2-preview__sha">
                    <span className="ph2-preview__sha-label">SHA-256</span>
                    <code>{photo.sha256}</code>
                  </p>
                ) : null}
                {source.external ? (
                  <p className="ph2-dialog__warning">
                    Внешний источник — может быть недостоверным. Проверяйте применимость детали перед публикацией.
                  </p>
                ) : null}
              </div>
              <div className="ph2-dialog__foot">
                <button type="button" className="ph2-btn ph2-btn--secondary" onClick={onClose}>
                  Закрыть
                </button>
              </div>
            </>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/**
 * Вкладка «Фото для Авито»: прогресс фонового поиска фото и последние найденные
 * снимки. API может отсутствовать — показываем честное «сервер не поддерживает».
 */
export function AvitoPhotosTab() {
  const query = useAvitoPhotoProgressQuery(true)
  const [selected, setSelected] = useState<AvitoRecentPhotoDto | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ACTIVITY_FRESH_MS / 2)
    return () => window.clearInterval(timer)
  }, [])

  if (query.isPending) return <ProgressSkeleton />
  if (query.error instanceof ApiError && (query.error.status === 401 || query.error.status === 403)) {
    return (
      <div className="ph2-avito">
        <PhotoLibraryV2State
          kind="no-access"
          title="Нет доступа к прогрессу фото"
          description="Сервер вернул 401/403. Нужен доступ к фотобиблиотеке."
        />
      </div>
    )
  }
  if (query.error && isAvitoProgressUnsupported(query.error)) {
    return (
      <div className="ph2-avito">
        <PhotoLibraryV2State
          kind="info"
          title="Сервер не поддерживает прогресс фото для Авито"
          description="Эндпоинт /photo-library/avito-progress ещё не обновлён. Цифры не показываем, чтобы не подменять реальный прогресс."
        />
      </div>
    )
  }
  if (query.error) {
    return (
      <div className="ph2-avito">
        <PhotoLibraryV2State
          kind="error"
          title="Прогресс фото не загружен"
          description={
            query.error instanceof ApiError
              ? query.error.message
              : 'Не удалось получить прогресс фото для Авито.'
          }
          actions={
            <button type="button" className="ph2-btn ph2-btn--secondary ph2-btn--sm" onClick={() => void query.refetch()}>
              Повторить
            </button>
          }
        />
      </div>
    )
  }

  const data = query.data as AvitoPhotoProgressDto
  if (data.totalPairs === 0 && data.recent.length === 0 && !data.lastActivityAt && !data.feed) {
    return (
      <div className="ph2-avito">
        <PhotoLibraryV2State
          kind="empty"
          title="Пока нет данных о фото-фолбэке"
          description="Фото ищутся в фоне: наша библиотека → сайты поставщиков → Яндекс/Google. Как только появятся результаты, здесь будет прогресс и последние миниатюры."
          actions={
            <button
              type="button"
              className="ph2-btn ph2-btn--secondary ph2-btn--sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
              aria-busy={query.isFetching || undefined}
            >
              <RefreshCw aria-hidden="true" className={query.isFetching ? 'ph2-spin' : undefined} />
              {query.isFetching ? 'Обновляем' : 'Обновить'}
            </button>
          }
        />
      </div>
    )
  }

  const active = isProgressActive(data.lastActivityAt, now)
  const lastActivity = data.lastActivityAt ? formatShortDateTime(data.lastActivityAt) : 'нет данных'
  const feedCells: Array<{ label: string; value: string; date?: boolean }> = data.feed
    ? [
        { label: 'Объявлений', value: formatCount(data.feed.adsCount) },
        { label: 'С фото', value: formatCount(data.feed.photosCount) },
        { label: 'Без фото', value: formatCount(data.feed.photoMissing) },
        {
          label: 'Сгенерирован',
          value: data.feed.generatedAt ? (formatShortDateTime(data.feed.generatedAt) ?? '—') : '—',
          date: true,
        },
      ]
    : []

  return (
    <div className="ph2-avito">
      <section className="ph2-avito__sheet" aria-labelledby="ph2-avito-progress-title">
        <header className="ph2-avito__head">
          <div className="ph2-avito__heading">
            <p className="ph2-avito__kicker">Фото для Авито</p>
            <h2 className="ph2-avito__title" id="ph2-avito-progress-title">
              Прогресс фото для Авито
            </h2>
            <p className="ph2-avito__lead">
              Фоновый поиск фото по парам бренд+артикул. Источники: наша библиотека, сайты поставщиков, Яндекс и Google.
            </p>
          </div>
          <div className="ph2-avito__actions">
            <span className={`${tagClass(active ? 'success' : 'neutral')} ph2-avito__status`}>
              {active ? 'Прогрев идёт' : 'Прогрев не активен'}
            </span>
            <button
              type="button"
              className="ph2-btn ph2-btn--secondary ph2-btn--sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
              aria-busy={query.isFetching || undefined}
              aria-label="Обновить прогресс фото для Авито"
            >
              <RefreshCw aria-hidden="true" className={query.isFetching ? 'ph2-spin' : undefined} />
              {query.isFetching ? 'Обновляем' : 'Обновить'}
            </button>
          </div>
        </header>

        <div className="ph2-avito__coverage">
          <div className="ph2-avito__coverage-line">
            <span>
              Покрытие фото: <strong>{formatCoveragePercent(data.coveragePercent)}</strong>
            </span>
            <span>
              Найдено {formatCount(data.found)} из {formatCount(data.totalPairs)} позиций · Без фото:{' '}
              {formatCount(data.missing)} · Не найдено: {formatCount(data.notFound)}
            </span>
          </div>
          <div
            className="ph2-avito__track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(data.coveragePercent)}
            aria-label="Покрытие фото для Авито"
          >
            <div
              className="ph2-avito__fill"
              style={{ width: `${Math.min(100, Math.max(0, data.coveragePercent))}%` }}
            />
          </div>
        </div>

        <div className="ph2-avito__sources">
          {AVITO_PROGRESS_SOURCE_ROWS.map((row) => (
            <div key={row.key} className="ph2-avito__source">
              <p className="ph2-avito__source-label">
                <span className="ph2-avito__source-dot" style={{ backgroundColor: row.color }} aria-hidden="true" />
                {row.label}
              </p>
              <p className="ph2-avito__source-value">{formatCount(data.bySource[row.key])}</p>
            </div>
          ))}
        </div>

        <p className="ph2-avito__note">
          Последняя активность: {lastActivity} · последнее получение:{' '}
          {data.lastFetchedAt ? formatShortDateTime(data.lastFetchedAt) : 'нет данных'} · автообновление раз в 15
          секунд, пока вкладка открыта.
        </p>
      </section>

      <section className="ph2-avito__sheet" aria-labelledby="ph2-avito-feed-title">
        <header className="ph2-avito__head">
          <div className="ph2-avito__heading">
            <p className="ph2-avito__kicker">Витрина</p>
            <h2 className="ph2-avito__title" id="ph2-avito-feed-title">
              Фид Авито
            </h2>
          </div>
        </header>
        {data.feed ? (
          <ul className="ph2-avito__feed">
            {feedCells.map((cell) => (
              <li key={cell.label} className="ph2-avito__feed-cell">
                <span className="ph2-avito__feed-label">{cell.label}</span>
                <span className={cell.date ? 'ph2-avito__feed-value ph2-avito__feed-value--date' : 'ph2-avito__feed-value'}>
                  {cell.value}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="ph2-avito__empty">
            Фид Авито ещё не сгенерирован — статистика появится после первой генерации.
          </p>
        )}
      </section>

      <section className="ph2-avito__sheet" aria-labelledby="ph2-avito-recent-title">
        <header className="ph2-avito__head">
          <div className="ph2-avito__heading">
            <p className="ph2-avito__kicker">Последние находки</p>
            <h2 className="ph2-avito__title" id="ph2-avito-recent-title">
              Последние фото
            </h2>
            <p className="ph2-avito__lead">
              До 24 последних найденных фото. Внешние источники помечены в CRM; на Авито эта пометка не выгружается.
            </p>
          </div>
        </header>
        {data.recent.length === 0 ? (
          <p className="ph2-avito__empty">Последних фото пока нет.</p>
        ) : (
          <ul className="ph2-avito__recent" aria-label="Последние фото для Авито">
            {data.recent.map((photo) => (
              <li key={`${photo.brand}:${photo.article}:${photo.source}`} className="ph2-avito__recent-item">
                <RecentThumb photo={photo} onOpen={() => setSelected(photo)} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <RecentPhotoModal photo={selected} onClose={() => setSelected(null)} />
    </div>
  )
}

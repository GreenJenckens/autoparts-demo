import * as Dialog from '@radix-ui/react-dialog'
import {
  Clock3,
  Download,
  ImageOff,
  Images,
  Loader2,
  RotateCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import { handleTabKeyDown } from '../../components/tabs-nav'
import { ROLE_LABELS, type Role } from '../../lib/rbac'
import {
  photoOriginalUrl,
  photoThumbUrl,
  type PhotoLibraryItemDto,
  type PhotoLibraryStatsDto,
} from './api'

import './photos-v2.css'

// ── Общие подписи и форматирование (презентация, без бизнес-логики) ──────────

const CONFIDENCE_LABELS: Record<string, string> = {
  published_catalogue_number: 'каталожный номер',
  filename_convention: 'из имени файла',
  manual_confirmed: 'вручную подтверждено',
}

const RIGHTS_LABELS: Record<string, string> = {
  unverified: 'открытый каталог производителя',
  verified: 'права подтверждены',
  restricted: 'ограниченные права',
}

const RIGHTS_ORDER: readonly string[] = ['unverified', 'verified', 'restricted']

export function confidenceLabel(value: string): string {
  return CONFIDENCE_LABELS[value] ?? value
}

export function rightsLabel(value: string): string {
  return RIGHTS_LABELS[value] ?? value
}

/** Технический source-флаг unverified = фото из открытого каталога, а не запрет. */
export function rightsDisplay(values: readonly string[]): string {
  if (values.length === 0) return 'источник не указан'
  if (values.every((value) => value === 'unverified')) return 'открытый каталог производителя'
  return values.map(rightsLabel).join(', ')
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat('ru-RU').format(value)
}

/** Русская форма числительного: 1 вхождение, 2 вхождения, 5 вхождений. */
export function pluralCount(value: number, one: string, few: string, many: string): string {
  const abs = Math.abs(value)
  const tens = abs % 100
  const units = abs % 10
  if (tens > 10 && tens < 20) return `${formatCount(value)} ${many}`
  if (units > 1 && units < 5) return `${formatCount(value)} ${few}`
  if (units === 1) return `${formatCount(value)} ${one}`
  return `${formatCount(value)} ${many}`
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '—'
  if (size < 1024) return `${size} Б`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1).replace('.', ',')} КБ`
  return `${(size / (1024 * 1024)).toFixed(2).replace('.', ',')} МБ`
}

export function formatDimensions(width: number, height: number): string {
  return width > 0 && height > 0 ? `${formatCount(width)}×${formatCount(height)}` : 'размер неизвестен'
}

/** Реальное время статистики библиотеки (updatedAt) в локальном времени браузера. */
export function formatStatsUpdatedAt(value: string | null | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

function formatCreatedAt(value: string): string {
  const formatted = formatStatsUpdatedAt(value)
  return formatted ?? '—'
}

export interface RightsBreakdownEntry {
  key: string
  label: string
  count: number
}

/** Разбивка прав из stats.rights: только реальные непустые значения, без выдуманных категорий. */
export function rightsBreakdown(rights: Record<string, number> | undefined): RightsBreakdownEntry[] {
  if (!rights) return []
  const order = (key: string): number => {
    const index = RIGHTS_ORDER.indexOf(key)
    return index === -1 ? RIGHTS_ORDER.length : index
  }
  return Object.entries(rights)
    .filter(([, count]) => Number.isFinite(count) && count > 0)
    .sort(([left], [right]) => order(left) - order(right) || left.localeCompare(right))
    .map(([key, count]) => ({ key, label: rightsLabel(key), count }))
}

// ── Hero ─────────────────────────────────────────────────────────────────────

export interface PhotoLibraryV2HeroProps {
  role: Role | null
  stats: PhotoLibraryStatsDto | undefined
  statsPending: boolean
  isRefreshing: boolean
  onRefresh: () => void
}

/**
 * Шапка станции «Витрина»: H1, реальные счётчики/время сводки и часы браузера.
 * Никаких выдуманных смен, номеров или количества фото, пока сводка не пришла.
 */
export function PhotoLibraryV2Hero({
  role,
  stats,
  statsPending,
  isRefreshing,
  onRefresh,
}: PhotoLibraryV2HeroProps) {
  const now = useMinuteClock()
  const clock = formatShellClock(now)
  const updatedAt = formatStatsUpdatedAt(stats?.updatedAt)
  const summaryChip = stats
    ? `${formatCount(stats.objects)} фото · ${updatedAt ? `сводка на ${updatedAt}` : 'время сводки не указано'}`
    : statsPending
      ? 'сводка загружается…'
      : 'сводка недоступна'

  return (
    <header className="ph2-hero">
      <div className="ph2-hero__main">
        <p className="ph2-hero__kicker">
          <span className="ph2-hero__tick" aria-hidden="true" />
          <span>Витрина</span>
          {role ? (
            <>
              <span className="ph2-hero__dot" aria-hidden="true">
                ·
              </span>
              <span>{ROLE_LABELS[role]}</span>
            </>
          ) : null}
        </p>
        <div className="ph2-hero__title-row">
          <h1 className="ph2-hero__title">Фотобиблиотека</h1>
          <span className="ph2-chip ph2-chip--summary">
            <Images aria-hidden="true" />
            <span>{summaryChip}</span>
          </span>
        </div>
        <p className="ph2-hero__lede">
          Поиск фото по бренду или артикулу из локального фото-каталога. Миниатюры и оригиналы отдаются только через
          приватный прокси CRM — публичного URL нет.
        </p>
        <p className="ph2-hero__meta">
          <span className="ph2-hero__clock">
            <Clock3 aria-hidden="true" />
            <time dateTime={now.toISOString()}>
              сейчас {clock.period}, {clock.fullDate} · {clock.time}
            </time>
          </span>
          <span className="ph2-hero__dot" aria-hidden="true">
            ·
          </span>
          <span>часовой пояс {clock.timeZone}</span>
          <span className="ph2-hero__dot" aria-hidden="true">
            ·
          </span>
          <span>доступ: просмотр и скачивание (catalog:read)</span>
        </p>
      </div>
      <div className="ph2-hero__actions">
        <button
          type="button"
          className="ph2-btn ph2-btn--secondary"
          onClick={onRefresh}
          disabled={isRefreshing}
          aria-busy={isRefreshing || undefined}
          aria-label={isRefreshing ? 'Обновляем… фотобиблиотеку' : 'Обновить фотобиблиотеку'}
        >
          <RotateCw aria-hidden="true" className={isRefreshing ? 'ph2-spin' : undefined} />
          <span>{isRefreshing ? 'Обновляем…' : 'Обновить'}</span>
        </button>
      </div>
    </header>
  )
}

// ── Вкладки ──────────────────────────────────────────────────────────────────

export type PhotoLibraryTab = 'library' | 'avito'

const PHOTO_LIBRARY_TABS: ReadonlyArray<{ id: PhotoLibraryTab; label: string }> = [
  { id: 'library', label: 'Библиотека' },
  { id: 'avito', label: 'Фото для Авито' },
]

export function PhotoLibraryV2Tabs({
  activeTab,
  onChange,
}: {
  activeTab: PhotoLibraryTab
  onChange: (tab: PhotoLibraryTab) => void
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const tabs = PHOTO_LIBRARY_TABS

  return (
    <div role="tablist" aria-label="Разделы фотобиблиотеки" className="ph2-tabs">
      {tabs.map((tab, index) => {
        const selectedTab = activeTab === tab.id
        return (
          <button
            key={tab.id}
            ref={(node) => {
              tabRefs.current[index] = node
            }}
            type="button"
            role="tab"
            id={`photo-tab-${tab.id}`}
            aria-selected={selectedTab}
            aria-controls={`photo-panel-${tab.id}`}
            tabIndex={selectedTab ? 0 : -1}
            onClick={() => onChange(tab.id)}
            onKeyDown={(event) =>
              handleTabKeyDown(event, index, tabs.length, (nextIndex) => {
                const next = tabs[nextIndex]
                if (next) onChange(next.id)
              }, tabRefs)
            }
            className="ph2-tab"
          >
            <span>{tab.label}</span>
          </button>
        )
      })}
    </div>
  )
}

// ── Тёмное табло реальных агрегатов ──────────────────────────────────────────

export function PhotoLibraryV2Board({
  stats,
  isPending,
  isError,
}: {
  stats: PhotoLibraryStatsDto | undefined
  isPending: boolean
  isError: boolean
}) {
  const showSkeleton = isPending && !stats
  const cells: ReadonlyArray<{ key: string; label: string; value: number | undefined; note: ReactNode }> = [
    { key: 'objects', label: 'Фото', value: stats?.objects, note: 'объектов в фотобиблиотеке' },
    { key: 'occurrences', label: 'Вхождений', value: stats?.occurrences, note: 'вхождений в каталоге' },
    {
      key: 'brands',
      label: 'Брендов',
      value: stats?.brands,
      note: stats
        ? pluralCount(stats.articles, 'артикул', 'артикула', 'артикулов')
        : 'артикулов в библиотеке',
    },
    { key: 'sources', label: 'Источников', value: stats?.sources, note: 'источников фотографий' },
  ]

  return (
    <div
      className="ph2-board"
      role="group"
      aria-label="Сводка фотобиблиотеки"
      aria-busy={showSkeleton || undefined}
    >
      {cells.map((cell) => (
        <div key={cell.key} className="ph2-board__cell">
          <span className="ph2-board__label">{cell.label}</span>
          <span className="ph2-board__value">
            {showSkeleton ? (
              <span className="ph2-board__skeleton" aria-hidden="true" />
            ) : typeof cell.value === 'number' ? (
              formatCount(cell.value)
            ) : (
              '—'
            )}
          </span>
          <span className="ph2-board__note">
            {isError && !stats && !isPending ? 'сводка не загружена — обновите экран' : cell.note}
          </span>
        </div>
      ))}
    </div>
  )
}

/** Реальная разбивка прав из stats.rights; пустая — не рисуется. */
export function PhotoLibraryV2Rights({ rights }: { rights: Record<string, number> | undefined }) {
  const entries = rightsBreakdown(rights)
  if (entries.length === 0) return null
  return (
    <ul className="ph2-rights" aria-label="Права на фотографии в библиотеке">
      <li className="ph2-rights__lead">
        <ShieldCheck aria-hidden="true" />
        <span>Права в библиотеке:</span>
      </li>
      {entries.map((entry) => (
        <li key={entry.key} className="ph2-rights__item">
          <span>{entry.label}</span>
          <strong>{formatCount(entry.count)} фото</strong>
        </li>
      ))}
    </ul>
  )
}

// ── Уведомление о происхождении фото ─────────────────────────────────────────

export function PhotoLibraryV2Notice() {
  return (
    <aside className="ph2-notice" aria-label="О происхождении фотографий">
      <span className="ph2-notice__icon" aria-hidden="true">
        <ShieldCheck />
      </span>
      <p className="ph2-notice__text">
        <strong>Фотографии — из открытых каталогов производителей.</strong> Производители опубликовали их для загрузки в
        каталоги. Для публикации в Авито достаточно один раз подтвердить права владельца в профиле.
      </p>
    </aside>
  )
}

// ── Честные состояния ────────────────────────────────────────────────────────

export type PhotoLibraryV2StateKind = 'empty' | 'error' | 'no-access' | 'warning' | 'info' | 'loading'

const STATE_ICONS: Record<PhotoLibraryV2StateKind, typeof Search> = {
  empty: Search,
  error: TriangleAlert,
  'no-access': ShieldAlert,
  warning: TriangleAlert,
  info: ShieldCheck,
  loading: Loader2,
}

export function PhotoLibraryV2State({
  kind,
  title,
  description,
  actions,
  meta,
}: {
  kind: PhotoLibraryV2StateKind
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  meta?: ReactNode
}) {
  const Icon = STATE_ICONS[kind]
  return (
    <div
      className={`ph2-state ph2-state--${kind}`}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-busy={kind === 'loading' || undefined}
    >
      <span className="ph2-state__icon" aria-hidden="true">
        <Icon className={kind === 'loading' ? 'ph2-spin' : undefined} />
      </span>
      <div className="ph2-state__body">
        <p className="ph2-state__title">{title}</p>
        {description ? <p className="ph2-state__text">{description}</p> : null}
        {meta ? <p className="ph2-state__meta">{meta}</p> : null}
        {actions ? <div className="ph2-state__actions">{actions}</div> : null}
      </div>
    </div>
  )
}

// ── Скелетон и карточка фото ─────────────────────────────────────────────────

export function PhotoLibraryV2Skeleton() {
  return (
    <ul className="ph2-grid" aria-label="Загрузка фотографий" aria-busy="true">
      {Array.from({ length: 8 }, (_, index) => (
        <li key={index} className="ph2-skeleton" aria-hidden="true">
          <span className="ph2-skeleton__media" />
          <span className="ph2-skeleton__line ph2-skeleton__line--lg" />
          <span className="ph2-skeleton__line ph2-skeleton__line--md" />
          <span className="ph2-skeleton__line ph2-skeleton__line--sm" />
        </li>
      ))}
    </ul>
  )
}

export function PhotoLibraryV2Card({ item, onOpen }: { item: PhotoLibraryItemDto; onOpen: () => void }) {
  const [failed, setFailed] = useState(false)
  const brandText = item.brand.trim() || '—'
  const articleText = item.article.trim() || '—'
  const hasVerified = item.rightsStatus.includes('verified')
  const hasRestricted = item.rightsStatus.includes('restricted')

  return (
    <li className="ph2-grid__item">
      <button
        type="button"
        className="ph2-card"
        onClick={onOpen}
        aria-label={`Открыть фото ${item.brand} ${item.article}`}
        title={`${brandText} · ${articleText}`}
      >
        <span className="ph2-card__media">
          {failed ? (
            <span
              className="ph2-card__placeholder"
              role="img"
              aria-label={`Миниатюра ${item.brand} ${item.article} недоступна`}
            >
              <ImageOff aria-hidden="true" />
              <span>Фото недоступно</span>
            </span>
          ) : (
            <img
              src={photoThumbUrl(item.sha256, 320)}
              alt={`Фото ${item.brand} ${item.article}`}
              loading="lazy"
              decoding="async"
              width={320}
              height={240}
              onError={() => setFailed(true)}
            />
          )}
        </span>
        <span className="ph2-card__body">
          <span className="ph2-card__brand">{brandText}</span>
          <span className="ph2-card__article">{articleText}</span>
          <span className="ph2-card__meta">
            {formatDimensions(item.width, item.height)} · {formatBytes(item.size)}
          </span>
          <span className="ph2-card__tags">
            <span className="ph2-tag">{confidenceLabel(item.confidence)}</span>
            <span className={hasVerified ? 'ph2-tag ph2-tag--ok' : hasRestricted ? 'ph2-tag ph2-tag--warn' : 'ph2-tag'}>
              {rightsDisplay(item.rightsStatus)}
            </span>
            <span className="ph2-tag ph2-tag--count">вхождений: {formatCount(item.occurrences)}</span>
            {item.factoryOEVerified ? <span className="ph2-tag ph2-tag--ok">Factory OE подтверждён</span> : null}
          </span>
        </span>
      </button>
    </li>
  )
}

// ── Превью в модальном окне v2 ───────────────────────────────────────────────

function PreviewImage({ item }: { item: PhotoLibraryItemDto }) {
  const [stage, setStage] = useState<'original' | 'thumb' | 'failed'>('original')

  if (stage === 'failed') {
    return (
      <div
        className="ph2-preview__placeholder"
        role="img"
        aria-label={`Фото ${item.brand} ${item.article} недоступно`}
      >
        <ImageOff aria-hidden="true" />
        <span>Оригинал и миниатюра недоступны — фото-сервер не отдал файл</span>
      </div>
    )
  }

  const src = stage === 'original' ? photoOriginalUrl(item.sha256) : photoThumbUrl(item.sha256, 640)
  return (
    <img
      src={src}
      alt={`Фото ${item.brand} ${item.article}`}
      className="ph2-preview__img"
      onError={() => setStage((previous) => (previous === 'original' ? 'thumb' : 'failed'))}
    />
  )
}

export function PhotoLibraryV2PreviewDialog({
  item,
  onClose,
}: {
  item: PhotoLibraryItemDto | null
  onClose: () => void
}) {
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!item) return
    const active = document.activeElement
    if (active instanceof HTMLElement) returnFocusRef.current = active
  }, [item])

  const title = item ? `${item.brand} ${item.article}`.trim() || 'Фото' : 'Фото'

  return (
    <Dialog.Root
      open={item !== null}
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
            // Возврат фокуса на карточку-открыватель, а не в BODY.
            event.preventDefault()
            const target = returnFocusRef.current
            if (target && target.isConnected) target.focus()
          }}
        >
          <div className="ph2-dialog__head">
            <div className="ph2-dialog__heading">
              <p className="ph2-dialog__kicker">Фотобиблиотека · превью</p>
              <Dialog.Title className="ph2-dialog__title">{title}</Dialog.Title>
              <Dialog.Description className="ph2-dialog__desc">
                Фото доступно только через приватный прокси CRM; публичная ссылка не создаётся.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="ph2-dialog__close" aria-label="Закрыть">
                <X aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>
          {item ? (
            <>
              <div className="ph2-dialog__body">
                <PreviewImage key={item.sha256} item={item} />
                <dl className="ph2-preview__meta">
                  <div>
                    <dt>Бренд</dt>
                    <dd>{item.brand || '—'}</dd>
                  </div>
                  <div>
                    <dt>Артикул</dt>
                    <dd>{item.article || '—'}</dd>
                  </div>
                  <div>
                    <dt>Размеры</dt>
                    <dd>{formatDimensions(item.width, item.height)}</dd>
                  </div>
                  <div>
                    <dt>Размер файла</dt>
                    <dd>{formatBytes(item.size)}</dd>
                  </div>
                  <div>
                    <dt>Confidence</dt>
                    <dd>{confidenceLabel(item.confidence)}</dd>
                  </div>
                  <div>
                    <dt>Вхождений</dt>
                    <dd>{formatCount(item.occurrences)}</dd>
                  </div>
                  <div>
                    <dt>Права/источник</dt>
                    <dd>{rightsDisplay(item.rightsStatus)}</dd>
                  </div>
                  <div>
                    <dt>Factory OE</dt>
                    <dd>{item.factoryOEVerified ? 'да' : 'нет'}</dd>
                  </div>
                  <div>
                    <dt>Формат</dt>
                    <dd>{item.mime || '—'}</dd>
                  </div>
                  <div>
                    <dt>Добавлено</dt>
                    <dd>{formatCreatedAt(item.createdAt)}</dd>
                  </div>
                </dl>
                <div className="ph2-preview__sources">
                  <p className="ph2-preview__label">Source IDs</p>
                  {item.sourceIds.length > 0 ? (
                    <ul className="ph2-preview__source-list" aria-label="Источники фото">
                      {item.sourceIds.map((sourceId) => (
                        <li key={sourceId}>
                          <code>{sourceId}</code>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ph2-preview__empty">Источники не указаны.</p>
                  )}
                </div>
                <p className="ph2-preview__sha">
                  <span className="ph2-preview__sha-label">SHA-256</span>
                  <code>{item.sha256}</code>
                </p>
              </div>
              <div className="ph2-dialog__foot">
                <a
                  href={photoOriginalUrl(item.sha256)}
                  download={`photo-${item.sha256}.jpg`}
                  className="ph2-btn ph2-btn--primary"
                >
                  <Download aria-hidden="true" />
                  Скачать
                </a>
                <button type="button" className="ph2-btn ph2-btn--ghost" onClick={onClose}>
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

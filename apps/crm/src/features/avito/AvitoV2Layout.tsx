import { Clock3, Plus, RefreshCw, ShieldAlert } from 'lucide-react'
import type { ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import type { AvitoCapabilitiesDto, AvitoProfileDto } from '../../lib/avito-api'
import { describeAvitoError } from '../../lib/avito-api'
import { AVITO_HONEST_LIMITS, avitoCapabilityReason } from '../../lib/avito-model'
import { roleLabel, type Role } from '../../lib/rbac'
import {
  avitoSliceState,
  summarizeAvitoProfiles,
  type AvitoV2BoardCell,
  type AvitoV2QuerySlice,
} from './AvitoV2Model'

/** Тона чипов v2; маппятся из BadgeTone старой модели (success → ok, warning → warn). */
export type AvitoV2ChipTone = 'neutral' | 'outline' | 'accent' | 'ok' | 'warn' | 'danger' | 'info'

export function AvitoV2Chip({
  tone = 'neutral',
  dot = false,
  children,
}: {
  tone?: AvitoV2ChipTone
  dot?: boolean
  children: ReactNode
}) {
  return (
    <span className={`av2-chip av2-chip--${tone}`}>
      {dot ? <span className="av2-chip__dot" aria-hidden="true" /> : null}
      {children}
    </span>
  )
}

// ── Hero ─────────────────────────────────────────────────────────────────────

export interface AvitoV2HeroProps {
  role: Role
  profiles: AvitoV2QuerySlice<AvitoProfileDto[]>
  isRefreshing: boolean
  onRefresh: () => void
  onCreate: () => void
}

/**
 * Hero v2: надзаголовок, крупный заголовок «Авито», живое местное время,
 * роль и честный чип реальных счётчиков загруженных профилей.
 */
export function AvitoV2Hero({ role, profiles, isRefreshing, onRefresh, onCreate }: AvitoV2HeroProps) {
  const now = useMinuteClock()
  const clock = formatShellClock(now)

  const state = avitoSliceState(profiles)
  const summary = state === 'ready' ? summarizeAvitoProfiles(profiles.data ?? []) : null
  const chipState = state === 'ready' ? 'ready' : state === 'error' ? 'error' : 'pending'
  const chipLabel =
    state === 'ready' && summary
      ? `профилей ${summary.total} · включено ${summary.enabled} · активный XML ${summary.withActiveXml}`
      : state === 'error'
        ? 'профили недоступны'
        : 'загружаем профили…'

  return (
    <header className="av2-hero">
      <div className="av2-hero__main">
        <p className="av2-hero__kicker">
          <span className="av2-hero__tick" aria-hidden="true" />
          Витрина · XML-выгрузка
        </p>
        <div className="av2-hero__title-row">
          <h1 className="av2-hero__title">Авито</h1>
          <span className="av2-hero__chip" data-state={chipState} role="status">
            {chipLabel}
          </span>
        </div>
        <p className="av2-hero__lede">
          Профили XML-выгрузки, генерации с отчётом и запретами активации, активация и ссылка автозагрузки. Раздел
          только для владельца; XML — черновик до подтверждения официального контракта, публикация на Авито не
          выполняется.
        </p>
        <p className="av2-hero__meta">
          <span className="av2-hero__clock">
            <Clock3 aria-hidden="true" />
            <time dateTime={now.toISOString()}>
              {clock.time}, {clock.fullDate}
            </time>
          </span>
          <span aria-hidden="true" className="av2-hero__dot">
            ·
          </span>
          <span>местное время, {clock.timeZone}</span>
          <span aria-hidden="true" className="av2-hero__dot">
            ·
          </span>
          <span>роль: {roleLabel(role)}</span>
        </p>
      </div>
      <div className="av2-hero__actions">
        <button type="button" className="av2-btn av2-btn--primary" onClick={onCreate}>
          <Plus aria-hidden="true" />
          Новый профиль
        </button>
        <button
          type="button"
          className="av2-btn av2-btn--secondary"
          onClick={onRefresh}
          disabled={isRefreshing}
          aria-busy={isRefreshing || undefined}
          aria-label={isRefreshing ? 'Обновляем Авито' : 'Обновить Авито'}
        >
          <RefreshCw aria-hidden="true" className={isRefreshing ? 'av2-spin' : undefined} />
          {isRefreshing ? 'Обновляем' : 'Обновить'}
        </button>
      </div>
    </header>
  )
}

// ── Уведомление о черновике и возможностях API ───────────────────────────────

export interface AvitoV2CapabilitiesProps {
  capabilities: AvitoCapabilitiesDto | null
  pending: boolean
  error: unknown
  onRetry: () => void
  retrying: boolean
}

/**
 * Честный баннер: XML — черновик, публикация/расписание/автообновление не выполняются.
 * Рядом — реальные возможности выгрузки на Авито и честные причины их недоступности.
 */
export function AvitoV2Capabilities({ capabilities, pending, error, onRetry, retrying }: AvitoV2CapabilitiesProps) {
  const formatNumber = (value: number): string => value.toLocaleString('ru-RU')
  return (
    <section className="av2-notice av2-notice--warn" aria-labelledby="av2-draft-title">
      <span className="av2-notice__icon" aria-hidden="true">
        <ShieldAlert />
      </span>
      <div className="av2-notice__body">
        <p className="av2-notice__title" id="av2-draft-title">
          Только XML-черновик: публикация не выполняется
        </p>
        <p className="av2-notice__text">{AVITO_HONEST_LIMITS}</p>

        {capabilities ? (
          <ul className="av2-capchips" aria-label="Возможности и ограничения выгрузки на Авито">
            <li className="av2-capchip">
              <span className="av2-chip av2-chip--warn">Контракт не подтверждён</span>
              <span className="av2-capchip__note">{avitoCapabilityReason('contract', capabilities.contract.reason)}</span>
            </li>
            <li className="av2-capchip">
              <span className="av2-chip av2-chip--warn">Планировщик: недоступен</span>
              <span className="av2-capchip__note">{avitoCapabilityReason('scheduler', capabilities.scheduler.reason)}</span>
            </li>
            <li className="av2-capchip">
              <span className={`av2-chip ${capabilities.storage.ready ? 'av2-chip--ok' : 'av2-chip--warn'}`}>
                Хранилище: {capabilities.storage.ready ? 'готово' : 'недоступно'}
              </span>
              <span className="av2-capchip__note">{avitoCapabilityReason('storage', capabilities.storage.reason)}</span>
            </li>
            <li className="av2-capchip">
              <span className={`av2-chip ${capabilities.publicFeed.ready ? 'av2-chip--ok' : 'av2-chip--warn'}`}>
                Публичная лента: {capabilities.publicFeed.ready ? 'готова' : 'недоступна'}
              </span>
              <span className="av2-capchip__note">{avitoCapabilityReason('publicFeed', capabilities.publicFeed.reason)}</span>
            </li>
            <li className="av2-capchip">
              <span className="av2-chip av2-chip--neutral">Контракт: черновик</span>
            </li>
            <li className="av2-capchip">
              <span className="av2-chip av2-chip--accent">Лимит строк: {formatNumber(capabilities.maxRows)}</span>
              {capabilities.maxRows > 0 ? (
                <span className="av2-capchip__note">до {formatNumber(capabilities.maxRows)} строк в одной генерации</span>
              ) : null}
            </li>
          </ul>
        ) : error ? null : pending ? (
          <p className="av2-notice__loading" role="status">
            Загружаем возможности выгрузки на Авито…
          </p>
        ) : (
          <p className="av2-notice__text av2-notice__text--soft">
            Возможности не загружены — состояния скрывать не будем.
          </p>
        )}

        {error ? (
          <div className="av2-notice__error">
            <AvitoV2State
              kind="error"
              icon={<ShieldAlert />}
              title="Возможности не загружены"
              description={describeAvitoError(error)}
              actions={
                <button
                  type="button"
                  className="av2-btn av2-btn--secondary av2-btn--sm"
                  onClick={onRetry}
                  disabled={retrying}
                  aria-busy={retrying || undefined}
                >
                  <RefreshCw aria-hidden="true" className={retrying ? 'av2-spin' : undefined} />
                  Повторить
                </button>
              }
            />
          </div>
        ) : null}
      </div>
    </section>
  )
}

// ── Тёмное табло ─────────────────────────────────────────────────────────────

export function AvitoV2Board({ cells, loading }: { cells: AvitoV2BoardCell[]; loading: boolean }) {
  return (
    <section className="av2-board-wrap" aria-label="Сводка Авито по загруженным данным">
      <dl className="av2-board" aria-busy={loading || undefined}>
        {cells.map((cell) => (
          <div
            key={cell.key}
            className={`av2-board__cell${cell.tone ? ` av2-board__cell--${cell.tone}` : ''}`}
            data-cell={cell.key}
          >
            <dt className="av2-board__label">{cell.label}</dt>
            <dd className={`av2-board__value${cell.value === null ? ' av2-board__value--empty' : ''}`}>
              {cell.value === undefined ? (
                <span className="av2-board__skel" aria-hidden="true" />
              ) : cell.value === null ? (
                '—'
              ) : (
                cell.value
              )}
            </dd>
            <dd className="av2-board__note">{cell.note}</dd>
          </div>
        ))}
      </dl>
      <p className="av2-board__caption">
        Срез по загруженным ответам API: профили, их активные генерации и лента генераций выбранного профиля (до 50).
        Это не итог по всей базе; публикация на Авито не выполняется.
      </p>
    </section>
  )
}

// ── Честные состояния и скелет загрузки ──────────────────────────────────────

export type AvitoV2StateKind = 'empty' | 'error' | 'info' | 'warning'

export function AvitoV2State({
  kind,
  icon,
  title,
  description,
  meta,
  actions,
  className,
}: {
  kind: AvitoV2StateKind
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <div
      className={`av2-state av2-state--${kind}${className ? ` ${className}` : ''}`}
      role={kind === 'error' ? 'alert' : 'status'}
    >
      {icon ? (
        <span className="av2-state__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <div className="av2-state__body">
        <p className="av2-state__title">{title}</p>
        {description ? <p className="av2-state__text">{description}</p> : null}
        {meta ? <p className="av2-state__meta">{meta}</p> : null}
        {actions ? <div className="av2-state__actions">{actions}</div> : null}
      </div>
    </div>
  )
}

/** Скелет загрузки в форме строк: те же габариты, без выдуманных значений. */
export function AvitoV2Skeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div className="av2-skel" role="status" aria-live="polite">
      <span className="av2-sr-only">{label}</span>
      <div className="av2-skel__rows" aria-hidden="true">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="av2-skel__row">
            <span className="av2-skel__bar av2-skel__bar--icon" />
            <span className="av2-skel__lines">
              <span className="av2-skel__bar av2-skel__bar--title" />
              <span className="av2-skel__bar av2-skel__bar--text" />
            </span>
            <span className="av2-skel__bar av2-skel__bar--pill" />
          </div>
        ))}
      </div>
    </div>
  )
}

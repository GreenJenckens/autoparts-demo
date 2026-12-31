import { CircleAlert, Loader2, LogOut, MonitorSmartphone, RotateCw, ShieldCheck } from 'lucide-react'

import { describeSettingsError } from '../../lib/settings-api'
import { toSessionView, type SessionDto, type SessionView } from '../../lib/settings-model'
import { Set2State } from './SettingsV2Layout'

export interface SessionsTabProps {
  sessions: readonly SessionDto[]
  isPending: boolean
  error: unknown
  actionError: string | null
  notice: string | null
  revokingId: string | null
  revokingOthers: boolean
  onRetry: () => void
  onRevoke: (session: SessionView) => void
  onRevokeOthers: () => void
}

function SessionRow({
  session,
  revoking,
  onRevoke,
}: {
  session: SessionView
  revoking: boolean
  onRevoke: (session: SessionView) => void
}) {
  return (
    <li className="set2-row">
      <span aria-hidden="true" className="set2-icon-tile">
        <MonitorSmartphone />
      </span>
      <div className="set2-row__main">
        <p className="set2-row__title">
          <span className="set2-row__name">{session.browserLabel}</span>
          {session.current ? (
            <span className="set2-badge set2-badge--ok">
              <span aria-hidden="true" className="set2-badge__dot" />
              текущая
            </span>
          ) : null}
        </p>
        <p className="set2-row__meta">
          Начата: {session.createdAtLabel} · IP: {session.ipLabel}
        </p>
        {session.expiresAtLabel ? (
          <p className="set2-row__meta">Действует до: {session.expiresAtLabel}</p>
        ) : null}
      </div>
      <div className="set2-row__side">
        {session.current ? (
          <span className="set2-row__lock">
            <ShieldCheck aria-hidden="true" />
            нельзя отозвать — используйте «Выйти»
          </span>
        ) : (
          <button
            type="button"
            className="set2-btn set2-btn--secondary set2-btn--sm"
            onClick={() => onRevoke(session)}
            disabled={revoking}
            aria-busy={revoking || undefined}
          >
            {revoking ? (
              <Loader2 aria-hidden="true" className="set2-spin" />
            ) : (
              <LogOut aria-hidden="true" />
            )}
            Завершить
            {revoking ? <span className="set2-sr-only">Завершаем</span> : null}
          </button>
        )}
      </div>
    </li>
  )
}

/** Вкладка «Сессии»: свои сессии, метка текущей, отзыв по одной и «Завершить остальные». */
export function SessionsTab({
  sessions,
  isPending,
  error,
  actionError,
  notice,
  revokingId,
  revokingOthers,
  onRetry,
  onRevoke,
  onRevokeOthers,
}: SessionsTabProps) {
  const views = sessions.map(toSessionView)
  const otherCount = views.filter((session) => !session.current).length
  const currentCount = views.length - otherCount

  return (
    <section className="set2-sheet" aria-labelledby="sessions-title">
      <div className="set2-sheet__head">
        <div>
          <h2 className="set2-sheet__title" id="sessions-title">
            Активные сессии
          </h2>
          <p className="set2-sheet__desc">
            Список ваших сессий. Отзыв чужой сессии завершает вход в другом браузере; текущую можно закрыть только
            выходом.
          </p>
        </div>
        <div className="set2-sheet__actions">
          {!isPending && !error && views.length > 0 ? (
            <span className="set2-chip set2-chip--mono">
              {views.length} в списке · текущих {currentCount}
            </span>
          ) : null}
          <button
            type="button"
            className="set2-btn set2-btn--secondary set2-btn--sm"
            onClick={onRevokeOthers}
            disabled={revokingOthers || otherCount === 0}
            aria-busy={revokingOthers || undefined}
          >
            {revokingOthers ? (
              <Loader2 aria-hidden="true" className="set2-spin" />
            ) : (
              <LogOut aria-hidden="true" />
            )}
            Завершить остальные ({otherCount})
            {revokingOthers ? <span className="set2-sr-only">Завершаем</span> : null}
          </button>
        </div>
      </div>

      {notice ? (
        <p role="status" className="set2-notice set2-notice--ok">
          {notice}
        </p>
      ) : null}
      {actionError ? (
        <div role="alert" className="set2-notice set2-notice--error">
          <CircleAlert aria-hidden="true" className="set2-notice__icon" />
          <div className="set2-notice__body">
            <p className="set2-notice__title">Действие не выполнено</p>
            <p className="set2-notice__text">{actionError}</p>
          </div>
        </div>
      ) : null}

      {isPending ? (
        <Set2State kind="loading" compact title="Загружаем сессии…" />
      ) : error ? (
        <Set2State
          kind="error"
          compact
          title="Сессии не загружены"
          description={describeSettingsError(error)}
          actions={
            <button type="button" className="set2-btn set2-btn--secondary set2-btn--sm" onClick={onRetry}>
              <RotateCw aria-hidden="true" />
              Повторить
            </button>
          }
        />
      ) : views.length === 0 ? (
        <Set2State
          kind="empty"
          compact
          title="Сессий нет"
          description="Сервер не вернул активных сессий. Это не ошибка — просто нечего показывать."
        />
      ) : (
        <ul aria-label="Список активных сессий" className="set2-list">
          {views.map((session) => (
            <SessionRow
              key={session.id}
              session={session}
              revoking={revokingId === session.id}
              onRevoke={onRevoke}
            />
          ))}
        </ul>
      )}

      <p className="set2-sheet__footnote">
        Текущая сессия закрывается только выходом из аккаунта — кнопки отзыва у неё нет. Сервер проверяет права на
        каждое действие независимо от интерфейса.
      </p>
    </section>
  )
}

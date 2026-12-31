import { Link } from '@tanstack/react-router'
import { Search } from 'lucide-react'

import { useHealth } from '../lib/health'
import { formatShellClock, useMinuteClock } from './shell-clock'
import { UserMenu } from './UserMenu'

const LOGO_SRC = '/brand/autopartsdemo-logo-h-inverse-compact.svg'
const MARK_SRC = '/brand/autopartsdemo-icon-192.svg'

/** Волна пульса для статуса связи — не точка, а фрагмент трассы. */
function PulseWave() {
  return (
    <svg className="ps-conn-status__pulse" width="26" height="10" viewBox="0 0 26 10" aria-hidden="true" focusable="false">
      <path
        d="M0 6h6l2-4 3.2 7 2.2-5 1.6 2H26"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
    </svg>
  )
}

/** Реальный статус API из useHealth: «на связи» только после ответа сервера. */
function ConnectionStatus() {
  const health = useHealth()
  const availability = health.availability

  const label =
    availability === 'online'
      ? 'на связи'
      : availability === 'degraded'
        ? 'БД недоступна'
        : availability === 'offline'
          ? 'нет связи'
          : 'проверяем…'

  return (
    <span
      className={`ps-conn-status ps-conn-status--${availability}`}
      title={`${health.apiLabel} · БД: ${health.dbLabel}`}
      role="status"
      aria-live="polite"
    >
      <PulseWave />
      <span>{label}</span>
    </span>
  )
}

/**
 * Тёмная мачта v2: логотип, командный триггер (Ctrl+K), реальные местные
 * дата/время, статус связи и меню пользователя. На мобильном — компактная
 * версия: знак/локап, иконка поиска и аватар.
 */
export function SignalMasthead({ onOpenCommand }: { onOpenCommand: () => void }) {
  const now = useMinuteClock()
  const clock = formatShellClock(now)

  return (
    <header className="ps-masthead">
      <div className="ps-masthead__inner">
        <Link to="/" className="ps-brand" aria-label="AutoParts Demo — на Смену">
          <img
            className="ps-brand__logo"
            src={LOGO_SRC}
            width={1491}
            height={118}
            alt=""
            draggable={false}
          />
          <img className="ps-brand__mark" src={MARK_SRC} width={192} height={192} alt="" draggable={false} />
        </Link>

        <button
          type="button"
          className="ps-cmd-trigger"
          onClick={onOpenCommand}
          aria-haspopup="dialog"
          aria-controls="cmd-palette"
        >
          <Search aria-hidden="true" className="ps-cmd-trigger__icon" />
          <span className="ps-cmd-trigger__label">Найти раздел или действие CRM</span>
          <kbd className="ps-kbd ps-cmd-trigger__kbd">Ctrl K</kbd>
        </button>

        <button
          type="button"
          className="ps-cmd-compact"
          onClick={onOpenCommand}
          aria-haspopup="dialog"
          aria-controls="cmd-palette"
          aria-label="Открыть командную строку"
        >
          <Search aria-hidden="true" />
          <span className="ps-cmd-compact__label">Поиск</span>
          <kbd className="ps-kbd ps-cmd-compact__kbd">Ctrl K</kbd>
        </button>

        <div className="ps-masthead__meta">
          <time className="ps-masthead__date" dateTime={now.toISOString()} title="Местные дата и время">
            {clock.date} · {clock.time}
          </time>
          <span
            className="ps-masthead__shift"
            title="Местное время. График смен в CRM пока не ведётся — показана часть суток."
          >
            Сейчас: {clock.period}
          </span>
          <ConnectionStatus />
        </div>

        <div className="ps-user-wrap">
          <UserMenu />
        </div>
      </div>
    </header>
  )
}

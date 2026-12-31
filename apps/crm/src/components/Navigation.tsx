import { Link } from '@tanstack/react-router'

import type { ActiveStation, ShellStation } from './shell-nav'

/** Пульс-засечка активной станции 28×8 (как в прототипе v2). */
function StationNotch() {
  return (
    <svg
      className="ps-shelf__notch"
      width="28"
      height="8"
      viewBox="0 0 28 8"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M1 5h6.4l2-4 3.4 7 2.2-5 1.8 2H27"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
    </svg>
  )
}

/**
 * Полка станций (desktop ≥1024): только реальные доступные роли разделы,
 * активная станция получает оранжевое подчёркивание-пульс.
 */
export function StationShelf({
  stations,
  active,
}: {
  stations: readonly ShellStation[]
  active: ActiveStation | null
}) {
  return (
    <nav className="ps-shelf" aria-label="Станции">
      <div className="ps-shelf__inner">
        {stations.map((station) => {
          const isActive = active?.station.id === station.id
          // aria-current — только если ссылка станции ведёт на текущую страницу.
          const isCurrent = isActive && (active?.sub === null ? true : active?.sub?.to === station.href)
          return (
            <Link
              key={station.id}
              to={station.href}
              className={`ps-shelf__link${isActive ? ' is-active' : ''}`}
              aria-current={isCurrent ? 'page' : undefined}
            >
              {station.label}
              {isActive ? <StationNotch /> : null}
            </Link>
          )
        })}
      </div>
    </nav>
  )
}

/**
 * Контекстная строка подразделов активной станции. Для станций без
 * подразделов (Смена, Поставки) и для чужих адресов не выводится.
 */
export function ContextRow({ active }: { active: ActiveStation | null }) {
  const station = active?.station
  if (station === undefined || station.subs.length === 0) {
    return null
  }

  return (
    <nav className="ps-context" aria-label={`Подразделы станции «${station.label}»`}>
      <div className="ps-context__inner">
        {station.subs.map((sub) => {
          const isActive = active?.sub?.to === sub.to
          return (
            <Link
              key={sub.id}
              to={sub.to}
              className={`ps-context__link${isActive ? ' is-active' : ''}`}
              aria-current={isActive ? 'page' : undefined}
            >
              {sub.label}
            </Link>
          )
        })}
      </div>
    </nav>
  )
}

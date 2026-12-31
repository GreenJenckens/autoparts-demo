import * as Dialog from '@radix-ui/react-dialog'
import { Link } from '@tanstack/react-router'
import { Menu, ShieldCheck, X } from 'lucide-react'
import { useState } from 'react'

import { formatShellClock, useMinuteClock } from './shell-clock'
import { buildDockItems, isDockItemActive, type ActiveStation, type ShellStation } from './shell-nav'
import { ThemeSwitcher } from './ThemeSwitcher'

interface MobileNavigationProps {
  stations: readonly ShellStation[]
  active: ActiveStation | null
}

/** Лист «Ещё»: все доступные станции и их реальные разделы, профиль и тема. */
function MoreSheet({
  open,
  onOpenChange,
  stations,
  active,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  stations: readonly ShellStation[]
  active: ActiveStation | null
}) {
  const now = useMinuteClock()
  const clock = formatShellClock(now)

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="ps-overlay" />
        <Dialog.Content className="ps-sheet" id="more-sheet" aria-describedby={undefined}>
          <div className="ps-sheet__head">
            <div className="ps-sheet__heading">
              <p className="ps-sheet__kicker">Все станции</p>
              <Dialog.Title className="ps-sheet__title">Куда перейти</Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="ps-icon-btn" aria-label="Закрыть меню «Ещё»">
                <X aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          <div className="ps-sheet__body">
            <div className="ps-more-grid">
              {stations.map((station) => {
                const links =
                  station.subs.length > 0
                    ? station.subs.map((sub) => ({
                        id: sub.id,
                        to: sub.to,
                        label: sub.label,
                        icon: sub.icon,
                        current: active?.station.id === station.id && active.sub?.to === sub.to,
                      }))
                    : [
                        {
                          id: station.id,
                          to: station.href,
                          label: station.label,
                          icon: station.icon,
                          current: active?.station.id === station.id,
                        },
                      ]
                const titleId = `ps-more-group-${station.id}`
                return (
                  <section key={station.id} className="ps-more-group" aria-labelledby={titleId}>
                    <h3 className="ps-more-group__title" id={titleId}>
                      {station.label}
                      <span className="ps-more-group__note">{station.note}</span>
                    </h3>
                    <ul className="ps-more-list">
                      {links.map((link) => {
                        const Icon = link.icon
                        return (
                          <li key={link.id}>
                            <Link
                              to={link.to}
                              onClick={() => onOpenChange(false)}
                              className={`ps-more-link${link.current ? ' is-active' : ''}`}
                              aria-current={link.current ? 'page' : undefined}
                            >
                              <Icon aria-hidden="true" className="ps-more-link__icon" />
                              <span>{link.label}</span>
                            </Link>
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                )
              })}
            </div>

            <div className="ps-more-extra">
              <p className="ps-more-extra__label">Тема</p>
              <ThemeSwitcher variant="wide" />
              <Link
                to="/settings"
                search={{ tab: 'profile' }}
                onClick={() => onOpenChange(false)}
                className="ps-btn ps-btn--secondary ps-btn--block"
              >
                <ShieldCheck aria-hidden="true" />
                Профиль и доступ
              </Link>
              <p className="ps-more-extra__note">
                {clock.date} · {clock.time} · {clock.timeZone}
              </p>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/**
 * Мобильная навигация (<1024 px): фиксированный нижний док из доступных
 * основных пунктов + «Ещё». Заменяет прежний боковой drawer.
 */
export function MobileDock({ stations, active }: MobileNavigationProps) {
  const [moreOpen, setMoreOpen] = useState(false)
  const dockItems = buildDockItems(stations)
  const anyActive = dockItems.some((item) => isDockItemActive(item, active))

  return (
    <>
      <nav className="ps-dock" aria-label="Быстрая навигация">
        <div className="ps-dock__inner">
          {dockItems.map((item) => {
            const Icon = item.icon
            const isActive = isDockItemActive(item, active)
            return (
              <Link
                key={item.id}
                to={item.to}
                className={`ps-dock__item${isActive ? ' is-active' : ''}`}
                aria-current={isActive ? 'page' : undefined}
              >
                <Icon aria-hidden="true" className="ps-dock__icon" />
                <span className="ps-dock__label">{item.label}</span>
              </Link>
            )
          })}
          <button
            type="button"
            className={`ps-dock__item ps-dock__item--more${anyActive ? '' : ' is-active'}`}
            aria-haspopup="dialog"
            aria-controls="more-sheet"
            aria-expanded={moreOpen}
            aria-current={anyActive ? undefined : 'true'}
            onClick={() => setMoreOpen(true)}
          >
            <Menu aria-hidden="true" className="ps-dock__icon" />
            <span className="ps-dock__label">Ещё</span>
          </button>
        </div>
      </nav>
      <MoreSheet open={moreOpen} onOpenChange={setMoreOpen} stations={stations} active={active} />
    </>
  )
}

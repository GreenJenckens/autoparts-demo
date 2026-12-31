import { Button, Status } from '@autopartsdemo/ui'
import { useRouterState } from '@tanstack/react-router'
import { useEffect, useState, type ReactNode } from 'react'

import { useHealth } from '../lib/health'
import { markLazyPreloadReady } from '../lib/lazy-page'
import { useSession } from '../lib/session'
import { CommandPalette } from './CommandPalette'
import { MobileDock } from './MobileDock'
import { ContextRow, StationShelf } from './Navigation'
import { formatShellClock, useMinuteClock } from './shell-clock'
import { buildShellStations, findActiveStation } from './shell-nav'
import { SignalMasthead } from './SignalMasthead'
import { FullPageLoading } from './StateScreens'

import '../shell-v2.css'

/** Баннер потери связи: интерфейс не притворяется, что операция выполнится. */
function ConnectionBanner() {
  const health = useHealth()

  if (health.availability === 'online' || health.availability === 'checking') {
    return null
  }

  const offline = health.availability === 'offline'

  return (
    <div className="mb-5 w-full">
      <Status
        compact
        kind={offline ? 'offline' : 'warning'}
        title={offline ? 'Нет связи с сервером' : 'База данных недоступна'}
        description={
          offline
            ? 'Действия, требующие сервера, не выполняются. Данные не подменяются демонстрационными значениями.'
            : 'API отвечает, но база данных недоступна: операции с данными временно не работают.'
        }
        actions={
          <Button variant="secondary" size="sm" onClick={health.refetch} loading={health.isFetching} loadingLabel="Проверяем">
            Повторить
          </Button>
        }
      />
    </div>
  )
}

/** Футер v2: бренд, реальные местные время/дата и часовой пояс. */
function ShellFooter() {
  const now = useMinuteClock()
  const clock = formatShellClock(now)

  return (
    <footer className="ps-footer" role="contentinfo">
      <div className="ps-footer__inner">
        <span className="ps-footer__brand">AutoParts Demo</span>
        <span className="ps-footer__dot" aria-hidden="true">
          ·
        </span>
        <span>
          сейчас{' '}
          <time className="ps-footer__time" dateTime={now.toISOString()}>
            {clock.time}, {clock.fullDate}
          </time>
        </span>
        <span className="ps-footer__spacer" aria-hidden="true" />
        <span className="ps-footer__tz">{clock.timeZone}</span>
      </div>
    </footer>
  )
}

/**
 * Оболочка CRM v2 «Сигнальный лист»: тёмная мачта, полка станций и контекстная
 * строка подразделов (desktop), мобильный док с листом «Ещё», командная
 * палитра (Ctrl+K) и честные состояния связи. Старых сайдбара 264 px, Topbar
 * и мобильного drawer больше нет; станции и док строятся из реальных прав.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const session = useSession()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const [paletteOpen, setPaletteOpen] = useState(false)

  // Оболочка отрисовалась — с этого момента intent-preload ленивых разделов
  // снова активен (до первого рендера он намеренно не ждёт чанки).
  useEffect(() => {
    markLazyPreloadReady()
  }, [])

  // Guard маршрута не пускает сюда без сессии; этот fallback — на случай гонки состояний.
  if (session.status !== 'authenticated') {
    return <FullPageLoading />
  }

  const stations = buildShellStations(session.user.role)
  const active = findActiveStation(stations, pathname)

  return (
    <div className="ps-shell">
      <a href="#crm-main" className="ps-skip-link">
        Перейти к содержимому
      </a>

      <SignalMasthead onOpenCommand={() => setPaletteOpen(true)} />
      <StationShelf stations={stations} active={active} />
      <ContextRow active={active} />

      <main id="crm-main" tabIndex={-1} className="ps-page" data-order-detail={/^\/orders\/[^/]+\/?$/.test(pathname) || undefined}>
        <ConnectionBanner />
        {children}
      </main>

      <ShellFooter />
      <MobileDock stations={stations} active={active} />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} stations={stations} />
    </div>
  )
}

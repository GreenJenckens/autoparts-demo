import { DemoLogo } from '@autopartsdemo/ui'
import type { ReactNode } from 'react'

import '../auth-v2.css'

/** Пульс-линия смены: тот же контур, что в макете auth-brand v2 (декоративный SVG). */
const AUTOPARTS_DEMO_TRACE_PATH =
  'M0 62h116l14-8 10-30 16 62 14-36 12 12h88l14 22 14-44 16 48 14-26h112l14-16 10 18 12-12h92'

export interface AuthLayoutProps {
  children: ReactNode
  footer?: ReactNode
}

/**
 * Раскладка экранов вне оболочки: вход, первичная настройка, приглашение,
 * сброс пароля и их честные состояния (загрузка, недоступный API, невалидная
 * ссылка).
 *
 * Desktop — две панели: тёмная бренд-панель «Смена начинается с сигнала»
 * (56%) и бумажная область с формой (44%). Mobile — компактная тёмная
 * бренд-шапка и форма под ней. Заголовок H1 у каждого экрана один и живёт
 * в правой части; слоган панели — обычный абзац.
 */
export function AuthLayout({ children, footer }: AuthLayoutProps) {
  return (
    <div className="auth-v2">
      <aside className="auth-v2__brand" aria-label="AutoParts Demo">
        <div className="auth-v2__grid" aria-hidden="true" />

        <div className="auth-v2__brand-top">
          <DemoLogo size="md" className="auth-v2__logo" markClassName="auth-v2__logo-img" />
        </div>

        <div className="auth-v2__brand-center">
          <p className="auth-v2__statement">
            Смена начинается
            <br />с сигнала.
          </p>
          <svg className="auth-v2__trace" viewBox="0 0 560 108" aria-hidden="true" focusable="false">
            <path className="auth-v2__trace-base" d="M0 62h560" />
            <path className="auth-v2__trace-line" d={AUTOPARTS_DEMO_TRACE_PATH} />
            <rect className="auth-v2__trace-stop" x="536" y="55" width="14" height="14" />
            <path className="auth-v2__trace-tick" d="M0 86h4M140 86h4M280 86h4M420 86h4M556 86h4" />
          </svg>
          <p className="auth-v2__brand-lead">
            Видно, что происходит. Понятно, что делать дальше. Ни одна цифра не врёт.
          </p>
        </div>

        <div className="auth-v2__brand-foot">
          <span>ООО «AutoParts Demo» · Примероград</span>
          <span className="auth-v2__mono">CRM · рабочее место</span>
        </div>
      </aside>

      <main className="auth-v2__paper" id="crm-main">
        <div className="auth-v2__inner">
          <div className="auth-v2__screen">{children}</div>
          {footer ? <div className="auth-v2__footer">{footer}</div> : null}
        </div>
      </main>
    </div>
  )
}

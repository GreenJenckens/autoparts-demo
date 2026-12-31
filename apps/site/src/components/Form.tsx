import type { ReactNode } from 'react'

import { Brand } from './Brand'

export function Field({
  label,
  id,
  error,
  hint,
  children,
  required = false,
}: {
  label: string
  id: string
  error?: string | null
  hint?: string
  children: ReactNode
  required?: boolean
}) {
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
        {required ? <span className="field__required" aria-hidden="true"> *</span> : null}
      </label>
      {children}
      {hint ? <p className="field__hint">{hint}</p> : null}
      {error ? (
        <p className="field__error" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function SiteLink({
  href,
  children,
  onNavigate,
  className,
  ariaLabel,
  ariaCurrent,
}: {
  href: string
  children: ReactNode
  onNavigate: (to: string) => void
  className?: string
  ariaLabel?: string
  ariaCurrent?: 'page' | 'location' | undefined
}) {
  return (
    <a
      href={href}
      className={className}
      aria-label={ariaLabel}
      aria-current={ariaCurrent}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
        event.preventDefault()
        onNavigate(href)
      }}
    >
      {children}
    </a>
  )
}

export function Notice({
  tone,
  children,
}: {
  tone: 'success' | 'warning' | 'error' | 'info'
  children: ReactNode
}) {
  return <div className={`notice notice--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>
}

export function AuthCard({
  title,
  lead,
  children,
  footer,
}: {
  title: string
  lead?: string
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <section className="auth" aria-labelledby="auth-title">
      <aside className="auth__aside">
        <div className="auth__aside-top">
          <Brand />
        </div>
        <div className="auth__aside-copy">
          <p className="auth__kicker">AutoParts Demo · покупателям</p>
          <p className="auth__statement">
            Запчасти для вашей машины <span className="auth__statement-accent">без лишних звеньев.</span>
          </p>
          <svg className="auth__trace" viewBox="0 0 360 56" fill="none" aria-hidden="true" focusable="false">
            <path d="M0 34h76l10-22 15 38 12-26 9 10h42l9-10 6 10h10l9-27 16 42 9-15h78" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="square" />
            <rect x="322" y="27" width="10" height="10" fill="currentColor" />
          </svg>
          <p className="auth__support">
            Поиск по артикулу, подбор по VIN или фото СТС. Примероград · Демо-магазин · Демо-режим.
          </p>
        </div>
      </aside>
      <div className="auth__stage">
        <div className="auth__card">
          <p className="eyebrow"><span className="eyebrow__dot" aria-hidden="true" />AutoParts Demo · кабинет покупателя</p>
          <h1 className="auth__title" id="auth-title">{title}</h1>
          {lead ? <p className="auth__lead">{lead}</p> : null}
          {children}
        </div>
        {footer ? <div className="auth__footer">{footer}</div> : null}
      </div>
    </section>
  )
}

export function SpinnerLabel({ children }: { children: ReactNode }) {
  return <span className="spinner-label"><span className="spinner" aria-hidden="true" />{children}</span>
}

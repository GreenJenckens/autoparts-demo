import { useState } from 'react'

import { AuthCard, Field, Notice, SiteLink } from '../components/Form'
import type { Customer } from '../lib/site-api'
import { describeSiteError, loginCustomer } from '../lib/site-api'
import { validateLoginForm, type LoginValues } from '../lib/validation'

import { authStepHref, siteReturnTarget } from '../lib/site-navigation'

export function LoginPage({
  onNavigate,
  onAuthenticated,
  reason,
  article,
  returnTo: wanted,
}: {
  onNavigate: (to: string) => void
  onAuthenticated: (customer: Customer) => void
  reason?: string | null
  returnTo?: string | null
  article?: string | null
}) {
  const [values, setValues] = useState<LoginValues>({ email: '', password: '' })
  const [errors, setErrors] = useState<Partial<Record<keyof LoginValues, string>>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const returnTo = siteReturnTarget(wanted ?? new URLSearchParams(window.location.search).get('returnTo'))

  function update<K extends keyof LoginValues>(key: K, value: LoginValues[K]): void {
    setValues((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
    setFormError(null)
  }

  function submit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const nextErrors = validateLoginForm(values)
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return
    setPending(true)
    setFormError(null)
    loginCustomer(values.email, values.password)
      .then((customer) => {
        onAuthenticated(customer)
        onNavigate(returnTo ?? '/account')
      })
      .catch((error: unknown) => setFormError(describeSiteError(error)))
      .finally(() => setPending(false))
  }

  return (
    <AuthCard
      title="Вход"
      lead="Войдите в личный кабинет покупателя."
      footer={<p className="muted-center">Нет аккаунта? <SiteLink href={authStepHref('/register', returnTo)} onNavigate={onNavigate}>Зарегистрироваться</SiteLink></p>}
    >
      {reason === 'catalog' ? (
        <Notice tone="info">
          После входа вы сможете продолжить подбор{article ? ` — запрос «${article}» сохранён на этой странице` : ''}.
        </Notice>
      ) : null}
      <form className="form" onSubmit={submit} noValidate>
        {formError ? <Notice tone="error">{formError}</Notice> : null}
        <Field label="Email" id="login-email" required error={errors.email ?? null}>
          <input id="login-email" className="input" type="email" autoComplete="email" value={values.email} onChange={(event) => update('email', event.target.value)} aria-invalid={Boolean(errors.email)} />
        </Field>
        <Field label="Пароль" id="login-password" required error={errors.password ?? null}>
          <input id="login-password" className="input" type="password" autoComplete="current-password" value={values.password} onChange={(event) => update('password', event.target.value)} aria-invalid={Boolean(errors.password)} />
        </Field>
        <button type="submit" className="button button--primary form__submit" disabled={pending}>{pending ? 'Входим…' : 'Войти'}</button>
        <p className="auth__note"><SiteLink href={authStepHref('/reset', returnTo)} onNavigate={onNavigate}>Забыли пароль?</SiteLink></p>
      </form>
    </AuthCard>
  )
}

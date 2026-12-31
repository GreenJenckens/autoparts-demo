import { useState } from 'react'

import { authStepHref } from '../lib/site-navigation'
import { AuthCard, Field, Notice, SiteLink } from '../components/Form'
import { confirmPasswordReset, describeSiteError, requestPasswordReset, type EmailDelivery } from '../lib/site-api'
import { validateEmailForm, validateResetPasswordForm, type ResetPasswordValues } from '../lib/validation'

export function ResetRequestPage({ onNavigate, returnTo }: { onNavigate: (to: string) => void; returnTo?: string | null }) {
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [sent, setSent] = useState(false)
  const [delivery, setDelivery] = useState<EmailDelivery | null>(null)

  function submit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const emailError = validateEmailForm(email)
    setError(emailError)
    if (emailError) return
    setPending(true)
    setFormError(null)
    requestPasswordReset(email, returnTo)
      .then((result) => {
        setDelivery(result)
        setSent(true)
      })
      .catch((err: unknown) => setFormError(describeSiteError(err)))
      .finally(() => setPending(false))
  }

  if (sent) {
    const failed = delivery?.status === 'failed' || delivery?.status === 'not_configured'
    return (
      <AuthCard
        title={failed ? 'Письмо не отправлено' : delivery?.status === 'sent' ? 'Проверьте почту' : 'Запрос принят'}
        lead={
          failed
            ? delivery?.status === 'not_configured'
              ? 'Почта на сайте не настроена — письмо со ссылкой не уйдёт. Сообщите нам по телефону +7 000 000 0032.'
              : delivery?.error ?? 'Почтовый сервер не принял письмо. Попробуйте позже.'
            : delivery?.status === 'sent'
              ? 'Если аккаунт с таким email существует, мы отправили ссылку для сброса пароля.'
              : 'Если аккаунт с таким email существует, письмо будет отправлено. Проверьте почту позже.'
        }
        footer={<p className="muted-center"><SiteLink href={authStepHref('/login', returnTo)} onNavigate={onNavigate}>Вернуться ко входу</SiteLink></p>}
      >
        {delivery?.status === 'sent' ? <Notice tone="success">Ссылка действует ограниченное время. Проверьте папку «Спам».</Notice> : null}
        {failed ? <Notice tone="warning">Письмо не ушло. Не повторяйте запрос слишком часто — попробуйте позже.</Notice> : null}
        <p className="auth__note">Email: {email.trim().toLowerCase()}</p>
      </AuthCard>
    )
  }

  return (
    <AuthCard
      title="Сброс пароля"
      lead="Укажите email аккаунта — пришлём ссылку для нового пароля."
      footer={<p className="muted-center"><SiteLink href={authStepHref('/login', returnTo)} onNavigate={onNavigate}>Вернуться ко входу</SiteLink></p>}
    >
      <form className="form" onSubmit={submit} noValidate>
        {formError ? <Notice tone="error">{formError}</Notice> : null}
        <Field label="Email" id="reset-email" required error={error ?? null}>
          <input id="reset-email" className="input" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} aria-invalid={Boolean(error)} />
        </Field>
        <button type="submit" className="button button--primary form__submit" disabled={pending}>{pending ? 'Отправляем…' : 'Отправить ссылку'}</button>
      </form>
    </AuthCard>
  )
}

export function ResetConfirmPage({ token, onNavigate, returnTo }: { token: string; onNavigate: (to: string) => void; returnTo?: string | null }) {
  const [values, setValues] = useState<ResetPasswordValues>({ password: '', confirmPassword: '' })
  const [errors, setErrors] = useState<Partial<Record<keyof ResetPasswordValues, string>>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [done, setDone] = useState(false)

  function update<K extends keyof ResetPasswordValues>(key: K, value: ResetPasswordValues[K]): void {
    setValues((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function submit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const nextErrors = validateResetPasswordForm(values)
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return
    setPending(true)
    setFormError(null)
    confirmPasswordReset(token, values.password)
      .then(() => setDone(true))
      .catch((err: unknown) => setFormError(describeSiteError(err)))
      .finally(() => setPending(false))
  }

  if (done) {
    return (
      <AuthCard
        title="Пароль изменён"
        lead="Теперь войдите с новым паролем."
        footer={<p className="muted-center"><SiteLink href="/" onNavigate={onNavigate}>На главную</SiteLink></p>}
      >
        <SiteLink href={authStepHref('/login', returnTo)} onNavigate={onNavigate} className="button button--primary">Войти</SiteLink>
      </AuthCard>
    )
  }

  return (
    <AuthCard
      title="Новый пароль"
      lead="Придумайте пароль не короче 10 символов."
      footer={<p className="muted-center"><SiteLink href={authStepHref('/login', returnTo)} onNavigate={onNavigate}>Вернуться ко входу</SiteLink></p>}
    >
      <form className="form" onSubmit={submit} noValidate>
        {formError ? <Notice tone="error">{formError}</Notice> : null}
        <Field label="Новый пароль" id="reset-password" required error={errors.password ?? null} hint="Минимум 10 символов">
          <input id="reset-password" className="input" type="password" autoComplete="new-password" value={values.password} onChange={(event) => update('password', event.target.value)} aria-invalid={Boolean(errors.password)} />
        </Field>
        <Field label="Повторите пароль" id="reset-password-confirm" required error={errors.confirmPassword ?? null}>
          <input id="reset-password-confirm" className="input" type="password" autoComplete="new-password" value={values.confirmPassword} onChange={(event) => update('confirmPassword', event.target.value)} aria-invalid={Boolean(errors.confirmPassword)} />
        </Field>
        <button type="submit" className="button button--primary form__submit" disabled={pending}>{pending ? 'Сохраняем…' : 'Сохранить пароль'}</button>
      </form>
    </AuthCard>
  )
}

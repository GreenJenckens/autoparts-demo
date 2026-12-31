import { useState } from 'react'

import { authStepHref } from '../lib/site-navigation'
import { AuthCard, Field, Notice, SiteLink } from '../components/Form'
import { describeSiteError, registerCustomer, resendVerification, type EmailDelivery } from '../lib/site-api'
import { validateRegisterForm, type RegisterValues } from '../lib/validation'

function deliveryText(delivery: EmailDelivery | null): { tone: 'success' | 'warning' | 'info'; title: string; text: string } {
  if (delivery?.status === 'sent') {
    return { tone: 'success', title: 'Проверьте почту', text: 'Мы отправили ссылку для подтверждения email. Она действует ограниченное время.' }
  }
  if (delivery?.status === 'failed') {
    return { tone: 'warning', title: 'Аккаунт создан, но письмо не отправлено', text: delivery.error ?? 'Почтовый сервер не принял письмо. Запросите повторную отправку позже.' }
  }
  if (delivery?.status === 'not_configured') {
    return { tone: 'warning', title: 'Аккаунт создан, но почта не настроена', text: 'Письмо с подтверждением не ушло. Сообщите нам по телефону +7 000 000 0032 — поможем активировать аккаунт.' }
  }
  return { tone: 'info', title: 'Аккаунт создан', text: 'Если письмо не пришло в течение нескольких минут — запросите повторную отправку.' }
}

export function RegisterPage({ onNavigate, returnTo }: { onNavigate: (to: string) => void; returnTo?: string | null }) {
  const [values, setValues] = useState<RegisterValues>({ firstName: '', lastName: '', email: '', phone: '', password: '', consent: false })
  const [errors, setErrors] = useState<Partial<Record<keyof RegisterValues, string>>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [success, setSuccess] = useState<{ email: string; delivery: EmailDelivery | null } | null>(null)
  const [resending, setResending] = useState(false)
  const [resendNotice, setResendNotice] = useState<string | null>(null)
  const [resendError, setResendError] = useState<string | null>(null)

  function update<K extends keyof RegisterValues>(key: K, value: RegisterValues[K]): void {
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
    const nextErrors = validateRegisterForm(values)
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return
    setPending(true)
    setFormError(null)
    registerCustomer({ ...values, ...(returnTo ? { returnTo } : {}) })
      .then((result) => setSuccess({ email: values.email.trim().toLowerCase(), delivery: result.emailDelivery }))
      .catch((error: unknown) => setFormError(describeSiteError(error)))
      .finally(() => setPending(false))
  }

  function resend(): void {
    if (!success) return
    setResending(true)
    setResendNotice(null)
    setResendError(null)
    resendVerification(success.email, returnTo)
      .then((delivery) => {
        if (delivery?.status === 'sent') setResendNotice('Письмо отправлено повторно. Проверьте почту.')
        else if (delivery?.status === 'failed') setResendNotice(`Письмо не отправлено: ${delivery.error ?? 'ошибка почтового сервера'}.`)
        else if (delivery?.status === 'not_configured') setResendNotice('Письмо не отправлено: почта на сайте не настроена.')
        else setResendNotice('Сервер принял запрос повторной отправки. Проверьте почту или напишите нам.')
      })
      .catch((error: unknown) => setResendError(describeSiteError(error)))
      .finally(() => setResending(false))
  }

  if (success) {
    const info = deliveryText(success.delivery)
    const tone = info.tone === 'info' ? 'info' : info.tone
    return (
      <AuthCard
        title={info.title}
        lead={info.text}
        footer={<p className="muted-center">Уже подтвердили email? <SiteLink href={authStepHref('/login', returnTo)} onNavigate={onNavigate}>Войти</SiteLink></p>}
      >
        <div className="auth__actions">
          <button type="button" className="button button--secondary" onClick={resend} disabled={resending}>
            {resending ? 'Отправляем…' : 'Отправить письмо ещё раз'}
          </button>
          <SiteLink href={authStepHref('/login', returnTo)} onNavigate={onNavigate} className="button button--primary">Перейти ко входу</SiteLink>
        </div>
        {resendNotice ? <Notice tone={tone}>{resendNotice}</Notice> : null}
        {resendError ? <Notice tone="error">{resendError}</Notice> : null}
        <p className="auth__note">Письмо приходит на {success.email}. Проверьте папку «Спам», если его нет во входящих.</p>
      </AuthCard>
    )
  }

  return (
    <AuthCard
      title="Регистрация"
      lead="Создайте аккаунт и подтвердите email, чтобы пользоваться личным кабинетом, открывать карточки деталей и сохранять автомобили."
      footer={<p className="muted-center">Уже есть аккаунт? <SiteLink href={authStepHref('/login', returnTo)} onNavigate={onNavigate}>Войти</SiteLink></p>}
    >
      <form className="form" onSubmit={submit} noValidate>
        {formError ? <Notice tone="error">{formError}</Notice> : null}
        <div className="form__row">
          <Field label="Имя" id="register-first" required error={errors.firstName ?? null}>
            <input id="register-first" className="input" autoComplete="given-name" value={values.firstName} onChange={(event) => update('firstName', event.target.value)} aria-invalid={Boolean(errors.firstName)} />
          </Field>
          <Field label="Фамилия" id="register-last" required error={errors.lastName ?? null}>
            <input id="register-last" className="input" autoComplete="family-name" value={values.lastName} onChange={(event) => update('lastName', event.target.value)} aria-invalid={Boolean(errors.lastName)} />
          </Field>
        </div>
        <Field label="Email" id="register-email" required error={errors.email ?? null}>
          <input id="register-email" className="input" type="email" autoComplete="email" value={values.email} onChange={(event) => update('email', event.target.value)} aria-invalid={Boolean(errors.email)} />
        </Field>
        <Field label="Телефон" id="register-phone" required error={errors.phone ?? null} hint="Например, +7 000 000 0032">
          <input id="register-phone" className="input" type="tel" autoComplete="tel" value={values.phone} onChange={(event) => update('phone', event.target.value)} aria-invalid={Boolean(errors.phone)} />
        </Field>
        <Field label="Пароль" id="register-password" required error={errors.password ?? null} hint="Минимум 10 символов">
          <input id="register-password" className="input" type="password" autoComplete="new-password" value={values.password} onChange={(event) => update('password', event.target.value)} aria-invalid={Boolean(errors.password)} />
        </Field>
        <label className="checkbox">
          <input type="checkbox" checked={values.consent} onChange={(event) => update('consent', event.target.checked)} aria-invalid={Boolean(errors.consent)} />
          <span>
            Согласен с <a className="contact-link" href="/offer">офертой</a> и{' '}
            <a className="contact-link" href="/privacy">обработкой персональных данных</a>
          </span>
        </label>
        {errors.consent ? <p className="field__error" role="alert">{errors.consent}</p> : null}
        <button type="submit" className="button button--primary form__submit" disabled={pending}>
          {pending ? 'Создаём аккаунт…' : 'Зарегистрироваться'}
        </button>
      </form>
    </AuthCard>
  )
}

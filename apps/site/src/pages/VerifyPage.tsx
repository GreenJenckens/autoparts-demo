import { useEffect, useRef, useState } from 'react'

import { authStepHref } from '../lib/site-navigation'
import { AuthCard, Field, Notice, SiteLink } from '../components/Form'
import { describeSiteError, resendVerification, verifyEmail, type Customer } from '../lib/site-api'

export function VerifyPage({ token, onNavigate, returnTo }: { token: string; onNavigate: (to: string) => void; returnTo?: string | null }) {
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading')
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [error, setError] = useState<string | null>(null)
  const started = useRef(false)
  const [email, setEmail] = useState('')
  const [resending, setResending] = useState(false)
  const [resendNotice, setResendNotice] = useState<string | null>(null)
  const [resendError, setResendError] = useState<string | null>(null)

  useEffect(() => {
    if (started.current) return
    started.current = true
    verifyEmail(token)
      .then((value) => {
        setCustomer(value)
        setStatus('success')
      })
      .catch((err: unknown) => {
        setError(describeSiteError(err))
        setStatus('error')
      })
  }, [token])

  function resend(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (email.trim().length === 0) {
      setResendError('Укажите email, на который зарегистрирован аккаунт')
      return
    }
    setResending(true)
    setResendNotice(null)
    setResendError(null)
    resendVerification(email, returnTo)
      .then((delivery) => {
        if (delivery?.status === 'sent') setResendNotice('Письмо отправлено. Проверьте почту.')
        else if (delivery?.status === 'failed') setResendNotice(`Письмо не отправлено: ${delivery.error ?? 'ошибка почтового сервера'}.`)
        else if (delivery?.status === 'not_configured') setResendNotice('Письмо не отправлено: почта на сайте не настроена.')
        else setResendNotice('Сервер принял запрос. Проверьте почту.')
      })
      .catch((err: unknown) => setResendError(describeSiteError(err)))
      .finally(() => setResending(false))
  }

  if (status === 'loading') {
    return <AuthCard title="Подтверждаем email" lead="Проверяем ссылку…"><p className="auth__note" role="status">Не закрывайте страницу.</p></AuthCard>
  }

  if (status === 'success') {
    return (
      <AuthCard
        title="Email подтверждён"
        lead={customer ? `${customer.firstName || 'Аккаунт'} готов. Теперь можно войти в кабинет.` : 'Ссылка подтверждения сработала. Войдите в аккаунт.'}
        footer={<p className="muted-center"><SiteLink href="/" onNavigate={onNavigate}>На главную</SiteLink></p>}
      >
        <div className="auth__actions">
          <SiteLink href={authStepHref('/login', returnTo)} onNavigate={onNavigate} className="button button--primary">Войти</SiteLink>
        </div>
      </AuthCard>
    )
  }

  return (
    <AuthCard
      title="Ссылка не сработала"
      lead={error ?? 'Ссылка недействительна или истекла.'}
      footer={<p className="muted-center"><SiteLink href={authStepHref('/login', returnTo)} onNavigate={onNavigate}>Вернуться ко входу</SiteLink></p>}
    >
      <form className="form" onSubmit={resend}>
        {resendNotice ? <Notice tone="info">{resendNotice}</Notice> : null}
        {resendError ? <Notice tone="error">{resendError}</Notice> : null}
        <Field label="Email аккаунта" id="verify-email" required>
          <input id="verify-email" className="input" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} />
        </Field>
        <button type="submit" className="button button--primary form__submit" disabled={resending}>
          {resending ? 'Отправляем…' : 'Запросить новое письмо'}
        </button>
      </form>
    </AuthCard>
  )
}

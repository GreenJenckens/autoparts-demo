import { useQuery } from '@tanstack/react-query'
import { Button, Input } from '@autopartsdemo/ui'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'

import { AuthLayout } from '../components/AuthLayout'
import {
  AuthField,
  AuthHeader,
  AuthLoadingScreen,
  AuthNotice,
  AuthPasswordInput,
  AuthUnavailableScreen,
} from '../components/auth-v2'
import { describeApiError } from '../lib/api'
import { setupStatusQueryOptions } from '../lib/query-client'
import { consumeReturnTo } from '../lib/return-to'
import { loginWithPassword, loginWithTotp, refreshSession, useSession } from '../lib/session'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

interface FieldErrors {
  email?: string
  password?: string
  code?: string
}

/** Экран входа: пароль, 2FA и возврат на защищённый адрес после входа. */
export function LoginPage() {
  const session = useSession()
  const navigate = useNavigate()
  const setupStatus = useQuery(setupStatusQueryOptions())

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [challengeToken, setChallengeToken] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [forgotOpen, setForgotOpen] = useState(false)

  const routed = useRef(false)
  useEffect(() => {
    if (session.status === 'authenticated' && !routed.current) {
      routed.current = true
      void navigate({ href: consumeReturnTo(), replace: true })
    }
  }, [session.status, navigate])

  async function handleRetry(): Promise<void> {
    setRetrying(true)
    try {
      await refreshSession()
    } finally {
      setRetrying(false)
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()

    const nextErrors: FieldErrors = {}

    if (challengeToken !== null) {
      if (!code.trim()) {
        nextErrors.code = 'Введите код из приложения'
      }
      setFieldErrors(nextErrors)
      setFormError(null)
      if (Object.keys(nextErrors).length > 0) {
        event.currentTarget.querySelector<HTMLInputElement>('input[name="code"]')?.focus()
        return
      }

      setSubmitting(true)
      try {
        await loginWithTotp(challengeToken, code.trim())
        // Authenticated session effect performs the single return navigation.
      } catch (error) {
        setFormError(describeApiError(error))
      } finally {
        setSubmitting(false)
      }
      return
    }

    if (!email.trim()) {
      nextErrors.email = 'Введите email'
    } else if (!EMAIL_PATTERN.test(email.trim())) {
      nextErrors.email = 'Похоже, это не email'
    }
    if (!password) {
      nextErrors.password = 'Введите пароль'
    }
    setFieldErrors(nextErrors)
    setFormError(null)
    if (Object.keys(nextErrors).length > 0) {
      event.currentTarget.querySelector<HTMLInputElement>(nextErrors.email ? 'input[name="email"]' : 'input[name="password"]')?.focus()
      return
    }

    setSubmitting(true)
    try {
      const result = await loginWithPassword(email, password)
      if ('twoFactorRequired' in result) {
        setChallengeToken(result.challengeToken)
        setPassword('')
        setCode('')
        setForgotOpen(false)
        return
      }
      // Authenticated session effect performs the single return navigation.
    } catch (error) {
      setFormError(describeApiError(error))
    } finally {
      setSubmitting(false)
    }
  }

  function handleBackToPassword(): void {
    setChallengeToken(null)
    setCode('')
    setFormError(null)
    setFieldErrors({})
    setForgotOpen(false)
  }

  // Пока API недоступен — честное состояние, а не форма с «фейковым входом».
  if (session.status === 'unavailable') {
    return (
      <AuthUnavailableScreen
        title="Сервер CRM недоступен"
        message={session.message}
        code={session.code}
        onRetry={() => void handleRetry()}
        busy={retrying}
      />
    )
  }
  if (session.status === 'loading') {
    return <AuthLoadingScreen />
  }
  if (session.status === 'authenticated') {
    return <AuthLoadingScreen label="Вы уже вошли. Открываем CRM…" />
  }

  const isTwoFactor = challengeToken !== null
  const showSetup = setupStatus.data?.companyExists === false

  return (
    <AuthLayout footer={<span>AutoParts Demo CRM · рабочее место магазина</span>}>
      <AuthHeader
        steps={{ label: 'Шаги входа', steps: ['1 · Пароль', '2 · Код'], current: isTwoFactor ? 1 : 0 }}
        title="Вход в смену"
        lead={
          isTwoFactor
            ? 'Введите код из приложения-аутентификатора или recovery-код.'
            : 'Введите рабочий email и пароль. Если двухфакторный вход включён, запросим код из приложения.'
        }
      />
      <p className="pulse-sr-only" role="status" aria-live="polite">
        {isTwoFactor ? 'Шаг 2 из 2: введите код подтверждения.' : 'Шаг 1 из 2: введите email и пароль.'}
      </p>

      <form className="auth-v2__form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        {!isTwoFactor ? (
          <>
            <AuthField
              id="login-email"
              label="Email"
              required
              hint="Укажите рабочий email, с которым вас добавили в команду."
              error={fieldErrors.email ?? null}
            >
              <Input
                className="auth-v2__input"
                name="email"
                type="email"
                inputMode="email"
                autoComplete="username"
                placeholder="fixture-347@example.test"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={submitting}
              />
            </AuthField>

            <AuthField
              id="login-password"
              label="Пароль"
              required
              hint="Пароль, который вы задали при активации аккаунта."
              error={fieldErrors.password ?? null}
            >
              <AuthPasswordInput
                name="password"
                autoComplete="current-password"
                placeholder="Введите пароль"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={submitting}
              />
            </AuthField>
          </>
        ) : (
          <AuthField
            id="login-code"
            label="Код 2FA"
            required
            hint="6 цифр из приложения-аутентификатора или резервный код."
            error={fieldErrors.code ?? null}
          >
            <Input
              className="auth-v2__input auth-v2__input--code"
              name="code"
              type="text"
              inputMode="text"
              autoComplete="one-time-code"
              placeholder="123456"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              disabled={submitting}
              autoFocus
            />
          </AuthField>
        )}

        {formError ? (
          <AuthNotice tone="error" title="Не удалось войти">
            {formError}
          </AuthNotice>
        ) : null}

        <Button type="submit" size="lg" loading={submitting} loadingLabel="Проверяем" className="auth-v2__submit w-full">
          {isTwoFactor ? 'Подтвердить' : 'Войти'}
        </Button>

        {isTwoFactor ? (
          <button type="button" className="auth-v2__ghost-btn" onClick={handleBackToPassword} disabled={submitting}>
            <ArrowLeft aria-hidden="true" />
            Назад ко входу
          </button>
        ) : null}
      </form>

      {!isTwoFactor ? (
        <>
          <div className="auth-v2__links">
            <button
              type="button"
              className="auth-v2__link-btn"
              aria-expanded={forgotOpen}
              aria-controls="login-forgot"
              onClick={() => setForgotOpen((open) => !open)}
            >
              Забыли пароль?
            </button>
            {showSetup ? (
              <Link to="/setup" className="auth-v2__link">
                Первый запуск? Создать компанию и владельца
              </Link>
            ) : null}
          </div>

          <div id="login-forgot" className="auth-v2__forgot" hidden={!forgotOpen}>
            <p>
              <strong>Восстановление — через владельца.</strong> Владелец создаёт одноразовую ссылку на 1 час и
              передаёт её вам; после сброса все сессии завершаются.
            </p>
          </div>

          <hr className="auth-v2__rule" />

          <p className="auth-v2__alt">
            Нужен аккаунт? Его создаёт владелец в разделе «Сотрудники»; приглашение действует 7 суток.
          </p>
        </>
      ) : null}
    </AuthLayout>
  )
}

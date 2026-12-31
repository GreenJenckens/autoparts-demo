import { useQuery } from '@tanstack/react-query'
import { Button, Input } from '@autopartsdemo/ui'
import { Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useState, type FormEvent } from 'react'

import { AuthLayout } from '../components/AuthLayout'
import {
  AuthField,
  AuthHeader,
  AuthLoadingScreen,
  AuthNotice,
  AuthPasswordInput,
  AuthUnavailableScreen,
} from '../components/auth-v2'
import { ApiError, apiFetch, describeApiError } from '../lib/api'
import { setupStatusQueryOptions } from '../lib/query-client'
import { refreshSession, useSession } from '../lib/session'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const INN_PATTERN = /^(\d{10}|\d{12})$/

interface FormState {
  companyName: string
  inn: string
  userName: string
  email: string
  password: string
  passwordConfirm: string
}

interface FormErrors {
  companyName?: string
  inn?: string
  userName?: string
  email?: string
  password?: string
  passwordConfirm?: string
}

const INITIAL_FORM: FormState = {
  companyName: 'AutoParts Demo',
  inn: '',
  userName: '',
  email: '',
  password: '',
  passwordConfirm: '',
}

function validate(form: FormState): FormErrors {
  const errors: FormErrors = {}
  if (form.companyName.trim().length < 2) {
    errors.companyName = 'Укажите название компании (минимум 2 символа)'
  }
  if (form.inn.trim() && !INN_PATTERN.test(form.inn.trim())) {
    errors.inn = 'ИНН — 10 или 12 цифр'
  }
  if (!form.userName.trim()) {
    errors.userName = 'Укажите ваше имя'
  }
  if (!form.email.trim()) {
    errors.email = 'Введите email'
  } else if (!EMAIL_PATTERN.test(form.email.trim())) {
    errors.email = 'Похоже, это не email'
  }
  if (form.password.length < 8) {
    errors.password = 'Пароль — минимум 8 символов'
  }
  if (form.passwordConfirm !== form.password) {
    errors.passwordConfirm = 'Пароли не совпадают'
  }
  return errors
}

interface SetupResponse {
  user?: unknown
}

/**
 * Первичная настройка v2: создаёт компанию и учётную запись владельца.
 * Показывает только реальное состояние: если API/оффлайн — честный экран,
 * если компания уже создана — отправляет на вход.
 */
export function SetupPage() {
  const navigate = useNavigate()
  const session = useSession()
  const setupQuery = useQuery(setupStatusQueryOptions())

  const [form, setForm] = useState<FormState>(INITIAL_FORM)
  const [errors, setErrors] = useState<FormErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [created, setCreated] = useState(false)

  useEffect(() => {
    if (setupQuery.data?.companyExists) {
      void navigate({ to: '/login', replace: true })
    }
  }, [setupQuery.data?.companyExists, navigate])

  function update<K extends keyof FormState>(key: K, value: FormState[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
  }

  async function handleRetry(): Promise<void> {
    setRetrying(true)
    try {
      await setupQuery.refetch()
      await refreshSession()
    } finally {
      setRetrying(false)
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const nextErrors = validate(form)
    setErrors(nextErrors)
    setFormError(null)
    if (Object.keys(nextErrors).length > 0) {
      return
    }

    setSubmitting(true)
    try {
      await apiFetch<SetupResponse>('/setup', {
        method: 'POST',
        json: {
          companyName: form.companyName.trim(),
          ...(form.inn.trim() ? { inn: form.inn.trim() } : {}),
          userName: form.userName.trim(),
          email: form.email.trim().toLowerCase(),
          password: form.password,
        },
        skipUnauthorizedHandler: true,
      })
      setCreated(true)
      const next = await refreshSession()
      if (next.status === 'authenticated') {
        await navigate({ to: '/' })
      } else {
        await navigate({ to: '/login' })
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setFormError('Компания уже создана. Войдите с учётной записью владельца.')
      } else {
        setFormError(describeApiError(error))
      }
      setCreated(false)
    } finally {
      setSubmitting(false)
    }
  }

  if (setupQuery.isPending && session.status === 'loading') {
    return <AuthLoadingScreen label="Проверяем состояние первичной настройки…" />
  }

  if (setupQuery.isError) {
    return (
      <AuthUnavailableScreen
        title="Не удалось проверить настройку"
        message="API не ответил на запрос /setup/status. Создание компании недоступно, пока сервер не ответит."
        onRetry={() => void handleRetry()}
        busy={retrying}
      />
    )
  }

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

  if (setupQuery.data?.companyExists) {
    return <AuthLoadingScreen label="Компания уже создана. Открываем вход…" />
  }

  return (
    <AuthLayout footer={<span>AutoParts Demo CRM · первичная настройка · v0.1.0</span>}>
      <AuthHeader
        steps={{ label: 'Первый запуск', steps: ['1 · Компания', '2 · Вход в смену'], current: 0 }}
        title="Первый запуск"
        lead="Заполните данные компании и владельца. Первый запуск выполняется один раз: после создания компании вход — только через «Вход в смену»."
      />

      <form className="auth-v2__form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <section className="auth-v2__group" aria-labelledby="setup-company-legend">
          <h2 id="setup-company-legend" className="auth-v2__legend">
            Компания
          </h2>

          <AuthField
            id="setup-company"
            label="Название компании"
            required
            hint="Как в документах магазина"
            error={errors.companyName ?? null}
          >
            <Input
              className="auth-v2__input"
              name="companyName"
              autoComplete="organization"
              placeholder="AutoParts Demo"
              value={form.companyName}
              onChange={(event) => update('companyName', event.target.value)}
              disabled={submitting}
            />
          </AuthField>

          <AuthField
            id="setup-inn"
            label="ИНН"
            optional
            hint="Необязательно. 10 или 12 цифр — можно заполнить позже в настройках."
            error={errors.inn ?? null}
          >
            <Input
              className="auth-v2__input"
              name="inn"
              inputMode="numeric"
              autoComplete="off"
              placeholder="5500000000"
              value={form.inn}
              onChange={(event) => update('inn', event.target.value)}
              disabled={submitting}
            />
          </AuthField>
        </section>

        <section className="auth-v2__group" aria-labelledby="setup-owner-legend">
          <h2 id="setup-owner-legend" className="auth-v2__legend">
            Владелец
          </h2>

          <AuthField id="setup-name" label="Ваше имя" required error={errors.userName ?? null}>
            <Input
              className="auth-v2__input"
              name="userName"
              autoComplete="name"
              placeholder="Иван Петров"
              value={form.userName}
              onChange={(event) => update('userName', event.target.value)}
              disabled={submitting}
            />
          </AuthField>

          <AuthField
            id="setup-email"
            label="Email"
            required
            hint="Понадобится для входа в смену."
            error={errors.email ?? null}
          >
            <Input
              className="auth-v2__input"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="username"
              placeholder="fixture-347@example.test"
              value={form.email}
              onChange={(event) => update('email', event.target.value)}
              disabled={submitting}
            />
          </AuthField>

          <AuthField
            id="setup-password"
            label="Пароль"
            required
            hint="Минимум 8 символов. Понадобится для входа в смену."
            error={errors.password ?? null}
          >
            <AuthPasswordInput
              name="password"
              autoComplete="new-password"
              placeholder="Минимум 8 символов"
              value={form.password}
              onChange={(event) => update('password', event.target.value)}
              disabled={submitting}
            />
          </AuthField>

          <AuthField
            id="setup-password-confirm"
            label="Повторите пароль"
            required
            error={errors.passwordConfirm ?? null}
          >
            <AuthPasswordInput
              name="passwordConfirm"
              autoComplete="new-password"
              placeholder="Ещё раз"
              value={form.passwordConfirm}
              onChange={(event) => update('passwordConfirm', event.target.value)}
              disabled={submitting}
            />
          </AuthField>
        </section>

        {created ? (
          <AuthNotice tone="success" title="Компания создана">
            Проверяем сессию и открываем CRM…
          </AuthNotice>
        ) : null}

        {formError ? (
          <AuthNotice tone="error" title="Не удалось создать компанию">
            {formError}
          </AuthNotice>
        ) : null}

        <Button type="submit" size="lg" loading={submitting} loadingLabel="Создаём компанию" className="auth-v2__submit w-full">
          Создать компанию
        </Button>

        <p className="auth-v2__fineprint">
          Аккаунт создаётся один раз. Если компания уже существует, повторная настройка будет отклонена сервером.
        </p>
      </form>

      <p className="auth-v2__alt">
        Компания уже создана?{' '}
        <Link to="/login" className="auth-v2__link">
          Войти
        </Link>
      </p>
    </AuthLayout>
  )
}

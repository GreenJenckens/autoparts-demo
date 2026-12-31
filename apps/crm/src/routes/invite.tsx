import { Button, Input } from '@autopartsdemo/ui'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'

import { AuthLayout } from '../components/AuthLayout'
import {
  AuthField,
  AuthHeader,
  AuthInvalidLinkScreen,
  AuthNotice,
  AuthPasswordInput,
} from '../components/auth-v2'
import { acceptInvite, describeStaffError, isInviteInvalid } from '../lib/staff-api'
import { validateInviteAcceptForm, type InviteAcceptForm } from '../lib/staff-model'
import { refreshSession } from '../lib/session'

const EMPTY_INVITE_FORM: InviteAcceptForm = { name: '', password: '', confirmPassword: '' }

/**
 * Публичный экран `/invite/$token` в дизайне v2: имя + пароль + повтор →
 * активация → обзор. Токен не логируется; при неизвестном/истёкшем токене —
 * честное сообщение без деталей. Валидация — из staff-model, отправка — acceptInvite.
 */
export function InvitePage() {
  const { token } = useParams({ from: '/invite/$token' })
  const navigate = useNavigate()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [form, setForm] = useState<InviteAcceptForm>(EMPTY_INVITE_FORM)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof InviteAcceptForm, string>>>({})

  function update<K extends keyof InviteAcceptForm>(key: K, value: InviteAcceptForm[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
    setFieldErrors((current) => {
      if (!current[key]) {
        return current
      }
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const validation = validateInviteAcceptForm(form)
    if (!validation.ok) {
      setFieldErrors(validation.errors)
      return
    }
    setFieldErrors({})
    void submit(validation.values)
  }

  async function submit(values: { name: string; password: string }): Promise<void> {
    setPending(true)
    setError(null)
    try {
      await acceptInvite(token, values.name, values.password)
      // Сервер ставит cookie сессии: подхватываем её и открываем обзор.
      await refreshSession()
      await navigate({ to: '/', replace: true })
    } catch (caught) {
      if (isInviteInvalid(caught)) {
        setInvalid(true)
      } else {
        setError(describeStaffError(caught))
      }
    } finally {
      setPending(false)
    }
  }

  if (invalid) {
    return <AuthInvalidLinkScreen kind="invite" />
  }

  return (
    <AuthLayout footer={<span>AutoParts Demo CRM · приглашение сотрудника</span>}>
      <AuthHeader
        steps={{ label: 'Шаги активации', steps: ['1 · Активация', '2 · Вход в смену'], current: 0 }}
        title="Приглашение"
        lead="Задайте имя и пароль, чтобы активировать учётную запись сотрудника. Ссылка одноразовая и действует 7 суток."
      />

      <form className="auth-v2__form" onSubmit={handleSubmit} noValidate>
        <AuthField
          id="invite-name"
          label="Имя"
          required
          hint="Так вас увидят в смене, заказах и журнале."
          error={fieldErrors.name ?? null}
        >
          <Input
            className="auth-v2__input"
            name="name"
            autoComplete="name"
            placeholder="Как вас зовут"
            value={form.name}
            onChange={(event) => update('name', event.target.value)}
            disabled={pending}
          />
        </AuthField>

        <AuthField
          id="invite-password"
          label="Пароль"
          required
          hint="Не короче 10 символов. Понадобится для входа в смену."
          error={fieldErrors.password ?? null}
        >
          <AuthPasswordInput
            name="password"
            autoComplete="new-password"
            placeholder="Придумайте пароль"
            value={form.password}
            onChange={(event) => update('password', event.target.value)}
            disabled={pending}
          />
        </AuthField>

        <AuthField id="invite-password-confirm" label="Повторите пароль" required error={fieldErrors.confirmPassword ?? null}>
          <AuthPasswordInput
            name="confirmPassword"
            autoComplete="new-password"
            placeholder="Повторите пароль"
            value={form.confirmPassword}
            onChange={(event) => update('confirmPassword', event.target.value)}
            disabled={pending}
          />
        </AuthField>

        {error ? (
          <AuthNotice tone="error" title="Приглашение не принято">
            {error}
          </AuthNotice>
        ) : null}

        <Button
          type="submit"
          size="lg"
          loading={pending}
          loadingLabel="Активируем аккаунт"
          className="auth-v2__submit w-full"
        >
          Активировать аккаунт
        </Button>
      </form>

      <hr className="auth-v2__rule" />

      <p className="auth-v2__alt">
        Пароль не передаётся по email: его задаёте вы. После активации вход — по email и этому паролю.
      </p>

      <div className="auth-v2__links">
        <Link to="/login" className="auth-v2__link">
          Уже есть аккаунт? Войти
        </Link>
      </div>
    </AuthLayout>
  )
}

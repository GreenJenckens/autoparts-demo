import { Button } from '@autopartsdemo/ui'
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
import { describeStaffError, isResetInvalid, resetPassword } from '../lib/staff-api'
import { validateResetPasswordForm, type ResetPasswordForm } from '../lib/staff-model'

const EMPTY_RESET_FORM: ResetPasswordForm = { newPassword: '', confirmPassword: '' }

/**
 * Публичный экран `/reset/$token` в дизайне v2: новый пароль → вход.
 * После сброса все сессии сотрудника отозваны; старый пароль не работает.
 * Валидация — из staff-model, отправка — resetPassword.
 */
export function ResetPage() {
  const { token } = useParams({ from: '/reset/$token' })
  const navigate = useNavigate()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [form, setForm] = useState<ResetPasswordForm>(EMPTY_RESET_FORM)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof ResetPasswordForm, string>>>({})

  function update<K extends keyof ResetPasswordForm>(key: K, value: ResetPasswordForm[K]): void {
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
    const validation = validateResetPasswordForm(form)
    if (!validation.ok) {
      setFieldErrors(validation.errors)
      return
    }
    setFieldErrors({})
    void submit(validation.values)
  }

  async function submit(values: { newPassword: string }): Promise<void> {
    setPending(true)
    setError(null)
    try {
      await resetPassword(token, values.newPassword)
      await navigate({ to: '/login', replace: true })
    } catch (caught) {
      if (isResetInvalid(caught)) {
        setInvalid(true)
      } else {
        setError(describeStaffError(caught))
      }
    } finally {
      setPending(false)
    }
  }

  if (invalid) {
    return <AuthInvalidLinkScreen kind="reset" />
  }

  return (
    <AuthLayout footer={<span>AutoParts Demo CRM · сброс пароля</span>}>
      <AuthHeader
        steps={{ label: 'Шаги сброса пароля', steps: ['1 · Новый пароль', '2 · Вход в смену'], current: 0 }}
        title="Сброс пароля"
        lead="Придумайте новый пароль для входа в смену. Он заменит текущий пароль."
      />

      <form className="auth-v2__form" onSubmit={handleSubmit} noValidate>
        <AuthNotice tone="info">
          Ссылка одноразовая и действует 1 час. После сохранения пароля все сессии сотрудника завершаются.
        </AuthNotice>

        <AuthField
          id="reset-password"
          label="Новый пароль"
          required
          hint="Не короче 10 символов. Понадобится для входа в смену."
          error={fieldErrors.newPassword ?? null}
        >
          <AuthPasswordInput
            name="newPassword"
            autoComplete="new-password"
            placeholder="Придумайте пароль"
            value={form.newPassword}
            onChange={(event) => update('newPassword', event.target.value)}
            disabled={pending}
          />
        </AuthField>

        <AuthField
          id="reset-password-confirm"
          label="Повторите пароль"
          required
          error={fieldErrors.confirmPassword ?? null}
        >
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
          <AuthNotice tone="error" title="Пароль не изменён">
            {error}
          </AuthNotice>
        ) : null}

        <Button
          type="submit"
          size="lg"
          loading={pending}
          loadingLabel="Сохраняем пароль"
          className="auth-v2__submit w-full"
        >
          Сохранить пароль
        </Button>
      </form>

      <div className="auth-v2__links">
        <Link to="/login" className="auth-v2__link">
          Ко входу
        </Link>
      </div>
    </AuthLayout>
  )
}

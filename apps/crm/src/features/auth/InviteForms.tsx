import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Status } from '@autopartsdemo/ui'
import { ArrowRight, ShieldAlert } from 'lucide-react'
import { useState, type FormEvent } from 'react'

import { AuthLayout } from '../../components/AuthLayout'
import {
  validateInviteAcceptForm,
  validateResetPasswordForm,
  type InviteAcceptForm,
  type ResetPasswordForm,
} from '../../lib/staff-model'

const EMPTY_INVITE_FORM: InviteAcceptForm = { name: '', password: '', confirmPassword: '' }
const EMPTY_RESET_FORM: ResetPasswordForm = { newPassword: '', confirmPassword: '' }

export interface InviteAcceptScreenProps {
  pending: boolean
  error: string | null
  onSubmit: (values: { name: string; password: string }) => void
}

/**
 * Публичный экран принятия приглашения `/invite/$token`: имя, пароль, повтор.
 * Токен не выводится в интерфейсе и не пишется в логи.
 */
export function InviteAcceptScreen({ pending, error, onSubmit }: InviteAcceptScreenProps) {
  const [form, setForm] = useState<InviteAcceptForm>(EMPTY_INVITE_FORM)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof InviteAcceptForm, string>>>({})

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const validation = validateInviteAcceptForm(form)
    if (!validation.ok) {
      setFieldErrors(validation.errors)
      return
    }
    setFieldErrors({})
    onSubmit(validation.values)
  }

  return (
    <AuthLayout footer={<span>AutoParts Demo CRM · приглашение сотрудника</span>}>
      <Card className="p-6 sm:p-8">
        <CardHeader className="p-0">
          <CardTitle className="text-xl">Принятие приглашения</CardTitle>
          <CardDescription>
            Задайте имя и пароль, чтобы активировать учётную запись сотрудника. Ссылка одноразовая и действует 7 суток.
          </CardDescription>
        </CardHeader>
        <CardContent className="mt-5 p-0">
          <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
            <Field label="Имя" id="invite-name" error={fieldErrors.name ?? null} required>
              <Input
                id="invite-name"
                name="name"
                autoComplete="name"
                value={form.name}
                onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                disabled={pending}
                invalid={Boolean(fieldErrors.name)}
              />
            </Field>

            <Field
              label="Пароль"
              id="invite-password"
              error={fieldErrors.password ?? null}
              hint="Не короче 10 символов"
              required
            >
              <Input
                id="invite-password"
                name="password"
                type="password"
                autoComplete="new-password"
                value={form.password}
                onChange={(event) => setForm((current) => ({ ...current, password: event.target.value }))}
                disabled={pending}
                invalid={Boolean(fieldErrors.password)}
              />
            </Field>

            <Field label="Повторите пароль" id="invite-password-confirm" error={fieldErrors.confirmPassword ?? null} required>
              <Input
                id="invite-password-confirm"
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                value={form.confirmPassword}
                onChange={(event) => setForm((current) => ({ ...current, confirmPassword: event.target.value }))}
                disabled={pending}
                invalid={Boolean(fieldErrors.confirmPassword)}
              />
            </Field>

            {error ? <Status kind="error" compact title="Приглашение не принято" description={error} /> : null}

            <Button type="submit" size="lg" loading={pending} loadingLabel="Активируем аккаунт" className="w-full">
              Активировать аккаунт
              <ArrowRight aria-hidden="true" />
            </Button>
          </form>

          <p className="mt-6 border-t border-border pt-4 text-xs leading-relaxed text-muted">
            Пароль не передаётся по email: его задаёте вы. После активации вход — по email и этому паролю.
          </p>
        </CardContent>
      </Card>
    </AuthLayout>
  )
}

export interface ResetPasswordScreenProps {
  pending: boolean
  error: string | null
  onSubmit: (values: { newPassword: string }) => void
}

/**
 * Публичный экран сброса пароля `/reset/$token`: новый пароль и повтор.
 * После успеха — переход на вход; старая сессия и старый пароль перестают работать.
 */
export function ResetPasswordScreen({ pending, error, onSubmit }: ResetPasswordScreenProps) {
  const [form, setForm] = useState<ResetPasswordForm>(EMPTY_RESET_FORM)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof ResetPasswordForm, string>>>({})

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const validation = validateResetPasswordForm(form)
    if (!validation.ok) {
      setFieldErrors(validation.errors)
      return
    }
    setFieldErrors({})
    onSubmit(validation.values)
  }

  return (
    <AuthLayout footer={<span>AutoParts Demo CRM · сброс пароля</span>}>
      <Card className="p-6 sm:p-8">
        <CardHeader className="p-0">
          <CardTitle className="text-xl">Новый пароль</CardTitle>
          <CardDescription>
            Ссылка сброса одноразовая и действует 1 час. После сохранения все сессии сотрудника завершаются.
          </CardDescription>
        </CardHeader>
        <CardContent className="mt-5 p-0">
          <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
            <Field
              label="Новый пароль"
              id="reset-password"
              error={fieldErrors.newPassword ?? null}
              hint="Не короче 10 символов"
              required
            >
              <Input
                id="reset-password"
                name="newPassword"
                type="password"
                autoComplete="new-password"
                value={form.newPassword}
                onChange={(event) => setForm((current) => ({ ...current, newPassword: event.target.value }))}
                disabled={pending}
                invalid={Boolean(fieldErrors.newPassword)}
              />
            </Field>

            <Field label="Повторите пароль" id="reset-password-confirm" error={fieldErrors.confirmPassword ?? null} required>
              <Input
                id="reset-password-confirm"
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                value={form.confirmPassword}
                onChange={(event) => setForm((current) => ({ ...current, confirmPassword: event.target.value }))}
                disabled={pending}
                invalid={Boolean(fieldErrors.confirmPassword)}
              />
            </Field>

            {error ? <Status kind="error" compact title="Пароль не изменён" description={error} /> : null}

            <Button type="submit" size="lg" loading={pending} loadingLabel="Сохраняем пароль" className="w-full">
              Сохранить пароль
              <ArrowRight aria-hidden="true" />
            </Button>
          </form>
        </CardContent>
      </Card>
    </AuthLayout>
  )
}

export interface TokenInvalidScreenProps {
  kind: 'invite' | 'reset'
}

/** Недействительная ссылка: одинаково честное сообщение без деталей, почему токен не подошёл. */
export function TokenInvalidScreen({ kind }: TokenInvalidScreenProps) {
  return (
    <AuthLayout footer={<span>AutoParts Demo CRM · ссылка недействительна</span>}>
      <Card className="p-6 sm:p-8">
        <CardContent className="flex flex-col items-start gap-3 p-0">
          <span aria-hidden="true" className="grid size-10 place-items-center rounded-full bg-warning-soft text-warning">
            <ShieldAlert className="size-5" />
          </span>
          <h1 className="text-xl font-semibold text-text">
            {kind === 'invite' ? 'Приглашение недействительно' : 'Ссылка сброса недействительна'}
          </h1>
          <p className="text-sm leading-relaxed text-muted">
            Ссылка неизвестна, истекла или уже использована. Попросите владельца компании создать новую ссылку — старая
            работать не будет. Мы не уточняем причину, чтобы не раскрывать данные аккаунтов.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              <a href="/login">Перейти ко входу</a>
            </Button>
            <Button asChild variant="secondary">
              <a href="/">На главную</a>
            </Button>
          </div>
        </CardContent>
      </Card>
    </AuthLayout>
  )
}

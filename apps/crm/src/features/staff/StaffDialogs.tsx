import * as Dialog from '@radix-ui/react-dialog'
import { Check, Copy, LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'

import { copyTextToClipboard } from '../../lib/clipboard'
import { ROLE_LABELS, ROLES, type Role } from '../../lib/rbac'
import { validateInviteForm } from '../../lib/staff-model'
import { StaffV2Alert, StaffV2Modal } from './StaffV2'

export interface InviteStaffDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  pending: boolean
  error: string | null
  onSubmit: (input: { email: string; role: Role; sendEmail: boolean }) => void
}

/** Диалог приглашения: email + роль. Ссылку показывает отдельный диалог один раз. */
export function InviteStaffDialog({ open, onOpenChange, pending, error, onSubmit }: InviteStaffDialogProps) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Role>('manager')
  const [sendEmail, setSendEmail] = useState(true)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<'email' | 'role', string>>>({})

  useEffect(() => {
    if (open) {
      setEmail('')
      setRole('manager')
      setSendEmail(true)
      setFieldErrors({})
    }
  }, [open])

  function submit(): void {
    const validation = validateInviteForm({ email, role })
    if (!validation.ok) {
      setFieldErrors(validation.errors)
      return
    }
    setFieldErrors({})
    onSubmit({ ...validation.values, sendEmail })
  }

  return (
    <StaffV2Modal
      open={open}
      onOpenChange={onOpenChange}
      kicker="Команда · приглашение"
      title="Пригласить сотрудника"
      description="Сервер создаст приглашение на 7 суток. Если почта в Настройках → Интеграции настроена, письмо уйдёт сотруднику; иначе ссылку нужно передать вручную."
      footer={
        <>
          <p className="stf2-dialog__note">Ссылка появится на следующем шаге и показывается один раз.</p>
          <div className="stf2-dialog__actions">
            <Dialog.Close asChild>
              <button type="button" className="stf2-btn stf2-btn--ghost" disabled={pending}>
                Отмена
              </button>
            </Dialog.Close>
            <button
              type="button"
              className="stf2-btn stf2-btn--primary"
              onClick={submit}
              disabled={pending}
              aria-busy={pending || undefined}
            >
              {pending ? <LoaderCircle aria-hidden="true" className="stf2-spin" /> : null}
              Создать приглашение
            </button>
          </div>
        </>
      }
    >
      <div className="stf2-form">
        {error ? (
          <StaffV2Alert tone="error" role="alert" title="Приглашение не создано" text={error} />
        ) : null}

        <div className="stf2-field">
          <label className="stf2-field__label" htmlFor="invite-email">
            Email сотрудника <span className="stf2-field__req">обязательно</span>
          </label>
          <input
            id="invite-email"
            name="inviteEmail"
            className="stf2-input"
            type="email"
            inputMode="email"
            autoComplete="off"
            placeholder="fixture-347@example.test"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={pending}
            aria-invalid={fieldErrors.email ? true : undefined}
            aria-describedby={fieldErrors.email ? 'invite-email-error' : 'invite-email-hint'}
          />
          {fieldErrors.email ? (
            <p className="stf2-field__error" id="invite-email-error">
              {fieldErrors.email}
            </p>
          ) : (
            <p className="stf2-field__hint" id="invite-email-hint">
              Адрес, к которому будет привязана учётная запись сотрудника.
            </p>
          )}
        </div>

        <div className="stf2-field">
          <label className="stf2-field__label" htmlFor="invite-role">
            Роль <span className="stf2-field__req">обязательно</span>
          </label>
          <select
            id="invite-role"
            className="stf2-select stf2-select--field"
            value={role}
            onChange={(event) => setRole(event.target.value as Role)}
            disabled={pending}
            aria-invalid={fieldErrors.role ? true : undefined}
            aria-describedby={fieldErrors.role ? 'invite-role-error' : 'invite-role-hint'}
          >
            {ROLES.map((value) => (
              <option key={value} value={value}>
                {ROLE_LABELS[value]}
              </option>
            ))}
          </select>
          {fieldErrors.role ? (
            <p className="stf2-field__error" id="invite-role-error">
              {fieldErrors.role}
            </p>
          ) : (
            <p className="stf2-field__hint" id="invite-role-hint">
              Роль можно изменить позже. Владелец получает полный доступ, включая управление командой.
            </p>
          )}
        </div>

        <label className="stf2-check">
          <input
            type="checkbox"
            className="stf2-check__input"
            checked={sendEmail}
            onChange={(event) => setSendEmail(event.target.checked)}
            disabled={pending}
            aria-label="Отправить приглашение на email"
          />
          <span className="stf2-check__text">
            Отправить приглашение на email
            <span className="stf2-check__hint">Если почта не настроена, ссылку можно передать вручную.</span>
          </span>
        </label>

        <p className="stf2-callout stf2-callout--info">
          Сотрудник не сможет войти до принятия приглашения. Деактивированный сотрудник не входит даже с паролем.
        </p>
      </div>
    </StaffV2Modal>
  )
}

export interface OneTimeLinkDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  link: string
  expiresLabel: string | null
  /** Заголовок предупреждения: «Ссылка показывается один раз». */
  warning: string
}

/** Одноразовая ссылка (приглашение/сброс): показывается один раз, с копированием. */
export function OneTimeLinkDialog({
  open,
  onOpenChange,
  title,
  description,
  link,
  expiresLabel,
  warning,
}: OneTimeLinkDialogProps) {
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)

  useEffect(() => {
    if (open) {
      setCopied(false)
      setCopyFailed(false)
    }
  }, [open])

  return (
    <StaffV2Modal
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      kicker="Команда · одноразовая ссылка"
      title={title}
      description={description}
      footer={
        <>
          <p className="stf2-dialog__note">Скопируйте ссылку до закрытия — сервер не выдаёт её повторно.</p>
          <div className="stf2-dialog__actions">
            <button
              type="button"
              className="stf2-btn stf2-btn--secondary"
              onClick={() => {
                void copyTextToClipboard(link).then((ok) => {
                  setCopied(ok)
                  setCopyFailed(!ok)
                })
              }}
            >
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copied ? 'Скопировано' : 'Скопировать ссылку'}
            </button>
            <Dialog.Close asChild>
              <button type="button" className="stf2-btn stf2-btn--primary">
                Готово
              </button>
            </Dialog.Close>
          </div>
        </>
      }
    >
      <div className="stf2-form">
        <div className="stf2-warning">
          <p className="stf2-warning__title">{warning}</p>
          <p className="stf2-warning__text">
            Повторно сервер ссылку не выдаст. Если потеряли — создайте новую (старая перестанет действовать).
          </p>
        </div>

        <div className="stf2-field">
          <p className="stf2-field__label">Ссылка</p>
          <code className="stf2-linkbox">{link}</code>
        </div>

        {expiresLabel ? <p className="stf2-dialog__meta">{expiresLabel}</p> : null}

        {copyFailed ? (
          <StaffV2Alert
            tone="warning"
            role="status"
            title="Не удалось скопировать автоматически"
            text="Браузер запретил доступ к буферу обмена. Скопируйте ссылку вручную из поля выше."
          />
        ) : null}

        <p className="stf2-dialog__fineprint">
          Письмо не отправлено автоматически: передайте ссылку сотруднику лично или в защищённом канале. Ссылка не
          индексируется и не пишется в логи интерфейса.
        </p>
      </div>
    </StaffV2Modal>
  )
}

export interface DeactivateStaffDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  memberName: string
  memberEmail: string
  pending: boolean
  error: string | null
  onConfirm: () => void
}

/** Подтверждение деактивации: доступ отзывается, сессии завершаются, аудит сохраняется. */
export function DeactivateStaffDialog({
  open,
  onOpenChange,
  memberName,
  memberEmail,
  pending,
  error,
  onConfirm,
}: DeactivateStaffDialogProps) {
  return (
    <StaffV2Modal
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      kicker="Команда · доступ"
      title="Деактивировать сотрудника"
      description="Доступ будет отозван, активные сессии завершены. Записи аудита и история сохраняются."
      footer={
        <>
          <p className="stf2-dialog__note">Последний активный владелец защищён и на стороне сервера.</p>
          <div className="stf2-dialog__actions">
            <Dialog.Close asChild>
              <button type="button" className="stf2-btn stf2-btn--ghost" disabled={pending}>
                Отмена
              </button>
            </Dialog.Close>
            <button
              type="button"
              className="stf2-btn stf2-btn--danger"
              onClick={onConfirm}
              disabled={pending}
              aria-busy={pending || undefined}
            >
              {pending ? <LoaderCircle aria-hidden="true" className="stf2-spin" /> : null}
              Деактивировать
            </button>
          </div>
        </>
      }
    >
      <div className="stf2-form">
        {error ? (
          <StaffV2Alert tone="error" role="alert" title="Деактивация не выполнена" text={error} />
        ) : null}

        <div className="stf2-deactivate-person">
          <p className="stf2-deactivate-person__name">{memberName}</p>
          <p className="stf2-deactivate-person__email stf2-mono">{memberEmail}</p>
        </div>

        <ul className="stf2-conseq">
          <li>Доступ будет отозван, активные сессии завершены.</li>
          <li>Записи аудита и история сохраняются.</li>
          <li>Последний владелец компании защищён: сервер отклонит деактивацию, если других владельцев нет.</li>
        </ul>

        <p className="stf2-callout stf2-callout--info">
          Деактивированный сотрудник не входит в CRM даже с паролем. История и аудит при этом сохраняются.
        </p>
      </div>
    </StaffV2Modal>
  )
}

/** Бейдж роли: владелец/менеджер/бухгалтер. */
export function StaffRoleBadge({ role }: { role: Role }) {
  return <span className={`stf2-chip stf2-chip--role stf2-chip--role-${role}`}>{ROLE_LABELS[role]}</span>
}

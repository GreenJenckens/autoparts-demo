import { CircleAlert, KeyRound, Loader2, Save } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { ProfilePatch } from '../../lib/settings-api'
import {
  PASSWORD_MIN_LENGTH,
  validatePasswordForm,
  validateProfileForm,
  type PasswordForm,
  type ProfileForm,
} from '../../lib/settings-model'

export interface ProfileTabProps {
  currentName: string
  currentEmail: string
  updatingProfile: boolean
  profileError: string | null
  profileNotice: string | null
  changingPassword: boolean
  passwordError: string | null
  passwordNotice: string | null
  onUpdateProfile: (patch: ProfilePatch) => void
  onChangePassword: (input: { currentPassword: string; newPassword: string }) => void
}

const EMPTY_PASSWORD_FORM: PasswordForm = {
  currentPassword: '',
  newPassword: '',
  confirmPassword: '',
}

/**
 * Вкладка «Профиль»: имя, email (смена только с текущим паролем) и смена пароля.
 * После успешной смены email/пароля сервер отзывает остальные сессии — UI
 * сообщает это честно, а не притворяется, что «всё как было».
 */
export function ProfileTab({
  currentName,
  currentEmail,
  updatingProfile,
  profileError,
  profileNotice,
  changingPassword,
  passwordError,
  passwordNotice,
  onUpdateProfile,
  onChangePassword,
}: ProfileTabProps) {
  const [profileForm, setProfileForm] = useState<ProfileForm>({
    name: currentName,
    email: currentEmail,
    currentPassword: '',
  })
  const [profileFieldErrors, setProfileFieldErrors] = useState<Partial<Record<keyof ProfileForm, string>>>({})
  const [passwordForm, setPasswordForm] = useState<PasswordForm>(EMPTY_PASSWORD_FORM)
  const [passwordFieldErrors, setPasswordFieldErrors] = useState<Partial<Record<keyof PasswordForm, string>>>({})

  useEffect(() => {
    setProfileForm({ name: currentName, email: currentEmail, currentPassword: '' })
  }, [currentName, currentEmail])

  const profileValidation = validateProfileForm(profileForm, currentEmail)
  const emailChanged = profileValidation.emailChanged
  const nameChanged = profileForm.name.trim() !== currentName.trim()

  function submitProfile(): void {
    const validation = validateProfileForm(profileForm, currentEmail)
    if (!validation.ok) {
      setProfileFieldErrors(validation.errors)
      return
    }
    setProfileFieldErrors({})
    if (!validation.emailChanged && !nameChanged) {
      return
    }
    const patch: ProfilePatch = {}
    if (nameChanged) {
      patch.name = validation.values.name
    }
    if (validation.emailChanged) {
      patch.email = validation.values.email
      patch.currentPassword = validation.values.currentPassword
    }
    onUpdateProfile(patch)
  }

  function submitPassword(): void {
    const validation = validatePasswordForm(passwordForm)
    if (!validation.ok) {
      setPasswordFieldErrors(validation.errors)
      return
    }
    setPasswordFieldErrors({})
    onChangePassword(validation.values)
    setPasswordForm(EMPTY_PASSWORD_FORM)
  }

  return (
    <div className="set2-layout set2-layout--profile">
      <section className="set2-sheet" aria-labelledby="profile-data-title">
        <div className="set2-sheet__head">
          <div>
            <h2 className="set2-sheet__title" id="profile-data-title">
              Данные профиля
            </h2>
            <p className="set2-sheet__desc">
              Имя можно изменить свободно. Смена email требует текущий пароль и завершает остальные сессии.
            </p>
          </div>
          <span className="set2-chip set2-chip--mono">{currentEmail}</span>
        </div>

        {profileNotice ? (
          <p role="status" className="set2-notice set2-notice--ok">
            {profileNotice}
          </p>
        ) : null}
        {profileError ? (
          <div role="alert" className="set2-notice set2-notice--error">
            <CircleAlert aria-hidden="true" className="set2-notice__icon" />
            <div className="set2-notice__body">
              <p className="set2-notice__title">Профиль не сохранён</p>
              <p className="set2-notice__text">{profileError}</p>
            </div>
          </div>
        ) : null}

        <div className="set2-form-grid set2-form-grid--2">
          <div className="set2-field">
            <label className="set2-field__label" htmlFor="profile-name">
              Имя
            </label>
            <input
              id="profile-name"
              name="name"
              className="set2-input"
              value={profileForm.name}
              onChange={(event) => setProfileForm((form) => ({ ...form, name: event.target.value }))}
              disabled={updatingProfile}
              aria-invalid={profileFieldErrors.name ? true : undefined}
              aria-describedby={profileFieldErrors.name ? 'profile-name-error' : undefined}
              autoComplete="name"
            />
            {profileFieldErrors.name ? (
              <p id="profile-name-error" role="alert" className="set2-field__error">
                {profileFieldErrors.name}
              </p>
            ) : null}
          </div>

          <div className="set2-field">
            <label className="set2-field__label" htmlFor="profile-email">
              Email
            </label>
            <input
              id="profile-email"
              name="email"
              type="email"
              inputMode="email"
              className="set2-input"
              value={profileForm.email}
              onChange={(event) => setProfileForm((form) => ({ ...form, email: event.target.value }))}
              disabled={updatingProfile}
              aria-invalid={profileFieldErrors.email ? true : undefined}
              aria-describedby={
                profileFieldErrors.email
                  ? 'profile-email-error'
                  : emailChanged
                    ? 'profile-email-hint'
                    : undefined
              }
              autoComplete="email"
            />
            {profileFieldErrors.email ? (
              <p id="profile-email-error" role="alert" className="set2-field__error">
                {profileFieldErrors.email}
              </p>
            ) : emailChanged ? (
              <p id="profile-email-hint" className="set2-field__hint">
                Смена email завершит остальные сессии после сохранения.
              </p>
            ) : null}
          </div>

          <div className="set2-field set2-field--full">
            <label className="set2-field__label" htmlFor="profile-current-password">
              Текущий пароль
            </label>
            <input
              id="profile-current-password"
              name="currentPassword"
              type="password"
              className="set2-input"
              value={profileForm.currentPassword}
              onChange={(event) => setProfileForm((form) => ({ ...form, currentPassword: event.target.value }))}
              disabled={updatingProfile}
              aria-invalid={profileFieldErrors.currentPassword ? true : undefined}
              aria-describedby={
                profileFieldErrors.currentPassword
                  ? 'profile-current-password-error'
                  : 'profile-current-password-hint'
              }
              autoComplete="current-password"
            />
            {profileFieldErrors.currentPassword ? (
              <p id="profile-current-password-error" role="alert" className="set2-field__error">
                {profileFieldErrors.currentPassword}
              </p>
            ) : (
              <p id="profile-current-password-hint" className="set2-field__hint">
                {emailChanged ? 'Обязателен для смены email' : 'Нужен только при смене email'}
              </p>
            )}
          </div>
        </div>

        <div className="set2-form-actions">
          <button
            type="button"
            className="set2-btn set2-btn--primary"
            onClick={submitProfile}
            disabled={updatingProfile || (!nameChanged && !emailChanged)}
            aria-busy={updatingProfile || undefined}
          >
            {updatingProfile ? (
              <Loader2 aria-hidden="true" className="set2-spin" />
            ) : (
              <Save aria-hidden="true" />
            )}
            Сохранить профиль
            {updatingProfile ? <span className="set2-sr-only">Сохраняем профиль</span> : null}
          </button>
          <p className="set2-form-actions__hint">
            {nameChanged || emailChanged ? 'Есть несохранённые изменения.' : 'Изменений нет.'}
          </p>
        </div>
      </section>

      <section className="set2-sheet" aria-labelledby="profile-password-title">
        <div className="set2-sheet__head">
          <div>
            <h2 className="set2-sheet__title" id="profile-password-title">
              Смена пароля
            </h2>
            <p className="set2-sheet__desc">
              Новый пароль — не короче {PASSWORD_MIN_LENGTH} символов. После смены остальные сессии завершаются, текущая
              остаётся.
            </p>
          </div>
          <span className="set2-chip set2-chip--mono">от {PASSWORD_MIN_LENGTH} символов</span>
        </div>

        {passwordNotice ? (
          <p role="status" className="set2-notice set2-notice--ok">
            {passwordNotice}
          </p>
        ) : null}
        {passwordError ? (
          <div role="alert" className="set2-notice set2-notice--error">
            <CircleAlert aria-hidden="true" className="set2-notice__icon" />
            <div className="set2-notice__body">
              <p className="set2-notice__title">Пароль не изменён</p>
              <p className="set2-notice__text">{passwordError}</p>
            </div>
          </div>
        ) : null}

        <div className="set2-form-stack">
          <div className="set2-field">
            <label className="set2-field__label" htmlFor="password-current">
              Текущий пароль
            </label>
            <input
              id="password-current"
              name="currentPassword"
              type="password"
              className="set2-input"
              value={passwordForm.currentPassword}
              onChange={(event) =>
                setPasswordForm((form) => ({ ...form, currentPassword: event.target.value }))
              }
              disabled={changingPassword}
              aria-invalid={passwordFieldErrors.currentPassword ? true : undefined}
              aria-describedby={passwordFieldErrors.currentPassword ? 'password-current-error' : undefined}
              autoComplete="current-password"
            />
            {passwordFieldErrors.currentPassword ? (
              <p id="password-current-error" role="alert" className="set2-field__error">
                {passwordFieldErrors.currentPassword}
              </p>
            ) : null}
          </div>

          <div className="set2-field">
            <label className="set2-field__label" htmlFor="password-new">
              Новый пароль
            </label>
            <input
              id="password-new"
              name="newPassword"
              type="password"
              className="set2-input"
              value={passwordForm.newPassword}
              onChange={(event) => setPasswordForm((form) => ({ ...form, newPassword: event.target.value }))}
              disabled={changingPassword}
              aria-invalid={passwordFieldErrors.newPassword ? true : undefined}
              aria-describedby={passwordFieldErrors.newPassword ? 'password-new-error' : 'password-new-hint'}
              autoComplete="new-password"
            />
            {passwordFieldErrors.newPassword ? (
              <p id="password-new-error" role="alert" className="set2-field__error">
                {passwordFieldErrors.newPassword}
              </p>
            ) : (
              <p id="password-new-hint" className="set2-field__hint">
                Не короче {PASSWORD_MIN_LENGTH} символов.
              </p>
            )}
          </div>

          <div className="set2-field">
            <label className="set2-field__label" htmlFor="password-confirm">
              Повторите новый пароль
            </label>
            <input
              id="password-confirm"
              name="confirmPassword"
              type="password"
              className="set2-input"
              value={passwordForm.confirmPassword}
              onChange={(event) =>
                setPasswordForm((form) => ({ ...form, confirmPassword: event.target.value }))
              }
              disabled={changingPassword}
              aria-invalid={passwordFieldErrors.confirmPassword ? true : undefined}
              aria-describedby={passwordFieldErrors.confirmPassword ? 'password-confirm-error' : undefined}
              autoComplete="new-password"
            />
            {passwordFieldErrors.confirmPassword ? (
              <p id="password-confirm-error" role="alert" className="set2-field__error">
                {passwordFieldErrors.confirmPassword}
              </p>
            ) : null}
          </div>
        </div>

        <div className="set2-form-actions">
          <button
            type="button"
            className="set2-btn set2-btn--secondary"
            onClick={submitPassword}
            disabled={
              changingPassword ||
              (passwordForm.currentPassword.length === 0 && passwordForm.newPassword.length === 0)
            }
            aria-busy={changingPassword || undefined}
          >
            {changingPassword ? (
              <Loader2 aria-hidden="true" className="set2-spin" />
            ) : (
              <KeyRound aria-hidden="true" />
            )}
            Сменить пароль
            {changingPassword ? <span className="set2-sr-only">Меняем пароль</span> : null}
          </button>
          <p className="set2-form-actions__hint">
            Пароль не показывается и не сохраняется в браузере после отправки.
          </p>
        </div>
      </section>
    </div>
  )
}

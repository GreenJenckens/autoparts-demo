import { CircleAlert, Info, Loader2, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'

import { apiFetch, describeApiError } from '../../lib/api'

interface TotpStatus {
  enabled: boolean
  recoveryCodesLeft: number
}

interface TotpSetup {
  secret: string
  otpauthUrl: string
}

interface TotpEnableResult {
  recoveryCodes: string[]
}

/**
 * Безопасность аккаунта: TOTP-2FA. Секрет и recovery-коды показываются один раз;
 * после включения вход требует код из приложения-аутентификатора.
 */
export function SecurityTab() {
  const [status, setStatus] = useState<TotpStatus | null>(null)
  const [setup, setSetup] = useState<TotpSetup | null>(null)
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  async function loadStatus(): Promise<void> {
    try {
      setStatus(await apiFetch<TotpStatus>('/auth/totp'))
      setError(null)
    } catch (cause) {
      setError(describeApiError(cause))
    }
  }

  useEffect(() => {
    void loadStatus()
  }, [])

  async function startSetup(): Promise<void> {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      setSetup(await apiFetch<TotpSetup>('/auth/totp/setup', { method: 'POST' }))
      setCode('')
    } catch (cause) {
      setError(describeApiError(cause))
    } finally {
      setBusy(false)
    }
  }

  async function enable(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const result = await apiFetch<TotpEnableResult>('/auth/totp/enable', {
        method: 'POST',
        json: { code: code.trim() },
      })
      setRecoveryCodes(result.recoveryCodes)
      setSetup(null)
      setCode('')
      setNotice('2FA включена. Сохрани recovery-коды: они показываются один раз.')
      await loadStatus()
    } catch (cause) {
      setError(describeApiError(cause))
    } finally {
      setBusy(false)
    }
  }

  async function disable(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await apiFetch('/auth/totp/disable', {
        method: 'POST',
        json: { password, code: code.trim() },
      })
      setPassword('')
      setCode('')
      setNotice('2FA отключена.')
      await loadStatus()
    } catch (cause) {
      setError(describeApiError(cause))
    } finally {
      setBusy(false)
    }
  }

  const statusChip =
    status === null
      ? { label: 'статус неизвестен', tone: '' }
      : status.enabled
        ? { label: 'включена', tone: ' set2-chip--ok' }
        : { label: 'выключена', tone: '' }

  return (
    <section className="set2-sheet set2-sheet--security" aria-labelledby="totp-title">
      <div className="set2-sheet__head">
        <div>
          <h2 className="set2-sheet__title" id="totp-title">
            Двухфакторная аутентификация
          </h2>
          <p className="set2-sheet__desc">
            TOTP-код из приложения (Google Authenticator, Aegis, 1Password и т.п.). Пароль остаётся первым фактором; без
            кода вход невозможен.
          </p>
        </div>
        <div className="set2-sheet__meta-group">
          <span className={`set2-chip${statusChip.tone}`}>{statusChip.label}</span>
          {status?.enabled === true ? (
            <span className="set2-sheet__meta set2-mono">
              recovery-кодов: {status.recoveryCodesLeft}
            </span>
          ) : null}
        </div>
      </div>

      {error ? (
        <div role="alert" className="set2-notice set2-notice--error">
          <CircleAlert aria-hidden="true" className="set2-notice__icon" />
          <div className="set2-notice__body">
            <p className="set2-notice__title">Не удалось выполнить</p>
            <p className="set2-notice__text">{error}</p>
          </div>
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="set2-notice set2-notice--ok">
          <ShieldCheck aria-hidden="true" className="set2-notice__icon" />
          <div className="set2-notice__body">
            <p className="set2-notice__title">Готово</p>
            <p className="set2-notice__text">{notice}</p>
          </div>
        </div>
      ) : null}

      {status === null && error === null ? (
        <p role="status" className="set2-loading-line">
          <Loader2 aria-hidden="true" className="set2-spin" />
          Загружаем статус…
        </p>
      ) : null}

      {recoveryCodes ? (
        <div className="set2-secret-box set2-secret-box--warn">
          <p className="set2-secret-box__title">Recovery-коды (каждый одноразовый)</p>
          <pre className="set2-codes">{recoveryCodes.join('\n')}</pre>
          <p className="set2-secret-box__note">
            Коды показываются один раз — сохраните их в надёжном месте. После скрытия сервер повторно их не отдаст.
          </p>
          <div className="set2-form-actions">
            <button
              type="button"
              className="set2-btn set2-btn--secondary"
              onClick={() => {
                setRecoveryCodes(null)
                setNotice('Recovery-коды скрыты из интерфейса.')
              }}
            >
              Я сохранил коды
            </button>
          </div>
        </div>
      ) : null}

      {status?.enabled === true && recoveryCodes === null ? (
        <div className="set2-form-stack">
          <p className="set2-status-line">
            Статус: <span className="set2-status-line__ok">включена</span> · осталось recovery-кодов:{' '}
            <span className="set2-mono">{status.recoveryCodesLeft}</span>
          </p>
          <p className="set2-sheet__text">
            Чтобы отключить 2FA, подтвердите действие паролем и текущим кодом из приложения-аутентификатора.
          </p>
          <div className="set2-form-grid set2-form-grid--2">
            <div className="set2-field">
              <label className="set2-field__label" htmlFor="totp-disable-password">
                Пароль
              </label>
              <input
                id="totp-disable-password"
                type="password"
                autoComplete="current-password"
                className="set2-input"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={busy}
              />
            </div>
            <div className="set2-field">
              <label className="set2-field__label" htmlFor="totp-disable-code">
                Текущий код
              </label>
              <input
                id="totp-disable-code"
                className="set2-input set2-input--mono"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                disabled={busy}
              />
            </div>
          </div>
          <div className="set2-form-actions">
            <button
              type="button"
              className="set2-btn set2-btn--danger"
              onClick={() => void disable()}
              disabled={busy || password.length === 0 || code.trim().length === 0}
              aria-busy={busy || undefined}
            >
              {busy ? <Loader2 aria-hidden="true" className="set2-spin" /> : null}
              Отключить 2FA
              {busy ? <span className="set2-sr-only">Отключаем</span> : null}
            </button>
            <p className="set2-form-actions__hint">
              Пароль и код проверяются на сервере; без обоих полей кнопка неактивна.
            </p>
          </div>
        </div>
      ) : null}

      {status?.enabled === false && setup === null && recoveryCodes === null ? (
        <div className="set2-form-stack">
          <p className="set2-sheet__text">Сейчас 2FA выключена. Рекомендуется включить для owner.</p>
          <div className="set2-form-actions">
            <button
              type="button"
              className="set2-btn set2-btn--primary"
              onClick={() => void startSetup()}
              disabled={busy}
              aria-busy={busy || undefined}
            >
              {busy ? <Loader2 aria-hidden="true" className="set2-spin" /> : <ShieldCheck aria-hidden="true" />}
              Включить 2FA
              {busy ? <span className="set2-sr-only">Готовим секрет</span> : null}
            </button>
            <p className="set2-form-actions__hint">Секрет и QR-ссылка будут показаны один раз на следующем шаге.</p>
          </div>
        </div>
      ) : null}

      {setup ? (
        <div className="set2-form-stack">
          <div className="set2-secret-box">
            <p className="set2-secret-box__title">Добавьте секрет в приложение-аутентификатор</p>
            <p className="set2-secret-box__code">{setup.secret}</p>
            <a className="set2-link" href={setup.otpauthUrl}>
              otpauth-ссылка для приложения
            </a>
            <p className="set2-secret-box__note">
              Секрет показывается один раз. Не передавайте его другим людям и не публикуйте.
            </p>
          </div>
          <div className="set2-form-grid set2-form-grid--1">
            <div className="set2-field">
              <label className="set2-field__label" htmlFor="totp-enable-code">
                Код из приложения
              </label>
              <input
                id="totp-enable-code"
                className="set2-input set2-input--mono"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                disabled={busy}
                autoFocus
              />
            </div>
          </div>
          <div className="set2-form-actions">
            <button
              type="button"
              className="set2-btn set2-btn--primary"
              onClick={() => void enable()}
              disabled={busy || code.trim().length === 0}
              aria-busy={busy || undefined}
            >
              {busy ? <Loader2 aria-hidden="true" className="set2-spin" /> : null}
              Подтвердить и включить
              {busy ? <span className="set2-sr-only">Проверяем</span> : null}
            </button>
            <button
              type="button"
              className="set2-btn set2-btn--ghost"
              onClick={() => setSetup(null)}
              disabled={busy}
            >
              Отмена
            </button>
          </div>
        </div>
      ) : null}

      <div className="set2-sheet__foot">
        <div className="set2-notice set2-notice--info">
          <Info aria-hidden="true" className="set2-notice__icon" />
          <div className="set2-notice__body">
            <p className="set2-notice__title">Секреты показываются один раз</p>
            <p className="set2-notice__text">
              Секрет TOTP и recovery-коды не сохраняются в браузере и не показываются повторно после закрытия блока.
            </p>
          </div>
        </div>
      </div>
    </section>
  )
}

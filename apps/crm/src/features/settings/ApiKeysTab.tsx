import { Check, CircleAlert, Copy, KeyRound, Loader2, Plus, RotateCw, Trash2, X } from 'lucide-react'
import { useState } from 'react'

import { describeSettingsError, type CreatedApiKey } from '../../lib/settings-api'
import { copyTextToClipboard } from '../../lib/clipboard'
import { toApiKeyView, type ApiKeyDto, type ApiKeyView } from '../../lib/settings-model'
import { Set2State } from './SettingsV2Layout'

export interface ApiKeysTabProps {
  keys: readonly ApiKeyDto[]
  isPending: boolean
  error: unknown
  creating: boolean
  createError: string | null
  /** Созданный ключ: сырой секрет показывается один раз и не кэшируется. */
  created: CreatedApiKey | null
  revokingId: string | null
  revokeError: string | null
  onRetry: () => void
  onCreate: (name: string) => void
  onDismissCreated: () => void
  onRevoke: (key: ApiKeyView) => void
}

/**
 * Вкладка «API-ключи» (только владелец): создание с однократным показом ключа,
 * список префиксов и отзыв. Секрет никогда не показывается повторно — сервер
 * хранит только SHA-256.
 */
export function ApiKeysTab({
  keys,
  isPending,
  error,
  creating,
  createError,
  created,
  revokingId,
  revokeError,
  onRetry,
  onCreate,
  onDismissCreated,
  onRevoke,
}: ApiKeysTabProps) {
  const [name, setName] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null)

  const views = keys.map(toApiKeyView)
  const activeCount = views.filter((key) => !key.revoked).length
  const revokedCount = views.length - activeCount

  function submit(): void {
    const trimmed = name.trim()
    if (trimmed.length === 0) {
      setNameError('Укажите название ключа — по нему вы будете отличать ключи.')
      return
    }
    if (trimmed.length > 100) {
      setNameError('Название ключа — не длиннее 100 символов')
      return
    }
    setNameError(null)
    onCreate(trimmed)
  }

  return (
    <div className="set2-stack">
      <section className="set2-sheet" aria-labelledby="api-key-create-title">
        <div className="set2-sheet__head">
          <div>
            <h2 className="set2-sheet__title" id="api-key-create-title">
              Публичный API компании
            </h2>
            <p className="set2-sheet__desc">
              Ключ даёт read-only доступ к разрешённым полям компании (`company:read`). Write-операции по ключу не
              поддерживаются. Сырой ключ показывается один раз, в базе хранится только SHA-256.
            </p>
          </div>
          <div className="set2-sheet__meta-group">
            <span className="set2-chip set2-chip--mono">read-only · company:read</span>
          </div>
        </div>

        {createError ? (
          <div role="alert" className="set2-notice set2-notice--error">
            <CircleAlert aria-hidden="true" className="set2-notice__icon" />
            <div className="set2-notice__body">
              <p className="set2-notice__title">Ключ не создан</p>
              <p className="set2-notice__text">{createError}</p>
            </div>
          </div>
        ) : null}

        {created ? (
          <div className="set2-secret-box set2-secret-box--warn">
            <p className="set2-secret-box__title">Ключ «{created.apiKey.name}» создан</p>
            <p className="set2-secret-box__note">
              Скопируйте его сейчас: повторно сервер ключ не покажет. Потерянный ключ нужно отозвать и создать новый.
            </p>
            <div className="set2-key-line">
              <code className="set2-key-line__value">{created.rawKey}</code>
              <button
                type="button"
                className="set2-btn set2-btn--secondary set2-btn--sm"
                onClick={() => {
                  void copyTextToClipboard(created.rawKey).then((ok) => setCopied(ok))
                }}
              >
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                {copied ? 'Скопировано' : 'Скопировать'}
              </button>
              <button
                type="button"
                className="set2-btn set2-btn--ghost set2-btn--sm"
                onClick={onDismissCreated}
              >
                <X aria-hidden="true" />
                Скрыть
              </button>
            </div>
            {copied ? (
              <p role="status" className="set2-secret-box__ok">
                Ключ в буфере обмена. Вставьте его в защищённое место.
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="set2-key-create">
          <div className="set2-field">
            <label className="set2-field__label" htmlFor="api-key-name">
              Название ключа
            </label>
            <input
              id="api-key-name"
              name="apiKeyName"
              className="set2-input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Например: сайт или интеграция с бухгалтерией"
              disabled={creating}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? 'api-key-name-error' : undefined}
              maxLength={100}
            />
            {nameError ? (
              <p id="api-key-name-error" role="alert" className="set2-field__error">
                {nameError}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            className="set2-btn set2-btn--primary"
            onClick={submit}
            disabled={creating}
            aria-busy={creating || undefined}
          >
            {creating ? (
              <Loader2 aria-hidden="true" className="set2-spin" />
            ) : (
              <Plus aria-hidden="true" />
            )}
            Создать ключ
            {creating ? <span className="set2-sr-only">Создаём ключ</span> : null}
          </button>
        </div>
      </section>

      <section className="set2-sheet" aria-labelledby="api-key-list-title">
        <div className="set2-sheet__head">
          <div>
            <h2 className="set2-sheet__title" id="api-key-list-title">
              Ключи компании
            </h2>
            <p className="set2-sheet__desc">
              Показывается только префикс: полный секрет не хранится и не отображается.
            </p>
          </div>
          <div className="set2-sheet__actions">
            {!isPending && !error ? (
              <span className="set2-chip set2-chip--mono">
                активных {activeCount} · отозвано {revokedCount}
              </span>
            ) : null}
            <button
              type="button"
              className="set2-btn set2-btn--secondary set2-btn--sm"
              onClick={onRetry}
            >
              <RotateCw aria-hidden="true" />
              Обновить
            </button>
          </div>
        </div>

        {revokeError ? (
          <div role="alert" className="set2-notice set2-notice--error">
            <CircleAlert aria-hidden="true" className="set2-notice__icon" />
            <div className="set2-notice__body">
              <p className="set2-notice__title">Ключ не отозван</p>
              <p className="set2-notice__text">{revokeError}</p>
            </div>
          </div>
        ) : null}

        {isPending ? (
          <Set2State kind="loading" compact title="Загружаем API-ключи…" />
        ) : error ? (
          <Set2State
            kind="error"
            compact
            title="Ключи не загружены"
            description={describeSettingsError(error)}
          />
        ) : views.length === 0 ? (
          <Set2State
            kind="empty"
            compact
            title="Ключей пока нет"
            description="Создайте ключ, если внешней системе нужен read-only доступ к разрешённым полям компании."
          />
        ) : (
          <ul aria-label="Список API-ключей" className="set2-list">
            {views.map((key) => (
              <li key={key.id} className="set2-row">
                <span aria-hidden="true" className="set2-icon-tile">
                  <KeyRound />
                </span>
                <div className="set2-row__main">
                  <p className="set2-row__title">
                    <span className="set2-row__name">{key.name}</span>
                    <code className="set2-code">{key.prefixLabel}</code>
                    {key.revoked ? (
                      <span className="set2-badge">отозван</span>
                    ) : (
                      <span className="set2-badge set2-badge--ok">
                        <span aria-hidden="true" className="set2-badge__dot" />
                        активен
                      </span>
                    )}
                  </p>
                  <p className="set2-row__meta">
                    Создан: {key.createdAtLabel} · {key.lastUsedLabel}
                  </p>
                  <p className="set2-row__meta">Scopes: {key.scopesLabel}</p>
                </div>
                <div className="set2-row__side">
                  {key.revoked ? null : confirmRevokeId === key.id ? (
                    <span className="set2-row__confirm">
                      <button
                        type="button"
                        className="set2-btn set2-btn--danger set2-btn--sm"
                        onClick={() => onRevoke(key)}
                        disabled={revokingId === key.id}
                        aria-busy={revokingId === key.id || undefined}
                      >
                        {revokingId === key.id ? (
                          <Loader2 aria-hidden="true" className="set2-spin" />
                        ) : (
                          <Trash2 aria-hidden="true" />
                        )}
                        Подтвердить отзыв
                        {revokingId === key.id ? <span className="set2-sr-only">Отзываем</span> : null}
                      </button>
                      <button
                        type="button"
                        className="set2-btn set2-btn--ghost set2-btn--sm"
                        onClick={() => setConfirmRevokeId(null)}
                      >
                        Отмена
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="set2-btn set2-btn--secondary set2-btn--sm"
                      onClick={() => setConfirmRevokeId(key.id)}
                    >
                      <Trash2 aria-hidden="true" />
                      Отозвать
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="set2-sheet__footnote">
          Отозванный ключ сразу перестаёт работать (401). Повторный отзыв сервер отклоняет как «не найдено».
        </p>
      </section>
    </div>
  )
}

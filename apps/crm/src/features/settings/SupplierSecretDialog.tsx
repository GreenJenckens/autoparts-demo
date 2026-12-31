import { Button, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useState } from 'react'

import { describeIntegrationSecretError } from '../../lib/integrations-api'
import {
  hasModeSwitch,
  secretModeFor,
  validateSecretForm,
  type IntegrationSecretDefinition,
  type IntegrationSecretField,
} from '../../lib/integrations-model'
import { Modal } from '../orders/OrderDialogs'

export interface SupplierSecretDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  definition: IntegrationSecretDefinition | null
  /** Сохранение на сервере: локальная валидация уже пройдена, payload безопасен. */
  onSubmit: (secret: Record<string, string>) => Promise<void>
  /** Вызывается после успешного ответа сервера (родитель закрывает диалог и ставит статус). */
  onSaved: () => void
}

function SecretFieldInput({
  spec,
  value,
  error,
  disabled,
  onChange,
}: {
  spec: IntegrationSecretField
  value: string
  error: string | undefined
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium text-muted">
      {spec.label}
      {spec.required ? <span className="text-danger">*</span> : <span className="font-normal">(необязательно)</span>}
      <Input
        name={`secret-${spec.key}`}
        type={spec.secret ? 'password' : 'text'}
        autoComplete={spec.secret ? 'new-password' : 'off'}
        spellCheck={false}
        value={value}
        placeholder={spec.placeholder}
        disabled={disabled}
        invalid={Boolean(error)}
        onChange={(event) => onChange(event.target.value)}
        aria-label={spec.label}
      />
      {spec.help ? <span className="font-normal leading-snug text-muted">{spec.help}</span> : null}
      {error ? (
        <span role="alert" className="text-xs font-medium text-danger">
          {error}
        </span>
      ) : null}
    </label>
  )
}

/**
 * Диалог настройки зашифрованного секрета поставщика/FAPI.
 * Значения не показываются после сохранения: сервер отдаёт только факт наличия.
 */
export function SupplierSecretDialog({
  open,
  onOpenChange,
  definition,
  onSubmit,
  onSaved,
}: SupplierSecretDialogProps) {
  const [modeId, setModeId] = useState('default')
  const [values, setValues] = useState<Record<string, string>>({})
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open || !definition) return
    setModeId(definition.modes[0]?.id ?? 'default')
    setValues({})
    setFieldErrors({})
    setSubmitError(null)
    setSaving(false)
  }, [open, definition])

  const mode = definition ? secretModeFor(definition, modeId) : null

  function changeMode(nextModeId: string): void {
    setModeId(nextModeId)
    setValues({})
    setFieldErrors({})
    setSubmitError(null)
  }

  async function submit(): Promise<void> {
    if (!definition || saving) return
    const validation = validateSecretForm(definition, modeId, values)
    setFieldErrors(validation.errors)
    if (!validation.ok) return

    setSaving(true)
    setSubmitError(null)
    try {
      await onSubmit(validation.payload)
      // Успех: значения тотчас забываются, в DOM их уже нет.
      setValues({})
      setFieldErrors({})
      onSaved()
    } catch (error) {
      setSubmitError(describeIntegrationSecretError(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={definition ? `Секрет: ${definition.title}` : 'Секрет интеграции'}
      description="Значения передаются один раз и хранятся на сервере в зашифрованном виде. После сохранения они не отображаются — только факт «настроен»."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={saving}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button onClick={() => void submit()} loading={saving} loadingLabel="Сохраняем секрет" disabled={!definition}>
            Сохранить секрет
          </Button>
        </>
      }
    >
      {submitError ? (
        <div className="mb-3">
          <Status kind="error" compact title="Секрет не сохранён" description={submitError} />
        </div>
      ) : null}

      {definition ? (
        <div className="flex flex-col gap-3">
          {hasModeSwitch(definition) ? (
            <fieldset className="flex flex-col gap-1.5">
              <legend className="text-xs font-medium text-muted">Способ доступа</legend>
              <div className="flex flex-wrap gap-1.5">
                {definition.modes.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => changeMode(entry.id)}
                    disabled={saving}
                    aria-pressed={modeId === entry.id}
                    className={
                      'rounded-pill border px-3 py-1.5 text-xs font-medium transition-colors ' +
                      (modeId === entry.id
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border bg-surface text-muted hover:text-text')
                    }
                  >
                    {entry.label}
                  </button>
                ))}
              </div>
            </fieldset>
          ) : null}

          {mode?.fields.map((spec) => (
            <SecretFieldInput
              key={spec.key}
              spec={spec}
              value={values[spec.key] ?? ''}
              error={fieldErrors[spec.key]}
              disabled={saving}
              onChange={(value) =>
                setValues((current) => ({
                  ...current,
                  [spec.key]: value,
                }))
              }
            />
          ))}

          <p className="rounded-md border border-border bg-surface-2/40 px-3 py-2 text-xs leading-relaxed text-muted">
            Ключи и пароли не отображаются после сохранения и не попадают в журналы/аудит. Статус поставщика останется
            <span className="font-mono"> blocked_external</span>, пока адаптер не подтвердит готовность.
          </p>

          <p className="text-xs text-muted">
            Проверка соединения появится вместе с адаптером (эндпоинта проверки пока нет — фиктивный запрос не выполняем).
          </p>
        </div>
      ) : null}
    </Modal>
  )
}

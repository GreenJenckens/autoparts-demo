import * as React from 'react'

import { cn } from '../lib/cn'

export interface FieldProps {
  label: React.ReactNode
  /** Явный id контрола. Если не задан, генерируется автоматически. */
  id?: string
  htmlFor?: string
  hint?: React.ReactNode
  error?: string | null
  required?: boolean
  className?: string
  children: React.ReactNode
}

/**
 * Поле формы: подпись, подсказка, ошибка и автосвязка с контролом.
 *
 * Контрол-ребёнок получает `id`, `aria-invalid` (при ошибке) и `aria-describedby`.
 * `Input` прокидывает эти props в нативный `<input>`, поэтому связка работает
 * без дизайнерской разметки в каждом экране. Если нужен другой контрол,
 * он должен пробрасывать `id`/`aria-*` на фокусируемый элемент.
 */
export function Field({ label, id, htmlFor, hint, error, required = false, className, children }: FieldProps) {
  const generatedId = `pulse-field-${React.useId().replace(/[:]/g, '')}`
  const controlId = id ?? htmlFor ?? generatedId
  const hintId = hint ? `${controlId}-hint` : undefined
  const errorId = error ? `${controlId}-error` : undefined
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined

  const control = React.isValidElement(children)
    ? React.cloneElement(children as React.ReactElement<Record<string, unknown>>, {
        id: controlId,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': describedBy,
        invalid: error ? true : undefined,
      })
    : children

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={controlId} className="flex items-center gap-1 text-sm font-medium text-text">
        {label}
        {required ? (
          <span aria-hidden="true" className="text-accent">
            *
          </span>
        ) : null}
        {required ? <span className="pulse-sr-only">обязательно для заполнения</span> : null}
      </label>

      {control}

      {error ? (
        <p id={errorId} role="alert" className="text-xs font-medium text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-xs leading-relaxed text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  )
}

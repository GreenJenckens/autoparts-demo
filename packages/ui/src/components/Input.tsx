import type * as React from 'react'

import { cn } from '../lib/cn'

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  /** Ошибка валидации: красная рамка + aria-invalid. */
  invalid?: boolean
  /** Ссылка на нативный input (React 19 передаёт ref как обычный prop). */
  ref?: React.Ref<HTMLInputElement>
}

/**
 * Текстовое поле «Демоа». Рамка 3:1 к фону, явный фокус-ринг,
 * ошибка дублируется цветом и атрибутом, а не только цветом.
 */
export function Input({ className, invalid = false, ref, ...props }: InputProps) {
  return (
    <input
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cn(
        'h-11 w-full rounded-md border bg-surface px-3.5 text-sm text-text shadow-inset',
        'placeholder:text-muted',
        'transition-[border-color,box-shadow] duration-150 motion-reduce:transition-none',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-bg',
        invalid
          ? 'border-danger focus-visible:ring-danger'
          : 'border-border-strong focus-visible:border-accent focus-visible:ring-focus',
        'disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-muted',
        className,
      )}
      {...props}
    />
  )
}

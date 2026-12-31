import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { Loader2 } from 'lucide-react'
import type * as React from 'react'

import { cn } from '../lib/cn'

const buttonVariants = cva(
  [
    'inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-pill font-semibold',
    'transition-[background-color,color,border-color,box-shadow,opacity] duration-150 motion-reduce:transition-none',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg',
    'disabled:pointer-events-none disabled:opacity-55',
    '[&_svg]:size-4 [&_svg]:shrink-0',
  ].join(' '),
  {
    variants: {
      variant: {
        primary: 'bg-accent-fill text-accent-fill-fg shadow-soft hover:bg-accent-fill-hover active:bg-accent-fill-active',
        secondary: 'border border-border-strong bg-surface text-text hover:bg-surface-2',
        ghost: 'text-text hover:bg-surface-2',
        danger: 'bg-danger-fill text-white hover:opacity-90',
        link: 'rounded-sm text-link underline-offset-4 hover:text-link-hover hover:underline',
      },
      size: {
        sm: 'h-8 px-3 text-xs',
        md: 'h-10 px-4 text-sm',
        lg: 'h-12 px-6 text-base',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'md',
    },
  },
)

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  /** Отрисовывать дочерний элемент (например, ссылку) в стилях кнопки. */
  asChild?: boolean
  /** Показать спиннер и заблокировать повторное нажатие. */
  loading?: boolean
  /** Текст для скринридера во время загрузки. */
  loadingLabel?: string
}

/**
 * Кнопка «AutoParts Demo». Всегда `type="button"` по умолчанию, чтобы не отправлять формы случайно.
 * Во время загрузки остаётся в потоке и сохраняет ширину, чтобы интерфейс не «прыгал».
 * Режим `asChild` ожидает ровно одного ребёнка и не совмещается с `loading`.
 */
export function Button({
  className,
  variant,
  size,
  asChild = false,
  loading = false,
  loadingLabel = 'Загрузка',
  disabled,
  type = 'button',
  children,
  ...props
}: ButtonProps) {
  const classes = cn(buttonVariants({ variant, size }), className)

  if (asChild) {
    return (
      <Slot className={classes} {...props}>
        {children}
      </Slot>
    )
  }

  const isDisabled = disabled === true || loading

  return (
    <button
      type={type}
      className={classes}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Loader2 aria-hidden="true" className="pulse-spinner" /> : null}
      {children}
      {loading ? <span className="pulse-sr-only">{loadingLabel}</span> : null}
    </button>
  )
}

export { buttonVariants }

import {
  CircleAlert,
  CircleCheck,
  Inbox,
  Info,
  Loader2,
  ShieldOff,
  TriangleAlert,
  WifiOff,
  type LucideIcon,
} from 'lucide-react'
import type * as React from 'react'

import { cn } from '../lib/cn'

/** Состояния экранов и секций из ТЗ 7.1. Используются вместо «пустого белого экрана». */
export type StatusKind = 'loading' | 'empty' | 'error' | 'no-access' | 'offline' | 'success' | 'warning' | 'info'

interface StatusPreset {
  icon: LucideIcon
  iconClass: string
  containerClass: string
}

const presets: Record<StatusKind, StatusPreset> = {
  loading: {
    icon: Loader2,
    iconClass: 'pulse-spinner text-accent',
    containerClass: 'border-border bg-surface',
  },
  empty: {
    icon: Inbox,
    iconClass: 'text-muted',
    containerClass: 'border-border bg-surface',
  },
  error: {
    icon: CircleAlert,
    iconClass: 'text-danger',
    containerClass: 'border-danger/30 bg-danger-soft',
  },
  'no-access': {
    icon: ShieldOff,
    iconClass: 'text-warning',
    containerClass: 'border-warning/30 bg-warning-soft',
  },
  offline: {
    icon: WifiOff,
    iconClass: 'text-warning',
    containerClass: 'border-warning/35 bg-warning-soft',
  },
  success: {
    icon: CircleCheck,
    iconClass: 'text-success',
    containerClass: 'border-success/30 bg-success-soft',
  },
  warning: {
    icon: TriangleAlert,
    iconClass: 'text-warning',
    containerClass: 'border-warning/30 bg-warning-soft',
  },
  info: {
    icon: Info,
    iconClass: 'text-info',
    containerClass: 'border-info/30 bg-info-soft',
  },
}

export interface StatusProps {
  kind: StatusKind
  title: React.ReactNode
  description?: React.ReactNode
  /** Действия: кнопка «Повторить», ссылка на вход и т. п. */
  actions?: React.ReactNode
  /** Дополнительная строка: код ошибки, ID функции матрицы, время обновления. */
  meta?: React.ReactNode
  className?: string
  /** Компактный вариант для встраивания в карточку/панель. */
  compact?: boolean
  /** Показывать ли иконку. */
  withIcon?: boolean
  /** Тег заголовка состояния: по умолчанию абзац; для полноэкранных страниц — h1. */
  titleAs?: 'p' | 'h1' | 'h2' | 'h3'
}

/**
 * Честное состояние интерфейса: загрузка, пусто, ошибка, нет доступа,
 * потеря связи. Текст объясняет, что произошло и что делать, без «фейкового успеха».
 */
export function Status({
  kind,
  title,
  description,
  actions,
  meta,
  className,
  compact = false,
  withIcon = true,
  titleAs = 'p',
}: StatusProps) {
  const preset = presets[kind]
  const Icon = preset.icon
  const isAlert = kind === 'error' || kind === 'offline' || kind === 'no-access'
  const TitleTag = titleAs

  return (
    <div
      role={isAlert ? 'alert' : 'status'}
      aria-live={kind === 'loading' ? 'polite' : undefined}
      className={cn(
        'flex w-full flex-col items-center justify-center rounded-xl border text-center',
        preset.containerClass,
        compact ? 'gap-2 px-4 py-5' : 'gap-3 px-6 py-10',
        className,
      )}
    >
      {withIcon ? (
        <span
          aria-hidden="true"
          className={cn('flex items-center justify-center rounded-full bg-bg/70', compact ? 'size-9' : 'size-12')}
        >
          <Icon className={cn(compact ? 'size-4' : 'size-6', preset.iconClass)} />
        </span>
      ) : null}

      <div className="flex max-w-md flex-col items-center gap-1">
        <TitleTag className={cn('font-semibold text-text', compact ? 'text-sm' : 'text-base')}>{title}</TitleTag>
        {description ? <p className="text-sm leading-relaxed text-muted">{description}</p> : null}
      </div>

      {meta ? <div className="text-xs text-muted">{meta}</div> : null}
      {actions ? <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{actions}</div> : null}
    </div>
  )
}

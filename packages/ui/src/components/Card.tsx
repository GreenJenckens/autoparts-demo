import type * as React from 'react'

import { cn } from '../lib/cn'

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Подсветка (например, для активного блока). */
  tone?: 'default' | 'accent' | 'muted'
}

const toneClasses: Record<NonNullable<CardProps['tone']>, string> = {
  default: 'border-border bg-surface',
  accent: 'border-accent/35 bg-surface',
  muted: 'border-border bg-surface-2',
}

/** Карточка — базовый контейнер «Демоа» вместо тяжёлых таблиц. */
export function Card({ className, tone = 'default', ...props }: CardProps) {
  return <div className={cn('rounded-xl border shadow-soft', toneClasses[tone], className)} {...props} />
}

export function CardHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col gap-1.5 p-5 pb-3 sm:p-6 sm:pb-3', className)} {...props} />
}

export interface CardTitleProps extends React.HTMLAttributes<HTMLHeadingElement> {
  /** Уровень заголовка для корректной структуры документа. */
  as?: 'h2' | 'h3' | 'h4'
}

export function CardTitle({ className, as: Heading = 'h2', ...props }: CardTitleProps) {
  return <Heading className={cn('text-base font-semibold tracking-tight text-text', className)} {...props} />
}

export function CardDescription({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-sm leading-relaxed text-muted', className)} {...props} />
}

export function CardContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-5 pt-0 sm:p-6 sm:pt-0', className)} {...props} />
}

export function CardFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-wrap items-center gap-3 border-t border-border p-5 sm:p-6', className)} {...props} />
}

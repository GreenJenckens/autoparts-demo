import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@autopartsdemo/ui'
import type { ReactNode } from 'react'

/**
 * Общие контролы форм CRM: в дизайн-системе нет Select/Textarea, а стили
 * должны совпадать во всех экранах настроек/сотрудников/аудита/отчётов.
 */

export const selectClassName =
  'h-11 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg ' +
  'disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-muted'

export const textareaClassName =
  'min-h-20 w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text ' +
  'placeholder:text-muted/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ' +
  'focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:cursor-not-allowed disabled:bg-surface-2'

export interface FormSectionProps {
  title: string
  description?: string
  children: ReactNode
  className?: string
}

/** Секция формы: карточка с заголовком; поля внутри — в своей сетке. */
export function FormSection({ title, description, children, className }: FormSectionProps) {
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle as="h3">{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

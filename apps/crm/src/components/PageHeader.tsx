import type { ReactNode } from 'react'

export interface PageHeaderProps {
  title: string
  description?: string
  /** Бейджи и метки: раздел, состояние, «только чтение». */
  badge?: ReactNode
  /** Кнопки/ссылки справа; на мобильном переносятся под заголовок. */
  actions?: ReactNode
}

/** Заголовок страницы: один H1 на экран, описание и действия. */
export function PageHeader({ title, description, badge, actions }: PageHeaderProps) {
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-text">{title}</h1>
          {badge}
        </div>
        {description ? <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  )
}

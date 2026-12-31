import { Badge, Button, DemoLogo, Status } from '@autopartsdemo/ui'
import { Link } from '@tanstack/react-router'
import { RotateCw } from 'lucide-react'
import type { ReactNode } from 'react'

import { API_BASE_URL } from '../lib/api'
import { ROLE_LABELS, type Permission, type Role } from '../lib/rbac'

/** Полноэкранная композиция: бренд сверху, состояние по центру, честная подпись снизу. */
function CenteredScreen({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-gradient-to-b from-bg to-surface-2/60 px-4 py-8 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <DemoLogo size="md" className="min-w-0 max-w-full" markClassName="max-w-full object-contain" />
        <Badge tone="outline" className="hidden sm:inline-flex">
          AutoParts Demo
        </Badge>
      </header>
      <main className="flex flex-1 flex-col items-center justify-center py-10">{children}</main>
      <footer className="text-center text-xs text-muted">
        {footer ?? 'AutoParts Demo CRM · рабочее место магазина'}
      </footer>
    </div>
  )
}

export function FullPageLoading({ label = 'Проверяем сессию…' }: { label?: string }) {
  return (
    <CenteredScreen>
      <Status kind="loading" titleAs="h1" title={label} description="Это занимает несколько секунд." className="max-w-md" />
    </CenteredScreen>
  )
}

export interface ApiUnavailableScreenProps {
  onRetry: () => void
  busy?: boolean
  title?: string
  message?: string
  code?: string
}

/**
 * Честное состояние «сервер недоступен»: никакой формы входа с фейковым успехом.
 * Показываем, что именно не работает, куда смотреть и как повторить попытку.
 */
export function ApiUnavailableScreen({
  onRetry,
  busy = false,
  title = 'Сервер CRM недоступен',
  message,
  code,
}: ApiUnavailableScreenProps) {
  return (
    <CenteredScreen
      footer={
        <span>
          Если API не запущен, выполните <code className="rounded bg-surface-2 px-1 py-0.5">pnpm dev:api</code> в
          репозитории.
        </span>
      }
    >
      <Status
        kind="offline"
        titleAs="h1"
        className="max-w-lg"
        title={title}
        description={
          message ??
          'Не удалось связаться с API. Вход и данные сейчас недоступны; приложение не подставляет фиктивные результат и не притворяется, что вы вошли.'
        }
        meta={
          <span className="flex flex-col items-center gap-1">
            <span>
              Адрес API: <code className="rounded bg-surface px-1 py-0.5">{API_BASE_URL}</code>
            </span>
            {code ? <span>Код: {code}</span> : null}
          </span>
        }
        actions={
          <Button variant="primary" onClick={onRetry} loading={busy} loadingLabel="Повторяем подключение">
            <RotateCw aria-hidden="true" />
            Повторить подключение
          </Button>
        }
      />
    </CenteredScreen>
  )
}

export function NotFoundScreen() {
  return (
    <CenteredScreen>
      <Status
        kind="empty"
        titleAs="h1"
        className="max-w-lg"
        title="Страница не найдена"
        description="Такого адреса в CRM нет. Возможно, ссылка устарела."
        actions={
          <Button asChild variant="primary">
            <Link to="/">Вернуться на Смену</Link>
          </Button>
        }
      />
    </CenteredScreen>
  )
}

export interface NoAccessScreenProps {
  permission: Permission
  role: Role
}

/**
 * Состояние «нет доступа»: объясняет, что раздел недоступен роли,
 * и предлагает вернуться на Смену — без технических кодов.
 */
export function NoAccessScreen({ role }: NoAccessScreenProps) {
  return (
    <Status
      kind="no-access"
      titleAs="h1"
      title="Нет доступа к разделу"
      description="Этот раздел недоступен вашей роли. Если доступ нужен по работе, попросите владельца изменить роль в настройках сотрудников."
      meta={
        <span className="flex flex-wrap items-center justify-center gap-2">
          <Badge tone="outline">роль: {ROLE_LABELS[role]}</Badge>
        </span>
      }
      className="mx-auto max-w-lg"
      actions={
        <Button asChild variant="secondary">
          <Link to="/">Вернуться на Смену</Link>
        </Button>
      }
    />
  )
}

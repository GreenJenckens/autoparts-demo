import type { ReactNode } from 'react'

import { useSession } from '../lib/session'
import { can, type Permission } from '../lib/rbac'
import { NoAccessScreen } from './StateScreens'

/**
 * Скрывает содержимое раздела, если роль не имеет права.
 * Это удобство, а не защита: сервер проверяет права независимо.
 */
export function RequirePermission({ permission, children }: { permission: Permission; children: ReactNode }) {
  const session = useSession()

  if (session.status !== 'authenticated') {
    return null
  }

  if (!can(session.user.role, permission)) {
    return <NoAccessScreen permission={permission} role={session.user.role} />
  }

  return <>{children}</>
}

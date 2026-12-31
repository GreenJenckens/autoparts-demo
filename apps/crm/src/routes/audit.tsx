import { useNavigate, useSearch } from '@tanstack/react-router'

import { RequirePermission } from '../components/RequirePermission'
import { AuditPanel } from '../features/audit/AuditPanel'
import { useAuditQuery } from '../features/audit/queries'
import { useStaffQuery } from '../features/staff/queries'
import { isAuditForbidden } from '../lib/audit-api'
import { EMPTY_AUDIT_FILTERS, parseAuditFilters, type AuditFilters } from '../lib/audit-model'

function AuditScreen() {
  const search = useSearch({ from: '/app/audit' })
  const navigate = useNavigate({ from: '/audit' })
  const filters = parseAuditFilters(search)
  const auditQuery = useAuditQuery(filters, true)
  // Список сотрудников нужен только для фильтра «автор»; 403 здесь не ломает журнал.
  const staffQuery = useStaffQuery()

  const items = auditQuery.data?.pages.flatMap((page) => page.items) ?? []
  const actors = (staffQuery.data ?? []).map((member) => ({
    id: member.id,
    name: member.name,
    email: member.email,
  }))

  function changeFilters(next: AuditFilters): void {
    void navigate({
      to: '/audit',
      search: {
        action: next.action || undefined,
        entity: next.entity || undefined,
        actor: next.actorUserId || undefined,
        from: next.from || undefined,
        to: next.to || undefined,
      },
      replace: true,
    })
  }

  return (
    <AuditPanel
      filters={filters}
      items={items}
      actors={actors}
      isPending={auditQuery.isPending}
      isFetchingMore={auditQuery.isFetchingNextPage}
      hasNextPage={auditQuery.hasNextPage}
      error={auditQuery.error}
      forbidden={isAuditForbidden(auditQuery.error)}
      onChangeFilters={changeFilters}
      onResetFilters={() => changeFilters(EMPTY_AUDIT_FILTERS)}
      onRetry={() => void auditQuery.refetch()}
      onLoadMore={() => void auditQuery.fetchNextPage()}
      isRefreshing={auditQuery.isFetching && !auditQuery.isPending && !auditQuery.isFetchingNextPage}
      onRefresh={() => void auditQuery.refetch()}
    />
  )
}

/** /audit — журнал аудита (audit:read — только владелец; остальным сервер ответит 403). */
export function AuditPage() {
  return (
    <RequirePermission permission="audit:read">
      <AuditScreen />
    </RequirePermission>
  )
}

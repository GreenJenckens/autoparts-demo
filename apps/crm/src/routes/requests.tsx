import { useCallback, useEffect, useRef, useState } from 'react'

import { RequirePermission } from '../components/RequirePermission'
import { RequestsV2Screen, type FailedRequestAction } from '../features/requests/RequestsV2'
import { ROLE_LABELS, can } from '../lib/rbac'
import {
  listPickRequests,
  setPickRequestStatus,
  type PickRequestDto,
  type RequestCriteria,
  type RequestsPageData,
  type PickRequestStatus,
} from '../lib/requests-api'
import { useSession } from '../lib/session'

function describeError(cause: unknown, fallback: string): string {
  if (cause instanceof Error) {
    const message = cause.message.trim()
    if (message) return message
  }
  return fallback
}

const EMPTY_CRITERIA: RequestCriteria = { query: '', filter: 'all' }
// Restore Back navigation without exposing typed contact details in the URL.
function historyCriteria(scope: string): RequestCriteria {
  if (!scope || typeof window === 'undefined' || window.location.pathname !== '/requests') return EMPTY_CRITERIA
  const entry = window.history.state?.pulseRequestView
  if (!entry || entry.scope !== scope || typeof entry.query !== 'string' ||
    !['all','new','in_progress','done','cancelled'].includes(entry.filter)) return EMPTY_CRITERIA
  return { query: entry.query.slice(0, 160), filter: entry.filter }
}

/**
 * Данные и действия экрана «Запросы подбора»: загрузка списка, смена статуса
 * (PATCH /requests/:id) без сброса уже загруженных страниц. Права на запись
 * проверяет сервер; UI скрывает действия без orders:write.
 */
export function RequestsScreen() {
  const session = useSession()
  const [items, setItems] = useState<PickRequestDto[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const scope = session.status === 'authenticated' ? session.company.id + ':' + session.user.id : ''
  const [criteria, setCriteria] = useState<RequestCriteria>(() => historyCriteria(scope))
  const [counts, setCounts] = useState<RequestsPageData['counts'] | null>(null)
  const [failures, setFailures] = useState<Record<string, FailedRequestAction & { error: string }>>({})
  const [success, setSuccess] = useState<PickRequestDto | null>(null)
  const activeCriteria = useRef(criteria)
  const [pendingById, setPendingById] = useState<Record<string, PickRequestStatus>>({})
  const activeLoad = useRef<Map<string, PickRequestDto> | null>(null)
  const failedCursor = useRef<string | undefined>(undefined)
  const [before, setBefore] = useState<string | null>(null)

  const load = useCallback(async (cursor?: string) => {
    const savedWhileLoading = new Map<string, PickRequestDto>()
    activeLoad.current = savedWhileLoading
    setLoading(true)
    try {
      const { items: next, nextCursor, counts: totals } = await listPickRequests(cursor, criteria)
      if (activeLoad.current !== savedWhileLoading) return
      const reconciled = next.map(row => {
        const saved = savedWhileLoading.get(row.id)
        return saved && Date.parse(saved.updatedAt) >= Date.parse(row.updatedAt) ? saved : row
      })
      setItems(current => {
        if (!cursor) return reconciled
        const existing = current ?? []
        const existingIds = new Set(existing.map(row => row.id))
        return [...existing, ...reconciled.filter(row => !existingIds.has(row.id))]
      })
      setBefore(nextCursor)
      const snapshot = { ...totals }
      for (const row of next) {
        const saved = savedWhileLoading.get(row.id)
        if (saved && Date.parse(saved.updatedAt) >= Date.parse(row.updatedAt) && saved.status !== row.status) {
          snapshot[row.status] = Math.max(0, snapshot[row.status] - 1)
          snapshot[saved.status] += 1
        }
      }
      setCounts(snapshot)
      failedCursor.current = undefined
      setError(null)
    } catch (cause) {
      if (activeLoad.current !== savedWhileLoading) return
      failedCursor.current = cursor
      setError(describeError(cause, 'Не удалось загрузить заявки'))
    } finally {
      if (activeLoad.current === savedWhileLoading) {
        activeLoad.current = null
        setLoading(false)
      }
    }
  }, [criteria])

  useEffect(() => {
    if (!criteria.query.trim()) { void load(); return }
    const timer = window.setTimeout(() => { void load() }, 220)
    return () => window.clearTimeout(timer)
  }, [load, criteria.query])

  function updateCriteria(next: RequestCriteria) {
    if (next.filter === criteria.filter && next.query === criteria.query) return
    if (scope && window.location.pathname === '/requests') {
      window.history.replaceState({ ...window.history.state, pulseRequestView: { scope, ...next } }, '')
    }
    activeCriteria.current = next
    activeLoad.current = null
    failedCursor.current = undefined
    setItems(null); setCounts(null); setBefore(null); setError(null); setLoading(true)
    setCriteria(next)
  }

  const newestLoad = useRef(load)
  newestLoad.current = load

  const change = useCallback(
    async (id: string, status: PickRequestStatus) => {
      setPendingById((current) => ({ ...current, [id]: status }))
      const original = items?.find(row => row.id === id)
      const scopeAtPatch = activeCriteria.current
      setFailures(current => { const next = { ...current }; delete next[id]; return next })
      setSuccess(null)
      try {
        const saved = await setPickRequestStatus(id, status)
        // A concurrent read may have started before PATCH committed. Do not let
        // its stale snapshot overwrite the confirmed change.
        if (scopeAtPatch !== activeCriteria.current) { void newestLoad.current(); return }
        setSuccess(saved)
        if (original && original.status !== saved.status) setCounts(current => current && ({
          ...current, [original.status]: Math.max(0, current[original.status] - 1), [saved.status]: current[saved.status] + 1,
        }))
        activeLoad.current?.set(id, saved)
        setItems(current => current?.map(row => row.id === id ? saved : row) ?? null)
      } catch (cause) {
        setFailures(current => ({ ...current, [id]: { id, status, error: describeError(cause, 'Не удалось обновить заявку') } }))
      } finally {
        setPendingById((current) => {
          if (!(id in current)) return current
          const next = { ...current }
          delete next[id]
          return next
        })
      }
    },
    [items],
  )

  if (session.status !== 'authenticated') {
    return null
  }

  const role = session.user.role
  const canWrite = can(role, 'orders:write')


  return (
    <RequestsV2Screen
      items={items}
      loading={loading}
      error={error}
      remote={{ criteria, counts, setCriteria: updateCriteria }}
      success={success}
      onDismissSuccess={() => setSuccess(null)}
      actionError={null}
      failedAction={null}
      failures={failures}
      clearFailure={id => setFailures(current => { const next = { ...current }; delete next[id]; return next })}
      canWrite={canWrite}
      userName={session.user.name}
      roleLabel={ROLE_LABELS[role]}
      pendingById={pendingById}
      onLoadOlder={before ? () => { if (!loading) void load(before) } : undefined}
      onRefresh={() => {
        if (!loading) void load()
      }}
      onRetry={() => {
        if (!loading) void load(failedCursor.current)
      }}
      onSetStatus={(id, status) => {
        void change(id, status)
      }}
    />
  )
}

/** /requests — заявки на подбор с сайта. */
export function RequestsPage() {
  const session = useSession()
  return (
    <RequirePermission permission="orders:read">
      <RequestsScreen key={session.status === 'authenticated' ? session.company.id + session.user.id : session.status} />
    </RequirePermission>
  )
}

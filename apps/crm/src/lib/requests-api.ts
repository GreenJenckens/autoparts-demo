import { apiFetch } from './api'

export type PickRequestStatus = 'new' | 'in_progress' | 'done' | 'cancelled'

export interface PickRequestDto {
  id: string
  name: string
  phone: string
  email: string | null
  vehicle: string | null
  part: string
  comment: string | null
  status: PickRequestStatus
  createdAt: string
  updatedAt: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function normalize(raw: unknown): PickRequestDto | null {
  const row = asRecord(raw)
  if (!row) return null
  return {
    id: String(row['id'] ?? ''),
    name: String(row['name'] ?? ''),
    phone: String(row['phone'] ?? ''),
    email: typeof row['email'] === 'string' ? row['email'] : null,
    vehicle: typeof row['vehicle'] === 'string' ? row['vehicle'] : null,
    part: String(row['part'] ?? ''),
    comment: typeof row['comment'] === 'string' ? row['comment'] : null,
    status: (row['status'] as PickRequestStatus) ?? 'new',
    createdAt: String(row['createdAt'] ?? ''),
    updatedAt: String(row['updatedAt'] ?? ''),
  }
}

export interface RequestCriteria { query: string; filter: 'all' | PickRequestStatus }
export interface RequestsPageData {
  items: PickRequestDto[]
  nextCursor: string | null
  counts: Record<RequestCriteria['filter'], number>
}
export async function listPickRequests(before?: string, criteria?: RequestCriteria): Promise<RequestsPageData> {
  const params = new URLSearchParams()
  if (before) params.set('before', before)
  if (criteria?.query.trim()) params.set('q', criteria.query.trim())
  if (criteria?.filter && criteria.filter !== 'all') params.set('status', criteria.filter)
  const raw = await apiFetch<RequestsPageData>(`/requests${params.size ? '?' + params.toString() : ''}`)
  return { items: raw.items.map(normalize).filter((r): r is PickRequestDto => r !== null), nextCursor: raw.nextCursor, counts: raw.counts }
}

export async function setPickRequestStatus(id: string, status: PickRequestStatus): Promise<PickRequestDto> {
  const payload = await apiFetch<unknown>(`/requests/${encodeURIComponent(id)}`, { method: 'PATCH', json: { status } })
  const rawItem = asRecord(asRecord(payload)?.['item'])
  const item = normalize(rawItem)
  if (!item || item.id !== id || rawItem?.['status'] !== status) {
    throw new Error('Сервер не подтвердил новый статус. Проверьте заявку и повторите попытку.')
  }
  return item
}

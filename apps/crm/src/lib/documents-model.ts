/**
 * Модель UI документов: доступные формы по состоянию заказа, каталог 56 форм,
 * форматы и честные статусы. Печать не выполняет оплату/отгрузку/возврат —
 * это только снимок и файл.
 */

import type { RefundDto } from './finance-api'
import type { OrderStatus } from './orders-api'
import {
  DOCUMENT_FORMATS,
  TEMPLATE_STATUSES,
  type DocumentEntityType,
  type DocumentFormat,
  type PrintDocumentDto,
  type PrintTemplateDto,
  type TemplateStatus,
} from './documents-api'
import { can, type Role } from './rbac'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'

/** Форма из каталога с привязкой к контексту выпуска. */
export interface AvailableDocumentForm {
  code: string
  name: string
  formats: DocumentFormat[]
  status: TemplateStatus
  entityType: DocumentEntityType
  entityId: string | null
  params?: Record<string, string>
}

export interface DocumentContextOption {
  code: string
  entityType: DocumentEntityType
  entityId: string | null
  params?: Record<string, string>
}

export interface OrderDocumentSource {
  orderId: string
  status: OrderStatus
  receipt: { id: string; status: string } | null
  issues: readonly { id: string }[]
  /** Денежные возвраты (finance refunds), не возвраты товара. */
  refunds: readonly Pick<RefundDto, 'id'>[]
}

/**
 * Доступные контексты документов заказа по контракту:
 * - 02/05 «Заказ покупателя»/«Счёт» — до выдачи (нет выдач, заказ не выдан/не отменён);
 * - 21 «Акт расхождений» — после приёмки (есть приёмка не в черновике);
 * - 06/07 «Товарный чек»/«Акт выдачи» — после выдачи;
 * - 15 «Акт возврата денежных средств» — после денежного возврата.
 */
export function availableOrderDocumentContexts(source: OrderDocumentSource): DocumentContextOption[] {
  const contexts: DocumentContextOption[] = []

  const beforeIssue = source.status !== 'issued' && source.status !== 'cancelled' && source.issues.length === 0
  if (beforeIssue) {
    contexts.push(
      { code: '02', entityType: 'order', entityId: source.orderId },
      { code: '05', entityType: 'order', entityId: source.orderId },
    )
  }

  if (source.receipt && source.receipt.status !== 'draft' && source.receipt.status !== 'cancelled') {
    contexts.push({ code: '21', entityType: 'receipt', entityId: source.receipt.id })
  }

  if (source.issues.length > 0) {
    const issueId = source.issues[source.issues.length - 1]?.id ?? null
    contexts.push(
      { code: '06', entityType: 'issue', entityId: issueId },
      { code: '07', entityType: 'issue', entityId: issueId },
    )
  }

  const refund = source.refunds[source.refunds.length - 1]
  if (refund) {
    contexts.push({ code: '15', entityType: 'refund', entityId: refund.id })
  }

  return contexts
}

/** Контекст отчёта по продажам (форма 55) для /documents. */
export function reportDocumentContext(from: string, to: string): DocumentContextOption {
  return { code: '55', entityType: 'report_sales', entityId: null, params: { from, to } }
}

/** Склеивает контексты с каталогом; заказы без шаблона/с нереализованным статусом отбрасываются. */
export function joinContextsWithTemplates(
  contexts: readonly DocumentContextOption[],
  templates: readonly PrintTemplateDto[],
): AvailableDocumentForm[] {
  const byCode = new Map(templates.map((template) => [template.code, template]))
  const forms: AvailableDocumentForm[] = []
  for (const context of contexts) {
    const template = byCode.get(context.code)
    if (!template || template.status !== 'implemented') {
      continue
    }
    forms.push({
      code: template.code,
      name: template.name,
      formats: template.formats,
      status: template.status,
      entityType: context.entityType,
      entityId: context.entityId,
      ...(context.params ? { params: context.params } : {}),
    })
  }
  return forms
}

// ── каталог ────────────────────────────────────────────────────────────────

export interface DocumentCatalogFilters {
  query: string
  status: TemplateStatus | 'all'
}

export const EMPTY_CATALOG_FILTERS: DocumentCatalogFilters = { query: '', status: 'all' }

/** Поиск по коду/названию/основанию + фильтр статуса. */
export function filterTemplates(
  templates: readonly PrintTemplateDto[],
  filters: DocumentCatalogFilters,
): PrintTemplateDto[] {
  const query = filters.query.trim().toLowerCase()
  return templates.filter((template) => {
    if (filters.status !== 'all' && template.status !== filters.status) {
      return false
    }
    if (query.length === 0) {
      return true
    }
    return (
      template.code.toLowerCase().includes(query) ||
      template.name.toLowerCase().includes(query) ||
      template.base.toLowerCase().includes(query)
    )
  })
}

export function templateStatusCounts(templates: readonly PrintTemplateDto[]): Record<TemplateStatus, number> {
  const counts = Object.fromEntries(TEMPLATE_STATUSES.map((status) => [status, 0])) as Record<TemplateStatus, number>
  for (const template of templates) {
    counts[template.status] += 1
  }
  return counts
}

export function isTemplateImplemented(template: PrintTemplateDto): boolean {
  return template.status === 'implemented'
}

export function defaultFormat(template: PrintTemplateDto): DocumentFormat | null {
  const format = template.formats.find((value) => (DOCUMENT_FORMATS as readonly string[]).includes(value))
  return format ?? (template.formats[0] ?? null)
}

export function supportsFormats(template: PrintTemplateDto): DocumentFormat[] {
  return template.formats.filter((format) => (DOCUMENT_FORMATS as readonly string[]).includes(format))
}

export function canIssueDocuments(role: Role): boolean {
  return can(role, 'documents:write')
}

export function canReadDocuments(role: Role): boolean {
  return can(role, 'documents:read')
}

export interface DocumentCatalogSearch {
  q?: string
  status?: TemplateStatus
}

/** URL-состояние каталога /documents (поиск/статус можно сохранить ссылкой). */
export function parseDocumentCatalogSearch(raw: Record<string, unknown>): DocumentCatalogSearch {
  const result: DocumentCatalogSearch = {}
  const q = typeof raw['q'] === 'string' && raw['q'].trim().length > 0 ? raw['q'].trim() : undefined
  const status =
    typeof raw['status'] === 'string' && (TEMPLATE_STATUSES as readonly string[]).includes(raw['status'])
      ? (raw['status'] as TemplateStatus)
      : undefined
  if (q) result.q = q
  if (status) result.status = status
  return result
}

export function catalogSearchWith(filters: DocumentCatalogFilters): Record<string, string> {
  const search: Record<string, string> = {}
  if (filters.query.trim()) search['q'] = filters.query.trim()
  if (filters.status !== 'all') search['status'] = filters.status
  return search
}

// ── выпуски ────────────────────────────────────────────────────────────────

export const DOCUMENT_STATUS_META: Record<'ready' | 'failed', { label: string; tone: BadgeTone }> = {
  ready: { label: 'Готов', tone: 'success' },
  failed: { label: 'Ошибка формирования', tone: 'danger' },
}

export function sortDocumentsByCreatedAt(documents: readonly PrintDocumentDto[]): PrintDocumentDto[] {
  return [...documents].sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

export function mergeDocuments(lists: readonly (readonly PrintDocumentDto[])[]): PrintDocumentDto[] {
  return sortDocumentsByCreatedAt(lists.flat())
}

/** Человеческая подпись контекста для строки выпуска. */
export function documentContextLabel(entityType: DocumentEntityType): string {
  switch (entityType) {
    case 'order':
      return 'Заказ'
    case 'receipt':
      return 'Приёмка'
    case 'issue':
      return 'Выдача'
    case 'refund':
      return 'Возврат денег'
    case 'report_sales':
      return 'Отчёт по продажам'
  }
}

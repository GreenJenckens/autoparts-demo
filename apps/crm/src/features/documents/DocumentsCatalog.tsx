import * as Dialog from '@radix-ui/react-dialog'
import {
  ArrowUpRight,
  Check,
  Copy,
  Download,
  FilePlus2,
  Loader2,
  Lock,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { formatShortDateTime } from '../../lib/format'
import {
  DOCUMENT_FORMAT_LABELS,
  TEMPLATE_STATUS_META,
  describeDocumentError,
  type CreateDocumentInput,
  type DocumentFormat,
  type PrintDocumentDto,
  type PrintTemplateDto,
  type TemplateStatus,
} from '../../lib/documents-api'
import {
  defaultFormat,
  documentContextLabel,
  templateStatusCounts,
  type DocumentCatalogFilters,
} from '../../lib/documents-model'
import type { OrderSummaryDto } from '../../lib/orders-api'
import { DocumentRow } from './DocumentsPanel'
import { DocumentsV2State, formatDocumentSize, shortenSha256 } from './DocumentsV2'

import './documents-v2.css'

/**
 * Часовой пояс магазина и отчётов (Примероград, UTC+6, без перехода на летнее время).
 * Договор документов: период отчёта 55 передаётся датами YYYY-MM-DD в Etc/GMT-6.
 */
export const DOCUMENTS_TIME_ZONE = 'Etc/GMT-6'

function zonedDateParts(now: Date, timeZone: string): { year: string; month: string; day: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const read = (type: 'year' | 'month' | 'day'): string => {
    const value = parts.find((part) => part.type === type)?.value
    if (!value) throw new RangeError(`Не удалось определить ${type} даты в часовом поясе ${timeZone}`)
    return value
  }
  return { year: read('year'), month: read('month'), day: read('day') }
}

/**
 * Дефолтный период отчёта 55: с 1-го числа текущего месяца по сегодня включительно
 * по локальному календарю магазина (Etc/GMT-6), а не по UTC. Обе границы считаются
 * из одного момента, чтобы не разъехаться на границе месяца/суток.
 */
export function defaultReportPeriod(
  now: Date = new Date(),
  timeZone: string = DOCUMENTS_TIME_ZONE,
): { from: string; to: string } {
  const { year, month, day } = zonedDateParts(now, timeZone)
  return { from: `${year}-${month}-01`, to: `${year}-${month}-${day}` }
}

function previewDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value
}

// ── диалог выпуска из каталога ──────────────────────────────────────────────

/** Контексты, которые можно выбрать прямо в каталоге: заказ (02/05) и отчёт (55). */
const ORDER_CODES = new Set(['02', '05'])
const REPORT_CODE = '55'

/** Доступна ли форма для выпуска прямо из каталога (заказ 02/05 или отчёт 55). */
export function canIssueTemplateFromCatalog(template: PrintTemplateDto): boolean {
  return template.status === 'implemented' && (ORDER_CODES.has(template.code) || template.code === REPORT_CODE)
}

export interface CreateDocumentDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  template: PrintTemplateDto | null
  orders: readonly OrderSummaryDto[]
  ordersLoading: boolean
  pending: boolean
  error: string | null
  onSubmit: (input: CreateDocumentInput) => void
  /** Название компании из сессии для строки превью; необязательно. */
  companyName?: string
}

export function CreateDocumentDialog({
  open,
  onOpenChange,
  template,
  orders,
  ordersLoading,
  pending,
  error,
  onSubmit,
  companyName,
}: CreateDocumentDialogProps) {
  const [orderId, setOrderId] = useState('')
  const [period, setPeriod] = useState(() => defaultReportPeriod())
  const [format, setFormat] = useState<DocumentFormat>('pdf')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const from = period.from
  const to = period.to
  const isReport = template?.code === REPORT_CODE
  const isOrder = template !== null && ORDER_CODES.has(template.code)
  const supportedFormats = template?.formats ?? []
  const canIssueFromCatalog = isReport || isOrder

  useEffect(() => {
    if (!open || !template) return
    setOrderId(orders[0]?.id ?? '')
    setPeriod(defaultReportPeriod())
    setFormat(defaultFormat(template) ?? 'pdf')
    setFieldErrors({})
  }, [open, template, orders])

  function submit(): void {
    if (!template || !canIssueFromCatalog) return
    const errors: Record<string, string> = {}
    if (isOrder && !orderId) {
      errors['orderId'] = 'Выберите заказ'
    }
    if (isReport) {
      const datePattern = /^\d{4}-\d{2}-\d{2}$/
      if (!datePattern.test(from)) errors['from'] = 'Дата начала — ГГГГ-ММ-ДД'
      if (!datePattern.test(to)) errors['to'] = 'Дата окончания — ГГГГ-ММ-ДД'
      if (!errors['from'] && !errors['to'] && from > to) errors['to'] = 'Начало периода позже окончания'
    }
    if (!supportedFormats.includes(format)) {
      errors['format'] = 'Формат не поддерживается этой формой'
    }
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    if (isOrder) {
      onSubmit({ templateCode: template.code, entityType: 'order', entityId: orderId, format })
    } else {
      onSubmit({
        templateCode: template.code,
        entityType: 'report_sales',
        format,
        params: { from, to },
      })
    }
  }

  const previewFormat = supportedFormats.includes(format) ? format : (supportedFormats[0] ?? 'pdf')
  const selectedOrder = orders.find((order) => order.id === orderId)
  const previewContext = isOrder
    ? selectedOrder
      ? `Заказ № ${selectedOrder.number} — ${selectedOrder.clientName}`
      : 'Заказ покупателя · заказ выбирается при выпуске'
    : isReport
      ? `Период: ${previewDate(from)} — ${previewDate(to)}`
      : template
        ? `Выпуск из карточки заказа · ${documentEntityLabel(template.code)}`
        : ''

  return (
    <Dialog.Root open={open && template !== null} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="doc2-dialog__overlay" />
        {template ? (
          <Dialog.Content className="doc2-dialog" aria-describedby="doc2-issue-desc">
            <header className="doc2-dialog__head">
              <div className="doc2-dialog__heading">
                <p className="doc2-dialog__kicker">Выпуск документа</p>
                <Dialog.Title className="doc2-dialog__title">Выпуск формы {template.code}</Dialog.Title>
                <Dialog.Description id="doc2-issue-desc" className="doc2-dialog__desc">
                  {template.name}
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="doc2-iconbtn" aria-label="Закрыть">
                  <X aria-hidden="true" />
                </button>
              </Dialog.Close>
            </header>

            <div className="doc2-dialog__body">
              {error ? (
                <DocumentsV2State kind="error" title="Документ не выпущен" description={error} />
              ) : null}

              <div className="doc2-preview" aria-label="Превью документа на бланке «AutoParts Demo»">
                <img
                  className="doc2-preview__logo"
                  src="/brand/autopartsdemo-logo-h-color-compact.svg"
                  alt="AutoParts Demo"
                  width="1491"
                  height="118"
                />
                <p className="doc2-preview__title">
                  {template.code} · {template.name}
                </p>
                <p className="doc2-preview__meta">{companyName ?? 'AutoParts Demo'} · снимок данных на момент выпуска</p>
                {previewContext ? <p className="doc2-preview__context">{previewContext}</p> : null}
                <p className="doc2-preview__foot">
                  Фирменный бланк «AutoParts Demo» · {DOCUMENT_FORMAT_LABELS[previewFormat]} · SHA-256 рассчитывает сервер
                </p>
              </div>

              {canIssueFromCatalog ? (
                <div className="doc2-dialog__fields">
                  {isOrder ? (
                    <label className="doc2-field">
                      <span className="doc2-field__label">
                        Заказ <span className="doc2-field__req">*</span>
                      </span>
                      {ordersLoading ? (
                        <p className="doc2-quiet">Загружаем заказы…</p>
                      ) : orders.length === 0 ? (
                        <p className="doc2-notice doc2-notice--warning">
                          Заказов нет — сначала оформите заказ, затем выпустите документ.
                        </p>
                      ) : (
                        <select
                          className="doc2-control"
                          value={orderId}
                          onChange={(event) => setOrderId(event.target.value)}
                          disabled={pending}
                          aria-label="Заказ для документа"
                          aria-invalid={Boolean(fieldErrors['orderId']) || undefined}
                        >
                          <option value="">Выберите заказ</option>
                          {orders.map((order) => (
                            <option key={order.id} value={order.id}>
                              № {order.number} — {order.clientName}
                            </option>
                          ))}
                        </select>
                      )}
                      {fieldErrors['orderId'] ? (
                        <span role="alert" className="doc2-field__error">
                          {fieldErrors['orderId']}
                        </span>
                      ) : null}
                    </label>
                  ) : null}

                  {isReport ? (
                    <div className="doc2-dialog__grid">
                      <label className="doc2-field">
                        <span className="doc2-field__label">
                          С даты <span className="doc2-field__req">*</span>
                        </span>
                        <input
                          type="date"
                          className="doc2-control"
                          name="reportFrom"
                          value={from}
                          onChange={(event) => setPeriod((current) => ({ ...current, from: event.target.value }))}
                          disabled={pending}
                          aria-invalid={Boolean(fieldErrors['from']) || undefined}
                        />
                        {fieldErrors['from'] ? (
                          <span role="alert" className="doc2-field__error">
                            {fieldErrors['from']}
                          </span>
                        ) : null}
                      </label>
                      <label className="doc2-field">
                        <span className="doc2-field__label">
                          По дату <span className="doc2-field__req">*</span>
                        </span>
                        <input
                          type="date"
                          className="doc2-control"
                          name="reportTo"
                          value={to}
                          onChange={(event) => setPeriod((current) => ({ ...current, to: event.target.value }))}
                          disabled={pending}
                          aria-invalid={Boolean(fieldErrors['to']) || undefined}
                        />
                        {fieldErrors['to'] ? (
                          <span role="alert" className="doc2-field__error">
                            {fieldErrors['to']}
                          </span>
                        ) : null}
                      </label>
                    </div>
                  ) : null}

                  <label className="doc2-field">
                    <span className="doc2-field__label">Формат</span>
                    <select
                      className="doc2-control"
                      value={format}
                      onChange={(event) => setFormat(event.target.value as DocumentFormat)}
                      disabled={pending}
                      aria-label="Формат документа"
                      aria-invalid={Boolean(fieldErrors['format']) || undefined}
                    >
                      {supportedFormats.map((value) => (
                        <option key={value} value={value}>
                          {DOCUMENT_FORMAT_LABELS[value]}
                        </option>
                      ))}
                    </select>
                    {fieldErrors['format'] ? (
                      <span role="alert" className="doc2-field__error">
                        {fieldErrors['format']}
                      </span>
                    ) : null}
                  </label>

                  <p className="doc2-dialog__hint">
                    Документ строится по неизменяемому снимку на момент выпуска. В покупательских формах нет закупочных
                    цен, маржи и поставщиков.
                  </p>
                </div>
              ) : (
                <DocumentsV2State
                  kind="info"
                  title="Выпуск доступен из карточки заказа"
                  description={`Форма ${template.code} привязана к событию (${documentEntityLabel(template.code)}). Откройте карточку заказа и выпустите её в блоке «Документы» — там есть нужный контекст.`}
                />
              )}
            </div>

            <footer className="doc2-dialog__foot">
              <p className="doc2-dialog__note">
                Файл и SHA-256 формирует сервер. После выпуска снимок и файл не меняются.
              </p>
              <div className="doc2-dialog__actions">
                <Dialog.Close asChild>
                  <button type="button" className="doc2-btn doc2-btn--secondary" disabled={pending}>
                    {canIssueFromCatalog ? 'Отмена' : 'Понятно'}
                  </button>
                </Dialog.Close>
                {canIssueFromCatalog ? (
                  <button
                    type="button"
                    className="doc2-btn doc2-btn--primary"
                    onClick={submit}
                    disabled={pending}
                    aria-busy={pending || undefined}
                  >
                    {pending ? (
                      <>
                        <Loader2 aria-hidden="true" className="doc2-spin" />
                        Выпускаем
                      </>
                    ) : (
                      <>
                        <FilePlus2 aria-hidden="true" />
                        Выпустить
                      </>
                    )}
                  </button>
                ) : null}
              </div>
            </footer>
          </Dialog.Content>
        ) : null}
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function documentEntityLabel(code: string): string {
  switch (code) {
    case '06':
    case '07':
      return 'выдача'
    case '15':
      return 'возврат денег'
    case '21':
      return 'приёмка'
    default:
      return 'событие заказа'
  }
}

// ── каталог ────────────────────────────────────────────────────────────────

const STATUS_FILTER_META: Record<TemplateStatus | 'all', string> = {
  all: 'Все формы',
  implemented: 'Доступно',
  requires_legal_review: 'Требует юрпроверки',
  not_started: 'Не начато',
  blocked_dataset: 'Нет данных',
}

const STATUS_FILTER_ORDER: Array<TemplateStatus | 'all'> = [
  'all',
  'implemented',
  'requires_legal_review',
  'not_started',
  'blocked_dataset',
]

export interface DocumentsCatalogProps {
  templates: readonly PrintTemplateDto[]
  /**
   * Полный каталог из API для счётчиков и фильтров. Если не передан (например,
   * компонент используется отдельно), считается, что `templates` — уже весь каталог.
   */
  allTemplates?: readonly PrintTemplateDto[]
  filters: DocumentCatalogFilters
  isPending: boolean
  isFetching: boolean
  error: unknown
  canIssue: boolean
  onChangeFilters: (filters: DocumentCatalogFilters) => void
  onIssue: (template: PrintTemplateDto) => void
  onRetry: () => void
}

function CatalogSkeleton() {
  return (
    <>
      <p className="doc2-sr-only" role="status">
        Загружаем каталог печатных форм…
      </p>
      <div className="doc2-skel-list" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <div key={index} className="doc2-skel-row">
            <span className="doc2-skel doc2-skel--sm" />
            <span className="doc2-skel doc2-skel--lg" />
            <span className="doc2-skel doc2-skel--md" />
            <span className="doc2-skel doc2-skel--button" />
          </div>
        ))}
      </div>
    </>
  )
}

/**
 * Каталог печатных форм v2: поиск/статус/сброс, плотная таблица на desktop и
 * карточки на узких экранах. Все счётчики считаются по реальному ответу
 * `/documents/templates`; нереализованные формы не получают кнопку выпуска.
 */
export function DocumentsCatalog({
  templates,
  allTemplates,
  filters,
  isPending,
  isFetching,
  error,
  canIssue,
  onChangeFilters,
  onIssue,
  onRetry,
}: DocumentsCatalogProps) {
  const all = allTemplates ?? templates
  const counts = templateStatusCounts(all)
  const hasFilters = filters.query.trim().length > 0 || filters.status !== 'all'
  const resetFilters = (): void => onChangeFilters({ query: '', status: 'all' })

  return (
    <section className="doc2-sheet" aria-labelledby="doc2-catalog-title">
      <header className="doc2-sheet__head">
        <div className="doc2-sheet__heading">
          <h2 className="doc2-sheet__title" id="doc2-catalog-title">
            Каталог печатных форм
          </h2>
          <p className="doc2-sheet__lead">
            {all.length > 0
              ? `Все ${all.length} форм каталога. Доступные выпускаются по контексту, остальные честно помечены и не выдаются за готовые.`
              : 'Каталог печатных форм. Доступные выпускаются по контексту, остальные честно помечены и не выдаются за готовые.'}
          </p>
        </div>
        <div className="doc2-sheet__meta">
          {isFetching && !isPending ? (
            <span role="status" className="doc2-sheet__fetching">
              обновляем…
            </span>
          ) : null}
          <span className="doc2-count">
            {hasFilters ? `${templates.length} из ${all.length}` : all.length} форм
          </span>
        </div>
      </header>

      {!canIssue ? (
        <p className="doc2-readonly" role="note">
          <Lock aria-hidden="true" />
          <span>
            Только чтение: выпуск новых документов недоступен вашей роли. Каталог, скачивание и повторная печать
            остаются доступны.
          </span>
        </p>
      ) : null}

      <div className="doc2-toolbar">
        <label className="doc2-search">
          <span className="doc2-sr-only">Поиск по коду, названию или основанию формы</span>
          <Search aria-hidden="true" className="doc2-search__icon" />
          <input
            type="search"
            name="documentSearch"
            value={filters.query}
            onChange={(event) => onChangeFilters({ ...filters, query: event.target.value })}
            placeholder="Код, название или основание"
            aria-label="Поиск по каталогу документов"
            autoComplete="off"
          />
          {filters.query ? (
            <button
              type="button"
              className="doc2-search__clear"
              aria-label="Очистить поиск"
              onClick={() => onChangeFilters({ ...filters, query: '' })}
            >
              <X aria-hidden="true" />
            </button>
          ) : null}
        </label>
        <button
          type="button"
          className="doc2-btn doc2-btn--ghost doc2-btn--sm"
          onClick={resetFilters}
          disabled={!hasFilters}
        >
          <RotateCcw aria-hidden="true" />
          Сбросить
        </button>
        <span className="doc2-toolbar__spacer" aria-hidden="true" />
        <span className="doc2-toolbar__summary" aria-live="polite">
          {isPending
            ? 'Загружаем формы…'
            : error
              ? 'Каталог недоступен'
              : `Доступно ${counts.implemented} из ${all.length}`}
        </span>
      </div>

      <div className="doc2-filters" role="group" aria-label="Фильтр форм по статусу">
        {STATUS_FILTER_ORDER.map((status) => {
          const count = status === 'all' ? all.length : counts[status]
          const active = filters.status === status
          return (
            <button
              key={status}
              type="button"
              className="doc2-filter"
              aria-pressed={active}
              onClick={() => onChangeFilters({ ...filters, status })}
            >
              {STATUS_FILTER_META[status]}
              <span className="doc2-filter__count">{count}</span>
            </button>
          )
        })}
      </div>
      <p className="doc2-hint">
        Поиск идёт по коду, названию и основанию формы. Категории соответствуют статусам каталога из API.
      </p>

      {isPending ? (
        <CatalogSkeleton />
      ) : error ? (
        <DocumentsV2State
          kind="error"
          title="Каталог форм недоступен"
          description={describeDocumentError(error)}
          actions={
            <button type="button" className="doc2-btn doc2-btn--secondary doc2-btn--sm" onClick={onRetry}>
              <RefreshCw aria-hidden="true" />
              Повторить
            </button>
          }
        />
      ) : templates.length === 0 ? (
        <DocumentsV2State
          kind="empty"
          title={hasFilters ? 'Ничего не найдено' : 'В каталоге нет форм'}
          description={
            hasFilters
              ? 'Проверьте код, название или основание формы. Можно сбросить фильтры и посмотреть все формы каталога.'
              : 'Сервер не вернул печатные формы. Обновите экран или обратитесь к администратору.'
          }
          actions={
            hasFilters ? (
              <button type="button" className="doc2-btn doc2-btn--secondary doc2-btn--sm" onClick={resetFilters}>
                <RotateCcw aria-hidden="true" />
                Сбросить фильтры
              </button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="doc2-tablewrap">
            <table className="doc2-table doc2-table--cards doc2-catalog-table" aria-label="Каталог печатных форм">
              <caption className="doc2-sr-only">
                Каталог печатных форм: код, название, основание, форматы, статус и действие
              </caption>
              <thead>
                <tr>
                  <th scope="col">Форма</th>
                  <th scope="col">Основание</th>
                  <th scope="col">Форматы</th>
                  <th scope="col">Статус</th>
                  <th scope="col" className="doc2-th-action">
                    Действие
                  </th>
                </tr>
              </thead>
              <tbody>
                {templates.map((template) => {
                  const statusMeta = TEMPLATE_STATUS_META[template.status]
                  const implemented = template.status === 'implemented'
                  const formatsLabel = template.formats.length
                    ? template.formats.map((format) => DOCUMENT_FORMAT_LABELS[format]).join(' · ')
                    : 'не заданы'
                  return (
                    <tr key={template.code}>
                      <td className="doc2-td-primary" data-label="Форма">
                        <div className="doc2-formtitle">
                          <span className="doc2-code">{template.code}</span>
                          <span className="doc2-formname">{template.name}</span>
                          {template.version > 1 ? (
                            <span className="doc2-chip doc2-chip--neutral doc2-mono">v{template.version}</span>
                          ) : null}
                        </div>
                        {implemented && !canIssueTemplateFromCatalog(template) ? (
                          <p className="doc2-formsub">Выпуск — из карточки заказа</p>
                        ) : null}
                      </td>
                      <td data-label="Основание">
                        <span className="doc2-tdtext">{template.base || 'не указано'}</span>
                      </td>
                      <td data-label="Форматы">
                        <span className="doc2-formats">{formatsLabel}</span>
                      </td>
                      <td data-label="Статус">
                        <span className={`doc2-chip doc2-chip--${statusMeta.tone}`}>{statusMeta.label}</span>
                      </td>
                      <td className="doc2-td-action" data-label="Действие">
                        <div className="doc2-actions doc2-actions--single">
                          {implemented ? (
                            canIssueTemplateFromCatalog(template) ? (
                              <button
                                type="button"
                                className="doc2-btn doc2-btn--secondary doc2-btn--sm"
                                onClick={() => onIssue(template)}
                                disabled={!canIssue}
                                title={
                                  canIssue
                                    ? 'Выпустить документ'
                                    : 'Выпуск документов недоступен вашей роли'
                                }
                              >
                                <FilePlus2 aria-hidden="true" />
                                Выпустить
                              </button>
                            ) : (
                              <span
                                className="doc2-chip doc2-chip--neutral"
                                title="Такие формы выпускаются только из карточки заказа: там есть контекст приёмки, выдачи или возврата."
                              >
                                Только из заказа
                              </span>
                            )
                          ) : (
                            <span className="doc2-rowhint">не выпускается</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="doc2-table-note">
            Формы 06, 07, 15 и 21 выпускаются из карточки заказа: там есть контекст приёмки, выдачи или возврата. Печать
            не выполняет оплату, отгрузку или возврат.
          </p>
        </>
      )}
    </section>
  )
}

// ── последние выпуски ──────────────────────────────────────────────────────

export interface RecentDocumentsProps {
  documents: readonly PrintDocumentDto[]
  templateNameByCode: ReadonlyMap<string, string>
  isPending: boolean
  error: unknown
  busyDocumentId: string | null
  onDownload: (document: PrintDocumentDto) => void
  onReprint: (document: PrintDocumentDto) => void
  onRetry: () => void
  onRetryError: unknown
  /** Лимит выборки списка выпусков (для честной подписи «показаны последние N»). */
  limit?: number
  /** Переход к каталогу из пустого состояния вкладки «Выпущенные». */
  onGoCatalog?: () => void
}

function shortEntityId(entityId: string): string {
  return entityId.length > 8 ? entityId.slice(0, 8) : entityId
}

/** Контекст выпуска: заказ ведёт в карточку, остальные типы показывают реальный id. */
function DocumentContext({ document }: { document: PrintDocumentDto }) {
  const label = documentContextLabel(document.entityType)
  if (document.entityType === 'order' && document.entityId) {
    return (
      <a
        className="doc2-context-link"
        href={`/orders/${encodeURIComponent(document.entityId)}`}
        title="Открыть заказ"
      >
        <span>{label}</span>
        <span className="doc2-mono">{shortEntityId(document.entityId)}</span>
        <ArrowUpRight aria-hidden="true" />
      </a>
    )
  }
  return (
    <span className="doc2-context">
      <span>{label}</span>
      {document.entityId ? (
        <span className="doc2-context__id doc2-mono">{shortEntityId(document.entityId)}</span>
      ) : null}
    </span>
  )
}

function IssuedSkeleton() {
  return (
    <>
      <p className="doc2-sr-only" role="status">
        Загружаем выпущенные документы…
      </p>
      <div className="doc2-skel-list" aria-hidden="true">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="doc2-skel-row">
            <span className="doc2-skel doc2-skel--sm" />
            <span className="doc2-skel doc2-skel--lg" />
            <span className="doc2-skel doc2-skel--md" />
            <span className="doc2-skel doc2-skel--button" />
          </div>
        ))}
      </div>
    </>
  )
}

/**
 * Выпущенные документы v2: поиск по реальным полям выпуска, плотная таблица на
 * desktop и карточки на узких экранах, скачивание/повтор по готовности файла.
 * Ошибки загрузки показываются отдельно и не маскируются пустым состоянием.
 */
export function RecentDocuments({
  documents,
  templateNameByCode,
  isPending,
  error,
  busyDocumentId,
  onDownload,
  onReprint,
  onRetry,
  onRetryError,
  limit = 20,
  onGoCatalog,
}: RecentDocumentsProps) {
  const [query, setQuery] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const copyResetRef = useRef<number | undefined>(undefined)
  const queryError = error ?? onRetryError
  const normalizedQuery = query.trim().toLowerCase()
  const hasQuery = normalizedQuery.length > 0

  useEffect(
    () => () => {
      if (copyResetRef.current !== undefined) window.clearTimeout(copyResetRef.current)
    },
    [],
  )

  const filtered = useMemo(() => {
    if (!hasQuery) return documents
    return documents.filter((document) => {
      const templateName = templateNameByCode.get(document.templateCode) ?? `Форма ${document.templateCode}`
      const searchable = [
        document.number,
        document.templateCode,
        templateName,
        documentContextLabel(document.entityType),
        document.entityId ?? '',
        document.format,
        DOCUMENT_FORMAT_LABELS[document.format],
        document.createdByName ?? '',
        document.fileSha256 ?? '',
      ]
        .join(' ')
        .toLowerCase()
      return searchable.includes(normalizedQuery)
    })
  }, [documents, hasQuery, normalizedQuery, templateNameByCode])

  function copySha(document: PrintDocumentDto): void {
    if (!document.fileSha256 || typeof navigator === 'undefined' || !navigator.clipboard) return
    void navigator.clipboard
      .writeText(document.fileSha256)
      .then(() => {
        setCopiedId(document.id)
        if (copyResetRef.current !== undefined) window.clearTimeout(copyResetRef.current)
        copyResetRef.current = window.setTimeout(() => setCopiedId(null), 1800)
      })
      .catch(() => {
        // Буфер обмена может быть недоступен (http/permissions) — хеш остаётся виден в title.
      })
  }

  const headerCount = isPending ? '…' : hasQuery ? `${filtered.length} из ${documents.length}` : documents.length

  return (
    <section className="doc2-sheet" aria-labelledby="doc2-issued-title">
      <header className="doc2-sheet__head">
        <div className="doc2-sheet__heading">
          <h2 className="doc2-sheet__title" id="doc2-issued-title">
            Выпущенные документы
          </h2>
          <p className="doc2-sheet__lead">
            Снимок данных на момент выпуска: файл и SHA-256 не меняются, а повторная печать возвращает тот же файл без
            новой записи. Печать не меняет оплату и отгрузку.
          </p>
        </div>
        <div className="doc2-sheet__meta">
          <span className="doc2-count">{headerCount} записей</span>
        </div>
      </header>

      {!isPending && !queryError && documents.length > 0 ? (
        <>
          <p className="doc2-brandline" aria-hidden="true">
            <img
              className="doc2-brandline__light"
              src="/brand/autopartsdemo-logo-h-color-compact.svg"
              alt=""
              width="1491"
              height="118"
            />
            <img
              className="doc2-brandline__dark"
              src="/brand/autopartsdemo-logo-h-inverse-compact.svg"
              alt=""
              width="1491"
              height="118"
            />
            <span>Документы выпускаются на фирменном бланке «AutoParts Demo»</span>
          </p>
          <div className="doc2-toolbar">
            <label className="doc2-search">
              <span className="doc2-sr-only">Поиск по выпущенным документам</span>
              <Search aria-hidden="true" className="doc2-search__icon" />
              <input
                type="search"
                name="issuedSearch"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Номер, форма, контекст или автор"
                aria-label="Поиск по выпущенным документам"
                autoComplete="off"
              />
              {query ? (
                <button
                  type="button"
                  className="doc2-search__clear"
                  aria-label="Очистить поиск по выпускам"
                  onClick={() => setQuery('')}
                >
                  <X aria-hidden="true" />
                </button>
              ) : null}
            </label>
            <button
              type="button"
              className="doc2-btn doc2-btn--ghost doc2-btn--sm"
              onClick={() => setQuery('')}
              disabled={!hasQuery}
            >
              <RotateCcw aria-hidden="true" />
              Сбросить
            </button>
            <span className="doc2-toolbar__spacer" aria-hidden="true" />
            <span className="doc2-toolbar__summary" aria-live="polite">
              {hasQuery ? `Найдено ${filtered.length} из ${documents.length}` : `Показано ${documents.length}`}
            </span>
          </div>
        </>
      ) : null}

      {isPending ? (
        <IssuedSkeleton />
      ) : queryError ? (
        <DocumentsV2State
          kind="error"
          title="Не удалось загрузить выпущенные документы"
          description={describeDocumentError(queryError)}
          actions={
            <button type="button" className="doc2-btn doc2-btn--secondary doc2-btn--sm" onClick={onRetry}>
              <RefreshCw aria-hidden="true" />
              Повторить
            </button>
          }
        />
      ) : documents.length === 0 ? (
        <DocumentsV2State
          kind="empty"
          title="Документов ещё нет"
          description="Выпустите первый документ из каталога форм или из карточки заказа — он появится здесь с файлом и SHA-256."
          actions={
            onGoCatalog ? (
              <button type="button" className="doc2-btn doc2-btn--secondary doc2-btn--sm" onClick={onGoCatalog}>
                <FilePlus2 aria-hidden="true" />
                Перейти в каталог форм
              </button>
            ) : undefined
          }
        />
      ) : filtered.length === 0 ? (
        <DocumentsV2State
          kind="empty"
          title="Ничего не найдено"
          description="Проверьте номер, форму, контекст или автора. Можно сбросить поиск и увидеть все выпуски."
          actions={
            <button
              type="button"
              className="doc2-btn doc2-btn--secondary doc2-btn--sm"
              onClick={() => setQuery('')}
            >
              <RotateCcw aria-hidden="true" />
              Сбросить поиск
            </button>
          }
        />
      ) : (
        <>
          <div className="doc2-tablewrap">
            <table className="doc2-table doc2-table--cards doc2-issued-table" aria-label="Выпущенные документы">
              <caption className="doc2-sr-only">
                Выпущенные документы: код и название, номер, статус, контекст, дата и автор, формат и размер, SHA-256,
                скачивание и повторная печать
              </caption>
              <thead>
                <tr>
                  <th scope="col">Документ</th>
                  <th scope="col">Контекст</th>
                  <th scope="col">Дата · автор</th>
                  <th scope="col">Формат · размер</th>
                  <th scope="col">SHA-256</th>
                  <th scope="col" className="doc2-th-action">
                    Действия
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((document) => {
                  const statusMeta = document.status === 'failed'
                    ? { label: 'Ошибка формирования', tone: 'danger' as const }
                    : { label: 'Готов', tone: 'success' as const }
                  const templateName = templateNameByCode.get(document.templateCode) ?? `Форма ${document.templateCode}`
                  const created = formatShortDateTime(document.createdAt)
                  const sizeLabel = formatDocumentSize(document.fileSize)
                  const shaShort = shortenSha256(document.fileSha256)
                  const busy = busyDocumentId === document.id
                  const isReady = document.status === 'ready'
                  const copied = copiedId === document.id
                  return (
                    <tr key={document.id}>
                      <td className="doc2-td-primary" data-label="Документ">
                        <div className="doc2-doctitle">
                          <span className="doc2-code">{document.templateCode}</span>
                          <span className="doc2-docname">{templateName}</span>
                        </div>
                        <div className="doc2-docsub">
                          <span className="doc2-mono">№ {document.number}</span>
                          <span className={`doc2-chip doc2-chip--${statusMeta.tone}`}>{statusMeta.label}</span>
                        </div>
                        {document.status === 'failed' && document.errorMessage ? (
                          <p className="doc2-docerror">{document.errorMessage}</p>
                        ) : null}
                      </td>
                      <td data-label="Контекст">
                        <DocumentContext document={document} />
                      </td>
                      <td data-label="Дата · автор">
                        <div className="doc2-meta-stack">
                          <time
                            className="doc2-meta-stack__main doc2-mono"
                            dateTime={document.createdAt || undefined}
                          >
                            {created ?? '—'}
                          </time>
                          <span className="doc2-meta-stack__sub">{document.createdByName ?? 'автор не указан'}</span>
                        </div>
                      </td>
                      <td data-label="Формат · размер">
                        <div className="doc2-meta-stack">
                          <span className="doc2-meta-stack__main doc2-mono">
                            {DOCUMENT_FORMAT_LABELS[document.format]}
                          </span>
                          <span className="doc2-meta-stack__sub">{sizeLabel ?? '—'}</span>
                        </div>
                      </td>
                      <td data-label="SHA-256">
                        {shaShort ? (
                          <span className="doc2-sha">
                            <code className="doc2-sha__value" title={document.fileSha256 ?? undefined}>
                              {shaShort}
                            </code>
                            <button
                              type="button"
                              className={`doc2-copybtn${copied ? ' doc2-copybtn--done' : ''}`}
                              onClick={() => copySha(document)}
                              aria-label={
                                copied
                                  ? `SHA-256 документа № ${document.number} скопирован`
                                  : `Копировать SHA-256 документа № ${document.number}`
                              }
                              title={copied ? 'SHA-256 скопирован' : 'Копировать SHA-256'}
                            >
                              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                            </button>
                          </span>
                        ) : (
                          <span className="doc2-muted">—</span>
                        )}
                      </td>
                      <td className="doc2-td-actions" data-label="Действия">
                        <div className="doc2-actions">
                          <button
                            type="button"
                            className="doc2-btn doc2-btn--secondary doc2-btn--sm"
                            onClick={() => onDownload(document)}
                            disabled={busy || !isReady}
                            title={isReady ? 'Скачать файл' : 'Файл не сформирован'}
                            aria-busy={busy || undefined}
                          >
                            {busy ? (
                              <Loader2 aria-hidden="true" className="doc2-spin" />
                            ) : (
                              <Download aria-hidden="true" />
                            )}
                            Скачать
                          </button>
                          <button
                            type="button"
                            className="doc2-btn doc2-btn--ghost doc2-btn--sm"
                            onClick={() => onReprint(document)}
                            disabled={busy || !isReady}
                            title="Повторная печать вернёт тот же файл и SHA-256"
                          >
                            <Printer aria-hidden="true" />
                            Повторно
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="doc2-table-note">
            {documents.length >= limit
              ? `Показаны последние ${limit} записей. Повторная печать не создаёт новый документ и не дублирует запись.`
              : 'Повторная печать возвращает тот же файл и SHA-256; новый документ и новая запись не создаются.'}
          </p>
        </>
      )}
    </section>
  )
}

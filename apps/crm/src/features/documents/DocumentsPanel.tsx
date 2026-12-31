import { Download, Loader2, Lock, Printer, RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'

import { formatShortDateTime } from '../../lib/format'
import type { RefundDto } from '../../lib/finance-api'
import { useOrderPaymentsQuery } from '../orders/queries'
import {
  DOCUMENT_FORMAT_LABELS,
  describeDocumentError,
  type CreateDocumentInput,
  type DocumentFormat,
  type PrintDocumentDto,
} from '../../lib/documents-api'
import {
  DOCUMENT_STATUS_META,
  availableOrderDocumentContexts,
  canIssueDocuments,
  defaultFormat,
  documentContextLabel,
  joinContextsWithTemplates,
  mergeDocuments,
} from '../../lib/documents-model'
import type { OrderDetailDto } from '../../lib/orders-api'
import type { Role } from '../../lib/rbac'
import { saveDocumentFile } from './download'
import { useCreateDocumentMutation, useDocumentTemplatesQuery, useDocumentsQuery, useReprintDocumentMutation } from './queries'
import { DocumentsV2State, formatDocumentSize, shortenSha256 } from './DocumentsV2'

import './documents-v2.css'

/** Строка выпущенного документа: скачивание и повторная печать. */
export function DocumentRow({
  document,
  templateName,
  busy,
  onDownload,
  onReprint,
}: {
  document: PrintDocumentDto
  templateName: string
  busy: boolean
  onDownload: (document: PrintDocumentDto) => void
  onReprint: (document: PrintDocumentDto) => void
}) {
  const statusMeta = DOCUMENT_STATUS_META[document.status]
  const created = formatShortDateTime(document.createdAt)
  const sizeLabel = formatDocumentSize(document.fileSize)
  const shaShort = shortenSha256(document.fileSha256)
  return (
    <li className="doc2-docrow">
      <div className="doc2-docrow__main">
        <div className="doc2-docrow__head">
          <span className="doc2-code">{document.templateCode}</span>
          <span className="doc2-docrow__name">{templateName}</span>
        </div>
        <div className="doc2-docrow__chips">
          <span className={`doc2-chip doc2-chip--${statusMeta.tone}`}>{statusMeta.label}</span>
          <span className="doc2-chip doc2-chip--neutral doc2-mono">{DOCUMENT_FORMAT_LABELS[document.format]}</span>
        </div>
        <p className="doc2-docrow__meta">
          <span className="doc2-mono">№ {document.number}</span>
          <span>{documentContextLabel(document.entityType)}</span>
          {created ? <span>{created}</span> : null}
          {document.createdByName ? <span>автор: {document.createdByName}</span> : null}
          {sizeLabel ? <span>{sizeLabel}</span> : null}
        </p>
        {document.status === 'failed' && document.errorMessage ? (
          <p className="doc2-docrow__error">{document.errorMessage}</p>
        ) : null}
        {document.fileSha256 ? (
          <p className="doc2-docrow__sha" title={document.fileSha256}>
            sha256: {shaShort}
          </p>
        ) : null}
      </div>
      <div className="doc2-docrow__actions">
        <button
          type="button"
          className="doc2-btn doc2-btn--secondary doc2-btn--sm"
          onClick={() => onDownload(document)}
          disabled={busy || document.status !== 'ready'}
          title={document.status === 'ready' ? 'Скачать файл' : 'Файл не сформирован'}
          aria-busy={busy || undefined}
        >
          {busy ? <Loader2 aria-hidden="true" className="doc2-spin" /> : <Download aria-hidden="true" />}
          Скачать
        </button>
        <button
          type="button"
          className="doc2-btn doc2-btn--ghost doc2-btn--sm"
          onClick={() => onReprint(document)}
          disabled={busy || document.status !== 'ready'}
          title="Повторная печать вернёт тот же файл и SHA-256"
        >
          <Printer aria-hidden="true" />
          Повторно
        </button>
      </div>
    </li>
  )
}

export interface DocumentsPanelProps {
  order: OrderDetailDto
  role: Role
}

/**
 * Блок «Документы» в карточке заказа (v2): доступные формы по статусу,
 * выбор формата, выпуск, список файлов со скачиванием и повторной печатью.
 * Логика запросов и права не меняются — обновлена только презентация.
 */
export function DocumentsPanel({ order, role }: DocumentsPanelProps) {
  const templatesQuery = useDocumentTemplatesQuery()
  const documentsQuery = useDocumentsQuery({ limit: 100 })
  const createDocument = useCreateDocumentMutation()
  const reprintDocument = useReprintDocumentMutation()
  const paymentsQuery = useOrderPaymentsQuery(order.id)
  const refunds: readonly RefundDto[] = paymentsQuery.data?.refunds ?? []

  const [formatByCode, setFormatByCode] = useState<Record<string, DocumentFormat>>({})
  const [issuingCode, setIssuingCode] = useState<string | null>(null)
  const [busyDocumentId, setBusyDocumentId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'success' | 'warning'; text: string } | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const canIssue = canIssueDocuments(role)

  const contexts = useMemo(
    () =>
      availableOrderDocumentContexts({
        orderId: order.id,
        status: order.status,
        receipt: order.receipt,
        issues: order.issues,
        refunds,
      }),
    [order.id, order.status, order.receipt, order.issues, refunds],
  )

  const forms = useMemo(
    () => (templatesQuery.data ? joinContextsWithTemplates(contexts, templatesQuery.data) : []),
    [contexts, templatesQuery.data],
  )

  const templateNameByCode = useMemo(() => {
    const map = new Map<string, string>()
    for (const template of templatesQuery.data ?? []) {
      map.set(template.code, template.name)
    }
    return map
  }, [templatesQuery.data])

  const documents = useMemo(() => {
    const allowed = new Set(contexts.map((context) => `${context.entityType}:${context.entityId ?? ''}`))
    const list = (documentsQuery.data ?? []).filter(
      (document) => document.entityId !== null && allowed.has(`${document.entityType}:${document.entityId}`),
    )
    return mergeDocuments([list])
  }, [contexts, documentsQuery.data])

  function formatFor(code: string, formats: readonly DocumentFormat[]): DocumentFormat {
    return formatByCode[code] ?? formats[0] ?? 'pdf'
  }

  function issue(formCode: string): void {
    const form = forms.find((entry) => entry.code === formCode)
    if (!form) return
    const format = formatFor(form.code, form.formats)
    if (!form.formats.includes(format)) {
      setActionError('Этот формат не поддерживается выбранной формой')
      return
    }
    setActionError(null)
    setNotice(null)
    setIssuingCode(form.code)
    const input: CreateDocumentInput = {
      templateCode: form.code,
      entityType: form.entityType,
      format,
      ...(form.entityId ? { entityId: form.entityId } : {}),
      ...(form.params ? { params: form.params } : {}),
    }
    createDocument.mutate(input, {
      onSuccess: (document) => {
        setIssuingCode(null)
        setNotice({
          kind: 'success',
          text: `Документ № ${document.number} (${DOCUMENT_FORMAT_LABELS[document.format]}) выпущен. Файл неизменяем: повторная печать вернёт тот же SHA-256.`,
        })
      },
      onError: (error) => {
        setIssuingCode(null)
        setActionError(describeDocumentError(error))
      },
    })
  }

  async function download(document: PrintDocumentDto): Promise<void> {
    setBusyDocumentId(document.id)
    setActionError(null)
    try {
      await saveDocumentFile(document)
      setNotice({ kind: 'success', text: `Файл документа № ${document.number} скачан.` })
    } catch (error) {
      setActionError(describeDocumentError(error))
    } finally {
      setBusyDocumentId(null)
    }
  }

  function reprint(document: PrintDocumentDto): void {
    setBusyDocumentId(document.id)
    setActionError(null)
    reprintDocument.mutate(document.id, {
      onSuccess: async (same) => {
        try {
          await saveDocumentFile(same)
          setNotice({
            kind: 'success',
            text: `Повторная печать: файл не изменился (SHA-256 совпадает, № ${same.number}).`,
          })
        } catch (error) {
          setActionError(describeDocumentError(error))
        } finally {
          setBusyDocumentId(null)
        }
      },
      onError: (error) => {
        setBusyDocumentId(null)
        setActionError(describeDocumentError(error))
      },
    })
  }

  if (templatesQuery.isPending) {
    return (
      <section className="doc2 doc2-panel" aria-labelledby="doc2-order-docs-title" aria-busy="true">
        <header className="doc2-sheet__head">
          <div className="doc2-sheet__heading">
            <h2 className="doc2-sheet__title" id="doc2-order-docs-title">
              Документы
            </h2>
          </div>
        </header>
        <p className="doc2-sr-only" role="status">
          Загружаем каталог форм…
        </p>
        <div className="doc2-skel-list" aria-hidden="true">
          {[0, 1, 2].map((index) => (
            <div key={index} className="doc2-skel-row">
              <span className="doc2-skel doc2-skel--sm" />
              <span className="doc2-skel doc2-skel--lg" />
              <span className="doc2-skel doc2-skel--button" />
            </div>
          ))}
        </div>
      </section>
    )
  }

  if (templatesQuery.error) {
    return (
      <section className="doc2 doc2-panel" aria-labelledby="doc2-order-docs-title">
        <header className="doc2-sheet__head">
          <div className="doc2-sheet__heading">
            <h2 className="doc2-sheet__title" id="doc2-order-docs-title">
              Документы
            </h2>
          </div>
        </header>
        <DocumentsV2State
          kind="error"
          title="Каталог документов недоступен"
          description={describeDocumentError(templatesQuery.error)}
          actions={
            <button
              type="button"
              className="doc2-btn doc2-btn--secondary doc2-btn--sm"
              onClick={() => void templatesQuery.refetch()}
            >
              <RefreshCw aria-hidden="true" />
              Повторить
            </button>
          }
        />
      </section>
    )
  }

  return (
    <section className="doc2 doc2-panel" aria-labelledby="doc2-order-docs-title">
      <header className="doc2-sheet__head">
        <div className="doc2-sheet__heading">
          <h2 className="doc2-sheet__title" id="doc2-order-docs-title">
            Документы
          </h2>
          <p className="doc2-sheet__lead">
            Документ — снимок данных на момент выпуска: изменение заказа или клиента не перепишет файл. Печать не
            выполняет оплату и отгрузку.
          </p>
        </div>
        <div className="doc2-sheet__meta">
          <span className="doc2-count">{documents.length} выпусков</span>
        </div>
      </header>

      {!canIssue ? (
        <p className="doc2-readonly" role="note">
          <Lock aria-hidden="true" />
          <span>
            Выпускать документы может роль с правом documents:write. Список, скачивание и повторная печать доступны
            для чтения.
          </span>
        </p>
      ) : null}

      {actionError ? (
        <div role="alert" className="doc2-notice doc2-notice--error">
          <strong>Действие с документом не выполнено.</strong> {actionError}
        </div>
      ) : null}
      {notice ? (
        <p role="status" className={`doc2-notice doc2-notice--${notice.kind === 'success' ? 'ok' : 'warning'}`}>
          {notice.text}
        </p>
      ) : null}

      <div className="doc2-panel__section">
        <h3 className="doc2-panel__subtitle">Доступные формы</h3>
        {forms.length === 0 ? (
          <p className="doc2-emptyline">
            {order.status === 'cancelled'
              ? 'Для отменённого заказа доступных форм нет.'
              : 'Для текущего статуса доступных форм нет: 02/05 — до выдачи, 21 — после приёмки, 06/07 — после выдачи, 15 — после возврата денег.'}
          </p>
        ) : (
          <ul className="doc2-panel__forms" aria-label="Доступные формы документов">
            {forms.map((form) => {
              const format = formatFor(form.code, form.formats)
              return (
                <li key={`${form.code}:${form.entityId ?? ''}`} className="doc2-panel__form">
                  <div className="doc2-panel__forminfo">
                    <div className="doc2-panel__formtitle">
                      <span className="doc2-code">{form.code}</span>
                      <span className="doc2-panel__formname">{form.name}</span>
                    </div>
                    <p className="doc2-panel__formctx">
                      {documentContextLabel(form.entityType)}
                      {form.entityType === 'order' ? ` · ${order.number ? `№ ${order.number}` : ''}` : ''}
                    </p>
                  </div>
                  <div className="doc2-panel__formcontrols">
                    <label className="doc2-panel__format">
                      <span>Формат</span>
                      <select
                        className="doc2-panel__select"
                        value={format}
                        onChange={(event) =>
                          setFormatByCode((current) => ({
                            ...current,
                            [form.code]: event.target.value as DocumentFormat,
                          }))
                        }
                        disabled={!canIssue || createDocument.isPending}
                        aria-label={`Формат документа ${form.code}`}
                      >
                        {form.formats.map((value) => (
                          <option key={value} value={value}>
                            {DOCUMENT_FORMAT_LABELS[value]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="doc2-btn doc2-btn--primary doc2-btn--sm"
                      onClick={() => issue(form.code)}
                      disabled={!canIssue || createDocument.isPending}
                      aria-busy={issuingCode === form.code || undefined}
                    >
                      {issuingCode === form.code ? (
                        <Loader2 aria-hidden="true" className="doc2-spin" />
                      ) : (
                        <Printer aria-hidden="true" />
                      )}
                      Выпустить
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="doc2-panel__section">
        <h3 className="doc2-panel__subtitle">Выпущенные документы</h3>
        {documentsQuery.isPending ? (
          <p className="doc2-quiet" role="status">
            Загружаем выпуски…
          </p>
        ) : documentsQuery.error ? (
          <DocumentsV2State
            kind="error"
            title="Не удалось загрузить выпуски"
            description={describeDocumentError(documentsQuery.error)}
            actions={
              <button
                type="button"
                className="doc2-btn doc2-btn--secondary doc2-btn--sm"
                onClick={() => void documentsQuery.refetch()}
              >
                <RefreshCw aria-hidden="true" />
                Повторить
              </button>
            }
          />
        ) : documents.length === 0 ? (
          <p className="doc2-emptyline">Документов по заказу ещё нет.</p>
        ) : (
          <ul className="doc2-docrows" aria-label="Выпущенные документы заказа">
            {documents.map((document) => (
              <DocumentRow
                key={document.id}
                document={document}
                templateName={templateNameByCode.get(document.templateCode) ?? `Форма ${document.templateCode}`}
                busy={busyDocumentId === document.id}
                onDownload={(target) => void download(target)}
                onReprint={reprint}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

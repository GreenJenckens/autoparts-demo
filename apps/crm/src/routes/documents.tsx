import { useNavigate, useSearch } from '@tanstack/react-router'
import { useState } from 'react'

import { RequirePermission } from '../components/RequirePermission'
import {
  CreateDocumentDialog,
  DocumentsCatalog,
  RecentDocuments,
  canIssueTemplateFromCatalog,
} from '../features/documents/DocumentsCatalog'
import {
  DocumentsV2Board,
  DocumentsV2Hero,
  DocumentsV2Tabs,
  type DocumentsV2Tab,
} from '../features/documents/DocumentsV2'
import { saveDocumentFile } from '../features/documents/download'
import {
  useCreateDocumentMutation,
  useDocumentTemplatesQuery,
  useDocumentsQuery,
  useReprintDocumentMutation,
} from '../features/documents/queries'
import { useOrdersQuery } from '../features/orders/queries'
import {
  describeDocumentError,
  type CreateDocumentInput,
  type PrintDocumentDto,
  type PrintTemplateDto,
} from '../lib/documents-api'
import {
  canIssueDocuments,
  catalogSearchWith,
  filterTemplates,
  type DocumentCatalogFilters,
} from '../lib/documents-model'
import { ROLE_LABELS } from '../lib/rbac'
import { useSession } from '../lib/session'

const DOCUMENTS_LIMIT = 20

function DocumentsScreen() {
  const session = useSession()
  const search = useSearch({ from: '/app/documents' })
  const navigate = useNavigate({ from: '/documents' })
  const role = session.status === 'authenticated' ? session.user.role : null

  const filters: DocumentCatalogFilters = {
    query: search.q ?? '',
    status: search.status ?? 'all',
  }

  const templatesQuery = useDocumentTemplatesQuery()
  const recentQuery = useDocumentsQuery({ limit: DOCUMENTS_LIMIT })
  const ordersQuery = useOrdersQuery({ limit: 50 })
  const createDocument = useCreateDocumentMutation()
  const reprintDocument = useReprintDocumentMutation()

  const [activeTab, setActiveTab] = useState<DocumentsV2Tab>('catalog')
  const [dialogTemplate, setDialogTemplate] = useState<PrintTemplateDto | null>(null)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyDocumentId, setBusyDocumentId] = useState<string | null>(null)

  if (role === null || session.status !== 'authenticated') {
    return null
  }

  const canIssue = canIssueDocuments(role)
  const templates = templatesQuery.data ?? []
  const recent = recentQuery.data ?? []
  const visibleTemplates = filterTemplates(templates, filters)
  const isRefreshing = templatesQuery.isFetching || recentQuery.isFetching

  const templateNameByCode = new Map(templates.map((template) => [template.code, template.name]))
  const orders = ordersQuery.data ?? []

  function changeFilters(next: DocumentCatalogFilters): void {
    void navigate({ to: '/documents', search: catalogSearchWith(next), replace: true })
  }

  function refreshAll(): void {
    void templatesQuery.refetch()
    void recentQuery.refetch()
    if (dialogTemplate !== null) void ordersQuery.refetch()
  }

  function issueFromCatalog(template: PrintTemplateDto): void {
    setDialogError(null)
    setActionError(null)
    setDialogTemplate(template)
  }

  function issuePrimaryFromHero(): void {
    const primary =
      templates.find((template) => template.code === '02' && canIssueTemplateFromCatalog(template)) ??
      templates.find((template) => template.code === '05' && canIssueTemplateFromCatalog(template)) ??
      templates.find((template) => template.code === '55' && canIssueTemplateFromCatalog(template)) ??
      templates.find(canIssueTemplateFromCatalog)
    if (primary) {
      issueFromCatalog(primary)
    } else {
      setActiveTab('catalog')
    }
  }

  function submitCreate(input: CreateDocumentInput): void {
    createDocument.mutate(input, {
      onSuccess: (document) => {
        setDialogTemplate(null)
        setNotice(
          `Документ № ${document.number} (${document.format.toUpperCase()}) выпущен. Снимок и файл неизменяемы; повторная печать вернёт тот же SHA-256.`,
        )
      },
      onError: (error) => setDialogError(describeDocumentError(error)),
    })
  }

  async function download(document: PrintDocumentDto): Promise<void> {
    setBusyDocumentId(document.id)
    setActionError(null)
    try {
      await saveDocumentFile(document)
      setNotice(`Файл документа № ${document.number} скачан.`)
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
          setNotice(`Повторная печать: файл № ${same.number} не изменился (SHA-256 совпадает).`)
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

  return (
    <div className="doc2">
      <DocumentsV2Hero
        userName={session.user.name}
        roleLabel={ROLE_LABELS[role]}
        canIssue={canIssue}
        templates={templatesQuery.data}
        isRefreshing={isRefreshing}
        onRefresh={refreshAll}
        onIssueForm={issuePrimaryFromHero}
      />

      <DocumentsV2Board
        templates={templatesQuery.data}
        templatesPending={templatesQuery.isPending}
        templatesError={templatesQuery.error}
        documents={recentQuery.data}
        documentsPending={recentQuery.isPending}
        documentsError={recentQuery.error}
        documentsLimit={DOCUMENTS_LIMIT}
      />

      {notice ? (
        <p role="status" className="doc2-notice doc2-notice--ok">
          {notice}
        </p>
      ) : null}
      {actionError ? (
        <p role="alert" className="doc2-notice doc2-notice--error">
          {actionError}
        </p>
      ) : null}

      <DocumentsV2Tabs
        activeTab={activeTab}
        catalogCount={templatesQuery.data ? templates.length : null}
        issuedCount={recentQuery.data ? recent.length : null}
        onChange={setActiveTab}
      />

      <div
        id={`documents-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`documents-tab-${activeTab}`}
        tabIndex={0}
        className="doc2-tabpanel"
      >
        {activeTab === 'catalog' ? (
          <DocumentsCatalog
            allTemplates={templates}
            templates={visibleTemplates}
            filters={filters}
            isPending={templatesQuery.isPending}
            isFetching={templatesQuery.isFetching}
            error={templatesQuery.error}
            canIssue={canIssue}
            onChangeFilters={changeFilters}
            onIssue={issueFromCatalog}
            onRetry={() => void templatesQuery.refetch()}
          />
        ) : (
          <RecentDocuments
            documents={recent}
            templateNameByCode={templateNameByCode}
            isPending={recentQuery.isPending}
            error={recentQuery.error}
            onRetryError={recentQuery.error}
            busyDocumentId={busyDocumentId}
            onDownload={(document) => void download(document)}
            onReprint={reprint}
            onRetry={() => void recentQuery.refetch()}
            limit={DOCUMENTS_LIMIT}
            onGoCatalog={() => setActiveTab('catalog')}
          />
        )}
      </div>

      <CreateDocumentDialog
        open={dialogTemplate !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDialogTemplate(null)
            setDialogError(null)
          }
        }}
        template={dialogTemplate}
        orders={orders}
        ordersLoading={ordersQuery.isPending}
        pending={createDocument.isPending}
        error={dialogError}
        onSubmit={submitCreate}
        companyName={session.company.name}
      />
    </div>
  )
}

/** /documents — каталог 56 форм и выпуски (documents:read; выпуск — documents:write). */
export function DocumentsPage() {
  return (
    <RequirePermission permission="documents:read">
      <DocumentsScreen />
    </RequirePermission>
  )
}

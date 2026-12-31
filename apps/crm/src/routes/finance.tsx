import { useNavigate, useSearch } from '@tanstack/react-router'
import { useState } from 'react'

import { RequirePermission } from '../components/RequirePermission'
import { EntryDialog, ReverseDialog } from '../features/finance/FinanceDialogs'
import { FinanceFeesTab } from '../features/finance/FinanceFeesTab'
import { CategoryManager } from '../features/finance/FinancePanels'
import { FinanceV2Board, FinanceV2Hero, FinanceV2Notice, FinanceV2Tabs } from '../features/finance/FinanceV2Layout'
import { FinanceV2Journal } from '../features/finance/FinanceV2Journal'
import { PurchaseAccountingTab } from '../features/finance/PurchaseAccountingTab'
import { TerminalCommandsSection, type TerminalCommandsFilters } from '../features/finance/TerminalCommandsSection'
import { FiscalReceiptsJournal, type FiscalReceiptsJournalFilters } from '../features/fiscal/FiscalReceiptsJournal'
import {
  useFiscalReceiptsQuery,
  useSendFiscalReceiptMutation,
  useSyncFiscalReceiptMutation,
} from '../features/fiscal/queries'
import {
  useCancelTerminalCommandMutation,
  useManualResolutionMutation,
  useTerminalCommandsQuery,
} from '../features/terminal/queries'
import {
  useCreateFinanceCategoryMutation,
  useCreateFinanceEntryMutation,
  useFinanceCategoriesQuery,
  useFinanceEntriesQuery,
  useFinanceSummaryQuery,
  useReverseFinanceEntryMutation,
  useUpdateFinanceCategoryMutation,
} from '../features/finance/queries'
import { describeFinanceError, type FinanceEntryDto } from '../lib/finance-api'
import { canManageFinance, parseJournalSearch } from '../lib/finance-model'
import { describeFiscalError, type FiscalReceiptDto } from '../lib/fiscal-api'
import { canPreviewFiscalReceipt } from '../lib/fiscal-model'
import { can } from '../lib/rbac'
import type { ManualResolutionInput, TerminalCommandDto } from '../lib/terminal-api'
import {
  canManageTerminal,
  canPayViaTerminal,
  canReadTerminalHistory,
} from '../lib/terminal-model'
import { useSession } from '../lib/session'

function FinanceScreen() {
  const session = useSession()
  const search = useSearch({ from: '/app/finance' })
  const navigate = useNavigate({ from: '/finance' })
  const role = session.status === 'authenticated' ? session.user.role : null

  const filters = parseJournalSearch(search)
  const entriesQuery = useFinanceEntriesQuery(filters)
  const summaryQuery = useFinanceSummaryQuery({ from: filters.from, to: filters.to })
  const categoriesQuery = useFinanceCategoriesQuery()

  const createEntry = useCreateFinanceEntryMutation()
  const reverseEntry = useReverseFinanceEntryMutation()
  const createCategory = useCreateFinanceCategoryMutation()
  const updateCategory = useUpdateFinanceCategoryMutation()

  const [entryDialogOpen, setEntryDialogOpen] = useState(false)
  const [entryDialogError, setEntryDialogError] = useState<string | null>(null)
  const [reverseTarget, setReverseTarget] = useState<FinanceEntryDto | null>(null)
  const [reverseError, setReverseError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [categoryError, setCategoryError] = useState<string | null>(null)
  const [receiptFilters, setReceiptFilters] = useState<FiscalReceiptsJournalFilters>({ status: 'all', page: 0 })
  const [receiptError, setReceiptError] = useState<string | null>(null)
  const [receiptNotice, setReceiptNotice] = useState<string | null>(null)
  const [busyReceiptId, setBusyReceiptId] = useState<string | null>(null)
  const [terminalFilters, setTerminalFilters] = useState<TerminalCommandsFilters>({ status: 'all', page: 0 })
  const [activeTab, setActiveTab] = useState<'journal' | 'fees' | 'purchases'>('journal')

  const receiptsQuery = useFiscalReceiptsQuery(
    {
      ...(receiptFilters.status === 'all' ? {} : { status: receiptFilters.status }),
      ...(receiptFilters.orderId ? { orderId: receiptFilters.orderId } : {}),
      limit: 10,
      offset: receiptFilters.page * 10,
    },
    role !== null,
  )
  const sendReceiptMutation = useSendFiscalReceiptMutation()
  const syncReceiptMutation = useSyncFiscalReceiptMutation()
  const terminalCommandsQuery = useTerminalCommandsQuery(
    {
      ...(terminalFilters.status === 'all' ? {} : { status: terminalFilters.status }),
      limit: 10,
      offset: terminalFilters.page * 10,
    },
    role !== null,
  )
  const cancelTerminalCommandMutation = useCancelTerminalCommandMutation()
  const manualResolutionMutation = useManualResolutionMutation()

  if (role === null) {
    return null
  }

  const canEdit = canManageFinance(role)
  const canSeePurchasesTab = can(role, 'settings:manage')
  const canManageReceipts = canPreviewFiscalReceipt(role)
  const canReadReceipts = can(role, 'finance:read')
  const canReadTerminal = canReadTerminalHistory(role)
  const canActTerminal = canPayViaTerminal(role)
  const canResolveTerminal = canManageTerminal(role)

  // Скрытая по правам вкладка не должна становиться активной после стрелок/Home/End.
  const activePanel = activeTab === 'purchases' && !canSeePurchasesTab ? 'journal' : activeTab
  const isRefreshing = summaryQuery.isFetching || entriesQuery.isFetching

  function refreshAll(): void {
    void summaryQuery.refetch()
    void entriesQuery.refetch()
    void categoriesQuery.refetch()
    if (canReadReceipts) void receiptsQuery.refetch()
    if (canReadTerminal) void terminalCommandsQuery.refetch()
  }

  function openManualEntry(): void {
    setEntryDialogError(null)
    setEntryDialogOpen(true)
  }

  function sendReceipt(receipt: FiscalReceiptDto): void {
    setBusyReceiptId(receipt.id)
    setReceiptError(null)
    setReceiptNotice(null)
    sendReceiptMutation
      .mutateAsync(receipt.id)
      .then((updated) => {
        setReceiptNotice(`Чек отправлен: статус «${updated.status}».`)
      })
      .catch((error: unknown) => setReceiptError(describeFiscalError(error)))
      .finally(() => setBusyReceiptId(null))
  }

  function syncReceipt(receipt: FiscalReceiptDto): void {
    setBusyReceiptId(receipt.id)
    setReceiptError(null)
    setReceiptNotice(null)
    syncReceiptMutation
      .mutateAsync(receipt.id)
      .then((updated) => {
        setReceiptNotice(`Чек сверен: статус «${updated.status}».`)
      })
      .catch((error: unknown) => setReceiptError(describeFiscalError(error)))
      .finally(() => setBusyReceiptId(null))
  }

  function cancelTerminalCommand(command: TerminalCommandDto): Promise<void> {
    return cancelTerminalCommandMutation.mutateAsync(command.id).then(() => undefined)
  }

  function manualTerminalResolution(command: TerminalCommandDto, resolution: ManualResolutionInput): Promise<void> {
    return manualResolutionMutation.mutateAsync({ commandId: command.id, resolution }).then(() => undefined)
  }

  function changeFilters(next: typeof filters): void {
    void navigate({ to: '/finance', search: { ...next } as Record<string, string>, replace: true })
  }

  return (
    <div className="fv2">
      <FinanceV2Hero
        canEdit={canEdit}
        isRefreshing={isRefreshing}
        onRefresh={refreshAll}
        onManualEntry={openManualEntry}
      />

      <FinanceV2Board
        summary={summaryQuery.data}
        isPending={summaryQuery.isPending}
        error={summaryQuery.error}
        from={filters.from}
        to={filters.to}
        onRetry={() => void summaryQuery.refetch()}
      />

      {canEdit ? null : (
        <p className="fv2-readonly" role="note">
          <strong>Только чтение.</strong> У вашей роли нет права finance:write: ручная запись, сторно и изменение
          категорий недоступны. Журнал, сводка и категории открыты для просмотра.
        </p>
      )}

      <FinanceV2Tabs
        activeTab={activePanel}
        canSeePurchasesTab={canSeePurchasesTab}
        journalCount={entriesQuery.data?.length ?? null}
        onChange={(next) => setActiveTab(next)}
      />

      <div
        role="tabpanel"
        id={`finance-panel-${activePanel}`}
        aria-labelledby={`finance-tab-${activePanel}`}
        tabIndex={0}
        className="fv2-tabpanel"
      >
        {activePanel === 'purchases' ? (
          <div className="fv2-legacy">
            <PurchaseAccountingTab />
          </div>
        ) : activePanel === 'fees' ? (
          <div className="fv2-legacy">
            <FinanceFeesTab />
          </div>
        ) : (
          <>
            {notice ? <FinanceV2Notice tone="ok">{notice}</FinanceV2Notice> : null}

            <div className="fv2-journal-layout">
              <FinanceV2Journal
                entries={entriesQuery.data ?? []}
                filters={filters}
                isPending={entriesQuery.isPending}
                isFetching={entriesQuery.isFetching}
                error={entriesQuery.error}
                canEdit={canEdit}
                onChangeFilters={changeFilters}
                onReverse={(entry) => {
                  setReverseError(null)
                  setReverseTarget(entry)
                }}
                onRetry={() => void entriesQuery.refetch()}
                onManualEntry={openManualEntry}
              />

              <CategoryManager
                categories={categoriesQuery.data ?? []}
                isPending={categoriesQuery.isPending}
                error={categoriesQuery.error}
                canEdit={canEdit}
                mutating={createCategory.isPending || updateCategory.isPending}
                mutationError={categoryError}
                onCreate={async (input) => {
                  setCategoryError(null)
                  try {
                    await createCategory.mutateAsync(input)
                    return true
                  } catch (error) {
                    setCategoryError(describeFinanceError(error))
                    return false
                  }
                }}
                onToggle={(category) => {
                  setCategoryError(null)
                  updateCategory.mutate(
                    { id: category.id, patch: { active: !category.active } },
                    { onError: (error) => setCategoryError(describeFinanceError(error)) },
                  )
                }}
                onRetry={() => void categoriesQuery.refetch()}
              />
            </div>

            {canReadReceipts ? (
              <section className="fv2-sheet" aria-labelledby="fv2-fiscal-title">
                <header className="fv2-sheet__head">
                  <div className="fv2-sheet__heading">
                    <h2 className="fv2-sheet__title" id="fv2-fiscal-title">
                      Фискальные чеки КОМТЕТ
                    </h2>
                    <p className="fv2-sheet__lead">
                      Журнал чеков: статусы, суммы и сверка. Создание/отправка — в карточке заказа (orders:payment);
                      здесь — фильтры и действия по уже созданным чекам.
                    </p>
                  </div>
                </header>
                <div className="fv2-legacy fv2-legacy--bare">
                  <FiscalReceiptsJournal
                    receipts={receiptsQuery.data?.items ?? []}
                    total={receiptsQuery.data?.total ?? 0}
                    isPending={receiptsQuery.isPending}
                    isFetching={receiptsQuery.isFetching}
                    error={receiptsQuery.error}
                    filters={receiptFilters}
                    canAct={canManageReceipts}
                    busyReceiptId={busyReceiptId}
                    actionError={receiptError}
                    notice={receiptNotice}
                    limit={10}
                    showOrderFilter
                    title="Все чеки"
                    onFiltersChange={setReceiptFilters}
                    onSend={sendReceipt}
                    onSync={syncReceipt}
                    onRetry={() => void receiptsQuery.refetch()}
                  />
                </div>
              </section>
            ) : null}

            {canReadTerminal ? (
              <section className="fv2-sheet" aria-labelledby="fv2-terminal-title">
                <header className="fv2-sheet__head">
                  <div className="fv2-sheet__heading">
                    <h2 className="fv2-sheet__title" id="fv2-terminal-title">
                      Терминал Альфа-Банка
                    </h2>
                    <p className="fv2-sheet__lead">
                      История терминальных команд: статусы, отмена до выдачи агенту, неизвестный исход и ручное
                      решение владельца. Настройки и привязка агента — в Настройки → Интеграции.
                    </p>
                  </div>
                </header>
                <div className="fv2-legacy">
                  <TerminalCommandsSection
                    commands={terminalCommandsQuery.data?.items ?? []}
                    total={terminalCommandsQuery.data?.total ?? 0}
                    isPending={terminalCommandsQuery.isPending}
                    isFetching={terminalCommandsQuery.isFetching}
                    error={terminalCommandsQuery.error}
                    filters={terminalFilters}
                    canAct={canActTerminal}
                    canResolve={canResolveTerminal}
                    busyCommandId={
                      cancelTerminalCommandMutation.isPending || manualResolutionMutation.isPending ? 'busy' : null
                    }
                    title="История команд"
                    onFiltersChange={setTerminalFilters}
                    onCancel={cancelTerminalCommand}
                    onManualResolve={manualTerminalResolution}
                    onRetry={() => void terminalCommandsQuery.refetch()}
                  />
                </div>
              </section>
            ) : null}
          </>
        )}
      </div>

      <EntryDialog
        open={entryDialogOpen}
        onOpenChange={setEntryDialogOpen}
        categories={categoriesQuery.data ?? []}
        pending={createEntry.isPending}
        error={entryDialogError}
        onSubmit={(input) => {
          createEntry.mutate(input, {
            onSuccess: () => {
              setEntryDialogOpen(false)
              setNotice('Ручная запись добавлена в журнал.')
            },
            onError: (error) => setEntryDialogError(describeFinanceError(error)),
          })
        }}
      />

      <ReverseDialog
        open={reverseTarget !== null}
        onOpenChange={(open) => {
          if (!open) setReverseTarget(null)
        }}
        entry={reverseTarget}
        pending={reverseEntry.isPending}
        error={reverseError}
        onSubmit={(reason) => {
          if (!reverseTarget) return
          reverseEntry.mutate(
            { entryId: reverseTarget.id, reason },
            {
              onSuccess: () => {
                setReverseTarget(null)
                setNotice('Сторно создано: исходная запись не изменена.')
              },
              onError: (error) => setReverseError(describeFinanceError(error)),
            },
          )
        }}
      />
    </div>
  )
}

/** /finance — финансовый журнал (finance:read; запись — finance:write). */
export function FinancePage() {
  return (
    <RequirePermission permission="finance:read">
      <FinanceScreen />
    </RequirePermission>
  )
}

import { useNavigate, useSearch } from '@tanstack/react-router'
import { useState } from 'react'

import { RequirePermission } from '../components/RequirePermission'
import { PeriodFilter, ProfitReportPanel, SalesReportPanel } from '../features/reports/ReportsPanels'
import {
  ReportsV2Hero,
  ReportsV2State,
  ReportsV2Tabs,
  formatReportPeriodLabel,
  isReportTab,
  type ReportTab,
} from '../features/reports/ReportsV2Layout'
import { useProfitReportQuery, useSalesReportQuery } from '../features/reports/queries'
import { downloadSalesCsv, describeReportsError, SALES_GROUP_BY, type SalesGroupBy } from '../lib/reports-api'
import {
  PERIOD_PRESET_LABELS,
  daysBetweenInclusive,
  isPeriodPreset,
  resolveReportPeriod,
  salesCsvFileName,
  validateReportPeriod,
  type PeriodPreset,
  type PeriodRange,
} from '../lib/reports-model'
import { can, type Role } from '../lib/rbac'
import { saveBlobAsFile } from '../lib/download'
import { useSession } from '../lib/session'

function isGroupBy(value: unknown): value is SalesGroupBy {
  return typeof value === 'string' && (SALES_GROUP_BY as readonly string[]).includes(value)
}

function ReportsScreen() {
  const session = useSession()
  const search = useSearch({ from: '/app/reports' })
  const navigate = useNavigate({ from: '/reports' })

  const role: Role = session.status === 'authenticated' ? session.user.role : 'manager'
  const canSeeProfit = can(role, 'reports:profit')

  const preset: PeriodPreset = isPeriodPreset(search['preset']) ? search['preset'] : 'month'
  const searchFrom = typeof search['from'] === 'string' ? search['from'] : ''
  const searchTo = typeof search['to'] === 'string' ? search['to'] : ''
  const defaultRange = resolveReportPeriod(preset, { from: searchFrom, to: searchTo })
  const period: PeriodRange = {
    from: searchFrom || defaultRange.from,
    to: searchTo || defaultRange.to,
  }
  const groupBy: SalesGroupBy = isGroupBy(search['groupBy']) ? search['groupBy'] : 'day'
  const requestedTab: ReportTab = isReportTab(search['tab']) ? search['tab'] : 'sales'
  const tab: ReportTab = requestedTab === 'profit' && !canSeeProfit ? 'sales' : requestedTab

  const periodError = validateReportPeriod(period)
  const periodReady = periodError === null
  const days = periodReady ? daysBetweenInclusive(period.from, period.to) : null
  const periodLabel = formatReportPeriodLabel(period)

  const salesQuery = useSalesReportQuery(
    { from: period.from, to: period.to, groupBy },
    periodReady && tab === 'sales',
  )
  const profitQuery = useProfitReportQuery(
    { from: period.from, to: period.to },
    periodReady && tab === 'profit' && canSeeProfit,
  )
  const activeQuery = tab === 'sales' ? salesQuery : profitQuery

  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exportNotice, setExportNotice] = useState<string | null>(null)

  function navigateReport(next: {
    tab?: ReportTab
    preset?: PeriodPreset
    period?: PeriodRange
    groupBy?: SalesGroupBy
  }): void {
    const nextTab = next.tab ?? tab
    const nextPreset = next.preset ?? preset
    const nextPeriod = next.period ?? period
    const nextGroupBy = next.groupBy ?? groupBy
    void navigate({
      to: '/reports',
      search: {
        tab: nextTab,
        preset: nextPreset,
        from: nextPeriod.from,
        to: nextPeriod.to,
        groupBy: nextGroupBy,
      },
      replace: true,
    })
  }

  async function handleExport(): Promise<void> {
    setExportError(null)
    setExportNotice(null)
    setExporting(true)
    try {
      const file = await downloadSalesCsv({ from: period.from, to: period.to, groupBy })
      const filename = salesCsvFileName(file, period.from, period.to)
      saveBlobAsFile(file.blob, filename)
      setExportNotice(`CSV сформирован сервером: ${filename}. Файл содержит BOM и разделитель «;».`)
    } catch (error) {
      setExportError(describeReportsError(error))
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="rep2" data-screen="reports">
      <ReportsV2Hero
        role={role}
        canSeeProfit={canSeeProfit}
        preset={preset}
        period={period}
        periodError={periodError}
        isRefreshing={activeQuery.isFetching}
        onRefresh={() => {
          if (!periodReady) return
          void activeQuery.refetch()
        }}
      />

      <ReportsV2Tabs
        activeTab={tab}
        canSeeProfit={canSeeProfit}
        onChange={(nextTab) => navigateReport({ tab: nextTab })}
      />

      <section className="rep2-controls" aria-labelledby="rep2-period-title">
        <div className="rep2-controls__head">
          <h2 className="rep2-controls__title" id="rep2-period-title">
            Период отчёта
          </h2>
          <p className="rep2-controls__caption">
            <span>{PERIOD_PRESET_LABELS[preset]}</span>
            <span className="rep2-controls__dot" aria-hidden="true">
              ·
            </span>
            <span className="rep2-mono">{periodLabel}</span>
            {days !== null && days > 0 ? (
              <>
                <span className="rep2-controls__dot" aria-hidden="true">
                  ·
                </span>
                <span>{`${days} дн.`}</span>
              </>
            ) : null}
          </p>
        </div>
        <PeriodFilter
          preset={preset}
          period={period}
          periodError={periodError}
          onChangePreset={(nextPreset) => {
            const range = resolveReportPeriod(nextPreset, period)
            navigateReport({ preset: nextPreset, period: range })
          }}
          onChangePeriod={(range) => navigateReport({ preset: 'custom', period: range })}
        />
      </section>

      <div
        role="tabpanel"
        id={`reports-panel-${tab}`}
        aria-labelledby={`reports-tab-${tab}`}
        tabIndex={0}
        className="rep2-tabpanel"
      >
        {periodError ? (
          <ReportsV2State
            kind="warning"
            title="Проверьте период"
            description={`${periodError}. Отчёт не запрашивается, пока период некорректен — это не «пустой отчёт».`}
          />
        ) : tab === 'sales' ? (
          <SalesReportPanel
            report={salesQuery.data}
            isPending={salesQuery.isPending}
            isFetching={salesQuery.isFetching}
            error={salesQuery.error}
            groupBy={groupBy}
            periodError={periodError}
            exporting={exporting}
            exportError={exportError}
            exportNotice={exportNotice}
            onChangeGroupBy={(value) => navigateReport({ groupBy: value })}
            onExport={() => void handleExport()}
            onRetry={() => void salesQuery.refetch()}
          />
        ) : (
          <ProfitReportPanel
            report={profitQuery.data}
            isPending={profitQuery.isPending}
            isFetching={profitQuery.isFetching}
            error={profitQuery.error}
            onRetry={() => void profitQuery.refetch()}
          />
        )}
      </div>
    </div>
  )
}

/** /reports — продажи (reports:read) и прибыль (reports:profit — только владелец). */
export function ReportsPage() {
  return (
    <RequirePermission permission="reports:read">
      <ReportsScreen />
    </RequirePermission>
  )
}

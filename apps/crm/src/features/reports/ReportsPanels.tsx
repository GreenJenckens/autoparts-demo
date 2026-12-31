import { ChevronDown, Download, Loader2, RotateCw, TriangleAlert } from 'lucide-react'

import { safeFormatRub } from '../../lib/money'
import {
  SALES_GROUP_BY,
  SALES_GROUP_BY_LABELS,
  describeReportsError,
  type ProfitReportDto,
  type SalesGroupBy,
  type SalesReportDto,
  type SalesTotalsDto,
} from '../../lib/reports-api'
import {
  PERIOD_PRESETS,
  PERIOD_PRESET_LABELS,
  TRUNCATED_WARNING,
  formatReportDate,
  isEmptyProfitReport,
  isEmptySalesReport,
  previousPeriodsReturnLine,
  profitMetricCards,
  profitPartialWarning,
  type PeriodPreset,
  type PeriodRange,
} from '../../lib/reports-model'
import { ReportsV2Notice, ReportsV2State } from './ReportsV2Layout'

function RetryButton({ onRetry }: { onRetry: () => void }) {
  return (
    <button type="button" className="rep2-btn rep2-btn--secondary rep2-btn--sm" onClick={onRetry}>
      <RotateCw aria-hidden="true" />
      Повторить
    </button>
  )
}

// ── период отчёта ────────────────────────────────────────────────────────────

export interface PeriodFilterProps {
  preset: PeriodPreset
  period: PeriodRange
  periodError: string | null
  disabled?: boolean
  onChangePreset: (preset: PeriodPreset) => void
  onChangePeriod: (period: PeriodRange) => void
}

/**
 * Выбор периода: только реальные пресеты модели (сегодня/неделя/месяц/произвольный)
 * и ручные даты. Правка любой даты включает «произвольный». Никаких «вчера»,
 * сравнений или иных пресетов, которых нет в API.
 */
export function PeriodFilter({
  preset,
  period,
  periodError,
  disabled = false,
  onChangePreset,
  onChangePeriod,
}: PeriodFilterProps) {
  return (
    <div className="rep2-period">
      <div className="rep2-period__presets">
        <div role="group" aria-label="Период отчёта" className="rep2-seg">
          {PERIOD_PRESETS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={preset === value}
              onClick={() => onChangePreset(value)}
              className="rep2-seg__btn"
            >
              {PERIOD_PRESET_LABELS[value]}
            </button>
          ))}
        </div>
      </div>

      <div className="rep2-period__dates">
        <div className="rep2-field">
          <label className="rep2-field__label" htmlFor="report-from">
            С даты
          </label>
          <input
            id="report-from"
            type="date"
            className="rep2-input"
            value={period.from}
            onChange={(event) => {
              onChangePreset('custom')
              onChangePeriod({ ...period, from: event.target.value })
            }}
            disabled={disabled}
            aria-invalid={Boolean(periodError) || undefined}
            aria-describedby={periodError ? 'report-period-error' : undefined}
          />
        </div>
        <div className="rep2-field">
          <label className="rep2-field__label" htmlFor="report-to">
            По дату
          </label>
          <input
            id="report-to"
            type="date"
            className="rep2-input"
            value={period.to}
            onChange={(event) => {
              onChangePreset('custom')
              onChangePeriod({ ...period, to: event.target.value })
            }}
            disabled={disabled}
            aria-invalid={Boolean(periodError) || undefined}
            aria-describedby={periodError ? 'report-period-error' : undefined}
          />
        </div>
      </div>

      {periodError ? (
        <p className="rep2-period__error" id="report-period-error" aria-live="polite">
          {periodError}
        </p>
      ) : null}
    </div>
  )
}

// ── продажи ──────────────────────────────────────────────────────────────────

interface SalesBoardCell {
  key: string
  label: string
  value: string
  note: string
  modifier?: 'ok' | 'warning'
}

function SalesBoard({ totals }: { totals: SalesTotalsDto | undefined }) {
  const cells: SalesBoardCell[] = [
    {
      key: 'sales',
      label: 'Продажи',
      value: totals ? safeFormatRub(totals.salesKopecks) : '—',
      note: totals ? `по дате выдачи · ${totals.salesQty} шт.` : 'итоги не получены',
      modifier: 'ok',
    },
    {
      key: 'returns',
      label: 'Возвраты',
      value: totals ? safeFormatRub(totals.returnsKopecks) : '—',
      note: totals ? (totals.returnsQty > 0 ? `по дате возврата · ${totals.returnsQty} шт.` : 'возвратов не было') : 'итоги не получены',
      modifier: 'warning',
    },
    {
      key: 'net',
      label: 'Итог',
      value: totals ? safeFormatRub(totals.netKopecks) : '—',
      note: 'продажи − возвраты',
    },
    {
      key: 'qty',
      label: 'Количество',
      value: totals ? `${totals.salesQty} / ${totals.returnsQty} шт.` : '—',
      note: 'продано / возвращено',
    },
  ]

  return (
    <div className="rep2-board" role="group" aria-label="Итоги продаж за период">
      {cells.map((cell) => (
        <div
          key={cell.key}
          className={`rep2-board__cell${cell.modifier ? ` rep2-board__cell--${cell.modifier}` : ''}`}
        >
          <span className="rep2-board__label">{cell.label}</span>
          <span className={`rep2-board__value${cell.key === 'qty' ? '' : ' rep2-board__value--money'}`}>
            {cell.value}
          </span>
          <span className="rep2-board__note">{cell.note}</span>
        </div>
      ))}
    </div>
  )
}

function SalesRegister({ report }: { report: SalesReportDto }) {
  const maxNet = report.rows.reduce((max, row) => (row.netKopecks > max ? row.netKopecks : max), 0)

  return (
    <div className="rep2-tablewrap">
      <table className="rep2-table rep2-table--sales">
        <caption className="rep2-sr-only">
          {`Продажи за период ${formatReportDate(report.from)} — ${formatReportDate(report.to)} в группировке «${SALES_GROUP_BY_LABELS[report.groupBy]}»: группа, продано штук, продажи, возвраты и итог`}
        </caption>
        <thead>
          <tr>
            <th scope="col">Группа</th>
            <th scope="col" className="is-num">
              Продано, шт
            </th>
            <th scope="col" className="is-num">
              Продажи, ₽
            </th>
            <th scope="col" className="is-num">
              Возвраты, шт
            </th>
            <th scope="col" className="is-num">
              Возвраты, ₽
            </th>
            <th scope="col" className="is-num">
              Итог, ₽
            </th>
          </tr>
        </thead>
        <tbody>
          {report.rows.map((row) => {
            const share =
              maxNet > 0 && row.netKopecks > 0 ? Math.max(1, Math.round((row.netKopecks / maxNet) * 100)) : 0
            return (
              <tr key={row.key}>
                <th scope="row" className={report.groupBy === 'day' ? 'rep2-mono' : undefined}>
                  {row.label}
                </th>
                <td className="is-num" data-label="Продано, шт">
                  {row.salesQty}
                </td>
                <td className="is-num" data-label="Продажи, ₽">
                  {safeFormatRub(row.salesKopecks)}
                </td>
                <td className="is-num" data-label="Возвраты, шт">
                  {row.returnsQty}
                </td>
                <td className="is-num" data-label="Возвраты, ₽">
                  {safeFormatRub(row.returnsKopecks)}
                </td>
                <td className="is-num is-strong" data-label="Итог, ₽">
                  <span className={row.netKopecks < 0 ? 'rep2-num rep2-num--neg' : 'rep2-num'}>
                    {safeFormatRub(row.netKopecks)}
                  </span>
                  {share > 0 ? (
                    <span className="rep2-mini" aria-hidden="true">
                      <span className="rep2-mini__fill" style={{ width: `${share}%` }} />
                    </span>
                  ) : null}
                </td>
              </tr>
            )
          })}
        </tbody>
        {report.totals ? (
          <tfoot>
            <tr>
              <th scope="row">Итого</th>
              <td className="is-num" data-label="Продано, шт">
                {report.totals.salesQty}
              </td>
              <td className="is-num" data-label="Продажи, ₽">
                {safeFormatRub(report.totals.salesKopecks)}
              </td>
              <td className="is-num" data-label="Возвраты, шт">
                {report.totals.returnsQty}
              </td>
              <td className="is-num" data-label="Возвраты, ₽">
                {safeFormatRub(report.totals.returnsKopecks)}
              </td>
              <td className="is-num" data-label="Итог, ₽">
                {safeFormatRub(report.totals.netKopecks)}
              </td>
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  )
}

export interface SalesReportPanelProps {
  report: SalesReportDto | undefined
  isPending: boolean
  error: unknown
  groupBy: SalesGroupBy
  periodError: string | null
  exporting: boolean
  exportError: string | null
  exportNotice: string | null
  onChangeGroupBy: (groupBy: SalesGroupBy) => void
  onExport: () => void
  onRetry: () => void
  /** Фоновое обновление уже показанных данных (refetch, не первый loading). */
  isFetching?: boolean
}

/** Отчёт «Продажи»: тёмное табло, плотный регистр, честный `truncated`, CSV-выгрузка. */
export function SalesReportPanel({
  report,
  isPending,
  error,
  groupBy,
  periodError,
  exporting,
  exportError,
  exportNotice,
  onChangeGroupBy,
  onExport,
  onRetry,
  isFetching = false,
}: SalesReportPanelProps) {
  const totals = report?.totals

  return (
    <div className="rep2-panel rep2-panel--sales">
      <section className="rep2-sheet" aria-labelledby="rep2-sales-title">
        <header className="rep2-sheet__head">
          <div className="rep2-sheet__heading">
            <h2 className="rep2-sheet__title" id="rep2-sales-title">
              Продажи за период
            </h2>
            <p className="rep2-sheet__lead">
              Продажи считаются по дате выдачи, возвраты покупателя — по дате возврата. Текущий статус заказа не
              переносит продажу.
            </p>
          </div>
          <div className="rep2-toolbar">
            <div className="rep2-field">
              <label className="rep2-field__label" htmlFor="sales-group-by">
                Группировка
              </label>
              <span className="rep2-select">
                <select
                  id="sales-group-by"
                  className="rep2-select__input"
                  value={groupBy}
                  onChange={(event) => {
                    const next = event.target.value
                    if ((SALES_GROUP_BY as readonly string[]).includes(next)) {
                      onChangeGroupBy(next as SalesGroupBy)
                    }
                  }}
                >
                  {SALES_GROUP_BY.map((value) => (
                    <option key={value} value={value}>
                      {SALES_GROUP_BY_LABELS[value]}
                    </option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="rep2-select__icon" />
              </span>
            </div>
            <button
              type="button"
              className="rep2-btn rep2-btn--primary"
              onClick={onExport}
              disabled={exporting || Boolean(periodError)}
              aria-busy={exporting || undefined}
            >
              {exporting ? (
                <Loader2 aria-hidden="true" className="rep2-spin" />
              ) : (
                <Download aria-hidden="true" />
              )}
              {exporting ? 'Готовим CSV' : 'Скачать CSV'}
            </button>
          </div>
        </header>

        {exportNotice ? <ReportsV2Notice tone="ok">{exportNotice}</ReportsV2Notice> : null}
        {exportError ? (
          <ReportsV2State kind="error" title="CSV не выгружен" description={exportError} />
        ) : null}

        {isPending ? (
          <ReportsV2State
            kind="loading"
            title="Считаем продажи…"
            description="Запрашиваем фактические выдачи и возвраты покупателей за выбранный период."
          />
        ) : error ? (
          <ReportsV2State
            kind="error"
            title="Отчёт продаж не загружен"
            description={describeReportsError(error)}
            actions={<RetryButton onRetry={onRetry} />}
          />
        ) : !report ? (
          <ReportsV2State
            kind="empty"
            title="Нет данных отчёта"
            description="Сервер не вернул отчёт за период."
          />
        ) : (
          <div className="rep2-sheet__body">
            {isFetching && !isPending ? (
              <p role="status" className="rep2-fetching">
                Обновляем данные отчёта…
              </p>
            ) : null}

            {report.truncated ? (
              <ReportsV2State kind="warning" title="Отчёт усечён" description={TRUNCATED_WARNING} />
            ) : null}

            <SalesBoard totals={totals} />

            <p className="rep2-reportmeta">
              <span className="rep2-mono">{`${formatReportDate(report.from)} — ${formatReportDate(report.to)}`}</span>
              <span className="rep2-reportmeta__dot" aria-hidden="true">
                ·
              </span>
              <span>{`Заказов в периоде: ${report.ordersCount}`}</span>
              <span className="rep2-reportmeta__dot" aria-hidden="true">
                ·
              </span>
              <span>{`Групп: ${report.rows.length} · ${SALES_GROUP_BY_LABELS[report.groupBy]}`}</span>
            </p>

            {isEmptySalesReport(report) ? (
              <ReportsV2State
                kind="empty"
                title="Продаж за период нет"
                description="Выдач и возвратов покупателей в этом периоде нет. Ноль — это реальный ноль, а не отсутствие данных."
              />
            ) : (
              <>
                <SalesRegister report={report} />
                <p className="rep2-note">
                  Продажи — по дате выдачи, возвраты — по дате возврата. Полоса под итогом группы показывает её долю от
                  максимального итога в выборке; это не тренд и не прогноз.
                </p>
              </>
            )}
          </div>
        )}
      </section>
    </div>
  )
}

// ── прибыль (только владелец) ────────────────────────────────────────────────

function ProfitBoard({ report }: { report: ProfitReportDto }) {
  const cards = profitMetricCards(report)

  return (
    <div className="rep2-board rep2-board--profit" role="group" aria-label="Показатели прибыли за период">
      {cards.map((card) => (
        <div key={card.key} className={`rep2-board__cell rep2-board__cell--${card.tone}`}>
          <span className="rep2-board__label">{card.label}</span>
          <span className="rep2-board__value rep2-board__value--money">
            {card.kopecks !== undefined ? safeFormatRub(card.kopecks) : (card.text ?? '—')}
          </span>
          <span className="rep2-board__hint">{card.hint}</span>
        </div>
      ))}
    </div>
  )
}

/** ДДС — отдельный блок: не прибыль и не выручка, а движение денег по журналу. */
function ProfitCashFlow({ report }: { report: ProfitReportDto }) {
  return (
    <section className="rep2-cash" aria-labelledby="rep2-cash-title">
      <div className="rep2-cash__head">
        <h3 className="rep2-cash__title" id="rep2-cash-title">
          Движение денег
        </h3>
        <span className="rep2-cash__tag">это не прибыль</span>
      </div>
      <p className="rep2-cash__lead">
        Поступления, расходы и возвраты денег по журналу за тот же период. ДДС не смешивается с выручкой и маржой.
      </p>
      <div className="rep2-cash__grid" role="group" aria-label="Движение денег за период">
        <div className="rep2-cash__cell">
          <span className="rep2-cash__label">Поступления</span>
          <span className="rep2-cash__value">{safeFormatRub(report.cashFlow.incomeKopecks)}</span>
        </div>
        <div className="rep2-cash__cell">
          <span className="rep2-cash__label">Расходы</span>
          <span className="rep2-cash__value">{safeFormatRub(report.cashFlow.expenseKopecks)}</span>
        </div>
        <div className="rep2-cash__cell">
          <span className="rep2-cash__label">Возвраты денег</span>
          <span className="rep2-cash__value">{safeFormatRub(report.cashFlow.refundKopecks)}</span>
        </div>
        <div className="rep2-cash__cell rep2-cash__cell--total">
          <span className="rep2-cash__label">Чистый ДДС</span>
          <span className="rep2-cash__value">{safeFormatRub(report.cashFlow.netKopecks)}</span>
        </div>
      </div>
    </section>
  )
}

function ProfitDaysTable({ report }: { report: ProfitReportDto }) {
  const maxAbsCash = report.byDay.reduce((max, day) => Math.max(max, Math.abs(day.netCashKopecks)), 0)

  return (
    <div className="rep2-tablewrap">
      <table className="rep2-table rep2-table--profit-days">
        <caption className="rep2-sr-only">
          Прибыль по дням: продажи, возвраты, итог, себестоимость, маржа и чистый ДДС
        </caption>
        <thead>
          <tr>
            <th scope="col">Дата</th>
            <th scope="col" className="is-num">
              Продажи, ₽
            </th>
            <th scope="col" className="is-num">
              Возвраты, ₽
            </th>
            <th scope="col" className="is-num">
              Итог, ₽
            </th>
            <th scope="col" className="is-num">
              Себестоимость, ₽
            </th>
            <th scope="col" className="is-num">
              Маржа, ₽
            </th>
            <th scope="col" className="is-num">
              Чистый ДДС, ₽
            </th>
          </tr>
        </thead>
        <tbody>
          {report.byDay.map((day) => {
            const share =
              maxAbsCash > 0 && day.netCashKopecks !== 0
                ? Math.max(1, Math.round((Math.abs(day.netCashKopecks) / maxAbsCash) * 100))
                : 0
            return (
              <tr key={day.date}>
                <th scope="row">
                  <span className="rep2-mono">{formatReportDate(day.date)}</span>
                </th>
                <td className="is-num" data-label="Продажи, ₽">
                  {safeFormatRub(day.salesKopecks)}
                </td>
                <td className="is-num" data-label="Возвраты, ₽">
                  {safeFormatRub(day.returnsKopecks)}
                </td>
                <td className="is-num" data-label="Итог, ₽">
                  {safeFormatRub(day.revenueKopecks)}
                </td>
                <td className="is-num" data-label="Себестоимость, ₽">
                  {safeFormatRub(day.costKopecks)}
                </td>
                <td className="is-num" data-label="Маржа, ₽">
                  {safeFormatRub(day.grossMarginKopecks)}
                </td>
                <td className="is-num" data-label="Чистый ДДС, ₽">
                  <span className={day.netCashKopecks < 0 ? 'rep2-num rep2-num--neg' : 'rep2-num'}>
                    {safeFormatRub(day.netCashKopecks)}
                  </span>
                  {share > 0 ? (
                    <span className="rep2-mini" aria-hidden="true">
                      <span
                        className={
                          day.netCashKopecks < 0
                            ? 'rep2-mini__fill rep2-mini__fill--neg'
                            : 'rep2-mini__fill'
                        }
                        style={{ width: `${share}%` }}
                      />
                    </span>
                  ) : null}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export interface ProfitReportPanelProps {
  report: ProfitReportDto | undefined
  isPending: boolean
  error: unknown
  onRetry: () => void
  /** Фоновое обновление уже показанных данных (refetch, не первый loading). */
  isFetching?: boolean
}

/**
 * Отчёт «Прибыль» (только владелец). Продажи и возвраты — отдельно,
 * «Итог после возвратов» — управленческая выручка; ДДС показан отдельным
 * блоком и не выдаётся за прибыль. Возврат по прошлым периодам — своей строкой,
 * `partial` и `notes` не скрываются.
 */
export function ProfitReportPanel({ report, isPending, error, onRetry, isFetching = false }: ProfitReportPanelProps) {
  if (isPending) {
    return (
      <div className="rep2-panel rep2-panel--profit">
        <ReportsV2State
          kind="loading"
          title="Считаем прибыль…"
          description="Только реальные данные: выдачи, возвраты, себестоимость и ДДС."
        />
      </div>
    )
  }
  if (error) {
    return (
      <div className="rep2-panel rep2-panel--profit">
        <ReportsV2State
          kind="error"
          title="Отчёт прибыли не загружен"
          description={describeReportsError(error)}
          actions={<RetryButton onRetry={onRetry} />}
        />
      </div>
    )
  }
  if (!report) {
    return (
      <div className="rep2-panel rep2-panel--profit">
        <ReportsV2State
          kind="empty"
          title="Нет данных отчёта"
          description="Сервер не вернул отчёт прибыли за период."
        />
      </div>
    )
  }

  const partialWarning = profitPartialWarning(report)
  const previousPeriods = previousPeriodsReturnLine(report)
  const empty = isEmptyProfitReport(report)

  return (
    <div className="rep2-panel rep2-panel--profit">
      <section className="rep2-sheet" aria-labelledby="rep2-profit-title">
        <header className="rep2-sheet__head">
          <div className="rep2-sheet__heading">
            <h2 className="rep2-sheet__title" id="rep2-profit-title">
              Прибыль после возвратов
            </h2>
            <p className="rep2-sheet__lead">
              Продажи — по дате выдачи, возвраты — по дате возврата. Итог, себестоимость и маржа уже учитывают возвраты;
              движение денег показано отдельно.
            </p>
          </div>
          <span className="rep2-chip rep2-chip--owner">
            <span className="rep2-mono">{`${formatReportDate(report.from)} — ${formatReportDate(report.to)}`}</span>
            <span aria-hidden="true">·</span>
            <span>только владелец</span>
          </span>
        </header>

        <div className="rep2-sheet__body">
          {isFetching && !isPending ? (
            <p role="status" className="rep2-fetching">
              Обновляем данные отчёта…
            </p>
          ) : null}

          {partialWarning ? (
            <ReportsV2State kind="warning" title="Себестоимость неполная" description={partialWarning} />
          ) : null}

          {empty ? (
            <ReportsV2State
              kind="empty"
              title="Данных за период нет"
              description="Выдач и финансовых операций в периоде нет. Пустой отчёт не заменяется «нулевой прибылью» с подсказками."
            />
          ) : (
            <>
              <ProfitBoard report={report} />

              {previousPeriods ? (
                <p className="rep2-alert">
                  <TriangleAlert aria-hidden="true" />
                  <span className="rep2-alert__label">{`${previousPeriods.label}:`}</span>
                  <span className="rep2-alert__value">{safeFormatRub(previousPeriods.kopecks)}</span>
                  <span className="rep2-alert__note">
                    Эти возвраты уже учтены в итоге периода; продажи прошлых периодов не пересчитываются.
                  </span>
                </p>
              ) : null}

              <ProfitCashFlow report={report} />
            </>
          )}

          {report.notes.length > 0 ? (
            <ul className="rep2-notes" aria-label="Примечания к отчёту прибыли">
              {report.notes.map((note) => (
                <li key={note}>
                  <TriangleAlert aria-hidden="true" />
                  <span>{note}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </section>

      <section className="rep2-sheet" aria-labelledby="rep2-profit-days-title">
        <header className="rep2-sheet__head">
          <div className="rep2-sheet__heading">
            <h2 className="rep2-sheet__title" id="rep2-profit-days-title">
              По дням
            </h2>
            <p className="rep2-sheet__lead">
              Продажи, возвраты и итог по дням; себестоимость, маржа и чистый ДДС — рядом.
            </p>
          </div>
        </header>
        {report.byDay.length === 0 ? (
          <p className="rep2-quiet">По дням данных нет.</p>
        ) : (
          <>
            <ProfitDaysTable report={report} />
            <p className="rep2-note rep2-note--spaced">
              Полоса под чистым ДДС дня показывает модуль значения относительно максимума в выборке; это не тренд и не
              прогноз.
            </p>
          </>
        )}
      </section>

      <p className="rep2-footnote">
        Отчёт прибыли доступен только владельцу. Аванс не создаёт выручку, а возврат денег не уменьшает прибыль второй
        раз.
      </p>
    </div>
  )
}

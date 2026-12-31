import { Button } from '@autopartsdemo/ui'
import { Link } from '@tanstack/react-router'
import { ArrowRight, Plus, RotateCcw, Undo2 } from 'lucide-react'

import type { FinanceEntryDto, FinancialKind } from '../../lib/finance-api'
import {
  accountLabel,
  entryDisplayAmount,
  entryKindLabel,
  entrySourceLabel,
  type JournalFilters,
} from '../../lib/finance-model'
import { JOURNAL_KIND_OPTIONS } from './FinanceDialogs'
import { FinanceV2State, formatDisplayDate, formatSignedRub } from './FinanceV2Layout'

const KIND_CHIP_CLASS: Record<FinanceEntryDto['kind'], string> = {
  income: 'fv2-chip--income',
  expense: 'fv2-chip--expense',
  refund: 'fv2-chip--refund',
  reversal: 'fv2-chip--reversal',
}

function KindChip({ kind }: { kind: FinanceEntryDto['kind'] }) {
  return <span className={`fv2-chip ${KIND_CHIP_CLASS[kind]}`}>{entryKindLabel(kind)}</span>
}

function Amount({ amount, className = '' }: { amount: number; className?: string }) {
  const tone = amount > 0 ? 'pos' : amount < 0 ? 'neg' : 'zero'
  return (
    <span className={`fv2-amount fv2-amount--${tone}${className ? ` ${className}` : ''}`}>{formatSignedRub(amount)}</span>
  )
}

/** Основание записи: источник + ссылки/идентификаторы, как в исходном журнале. */
function EntrySource({ entry }: { entry: FinanceEntryDto }) {
  const hasLinks = Boolean(entry.orderId || entry.paymentId || entry.refundId || entry.reversalOfId)
  return (
    <>
      <span className="fv2-op__source">{entrySourceLabel(entry)}</span>
      {hasLinks ? (
        <span className="fv2-op__links">
          {entry.orderId ? (
            <Link to="/orders/$orderId" params={{ orderId: entry.orderId }} className="fv2-link">
              заказ
              <ArrowRight aria-hidden="true" className="fv2-icon-xs" />
            </Link>
          ) : null}
          {entry.paymentId ? <span className="fv2-mono">платёж {entry.paymentId.slice(0, 8)}</span> : null}
          {entry.refundId ? <span className="fv2-mono">возврат {entry.refundId.slice(0, 8)}</span> : null}
          {entry.reversalOfId ? <span className="fv2-chip fv2-chip--neutral">сторно записи</span> : null}
        </span>
      ) : null}
    </>
  )
}

export type ReverseActionState = 'available' | 'reversed' | 'unavailable'

/**
 * id исходных записей, по которым в загруженном журнале уже есть сторно.
 * У исходной записи `reversalOfId` всегда null, поэтому признак берём с обратной записи.
 */
export function reversedOriginalIds(entries: readonly FinanceEntryDto[]): ReadonlySet<string> {
  const reversed = new Set<string>()
  for (const entry of entries) {
    if (entry.kind === 'reversal' && entry.reversalOfId !== null) {
      reversed.add(entry.reversalOfId)
    }
  }
  return reversed
}

/**
 * Доступность сторно: сервер не отдаёт признак «уже сторнирована» на исходной
 * записи, поэтому проверяем наличие reversal-записи с reversalOfId === entry.id
 * среди загруженных записей. Повторное сторно сервер отклонит 409.
 */
export function reverseActionState(
  entry: FinanceEntryDto,
  reversedIds: ReadonlySet<string>,
  canEdit: boolean,
): ReverseActionState {
  if (!canEdit || entry.kind === 'reversal' || entry.reversalOfId !== null) {
    return 'unavailable'
  }
  return reversedIds.has(entry.id) ? 'reversed' : 'available'
}

const REVERSED_HINT = 'Сторно уже создано — повторное сторно недоступно'

function JournalSkeleton() {
  return (
    <>
      <p className="fv2-sr-only" role="status">
        Загружаем журнал операций…
      </p>
      <div className="fv2-skel-list" aria-hidden="true">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="fv2-skel-row">
            <span className="fv2-skeleton fv2-skeleton--w-28" />
            <span className="fv2-skeleton fv2-skeleton--w-44" />
            <span className="fv2-skeleton fv2-skeleton--w-24 fv2-skel-row__right" />
          </div>
        ))}
      </div>
    </>
  )
}

export interface FinanceV2JournalProps {
  entries: readonly FinanceEntryDto[]
  filters: JournalFilters
  isPending: boolean
  isFetching: boolean
  error: unknown
  canEdit: boolean
  onChangeFilters: (filters: JournalFilters) => void
  onReverse: (entry: FinanceEntryDto) => void
  onRetry: () => void
  onManualEntry: () => void
  /** Лимит выборки журнала в queries.ts (100): честно сообщаем, если он достигнут. */
  limit?: number
}

/**
 * Журнал операций v2: плотная таблица-регистр на desktop и карточки на узких
 * экранах. Данные, фильтры, права и сторно — без изменений относительно
 * JournalPanel; меняется только презентация.
 */
export function FinanceV2Journal({
  entries,
  filters,
  isPending,
  isFetching,
  error,
  canEdit,
  onChangeFilters,
  onReverse,
  onRetry,
  onManualEntry,
  limit = 100,
}: FinanceV2JournalProps) {
  const hasFilters = Boolean(filters.from || filters.to || filters.kind)
  const resetFilters = () => onChangeFilters({})
  const reversedIds = reversedOriginalIds(entries)
  const emptyActions =
    hasFilters || canEdit ? (
      <>
        {hasFilters ? (
          <Button variant="secondary" size="sm" onClick={resetFilters}>
            <RotateCcw aria-hidden="true" />
            Сбросить фильтры
          </Button>
        ) : null}
        {canEdit ? (
          <Button size="sm" onClick={onManualEntry}>
            <Plus aria-hidden="true" />
            Ручная запись
          </Button>
        ) : null}
      </>
    ) : undefined

  return (
    <section className="fv2-sheet fv2-journal" aria-labelledby="fv2-journal-title">
      <header className="fv2-sheet__head">
        <div className="fv2-sheet__heading">
          <h2 className="fv2-sheet__title" id="fv2-journal-title">
            Журнал операций
          </h2>
          <p className="fv2-sheet__lead">
            Append-only: записи не редактируются и не удаляются, исправление — сторно. Источник записи — заказ, платёж,
            возврат или ручной ввод.
          </p>
        </div>
        <div className="fv2-sheet__meta">
          <span className="fv2-count">{entries.length} записей</span>
          {isFetching && !isPending ? (
            <span role="status" className="fv2-sheet__fetching">
              обновляем…
            </span>
          ) : null}
        </div>
      </header>

      <div className="fv2-filters" role="group" aria-label="Фильтры журнала">
        <label className="fv2-field">
          <span className="fv2-field__label">С даты</span>
          <input
            type="date"
            className="fv2-control"
            name="financeFrom"
            value={filters.from ?? ''}
            onChange={(event) => onChangeFilters({ ...filters, from: event.target.value || undefined })}
            aria-label="Начало периода"
          />
        </label>
        <label className="fv2-field">
          <span className="fv2-field__label">По дату</span>
          <input
            type="date"
            className="fv2-control"
            name="financeTo"
            value={filters.to ?? ''}
            onChange={(event) => onChangeFilters({ ...filters, to: event.target.value || undefined })}
            aria-label="Конец периода"
          />
        </label>
        <label className="fv2-field">
          <span className="fv2-field__label">Вид</span>
          <select
            className="fv2-control"
            value={filters.kind ?? ''}
            onChange={(event) =>
              onChangeFilters({
                ...filters,
                kind: event.target.value ? (event.target.value as FinancialKind) : undefined,
              })
            }
            aria-label="Вид записи журнала"
          >
            <option value="">Все виды</option>
            {JOURNAL_KIND_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {hasFilters ? (
          <Button variant="ghost" size="sm" className="fv2-filters__reset" onClick={resetFilters} aria-label="Сбросить фильтры журнала">
            <RotateCcw aria-hidden="true" />
            Сбросить фильтры
          </Button>
        ) : null}
      </div>

      {isPending ? (
        <JournalSkeleton />
      ) : error ? (
        <FinanceV2State
          kind="error"
          title="Не удалось загрузить журнал"
          description="Проверьте соединение с сервером и повторите попытку."
          actions={
            <Button variant="secondary" size="sm" onClick={onRetry}>
              Повторить
            </Button>
          }
        />
      ) : entries.length === 0 ? (
        <FinanceV2State
          kind="empty"
          title="Записей нет"
          description={
            canEdit
              ? 'За выбранный период финансовых операций нет. Измените фильтры или добавьте ручную запись.'
              : 'За выбранный период финансовых операций нет. Измените фильтры или период — добавлять записи может сотрудник с доступом к финансам.'
          }
          actions={emptyActions}
        />
      ) : (
        <>
          <div className="fv2-tablewrap fv2-ops-desktop">
            <table className="fv2-table" aria-label="Финансовый журнал">
              <caption className="fv2-sr-only">
                Финансовый журнал: дата, вид, категория, счёт, основание, автор, комментарий, сумма и действие
              </caption>
              <colgroup>
                <col className="fv2-col-date" />
                <col className="fv2-col-kind" />
                <col className="fv2-col-cat" />
                <col className="fv2-col-account" />
                <col className="fv2-col-source" />
                <col className="fv2-col-author" />
                <col className="fv2-col-comment" />
                <col className="fv2-col-amount" />
                <col className="fv2-col-action" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Дата</th>
                  <th scope="col">Вид</th>
                  <th scope="col">Категория</th>
                  <th scope="col">Счёт</th>
                  <th scope="col">Основание</th>
                  <th scope="col">Автор</th>
                  <th scope="col">Комментарий</th>
                  <th scope="col" className="is-num">
                    Сумма
                  </th>
                  <th scope="col" className="is-actions">
                    Действие
                  </th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const amount = entryDisplayAmount(entry)
                  const reverseState = reverseActionState(entry, reversedIds, canEdit)
                  return (
                    <tr key={entry.id}>
                      <td className="fv2-td-date">
                        <time dateTime={entry.occurredAt}>{formatDisplayDate(entry.occurredAt)}</time>
                      </td>
                      <td>
                        <KindChip kind={entry.kind} />
                      </td>
                      <td>
                        {entry.categoryName ? (
                          <span className="fv2-chip fv2-chip--cat">{entry.categoryName}</span>
                        ) : (
                          <span className="fv2-muted">Без категории</span>
                        )}
                      </td>
                      <td className="fv2-td-nowrap">{accountLabel(entry.account)}</td>
                      <td>
                        <EntrySource entry={entry} />
                      </td>
                      <td className="fv2-td-author">{entry.createdByName ?? '—'}</td>
                      <td className="fv2-td-comment">{entry.comment ?? '—'}</td>
                      <td className="is-num is-amount">
                        <Amount amount={amount} />
                      </td>
                      <td className="is-actions">
                        {reverseState === 'available' ? (
                          <Button variant="ghost" size="sm" onClick={() => onReverse(entry)}>
                            <Undo2 aria-hidden="true" />
                            Сторно
                          </Button>
                        ) : reverseState === 'reversed' ? (
                          <span className="fv2-muted" title={REVERSED_HINT}>
                            сторнирована
                          </span>
                        ) : (
                          <span className="fv2-muted" aria-hidden="true">
                            —
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <ul className="fv2-ops-mobile" aria-label="Финансовый журнал">
            {entries.map((entry) => {
              const amount = entryDisplayAmount(entry)
              const reverseState = reverseActionState(entry, reversedIds, canEdit)
              return (
                <li key={entry.id}>
                  <article className="fv2-op-card">
                    <div className="fv2-op-card__head">
                      <div className="fv2-op-card__titlewrap">
                        <p className="fv2-op-card__title">
                          <time className="fv2-op-card__date" dateTime={entry.occurredAt}>
                            {formatDisplayDate(entry.occurredAt)}
                          </time>
                          <KindChip kind={entry.kind} />
                        </p>
                        <p className="fv2-op-card__sub">
                          <span className="fv2-chip fv2-chip--cat">{entry.categoryName ?? 'Без категории'}</span>
                          <span>{accountLabel(entry.account)}</span>
                        </p>
                      </div>
                      <Amount amount={amount} className="fv2-op-card__sum" />
                    </div>
                    <dl className="fv2-op-card__grid">
                      <dt>Основание</dt>
                      <dd>
                        <EntrySource entry={entry} />
                      </dd>
                      <dt>Автор</dt>
                      <dd>{entry.createdByName ?? '—'}</dd>
                      <dt>Комментарий</dt>
                      <dd>{entry.comment ?? '—'}</dd>
                    </dl>
                    {reverseState === 'available' ? (
                      <div className="fv2-op-card__actions">
                        <Button variant="secondary" size="sm" onClick={() => onReverse(entry)}>
                          <Undo2 aria-hidden="true" />
                          Сторно
                        </Button>
                      </div>
                    ) : reverseState === 'reversed' ? (
                      <div className="fv2-op-card__actions">
                        <span className="fv2-muted" title={REVERSED_HINT}>
                          сторнирована: повторное сторно недоступно
                        </span>
                      </div>
                    ) : null}
                  </article>
                </li>
              )
            })}
          </ul>

          {entries.length >= limit ? (
            <p className="fv2-journal__limit">
              Показаны первые {limit} записей — сузьте период или вид, чтобы увидеть остальные.
            </p>
          ) : null}
        </>
      )}
    </section>
  )
}

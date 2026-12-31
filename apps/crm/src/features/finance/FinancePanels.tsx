import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, Status } from '@autopartsdemo/ui'
import { ArrowRight, RotateCcw, Undo2 } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'

import type { FinanceCategoryDto, FinanceEntryDto, FinanceSummaryDto } from '../../lib/finance-api'
import { ACCOUNT_LABELS, type Account, type FinancialKind } from '../../lib/finance-api'
import {
  ENTRY_KIND_META,
  accountLabel,
  entryDisplayAmount,
  entryKindLabel,
  entrySourceLabel,
  type JournalFilters,
} from '../../lib/finance-model'
import { safeFormatRub } from '../../lib/money'
import { JOURNAL_KIND_OPTIONS } from './FinanceDialogs'

const selectClass =
  'h-11 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-text ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg'

function signedMoney(kopecks: number): string {
  return kopecks > 0 ? `+${safeFormatRub(kopecks)}` : kopecks < 0 ? `−${safeFormatRub(Math.abs(kopecks))}` : safeFormatRub(0)
}

// ── итоги ──────────────────────────────────────────────────────────────────

export function FinanceSummaryCards({
  summary,
  isPending,
  error,
  onRetry,
}: {
  summary: FinanceSummaryDto | undefined
  isPending: boolean
  error: unknown
  onRetry: () => void
}) {
  if (error) {
    return (
      <Status
        kind="error"
        compact
        title="Не удалось загрузить итоги"
        description="Журнал доступен, но сводные суммы не получены. Проверьте соединение и повторите."
        actions={
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Повторить
          </Button>
        }
      />
    )
  }

  const metric = (label: string, value: number | undefined, className: string) => (
    <div className="rounded-md border border-border bg-surface px-3 py-2.5">
      <p className="text-[11px] uppercase tracking-wide text-muted">{label}</p>
      <p className={className}>
        {isPending || value === undefined ? '…' : safeFormatRub(value)}
      </p>
    </div>
  )

  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {metric('Доходы', summary?.incomeKopecks, 'text-base font-semibold tabular-nums text-success')}
      {metric('Расходы', summary?.expenseKopecks, 'text-base font-semibold tabular-nums text-warning')}
      {metric('Возвраты', summary?.refundsKopecks, 'text-base font-semibold tabular-nums text-danger')}
      <div className="rounded-md border border-accent/30 bg-accent-soft/40 px-3 py-2.5">
        <p className="text-[11px] uppercase tracking-wide text-muted">Итог (доходы − расходы − возвраты)</p>
        <p className="text-base font-semibold tabular-nums text-text">
          {isPending || summary === undefined ? '…' : signedMoney(summary.netKopecks)}
        </p>
      </div>
    </div>
  )
}

// ── журнал ─────────────────────────────────────────────────────────────────

export interface JournalPanelProps {
  entries: readonly FinanceEntryDto[]
  filters: JournalFilters
  isPending: boolean
  isFetching: boolean
  error: unknown
  canEdit: boolean
  onChangeFilters: (filters: JournalFilters) => void
  onReverse: (entry: FinanceEntryDto) => void
  onRetry: () => void
}

export function JournalPanel({
  entries,
  filters,
  isPending,
  isFetching,
  error,
  canEdit,
  onChangeFilters,
  onReverse,
  onRetry,
}: JournalPanelProps) {
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle as="h2">Журнал операций</CardTitle>
          <Badge tone="neutral" dot>
            {entries.length} записей
          </Badge>
        </div>
        <p className="text-sm text-muted">
          Append-only: записи не редактируются и не удаляются, исправление — сторно. Источник записи — заказ, платёж,
          возврат или ручной ввод.
        </p>
      </CardHeader>

      <CardContent>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            С даты
            <Input
              type="date"
              name="financeFrom"
              value={filters.from ?? ''}
              onChange={(event) => onChangeFilters({ ...filters, from: event.target.value || undefined })}
              aria-label="Начало периода"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            По дату
            <Input
              type="date"
              name="financeTo"
              value={filters.to ?? ''}
              onChange={(event) => onChangeFilters({ ...filters, to: event.target.value || undefined })}
              aria-label="Конец периода"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Вид
            <select
              className={selectClass}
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
        </div>

        {filters.from || filters.to || filters.kind ? (
          <div className="mt-2 flex justify-end">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onChangeFilters({})}
              aria-label="Сбросить фильтры журнала"
            >
              <RotateCcw aria-hidden="true" />
              Сбросить фильтры
            </Button>
          </div>
        ) : null}

        <div className="mt-3">
          {isPending ? (
            <ul className="flex flex-col gap-2" aria-hidden="true">
              {[0, 1, 2].map((index) => (
                <li key={index} className="animate-pulse rounded-md border border-border bg-surface p-3">
                  <div className="h-4 w-32 rounded bg-surface-2" />
                  <div className="mt-2 h-3 w-56 rounded bg-surface-2" />
                </li>
              ))}
            </ul>
          ) : error ? (
            <Status
              kind="error"
              compact
              title="Не удалось загрузить журнал"
              description="Проверьте соединение с сервером и повторите попытку."
              actions={
                <Button variant="secondary" size="sm" onClick={onRetry}>
                  Повторить
                </Button>
              }
            />
          ) : entries.length === 0 ? (
            <Status
              kind="empty"
              compact
              title="Записей нет"
              description={
                canEdit
                  ? 'За выбранный период финансовых операций нет. Измените фильтры или добавьте ручную запись.'
                  : 'За выбранный период финансовых операций нет. Измените фильтры или период — добавлять записи может сотрудник с доступом к финансам.'
              }
            />
          ) : (
            <ul className="flex flex-col gap-2" aria-label="Финансовый журнал">
              {entries.map((entry) => {
                const meta = ENTRY_KIND_META[entry.kind]
                const amount = entryDisplayAmount(entry)
                const showReverse = canEdit && entry.kind !== 'reversal' && entry.reversalOfId === null
                return (
                  <li key={entry.id} className="rounded-md border border-border bg-surface p-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={meta.tone} dot>
                            {entryKindLabel(entry.kind)}
                          </Badge>
                          <span className="text-sm font-medium text-text">{entry.categoryName ?? 'Без категории'}</span>
                          <span className="text-xs text-muted">{entry.occurredAt}</span>
                          {entry.reversalOfId ? <Badge tone="outline">сторно записи</Badge> : null}
                        </div>
                        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
                          <span>счёт: {accountLabel(entry.account)}</span>
                          <span>источник: {entrySourceLabel(entry)}</span>
                          {entry.createdByName ? <span>автор: {entry.createdByName}</span> : null}
                        </p>
                        {entry.comment ? <p className="mt-1 text-xs leading-relaxed text-muted">{entry.comment}</p> : null}
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          {entry.orderId ? (
                            <Link
                              to="/orders/$orderId"
                              params={{ orderId: entry.orderId }}
                              className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
                            >
                              заказ <ArrowRight aria-hidden="true" className="size-3" />
                            </Link>
                          ) : null}
                          {entry.paymentId ? <span className="font-mono text-[11px] text-muted">платёж {entry.paymentId.slice(0, 8)}</span> : null}
                          {entry.refundId ? <span className="font-mono text-[11px] text-muted">возврат {entry.refundId.slice(0, 8)}</span> : null}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1.5">
                        <span
                          className={
                            'text-base font-semibold tabular-nums ' +
                            (amount > 0 ? 'text-success' : amount < 0 ? 'text-text' : 'text-muted')
                          }
                        >
                          {signedMoney(amount)}
                        </span>
                        {showReverse ? (
                          <Button variant="ghost" size="sm" onClick={() => onReverse(entry)}>
                            <Undo2 aria-hidden="true" />
                            Сторно
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          {isFetching && !isPending ? <p className="mt-2 text-right text-xs text-muted">обновляем…</p> : null}
        </div>
      </CardContent>
    </Card>
  )
}

// ── категории ──────────────────────────────────────────────────────────────

export interface CategoryManagerProps {
  categories: readonly FinanceCategoryDto[]
  isPending: boolean
  error: unknown
  canEdit: boolean
  mutating: boolean
  mutationError: string | null
  onCreate: (input: { kind: 'income' | 'expense'; name: string }) => Promise<boolean>
  onToggle: (category: FinanceCategoryDto) => void
  onRetry: () => void
}

export function CategoryManager({
  categories,
  isPending,
  error,
  canEdit,
  mutating,
  mutationError,
  onCreate,
  onToggle,
  onRetry,
}: CategoryManagerProps) {
  const [kind, setKind] = useState<'income' | 'expense'>('expense')
  const [name, setName] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)

  async function submit(): Promise<void> {
    const trimmed = name.trim()
    if (trimmed.length < 2) {
      setFieldError('Название категории — минимум 2 символа')
      return
    }
    if (trimmed.length > 200) {
      setFieldError('Название категории — не длиннее 200 символов')
      return
    }
    setFieldError(null)
    // Очищаем поле только после успешного сохранения; при отказе черновик остаётся.
    const saved = await onCreate({ kind, name: trimmed })
    if (saved) setName('')
  }

  const list = (categoryKind: 'income' | 'expense') => categories.filter((category) => category.kind === categoryKind)

  const groups: ReadonlyArray<{ kind: 'expense' | 'income'; label: string }> = [
    { kind: 'expense', label: 'Расходы' },
    { kind: 'income', label: 'Доходы' },
  ]

  return (
    <aside className="fv2-sheet fv2-cats" aria-labelledby="fv2-cats-title">
      <header className="fv2-sheet__head">
        <div className="fv2-sheet__heading">
          <h2 className="fv2-sheet__title" id="fv2-cats-title">
            Категории
          </h2>
          <p className="fv2-sheet__lead">
            Категории нужны для ручных записей и отчётов. Скрытая категория не предлагается в формах.
          </p>
        </div>
      </header>
      <div className="fv2-cats__body">
        {isPending ? (
          <p className="fv2-muted" role="status">
            Загружаем категории…
          </p>
        ) : error ? (
          <div className="fv2-state fv2-state--error" role="alert">
            <p className="fv2-state__title">Категории недоступны</p>
            <p className="fv2-state__text">Не удалось загрузить список категорий.</p>
            <div className="fv2-state__actions">
              <Button variant="secondary" size="sm" onClick={onRetry}>
                Повторить
              </Button>
            </div>
          </div>
        ) : categories.length === 0 ? (
          <p className="fv2-muted">Категорий пока нет — добавьте первую для ручных записей.</p>
        ) : (
          <div className="fv2-cats__groups">
            {groups.map((group) => {
              const items = list(group.kind)
              return (
                <div key={group.kind} className="fv2-cats__group">
                  <h3 className="fv2-cats__group-title">{group.label}</h3>
                  <ul className="fv2-cat-list">
                    {items.length === 0 ? (
                      <li className="fv2-muted text-xs">Нет категорий</li>
                    ) : (
                      items.map((category) => (
                        <li key={category.id} className="fv2-cat-item">
                          <span className={`fv2-cat-item__name${category.active ? '' : ' is-off'}`}>{category.name}</span>
                          <button
                            type="button"
                            disabled={!canEdit || mutating}
                            onClick={() => onToggle(category)}
                            className={`fv2-cat-toggle${category.active ? ' is-active' : ''}`}
                            aria-label={`${category.active ? 'Скрыть' : 'Включить'} категорию ${category.name}`}
                            aria-pressed={category.active}
                          >
                            {category.active ? 'активна' : 'скрыта'}
                          </button>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              )
            })}
          </div>
        )}

        {canEdit ? (
          <div className="fv2-cats__form">
            {mutationError ? (
              <div className="fv2-state fv2-state--error" role="alert">
                <p className="fv2-state__title">Категория не сохранена</p>
                <p className="fv2-state__text">{mutationError}</p>
              </div>
            ) : null}
            <div className="fv2-cats__form-fields">
              <label className="fv2-field">
                <span className="fv2-field__label">Вид новой категории</span>
                <select
                  className="fv2-control"
                  value={kind}
                  onChange={(event) => setKind(event.target.value === 'income' ? 'income' : 'expense')}
                  disabled={mutating}
                  aria-label="Вид новой категории"
                >
                  <option value="expense">Расход</option>
                  <option value="income">Доход</option>
                </select>
              </label>
              <label className="fv2-field">
                <span className="fv2-field__label">Название</span>
                <input
                  type="text"
                  className="fv2-control"
                  name="categoryName"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Название категории"
                  maxLength={200}
                  disabled={mutating}
                  aria-invalid={Boolean(fieldError) || undefined}
                  aria-label="Название новой категории"
                />
              </label>
            </div>
            {fieldError ? (
              <p role="alert" className="fv2-field__error">
                {fieldError}
              </p>
            ) : null}
            <Button size="sm" onClick={() => void submit()} loading={mutating} loadingLabel="Добавляем">
              Добавить
            </Button>
          </div>
        ) : (
          <p className="fv2-muted">Добавлять и скрывать категории может роль с правом finance:write.</p>
        )}
      </div>
    </aside>
  )
}

import { Badge, Button, Input, Status } from '@autopartsdemo/ui'
import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useState } from 'react'

import { safeFormatRub } from '../../lib/money'
import {
  ACCOUNTS,
  ACCOUNT_LABELS,
  FINANCIAL_KINDS,
  type Account,
  type FinanceCategoryDto,
  type FinanceEntryDto,
  type FinancialKind,
} from '../../lib/finance-api'
import {
  ENTRY_KIND_META,
  entryKindLabel,
  summarizeEntries,
  validateManualEntryForm,
} from '../../lib/finance-model'
import { FinanceV2Modal as Modal } from './FinanceV2Dialog'

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

// ── ручная запись ──────────────────────────────────────────────────────────

export interface EntryDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  categories: readonly FinanceCategoryDto[]
  pending: boolean
  error: string | null
  onSubmit: (input: {
    kind: 'income' | 'expense'
    categoryId?: string
    account: Account
    amountKopecks: number
    occurredAt: string
    comment?: string
  }) => void
}

/** Ручная запись журнала: доход или расход. Категория — только своего вида. */
export function EntryDialog({ open, onOpenChange, categories, pending, error, onSubmit }: EntryDialogProps) {
  const [kind, setKind] = useState<'income' | 'expense'>('expense')
  const [categoryId, setCategoryId] = useState('')
  const [account, setAccount] = useState<Account>('cash')
  const [amountInput, setAmountInput] = useState('')
  const [occurredAt, setOccurredAt] = useState(today())
  const [comment, setComment] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (open) {
      setKind('expense')
      setCategoryId('')
      setAccount('cash')
      setAmountInput('')
      setOccurredAt(today())
      setComment('')
      setFieldErrors({})
    }
  }, [open])

  const availableCategories = categories.filter((category) => category.kind === kind && category.active)

  function submit(): void {
    const validation = validateManualEntryForm(
      { kind, categoryId: categoryId || undefined, account, amountInput, occurredAt, comment },
      categories,
    )
    if (!validation.ok || !validation.values) {
      setFieldErrors(validation.errors)
      return
    }
    setFieldErrors({})
    onSubmit(validation.values)
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      kicker="Журнал · ручная операция"
      title="Ручная финансовая запись"
      dismissible={!pending}
      description="Запись журнала не редактируется: исправление — сторно."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={pending}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button onClick={submit} loading={pending} loadingLabel="Сохраняем запись">
            Добавить запись
          </Button>
        </>
      }
    >
      {error ? (
        <div className="fv2-dialog__alert">
          <Status kind="error" compact title="Запись не создана" description={error} />
        </div>
      ) : null}

      <div className="fv2-form">
        <div className="fv2-form__grid">
          <label className="fv2-field">
            <span className="fv2-field__label">Вид записи</span>
            <select
              className="fv2-control"
              value={kind}
              onChange={(event) => {
                setKind(event.target.value === 'income' ? 'income' : 'expense')
                setCategoryId('')
              }}
              disabled={pending}
              aria-label="Вид записи"
            >
              <option value="income">Доход</option>
              <option value="expense">Расход</option>
            </select>
          </label>

          <label className="fv2-field">
            <span className="fv2-field__label">Категория</span>
            <select
              className="fv2-control"
              value={categoryId}
              onChange={(event) => setCategoryId(event.target.value)}
              disabled={pending}
              aria-label="Категория"
            >
              <option value="">Без категории</option>
              {availableCategories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
            {fieldErrors['categoryId'] ? (
              <span role="alert" className="fv2-field__error">
                {fieldErrors['categoryId']}
              </span>
            ) : null}
          </label>

          <label className="fv2-field">
            <span className="fv2-field__label">Счёт</span>
            <select
              className="fv2-control"
              value={account}
              onChange={(event) => setAccount(event.target.value as Account)}
              disabled={pending}
              aria-label="Счёт"
            >
              {ACCOUNTS.map((value) => (
                <option key={value} value={value}>
                  {ACCOUNT_LABELS[value]}
                </option>
              ))}
            </select>
          </label>

          <label className="fv2-field">
            <span className="fv2-field__label">
              Сумма, ₽ <span className="fv2-field__req">*</span>
            </span>
            <Input
              className="fv2-control"
              name="entryAmount"
              inputMode="decimal"
              value={amountInput}
              onChange={(event) => setAmountInput(event.target.value)}
              invalid={Boolean(fieldErrors['amount'])}
              disabled={pending}
              aria-label="Сумма записи в рублях"
            />
            {fieldErrors['amount'] ? (
              <span role="alert" className="fv2-field__error">
                {fieldErrors['amount']}
              </span>
            ) : null}
          </label>

          <label className="fv2-field">
            <span className="fv2-field__label">
              Дата <span className="fv2-field__req">*</span>
            </span>
            <Input
              className="fv2-control"
              name="entryDate"
              type="date"
              value={occurredAt}
              onChange={(event) => setOccurredAt(event.target.value)}
              invalid={Boolean(fieldErrors['occurredAt'])}
              disabled={pending}
              aria-label="Дата записи"
            />
            {fieldErrors['occurredAt'] ? (
              <span role="alert" className="fv2-field__error">
                {fieldErrors['occurredAt']}
              </span>
            ) : null}
          </label>

          <label className="fv2-field fv2-field--full">
            <span className="fv2-field__label">Комментарий</span>
            <Input
              className="fv2-control"
              name="entryComment"
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              placeholder="Необязательно"
              disabled={pending}
            />
          </label>
        </div>
        <p className="fv2-form__hint">Запись появится в журнале и пересчитает сводку. Редактирования нет — только сторно.</p>
      </div>
    </Modal>
  )
}

// ── сторно ─────────────────────────────────────────────────────────────────

export interface ReverseDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  entry: FinanceEntryDto | null
  pending: boolean
  error: string | null
  onSubmit: (reason: string) => void
}

/** Сторно записи: исходная не меняется, создаётся обратная запись. Повторное — 409. */
export function ReverseDialog({ open, onOpenChange, entry, pending, error, onSubmit }: ReverseDialogProps) {
  const [reason, setReason] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setReason('')
      setFieldError(null)
    }
  }, [open])

  function submit(): void {
    if (reason.trim().length < 2) {
      setFieldError('Укажите причину сторно')
      return
    }
    setFieldError(null)
    onSubmit(reason.trim())
  }

  const summary = entry ? summarizeEntries([entry]) : null

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      kicker="Журнал · исправление"
      title="Сторно финансовой записи"
      dismissible={!pending}
      description="Исходная запись остаётся неизменной; создаётся обратная запись со ссылкой на неё. Повторное сторно отклоняется."
      footer={
        <>
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={pending}>
              Отмена
            </Button>
          </Dialog.Close>
          <Button variant="danger" onClick={submit} loading={pending} loadingLabel="Сторнируем">
            Сторнировать
          </Button>
        </>
      }
    >
      {error ? (
        <div className="fv2-dialog__alert">
          <Status kind="error" compact title="Сторно не выполнено" description={error} />
        </div>
      ) : null}

      {entry ? (
        <div className="fv2-preview">
          <div className="fv2-preview__row">
            <span className="fv2-preview__meta">
              <Badge tone={ENTRY_KIND_META[entry.kind].tone}>{entryKindLabel(entry.kind)}</Badge>
              <span className="fv2-mono">{entry.occurredAt}</span>
            </span>
            <span className="fv2-preview__amount">
              {summary ? safeFormatRub(summary.netKopecks) : '—'}
            </span>
          </div>
          {entry.comment ? <p className="fv2-preview__comment">{entry.comment}</p> : null}
        </div>
      ) : null}

      <div className="fv2-form">
        <label className="fv2-field">
          <span className="fv2-field__label">
            Причина сторно <span className="fv2-field__req">*</span>
          </span>
          <Input
            className="fv2-control"
            name="reverseReason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Например: ошибочная сумма"
            disabled={pending}
            invalid={Boolean(fieldError)}
            aria-label="Причина сторно"
          />
          {fieldError ? (
            <span role="alert" className="fv2-field__error">
              {fieldError}
            </span>
          ) : null}
        </label>
        <p className="fv2-form__hint">Причина попадёт в обратную запись; исходная запись не изменится.</p>
      </div>
    </Modal>
  )
}

/** Список видов журнала для фильтра. */
export const JOURNAL_KIND_OPTIONS: readonly { value: FinancialKind; label: string }[] = FINANCIAL_KINDS.map((kind) => ({
  value: kind,
  label: entryKindLabel(kind),
}))

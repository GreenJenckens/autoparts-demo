import { Button, Field, Input, Status } from '@autopartsdemo/ui'
import { useEffect, useState } from 'react'

import {
  EMPTY_MANUAL_ITEM,
  validateManualItem,
  type ManualItemDraft,
  type ManualItemErrors,
  type ManualItemValues,
} from '../../lib/manual-item'
import { describeOrderError } from '../../lib/orders-api'
import type { CartDto } from '../../lib/orders-api'
import { can, type Role } from '../../lib/rbac'
import { useAddCartItemMutation } from './queries'
import { Modal } from './OrderDialogs'

export interface ManualItemDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  role: Role
  pending: boolean
  error: string | null
  /** Куда уходит позиция: в корзину нового заказа или в уже созданный заказ. */
  context?: 'cart' | 'order'
  onSubmit: (draft: ManualItemDraft) => void
}

/**
 * Ручная позиция: бренд, артикул, название, количество, срок и цены.
 * Закупочная цена показывается и уходит на сервер только с правом
 * `catalog:price_purchase`. Ошибки — рядом с полями, ответ API — как есть.
 */
export function ManualItemDialog({
  open,
  onOpenChange,
  role,
  pending,
  error,
  context = 'cart',
  onSubmit,
}: ManualItemDialogProps) {
  const [values, setValues] = useState<ManualItemValues>(EMPTY_MANUAL_ITEM)
  const [errors, setErrors] = useState<ManualItemErrors>({})
  const canSeePurchase = can(role, 'catalog:price_purchase')

  // Новая позиция — чистые поля: открытие идёт из кнопки экрана, а не из Radix,
  // поэтому сброс делается по изменению `open`, а не в onOpenChange.
  useEffect(() => {
    if (open) {
      setValues(EMPTY_MANUAL_ITEM)
      setErrors({})
    }
  }, [open])

  function change(field: keyof ManualItemValues, value: string): void {
    setValues((current) => ({ ...current, [field]: value }))
    setErrors((current) => {
      if (!current[field]) {
        return current
      }
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  function submit(): void {
    const validation = validateManualItem(values, { canSeePurchase })
    if (!validation.ok) {
      setErrors(validation.errors)
      return
    }
    setErrors({})
    onSubmit(validation.draft)
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Добавить позицию вручную"
      description={
        context === 'order'
          ? 'Для деталей, которых нет в предложениях поставщиков. Позиция сразу попадёт в заказ и в черновик приёмки.'
          : 'Для деталей, которых нет в предложениях поставщиков. Позиция попадёт в корзину как снимок: её данные не изменятся задним числом.'
      }
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={() => onOpenChange(false)}>
            Отмена
          </Button>
          <Button onClick={submit} loading={pending} loadingLabel="Добавляем">
            {context === 'order' ? 'Добавить в заказ' : 'Добавить в корзину'}
          </Button>
        </>
      }
    >
      {error ? (
        <div className="mb-3">
          <Status kind="error" compact title="Позиция не добавлена" description={error} />
        </div>
      ) : null}

      <form
        aria-label="Новая позиция вручную"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
        className="flex flex-col gap-3"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Бренд" required error={errors.brand}>
            <Input
              name="manualBrand"
              value={values.brand}
              onChange={(event) => change('brand', event.target.value)}
              placeholder="Например: BOSCH"
              disabled={pending}
              autoComplete="off"
            />
          </Field>
          <Field label="Артикул" required error={errors.article}>
            <Input
              name="manualArticle"
              value={values.article}
              onChange={(event) => change('article', event.target.value)}
              placeholder="Например: 0 986 424 888"
              disabled={pending}
              autoComplete="off"
            />
          </Field>
        </div>

        <Field label="Название" required error={errors.name}>
          <Input
            name="manualName"
            value={values.name}
            onChange={(event) => change('name', event.target.value)}
            placeholder="Например: Колодки тормозные передние"
            disabled={pending}
            autoComplete="off"
          />
        </Field>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Количество" required error={errors.qty} hint="от 1 до 1000">
            <Input
              name="manualQty"
              inputMode="numeric"
              value={values.qty}
              onChange={(event) => change('qty', event.target.value)}
              disabled={pending}
            />
          </Field>
          <Field label="Срок, дней" error={errors.deliveryDays} hint="0 — сегодня">
            <Input
              name="manualDeliveryDays"
              inputMode="numeric"
              value={values.deliveryDays}
              onChange={(event) => change('deliveryDays', event.target.value)}
              disabled={pending}
            />
          </Field>
          <Field label="Розничная цена, ₽" required error={errors.retailPrice}>
            <Input
              name="manualRetailPrice"
              inputMode="decimal"
              value={values.retailPrice}
              onChange={(event) => change('retailPrice', event.target.value)}
              placeholder="0,00"
              disabled={pending}
            />
          </Field>
        </div>

        {canSeePurchase ? (
          <Field
            label="Закупочная цена, ₽"
            error={errors.purchasePrice}
            hint="Необязательно. Нужна для маржи и отчёта о прибыли."
          >
            <Input
              name="manualPurchasePrice"
              inputMode="decimal"
              value={values.purchasePrice}
              onChange={(event) => change('purchasePrice', event.target.value)}
              placeholder="0,00"
              disabled={pending}
            />
          </Field>
        ) : null}

        <p className="text-xs leading-relaxed text-muted">
          Ручная позиция хранит только эти данные: изменение названия или цены в другом месте не перепишет её.
        </p>
      </form>
    </Modal>
  )
}

export interface ManualCartItemState {
  submit: (draft: ManualItemDraft) => void
  pending: boolean
  error: string | null
  resetError: () => void
}

/**
 * Добавление ручной позиции в корзину: успех отдаётся вызывающему экрану,
 * ошибка остаётся в диалоге текстом сервера — без «фейкового» успеха.
 */
export function useManualCartItem(onAdded: (cart: CartDto, draft: ManualItemDraft) => void): ManualCartItemState {
  const mutation = useAddCartItemMutation()
  const [error, setError] = useState<string | null>(null)

  return {
    submit: (draft) => {
      setError(null)
      mutation.mutate(
        { qty: draft.qty, snapshot: draft.snapshot },
        {
          onSuccess: (cart) => onAdded(cart, draft),
          onError: (mutationError) => setError(describeOrderError(mutationError)),
        },
      )
    },
    pending: mutation.isPending,
    error,
    resetError: () => setError(null),
  }
}

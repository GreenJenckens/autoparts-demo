import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

export interface FinanceV2ModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  /** Надзаголовок в духе v2: «Финансы · журнал · ручная операция». */
  kicker?: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  /** false — пока идёт pending-операция, окно нельзя закрыть Esc/фоном/крестиком. */
  dismissible?: boolean
}

/**
 * Модальная оболочка финансовых экранов в визуальном языке v2 «Сигнальный лист».
 * Поведение и пропсы совпадают с общей Modal из orders/OrderDialogs: портал,
 * фокус-трап Radix, возврат фокуса на открыватель, блокировка закрытия при pending.
 * Стили — .fv2-dialog* в finance-v2.css (модалка рендерится в portal вне .fv2).
 */
export function FinanceV2Modal({
  open,
  onOpenChange,
  title,
  kicker = 'Финансы',
  description,
  children,
  footer,
  dismissible = true,
}: FinanceV2ModalProps) {
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    const active = document.activeElement
    if (active instanceof HTMLElement) returnFocusRef.current = active
  }, [open])

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !dismissible) return
        onOpenChange(next)
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fv2-dialog__overlay fixed inset-0 z-40 bg-overlay" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={undefined}
          onCloseAutoFocus={(event) => {
            // Возврат фокуса на кнопку-открыватель, а не в BODY.
            event.preventDefault()
            const target = returnFocusRef.current
            if (target && target.isConnected) target.focus()
          }}
          onEscapeKeyDown={(event) => {
            if (!dismissible) event.preventDefault()
          }}
          onPointerDownOutside={(event) => {
            if (!dismissible) event.preventDefault()
          }}
          className="fv2-dialog fixed inset-x-3 top-[6%] z-50 mx-auto flex max-h-[86vh] w-auto max-w-xl flex-col overflow-hidden sm:left-1/2 sm:right-auto sm:w-[min(640px,94vw)] sm:-translate-x-1/2"
        >
          <div className="fv2-dialog__head">
            <div className="fv2-dialog__heading">
              <p className="fv2-dialog__kicker">{kicker}</p>
              <Dialog.Title className="fv2-dialog__title">{title}</Dialog.Title>
              {description ? <p className="fv2-dialog__desc">{description}</p> : null}
            </div>
            {dismissible ? (
              <Dialog.Close asChild>
                <button type="button" className="fv2-dialog__close" aria-label="Закрыть">
                  <X aria-hidden="true" className="size-4" />
                </button>
              </Dialog.Close>
            ) : (
              <button
                type="button"
                className="fv2-dialog__close"
                aria-label="Закрыть"
                disabled
                title="Дождитесь завершения операции"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            )}
          </div>
          <div className="fv2-dialog__body">{children}</div>
          {footer ? <div className="fv2-dialog__foot">{footer}</div> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

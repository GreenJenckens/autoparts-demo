import * as Dialog from '@radix-ui/react-dialog'
import { CircleAlert, X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

import { AvitoV2State } from './AvitoV2Layout'

export interface AvitoV2ModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  /** Надзаголовок в духе v2: «Авито · XML-черновик». */
  kicker?: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  /** lg — для большого профиля выгрузки; md — для подтверждений. */
  size?: 'md' | 'lg'
  /** false — пока идёт pending-операция, окно нельзя закрыть Esc/фоном/крестиком. */
  dismissible?: boolean
  /**
   * Ошибка операции внутри модалки: фон под оверлеем inert, поэтому page-баннер
   * пользователь не увидит. Показывается как role=alert и живёт до повтора/закрытия.
   */
  error?: string | null
  /** Заголовок локального error-state. */
  errorTitle?: string
}

/**
 * Модальная оболочка экрана «Авито» в визуальном языке v2 «Сигнальный лист».
 * Поведение и пропсы совпадают с общей Modal из orders/OrderDialogs: портал,
 * фокус-трап Radix, возврат фокуса на открыватель, блокировка закрытия при pending.
 * Стили — .av2-dialog* в avito-v2.css (портал рендерится вне .av2).
 */
export function AvitoV2Modal({
  open,
  onOpenChange,
  title,
  kicker = 'Авито · XML-черновик',
  description,
  children,
  footer,
  size = 'md',
  dismissible = true,
  error = null,
  errorTitle = 'Действие не выполнено',
}: AvitoV2ModalProps) {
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
        <Dialog.Overlay className="av2-dialog__overlay" />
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
          className={`av2-dialog av2-dialog--${size}`}
        >
          <div className="av2-dialog__head">
            <div className="av2-dialog__heading">
              <p className="av2-dialog__kicker">{kicker}</p>
              <Dialog.Title className="av2-dialog__title">{title}</Dialog.Title>
              {description ? <p className="av2-dialog__desc">{description}</p> : null}
            </div>
            {dismissible ? (
              <Dialog.Close asChild>
                <button type="button" className="av2-dialog__close" aria-label="Закрыть">
                  <X aria-hidden="true" />
                </button>
              </Dialog.Close>
            ) : (
              <button
                type="button"
                className="av2-dialog__close"
                aria-label="Закрыть"
                disabled
                title="Дождитесь завершения операции"
              >
                <X aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="av2-dialog__body">
            {error ? (
              <div className="av2-dialog__alert">
                <AvitoV2State kind="error" icon={<CircleAlert />} title={errorTitle} description={error} />
              </div>
            ) : null}
            {children}
          </div>
          {footer ? <div className="av2-dialog__foot">{footer}</div> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

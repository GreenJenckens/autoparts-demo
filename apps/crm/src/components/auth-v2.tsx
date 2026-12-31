import { Button, Input, cn } from '@autopartsdemo/ui'
import { Link } from '@tanstack/react-router'
import {
  CircleAlert,
  CircleCheck,
  Eye,
  EyeOff,
  Info,
  Loader2,
  RotateCw,
  ShieldAlert,
  TriangleAlert,
  WifiOff,
} from 'lucide-react'
import {
  Fragment,
  cloneElement,
  isValidElement,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react'

import { AuthLayout } from './AuthLayout'

/* ── Шаги и заголовок экрана ─────────────────────────────────────────────── */

export interface AuthStepsProps {
  /** Доступное имя группы шагов, например «Шаги входа». */
  label: string
  steps: readonly string[]
  /** Индекс текущего шага (с нуля). */
  current: number
}

/** Индикатор шагов сценария: текущий шаг помечен aria-current="step". */
export function AuthSteps({ label, steps, current }: AuthStepsProps) {
  return (
    <div className="auth-v2__steps" role="group" aria-label={label}>
      {steps.map((step, index) => (
        <Fragment key={step}>
          {index > 0 ? (
            <span className="auth-v2__step-arrow" aria-hidden="true">
              →
            </span>
          ) : null}
          <span className="auth-v2__step" aria-current={index === current ? 'step' : undefined}>
            {step}
          </span>
        </Fragment>
      ))}
    </div>
  )
}

export interface AuthHeaderProps {
  title: ReactNode
  lead?: ReactNode
  steps?: AuthStepsProps
}

/** Шаги + единственный H1 экрана + вводный абзац. */
export function AuthHeader({ title, lead, steps }: AuthHeaderProps) {
  return (
    <header className="auth-v2__header">
      {steps ? <AuthSteps {...steps} /> : null}
      <h1 id="auth-title" className="auth-v2__title">
        {title}
      </h1>
      {lead ? <p className="auth-v2__lead">{lead}</p> : null}
    </header>
  )
}

/* ── Поле формы v2 ───────────────────────────────────────────────────────── */

export interface AuthFieldProps {
  /** Явный id контрола: используется для label, ошибки, подсказки и aria-связей. */
  id: string
  label: ReactNode
  hint?: ReactNode
  error?: string | null
  required?: boolean
  optional?: boolean
  className?: string
  children: ReactNode
}

/**
 * Поле в стиле v2: подпись слева, «обязательно»/«необязательно» справа,
 * подсказка, ошибка с иконкой. Как и Field из UI-кита, пробрасывает в контрол
 * id, aria-invalid, aria-describedby и invalid — контрол должен их принимать.
 */
export function AuthField({
  id,
  label,
  hint,
  error,
  required = false,
  optional = false,
  className,
  children,
}: AuthFieldProps) {
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined

  const control = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
        id,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': describedBy,
        invalid: error ? true : undefined,
      })
    : children

  return (
    <div className={cn('auth-v2-field', className)}>
      <div className="auth-v2-field__head">
        <label htmlFor={id} className="auth-v2-field__label">
          {label}
        </label>
        {required ? <span className="auth-v2-field__req">обязательно</span> : null}
        {!required && optional ? <span className="auth-v2-field__req">необязательно</span> : null}
      </div>

      {control}

      {hint ? (
        <p id={hintId} className="auth-v2-field__hint">
          {hint}
        </p>
      ) : null}

      {error ? (
        <p id={errorId} role="alert" className="auth-v2-field__error">
          <CircleAlert aria-hidden="true" className="auth-v2-field__error-icon" />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  )
}

/* ── Поле пароля с кнопкой «показать/скрыть» ─────────────────────────────── */

export type AuthPasswordInputProps = Omit<ComponentProps<typeof Input>, 'type'>

/**
 * Пароль с кнопкой-глазом. Принимает те же props, что Input, поэтому работает
 * внутри AuthField (id/aria-* приходят клонированием) и остаётся нативным
 * input с type=password по умолчанию.
 */
export function AuthPasswordInput({ className, ...props }: AuthPasswordInputProps) {
  const [revealed, setRevealed] = useState(false)

  return (
    <div className="auth-v2__input-wrap">
      <Input
        {...props}
        type={revealed ? 'text' : 'password'}
        className={cn('auth-v2__input auth-v2__input--affix', className)}
      />
      <button
        type="button"
        className="auth-v2__input-toggle"
        aria-label={revealed ? 'Скрыть пароль' : 'Показать пароль'}
        aria-pressed={revealed}
        aria-controls={props.id}
        onClick={() => setRevealed((current) => !current)}
        disabled={props.disabled}
      >
        {revealed ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </button>
    </div>
  )
}

/* ── Уведомление внутри формы ────────────────────────────────────────────── */

export type AuthNoticeTone = 'error' | 'warning' | 'info' | 'success'

export interface AuthNoticeProps {
  tone?: AuthNoticeTone
  title?: ReactNode
  children?: ReactNode
}

const NOTICE_ICONS: Record<AuthNoticeTone, typeof Info> = {
  error: CircleAlert,
  warning: TriangleAlert,
  info: Info,
  success: CircleCheck,
}

/** Честное состояние/ошибка формы в стиле v2: иконка, заголовок, объяснение. */
export function AuthNotice({ tone = 'info', title, children }: AuthNoticeProps) {
  const Icon = NOTICE_ICONS[tone]
  const isAlert = tone === 'error' || tone === 'warning'

  return (
    <div
      className={`auth-v2__notice auth-v2__notice--${tone}`}
      role={isAlert ? 'alert' : 'status'}
    >
      <Icon aria-hidden="true" className="auth-v2__notice-icon" />
      <div className="auth-v2__notice-body">
        {title ? <p className="auth-v2__notice-title">{title}</p> : null}
        {children ? <div className="auth-v2__notice-text">{children}</div> : null}
      </div>
    </div>
  )
}

/* ── Полноэкранные состояния аутентификации ──────────────────────────────── */

export interface AuthLoadingScreenProps {
  label?: string
  description?: string
}

/** Загрузка проверки сессии/настройки в оболочке v2. */
export function AuthLoadingScreen({
  label = 'Проверяем сессию…',
  description = 'Это занимает несколько секунд.',
}: AuthLoadingScreenProps) {
  return (
    <AuthLayout>
      <div className="auth-v2__state" role="status" aria-live="polite">
        <span className="auth-v2__state-icon" aria-hidden="true">
          <Loader2 className="auth-v2__spinner pulse-spinner" />
        </span>
        <h1 id="auth-title" className="auth-v2__title">
          {label}
        </h1>
        <p className="auth-v2__lead">{description}</p>
      </div>
    </AuthLayout>
  )
}

export interface AuthUnavailableScreenProps {
  title?: string
  message?: string
  code?: string
  onRetry: () => void
  busy?: boolean
}

/**
 * Сервер недоступен: не показываем форму с «фейковым входом», а честно
 * объясняем ситуацию и даём повторную попытку.
 */
export function AuthUnavailableScreen({
  title = 'Сервер CRM недоступен',
  message,
  code,
  onRetry,
  busy = false,
}: AuthUnavailableScreenProps) {
  return (
    <AuthLayout>
      <div className="auth-v2__state">
        <span className="auth-v2__state-icon auth-v2__state-icon--warning" aria-hidden="true">
          <WifiOff />
        </span>
        <h1 id="auth-title" className="auth-v2__title">
          {title}
        </h1>
        <p className="auth-v2__lead">
          {message ??
            'Не удалось связаться с API. Вход и данные сейчас недоступны; приложение не подставляет фиктивный результат и не притворяется, что вы вошли.'}
        </p>
        {code ? (
          <p className="auth-v2__state-meta">
            Код: <code>{code}</code>
          </p>
        ) : null}
        <div className="auth-v2__state-actions">
          <Button
            variant="primary"
            size="lg"
            onClick={onRetry}
            loading={busy}
            loadingLabel="Повторяем подключение"
            className="auth-v2__submit"
          >
            <RotateCw aria-hidden="true" />
            Повторить подключение
          </Button>
        </div>
      </div>
    </AuthLayout>
  )
}

export interface AuthInvalidLinkScreenProps {
  kind: 'invite' | 'reset'
}

/** Недействительная одноразовая ссылка: без деталей, почему токен не подошёл. */
export function AuthInvalidLinkScreen({ kind }: AuthInvalidLinkScreenProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  return (
    <AuthLayout footer={<span>AutoParts Demo CRM · ссылка недействительна</span>}>
      <div className="auth-v2__state" role="alert">
        <span className="auth-v2__state-icon auth-v2__state-icon--warning" aria-hidden="true">
          <ShieldAlert />
        </span>
        <h1 ref={headingRef} id="auth-title" className="auth-v2__title" tabIndex={-1}>
          {kind === 'invite' ? 'Приглашение недействительно' : 'Ссылка сброса недействительна'}
        </h1>
        <p className="auth-v2__lead">
          Ссылка неизвестна, истекла или уже использована. Попросите владельца компании создать новую ссылку — старая
          работать не будет. Мы не уточняем причину, чтобы не раскрывать данные аккаунтов.
        </p>
        <div className="auth-v2__state-actions">
          <Button asChild size="lg" className="auth-v2__submit">
            <Link to="/login">Перейти ко входу</Link>
          </Button>
          <Button asChild variant="secondary" size="lg" className="auth-v2__secondary">
            <Link to="/">На главную</Link>
          </Button>
        </div>
      </div>
    </AuthLayout>
  )
}

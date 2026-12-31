import * as Dialog from '@radix-ui/react-dialog'
import {
  AlertTriangle,
  CircleCheck,
  Clock3,
  Info,
  LoaderCircle,
  MailPlus,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import { ROLE_LABELS, ROLE_PERMISSIONS, ROLES, can, type Role } from '../../lib/rbac'
import { isInviteExpired, type StaffMemberDto } from '../../lib/staff-model'

import './staff-v2.css'

/** Состояние экрана «Команда»: те же ветки, что были у прежней панели. */
export type StaffV2ViewState = 'loading' | 'error' | 'empty' | 'ready'

export interface StaffSummary {
  total: number
  active: number
  invited: number
  deactivated: number
  /** Приглашения, срок которых уже истёк на момент расчёта. */
  expiredInvites: number
  /** Активные (status=active) владельцы — именно их считает серверная защита. */
  activeOwners: number
  /** Имя единственного активного владельца; null, если владельцев 0 или больше одного. */
  activeOwnerName: string | null
}

/** Русское склонение числительных: 1 запись, 2 записи, 5 записей. */
export function pluralRu(value: number, one: string, few: string, many: string): string {
  const abs = Math.abs(value)
  const mod10 = abs % 10
  const mod100 = abs % 100
  if (mod10 === 1 && mod100 !== 11) return one
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few
  return many
}

/** Счётчики — только по реальным полям StaffMemberDto, без демо-чисел. */
export function summarizeStaff(members: readonly StaffMemberDto[], now: number = Date.now()): StaffSummary {
  let active = 0
  let invited = 0
  let deactivated = 0
  let expiredInvites = 0
  let activeOwners = 0
  let activeOwnerName: string | null = null

  for (const member of members) {
    if (member.status === 'active') {
      active += 1
    } else if (member.status === 'invited') {
      invited += 1
      if (isInviteExpired(member.inviteExpiresAt, now)) {
        expiredInvites += 1
      }
    } else {
      deactivated += 1
    }

    if (member.role === 'owner' && member.status === 'active') {
      activeOwners += 1
      if (activeOwners === 1) {
        activeOwnerName = member.name
      }
    }
  }

  if (activeOwners !== 1) {
    activeOwnerName = null
  }

  return { total: members.length, active, invited, deactivated, expiredInvites, activeOwners, activeOwnerName }
}

function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ')
}

/** Роли, которым матрица прав разрешает чтение раздела «Команда». */
export function staffReadChipLabel(): string {
  const readers = ROLES.filter((role) => can(role, 'staff:read'))
  if (readers.length === 1 && readers[0] === 'owner') {
    return 'Только владелец'
  }
  if (readers.length === 0) {
    return 'Доступ ограничен'
  }
  return `Доступ: ${readers.map((role) => ROLE_LABELS[role].toLowerCase()).join(', ')}`
}

// ── Hero ─────────────────────────────────────────────────────────────────────

export interface StaffV2HeroProps {
  state: StaffV2ViewState
  members: readonly StaffMemberDto[]
  viewerName?: string
  viewerRole?: Role
  isPending: boolean
  isRefreshing?: boolean
  canInvite: boolean
  onRefresh: () => void
  onInvite: () => void
}

/** Hero «Команды»: надзаголовок «Система», крупное «Команда», роль, время и честные счётчики. */
export function StaffV2Hero({
  state,
  members,
  viewerName,
  viewerRole,
  isPending,
  isRefreshing = false,
  canInvite,
  onRefresh,
  onInvite,
}: StaffV2HeroProps) {
  const now = useMinuteClock()
  const clock = formatShellClock(now)
  const refreshBusy = isPending || isRefreshing

  let countsLabel: string
  if (state === 'loading') {
    countsLabel = 'загружаем список…'
  } else if (state === 'error') {
    countsLabel = 'список сотрудников недоступен'
  } else {
    const summary = summarizeStaff(members, now.getTime())
    countsLabel = `${summary.total} ${pluralRu(summary.total, 'сотрудник', 'сотрудника', 'сотрудников')} · ${summary.active} ${pluralRu(summary.active, 'активен', 'активны', 'активны')}`
    if (summary.invited > 0) {
      countsLabel += ` · ${summary.invited} ${pluralRu(summary.invited, 'приглашение', 'приглашения', 'приглашений')}`
    }
  }

  return (
    <header className="stf2-hero">
      <div className="stf2-hero__main">
        <div className="stf2-hero__title-row">
          <h1 className="stf2-hero__title">
            <span className="stf2-hero__kicker">Система</span>
            <span className="stf2-hero__name">Команда</span>
          </h1>
          <span className="stf2-hero__chip">
            <ShieldCheck aria-hidden="true" className="stf2-ico" />
            {staffReadChipLabel()}
          </span>
        </div>
        <p className="stf2-hero__lede">
          Кто работает в CRM, какие у них роли и как пригласить сотрудника. Роль определяет доступ, а права и защиту
          единственного активного владельца проверяет сервер.
        </p>
        <p className="stf2-hero__meta">
          <Clock3 aria-hidden="true" className="stf2-ico" />
          <time className="stf2-mono" dateTime={now.toISOString()}>
            {clock.fullDate}, {clock.time}
          </time>
          <span aria-hidden="true" className="stf2-hero__dot">
            ·
          </span>
          <span>местное время, {clock.timeZone}</span>
          {viewerRole ? (
            <>
              <span aria-hidden="true" className="stf2-hero__dot">
                ·
              </span>
              <span>роль: {ROLE_LABELS[viewerRole]}</span>
            </>
          ) : null}
          {viewerName ? (
            <>
              <span aria-hidden="true" className="stf2-hero__dot">
                ·
              </span>
              <span>{viewerName}</span>
            </>
          ) : null}
          <span aria-hidden="true" className="stf2-hero__dot">
            ·
          </span>
          <span className="stf2-hero__counts stf2-mono">{countsLabel}</span>
        </p>
      </div>
      <div className="stf2-hero__actions">
        <button
          type="button"
          className="stf2-btn stf2-btn--secondary"
          onClick={onRefresh}
          disabled={refreshBusy}
          aria-busy={refreshBusy || undefined}
          title="Перезапросить GET /staff"
        >
          <RefreshCw aria-hidden="true" className={refreshBusy ? 'stf2-spin' : undefined} />
          Обновить
        </button>
        {canInvite ? (
          <button type="button" className="stf2-btn stf2-btn--primary" onClick={onInvite}>
            <UserPlus aria-hidden="true" />
            Пригласить
          </button>
        ) : null}
      </div>
    </header>
  )
}

// ── Тёмное табло ─────────────────────────────────────────────────────────────

interface BoardCell {
  key: string
  label: string
  value: number | null
  note: string
  icon: ReactNode
  tone?: 'signal' | 'warn' | 'ok'
}

/**
 * Тёмное табло «Команды»: реальные счётчики статусов и активных владельцев.
 * Пока список грузится — скелет; при ошибке — «—» и честная подпись, не ноли.
 */
export function StaffV2Board({ state, members }: { state: StaffV2ViewState; members: readonly StaffMemberDto[] }) {
  const ready = state === 'ready' || state === 'empty'
  const loading = state === 'loading'
  const failed = state === 'error'
  const summary = ready ? summarizeStaff(members) : null

  const cells: BoardCell[] = [
    {
      key: 'total',
      label: 'Сотрудников в списке',
      value: summary ? summary.total : null,
      note: failed
        ? 'список не загружен — счётчик не подменяется'
        : loading
          ? 'загружаем список…'
          : summary && summary.total === 0
            ? 'в списке пока никого'
            : 'все статусы из GET /staff',
      icon: <Users aria-hidden="true" className="stf2-board__icon" />,
    },
    {
      key: 'active',
      label: 'Активны',
      value: summary ? summary.active : null,
      note: failed
        ? 'нет данных списка'
        : loading
          ? 'ждём ответ /staff'
          : summary && summary.active === 0
            ? 'нет активных сотрудников'
            : 'могут входить в CRM',
      icon: <UserCheck aria-hidden="true" className="stf2-board__icon" />,
      tone: 'signal',
    },
    {
      key: 'invited',
      label: 'Приглашения',
      value: summary ? summary.invited : null,
      note: failed
        ? 'нет данных списка'
        : loading
          ? 'ждём ответ /staff'
          : !summary || summary.invited === 0
            ? 'ожидающих приглашений нет'
            : summary.expiredInvites > 0
              ? `срок истёк у ${summary.expiredInvites} — создайте новое приглашение`
              : 'ожидают принятия · ссылка на 7 суток',
      icon: <MailPlus aria-hidden="true" className="stf2-board__icon" />,
      tone: 'warn',
    },
    {
      key: 'owners',
      label: 'Активные владельцы',
      value: summary ? summary.activeOwners : null,
      note: failed
        ? 'нет данных списка'
        : loading
          ? 'ждём ответ /staff'
          : summary && summary.activeOwners === 1
            ? 'единственный активный — под защитой сервера'
            : summary && summary.activeOwners > 1
              ? `активных владельцев: ${summary.activeOwners}`
              : 'среди активных владельцев нет',
      icon: <ShieldCheck aria-hidden="true" className="stf2-board__icon" />,
      tone: 'ok',
    },
  ]

  return (
    <section className="stf2-board-wrap" aria-label="Сводка по сотрудникам">
      <div
        className="stf2-board"
        role="group"
        aria-label="Счётчики сотрудников по статусам и активным владельцам"
        aria-busy={loading || undefined}
      >
        {cells.map((cell) => (
          <div key={cell.key} className={cx('stf2-board__cell', cell.tone && `stf2-board__cell--${cell.tone}`)}>
            <div className="stf2-board__term">
              <span className="stf2-board__label">{cell.label}</span>
              {cell.icon}
            </div>
            <p className={cx('stf2-board__value', (cell.value === null || failed) && 'stf2-board__value--empty')}>
              {loading ? (
                <span className="stf2-board__skel" aria-hidden="true" />
              ) : cell.value === null ? (
                '—'
              ) : (
                cell.value
              )}
            </p>
            <p className="stf2-board__note">{cell.note}</p>
          </div>
        ))}
      </div>
      <p className="stf2-board-caption">
        Счётчики считаются по загруженному списку сотрудников — это не число выданных приглашений и не статистика
        входов. Статус 2FA и последняя активность в ответе GET /staff отсутствуют, поэтому их здесь нет.
      </p>
    </section>
  )
}

// ── Алерты, состояния, загрузка ──────────────────────────────────────────────

export type StaffV2AlertTone = 'success' | 'error' | 'warning' | 'info'

/** Инлайн-уведомление в языке v2: успех, ошибка действия, предупреждение или пояснение. */
export function StaffV2Alert({
  tone,
  title,
  text,
  role,
}: {
  tone: StaffV2AlertTone
  title?: string
  text: ReactNode
  role?: 'status' | 'alert'
}) {
  const Icon = tone === 'success' ? CircleCheck : tone === 'info' ? Info : AlertTriangle
  return (
    <div className={cx('stf2-alert', `stf2-alert--${tone}`)} role={role}>
      <span className="stf2-alert__icon" aria-hidden="true">
        <Icon className="stf2-ico" />
      </span>
      <div className="stf2-alert__body">
        {title ? <p className="stf2-alert__title">{title}</p> : null}
        <p className="stf2-alert__text">{text}</p>
      </div>
    </div>
  )
}

export interface StaffV2StateProps {
  kind: 'error' | 'empty' | 'loading'
  title: string
  description: string
  action?: ReactNode
}

/** Честное состояние списка: загрузка, ошибка с повтором или пусто. */
export function StaffV2State({ kind, title, description, action }: StaffV2StateProps) {
  const Icon = kind === 'error' ? AlertTriangle : kind === 'loading' ? LoaderCircle : Users
  return (
    <div className={cx('stf2-state', `stf2-state--${kind}`)} role={kind === 'error' ? 'alert' : 'status'}>
      <span className="stf2-state__icon" aria-hidden="true">
        <Icon className={cx('stf2-state__glyph', kind === 'loading' && 'stf2-spin')} />
      </span>
      <div className="stf2-state__body">
        <p className="stf2-state__title">{title}</p>
        <p className="stf2-state__text">{description}</p>
        {action ? <div className="stf2-state__actions">{action}</div> : null}
      </div>
    </div>
  )
}

/** Скелет строк на время первой загрузки: без ложных нулей и пустых таблиц. */
export function StaffV2SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="stf2-skeleton" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="stf2-skeleton__row">
          <span className="stf2-skeleton__bar stf2-skeleton__bar--title" />
          <span className="stf2-skeleton__bar stf2-skeleton__bar--pill" />
          <span className="stf2-skeleton__bar stf2-skeleton__bar--text" />
          <span className="stf2-skeleton__bar stf2-skeleton__bar--text stf2-skeleton__bar--short" />
        </div>
      ))}
    </div>
  )
}

// ── Защита владельца ─────────────────────────────────────────────────────────

/** Пояснение серверного правила: динамический текст — только из реального списка. */
export function StaffV2Protect({ state, summary }: { state: StaffV2ViewState; summary: StaffSummary | null }) {
  let lead = 'Правило проверяет сервер, а не только интерфейс: себя и последнего активного владельца деактивировать нельзя.'
  if ((state === 'ready' || state === 'empty') && summary) {
    if (summary.activeOwners === 1 && summary.activeOwnerName) {
      lead = `Сейчас активный владелец один — ${summary.activeOwnerName}. Пока он один, сервер не даст его деактивировать или понизить в роли.`
    } else if (summary.activeOwners > 1) {
      lead = `Активных владельцев: ${summary.activeOwners}. Пока их несколько, одного из них можно деактивировать или понизить в роли; последнего активного владельца сервер защищает всегда.`
    } else if (summary.total > 0) {
      lead = 'Среди загруженных сотрудников нет активного владельца — проверьте список и роли.'
    }
  }

  return (
    <div className="stf2-protect">
      <span className="stf2-protect__icon" aria-hidden="true">
        <ShieldCheck className="stf2-protect__glyph" />
      </span>
      <div className="stf2-protect__body">
        <p className="stf2-protect__title">Защита владельца</p>
        <p className="stf2-protect__text">{lead}</p>
        <ul className="stf2-protect__list">
          <li>Себя деактивировать нельзя: сервер вернёт ошибку «Нельзя деактивировать собственный аккаунт».</li>
          <li>Последнего активного владельца нельзя ни деактивировать, ни понизить в роли.</li>
          <li>Смена роли и деактивация записываются в Журнал с автором и временем.</li>
        </ul>
      </div>
    </div>
  )
}

// ── Роли и возможности ───────────────────────────────────────────────────────

const ROLE_CAPABILITY_TEXT: Record<Role, string> = {
  owner: 'Полный доступ ко всем разделам: продажи, закупки, склад, деньги, документы, отчёты, команда, журнал и настройки.',
  manager: 'Продажи, закупки и склад, чтение документов и отчётов. Без денег, команды, журнала и настроек.',
  accountant: 'Финансы и документы, чтение заказов и отчётов, выгрузка для 1С и реквизиты компании. Без продаж, склада и команды.',
}

/** Короткая карта ролей: число прав берётся из ROLE_PERMISSIONS, не из демо-макета. */
export function StaffV2RoleCards() {
  return (
    <section className="stf2-sheet stf2-roles" aria-labelledby="staff-roles-title">
      <div className="stf2-sheet__head">
        <div className="stf2-sheet__heading">
          <h2 className="stf2-sheet__title" id="staff-roles-title">
            Роли и возможности
          </h2>
          <p className="stf2-sheet__lead">
            Что даёт роль — коротко по матрице прав. Права проверяет сервер; интерфейс лишь скрывает недоступные
            действия.
          </p>
        </div>
      </div>
      <div className="stf2-roles__grid">
        {ROLES.map((role) => {
          const count = ROLE_PERMISSIONS[role].size
          return (
            <article key={role} className={cx('stf2-role-card', `stf2-role-card--${role}`)}>
              <div className="stf2-role-card__head">
                <h3 className="stf2-role-card__name">{ROLE_LABELS[role]}</h3>
                <span className="stf2-role-card__count stf2-mono">
                  {count} {pluralRu(count, 'право', 'права', 'прав')}
                </span>
              </div>
              <p className="stf2-role-card__text">{ROLE_CAPABILITY_TEXT[role]}</p>
            </article>
          )
        })}
      </div>
      <p className="stf2-sheet__foot">
        У владельца {ROLE_PERMISSIONS.owner.size} {pluralRu(ROLE_PERMISSIONS.owner.size, 'право', 'права', 'прав')} —
        полный набор, включая «Команду», «Журнал», настройки и отчёт о прибыли. Раздел «Команда» по матрице доступен
        только владельцу.
      </p>
    </section>
  )
}

// ── Модальная оболочка v2 ────────────────────────────────────────────────────

export interface StaffV2ModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  /** Надзаголовок в духе v2: «Команда · приглашение». */
  kicker?: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  size?: 'md' | 'sm'
}

/**
 * Модальная оболочка «Команды» в визуальном языке v2. Поведение совпадает с прежней
 * Modal из orders/OrderDialogs: портал, фокус-трап Radix, возврат фокуса на открыватель,
 * закрытие по Esc/фону. Стили — .stf2-dialog* в staff-v2.css.
 */
export function StaffV2Modal({
  open,
  onOpenChange,
  title,
  kicker,
  description,
  children,
  footer,
  size = 'md',
}: StaffV2ModalProps) {
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    const active = document.activeElement
    if (active instanceof HTMLElement) {
      returnFocusRef.current = active
    }
  }, [open])

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="stf2-dialog__overlay" />
        <Dialog.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            // Возврат фокуса на кнопку-открыватель, а не в BODY.
            event.preventDefault()
            const target = returnFocusRef.current
            if (target && target.isConnected) target.focus()
          }}
          className={cx('stf2-dialog', size === 'sm' && 'stf2-dialog--sm')}
        >
          <div className="stf2-dialog__head">
            <div className="stf2-dialog__heading">
              {kicker ? <p className="stf2-dialog__kicker">{kicker}</p> : null}
              <Dialog.Title className="stf2-dialog__title">{title}</Dialog.Title>
              {description ? <p className="stf2-dialog__desc">{description}</p> : null}
            </div>
            <Dialog.Close asChild>
              <button type="button" className="stf2-dialog__close" aria-label="Закрыть">
                <X aria-hidden="true" className="stf2-ico" />
              </button>
            </Dialog.Close>
          </div>
          <div className="stf2-dialog__body">{children}</div>
          {footer ? <div className="stf2-dialog__foot">{footer}</div> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

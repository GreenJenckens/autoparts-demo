import { KeyRound, LoaderCircle, RefreshCw, UserMinus } from 'lucide-react'

import { ROLE_LABELS, ROLES, can, type Role } from '../../lib/rbac'
import { formatSessionDateTime } from '../../lib/settings-model'
import { describeStaffError } from '../../lib/staff-api'
import {
  STAFF_STATUS_META,
  inviteExpiryLabel,
  isInviteExpired,
  type StaffMemberDto,
} from '../../lib/staff-model'
import {
  StaffV2Alert,
  StaffV2Board,
  StaffV2Hero,
  StaffV2Protect,
  StaffV2RoleCards,
  StaffV2SkeletonRows,
  StaffV2State,
  pluralRu,
  summarizeStaff,
  type StaffSummary,
  type StaffV2ViewState,
} from './StaffV2'

export interface StaffPanelProps {
  members: readonly StaffMemberDto[]
  selfId: string | null
  isPending: boolean
  error: unknown
  actionError: string | null
  notice: string | null
  busyId: string | null
  onRetry: () => void
  onInvite: () => void
  onRoleChange: (member: StaffMemberDto, role: Role) => void
  onResetLink: (member: StaffMemberDto) => void
  onDeactivate: (member: StaffMemberDto) => void
  /** Для hero: кто смотрит экран. В изолированной отрисовке панели может отсутствовать. */
  viewerName?: string
  viewerRole?: Role
  /** Идёт фоновое обновление (refetch) — показываем «обновляем…», список не прячем. */
  isFetching?: boolean
}

function resolveViewState(
  members: readonly StaffMemberDto[],
  isPending: boolean,
  error: unknown,
): StaffV2ViewState {
  if (isPending && members.length === 0) return 'loading'
  if (error) return 'error'
  if (members.length === 0) return 'empty'
  return 'ready'
}

function registryMeta(state: StaffV2ViewState, summary: StaffSummary | null): string {
  if (state === 'loading') return 'загружаем список…'
  if (state === 'error') return 'данные не загружены'
  if (!summary) return ''
  const parts = [
    `${summary.total} ${pluralRu(summary.total, 'запись', 'записи', 'записей')}`,
    `активных ${summary.active}`,
  ]
  if (summary.invited > 0) parts.push(`приглашений ${summary.invited}`)
  return parts.join(' · ')
}

function StaffRow({
  member,
  isSelf,
  busy,
  canManage,
  activeOwners,
  onRoleChange,
  onResetLink,
  onDeactivate,
}: {
  member: StaffMemberDto
  isSelf: boolean
  busy: boolean
  canManage: boolean
  activeOwners: number
  onRoleChange: (member: StaffMemberDto, role: Role) => void
  onResetLink: (member: StaffMemberDto) => void
  onDeactivate: (member: StaffMemberDto) => void
}) {
  const statusMeta = STAFF_STATUS_META[member.status]
  const expiry = member.status === 'invited' ? inviteExpiryLabel(member.inviteExpiresAt) : null
  const expired = member.status === 'invited' && isInviteExpired(member.inviteExpiresAt)

  const roleDisabled = busy || member.status === 'deactivated' || !canManage
  const roleHint = !canManage
    ? 'Нет права staff:manage'
    : member.status === 'deactivated'
      ? 'Роль деактивированного сотрудника изменить нельзя'
      : member.role === 'owner' && member.status === 'active' && activeOwners === 1
        ? 'Последний активный владелец защищён: сервер отклонит понижение роли'
        : undefined

  const resetDisabled = busy || !canManage || member.status !== 'active'
  const resetTitle = !canManage
    ? 'Нет права staff:manage'
    : member.status === 'active'
      ? 'Создать одноразовую ссылку сброса пароля'
      : 'Ссылка сброса доступна только активному сотруднику'

  const deactivateDisabled = busy || !canManage || isSelf || member.status === 'deactivated'
  const deactivateTitle = !canManage
    ? 'Нет права staff:manage'
    : isSelf
      ? 'Нельзя деактивировать собственный аккаунт'
      : member.status === 'deactivated'
        ? 'Сотрудник уже деактивирован'
        : 'Деактивировать сотрудника'

  const actionReason = busy
    ? null
    : !canManage
      ? 'Нет права staff:manage — действие недоступно'
      : member.status === 'deactivated'
        ? 'Сотрудник уже деактивирован — действия недоступны'
        : isSelf
          ? 'Нельзя деактивировать собственный аккаунт'
          : member.status === 'invited'
            ? 'Ссылка сброса доступна только активному сотруднику'
            : null

  return (
    <li className="stf2-row" data-status={member.status} data-role={member.role}>
      <div className="stf2-row__person">
        <div className="stf2-row__name-line">
          <span className="stf2-row__name">{member.name}</span>
          {isSelf ? <span className="stf2-chip stf2-chip--signal">это вы</span> : null}
        </div>
        <p className="stf2-row__email stf2-mono">{member.email}</p>
      </div>

      <div className="stf2-row__cell stf2-row__role">
        <span className="stf2-row__label">Роль</span>
        <select
          aria-label={`Роль сотрудника ${member.name}`}
          className="stf2-select"
          value={member.role}
          onChange={(event) => onRoleChange(member, event.target.value as Role)}
          disabled={roleDisabled}
          title={roleHint}
        >
          {ROLES.map((role) => (
            <option key={role} value={role}>
              {ROLE_LABELS[role]}
            </option>
          ))}
        </select>
        {roleDisabled && roleHint && !busy ? <span className="stf2-row__reason">{roleHint}</span> : null}
      </div>

      <div className="stf2-row__cell stf2-row__status">
        <span className="stf2-row__label">Статус</span>
        <span className={`stf2-chip stf2-chip--${statusMeta.tone}`}>{statusMeta.label}</span>
      </div>

      <div className="stf2-row__cell stf2-row__created">
        <span className="stf2-row__label">Создан</span>
        <span className="stf2-row__value stf2-mono">{formatSessionDateTime(member.createdAt)}</span>
      </div>

      <div className={expiry ? 'stf2-row__cell stf2-row__invite' : 'stf2-row__cell stf2-row__invite stf2-row__invite--empty'}>
        <span className="stf2-row__label">Приглашение</span>
        {expiry ? (
          <span className={expired ? 'stf2-row__value stf2-row__value--expired' : 'stf2-row__value'}>
            {expired ? 'Срок приглашения истёк — создайте новое.' : expiry}
          </span>
        ) : (
          <span className="stf2-row__value stf2-row__value--muted">—</span>
        )}
      </div>

      <div className="stf2-row__cell stf2-row__actions">
        <div className="stf2-row__buttons">
          <button
            type="button"
            className="stf2-btn stf2-btn--secondary stf2-btn--sm"
            onClick={() => onResetLink(member)}
            disabled={resetDisabled}
            title={resetTitle}
            aria-busy={busy || undefined}
          >
            {busy ? (
              <LoaderCircle aria-hidden="true" className="stf2-spin" />
            ) : (
              <KeyRound aria-hidden="true" />
            )}
            Ссылка сброса
          </button>
          <button
            type="button"
            className="stf2-btn stf2-btn--ghost stf2-btn--sm stf2-btn--danger-ghost"
            onClick={() => onDeactivate(member)}
            disabled={deactivateDisabled}
            title={deactivateTitle}
            aria-busy={busy || undefined}
          >
            {busy ? (
              <LoaderCircle aria-hidden="true" className="stf2-spin" />
            ) : (
              <UserMinus aria-hidden="true" />
            )}
            Деактивировать
          </button>
        </div>
        {actionReason ? <span className="stf2-row__reason">{actionReason}</span> : null}
      </div>
    </li>
  )
}

/**
 * Экран «Команда» v2: hero, тёмное табло, реестр сотрудников (desktop-таблица и
 * мобильные карточки на одном DOM без дублей), честные состояния и диалоги действий.
 * Все данные — реальные StaffMemberDto; ничего демонстрационного не подставляется.
 */
export function StaffPanel({
  members,
  selfId,
  isPending,
  error,
  actionError,
  notice,
  busyId,
  onRetry,
  onInvite,
  onRoleChange,
  onResetLink,
  onDeactivate,
  viewerName,
  viewerRole,
  isFetching = false,
}: StaffPanelProps) {
  const state = resolveViewState(members, isPending, error)
  const summary = state === 'ready' || state === 'empty' ? summarizeStaff(members) : null
  const activeOwners = summary?.activeOwners ?? 0
  const canManage = viewerRole === undefined ? true : can(viewerRole, 'staff:manage')
  const canInvite = viewerRole === undefined ? true : can(viewerRole, 'staff:invite')
  const refreshing = isFetching && state === 'ready'

  return (
    <div className="stf2">
      <StaffV2Hero
        state={state}
        members={members}
        viewerName={viewerName}
        viewerRole={viewerRole}
        isPending={isPending}
        isRefreshing={isFetching}
        canInvite={canInvite}
        onRefresh={onRetry}
        onInvite={onInvite}
      />

      <StaffV2Board state={state} members={members} />

      <section className="stf2-sheet" aria-labelledby="staff-registry-title">
        <div className="stf2-sheet__head">
          <div className="stf2-sheet__heading">
            <h2 className="stf2-sheet__title" id="staff-registry-title">
              Сотрудники
            </h2>
            <p className="stf2-sheet__lead">
              Роли, статусы и приглашения компании. Действия доступны владельцу; сервер проверяет права и правила
              заново.
            </p>
          </div>
          <div className="stf2-sheet__meta">
            {refreshing ? <span className="stf2-sheet__fetching">обновляем…</span> : null}
            <span className="stf2-sheet__counts stf2-mono">{registryMeta(state, summary)}</span>
          </div>
        </div>

        {notice ? <StaffV2Alert tone="success" role="status" text={notice} /> : null}
        {actionError ? (
          <StaffV2Alert tone="error" role="alert" title="Действие не выполнено" text={actionError} />
        ) : null}

        <div className="stf2-info" role="note">
          <span className="stf2-info__icon" aria-hidden="true">
            <span className="stf2-info__mark">i</span>
          </span>
          <div className="stf2-info__body">
            <p className="stf2-info__title">Роли и доступ</p>
            <p className="stf2-info__text">
              Роль определяет, какие разделы и действия доступны сотруднику. Смену роли и деактивацию фиксирует Журнал;
              права и правило о последнем активном владельце проверяет сервер. Свой пароль, сессии и 2FA сотрудник
              меняет сам в «Настройках» → «Безопасность».
            </p>
          </div>
        </div>

        {state === 'loading' ? (
          <>
            <StaffV2State
              kind="loading"
              title="Загружаем сотрудников…"
              description="Список придёт из GET /staff; до ответа таблица не показывается."
            />
            <StaffV2SkeletonRows />
          </>
        ) : state === 'error' ? (
          <StaffV2State
            kind="error"
            title="Сотрудники не загружены"
            description={describeStaffError(error)}
            action={
              <button type="button" className="stf2-btn stf2-btn--primary stf2-btn--sm" onClick={onRetry}>
                <RefreshCw aria-hidden="true" />
                Повторить
              </button>
            }
          />
        ) : state === 'empty' ? (
          <StaffV2State
            kind="empty"
            title="Сотрудников нет"
            description="Сервер не вернул сотрудников компании. Пригласите первого сотрудника кнопкой «Пригласить» вверху."
          />
        ) : (
          <div className="stf2-registry">
            <div className="stf2-thead">
              <span>Сотрудник</span>
              <span>Роль</span>
              <span>Статус</span>
              <span>Создан</span>
              <span>Приглашение</span>
              <span className="stf2-thead__actions">Действия</span>
            </div>
            <ul className="stf2-list" aria-label="Список сотрудников">
              {members.map((member) => (
                <StaffRow
                  key={member.id}
                  member={member}
                  isSelf={member.id === selfId}
                  busy={busyId === member.id}
                  canManage={canManage}
                  activeOwners={activeOwners}
                  onRoleChange={onRoleChange}
                  onResetLink={onResetLink}
                  onDeactivate={onDeactivate}
                />
              ))}
            </ul>
          </div>
        )}

        <StaffV2Protect state={state} summary={summary} />

        <p className="stf2-sheet__foot">
          Данные списка — ответ GET /staff: имя, email, роль, статус, дата создания и срок приглашения. Статус 2FA и
          последняя активность сервер в нём не передаёт, поэтому их нет в таблице. Счётчики считаются по загруженному
          списку.
        </p>
      </section>

      <StaffV2RoleCards />
    </div>
  )
}

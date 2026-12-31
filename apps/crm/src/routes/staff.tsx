import { useState } from 'react'

import { RequirePermission } from '../components/RequirePermission'
import { StaffPanel } from '../features/staff/StaffPanel'
import {
  DeactivateStaffDialog,
  InviteStaffDialog,
  OneTimeLinkDialog,
} from '../features/staff/StaffDialogs'
import {
  useChangeStaffRoleMutation,
  useCreateResetLinkMutation,
  useDeactivateStaffMutation,
  useInviteStaffMutation,
  useStaffQuery,
} from '../features/staff/queries'
import { describeStaffError, type EmailDeliveryStatus } from '../lib/staff-api'
import { deliveryOutcome, inviteExpiryLabel, inviteLink, resetLink, type StaffMemberDto } from '../lib/staff-model'
import { formatSessionDateTime } from '../lib/settings-model'
import { useSession } from '../lib/session'

/** Notice для ссылки сброса: статусы те же, но текст не называет её приглашением. */
function resetDeliveryNotice(status: EmailDeliveryStatus | null | undefined, email: string): string {
  if (status === 'sent') return `Письмо отправлено на ${email}.`
  if (status === 'not_configured') return 'Почта не настроена: ссылка сброса создана, но письмо не отправлено.'
  if (status === 'failed') return 'Письмо не отправлено: ссылку нужно передать вручную.'
  return 'Ссылка сброса создана, но автоматическая отправка недоступна.'
}

interface LinkDialogState {
  title: string
  description: string
  link: string
  expiresLabel: string | null
  warning: string
}

export function StaffScreen() {
  const session = useSession()
  const staffQuery = useStaffQuery()
  const inviteStaff = useInviteStaffMutation()
  const changeRole = useChangeStaffRoleMutation()
  const deactivate = useDeactivateStaffMutation()
  const createResetLink = useCreateResetLinkMutation()

  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteError, setInviteError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [deactivateTarget, setDeactivateTarget] = useState<StaffMemberDto | null>(null)
  const [deactivateError, setDeactivateError] = useState<string | null>(null)
  const [linkDialog, setLinkDialog] = useState<LinkDialogState | null>(null)

  const selfId = session.status === 'authenticated' ? session.user.id : null
  const viewerName = session.status === 'authenticated' ? session.user.name : undefined
  const viewerRole = session.status === 'authenticated' ? session.user.role : undefined
  const origin = typeof window !== 'undefined' ? window.location.origin : ''

  return (
    <>
      <StaffPanel
        members={staffQuery.data ?? []}
        selfId={selfId}
        viewerName={viewerName}
        viewerRole={viewerRole}
        isFetching={staffQuery.isFetching}
        isPending={staffQuery.isPending}
        error={staffQuery.error}
        actionError={actionError}
        notice={notice}
        busyId={busyId}
        onRetry={() => void staffQuery.refetch()}
        onInvite={() => {
          setInviteError(null)
          setInviteOpen(true)
        }}
        onRoleChange={(member, role) => {
          setActionError(null)
          setNotice(null)
          setBusyId(member.id)
          changeRole.mutate(
            { id: member.id, role },
            {
              onSuccess: (updated) => {
                setNotice(`Роль сотрудника ${updated.name} изменена.`)
              },
              onError: (error) => setActionError(describeStaffError(error)),
              onSettled: () => setBusyId(null),
            },
          )
        }}
        onResetLink={(member) => {
          setActionError(null)
          setNotice(null)
          setBusyId(member.id)
          createResetLink.mutate({ id: member.id, sendEmail: true }, {
            onSuccess: (issued) => {
              const outcome = deliveryOutcome(issued.emailDelivery?.status, issued.user.email, issued.emailDelivery?.error)
              setNotice(resetDeliveryNotice(issued.emailDelivery?.status, issued.user.email))
              if (outcome.sent) {
                setLinkDialog(null)
                return
              }
              setLinkDialog({
                title: 'Ссылка сброса пароля',
                description: `Одноразовая ссылка для сотрудника: ${issued.user.name}. ${outcome.fallbackReason ?? 'Передайте её сотруднику лично.'}`,
                link: resetLink(origin, issued.resetToken),
                expiresLabel: issued.expiresAt
                  ? `Ссылка действует до ${formatSessionDateTime(issued.expiresAt)}`
                  : null,
                warning: 'Ссылка сброса показывается один раз',
              })
            },
            onError: (error) => setActionError(describeStaffError(error)),
            onSettled: () => setBusyId(null),
          })
        }}
        onDeactivate={(member) => {
          setDeactivateError(null)
          setDeactivateTarget(member)
        }}
      />

      <InviteStaffDialog
        open={inviteOpen}
        onOpenChange={(open) => {
          if (!open) setInviteOpen(false)
        }}
        pending={inviteStaff.isPending}
        error={inviteError}
        onSubmit={(input) => {
          setInviteError(null)
          inviteStaff.mutate(input, {
            onSuccess: (invited) => {
              setInviteOpen(false)
              const outcome = deliveryOutcome(invited.emailDelivery?.status, invited.user.email, invited.emailDelivery?.error)
              setNotice(outcome.notice)
              if (outcome.sent) {
                setLinkDialog(null)
                return
              }
              setLinkDialog({
                title: 'Ссылка приглашения',
                description: `Ссылка для ${invited.user.email}. ${outcome.fallbackReason ?? 'Передайте её сотруднику вручную.'}`,
                link: inviteLink(origin, invited.inviteToken),
                expiresLabel: inviteExpiryLabel(invited.inviteExpiresAt),
                warning: 'Ссылка приглашения показывается один раз',
              })
            },
            onError: (error) => setInviteError(describeStaffError(error)),
          })
        }}
      />

      <OneTimeLinkDialog
        open={linkDialog !== null}
        onOpenChange={(open) => {
          if (!open) setLinkDialog(null)
        }}
        title={linkDialog?.title ?? ''}
        description={linkDialog?.description ?? ''}
        link={linkDialog?.link ?? ''}
        expiresLabel={linkDialog?.expiresLabel ?? null}
        warning={linkDialog?.warning ?? ''}
      />

      <DeactivateStaffDialog
        open={deactivateTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeactivateTarget(null)
        }}
        memberName={deactivateTarget?.name ?? ''}
        memberEmail={deactivateTarget?.email ?? ''}
        pending={deactivate.isPending}
        error={deactivateError}
        onConfirm={() => {
          if (!deactivateTarget) return
          const target = deactivateTarget
          setDeactivateError(null)
          deactivate.mutate(target.id, {
            onSuccess: () => {
              setDeactivateTarget(null)
              setNotice(`Сотрудник ${target.name} деактивирован, сессии завершены.`)
            },
            onError: (error) => setDeactivateError(describeStaffError(error)),
          })
        }}
      />
    </>
  )
}

/** /staff — сотрудники компании (staff:read; управление — staff:manage). */
export function StaffPage() {
  return (
    <RequirePermission permission="staff:read">
      <StaffScreen />
    </RequirePermission>
  )
}

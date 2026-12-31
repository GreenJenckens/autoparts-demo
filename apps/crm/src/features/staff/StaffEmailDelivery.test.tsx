import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { EmailDeliveryDto } from '../../lib/staff-api'

const mocks = vi.hoisted(() => ({
  delivery: { status: 'sent' } as EmailDeliveryDto,
  mutate: vi.fn(),
}))

vi.mock('../../lib/session', () => ({
  useSession: () => ({ status: 'authenticated', user: { id: 'u1', role: 'owner' } }),
}))
vi.mock('../staff/StaffPanel', () => ({
  StaffPanel: ({ onInvite, onResetLink, notice, actionError }: {
    onInvite: () => void
    onResetLink: (member: { id: string; name: string; email: string }) => void
    notice: string | null
    actionError: string | null
  }) => (
    <div>
      <button type="button" onClick={onInvite}>Открыть приглашение</button>
      <button type="button" onClick={() => onResetLink({ id: 'u2', name: 'Пётр', email: 'fixture-392@example.test' })}>Открыть сброс</button>
      {notice ? <p role="status">{notice}</p> : null}
      {actionError ? <p role="alert">{actionError}</p> : null}
    </div>
  ),
}))
vi.mock('../staff/queries', () => ({
  useStaffQuery: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
  useInviteStaffMutation: () => ({
    isPending: false,
    mutate: mocks.mutate,
  }),
  useChangeStaffRoleMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useDeactivateStaffMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useCreateResetLinkMutation: () => ({
    isPending: false,
    mutate: (_input: unknown, options: { onSuccess?: (value: unknown) => void }) =>
      options.onSuccess?.({ user: { id: 'u2', name: 'Пётр', email: 'fixture-392@example.test', role: 'manager', status: 'active', createdAt: '', inviteExpiresAt: null }, resetToken: 'tok-reset', expiresAt: '2099-01-01T00:00:00Z', emailDelivery: mocks.delivery }),
  }),
}))

import { StaffScreen } from '../../routes/staff'

beforeEach(() => {
  mocks.delivery = { status: 'sent' }
  mocks.mutate.mockReset().mockImplementation((_input: unknown, options: { onSuccess?: (value: unknown) => void }) => {
    options.onSuccess?.({ user: { id: 'u2', name: 'Пётр', email: 'fixture-392@example.test', role: 'manager', status: 'invited', createdAt: '', inviteExpiresAt: null }, inviteToken: 'tok-invite', inviteExpiresAt: '2099-01-01T00:00:00Z', emailDelivery: mocks.delivery })
  })
})

afterEach(() => cleanup())

async function invite(): Promise<void> {
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Открыть приглашение' }))
  const dialog = await screen.findByRole('dialog')
  await user.type(within(dialog).getByLabelText(/Email сотрудника/), 'fixture-392@example.test')
  await user.click(within(dialog).getByRole('button', { name: /Создать приглашение/ }))
  expect(mocks.mutate).toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Пригласить сотрудника' })).toBeNull())
}

describe('Сотрудники: email-доставка приглашения', () => {
  it('sent → notice «Письмо отправлено», диалог ссылки не показывается', async () => {
    render(<StaffScreen />)
    await invite()
    expect(screen.getByText(/Письмо отправлено на fixture-392@example.test/)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Ссылка приглашения' })).toBeNull()
  })

  it('failed → показывается ручная ссылка с причиной SMTP', async () => {
    mocks.delivery = { status: 'failed', error: 'SMTP 535 auth failed' }
    render(<StaffScreen />)
    await invite()
    expect(screen.getByRole('heading', { name: 'Ссылка приглашения' })).toBeTruthy()
    expect(screen.getByText(/SMTP 535 auth failed/)).toBeTruthy()
  })

  it('not_configured → показывается ручная ссылка с причиной «Почта не настроена»', async () => {
    mocks.delivery = { status: 'not_configured' }
    render(<StaffScreen />)
    await invite()
    expect(screen.getByText(/Почта не настроена — передайте ссылку/)).toBeTruthy()
  })
})

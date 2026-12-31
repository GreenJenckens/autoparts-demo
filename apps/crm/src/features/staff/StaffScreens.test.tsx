import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { StaffMemberDto } from '../../lib/staff-model'
import { DeactivateStaffDialog, InviteStaffDialog, OneTimeLinkDialog } from './StaffDialogs'
import { StaffPanel } from './StaffPanel'

afterEach(() => {
  cleanup()
})

function makeMember(overrides: Partial<StaffMemberDto> = {}): StaffMemberDto {
  return {
    id: 'u1',
    email: 'fixture-76@example.test',
    name: 'Иван Владелец',
    role: 'owner',
    status: 'active',
    createdAt: '2026-11-01T08:00:00.000Z',
    inviteExpiresAt: null,
    ...overrides,
  }
}

const panelProps = {
  members: [
    makeMember(),
    makeMember({
      id: 'u2',
      email: 'fixture-335@example.test',
      name: 'Пётр Менеджер',
      role: 'manager',
      status: 'invited',
      inviteExpiresAt: '2099-11-13T08:00:00.000Z',
    }),
    makeMember({
      id: 'u3',
      email: 'fixture-5@example.test',
      name: 'Анна Бухгалтер',
      role: 'accountant',
      status: 'deactivated',
    }),
  ],
  selfId: 'u1',
  isPending: false,
  error: null,
  actionError: null,
  notice: null,
  busyId: null,
  onRetry: () => undefined,
  onInvite: () => undefined,
  onRoleChange: () => undefined,
  onResetLink: () => undefined,
  onDeactivate: () => undefined,
}

describe('StaffPanel: список, роли и действия', () => {
  it('показывает имя, email, роль, статус и срок приглашения', () => {
    render(<StaffPanel {...panelProps} />)
    expect(screen.getByText('Пётр Менеджер')).toBeTruthy()
    expect(screen.getByText('fixture-335@example.test')).toBeTruthy()
    expect(screen.getByText('приглашён')).toBeTruthy()
    expect(screen.getByText(/Приглашение действует до/)).toBeTruthy()
    expect(screen.getByText('это вы')).toBeTruthy()
  })

  it('«Пригласить» открывает приглашение (обработчик), смена роли передаёт сотрудника', async () => {
    const user = userEvent.setup()
    const onInvite = vi.fn()
    const onRoleChange = vi.fn()
    render(<StaffPanel {...panelProps} onInvite={onInvite} onRoleChange={onRoleChange} />)

    await user.click(screen.getByRole('button', { name: /Пригласить/ }))
    expect(onInvite).toHaveBeenCalledTimes(1)

    const roleSelect = screen.getByLabelText('Роль сотрудника Пётр Менеджер')
    await user.selectOptions(roleSelect, 'accountant')
    expect(onRoleChange).toHaveBeenCalledWith(expect.objectContaining({ id: 'u2' }), 'accountant')
  })

  it('нельзя деактивировать себя и уже деактивированного; ссылка сброса только активному', () => {
    render(<StaffPanel {...panelProps} />)
    const deactivateButtons = screen.getAllByRole('button', { name: /Деактивировать/ })
    expect(deactivateButtons).toHaveLength(3)
    expect((deactivateButtons[0] as HTMLButtonElement).disabled).toBe(true) // это вы
    expect((deactivateButtons[2] as HTMLButtonElement).disabled).toBe(true) // уже деактивирован
    expect((deactivateButtons[1] as HTMLButtonElement).disabled).toBe(false)

    const resetButtons = screen.getAllByRole('button', { name: /Ссылка сброса/ })
    expect((resetButtons[1] as HTMLButtonElement).disabled).toBe(true) // приглашённый
    expect((resetButtons[0] as HTMLButtonElement).disabled).toBe(false) // активный
  })

  it('ошибка действия показывается честно', () => {
    render(<StaffPanel {...panelProps} actionError="Нельзя понизить последнего владельца компании" />)
    expect(screen.getByText('Действие не выполнено')).toBeTruthy()
    expect(screen.getByText(/последнего владельца/)).toBeTruthy()
  })
})

describe('InviteStaffDialog: валидация и отправка', () => {
  it('невалидный email не отправляется', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<InviteStaffDialog open onOpenChange={() => undefined} pending={false} error={null} onSubmit={onSubmit} />)

    await user.type(screen.getByLabelText(/Email сотрудника/), 'nope')
    await user.click(screen.getByRole('button', { name: /Создать приглашение/ }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('Похоже, это не email')).toBeTruthy()
  })

  it('чекбокс «Отправить приглашение на email» включён по умолчанию и передаётся', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<InviteStaffDialog open onOpenChange={() => undefined} pending={false} error={null} onSubmit={onSubmit} />)
    const checkbox = screen.getByLabelText('Отправить приглашение на email') as HTMLInputElement
    expect(checkbox.checked).toBe(true)
    await user.type(screen.getByLabelText(/Email сотрудника/), 'fixture-333@example.test')
    await user.click(checkbox)
    await user.click(screen.getByRole('button', { name: /Создать приглашение/ }))
    expect(onSubmit).toHaveBeenCalledWith({ email: 'fixture-333@example.test', role: 'manager', sendEmail: false })
  })

  it('корректный email и роль уходят на сервер', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<InviteStaffDialog open onOpenChange={() => undefined} pending={false} error={null} onSubmit={onSubmit} />)

    await user.type(screen.getByLabelText(/Email сотрудника/), 'fixture-356@example.test')
    await user.selectOptions(screen.getByLabelText(/^Роль/), 'accountant')
    await user.click(screen.getByRole('button', { name: /Создать приглашение/ }))
    expect(onSubmit).toHaveBeenCalledWith({ email: 'fixture-356@example.test', role: 'accountant', sendEmail: true })
  })
})

describe('OneTimeLinkDialog: ссылка показывается один раз', () => {
  it('показывает ссылку, срок и честное предупреждение', () => {
    render(
      <OneTimeLinkDialog
        open
        onOpenChange={() => undefined}
        title="Ссылка приглашения"
        description="Ссылка для сотрудника"
        link="http://127.0.0.1:5173/invite/token-123"
        expiresLabel="Приглашение действует до 13.11.2026, 14:05"
        warning="Ссылка приглашения показывается один раз"
      />,
    )
    expect(screen.getByText('http://127.0.0.1:5173/invite/token-123')).toBeTruthy()
    expect(screen.getByText(/показывается один раз/)).toBeTruthy()
    expect(screen.getByText(/Письмо не отправлено автоматически/)).toBeTruthy()
  })

  it('копирование в буфер обмена подтверждается честно', async () => {
    const user = userEvent.setup()
    render(
      <OneTimeLinkDialog
        open
        onOpenChange={() => undefined}
        title="Ссылка"
        description="Описание"
        link="http://127.0.0.1:5173/reset/token"
        expiresLabel={null}
        warning="Ссылка показывается один раз"
      />,
    )
    await user.click(screen.getByRole('button', { name: /Скопировать ссылку/ }))
    await waitFor(() => {
      expect(screen.getByText('Скопировано')).toBeTruthy()
    })
    expect(screen.queryByText('Не удалось скопировать автоматически')).toBeNull()
  })
})

describe('DeactivateStaffDialog: подтверждение', () => {
  it('показывает сотрудника и вызывает подтверждение', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(
      <DeactivateStaffDialog
        open
        onOpenChange={() => undefined}
        memberName="Пётр Менеджер"
        memberEmail="fixture-335@example.test"
        pending={false}
        error={null}
        onConfirm={onConfirm}
      />,
    )
    expect(screen.getByText(/Пётр Менеджер/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /^Деактивировать$/ }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})

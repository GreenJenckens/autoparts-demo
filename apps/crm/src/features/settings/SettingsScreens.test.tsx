import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CompanyDto } from '../../lib/company-api'
import { emptyCompanyForm } from '../../lib/company-model'
import type { SessionDto } from '../../lib/settings-model'
import { visibleSettingsTabs } from '../../lib/settings-model'
import { CompanyTab } from './CompanyTab'
import { SessionsTab } from './SessionsTab'
import { SettingsTabs } from './SettingsTabs'

afterEach(() => {
  cleanup()
})

function makeCompany(overrides: Partial<CompanyDto> = {}): CompanyDto {
  return {
    id: 'c1',
    name: 'AutoParts Demo',
    legalForm: 'ooo',
    fullName: null,
    inn: null,
    kpp: null,
    ogrn: null,
    ogrnip: null,
    legalAddress: null,
    actualAddress: null,
    phone: null,
    email: null,
    website: null,
    bankName: null,
    bankBik: null,
    bankAccount: null,
    bankCorrAccount: null,
    signatoryName: null,
    signatoryTitle: null,
    timezone: 'Etc/GMT-6',
    version: 5,
    updatedAt: '2026-11-06T08:00:00.000Z',
    ...overrides,
  }
}

const noopProps = {
  saving: false,
  saveError: null,
  conflict: false,
  reloading: false,
  notice: null,
  onReload: () => undefined,
  onSave: () => undefined,
}

describe('SettingsTabs: вкладки по правам', () => {
  it('владелец видит 9 вкладок и может переключиться', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<SettingsTabs tabs={visibleSettingsTabs('owner')} active="company" onChange={onChange} />)

    expect(screen.getAllByRole('tab')).toHaveLength(9)
    expect(screen.getByRole('tab', { name: 'Компания' }).getAttribute('aria-selected')).toBe('true')
    await user.click(screen.getByRole('tab', { name: 'Профиль' }))
    expect(onChange).toHaveBeenCalledWith('profile')
  })

  it('roving tabindex: стрелки/Home/End переключают вкладки и фокус', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<SettingsTabs tabs={visibleSettingsTabs('owner')} active="company" onChange={onChange} />)
    const tabs = screen.getAllByRole('tab')
    expect(tabs[0]?.getAttribute('tabindex')).toBe('0')
    expect(tabs[1]?.getAttribute('tabindex')).toBe('-1')
    tabs[0]?.focus()
    await user.keyboard('{ArrowRight}')
    expect(onChange).toHaveBeenLastCalledWith('profile')
    await user.keyboard('{End}')
    expect(onChange).toHaveBeenLastCalledWith('accounting')
    await user.keyboard('{Home}')
    expect(onChange).toHaveBeenLastCalledWith('company')
  })

  it('менеджер не видит админские вкладки', () => {
    render(<SettingsTabs tabs={visibleSettingsTabs('manager')} active="profile" onChange={() => undefined} />)
    expect(screen.getAllByRole('tab')).toHaveLength(3)
    expect(screen.queryByRole('tab', { name: 'Компания' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'API-ключи' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'Сессии' })).toBeTruthy()
  })
})

describe('CompanyTab: форма ООО и конфликт версии', () => {
  it('невалидный ИНН не отправляется: ошибка у поля, onSave не вызван', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<CompanyTab company={makeCompany()} {...noopProps} onSave={onSave} />)

    const inn = screen.getByLabelText('ИНН')
    await user.type(inn, '123456789012')
    await user.click(screen.getByRole('button', { name: /Сохранить изменения/ }))

    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText(/ИНН организации — 10 цифр/)).toBeTruthy()
  })

  it('изменённое название отправляется частичным PATCH с expectedVersion', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<CompanyTab company={makeCompany({ version: 9 })} {...noopProps} onSave={onSave} />)

    const name = screen.getByLabelText('Краткое название')
    await user.clear(name)
    await user.type(name, 'AutoParts Demo Примероград')
    await user.click(screen.getByRole('button', { name: /Сохранить изменения/ }))

    expect(onSave).toHaveBeenCalledTimes(1)
    const patch = onSave.mock.calls[0]?.[0] as { fields: Record<string, unknown>; expectedVersion: number }
    expect(patch.fields).toEqual({ name: 'AutoParts Demo Примероград' })
    expect(patch.expectedVersion).toBe(9)
  })

  it('переключение на ИП показывает поля ИП и убирает КПП/ОГРН', async () => {
    const user = userEvent.setup()
    render(<CompanyTab company={makeCompany()} {...noopProps} />)

    expect(screen.queryByLabelText('ОГРНИП')).toBeNull()
    await user.selectOptions(screen.getByLabelText('Правовая форма'), 'ip')
    expect(screen.getByLabelText('ОГРНИП')).toBeTruthy()
    expect(screen.queryByLabelText('КПП')).toBeNull()
    expect(screen.queryByLabelText('ОГРН')).toBeNull()
  })

  it('конфликт версии: сообщение и кнопка «Обновить данные»', async () => {
    const user = userEvent.setup()
    const onReload = vi.fn()
    render(
      <CompanyTab
        company={makeCompany()}
        {...noopProps}
        conflict
        saveError="Данные компании уже изменил другой сотрудник. Нажмите «Обновить данные»."
        onReload={onReload}
      />,
    )

    expect(screen.getByText('Версия реквизитов устарела')).toBeTruthy()
    const reloadButtons = screen.getAllByRole('button', { name: /Обновить данные/ })
    expect(reloadButtons.length).toBe(2) // в сообщении о конфликте и внизу формы
    await user.click(reloadButtons[0] as HTMLElement)
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('пустая форма с названием — валидный черновик (не блокируется)', () => {
    const company = makeCompany({ ...emptyCompanyForm(), version: 1 })
    render(<CompanyTab company={company} {...noopProps} />)
    expect(screen.getByRole('button', { name: /Сохранить изменения/ })).toBeTruthy()
  })
})

describe('SessionsTab: список, текущая сессия и отзыв', () => {
  const sessions: SessionDto[] = [
    {
      id: 's1',
      createdAt: '2026-11-06T08:00:00.000Z',
      expiresAt: '2026-11-13T08:00:00.000Z',
      ip: '127.0.0.1',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36',
      current: true,
    },
    {
      id: 's2',
      createdAt: '2026-11-05T08:00:00.000Z',
      expiresAt: null,
      ip: '10.42.0.32',
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0',
      current: false,
    },
  ]

  const baseProps = {
    sessions,
    isPending: false,
    error: null,
    actionError: null,
    notice: null,
    revokingId: null,
    revokingOthers: false,
    onRetry: () => undefined,
    onRevoke: () => undefined,
    onRevokeOthers: () => undefined,
  }

  it('показывает дату, IP, браузер и метку текущей сессии', () => {
    render(<SessionsTab {...baseProps} />)
    expect(screen.getByText('Chrome · Windows')).toBeTruthy()
    expect(screen.getByText('Firefox · Linux')).toBeTruthy()
    expect(screen.getByText('текущая')).toBeTruthy()
    expect(screen.getByText(/IP: 127\.0\.0\.1/)).toBeTruthy()
    expect(screen.getByText(/IP: 10\.42\.0\.32/)).toBeTruthy()
  })

  it('отзыв доступен только для чужой сессии; текущая — через выход', () => {
    render(<SessionsTab {...baseProps} />)
    expect(screen.getAllByRole('button', { name: /Завершить/ })).toHaveLength(2) // одна сессия + «остальные»
    expect(screen.getByText(/нельзя отозвать/)).toBeTruthy()
  })

  it('клик по «Завершить» передаёт сессию, а не текущую', async () => {
    const user = userEvent.setup()
    const onRevoke = vi.fn()
    render(<SessionsTab {...baseProps} onRevoke={onRevoke} />)
    const revokeButtons = screen.getAllByRole('button', { name: /^Завершить$/ })
    expect(revokeButtons).toHaveLength(1)
    await user.click(revokeButtons[0] as HTMLElement)
    expect(onRevoke).toHaveBeenCalledWith(expect.objectContaining({ id: 's2' }))
  })

  it('пустой список — честное «Сессий нет», ошибка — «Сессии не загружены»', () => {
    const { rerender } = render(<SessionsTab {...baseProps} sessions={[]} />)
    expect(screen.getByText('Сессий нет')).toBeTruthy()

    rerender(<SessionsTab {...baseProps} sessions={[]} error={new Error('boom')} />)
    expect(screen.getByText('Сессии не загружены')).toBeTruthy()
  })

  it('«Завершить остальные» показывает количество и вызывает обработчик', async () => {
    const user = userEvent.setup()
    const onRevokeOthers = vi.fn()
    render(<SessionsTab {...baseProps} onRevokeOthers={onRevokeOthers} />)
    const button = screen.getByRole('button', { name: /Завершить остальные \(1\)/ })
    await user.click(button)
    expect(onRevokeOthers).toHaveBeenCalledTimes(1)
  })
})

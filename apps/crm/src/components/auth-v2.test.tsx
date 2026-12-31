import { cleanup, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children?: ReactNode }) => <a href={to}>{children}</a>,
}))

import { AuthInvalidLinkScreen, AuthNotice } from './auth-v2'

afterEach(() => {
  cleanup()
})

describe('AuthInvalidLinkScreen: доступное терминальное состояние', () => {
  it('для приглашения объявляет состояние один раз и переводит фокус на H1', async () => {
    render(<AuthInvalidLinkScreen kind="invite" />)

    const heading = screen.getByRole('heading', { level: 1, name: 'Приглашение недействительно' })
    expect(heading.getAttribute('tabindex')).toBe('-1')

    const alerts = screen.getAllByRole('alert')
    expect(alerts).toHaveLength(1)
    expect(alerts[0]?.contains(heading)).toBe(true)
    expect(screen.queryAllByRole('alert')).toHaveLength(1)

    await waitFor(() => {
      expect(document.activeElement).toBe(heading)
    })

    expect(screen.getByRole('link', { name: 'Перейти ко входу' }).getAttribute('href')).toBe('/login')
    expect(screen.getByRole('link', { name: 'На главную' }).getAttribute('href')).toBe('/')
  })

  it('для сброса пароля сохраняет свой H1, фокус и единственный alert', async () => {
    render(<AuthInvalidLinkScreen kind="reset" />)

    const heading = screen.getByRole('heading', { level: 1, name: 'Ссылка сброса недействительна' })
    expect(heading.getAttribute('tabindex')).toBe('-1')
    expect(screen.getAllByRole('alert')).toHaveLength(1)

    await waitFor(() => {
      expect(document.activeElement).toBe(heading)
    })

    expect(screen.getByRole('link', { name: 'Перейти ко входу' }).getAttribute('href')).toBe('/login')
    expect(screen.getByRole('link', { name: 'На главную' }).getAttribute('href')).toBe('/')
  })
})

describe('AuthNotice: существующий live-region без дублирования', () => {
  it('ошибка остаётся единственным role="alert" без лишнего aria-live', () => {
    const { container } = render(
      <AuthNotice tone="error" title="Не удалось войти">
        Проверьте данные
      </AuthNotice>,
    )

    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert').textContent).toContain('Не удалось войти')
    expect(container.querySelectorAll('[aria-live="assertive"]')).toHaveLength(0)
  })
})

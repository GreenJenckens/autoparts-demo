import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'manager' | 'accountant',
}))

vi.mock('../lib/session', () => ({
  useSession: () => ({ status: 'authenticated', user: { role: hoisted.role } }),
}))

vi.mock('../features/ai-selection/AiSelectionPage', async () => {
  const { createElement } = await import('react')
  return { AiSelectionPage: () => createElement('div', null, 'Экран ИИ-подбора') }
})

vi.mock('@tanstack/react-router', async () => {
  const { createElement } = await import('react')
  return {
    Link: ({ to, children, ...rest }: { to: string; children?: ReactNode; [key: string]: unknown }) =>
      createElement('a', { href: to, ...rest }, children),
  }
})

import { AiSelectionPage } from './ai-selection'

afterEach(() => {
  cleanup()
})

describe('/ai-selection: маршрутная обёртка RequirePermission catalog:read', () => {
  it.each(['owner', 'manager'] as const)('%s с catalog:read видит экран', (role) => {
    hoisted.role = role
    render(<AiSelectionPage />)
    expect(screen.getByText('Экран ИИ-подбора')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Нет доступа к разделу' })).toBeNull()
  })

  it('бухгалтер без catalog:read видит «Нет доступа к разделу», а не форму ИИ', () => {
    hoisted.role = 'accountant'
    render(<AiSelectionPage />)
    expect(screen.getByRole('heading', { name: 'Нет доступа к разделу' })).toBeTruthy()
    expect(screen.queryByText('Экран ИИ-подбора')).toBeNull()
  })
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children?: ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
  useRouterState: () => '/login',
}))

vi.mock('../lib/session', () => ({
  useSession: () => ({ status: 'anonymous' as const }),
  loginWithPassword: vi.fn(),
  loginWithTotp: vi.fn(),
  refreshSession: vi.fn(),
}))

import { setupStatusQueryOptions } from '../lib/query-client'
import { LoginPage } from './login'

afterEach(() => {
  cleanup()
})

function renderLogin(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <LoginPage />
    </QueryClientProvider>,
  )
}

function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  })
}

describe('LoginPage: CTA первичной настройки по кэшу setupStatus', () => {
  it('без подтверждённого статуса не показывает ссылку первого запуска', () => {
    renderLogin(newClient())

    expect(screen.queryByRole('link', { name: /Первый запуск/ })).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'Вход в смену' })).toBeTruthy()
  })

  it('при уже созданной компании скрывает CTA, сохраняя вход и восстановление пароля', () => {
    const client = newClient()
    client.setQueryData(setupStatusQueryOptions().queryKey, { companyExists: true })
    renderLogin(client)

    expect(screen.queryByRole('link', { name: /Первый запуск/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Войти' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Забыли пароль?' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'Вход в смену' })).toBeTruthy()
  })

  it('если в кэше компания ещё не создана — CTA остаётся', () => {
    const client = newClient()
    client.setQueryData(setupStatusQueryOptions().queryKey, { companyExists: false })
    renderLogin(client)

    expect(screen.getByRole('link', { name: 'Первый запуск? Создать компанию и владельца' })).toBeTruthy()
  })

  it('после заполнения кэша guard /setup и возврата на /login скрывает CTA', () => {
    const client = newClient()
    const { rerender } = renderLogin(client)
    expect(screen.queryByRole('link', { name: /Первый запуск/ })).toBeNull()

    client.setQueryData(setupStatusQueryOptions().queryKey, { companyExists: true })
    rerender(
      <QueryClientProvider client={client}>
        <LoginPage />
      </QueryClientProvider>,
    )
    expect(screen.queryByRole('link', { name: /Первый запуск/ })).toBeNull()
  })
})

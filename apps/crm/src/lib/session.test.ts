import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { queryClient } from './query-client'
import {
  ensureSession,
  getSessionSnapshot,
  normalizeSession,
  resetSession,
  updateSessionCompany,
  updateSessionUser,
} from './session'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function mockAuthMe(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        jsonResponse({
          user: { id: 'u1', email: 'fixture-76@example.test', name: 'Иван', role: 'owner', status: 'active' },
          company: { id: 'c1', name: 'AutoParts Demo', inn: '5503012345' },
        }),
      ),
    ),
  )
}

beforeEach(() => {
  resetSession()
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetSession()
})

describe('нормализация сессии', () => {
  it('принимает корректный /auth/me', () => {
    const state = normalizeSession({
      user: { id: 'u1', email: 'fixture-76@example.test', name: 'Иван', role: 'manager' },
      company: { id: 'c1', name: 'AutoParts Demo', inn: null },
    })
    expect(state.status).toBe('authenticated')
    if (state.status === 'authenticated') {
      expect(state.user.role).toBe('manager')
      expect(state.company.name).toBe('AutoParts Demo')
    }
  })

  it('неизвестную роль не угадывает', () => {
    const state = normalizeSession({
      user: { id: 'u1', email: 'fixture-76@example.test', name: 'Иван', role: 'admin' },
      company: { id: 'c1', name: 'AutoParts Demo' },
    })
    expect(state.status).toBe('unavailable')
  })
})

describe('точечное обновление сессии после настроек', () => {
  it('обновляет имя/email пользователя без перезапроса /auth/me', async () => {
    mockAuthMe()
    await ensureSession(true)
    expect(getSessionSnapshot().status).toBe('authenticated')

    updateSessionUser({ name: 'Иван Петров', email: 'fixture-356@example.test' })
    const state = getSessionSnapshot()
    expect(state.status).toBe('authenticated')
    if (state.status === 'authenticated') {
      expect(state.user.name).toBe('Иван Петров')
      expect(state.user.email).toBe('fixture-356@example.test')
      // Роль и компания не теряются при точечном обновлении.
      expect(state.user.role).toBe('owner')
      expect(state.company.name).toBe('AutoParts Demo')
    }
  })

  it('обновляет компанию (название/ИНН) для оболочки', async () => {
    mockAuthMe()
    await ensureSession(true)

    updateSessionCompany({ name: 'AutoParts Demo Примероград', inn: '5503012345' })
    const state = getSessionSnapshot()
    expect(state.status).toBe('authenticated')
    if (state.status === 'authenticated') {
      expect(state.company.name).toBe('AutoParts Demo Примероград')
      expect(state.company.inn).toBe('5503012345')
    }
  })

  it('без сессии обновления ничего не ломают (no-op)', () => {
    resetSession()
    updateSessionUser({ name: 'X' })
    updateSessionCompany({ name: 'Y' })
    expect(getSessionSnapshot().status).toBe('anonymous')
  })
})


describe('граница кэша между сессиями', () => {
  it('после выхода данные и опоздавшие callbacks старого клиента изолированы', async () => {
    mockAuthMe()
    await ensureSession(true)
    const previous = queryClient
    previous.setQueryData(['list'], ['synthetic'])
    resetSession()
    previous.setQueryData(['list'], ['late update'])
    expect(queryClient).not.toBe(previous)
    expect(queryClient.getQueryData(['list'])).toBeUndefined()
  })

  it('поздний ответ /auth/me не отменяет выход', async () => {
    let finish!: (r: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish = resolve })))
    const pending = ensureSession(true)
    resetSession()
    finish(jsonResponse({ user: { id:'old',email:'test@example.test',name:'Test',role:'owner' }, company:{ id:'test',name:'Test' } }))
    await pending
    expect(getSessionSnapshot().status).toBe('anonymous')
  })
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
}))

vi.mock('./avito-progress-api', async (importOriginal) => {
  const original = await importOriginal<typeof import('./avito-progress-api')>()
  return { ...original, fetchAvitoPhotoProgress: mocks.fetch }
})

import { useAvitoPhotoProgressQuery } from './queries'

const PROGRESS = {
  totalPairs: 10, found: 5, notFound: 3, missing: 2, coveragePercent: 50,
  bySource: { library: 2, supplier: 1, google: 1, yandex: 1 },
  lastFetchedAt: null, lastActivityAt: null, recent: [], feed: null,
}

afterEach(() => {
  vi.useRealTimers()
  mocks.fetch.mockReset()
})

describe('useAvitoPhotoProgressQuery: автообновление', () => {
  it('опрашивает эндпоинт раз в 15 секунд, пока вкладка открыта', async () => {
    vi.useFakeTimers()
    mocks.fetch.mockResolvedValue(PROGRESS)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useAvitoPhotoProgressQuery(true), { wrapper })

    await act(async () => { await Promise.resolve() })
    expect(mocks.fetch).toHaveBeenCalledTimes(1)

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    await act(async () => { await Promise.resolve() })
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
  })

  it('при закрытой вкладке (enabled=false) не опрашивает', async () => {
    vi.useFakeTimers()
    mocks.fetch.mockResolvedValue(PROGRESS)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    renderHook(() => useAvitoPhotoProgressQuery(false), { wrapper })
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
})

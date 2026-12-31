import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'

import { queryClient } from './lib/query-client'
import { SessionProvider, useSession } from './lib/session'
import { ThemeProvider } from './lib/theme'
import { router } from './router'

/**
 * Корневые провайдеры CRM: кэш запросов, тема «Демоа», сессия, роутер.
 * Порядок важен: тема и сессия должны быть доступны до рендера маршрутов.
 */
export function App() {
  useSession() // rebind providers atomically when the authenticated identity changes
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <SessionProvider>
          <RouterProvider router={router} context={{ queryClient }} />
        </SessionProvider>
      </ThemeProvider>
    </QueryClientProvider>
  )
}

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './app'
import { setUnauthorizedHandler } from './lib/api'
import { saveReturnTo } from './lib/return-to'
import { resetSession } from './lib/session'
import { router } from './router'
import './styles.css'

/**
 * Глобальная реакция на 401: сервер сказал, что сессии нет.
 * Сбрасываем локальную сессию и уводим на вход, не зацикливая редирект.
 */
setUnauthorizedHandler(() => {
  resetSession()
  const path = router.state.location.pathname
  if (path !== '/login' && path !== '/setup' && !/^\/(invite|reset)(?:\/|$)/.test(path)) {
    saveReturnTo(window.location.pathname + window.location.search + window.location.hash)
    void router.navigate({ to: '/login', replace: true }).catch(() => {
      // Навигация могла быть прервана другим переходом — это не ошибка входа.
    })
  }
})

const container = document.getElementById('root')

if (!container) {
  throw new Error('Не найден контейнер #root в index.html')
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

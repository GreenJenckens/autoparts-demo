import { defineConfig } from 'vitest/config'

// Тесты CRM: apiFetch (cookie/CSRF/ошибки) и видимость навигации по ролям.
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
  },
})

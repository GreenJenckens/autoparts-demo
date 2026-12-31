import { defineConfig } from 'vitest/config'

// Тема и компоненты «Демоа» проверяются в браузерном окружении (localStorage, document, DOM-события).
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
  },
})

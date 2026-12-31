/**
 * Корневой конфиг Vitest: собирает все пакеты и приложения в одно рабочее
 * пространство (`test.projects`) с правильным окружением на проект.
 *
 * Запуск: `pnpm exec vitest run` (все проекты) или
 *         `pnpm exec vitest run --project api`.
 *
 * Обычные проверки среза по-прежнему идут через `pnpm test` — он запускает
 * `vitest run` в каждом пакете, где есть скрипт `test`.
 *
 * Playwright-спеки в `tests/e2e` намеренно исключены: их гоняет
 * `playwright.config.ts`, а не Vitest.
 */
import { defineConfig } from 'vitest/config'
import { projects } from './vitest.workspace'

export default defineConfig({
  test: {
    projects,
    exclude: ['**/node_modules/**', '**/dist/**', '**/build/**', 'tests/e2e/**'],
    reporters: process.env.CI ? ['default', 'github-actions'] : ['default'],
  },
})

/**
 * Playwright: браузерные smoke-проверки среза 1.
 *
 * Требуется поднятая PostgreSQL (`docker compose up -d postgres`) и миграции
 * (`pnpm db:migrate`). Сами серверы API/CRM/сайта Playwright поднимает через
 * `webServer` (или переиспользует уже запущенные в режиме разработки).
 *
 * Команды (из корня репозитория):
 *   pnpm exec playwright install chromium   # один раз
 *   pnpm exec playwright test               # все проекты: ширина 390 и 1440
 *   pnpm exec playwright test --project=390 # только мобильная ширина
 *
 * Переменные окружения берутся в порядке: `.env` → уже заданные в оболочке
 * (в CI задаются job-переменными) → значения по умолчанию из контракта.
 */
import { defineConfig, devices } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const rootDir = process.cwd()

/**
 * E2E isolation: dedicated database, recreated + migrated + seeded before
 * webServer starts. Never reuse the developer/demo DB: parallel agents and
 * manual runs mutate it, which caused non-reproducible 401/429 cascades.
 */
function requireIsolatedTestDb(raw: string): URL {
  const u = new URL(raw)
  const port = Number(process.env.AUTOPARTS_DEMO_DB_PORT || "55492")
  if (!["postgres:", "postgresql:"].includes(u.protocol) ||
      !["127.0.0.1", "localhost"].includes(u.hostname) ||
      Number(u.port) !== port || u.pathname !== "/autoparts_demo_test" ||
      u.username !== "demo_user" || u.search || u.hash) {
    throw new Error("E2E requires dedicated loopback autoparts_demo_test, configured port and demo_user")
  }
  return u
}
const E2E_DATABASE_URL = process.env.E2E_DATABASE_URL
if (!E2E_DATABASE_URL) throw new Error("Set E2E_DATABASE_URL explicitly to the local autoparts_demo_test database")
requireIsolatedTestDb(E2E_DATABASE_URL)
const E2E_SEED_PASSWORD = process.env.SEED_PASSWORD
if (!E2E_SEED_PASSWORD || E2E_SEED_PASSWORD.length < 12) throw new Error("Set a locally chosen SEED_PASSWORD (12+ characters)")

if (process.env.PLAYWRIGHT_SKIP_DB_PREP !== '1' && process.env.PLAYWRIGHT_E2E_DB_PREPARED !== '1') {
  execFileSync(process.execPath, [resolve(rootDir, 'scripts/e2e/prepare-db.mjs')], {
    cwd: rootDir,
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: E2E_DATABASE_URL, SEED_PASSWORD: E2E_SEED_PASSWORD },
  })
  process.env.PLAYWRIGHT_E2E_DB_PREPARED = '1'
}
process.env.DATABASE_URL = E2E_DATABASE_URL
process.env.SEED_PASSWORD = E2E_SEED_PASSWORD
// E2E must be offline/reproducible: never load live supplier credentials from .env.live.
process.env.AUTOPARTS_DEMO_ENABLE_LIVE = "false"
process.env.LIVE_MODE = '0'
process.env.LIVE_ALLOW_ORDERS = '0'

/** Простой парсер `.env` без новых зависимостей. */
function readDotEnv(): Record<string, string> {
  const file = resolve(rootDir, '.env')
  if (!existsSync(file)) return {}
  const result: Record<string, string> = {}
  for (const rawLine of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2')
    result[key] = value
  }
  return result
}

/** Наследуем окружение оболочки, но отбрасываем undefined. */
function inheritedEnv(): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') result[key] = value
  }
  return result
}

const apiDefaults: Record<string, string> = {
  NODE_ENV: 'development',
  API_HOST: '127.0.0.1',
  API_PORT: '3001',
  DATABASE_URL: E2E_DATABASE_URL,
  RATE_LIMIT_MAX: '10000',
  SESSION_COOKIE_NAME: 'autopartsdemo_session',
  CRM_ORIGIN: 'http://127.0.0.1:5173',
  SITE_ORIGIN: 'http://127.0.0.1:5174',
  LOG_LEVEL: 'warn',
}

// Приоритет: окружение оболочки/CI > .env > значения контракта.
const apiEnv: Record<string, string> = {
  ...apiDefaults,
  ...readDotEnv(),
  ...inheritedEnv(),
}

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: 'test-results',
  globalSetup: './tests/e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: '390',
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 } },
    },
    {
      name: '1440',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: [
    {
      command: 'pnpm --filter @autopartsdemo/api dev',
      url: 'http://127.0.0.1:3001/api/v1/health',
      reuseExistingServer: false,
      timeout: 180_000,
      env: apiEnv,
    },
    {
      command: 'pnpm --filter @autopartsdemo/crm dev',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer: false,
      timeout: 180_000,
    },
    {
      command: 'pnpm --filter @autopartsdemo/site dev',
      url: 'http://127.0.0.1:5174',
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
})

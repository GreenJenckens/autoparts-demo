/**
 * Global validation after webServer is up: the E2E database must be the
 * isolated, migrated and seeded one prepared by playwright.config.ts.
 */
import postgres from '../../apps/api/node_modules/postgres/src/index.js'

export default async function globalSetup(): Promise<void> {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('[e2e] DATABASE_URL не задан')
  const safe = new URL(url)
  if (!["postgres:", "postgresql:"].includes(safe.protocol) ||
      !["127.0.0.1", "localhost"].includes(safe.hostname) ||
      Number(safe.port) !== Number(process.env.AUTOPARTS_DEMO_DB_PORT || "55492") ||
      safe.pathname !== "/autoparts_demo_test" || safe.username !== "demo_user" || safe.search || safe.hash)
    throw new Error("Global E2E setup refused a non-demo database")


  const db = postgres(url, { max: 1, onnotice: () => undefined })
  try {
    const [tables] = await db<{ count: number }[]>`
      select count(*)::int as count from pg_tables where schemaname = 'public'
    `
    const [company] = await db<{ count: number }[]>`select count(*)::int as count from companies`
    const [users] = await db<{ count: number }[]>`select count(*)::int as count from users`
    if ((tables?.count ?? 0) < 60) throw new Error(`[e2e] в БД ${tables?.count ?? 0} таблиц — миграции не применены`)
    if ((company?.count ?? 0) < 1) throw new Error('[e2e] в БД нет компании — seed не выполнен')
    if ((users?.count ?? 0) < 3) throw new Error('[e2e] в БД нет seed-пользователей')
    console.log(`[e2e] DB ready: tables=${tables?.count}, companies=${company?.count}, users=${users?.count}`)
  } finally {
    await db.end()
  }
}

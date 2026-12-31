#!/usr/bin/env node
/**
 * E2E DB preparation (test infrastructure).
 *
 * Creates a dedicated database (default autopartsdemo_e2e), applies migrations and
 * seeds demo users/company. Invoked synchronously from playwright.config.ts
 * before webServer starts, so every full run is reproducible on a clean DB.
 *
 * Never points at production: DATABASE_URL is supplied by the caller
 * (playwright.config.ts) and the database name must end with `_e2e`.
 */
import postgres from '../../apps/api/node_modules/postgres/src/index.js'
import { spawnSync } from 'node:child_process'

function requireIsolatedTestDb(raw) {
  if (!raw) throw new Error("Set the dedicated local E2E database URL first.");
  const u = new URL(raw);
  const port = Number(process.env.AUTOPARTS_DEMO_DB_PORT || "55492");
  if (!["postgres:", "postgresql:"].includes(u.protocol) ||
      !["127.0.0.1", "localhost"].includes(u.hostname) ||
      Number(u.port) !== port || u.pathname !== "/autoparts_demo_test" ||
      u.username !== "demo_user" || u.search || u.hash) {
    throw new Error("Test DB must be loopback autoparts_demo_test, configured demo port, demo_user.");
  }
  return u;
}
const url = process.env.DATABASE_URL
const parsed = requireIsolatedTestDb(url)
const database = "autoparts_demo_test"
if (!process.env.SEED_PASSWORD || process.env.SEED_PASSWORD.length < 12) {
  throw new Error("Set a new local seed password before preparing the E2E example.")
}
const adminUrl = new URL(url)
adminUrl.pathname = '/postgres'
const admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} })

try {
  await admin`select pg_terminate_backend(pid) from pg_stat_activity where datname = ${database} and pid <> pg_backend_pid()`
  await admin.unsafe(`drop database if exists "${database}"`)
  await admin.unsafe("create database autoparts_demo_test owner demo_user template template0 locale_provider icu icu_locale 'ru-RU'")
  console.log(`[e2e-db] recreated ${database}`)
} finally {
  await admin.end()
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: url, SEED_PASSWORD: process.env.SEED_PASSWORD },
    stdio: 'inherit',
  })
  if (result.status !== 0) {
    console.error(`[e2e-db] failed: ${command} ${args.join(' ')}`)
    process.exit(result.status ?? 1)
  }
}

run('pnpm', ['--filter', '@autopartsdemo/db', 'migrate'])
run('pnpm', ['--filter', '@autopartsdemo/db', 'seed'])
console.log('[e2e-db] ready')

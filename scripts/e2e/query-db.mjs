#!/usr/bin/env node
/**
 * Synchronous-ish SQL helper for Playwright specs.
 * Usage: node scripts/e2e/query-db.mjs "select count(*) from orders"
 * Output mirrors `psql -t -A`: one row per line, columns joined by |.
 * Uses DATABASE_URL (the isolated e2e database), never docker exec.
 */
import postgres from '../../apps/api/node_modules/postgres/src/index.js'

const sql = process.argv[2]
if (!sql) {
  console.error('usage: node scripts/e2e/query-db.mjs <sql>')
  process.exit(2)
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required')
  process.exit(2)
}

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
requireIsolatedTestDb(process.env.DATABASE_URL)
const db = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} })
try {
  const rows = await db.unsafe(sql)
  if (rows.length === 0 && typeof rows.command === 'string' && rows.command !== 'SELECT') {
    // psql -t -A prints command tags for non-SELECT statements (UPDATE 1 etc.).
    process.stdout.write(`${rows.command} ${rows.count}\n`)
  } else {
    for (const row of rows) {
      process.stdout.write(Object.values(row).map((value) => (value === null ? '' : String(value))).join('|') + '\n')
    }
  }
} catch (error) {
  console.error(String(error))
  process.exitCode = 1
} finally {
  await db.end()
}

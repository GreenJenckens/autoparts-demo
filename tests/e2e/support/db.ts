/**
 * DB helper for E2E specs: honours DATABASE_URL (isolated autopartsdemo_e2e),
 * works with embedded PostgreSQL — no docker exec / hardcoded container.
 */
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

export function queryDb(sql: string): string {
  return execFileSync(process.execPath, [resolve(process.cwd(), 'scripts/e2e/query-db.mjs'), sql], {
    encoding: 'utf8',
    env: process.env,
  }).trim()
}

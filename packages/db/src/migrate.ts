import { assertSafeDemoDatabase } from "./demo-safety.js";
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

const MIGRATIONS_FOLDER = resolve(dirname(fileURLToPath(import.meta.url)), '../drizzle');
const ROOT_ENV_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env');

/**
 * Применяет все неприменённые SQL-миграции из `packages/db/drizzle`.
 * Идемпотентно: drizzle ведёт журнал в схеме `drizzle`.
 */
export async function runMigrations(databaseUrl: string): Promise<void> {
  const client = postgres(databaseUrl, {
    max: 1,
    connect_timeout: 10,
    onnotice: () => {
      // Миграции не должны шуметь NOTICE-сообщениями.
    },
  });

  try {
    const db = drizzle(client);
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await client.end();
  }
}

/** Подхватывает корневой `.env` (если есть) для CLI-запуска миграций. */
function loadRootEnv(): void {
  try {
    process.loadEnvFile(ROOT_ENV_FILE);
  } catch {
    // `.env` может отсутствовать — тогда DATABASE_URL берётся из окружения.
  }
}

async function main(): Promise<void> {
  loadRootEnv();

  const databaseUrl = process.env.DATABASE_URL;

  if (databaseUrl === undefined || databaseUrl.trim().length === 0) {
    console.error(
      'DATABASE_URL не задан. Создайте .env из .env.example или задайте переменную окружения.',
    );
    process.exitCode = 1;
    return;
  }

  assertSafeDemoDatabase(databaseUrl);
  await runMigrations(databaseUrl);
  console.log('Миграции применены: packages/db/drizzle');
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  await main().catch((error: unknown) => {
    console.error('Не удалось применить миграции:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

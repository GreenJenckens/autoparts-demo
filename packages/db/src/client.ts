import { sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

import { schema } from './schema-registry.js';

export type Database = PostgresJsDatabase<typeof schema> & { $client: postgres.Sql };

export interface CreateDbOptions {
  /** Размер пула соединений (по умолчанию 10). */
  readonly max?: number;
  /** Таймаут установки соединения, секунды (по умолчанию 10). */
  readonly connectTimeoutSeconds?: number;
}

/**
 * Создаёт типизированный Drizzle-клиент поверх postgres.js.
 * `null`-значения полей возвращаются как `null`; даты — как `Date`.
 */
export function createDb(url: string, options: CreateDbOptions = {}): Database {
  const client = postgres(url, {
    max: options.max ?? 10,
    connect_timeout: options.connectTimeoutSeconds ?? 10,
    onnotice: () => {
      // Уведомления PostgreSQL (например, о существующих объектах в миграциях)
      // не интересны приложению и не должны попадать в лог.
    },
  });

  return drizzle(client, { schema }) as Database;
}

/** Проверка живости БД для `/health`: honest ok/down. */
export async function pingDatabase(db: Database): Promise<boolean> {
  try {
    await db.execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}

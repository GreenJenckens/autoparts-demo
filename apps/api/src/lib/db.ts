import { AppError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';

import type { AppDeps } from '../types.js';

/** Возвращает БД или честно отвечает 503, если приложение собрано без БД. */
export function requireDb(deps: AppDeps): Database {
  if (deps.db === undefined) {
    throw new AppError('SERVICE_UNAVAILABLE', 'База данных не подключена', 503);
  }

  return deps.db;
}

/**
 * Код ошибки PostgreSQL (например, 23505 — unique violation).
 * Drizzle оборачивает ошибку драйвера в `DrizzleQueryError`, поэтому код
 * ищем и в цепочке `cause`.
 */
export function postgresErrorCode(error: unknown): string | undefined {
  let current: unknown = error;

  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }

    if ('code' in current) {
      const code = (current as { code?: unknown }).code;

      if (typeof code === 'string') {
        return code;
      }
    }

    current = (current as { cause?: unknown }).cause;
  }

  return undefined;
}

export function isUniqueViolation(error: unknown): boolean {
  return postgresErrorCode(error) === '23505';
}

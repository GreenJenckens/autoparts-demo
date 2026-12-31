import { randomToken, sha256Hex } from '../lib/crypto.js';

/** Приглашение живёт 7 суток (контракт среза 5, §2.2). */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Ссылка сброса пароля живёт 1 час (контракт среза 5, §2.2). */
export const RESET_TTL_MS = 60 * 60 * 1000;

export interface IssuedToken {
  /** Сырой одноразовый токен: уходит клиенту и в БД не попадает. */
  readonly token: string;
  /** SHA-256 хэш сырого токена — хранится в БД. */
  readonly hash: string;
  readonly expiresAt: Date;
}

function issueToken(ttlMs: number, now: number = Date.now()): IssuedToken {
  const token = randomToken();
  const expiresAt = new Date(now + ttlMs);

  return { token, hash: sha256Hex(token), expiresAt };
}

/** Одноразовый токен приглашения (7 суток). */
export function issueInviteToken(now: number = Date.now()): IssuedToken {
  return issueToken(INVITE_TTL_MS, now);
}

/** Одноразовый токен сброса пароля (1 час). */
export function issueResetToken(now: number = Date.now()): IssuedToken {
  return issueToken(RESET_TTL_MS, now);
}

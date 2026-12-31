import { and, desc, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import type { Database } from '@autopartsdemo/db';
import { companies, sessions, users, type Session } from '@autopartsdemo/db';
import { isRole, permissionsFor } from '@autopartsdemo/core';

import { sha256Hex, randomToken } from '../lib/crypto.js';
import type { AuthContext } from '../types.js';

/** Срок жизни сессии — 7 дней (контракт среза 1). */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface SessionMeta {
  readonly ip?: string | null;
  readonly userAgent?: string | null;
}

export interface CreatedSession {
  readonly token: string;
  readonly expiresAt: Date;
}

/**
 * Создаёт сессию: в БД попадает только SHA-256 хэш токена.
 * Сырой токен уходит клиенту в HttpOnly cookie и больше нигде не хранится.
 */
export async function createSession(
  db: Database,
  userId: string,
  meta: SessionMeta = {},
): Promise<CreatedSession> {
  const token = randomToken();
  const tokenHash = sha256Hex(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await db.insert(sessions).values({
    userId,
    tokenHash,
    expiresAt,
    ip: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
  });

  return { token, expiresAt };
}

/** Читает контекст по сырому токену cookie; просроченная/отозванная сессия — null. */
export async function loadAuthContext(db: Database, rawToken: string): Promise<AuthContext | null> {
  const tokenHash = sha256Hex(rawToken);

  const rows = await db
    .select({ session: sessions, user: users, company: companies })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .innerJoin(companies, eq(users.companyId, companies.id))
    .where(eq(sessions.tokenHash, tokenHash))
    .limit(1);

  const row = rows[0];

  if (row === undefined) {
    return null;
  }

  if (row.session.revokedAt !== null) {
    return null;
  }

  if (row.session.expiresAt.getTime() <= Date.now()) {
    return null;
  }

  if (row.user.status !== 'active') {
    return null;
  }

  if (!isRole(row.user.role)) {
    return null;
  }

  return {
    user: { ...row.user, role: row.user.role },
    company: row.company,
    permissions: permissionsFor(row.user.role),
    tokenHash,
  };
}

/** Отзывает одну сессию по хэшу токена (logout). */
export async function revokeSessionByTokenHash(db: Database, tokenHash: string): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)));
}

/** Отзывает все сессии пользователя (деактивация, смена пароля). */
export async function revokeAllSessionsForUser(
  db: Database,
  userId: string,
  exceptTokenHash?: string,
): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        exceptTokenHash === undefined ? undefined : ne(sessions.tokenHash, exceptTokenHash),
      ),
    );
}

/** Количество действующих (не отозванных и не истёкших) сессий пользователя. */
export async function countActiveSessions(db: Database, userId: string): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));

  return rows[0]?.count ?? 0;
}

/** Активные (не отозванные и не истёкшие) сессии пользователя, новые сверху. */
export async function listActiveSessions(db: Database, userId: string): Promise<Session[]> {
  return db
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(sessions.createdAt), desc(sessions.id));
}

/** Ищет активную сессию пользователя по id (чужая/несуществующая — undefined). */
export async function findActiveSessionForUser(
  db: Database,
  userId: string,
  sessionId: string,
): Promise<Session | undefined> {
  const rows = await db
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, new Date()),
      ),
    )
    .limit(1);

  return rows[0];
}

/** Отзывает сессию по id (идемпотентно: уже отозванная остаётся отозванной). */
export async function revokeSessionById(db: Database, sessionId: string): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
}

/**
 * Отзывает все сессии пользователя, кроме текущей.
 * Возвращает число фактически отозванных сессий.
 */
export async function revokeOtherSessions(
  db: Database,
  userId: string,
  currentTokenHash: string,
): Promise<number> {
  const rows = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        ne(sessions.tokenHash, currentTokenHash),
      ),
    )
    .returning({ id: sessions.id });

  return rows.length;
}

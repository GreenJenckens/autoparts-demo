import { AppError, ConflictError, NotFoundError, UnauthorizedError, ValidationError } from '@autopartsdemo/core';
import { users } from '@autopartsdemo/db';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { sessionCookieOptions } from '../lib/cookies.js';
import { sha256Hex } from '../lib/crypto.js';
import { isUniqueViolation, requireDb } from '../lib/db.js';
import { emailSchema, newPasswordSchema, uuidParamsSchema } from '../lib/schemas.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { ensureCsrfToken, rotateCsrfToken } from '../plugins/csrf.js';
import { writeAudit } from '../services/audit.js';
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from '../services/passwords.js';
import {
  createLoginChallenge,
  disableTotp,
  enableTotp,
  getTotpStatus,
  loadLoginChallenge,
  setupTotp,
  verifySecondFactor,
} from '../services/totp.js';
import {
  createSession,
  findActiveSessionForUser,
  listActiveSessions,
  revokeAllSessionsForUser,
  revokeOtherSessions,
  revokeSessionById,
  revokeSessionByTokenHash,
} from '../services/sessions.js';
import {
  findUserByEmail,
  findUserByInviteTokenHash,
  findUserByResetTokenHash,
  toPublicCompany,
  toPublicUser,
} from '../services/users.js';
import type { AppDeps } from '../types.js';

const loginBodySchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Укажите пароль').max(200, 'Пароль слишком длинный'),
});

const loginTotpBodySchema = z
  .object({
    challengeToken: z.string().trim().min(20, 'Некорректный challenge').max(300),
    code: z.string().trim().min(6, 'Введите код').max(20),
  })
  .strict();

const totpCodeBodySchema = z.object({ code: z.string().trim().min(6, 'Введите код').max(20) }).strict();

const totpDisableBodySchema = z
  .object({
    password: z.string().min(1, 'Укажите пароль').max(200),
    code: z.string().trim().min(6, 'Введите код').max(20),
  })
  .strict();

const passwordChangeBodySchema = z.object({
  currentPassword: z.string().min(1, 'Укажите текущий пароль').max(200, 'Пароль слишком длинный'),
  newPassword: newPasswordSchema,
});

const profileBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Укажите имя')
      .max(200, 'Имя слишком длинное')
      .optional(),
    email: emailSchema.optional(),
    currentPassword: z
      .string()
      .min(1, 'Укажите текущий пароль')
      .max(200, 'Пароль слишком длинный')
      .optional(),
  })
  .refine((input) => input.name !== undefined || input.email !== undefined, {
    message: 'Нет изменений для сохранения',
  });

const inviteAcceptBodySchema = z.object({
  token: z.string().trim().min(1, 'Токен приглашения обязателен').max(500, 'Некорректный токен'),
  name: z.string().trim().min(1, 'Укажите имя').max(200, 'Имя слишком длинное'),
  password: newPasswordSchema,
});

const passwordResetBodySchema = z.object({
  token: z.string().trim().min(1, 'Токен сброса обязателен').max(500, 'Некорректный токен'),
  newPassword: newPasswordSchema,
});

/** IP и user-agent сессии для аудита/списка сессий. */
function sessionMeta(request: FastifyRequest): { ip: string; userAgent: string | null } {
  return {
    ip: request.ip,
    userAgent:
      typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : null,
  };
}

export async function authRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.post(
    '/auth/login',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const db = requireDb(deps);
      const input = parseWithSchema(loginBodySchema, request.body);

      const user = await findUserByEmail(db, input.email);

      // Не раскрываем существование email: Argon2-проверка выполняется всегда,
      // ответ для «нет пользователя» и «неверный пароль» одинаковый.
      const passwordHash = user?.passwordHash ?? DUMMY_PASSWORD_HASH;
      const passwordValid = await verifyPassword(passwordHash, input.password);

      if (user === undefined || !passwordValid || user.passwordHash === null || user.status !== 'active') {
        throw new UnauthorizedError('Неверный email или пароль');
      }

      const totp = await getTotpStatus(db, user.id);

      if (totp.enabled) {
        const challengeToken = await createLoginChallenge(db, user.id);

        return reply.code(202).send({ twoFactorRequired: true, challengeToken });
      }

      const session = await createSession(db, user.id, sessionMeta(request));

      reply.setCookie(
        deps.env.SESSION_COOKIE_NAME,
        session.token,
        sessionCookieOptions(deps.env, session.expiresAt),
      );
      rotateCsrfToken(deps.env, reply);

      await writeAudit(db, {
        companyId: user.companyId,
        actorUserId: user.id,
        action: 'auth.login',
        entity: 'session',
        entityId: user.id,
      });

      return reply.send({ user: toPublicUser(user) });
    },
  );

  app.post(
    '/auth/login/totp',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const db = requireDb(deps);
      const input = parseWithSchema(loginTotpBodySchema, request.body);
      const challenge = await loadLoginChallenge(db, input.challengeToken);
      const rows = await db.select().from(users).where(eq(users.id, challenge.userId)).limit(1);
      const user = rows[0];

      if (user === undefined || user.status !== 'active' || user.passwordHash === null) {
        throw new UnauthorizedError('Требуется повторный вход');
      }

      const valid = await verifySecondFactor(db, challenge, input.code);

      if (!valid) {
        throw new UnauthorizedError('Неверный код 2FA');
      }

      const session = await createSession(db, user.id, sessionMeta(request));

      reply.setCookie(
        deps.env.SESSION_COOKIE_NAME,
        session.token,
        sessionCookieOptions(deps.env, session.expiresAt),
      );
      rotateCsrfToken(deps.env, reply);

      await writeAudit(db, {
        companyId: user.companyId,
        actorUserId: user.id,
        action: 'auth.login',
        entity: 'session',
        entityId: user.id,
      });

      return reply.send({ user: toPublicUser(user) });
    },
  );

  app.get('/auth/totp', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);

    return reply.send(await getTotpStatus(db, auth.user.id));
  });

  app.post('/auth/totp/setup', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);

    const result = await setupTotp(db, auth.user);

    await writeAudit(db, {
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      action: 'auth.totp_setup',
      entity: 'user',
      entityId: auth.user.id,
    });

    return reply.code(201).send(result);
  });

  app.post('/auth/totp/enable', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const input = parseWithSchema(totpCodeBodySchema, request.body);

    const result = await enableTotp(db, auth.user, input.code);

    await writeAudit(db, {
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      action: 'auth.totp_enabled',
      entity: 'user',
      entityId: auth.user.id,
    });

    return reply.send(result);
  });

  app.post('/auth/totp/disable', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const input = parseWithSchema(totpDisableBodySchema, request.body);

    await disableTotp(db, auth.user, input);

    await writeAudit(db, {
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      action: 'auth.totp_disabled',
      entity: 'user',
      entityId: auth.user.id,
    });

    return reply.code(204).send();
  });

  app.post('/auth/logout', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);

    await revokeSessionByTokenHash(db, auth.tokenHash);
    await writeAudit(db, {
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      action: 'auth.logout',
      entity: 'session',
      entityId: auth.user.id,
    });

    reply.clearCookie(deps.env.SESSION_COOKIE_NAME, { path: '/' });

    return reply.code(204).send();
  });

  app.get('/auth/me', async (request, reply) => {
    const auth = requireAuth(request);

    ensureCsrfToken(deps.env, request, reply);

    return reply.send({
      user: toPublicUser(auth.user),
      company: toPublicCompany(auth.company),
    });
  });

  app.patch('/auth/password', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const input = parseWithSchema(passwordChangeBodySchema, request.body);

    const rows = await db.select().from(users).where(eq(users.id, auth.user.id)).limit(1);
    const user = rows[0];

    if (user === undefined || user.passwordHash === null) {
      throw new UnauthorizedError('Требуется повторный вход');
    }

    const currentValid = await verifyPassword(user.passwordHash, input.currentPassword);

    if (!currentValid) {
      throw new UnauthorizedError('Текущий пароль неверен');
    }

    const passwordHash = await hashPassword(input.newPassword);

    await db
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(users.id, user.id));

    // Остальные сессии отзываются; текущая остаётся рабочей.
    await revokeAllSessionsForUser(db, user.id, auth.tokenHash);

    await writeAudit(db, {
      companyId: user.companyId,
      actorUserId: user.id,
      action: 'auth.password_changed',
      entity: 'user',
      entityId: user.id,
    });

    return reply.code(204).send();
  });

  /**
   * Профиль: имя меняется без пароля; email — только с текущим паролем и свободный.
   * После изменения остальные сессии отзываются, текущая остаётся (контракт §3.2).
   */
  app.patch('/auth/profile', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const input = parseWithSchema(profileBodySchema, request.body);

    const rows = await db.select().from(users).where(eq(users.id, auth.user.id)).limit(1);
    const user = rows[0];

    if (user === undefined) {
      throw new UnauthorizedError('Требуется повторный вход');
    }

    const updates: { name?: string; email?: string; updatedAt: Date } = { updatedAt: new Date() };
    const changed: string[] = [];
    let emailFrom: string | undefined;
    let emailTo: string | undefined;

    if (input.name !== undefined && input.name !== user.name) {
      updates.name = input.name;
      changed.push('name');
    }

    if (input.email !== undefined && input.email !== user.email) {
      if (input.currentPassword === undefined) {
        throw new ValidationError('Для смены email укажите текущий пароль');
      }

      if (user.passwordHash === null) {
        throw new UnauthorizedError('Требуется повторный вход');
      }

      const currentValid = await verifyPassword(user.passwordHash, input.currentPassword);

      if (!currentValid) {
        throw new UnauthorizedError('Текущий пароль неверен');
      }

      const existing = await findUserByEmail(db, input.email);

      if (existing !== undefined && existing.id !== user.id) {
        throw new ConflictError('Email уже занят другим сотрудником');
      }

      updates.email = input.email;
      changed.push('email');
      emailFrom = user.email;
      emailTo = input.email;
    }

    if (changed.length === 0) {
      return reply.send({ user: toPublicUser(user) });
    }

    let updated: typeof user;

    try {
      const updatedRows = await db
        .update(users)
        .set(updates)
        .where(eq(users.id, user.id))
        .returning();
      const row = updatedRows[0];

      if (row === undefined) {
        throw new UnauthorizedError('Требуется повторный вход');
      }

      updated = row;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError('Email уже занят другим сотрудником');
      }

      throw error;
    }

    // Остальные сессии пользователя отзываются, текущая остаётся рабочей.
    await revokeAllSessionsForUser(db, user.id, auth.tokenHash);

    await writeAudit(db, {
      companyId: user.companyId,
      actorUserId: user.id,
      action: 'user.profile_updated',
      entity: 'user',
      entityId: user.id,
      metadata: {
        changed,
        ...(emailFrom === undefined ? {} : { emailFrom, emailTo }),
      },
    });

    return reply.send({ user: toPublicUser(updated) });
  });

  /** Свои активные сессии; `current` — текущая cookie-сессия. */
  app.get('/auth/sessions', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);

    const rows = await listActiveSessions(db, auth.user.id);

    return reply.send({
      items: rows.map((row) => ({
        id: row.id,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        ip: row.ip,
        userAgent: row.userAgent,
        current: row.tokenHash === auth.tokenHash,
      })),
    });
  });

  /** Отзыв своей сессии: чужая/несуществующая → 404, текущая → 400. */
  app.delete('/auth/sessions/:id', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(uuidParamsSchema, request.params);

    const target = await findActiveSessionForUser(db, auth.user.id, id);

    if (target === undefined) {
      throw new NotFoundError('Сессия не найдена');
    }

    if (target.tokenHash === auth.tokenHash) {
      throw new ValidationError('Нельзя отозвать текущую сессию, используйте выход');
    }

    await revokeSessionById(db, target.id);

    await writeAudit(db, {
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      action: 'auth.session_revoked',
      entity: 'session',
      entityId: target.id,
    });

    return reply.code(204).send();
  });

  /** Отзыв всех сессий, кроме текущей. */
  app.post('/auth/sessions/revoke-others', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);

    const revoked = await revokeOtherSessions(db, auth.user.id, auth.tokenHash);

    await writeAudit(db, {
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      action: 'auth.sessions_revoked_others',
      entity: 'session',
      metadata: { revoked },
    });

    return reply.send({ revoked });
  });

  /**
   * Принятие приглашения: публичный маршрут без сессии/CSRF.
   * Токен одноразовый; неизвестный/истёкший/использованный → 400 INVITE_INVALID.
   */
  app.post('/auth/invite/accept', async (request, reply) => {
    const db = requireDb(deps);
    const input = parseWithSchema(inviteAcceptBodySchema, request.body);
    const inviteTokenHash = sha256Hex(input.token);

    const invited = await findUserByInviteTokenHash(db, inviteTokenHash);

    if (
      invited === undefined ||
      invited.status !== 'invited' ||
      invited.inviteExpiresAt === null ||
      invited.inviteExpiresAt.getTime() <= Date.now()
    ) {
      throw new AppError('INVITE_INVALID', 'Приглашение недействительно или истекло', 400);
    }

    const passwordHash = await hashPassword(input.password);

    // Одноразовость гарантирует условный UPDATE: второй параллельный запрос
    // не найдёт строку с тем же хэшем токена и получит тот же INVITE_INVALID.
    const updatedRows = await db
      .update(users)
      .set({
        name: input.name,
        passwordHash,
        status: 'active',
        inviteTokenHash: null,
        inviteExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(users.id, invited.id),
          eq(users.inviteTokenHash, inviteTokenHash),
          eq(users.status, 'invited'),
        ),
      )
      .returning();
    const user = updatedRows[0];

    if (user === undefined) {
      throw new AppError('INVITE_INVALID', 'Приглашение недействительно или истекло', 400);
    }

    const session = await createSession(db, user.id, sessionMeta(request));

    reply.setCookie(
      deps.env.SESSION_COOKIE_NAME,
      session.token,
      sessionCookieOptions(deps.env, session.expiresAt),
    );
    rotateCsrfToken(deps.env, reply);

    await writeAudit(db, {
      companyId: user.companyId,
      actorUserId: user.id,
      action: 'staff.invite_accepted',
      entity: 'user',
      entityId: user.id,
    });

    return reply.send({ user: toPublicUser(user) });
  });

  /**
   * Сброс пароля по одноразовому токену: публичный маршрут без сессии/CSRF.
   * Неизвестный/истёкший/использованный токен → 400 RESET_INVALID.
   */
  app.post('/auth/password-reset', async (request, reply) => {
    const db = requireDb(deps);
    const input = parseWithSchema(passwordResetBodySchema, request.body);
    const resetTokenHash = sha256Hex(input.token);

    const user = await findUserByResetTokenHash(db, resetTokenHash);

    if (
      user === undefined ||
      user.resetExpiresAt === null ||
      user.resetExpiresAt.getTime() <= Date.now()
    ) {
      throw new AppError('RESET_INVALID', 'Ссылка сброса недействительна или истекла', 400);
    }

    const passwordHash = await hashPassword(input.newPassword);

    const updatedRows = await db
      .update(users)
      .set({
        passwordHash,
        resetTokenHash: null,
        resetExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(and(eq(users.id, user.id), eq(users.resetTokenHash, resetTokenHash)))
      .returning();
    const updated = updatedRows[0];

    if (updated === undefined) {
      throw new AppError('RESET_INVALID', 'Ссылка сброса недействительна или истекла', 400);
    }

    // Все сессии отзываются: старые cookie больше не действуют.
    await revokeAllSessionsForUser(db, user.id);

    await writeAudit(db, {
      companyId: user.companyId,
      actorUserId: user.id,
      action: 'auth.password_reset',
      entity: 'user',
      entityId: user.id,
    });

    return reply.code(204).send();
  });
}

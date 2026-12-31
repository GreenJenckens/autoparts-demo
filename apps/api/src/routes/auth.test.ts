import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { sessions } from '@autopartsdemo/db';

import { buildApp } from '../app.js';
import { CSRF_COOKIE_NAME } from '../lib/cookies.js';
import { sha256Hex } from '../lib/crypto.js';
import {
  CSRF_HEADER,
  OWNER_EMAIL,
  OWNER_PASSWORD,
  SETUP_PAYLOAD,
  auditActions,
  createStaffUser,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
} from '../test/helpers.js';

function rawSetCookie(response: { headers: Record<string, unknown> }): string {
  const header = response.headers['set-cookie'];

  return Array.isArray(header) ? header.join('\n') : String(header ?? '');
}

function maxAgeSeconds(rawCookies: string): number {
  const match = /max-age=(\d+)/i.exec(rawCookies);

  return match?.[1] === undefined ? Number.NaN : Number(match[1]);
}

describe('POST /api/v1/auth/login', () => {
  const ctx = useTestApp();

  it('верный пароль → 200, безопасная cookie сессии, CSRF-cookie, аудит', async () => {
    await setupCompany(ctx.app);

    const logged = await login(ctx.app);

    expect(logged.response.statusCode).toBe(200);
    expect(logged.user.email).toBe(OWNER_EMAIL);
    expect(logged.user.role).toBe('owner');
    expect(logged.user).not.toHaveProperty('passwordHash');
    expect(logged.sessionToken.length).toBeGreaterThanOrEqual(32);

    const raw = rawSetCookie(logged.response);
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Lax/i);
    expect(raw).toMatch(/Path=\//i);
    expect(raw).not.toMatch(/Secure/i); // NODE_ENV=test, не production
    const maxAge = maxAgeSeconds(raw);
    expect(maxAge).toBeGreaterThan(7 * 24 * 3600 - 120);
    expect(maxAge).toBeLessThanOrEqual(7 * 24 * 3600);

    expect(logged.csrfToken.length).toBeGreaterThan(0);
    expect(raw).toMatch(new RegExp(`${CSRF_COOKIE_NAME}=`, 'i'));
    // CSRF-cookie не HttpOnly (её читает SPA), сессионная — HttpOnly.
    const csrfCookie = logged.response.cookies.find((cookie) => cookie.name === CSRF_COOKIE_NAME);
    expect(csrfCookie?.httpOnly).toBeFalsy();

    // В БД только SHA-256 хэш токена.
    const sessionRows = await ctx.db.select().from(sessions);
    expect(sessionRows).toHaveLength(1);
    expect(sessionRows[0]?.tokenHash).toBe(sha256Hex(logged.sessionToken));
    expect(sessionRows[0]?.tokenHash).not.toBe(logged.sessionToken);

    expect(await auditActions(ctx.db)).toContain('auth.login');
  });

  it('неверный пароль и несуществующий email дают одинаковый 401 без раскрытия email', async () => {
    await setupCompany(ctx.app);

    const wrongPassword = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: OWNER_EMAIL, password: 'WrongPassword!999' },
    });
    const unknownEmail = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'nobody@example.test', password: 'WrongPassword!999' },
    });

    const wrongBody = wrongPassword.json() as ErrorBody;
    const unknownBody = unknownEmail.json() as ErrorBody;

    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownEmail.statusCode).toBe(401);
    expect(wrongBody.error.code).toBe('UNAUTHORIZED');
    expect(unknownBody.error.code).toBe('UNAUTHORIZED');
    expect(wrongBody.error.message).toBe(unknownBody.error.message);
    // Сообщение не раскрывает, существует ли email: ни адреса, ни подсказок.
    expect(wrongBody.error.message).not.toContain(OWNER_EMAIL);
    expect(unknownBody.error.message).not.toContain('nobody@example.test');
    expect(wrongPassword.cookies).toHaveLength(0);
    expect(unknownEmail.cookies).toHaveLength(0);

    // Неудачные попытки тоже попадают в аудит? Нет: пишем только успех и 403.
    expect(await auditActions(ctx.db)).not.toContain('auth.login');
  });

  it('деактивированный и приглашённый без пароля не входят (401)', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);

    await createStaffUser(ctx.db, company.id, {
      email: 'deactivated@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
      status: 'deactivated',
    });
    await createStaffUser(ctx.db, company.id, {
      email: 'invited@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
      status: 'invited',
    });

    const deactivated = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'deactivated@example.test', password: 'ManagerPassword!123' },
    });
    const invited = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'invited@example.test', password: 'AccountantPassword!123' },
    });

    expect(deactivated.statusCode).toBe(401);
    expect(invited.statusCode).toBe(401);
    expect((await ctx.db.select().from(sessions))).toHaveLength(0);
  });

  it('email нормализуется: вход по EMAIL в другом регистре', async () => {
    await setupCompany(ctx.app);

    const logged = await login(ctx.app, OWNER_EMAIL.toUpperCase(), OWNER_PASSWORD);
    expect(logged.user.email).toBe(OWNER_EMAIL);
  });
});

describe('POST /api/v1/auth/logout', () => {
  const ctx = useTestApp();

  it('завершает сессию, очищает cookie и пишет аудит', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      cookies: logged.cookies,
      headers: requestSecurity(logged.cookies).headers,
    });

    expect(response.statusCode).toBe(204);
    expect(rawSetCookie(response)).toMatch(/Expires=Thu, 01 Jan 1970/i);

    const sessionRows = await ctx.db.select().from(sessions);
    expect(sessionRows[0]?.revokedAt).not.toBeNull();

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: logged.cookies,
    });
    expect(me.statusCode).toBe(401);
    expect(await auditActions(ctx.db)).toContain('auth.logout');
  });

  it('небезопасный метод без CSRF-заголовка → 403 FORBIDDEN', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);

    const withoutHeader = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      cookies: logged.cookies,
    });
    const wrongToken = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      cookies: logged.cookies,
      headers: { [CSRF_HEADER]: 'wrong-token-value' },
    });

    expect(withoutHeader.statusCode).toBe(403);
    expect((withoutHeader.json() as ErrorBody).error.message).toContain('CSRF');
    expect(wrongToken.statusCode).toBe(403);

    // Сессия не отозвана: проверка CSRF не имеет побочных эффектов.
    const me = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me', cookies: logged.cookies });
    expect(me.statusCode).toBe(200);
  });
});

describe('GET /api/v1/auth/me', () => {
  const ctx = useTestApp();

  it('с сессией отдаёт user и company', async () => {
    const owner = await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: logged.cookies,
    });
    const body = response.json() as {
      user: { id: string; email: string; role: string };
      company: { id: string; name: string };
    };

    expect(response.statusCode).toBe(200);
    expect(body.user.id).toBe(owner.id);
    expect(body.user.email).toBe(OWNER_EMAIL);
    expect(body.company.id).toBe(company.id);
    expect(body.company.name).toBe(SETUP_PAYLOAD.companyName);
  });

  it('без cookie → 401 UNAUTHORIZED', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    const body = response.json() as ErrorBody;

    expect(response.statusCode).toBe(401);
    expect(body.error.code).toBe('UNAUTHORIZED');
    expect(body.error.requestId).toBeTruthy();
  });

  it('просроченная сессия → 401', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);

    await ctx.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.tokenHash, sha256Hex(logged.sessionToken)));

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: logged.cookies,
    });

    expect(response.statusCode).toBe(401);
    expect((response.json() as ErrorBody).error.code).toBe('UNAUTHORIZED');
  });

  it('отозванная сессия → 401', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);

    await ctx.db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(eq(sessions.tokenHash, sha256Hex(logged.sessionToken)));

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: logged.cookies,
    });

    expect(response.statusCode).toBe(401);
  });
});

describe('PATCH /api/v1/auth/password', () => {
  const ctx = useTestApp();

  it('меняет пароль, отзывает другие сессии, старый пароль перестаёт работать', async () => {
    await setupCompany(ctx.app);

    const firstSession = await login(ctx.app);
    const secondSession = await login(ctx.app);

    const newPassword = 'NewOwnerPassword!456';
    const change = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/password',
      payload: { currentPassword: OWNER_PASSWORD, newPassword },
      cookies: firstSession.cookies,
      headers: requestSecurity(firstSession.cookies).headers,
    });

    expect(change.statusCode).toBe(204);

    const currentStillValid = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: firstSession.cookies,
    });
    expect(currentStillValid.statusCode).toBe(200);

    const otherRevoked = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: secondSession.cookies,
    });
    expect(otherRevoked.statusCode).toBe(401);

    const oldPassword = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD },
    });
    expect(oldPassword.statusCode).toBe(401);

    const newPasswordLogin = await login(ctx.app, OWNER_EMAIL, newPassword);
    expect(newPasswordLogin.user.email).toBe(OWNER_EMAIL);

    expect(await auditActions(ctx.db)).toContain('auth.password_changed');
  });

  it('неверный текущий пароль → 401; короткий новый → 400; без CSRF → 403', async () => {
    await setupCompany(ctx.app);
    const logged = await login(ctx.app);

    const wrongCurrent = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/password',
      payload: { currentPassword: 'WrongCurrent!999', newPassword: 'NewOwnerPassword!456' },
      cookies: logged.cookies,
      headers: requestSecurity(logged.cookies).headers,
    });
    expect(wrongCurrent.statusCode).toBe(401);
    expect((wrongCurrent.json() as ErrorBody).error.message).toContain('Текущий пароль');

    const shortNew = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/password',
      payload: { currentPassword: OWNER_PASSWORD, newPassword: 'short' },
      cookies: logged.cookies,
      headers: requestSecurity(logged.cookies).headers,
    });
    expect(shortNew.statusCode).toBe(400);
    expect((shortNew.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');

    const noCsrf = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/password',
      payload: { currentPassword: OWNER_PASSWORD, newPassword: 'NewOwnerPassword!456' },
      cookies: logged.cookies,
    });
    expect(noCsrf.statusCode).toBe(403);
  });
});

describe('защита от перебора', () => {
  const ctx = useTestApp();

  it('после 10 неудачных входов → 429 RATE_LIMITED', async () => {
    const attempts: number[] = [];

    for (let index = 0; index < 10; index += 1) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'nobody@example.test', password: `WrongPassword!${index}` },
      });
      attempts.push(response.statusCode);
    }

    expect(attempts).toEqual(Array.from({ length: 10 }, () => 401));

    const limited = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'nobody@example.test', password: 'WrongPassword!final' },
    });

    expect(limited.statusCode).toBe(429);
    expect((limited.json() as ErrorBody).error.code).toBe('RATE_LIMITED');
  });
});

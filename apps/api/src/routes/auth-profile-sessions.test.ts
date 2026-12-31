import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { auditLog, sessions } from '@autopartsdemo/db';

import {
  OWNER_EMAIL,
  OWNER_PASSWORD,
  auditActions,
  createStaffUser,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
  type LoggedIn,
  type PublicUserBody,
} from '../test/helpers.js';

const MANAGER_EMAIL = 'manager@example.test';
const MANAGER_PASSWORD = 'ManagerPassword!123';

function patchProfile(
  app: Parameters<typeof setupCompany>[0],
  logged: LoggedIn,
  payload: Record<string, unknown>,
) {
  return app.inject({
    method: 'PATCH',
    url: '/api/v1/auth/profile',
    payload,
    cookies: logged.cookies,
    headers: requestSecurity(logged.cookies).headers,
  });
}

function getSessions(app: Parameters<typeof setupCompany>[0], logged: LoggedIn) {
  return app.inject({
    method: 'GET',
    url: '/api/v1/auth/sessions',
    cookies: logged.cookies,
  });
}

describe('PATCH /api/v1/auth/profile', () => {
  const ctx = useTestApp();

  it('смена имени без пароля: 200, остальные сессии отозваны, текущая работает, аудит', async () => {
    await setupCompany(ctx.app);
    const first = await login(ctx.app);
    const second = await login(ctx.app);

    const response = await patchProfile(ctx.app, first, { name: 'Новое Имя Владельца' });
    const body = response.json() as { user: PublicUserBody };

    expect(response.statusCode).toBe(200);
    expect(body.user.name).toBe('Новое Имя Владельца');
    expect(body.user.email).toBe(OWNER_EMAIL);

    const currentStillValid = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: first.cookies,
    });
    expect(currentStillValid.statusCode).toBe(200);

    const otherRevoked = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: second.cookies,
    });
    expect(otherRevoked.statusCode).toBe(401);

    const audit = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'user.profile_updated'));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.metadata).toMatchObject({ changed: ['name'] });
    expect(audit[0]?.metadata).not.toHaveProperty('password');
  });

  it('смена email требует текущий пароль: без пароля 400, неверный 401, занятый 409', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    await createStaffUser(ctx.db, company.id, {
      email: 'taken@example.test',
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    const owner = await login(ctx.app);

    const withoutPassword = await patchProfile(ctx.app, owner, { email: 'new@example.test' });
    expect(withoutPassword.statusCode).toBe(400);
    expect((withoutPassword.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');

    const wrongPassword = await patchProfile(ctx.app, owner, {
      email: 'new@example.test',
      currentPassword: 'WrongPassword!999',
    });
    expect(wrongPassword.statusCode).toBe(401);
    expect((wrongPassword.json() as ErrorBody).error.code).toBe('UNAUTHORIZED');

    const taken = await patchProfile(ctx.app, owner, {
      email: 'taken@example.test',
      currentPassword: OWNER_PASSWORD,
    });
    expect(taken.statusCode).toBe(409);
    expect((taken.json() as ErrorBody).error.code).toBe('CONFLICT');

    // Ничего не изменилось: вход старым email работает.
    const stillOld = await login(ctx.app, OWNER_EMAIL, OWNER_PASSWORD);
    expect(stillOld.user.email).toBe(OWNER_EMAIL);
  });

  it('успешная смена email: 200, старый email не входит, новый входит, аудит emailFrom/emailTo', async () => {
    await setupCompany(ctx.app);
    const first = await login(ctx.app);
    const second = await login(ctx.app);
    const newEmail = 'owner.new@example.test';

    const response = await patchProfile(ctx.app, first, {
      email: newEmail,
      currentPassword: OWNER_PASSWORD,
    });
    const body = response.json() as { user: PublicUserBody };

    expect(response.statusCode).toBe(200);
    expect(body.user.email).toBe(newEmail);

    const oldEmailLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD },
    });
    expect(oldEmailLogin.statusCode).toBe(401);

    const newEmailLogin = await login(ctx.app, newEmail, OWNER_PASSWORD);
    expect(newEmailLogin.user.email).toBe(newEmail);

    const otherRevoked = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: second.cookies,
    });
    expect(otherRevoked.statusCode).toBe(401);

    const currentStillValid = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: first.cookies,
    });
    expect(currentStillValid.statusCode).toBe(200);

    const audit = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'user.profile_updated'));
    expect(audit[0]?.metadata).toMatchObject({
      changed: ['email'],
      emailFrom: OWNER_EMAIL,
      emailTo: newEmail,
    });
    // Секретов в аудите нет.
    expect(JSON.stringify(audit[0]?.metadata)).not.toContain(OWNER_PASSWORD);
  });

  it('невалидный email → 400; пустое тело → 400; без сессии → 401; без CSRF → 403', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const badEmail = await patchProfile(ctx.app, owner, {
      email: 'not-an-email',
      currentPassword: OWNER_PASSWORD,
    });
    expect(badEmail.statusCode).toBe(400);

    const empty = await patchProfile(ctx.app, owner, {});
    expect(empty.statusCode).toBe(400);
    expect((empty.json() as ErrorBody).error.message).toContain('Нет изменений');

    // CSRF проверяется раньше аутентификации: без cookie/заголовка → 403.
    const anonymous = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/profile',
      payload: { name: 'Аноним' },
    });
    expect(anonymous.statusCode).toBe(403);

    // С валидной double-submit парой, но без сессии → 401 UNAUTHORIZED.
    const anonymousWithCsrf = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/profile',
      payload: { name: 'Аноним' },
      cookies: { csrf_token: 'anonymous-csrf-value' },
      headers: { 'x-csrf-token': 'anonymous-csrf-value' },
    });
    expect(anonymousWithCsrf.statusCode).toBe(401);
    expect((anonymousWithCsrf.json() as ErrorBody).error.code).toBe('UNAUTHORIZED');

    const noCsrf = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/profile',
      payload: { name: 'Без CSRF' },
      cookies: owner.cookies,
    });
    expect(noCsrf.statusCode).toBe(403);
  });
});

describe('GET /api/v1/auth/sessions', () => {
  const ctx = useTestApp();

  it('список своих активных сессий с меткой current, новые сверху', async () => {
    await setupCompany(ctx.app);
    const first = await login(ctx.app);
    const second = await login(ctx.app);

    const response = await getSessions(ctx.app, first);
    const body = response.json() as {
      items: Array<{
        id: string;
        createdAt: string;
        expiresAt: string;
        ip: string | null;
        userAgent: string | null;
        current: boolean;
      }>;
    };

    expect(response.statusCode).toBe(200);
    expect(body.items).toHaveLength(2);
    expect(body.items.filter((item) => item.current)).toHaveLength(1);
    expect(body.items.filter((item) => item.current)[0]?.id).toBeTruthy();
    const newest = body.items[0]?.createdAt ?? '';
    const oldest = body.items[1]?.createdAt ?? '';
    expect(newest >= oldest).toBe(true);

    // Список не раскрывает хэш токена.
    expect(JSON.stringify(body)).not.toContain('tokenHash');

    const otherUser = await createStaffUser(ctx.db, (await getCompany(ctx.db)).id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    const manager = await login(ctx.app, MANAGER_EMAIL, MANAGER_PASSWORD);
    const managerSessions = await getSessions(ctx.app, manager);
    const managerBody = managerSessions.json() as { items: Array<{ id: string }> };

    // Владелец видит только свои две сессии, не сессию менеджера.
    expect(body.items.map((item) => item.id)).not.toContain(managerBody.items[0]?.id);
    expect(managerBody.items).toHaveLength(1);
    expect(managerBody.items[0]?.id).toBeTruthy();
    expect(second.user.id).toBe(first.user.id);
    expect(otherUser.id).not.toBe(first.user.id);
  });

  it('без сессии → 401', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/sessions' });
    expect(response.statusCode).toBe(401);
  });
});

describe('DELETE /api/v1/auth/sessions/:id', () => {
  const ctx = useTestApp();

  it('отзыв чужой (не текущей) своей сессии: 204, она получает 401, аудит', async () => {
    await setupCompany(ctx.app);
    const first = await login(ctx.app);
    const second = await login(ctx.app);

    const list = (await getSessions(ctx.app, first)).json() as {
      items: Array<{ id: string; current: boolean }>;
    };
    const otherSession = list.items.find((item) => !item.current);

    expect(otherSession).toBeDefined();

    const response = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/sessions/${otherSession?.id}`,
      cookies: first.cookies,
      headers: requestSecurity(first.cookies).headers,
    });

    expect(response.statusCode).toBe(204);

    const revoked = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: second.cookies,
    });
    expect(revoked.statusCode).toBe(401);

    const current = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: first.cookies,
    });
    expect(current.statusCode).toBe(200);

    expect(await auditActions(ctx.db)).toContain('auth.session_revoked');

    const rows = await ctx.db.select().from(sessions).where(eq(sessions.id, otherSession?.id ?? ''));
    expect(rows[0]?.revokedAt).not.toBeNull();
  });

  it('текущая сессия → 400 VALIDATION_ERROR; чужой id → 404', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    const owner = await login(ctx.app);

    const ownerList = (await getSessions(ctx.app, owner)).json() as {
      items: Array<{ id: string; current: boolean }>;
    };
    const currentId = ownerList.items.find((item) => item.current)?.id;

    const current = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/sessions/${currentId}`,
      cookies: owner.cookies,
      headers: requestSecurity(owner.cookies).headers,
    });
    expect(current.statusCode).toBe(400);
    expect((current.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
    expect((current.json() as ErrorBody).error.message).toContain('текущую');

    const manager = await login(ctx.app, MANAGER_EMAIL, MANAGER_PASSWORD);
    const managerList = (await getSessions(ctx.app, manager)).json() as {
      items: Array<{ id: string }>;
    };
    const managerSessionId = managerList.items[0]?.id;

    const foreign = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/sessions/${managerSessionId}`,
      cookies: owner.cookies,
      headers: requestSecurity(owner.cookies).headers,
    });
    expect(foreign.statusCode).toBe(404);
    expect((foreign.json() as ErrorBody).error.code).toBe('NOT_FOUND');

    const unknown = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/auth/sessions/00000000-0000-4000-8000-000000000000',
      cookies: owner.cookies,
      headers: requestSecurity(owner.cookies).headers,
    });
    expect(unknown.statusCode).toBe(404);

    // Чужая сессия менеджера не отозвана.
    const managerStillValid = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: manager.cookies,
    });
    expect(managerStillValid.statusCode).toBe(200);
  });

  it('без CSRF → 403; без сессии → 401', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const noCsrf = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/auth/sessions/00000000-0000-4000-8000-000000000000',
      cookies: owner.cookies,
    });
    expect(noCsrf.statusCode).toBe(403);

    const anonymous = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/auth/sessions/00000000-0000-4000-8000-000000000000',
    });
    expect(anonymous.statusCode).toBe(403); // CSRF проверяется раньше аутентификации
  });
});

describe('POST /api/v1/auth/sessions/revoke-others', () => {
  const ctx = useTestApp();

  it('отзывает все остальные сессии: 200 { revoked }, текущая работает, аудит', async () => {
    await setupCompany(ctx.app);
    const first = await login(ctx.app);
    const second = await login(ctx.app);
    const third = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/sessions/revoke-others',
      cookies: first.cookies,
      headers: requestSecurity(first.cookies).headers,
    });
    const body = response.json() as { revoked: number };

    expect(response.statusCode).toBe(200);
    expect(body.revoked).toBe(2);

    for (const other of [second, third]) {
      const me = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        cookies: other.cookies,
      });
      expect(me.statusCode).toBe(401);
    }

    const current = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: first.cookies,
    });
    expect(current.statusCode).toBe(200);

    const audit = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'auth.sessions_revoked_others'));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.metadata).toMatchObject({ revoked: 2 });
  });
});

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { auditLog, sessions, users } from '@autopartsdemo/db';

import { sha256Hex } from '../lib/crypto.js';
import {
  OWNER_EMAIL,
  auditActions,
  createStaffUser,
  findUserByEmailInDb,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
  type PublicUserBody,
} from '../test/helpers.js';

const MANAGER_EMAIL = 'manager@example.test';
const MANAGER_PASSWORD = 'ManagerPassword!123';
const ACCOUNTANT_EMAIL = 'accountant@example.test';
const ACCOUNTANT_PASSWORD = 'AccountantPassword!123';

describe('GET /api/v1/staff', () => {
  const ctx = useTestApp();

  it('owner (staff:read) получает список без секретов', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
      name: 'Менеджер Тестовый',
    });

    const owner = await login(ctx.app);
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/staff',
      cookies: owner.cookies,
    });
    const body = response.json() as { items: PublicUserBody[] };

    expect(response.statusCode).toBe(200);
    expect(body.items).toHaveLength(2);
    const emails = body.items.map((item) => item.email).sort();
    expect(emails).toEqual([MANAGER_EMAIL, OWNER_EMAIL]);

    const manager = body.items.find((item) => item.email === MANAGER_EMAIL);
    expect(manager?.role).toBe('manager');
    expect(manager).not.toHaveProperty('passwordHash');
    expect(manager).not.toHaveProperty('inviteTokenHash');
  });

  it('manager и accountant без staff:read → 403 + аудит authz.denied', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    await createStaffUser(ctx.db, company.id, {
      email: ACCOUNTANT_EMAIL,
      role: 'accountant',
      password: ACCOUNTANT_PASSWORD,
    });

    const manager = await login(ctx.app, MANAGER_EMAIL, MANAGER_PASSWORD);
    const accountant = await login(ctx.app, ACCOUNTANT_EMAIL, ACCOUNTANT_PASSWORD);

    const managerResponse = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/staff',
      cookies: manager.cookies,
    });
    const accountantResponse = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/staff',
      cookies: accountant.cookies,
    });

    expect(managerResponse.statusCode).toBe(403);
    expect((managerResponse.json() as ErrorBody).error.code).toBe('FORBIDDEN');
    expect(accountantResponse.statusCode).toBe(403);
    expect((accountantResponse.json() as ErrorBody).error.code).toBe('FORBIDDEN');

    const denied = await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'authz.denied'));
    expect(denied).toHaveLength(2);
    expect(denied[0]?.metadata).toMatchObject({ permission: 'staff:read', method: 'GET' });
  });

  it('без сессии → 401 UNAUTHORIZED', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/staff' });

    expect(response.statusCode).toBe(401);
    expect((response.json() as ErrorBody).error.code).toBe('UNAUTHORIZED');
  });
});

describe('POST /api/v1/staff/invites', () => {
  const ctx = useTestApp();

  it('owner приглашает сотрудника: 201, status=invited, в БД только хэш токена, аудит', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/staff/invites',
      payload: { email: 'new.manager@example.test', role: 'manager' },
      cookies: owner.cookies,
      headers: requestSecurity(owner.cookies).headers,
    });
    const body = response.json() as { user: PublicUserBody; inviteToken: string };

    expect(response.statusCode).toBe(201);
    expect(body.user.email).toBe('new.manager@example.test');
    expect(body.user.role).toBe('manager');
    expect(body.user.status).toBe('invited');
    expect(typeof body.inviteToken).toBe('string');
    expect(body.inviteToken.length).toBeGreaterThanOrEqual(32);
    expect(body.user).not.toHaveProperty('inviteTokenHash');

    const invited = await findUserByEmailInDb(ctx.db, 'new.manager@example.test');
    expect(invited?.inviteTokenHash).toBe(sha256Hex(body.inviteToken));
    expect(invited?.inviteTokenHash).not.toBe(body.inviteToken);
    expect(invited?.passwordHash).toBeNull();

    expect(await auditActions(ctx.db)).toContain('staff.invited');
  });

  it('manager и accountant не имеют staff:invite → 403 (CSRF при этом пройден)', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    await createStaffUser(ctx.db, company.id, {
      email: ACCOUNTANT_EMAIL,
      role: 'accountant',
      password: ACCOUNTANT_PASSWORD,
    });

    const manager = await login(ctx.app, MANAGER_EMAIL, MANAGER_PASSWORD);
    const accountant = await login(ctx.app, ACCOUNTANT_EMAIL, ACCOUNTANT_PASSWORD);

    for (const logged of [manager, accountant]) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/staff/invites',
        payload: { email: 'attempt@example.test', role: 'manager' },
        cookies: logged.cookies,
        headers: requestSecurity(logged.cookies).headers,
      });
      const body = response.json() as ErrorBody;

      expect(response.statusCode).toBe(403);
      expect(body.error.code).toBe('FORBIDDEN');
      expect(body.error.message).not.toContain('CSRF');
    }

    expect(await ctx.db.select().from(users)).toHaveLength(3);
  });

  it('повторный invite (в другом регистре) → 409; неверные email/роль → 400', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const first = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/staff/invites',
      payload: { email: 'dup@example.test', role: 'manager' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(first.statusCode).toBe(201);

    const duplicate = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/staff/invites',
      payload: { email: 'DUP@example.test', role: 'manager' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(duplicate.statusCode).toBe(409);
    expect((duplicate.json() as ErrorBody).error.code).toBe('CONFLICT');

    const badEmail = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/staff/invites',
      payload: { email: 'not-an-email', role: 'manager' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(badEmail.statusCode).toBe(400);

    const badRole = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/staff/invites',
      payload: { email: 'role@example.test', role: 'superadmin' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(badRole.statusCode).toBe(400);
    expect((badRole.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');

    expect(await ctx.db.select().from(users)).toHaveLength(2);
  });

  it('invite без CSRF-заголовка → 403 (не проверка прав)', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/staff/invites',
      payload: { email: 'csrf@example.test', role: 'manager' },
      cookies: owner.cookies,
    });

    expect(response.statusCode).toBe(403);
    expect((response.json() as ErrorBody).error.message).toContain('CSRF');
    expect(await ctx.db.select().from(users)).toHaveLength(1);
  });
});

describe('PATCH /api/v1/staff/:id/role', () => {
  const ctx = useTestApp();

  it('owner меняет роль и пишет аудит staff.role_changed', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const manager = await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const response = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${manager.id}/role`,
      payload: { role: 'accountant' },
      cookies: security.cookies,
      headers: security.headers,
    });
    const body = response.json() as { user: PublicUserBody };

    expect(response.statusCode).toBe(200);
    expect(body.user.role).toBe('accountant');

    const changed = await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'staff.role_changed'));
    expect(changed).toHaveLength(1);
    expect(changed[0]?.metadata).toMatchObject({ from: 'manager', to: 'accountant' });
  });

  it('нельзя понизить последнего владельца → 400', async () => {
    const owner = await setupCompany(ctx.app);
    const logged = await login(ctx.app);
    const security = requestSecurity(logged.cookies);

    const response = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${owner.id}/role`,
      payload: { role: 'manager' },
      cookies: security.cookies,
      headers: security.headers,
    });
    const body = response.json() as ErrorBody;

    expect(response.statusCode).toBe(400);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toContain('последнего владельца');
  });

  it('несуществующий id → 404, кривой uuid → 400, manager → 403', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });

    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const notFound = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/staff/00000000-0000-4000-8000-000000000000/role',
      payload: { role: 'manager' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(notFound.statusCode).toBe(404);

    const badId = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/staff/not-a-uuid/role',
      payload: { role: 'manager' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(badId.statusCode).toBe(400);

    const manager = await login(ctx.app, MANAGER_EMAIL, MANAGER_PASSWORD);
    const forbidden = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/staff/${company.id}/role`,
      payload: { role: 'accountant' },
      cookies: manager.cookies,
      headers: requestSecurity(manager.cookies).headers,
    });
    expect(forbidden.statusCode).toBe(403);
  });
});

describe('POST /api/v1/staff/:id/deactivate', () => {
  const ctx = useTestApp();

  it('деактивирует сотрудника, отзывает его сессии, аудит; вход запрещён', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const manager = await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    const managerSession = await login(ctx.app, MANAGER_EMAIL, MANAGER_PASSWORD);

    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/staff/${manager.id}/deactivate`,
      cookies: security.cookies,
      headers: security.headers,
    });

    expect(response.statusCode).toBe(204);

    const managerRow = await findUserByEmailInDb(ctx.db, MANAGER_EMAIL);
    expect(managerRow?.status).toBe('deactivated');

    const managerSessions = await ctx.db.select().from(sessions).where(eq(sessions.userId, manager.id));
    expect(managerSessions.length).toBeGreaterThan(0);
    expect(managerSessions.every((session) => session.revokedAt !== null)).toBe(true);

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: managerSession.cookies,
    });
    expect(me.statusCode).toBe(401);

    const loginAttempt = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: MANAGER_EMAIL, password: MANAGER_PASSWORD },
    });
    expect(loginAttempt.statusCode).toBe(401);

    expect(await auditActions(ctx.db)).toContain('staff.deactivated');
  });

  it('нельзя деактивировать себя → 400', async () => {
    const owner = await setupCompany(ctx.app);
    const logged = await login(ctx.app);
    const security = requestSecurity(logged.cookies);

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/staff/${owner.id}/deactivate`,
      cookies: security.cookies,
      headers: security.headers,
    });
    const body = response.json() as ErrorBody;

    expect(response.statusCode).toBe(400);
    expect(body.error.message).toContain('собственный');
  });

  it('несуществующий сотрудник → 404', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/staff/00000000-0000-4000-8000-000000000000/deactivate',
      cookies: security.cookies,
      headers: security.headers,
    });

    expect(response.statusCode).toBe(404);
  });
});

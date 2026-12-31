import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { auditLog, users } from '@autopartsdemo/db';

import { sha256Hex } from '../lib/crypto.js';
import { saveMailConfig } from '../services/mail/config.js';
import {
  MailTransportError,
  type MailSendInput,
  type MailTransport,
} from '../services/mail/transport.js';
import {
  auditActions,
  createStaffUser,
  findUserByEmailInDb,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
  type LoggedIn,
  type PublicUserBody,
} from '../test/helpers.js';

const INVITE_PASSWORD = 'InvitedManagerPassword!123';
const MANAGER_EMAIL = 'manager@example.test';
const MANAGER_PASSWORD = 'ManagerPassword!123';

interface InviteBody {
  user: PublicUserBody;
  inviteToken: string;
  inviteExpiresAt: string;
}

function inviteStaff(
  app: Parameters<typeof setupCompany>[0],
  owner: LoggedIn,
  email: string,
  role = 'manager',
) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/staff/invites',
    payload: { email, role },
    cookies: owner.cookies,
    headers: requestSecurity(owner.cookies).headers,
  });
}

function acceptInvite(
  app: Parameters<typeof setupCompany>[0],
  payload: Record<string, unknown>,
) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/invite/accept',
    payload,
  });
}

function requestPasswordReset(
  app: Parameters<typeof setupCompany>[0],
  owner: LoggedIn,
  userId: string,
) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/staff/${userId}/password-reset-link`,
    cookies: owner.cookies,
    headers: requestSecurity(owner.cookies).headers,
  });
}

function consumePasswordReset(
  app: Parameters<typeof setupCompany>[0],
  payload: Record<string, unknown>,
) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/password-reset',
    payload,
  });
}

describe('POST /api/v1/staff/invites — inviteExpiresAt', () => {
  const ctx = useTestApp();

  it('возвращает inviteExpiresAt на 7 суток и хранит срок в БД', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const response = await inviteStaff(ctx.app, owner, 'future.manager@example.test');
    const body = response.json() as InviteBody;

    expect(response.statusCode).toBe(201);
    expect(typeof body.inviteExpiresAt).toBe('string');

    const expiresInMs = new Date(body.inviteExpiresAt).getTime() - Date.now();
    expect(expiresInMs).toBeGreaterThan(7 * 24 * 60 * 60 * 1000 - 120_000);
    expect(expiresInMs).toBeLessThanOrEqual(7 * 24 * 60 * 60 * 1000 + 120_000);

    const invited = await findUserByEmailInDb(ctx.db, 'future.manager@example.test');
    expect(invited?.inviteExpiresAt?.toISOString()).toBe(body.inviteExpiresAt);
    expect(invited?.inviteTokenHash).toBe(sha256Hex(body.inviteToken));
    expect(invited?.passwordHash).toBeNull();

    // GET /staff показывает срок приглашения для UI «истекает …».
    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/staff',
      cookies: owner.cookies,
    });
    const listBody = list.json() as { items: PublicUserBody[] };
    const invitedInList = listBody.items.find((item) => item.email === 'future.manager@example.test');

    expect(invitedInList?.inviteExpiresAt).toBe(body.inviteExpiresAt);
    expect(invitedInList?.status).toBe('invited');
    // Хэш токена наружу не отдаётся.
    expect(invitedInList).not.toHaveProperty('inviteTokenHash');
    expect(invitedInList).not.toHaveProperty('resetTokenHash');
  });
});

describe('POST /api/v1/auth/invite/accept', () => {
  const ctx = useTestApp();

  it('приглашение работает один раз: accept → active + cookie, вход возможен, повтор → 400', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const invite = (await inviteStaff(ctx.app, owner, 'invited@example.test')).json() as InviteBody;

    const accepted = await acceptInvite(ctx.app, {
      token: invite.inviteToken,
      name: 'Приглашённый Менеджер',
      password: INVITE_PASSWORD,
    });
    const acceptedBody = accepted.json() as { user: PublicUserBody };

    expect(accepted.statusCode).toBe(200);
    expect(acceptedBody.user.email).toBe('invited@example.test');
    expect(acceptedBody.user.name).toBe('Приглашённый Менеджер');
    expect(acceptedBody.user.status).toBe('active');
    expect(acceptedBody.user.role).toBe('manager');

    // Cookie сессии + CSRF-токен выданы; сессия работает.
    const sessionCookie = accepted.cookies.find((cookie) => cookie.name === 'autopartsdemo_session');
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(accepted.cookies.some((cookie) => cookie.name === 'csrf_token')).toBe(true);

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: { autopartsdemo_session: sessionCookie?.value ?? '' },
    });
    expect(me.statusCode).toBe(200);

    // Приглашение обнулено, пароль — Argon2id-хэш.
    const row = await findUserByEmailInDb(ctx.db, 'invited@example.test');
    expect(row?.status).toBe('active');
    expect(row?.inviteTokenHash).toBeNull();
    expect(row?.inviteExpiresAt).toBeNull();
    expect(row?.passwordHash?.startsWith('$argon2id$')).toBe(true);

    // После принятия вход по паролю возможен.
    const logged = await login(ctx.app, 'invited@example.test', INVITE_PASSWORD);
    expect(logged.user.status).toBe('active');

    // Повторное использование токена → 400 INVITE_INVALID (одинаковый ответ).
    const reused = await acceptInvite(ctx.app, {
      token: invite.inviteToken,
      name: 'Повтор',
      password: INVITE_PASSWORD,
    });
    expect(reused.statusCode).toBe(400);
    expect((reused.json() as ErrorBody).error.code).toBe('INVITE_INVALID');

    expect(await auditActions(ctx.db)).toContain('staff.invite_accepted');
  });

  it('приглашённый не может войти до принятия (401)', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    await inviteStaff(ctx.app, owner, 'not.accepted@example.test');

    const attempt = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'not.accepted@example.test', password: INVITE_PASSWORD },
    });

    expect(attempt.statusCode).toBe(401);
  });

  it('истёкший токен → 400 INVITE_INVALID', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const invite = (await inviteStaff(ctx.app, owner, 'expired@example.test')).json() as InviteBody;

    await ctx.db
      .update(users)
      .set({ inviteExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(users.id, invite.user.id));

    const response = await acceptInvite(ctx.app, {
      token: invite.inviteToken,
      name: 'Истёкший',
      password: INVITE_PASSWORD,
    });

    expect(response.statusCode).toBe(400);
    expect((response.json() as ErrorBody).error.code).toBe('INVITE_INVALID');
  });

  it('деактивированный не может принять приглашение (400) и войти (401)', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const invite = (await inviteStaff(ctx.app, owner, 'deactivated.invite@example.test')).json() as InviteBody;

    await ctx.db
      .update(users)
      .set({ status: 'deactivated' })
      .where(eq(users.id, invite.user.id));

    const accepted = await acceptInvite(ctx.app, {
      token: invite.inviteToken,
      name: 'Деактивированный',
      password: INVITE_PASSWORD,
    });
    expect(accepted.statusCode).toBe(400);
    expect((accepted.json() as ErrorBody).error.code).toBe('INVITE_INVALID');

    const loginAttempt = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'deactivated.invite@example.test', password: INVITE_PASSWORD },
    });
    expect(loginAttempt.statusCode).toBe(401);
  });

  it('неизвестный токен и короткий пароль → 400 (без раскрытия деталей)', async () => {
    await setupCompany(ctx.app);

    const unknown = await acceptInvite(ctx.app, {
      token: 'unknown-token-value',
      name: 'Кто-то',
      password: INVITE_PASSWORD,
    });
    expect(unknown.statusCode).toBe(400);
    expect((unknown.json() as ErrorBody).error.code).toBe('INVITE_INVALID');

    const owner = await login(ctx.app);
    const invite = (await inviteStaff(ctx.app, owner, 'short.pass@example.test')).json() as InviteBody;

    const shortPassword = await acceptInvite(ctx.app, {
      token: invite.inviteToken,
      name: 'Короткий Пароль',
      password: 'short',
    });
    expect(shortPassword.statusCode).toBe(400);
    expect((shortPassword.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
  });
});

describe('POST /api/v1/staff/:id/password-reset-link', () => {
  const ctx = useTestApp();

  it('owner выдаёт ссылку: 201, в БД хэш, сессии сотрудника отозваны, аудит', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const manager = await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    const managerSession = await login(ctx.app, MANAGER_EMAIL, MANAGER_PASSWORD);
    const owner = await login(ctx.app);

    const response = await requestPasswordReset(ctx.app, owner, manager.id);
    const body = response.json() as {
      resetToken: string;
      expiresAt: string;
      user: PublicUserBody;
    };

    expect(response.statusCode).toBe(201);
    expect(body.user.id).toBe(manager.id);
    expect(typeof body.resetToken).toBe('string');
    expect(body.resetToken.length).toBeGreaterThanOrEqual(32);

    const expiresInMs = new Date(body.expiresAt).getTime() - Date.now();
    expect(expiresInMs).toBeGreaterThan(60 * 60 * 1000 - 120_000);
    expect(expiresInMs).toBeLessThanOrEqual(60 * 60 * 1000 + 120_000);

    const row = await findUserByEmailInDb(ctx.db, MANAGER_EMAIL);
    expect(row?.resetTokenHash).toBe(sha256Hex(body.resetToken));
    expect(row?.resetTokenHash).not.toBe(body.resetToken);
    expect(row?.resetExpiresAt?.toISOString()).toBe(body.expiresAt);

    // Сессии сотрудника отозваны.
    const managerMe = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: managerSession.cookies,
    });
    expect(managerMe.statusCode).toBe(401);

    expect(await auditActions(ctx.db)).toContain('staff.password_reset_issued');
  });

  it('сброс пароля: 204, одноразово, старый пароль не работает, сессии отозваны, аудит', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const manager = await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    await login(ctx.app, MANAGER_EMAIL, MANAGER_PASSWORD);
    const owner = await login(ctx.app);
    const issued = (await requestPasswordReset(ctx.app, owner, manager.id)).json() as {
      resetToken: string;
      expiresAt: string;
    };
    const newPassword = 'NewManagerPassword!456';

    const response = await consumePasswordReset(ctx.app, {
      token: issued.resetToken,
      newPassword,
    });

    expect(response.statusCode).toBe(204);

    const oldPassword = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: MANAGER_EMAIL, password: MANAGER_PASSWORD },
    });
    expect(oldPassword.statusCode).toBe(401);

    const newLogin = await login(ctx.app, MANAGER_EMAIL, newPassword);
    expect(newLogin.user.email).toBe(MANAGER_EMAIL);

    // Токен одноразовый: повтор → 400 RESET_INVALID.
    const reused = await consumePasswordReset(ctx.app, {
      token: issued.resetToken,
      newPassword: 'AnotherPassword!789',
    });
    expect(reused.statusCode).toBe(400);
    expect((reused.json() as ErrorBody).error.code).toBe('RESET_INVALID');

    // Поля сброса обнулены, аудит записан.
    const row = await findUserByEmailInDb(ctx.db, MANAGER_EMAIL);
    expect(row?.resetTokenHash).toBeNull();
    expect(row?.resetExpiresAt).toBeNull();
    expect(await auditActions(ctx.db)).toContain('auth.password_reset');
  });

  it('истёкший токен сброса → 400 RESET_INVALID', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const manager = await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    const owner = await login(ctx.app);
    const issued = (await requestPasswordReset(ctx.app, owner, manager.id)).json() as {
      resetToken: string;
    };

    await ctx.db
      .update(users)
      .set({ resetExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(users.id, manager.id));

    const response = await consumePasswordReset(ctx.app, {
      token: issued.resetToken,
      newPassword: 'ExpiredPassword!789',
    });

    expect(response.statusCode).toBe(400);
    expect((response.json() as ErrorBody).error.code).toBe('RESET_INVALID');
  });

  it('manager без staff:manage → 403; неизвестный id → 404; деактивированный → 400', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const manager = await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    const managerLogged = await login(ctx.app, MANAGER_EMAIL, MANAGER_PASSWORD);
    const owner = await login(ctx.app);

    const forbidden = await requestPasswordReset(ctx.app, managerLogged, manager.id);
    expect(forbidden.statusCode).toBe(403);
    expect((forbidden.json() as ErrorBody).error.code).toBe('FORBIDDEN');

    const unknown = await requestPasswordReset(
      ctx.app,
      owner,
      '00000000-0000-4000-8000-000000000000',
    );
    expect(unknown.statusCode).toBe(404);

    // Деактивированный сотрудник: 400.
    const victim = await createStaffUser(ctx.db, company.id, {
      email: 'victim@example.test',
      role: 'accountant',
      password: 'VictimPassword!123',
    });
    await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/staff/${victim.id}/deactivate`,
      cookies: owner.cookies,
      headers: requestSecurity(owner.cookies).headers,
    });

    const deactivated = await requestPasswordReset(ctx.app, owner, victim.id);
    expect(deactivated.statusCode).toBe(400);
    expect((deactivated.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
  });

  it('без CSRF → 403', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const manager = await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    const owner = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/staff/${manager.id}/password-reset-link`,
      cookies: owner.cookies,
    });

    expect(response.statusCode).toBe(403);
  });
});


describe('staff email delivery: invite/reset через SMTP', () => {
  const sent: MailSendInput[] = [];
  let failSend = false;
  const fakeTransport: MailTransport = {
    async send(input) {
      if (failSend) throw new MailTransportError('SMTP отклонил авторизацию: проверьте логин и пароль приложения');
      sent.push(input);
      return { messageId: 'staff-test' };
    },
  };
  const mailCtx = useTestApp({ mailTransport: fakeTransport });
  const secretsKey = Buffer.alloc(32, 21).toString('base64');
  const MAIL = {
    host: 'smtp.mail.ru',
    port: 465,
    secure: true,
    user: 'smtp-fixture-6@example.test',
    password: 'secret-mail-password',
    from: 'smtp-fixture-6@example.test',
    fromName: 'AutoPartsDemo',
  };

  beforeEach(() => {
    sent.length = 0;
    failSend = false;
    process.env['AUTOPARTS_DEMO_SECRETS_KEY'] = secretsKey;
  });
  afterAll(() => {
    delete process.env['AUTOPARTS_DEMO_SECRETS_KEY'];
  });

  async function setupOwnerAndMail(): Promise<{ owner: LoggedIn; companyId: string }> {
    await setupCompany(mailCtx.app);
    const company = await getCompany(mailCtx.db);
    const owner = await login(mailCtx.app);
    await saveMailConfig(mailCtx.db, {
      companyId: company.id,
      userId: owner.user.id,
      input: MAIL,
    });

    return { owner, companyId: company.id };
  }

  function invite(owner: LoggedIn, payload: Record<string, unknown>) {
    const security = requestSecurity(owner.cookies);

    return mailCtx.app.inject({
      method: 'POST',
      url: '/api/v1/staff/invites',
      payload,
      cookies: security.cookies,
      headers: security.headers,
    });
  }

  it('invite: SMTP sent, токен остаётся, письмо содержит ссылку и роль', async () => {
    const { owner } = await setupOwnerAndMail();
    const response = await invite(owner, { email: 'invited@example.test', role: 'manager' });
    expect(response.statusCode).toBe(201);
    const body = response.json() as {
      inviteToken: string;
      emailDelivery: { status: string };
    };
    expect(body.emailDelivery).toEqual({ status: 'sent' });
    expect(body.inviteToken.length).toBeGreaterThan(20);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('invited@example.test');
    expect(sent[0]?.text).toContain(`/invite/${body.inviteToken}`);
    expect(sent[0]?.html).toContain('Менеджер');
    expect(JSON.stringify(sent[0])).not.toContain(MAIL.password);

    const actions = await auditActions(mailCtx.db);
    expect(actions).toContain('staff.invite_email_sent');
    const audits = await mailCtx.db.select().from(auditLog);
    expect(JSON.stringify(audits)).not.toContain(body.inviteToken);
    expect(JSON.stringify(audits)).not.toContain(MAIL.password);
  });

  it('invite: SMTP failed → 201 emailDelivery.failed, токен всё равно есть; audit без токена', async () => {
    const { owner } = await setupOwnerAndMail();
    failSend = true;
    const response = await invite(owner, { email: 'invite-fail@example.test', role: 'accountant' });
    expect(response.statusCode).toBe(201);
    const body = response.json() as {
      inviteToken: string;
      emailDelivery: { status: string; error?: string };
    };
    expect(body.emailDelivery.status).toBe('failed');
    expect(body.emailDelivery.error).toContain('SMTP');
    expect(body.inviteToken.length).toBeGreaterThan(20);
    const audits = await mailCtx.db.select().from(auditLog);
    const actions = await auditActions(mailCtx.db);
    expect(actions).toContain('staff.invite_email_failed');
    expect(JSON.stringify(audits)).not.toContain(body.inviteToken);
    expect(JSON.stringify(audits)).not.toContain(MAIL.password);
  });

  it('invite: SMTP не настроен → 201 emailDelivery.not_configured, токен есть', async () => {
    await setupCompany(mailCtx.app);
    const owner = await login(mailCtx.app);
    const response = await invite(owner, { email: 'no-smtp@example.test', role: 'manager' });
    expect(response.statusCode).toBe(201);
    const body = response.json() as {
      inviteToken: string;
      emailDelivery: { status: string };
    };
    expect(body.emailDelivery).toEqual({ status: 'not_configured' });
    expect(body.inviteToken.length).toBeGreaterThan(20);
    expect(await auditActions(mailCtx.db)).toContain('staff.invite_email_failed');
  });

  it('invite sendEmail:false — письмо не отправляется, emailDelivery отсутствует', async () => {
    const { owner } = await setupOwnerAndMail();
    const response = await invite(owner, {
      email: 'manual@example.test',
      role: 'manager',
      sendEmail: false,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).not.toHaveProperty('emailDelivery');
    expect(sent).toHaveLength(0);
  });

  it('password reset: sent с ссылкой /reset, failed с токеном, audit без токена', async () => {
    const { owner, companyId } = await setupOwnerAndMail();
    const manager = await createStaffUser(mailCtx.db, companyId, {
      email: 'reset-manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    const security = requestSecurity(owner.cookies);
    const sentReset = await mailCtx.app.inject({
      method: 'POST',
      url: `/api/v1/staff/${manager.id}/password-reset-link`,
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(sentReset.statusCode).toBe(201);
    const sentBody = sentReset.json() as { resetToken: string; emailDelivery: { status: string } };
    expect(sentBody.emailDelivery.status).toBe('sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain(`/reset/${sentBody.resetToken}`);
    expect(await auditActions(mailCtx.db)).toContain('staff.password_reset_email_sent');

    failSend = true;
    const failedReset = await mailCtx.app.inject({
      method: 'POST',
      url: `/api/v1/staff/${manager.id}/password-reset-link`,
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(failedReset.statusCode).toBe(201);
    const failedBody = failedReset.json() as { resetToken: string; emailDelivery: { status: string } };
    expect(failedBody.emailDelivery.status).toBe('failed');
    expect(failedBody.resetToken.length).toBeGreaterThan(20);
    const audits = await mailCtx.db.select().from(auditLog);
    expect(JSON.stringify(audits)).not.toContain(failedBody.resetToken);
    expect(JSON.stringify(audits)).not.toContain(MAIL.password);
  });
});

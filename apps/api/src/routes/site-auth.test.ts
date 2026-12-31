import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';

import { getCompany, setupCompany, TEST_ENV, useTestDatabase } from '../test/helpers.js';
import { createTestApp } from '../test/helpers.js';
import { saveMailConfig } from '../services/mail/config.js';
import {
  MailTransportError,
  type MailSendInput,
  type MailTransport,
} from '../services/mail/transport.js';

const database = useTestDatabase();
const SECRETS_KEY = Buffer.alloc(32, 33).toString('base64');
const MAIL_CONFIG = {
  host: 'smtp.mail.ru',
  port: 465,
  secure: true,
  user: 'smtp-fixture-6@example.test',
  password: 'site-mail-password',
  from: 'smtp-fixture-6@example.test',
  fromName: 'AutoPartsDemo Site',
};

interface SiteCtx {
  app: FastifyInstance;
  companyId: string;
  ownerId: string;
  sent: MailSendInput[];
  setFail: (value: boolean) => void;
}

let ctx: SiteCtx;
let failSend = false;

async function bootstrap(configured: boolean): Promise<SiteCtx> {
  const sent: MailSendInput[] = [];
  const transport: MailTransport = {
    async send(input) {
      if (failSend) throw new MailTransportError('SMTP отклонил авторизацию');
      sent.push(input);
      return { messageId: 'site-message' };
    },
  };
  const setupApp = await createTestApp(database.db);
  const owner = await setupCompany(setupApp);
  const company = await getCompany(database.db);
  await setupApp.close();
  const app = await createTestApp(database.db, {
    env: { ...TEST_ENV, ...(configured ? { SITE_COMPANY_ID: company.id } : {}) },
    mailTransport: transport,
  });

  return {
    app,
    companyId: company.id,
    ownerId: owner.id,
    sent,
    setFail: (value) => {
      failSend = value;
    },
  };
}

function cookiesOf(response: { cookies: Array<{ name: string; value: string }> }): Record<string, string> {
  return Object.fromEntries(response.cookies.map((cookie: { name: string; value: string }) => [cookie.name, cookie.value]));
}

async function siteCsrf(app: FastifyInstance): Promise<{ cookie: string; headers: Record<string, string> }> {
  const response = await app.inject({ method: 'GET', url: '/api/site/v1/auth/csrf' });
  expect(response.statusCode).toBe(204);
  const cookie = cookiesOf(response)['site_csrf'];
  if (cookie === undefined) throw new Error('site_csrf не выдан');

  return { cookie, headers: { 'x-site-csrf-token': cookie } };
}

async function post(
  app: FastifyInstance,
  url: string,
  payload: Record<string, unknown>,
  csrf: { cookie: string; headers: Record<string, string> },
  cookies: Record<string, string> = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url,
    payload,
    cookies: { site_csrf: csrf.cookie, ...cookies },
    headers: csrf.headers,
  });
}

function linkToken(text: string, kind: 'verify' | 'reset'): string {
  const match = new RegExp(`/${kind}/([A-Za-z0-9_-]{10,})`, 'u').exec(text);
  if (match?.[1] === undefined) throw new Error(`Нет ${kind}-токена в письме: ${text}`);
  return match[1];
}

const PASSWORD = 'SiteCustomerPassword!123';

beforeEach(async () => {
  failSend = false;
  process.env['AUTOPARTS_DEMO_SECRETS_KEY'] = SECRETS_KEY;
  ctx = await bootstrap(true);
});

afterEach(async () => {
  await ctx.app.close();
  delete process.env['AUTOPARTS_DEMO_SECRETS_KEY'];
});

describe('/api/site/v1 auth', () => {
  it('register/verify/login/me/logout полный happy path', async () => {
    const csrf = await siteCsrf(ctx.app);
    await saveMailConfig(database.db, {
      companyId: ctx.companyId,
      userId: ctx.ownerId,
      input: MAIL_CONFIG,
    });
    const register = await post(
      ctx.app,
      '/api/site/v1/auth/register',
      {
        email: 'Customer@Example.test',
        returnTo: '/catalog/part/BOSCH/A1',
        password: PASSWORD,
        firstName: 'Иван',
        lastName: 'Покупатель',
        phone: '+7 (000) 000-00-02',
        consent: true,
      },
      csrf,
    );
    expect(register.statusCode).toBe(201);
    const registerBody = register.json() as { status: string; emailDelivery: { status: string } };
    expect(registerBody.status).toBe('pending_verification');
    expect(registerBody.emailDelivery.status).toBe('sent');
    expect(ctx.sent).toHaveLength(1);
    expect(ctx.sent[0]?.text).toContain('?returnTo=%2Fcatalog%2Fpart%2FBOSCH%2FA1');
    const verifyToken = linkToken(ctx.sent[0]?.text ?? '', 'verify');

    const unverified = await post(
      ctx.app,
      '/api/site/v1/auth/login',
      { email: 'customer@example.test', password: PASSWORD },
      csrf,
    );
    expect(unverified.statusCode).toBe(403);
    expect((unverified.json() as { error: { code: string } }).error.code).toBe('EMAIL_NOT_VERIFIED');

    const verify = await post(
      ctx.app,
      '/api/site/v1/auth/verify',
      { token: verifyToken },
      csrf,
    );
    expect(verify.statusCode).toBe(200);
    expect(verify.json()).toEqual({ status: 'verified' });
    const verifyAgain = await post(
      ctx.app,
      '/api/site/v1/auth/verify',
      { token: verifyToken },
      csrf,
    );
    expect(verifyAgain.statusCode).toBe(400);
    expect((verifyAgain.json() as { error: { code: string } }).error.code).toBe('VERIFY_INVALID');

    const login = await post(
      ctx.app,
      '/api/site/v1/auth/login',
      { email: 'CUSTOMER@example.test', password: PASSWORD },
      csrf,
    );
    expect(login.statusCode).toBe(200);
    const loginBody = login.json() as {
      customer: { id: string; email: string; firstName: string; lastName: string; phone: string; emailVerifiedAt: string | null; passwordHash?: string };
    };
    expect(loginBody.customer).toMatchObject({
      email: 'customer@example.test',
      firstName: 'Иван',
      lastName: 'Покупатель',
      phone: '+7 (000) 000-00-02',
    });
    expect(loginBody.customer.emailVerifiedAt).not.toBeNull();
    expect(loginBody.customer).not.toHaveProperty('passwordHash');
    expect(loginBody.customer).not.toHaveProperty('password_hash');
    const sessionCookie = cookiesOf(login)['site_session'];
    expect(sessionCookie).toBeDefined();
    expect(login.cookies.find((cookie) => cookie.name === 'site_session')?.httpOnly).toBe(true);

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/site/v1/auth/me',
      cookies: { site_session: sessionCookie ?? '' },
    });
    expect(me.statusCode).toBe(200);
    expect((me.json() as { customer: { id: string } }).customer.id).toBe(loginBody.customer.id);

    const logout = await post(
      ctx.app,
      '/api/site/v1/auth/logout',
      {},
      csrf,
      { site_session: sessionCookie ?? '' },
    );
    expect(logout.statusCode).toBe(204);
    expect(logout.cookies.some((cookie) => cookie.name === 'site_session')).toBe(true);

    const afterLogout = await ctx.app.inject({
      method: 'GET',
      url: '/api/site/v1/auth/me',
      cookies: { site_session: sessionCookie ?? '' },
    });
    expect(afterLogout.statusCode).toBe(401);
  });

  it('CSRF: site_csrf обязателен и не подменяется CRM csrf_token', async () => {
    const csrf = await siteCsrf(ctx.app);
    const payload = {
      email: 'csrf@example.test',
      password: PASSWORD,
      firstName: 'CSRF',
      lastName: 'Test',
      phone: '+7 000 000-00-03',
      consent: true,
    };
    const missing = await ctx.app.inject({
      method: 'POST',
      url: '/api/site/v1/auth/register',
      payload,
    });
    expect(missing.statusCode).toBe(403);

    const crmCookie = await ctx.app.inject({
      method: 'POST',
      url: '/api/site/v1/auth/register',
      payload,
      cookies: { csrf_token: 'crm-token', site_csrf: csrf.cookie },
      headers: { 'x-csrf-token': 'crm-token' },
    });
    expect(crmCookie.statusCode).toBe(403);

    const wrong = await ctx.app.inject({
      method: 'POST',
      url: '/api/site/v1/auth/register',
      payload,
      cookies: { site_csrf: 'a' },
      headers: { 'x-site-csrf-token': 'b' },
    });
    expect(wrong.statusCode).toBe(403);

    const ok = await post(ctx.app, '/api/site/v1/auth/register', payload, csrf);
    expect(ok.statusCode).toBe(201);
  });

  it('без SITE_COMPANY_ID → 503 SITE_NOT_CONFIGURED', async () => {
    await ctx.app.close();
    ctx.app = await createTestApp(database.db, { env: TEST_ENV });
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/site/v1/auth/csrf',
    });
    expect(response.statusCode).toBe(503);
    expect((response.json() as { error: { code: string } }).error.code).toBe('SITE_NOT_CONFIGURED');
  });

  it('site CORS: SITE_ORIGIN разрешён с credentials, чужой origin — нет', async () => {
    const allowed = await ctx.app.inject({
      method: 'GET',
      url: '/api/site/v1/auth/csrf',
      headers: { origin: TEST_ENV.SITE_ORIGIN },
    });
    expect(allowed.headers['access-control-allow-origin']).toBe(TEST_ENV.SITE_ORIGIN);
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');
    const denied = await ctx.app.inject({
      method: 'GET',
      url: '/api/site/v1/auth/csrf',
      headers: { origin: 'https://evil.example' },
    });
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('register: duplicate → 409 EMAIL_TAKEN; невалидные поля → 400; не падает при SMTP-ошибке', async () => {
    const csrf = await siteCsrf(ctx.app);
    const payload = {
      email: 'dup@example.test',
      password: PASSWORD,
      firstName: 'Дубликат',
      lastName: 'Тест',
      phone: '+7 000 000-00-04',
      consent: true,
    };
    const first = await post(ctx.app, '/api/site/v1/auth/register', payload, csrf);
    expect(first.statusCode).toBe(201);
    expect((first.json() as { emailDelivery: { status: string } }).emailDelivery.status).toBe('not_configured');

    const duplicate = await post(ctx.app, '/api/site/v1/auth/register', payload, csrf);
    expect(duplicate.statusCode).toBe(409);
    expect((duplicate.json() as { error: { code: string } }).error.code).toBe('EMAIL_TAKEN');

    const invalid = await post(
      ctx.app,
      '/api/site/v1/auth/register',
      { ...payload, email: 'bad', consent: false },
      csrf,
    );
    expect(invalid.statusCode).toBe(400);

    ctx.setFail(true);
    const failedMail = await post(
      ctx.app,
      '/api/site/v1/auth/register',
      { ...payload, email: 'mail-fail@example.test' },
      csrf,
    );
    expect(failedMail.statusCode).toBe(201);
    expect((failedMail.json() as { emailDelivery: { status: string } }).emailDelivery.status).toBe('not_configured');
  });

  it('password reset: request без энумерации, reset меняет пароль и отзывает сессии', async () => {
    const csrf = await siteCsrf(ctx.app);
    const setup = await saveMailConfig(database.db, {
      companyId: ctx.companyId,
      userId: ctx.ownerId,
      input: MAIL_CONFIG,
    });
    expect(setup.host).toBe(MAIL_CONFIG.host);
    const register = await post(
      ctx.app,
      '/api/site/v1/auth/register',
      {
        email: 'reset@example.test',
        password: PASSWORD,
        firstName: 'Reset',
        lastName: 'Customer',
        phone: '+7 000 000-00-05',
        consent: true,
      },
      csrf,
    );
    expect(register.statusCode).toBe(201);
    const verifyToken = linkToken(ctx.sent[0]?.text ?? '', 'verify');
    await post(ctx.app, '/api/site/v1/auth/verify', { token: verifyToken }, csrf);
    const login = await post(
      ctx.app,
      '/api/site/v1/auth/login',
      { email: 'reset@example.test', password: PASSWORD },
      csrf,
    );
    expect(login.statusCode).toBe(200);
    const oldSession = cookiesOf(login)['site_session'];

    const unknown = await post(
      ctx.app,
      '/api/site/v1/auth/password-reset/request',
      { email: 'nobody@example.test' },
      csrf,
    );
    expect(unknown.statusCode).toBe(202);
    const requested = await post(
      ctx.app,
      '/api/site/v1/auth/password-reset/request',
      { email: 'reset@example.test' },
      csrf,
    );
    expect(requested.statusCode).toBe(202);
    const resetText = ctx.sent.at(-1)?.text ?? '';
    expect(resetText).toContain('/reset/');
    const resetToken = linkToken(resetText, 'reset');

    const confirm = await post(
      ctx.app,
      '/api/site/v1/auth/password-reset/confirm',
      { token: resetToken, password: 'NewSitePassword!456' },
      csrf,
    );
    expect(confirm.statusCode).toBe(200);
    const oldSessionMe = await ctx.app.inject({
      method: 'GET',
      url: '/api/site/v1/auth/me',
      cookies: { site_session: oldSession ?? '' },
    });
    expect(oldSessionMe.statusCode).toBe(401);
    const oldLogin = await post(
      ctx.app,
      '/api/site/v1/auth/login',
      { email: 'reset@example.test', password: PASSWORD },
      csrf,
    );
    expect(oldLogin.statusCode).toBe(401);
    const newLogin = await post(
      ctx.app,
      '/api/site/v1/auth/login',
      { email: 'reset@example.test', password: 'NewSitePassword!456' },
      csrf,
    );
    expect(newLogin.statusCode).toBe(200);
  });

  it('register: rate limit 5 запросов/час на IP (6-й → 429)', async () => {
    const csrf = await siteCsrf(ctx.app);
    const invalid = {
      email: 'not-an-email',
      password: PASSWORD,
      firstName: 'X',
      lastName: 'Y',
      phone: '+7 000 000-00-06',
      consent: true,
    };
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const response = await post(ctx.app, '/api/site/v1/auth/register', invalid, csrf);
      expect(response.statusCode).toBe(400);
    }
    const limited = await post(ctx.app, '/api/site/v1/auth/register', invalid, csrf);
    expect(limited.statusCode).toBe(429);
  });

  it('verify/resend/reset всегда не раскрывают существование email', async () => {
    const csrf = await siteCsrf(ctx.app);
    for (const email of ['missing@example.test', 'other@example.test']) {
      const resend = await post(ctx.app, '/api/site/v1/auth/verify/resend', { email }, csrf);
      expect(resend.statusCode).toBe(202);
      const reset = await post(ctx.app, '/api/site/v1/auth/password-reset/request', { email }, csrf);
      expect(reset.statusCode).toBe(202);
    }
    expect(ctx.sent).toHaveLength(0);
  });
});

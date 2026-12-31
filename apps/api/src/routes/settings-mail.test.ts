import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { auditLog, integrationSecrets } from '@autopartsdemo/db';

import {
  createStaffUser,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
  type LoggedIn,
} from '../test/helpers.js';
import {
  MailTransportError,
  type MailSendInput,
  type MailTransport,
} from '../services/mail/transport.js';

const SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');
const sent: MailSendInput[] = [];
let failSend = false;
const fakeTransport: MailTransport = {
  async send(input) {
    if (failSend) throw new MailTransportError('SMTP отклонил авторизацию: проверьте логин и пароль приложения');
    sent.push(input);
    return { messageId: 'test-message-id' };
  },
};

const ctx = useTestApp({ mailTransport: fakeTransport });

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

async function owner(): Promise<{ logged: LoggedIn; companyId: string }> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);

  return { logged, companyId: company.id };
}

const CONFIG = {
  host: 'smtp.mail.ru',
  port: 465,
  secure: true,
  user: 'smtp-fixture-6@example.test',
  password: 'super-secret-password',
  from: 'smtp-fixture-6@example.test',
  fromName: 'AutoPartsDemo CRM',
};

describe('settings/mail', () => {
  beforeEach(() => {
    sent.length = 0;
    failSend = false;
    process.env['AUTOPARTS_DEMO_SECRETS_KEY'] = SECRETS_KEY;
  });
  afterAll(() => {
    delete process.env['AUTOPARTS_DEMO_SECRETS_KEY'];
  });

  it('GET без секрета → 200 configured=false, пароль не отдаётся', async () => {
    const { logged } = await owner();
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/settings/mail',
      cookies: logged.cookies,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      configured: false,
      host: null,
      port: null,
      secure: null,
      user: null,
      from: null,
      fromName: null,
      passwordSet: false,
      updatedAt: null,
    });
  });

  it('PUT без password при отсутствии секрета → 400 MAIL_PASSWORD_REQUIRED', async () => {
    const { logged } = await owner();
    const { password: _password, ...noPassword } = CONFIG;
    void _password;
    const response = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/mail',
      payload: noPassword,
      cookies: logged.cookies,
      headers: sec(logged).headers,
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as ErrorBody).error.code).toBe('MAIL_PASSWORD_REQUIRED');
  });

  it('PUT сохраняет секрет, GET маскирует пароль, PUT без password его сохраняет', async () => {
    const { logged, companyId } = await owner();
    const security = sec(logged);
    const first = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/mail',
      payload: CONFIG,
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(first.statusCode).toBe(200);
    const firstBody = first.json() as Record<string, unknown>;
    expect(firstBody).toMatchObject({
      configured: true,
      host: CONFIG.host,
      port: CONFIG.port,
      secure: true,
      user: CONFIG.user,
      from: CONFIG.from,
      fromName: CONFIG.fromName,
      passwordSet: true,
    });
    expect(firstBody).not.toHaveProperty('password');
    expect(JSON.stringify(firstBody)).not.toContain(CONFIG.password);

    const masked = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/settings/mail',
      cookies: logged.cookies,
    });
    expect(masked.statusCode).toBe(200);
    expect(masked.body).not.toContain(CONFIG.password);
    expect((masked.json() as { passwordSet: boolean }).passwordSet).toBe(true);

    const secretRows = await ctx.db.select().from(integrationSecrets);
    expect(secretRows).toHaveLength(1);
    expect(secretRows[0]?.ciphertext).not.toContain(CONFIG.password);
    const audits = await ctx.db.select().from(auditLog);
    expect(JSON.stringify(audits)).not.toContain(CONFIG.password);
    expect(JSON.stringify(audits)).not.toContain('super-secret');

    const second = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/mail',
      payload: { host: 'smtp.mail.ru', port: 587, secure: false, user: CONFIG.user, from: CONFIG.from, fromName: 'Новое имя' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ configured: true, port: 587, secure: false, passwordSet: true });

    const test = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/mail/test',
      payload: { to: 'owner@example.test' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(test.statusCode).toBe(200);
    expect(test.json()).toEqual({ sent: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('owner@example.test');
    expect(sent[0]?.from).toContain(CONFIG.from);
    expect(JSON.stringify(sent[0])).not.toContain(CONFIG.password);
    void companyId;
  });

  it('POST test при ошибке транспорта → 502 MAIL_SEND_FAILED без секрета', async () => {
    const { logged } = await owner();
    const security = sec(logged);
    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/mail',
      payload: CONFIG,
      cookies: security.cookies,
      headers: security.headers,
    });
    failSend = true;
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/mail/test',
      payload: {},
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(response.statusCode).toBe(502);
    expect((response.json() as ErrorBody).error.code).toBe('MAIL_SEND_FAILED');
    expect(response.body).not.toContain(CONFIG.password);
  });

  it('POST test без конфига → 503 MAIL_NOT_CONFIGURED; DELETE → 204', async () => {
    const { logged } = await owner();
    const security = sec(logged);
    const noConfig = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/settings/mail/test',
      payload: {},
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(noConfig.statusCode).toBe(503);
    expect((noConfig.json() as ErrorBody).error.code).toBe('MAIL_NOT_CONFIGURED');

    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/settings/mail',
      payload: CONFIG,
      cookies: security.cookies,
      headers: security.headers,
    });
    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/settings/mail',
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(deleted.statusCode).toBe(204);

    const after = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/settings/mail',
      cookies: logged.cookies,
    });
    expect((after.json() as { configured: boolean }).configured).toBe(false);
  });

  it('accountant без settings:manage → 403', async () => {
    const { logged, companyId } = await owner();
    await createStaffUser(ctx.db, companyId, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    for (const method of ['GET', 'PUT', 'POST', 'DELETE'] as const) {
      const response = await ctx.app.inject({
        method,
        url: method === 'POST' ? '/api/v1/settings/mail/test' : '/api/v1/settings/mail',
        ...(method === 'PUT' ? { payload: CONFIG } : {}),
        ...(method === 'POST' ? { payload: {} } : {}),
        cookies: accountant.cookies,
        headers: sec(accountant).headers,
      });
      expect(response.statusCode).toBe(403);
    }
    void logged;
  });
});

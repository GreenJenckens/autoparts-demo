/**
 * Independent QA checks for task-137: header-injection guard, template links,
 * password never in DTO/templates. Product files untouched.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createStaffUser, getCompany, login, requestSecurity, setupCompany, useTestApp } from '../../test/helpers.js';
import { saveMailConfig } from './config.js';
import type { MailSendInput, MailTransport } from './transport.js';
import { crmLink, inviteMail, resetMail } from './templates.js';
import { mailSettingsDto, validateMailConfigInput } from './config.js';

const BASE = {
  host: 'smtp.mail.ru',
  port: 465,
  secure: true,
  user: 'smtp-fixture-6@example.test',
  password: 'qa-password-123',
  from: 'smtp-fixture-6@example.test',
  fromName: 'AutoPartsDemo',
};

describe('task-137: mail templates and header injection', () => {
  it('rejects CR/LF in host, fromName and password', () => {
    expect(() => validateMailConfigInput({ ...BASE, host: 'smtp.mail.ru\r\nBcc: fixture-646@example.test' })).toThrow();
    expect(() => validateMailConfigInput({ ...BASE, fromName: 'Pulse\r\nBcc: fixture-646@example.test' })).toThrow();
    expect(() => validateMailConfigInput({ ...BASE, password: 'secret\r\nInjected: x' })).toThrow();
  });

  it('builds links from CRM_ORIGIN and escapes template content', () => {
    const inviteLink = crmLink('https://crm.example.test/', '/invite/token-1');
    const resetLink = crmLink('https://crm.example.test', '/reset/token-2');
    expect(inviteLink).toBe('https://crm.example.test/invite/token-1');
    expect(resetLink).toBe('https://crm.example.test/reset/token-2');

    const invite = inviteMail({
      companyName: '<ООО "Пульс"&>',
      roleLabel: 'Менеджер',
      link: inviteLink,
      expiresAt: new Date('2026-11-20T10:00:00Z'),
    });
    expect(invite.text).toContain('https://crm.example.test/invite/token-1');
    expect(invite.html).toContain('https://crm.example.test/invite/token-1');
    expect(invite.html).toContain('&lt;ООО &quot;Пульс&quot;&amp;&gt;');
    expect(invite.text).not.toContain(BASE.password);
    expect(invite.html).not.toContain(BASE.password);

    const reset = resetMail({ companyName: 'Пульс', link: resetLink, expiresAt: new Date('2026-11-20T10:00:00Z') });
    expect(reset.text).toContain('https://crm.example.test/reset/token-2');
    expect(reset.html).toContain('https://crm.example.test/reset/token-2');
    expect(reset.text).not.toContain(BASE.password);
  });

  it('configured=false DTO has nullable host/secure/port and no password field', () => {
    const dto = mailSettingsDto(null);
    expect(dto).toMatchObject({
      configured: false,
      host: null,
      port: null,
      secure: null,
      passwordSet: false,
    });
    expect(JSON.stringify(dto)).not.toContain(BASE.password);
    const configured = mailSettingsDto({ ...validateMailConfigInput(BASE), updatedAt: '2026-11-16T00:00:00Z' });
    expect(configured.configured).toBe(true);
    expect(configured.passwordSet).toBe(true);
    expect(JSON.stringify(configured)).not.toContain(BASE.password);
  });
});

describe('task-137: sendEmail=false keeps reset contract', () => {
  const sent: MailSendInput[] = [];
  const transport: MailTransport = {
    async send(input) {
      sent.push(input);
      return { messageId: 'qa-mail-id' };
    },
  };
  const ctx = useTestApp({ mailTransport: transport });
  const key = Buffer.alloc(32, 31).toString('base64');

  beforeEach(() => {
    sent.length = 0;
    process.env['AUTOPARTS_DEMO_SECRETS_KEY'] = key;
  });
  afterAll(() => {
    delete process.env['AUTOPARTS_DEMO_SECRETS_KEY'];
  });

  it('password reset with sendEmail=false returns 201/token without emailDelivery and sends nothing', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const owner = await login(ctx.app);
    await saveMailConfig(ctx.db, {
      companyId: company.id,
      userId: owner.user.id,
      input: {
        host: 'smtp.mail.ru', port: 465, secure: true,
        user: 'smtp-fixture-6@example.test', password: 'qa-mail-password',
        from: 'smtp-fixture-6@example.test', fromName: 'AutoPartsDemo',
      },
    });
    const manager = await createStaffUser(ctx.db, company.id, {
      email: 'qa-manual-reset@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    const security = requestSecurity(owner.cookies);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/staff/${manager.id}/password-reset-link`,
      payload: { sendEmail: false },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(response.statusCode).toBe(201);
    const body = response.json() as { resetToken?: string; emailDelivery?: unknown };
    expect(typeof body.resetToken).toBe('string');
    expect(body.resetToken?.length).toBeGreaterThan(20);
    expect(body).not.toHaveProperty('emailDelivery');
    expect(sent).toHaveLength(0);
  });
});

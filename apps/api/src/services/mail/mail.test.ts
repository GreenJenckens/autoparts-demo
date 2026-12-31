import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { getCompany, setupCompany, useTestApp } from '../../test/helpers.js';
import {
  loadMailConfig,
  mailSettingsDto,
  saveMailConfig,
} from './config.js';
import { sendMail } from './index.js';
import { inviteMail, resetMail } from './templates.js';
import { MailTransportError, type MailTransport } from './transport.js';

const ctx = useTestApp();
const SECRETS_KEY = Buffer.alloc(32, 11).toString('base64');
const CONFIG = {
  host: 'smtp.mail.ru',
  port: 465,
  secure: true,
  user: 'smtp-fixture-6@example.test',
  password: 'smtp-password-123',
  from: 'smtp-fixture-6@example.test',
  fromName: 'AutoPartsDemo CRM',
};

describe('mail service', () => {
  beforeEach(() => {
    process.env['AUTOPARTS_DEMO_SECRETS_KEY'] = SECRETS_KEY;
  });
  afterAll(() => {
    delete process.env['AUTOPARTS_DEMO_SECRETS_KEY'];
  });

  it('config: сохранение/загрузка/маскирование, пароль только в секрете', async () => {
    const owner = await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const saved = await saveMailConfig(ctx.db, {
      companyId: company.id,
      userId: owner.id,
      input: CONFIG,
    });
    expect(saved).toMatchObject({ ...CONFIG, updatedAt: expect.any(String) });
    expect(mailSettingsDto(saved)).toMatchObject({ configured: true, passwordSet: true });
    expect(JSON.stringify(mailSettingsDto(saved))).not.toContain(CONFIG.password);

    const loaded = await loadMailConfig(ctx.db, company.id);
    expect(loaded?.password).toBe(CONFIG.password);

    const merged = await saveMailConfig(ctx.db, {
      companyId: company.id,
      userId: owner.id,
      input: { ...CONFIG, password: undefined, fromName: 'Обновлено' },
    });
    expect(merged.password).toBe(CONFIG.password);
    expect(merged.fromName).toBe('Обновлено');
  });

  it('config: первый PUT без пароля → MAIL_PASSWORD_REQUIRED; неверный host → VALIDATION_ERROR', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    await expect(
      saveMailConfig(ctx.db, {
        companyId: company.id,
        userId: crypto.randomUUID(),
        input: { ...CONFIG, password: undefined },
      }),
    ).rejects.toMatchObject({ code: 'MAIL_PASSWORD_REQUIRED', statusCode: 400 });
    await expect(
      saveMailConfig(ctx.db, {
        companyId: company.id,
        userId: crypto.randomUUID(),
        input: { ...CONFIG, host: 'smtp://bad path' },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('sendMail: fake transport получает письмо, ошибка транспорта санитизируется', async () => {
    const owner = await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    await saveMailConfig(ctx.db, {
      companyId: company.id,
      userId: owner.id,
      input: CONFIG,
    });
    const sent: { to: string; subject: string; text: string; html: string; from: string }[] = [];
    const okTransport: MailTransport = {
      async send(input) {
        sent.push(input);
        return { messageId: 'id-1' };
      },
    };
    const result = await sendMail(
      ctx.db,
      company.id,
      { to: 'user@example.test', subject: 'S', text: 'T', html: '<p>T</p>' },
      okTransport,
    );
    expect(result.messageId).toBe('id-1');
    expect(sent[0]?.to).toBe('user@example.test');
    expect(sent[0]?.from).toContain(CONFIG.from);
    expect(JSON.stringify(sent)).not.toContain(CONFIG.password);

    const failTransport: MailTransport = {
      async send() {
        throw new MailTransportError('SMTP отклонил авторизацию: проверьте логин и пароль приложения');
      },
    };
    await expect(
      sendMail(
        ctx.db,
        company.id,
        { to: 'user@example.test', subject: 'S', text: 'T', html: '<p>T</p>' },
        failTransport,
      ),
    ).rejects.toMatchObject({ code: 'MAIL_SEND_FAILED', statusCode: 502 });
  });

  it('sendMail без конфига → 503 MAIL_NOT_CONFIGURED', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    await expect(
      sendMail(ctx.db, company.id, { to: 'user@example.test', subject: 'S', text: 'T', html: '' }),
    ).rejects.toMatchObject({ code: 'MAIL_NOT_CONFIGURED', statusCode: 503 });
  });

  it('templates: экранирование и ссылки', () => {
    const invite = inviteMail({
      companyName: '<ООО "Пульс"&>',
      roleLabel: 'Менеджер',
      link: 'https://crm.example/invite/token?a=1&b=2',
      expiresAt: new Date('2026-11-20T10:00:00Z'),
    });
    expect(invite.subject).toContain('AutoPartsDemo');
    expect(invite.text).toContain('https://crm.example/invite/token?a=1&b=2');
    expect(invite.html).toContain('&lt;ООО &quot;Пульс&quot;&amp;&gt;');
    expect(invite.html).toContain('a=1&amp;b=2');

    const reset = resetMail({
      companyName: 'Пульс',
      link: 'https://crm.example/reset/token',
      expiresAt: new Date('2026-11-20T10:00:00Z'),
    });
    expect(reset.subject).toContain('Сброс пароля');
    expect(reset.text).toContain('https://crm.example/reset/token');
    expect(reset.html).toContain('href="https://crm.example/reset/token"');
  });
});

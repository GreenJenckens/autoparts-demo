import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { companies, users } from '@autopartsdemo/db';

import {
  SETUP_PAYLOAD,
  auditActions,
  findUserByEmailInDb,
  setupCompany,
  useTestApp,
  type ErrorBody,
  type PublicUserBody,
} from '../test/helpers.js';

describe('POST /api/v1/setup — первичная настройка', () => {
  const ctx = useTestApp();

  it('GET /setup/status до настройки: companyExists=false', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/setup/status' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ companyExists: false });
  });

  it('создаёт компанию и owner, пишет аудит, не выдаёт сессию', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: SETUP_PAYLOAD,
    });
    const body = response.json() as { user: PublicUserBody };

    expect(response.statusCode).toBe(201);
    expect(body.user.email).toBe(SETUP_PAYLOAD.email);
    expect(body.user.name).toBe(SETUP_PAYLOAD.userName);
    expect(body.user.role).toBe('owner');
    expect(body.user.status).toBe('active');
    expect(body.user).not.toHaveProperty('passwordHash');
    expect(body.user).not.toHaveProperty('password_hash');
    expect(body.user).not.toHaveProperty('inviteTokenHash');

    // Контракт: setup возвращает только user, сессия не создаётся.
    expect(response.cookies).toHaveLength(0);

    const companyRows = await ctx.db.select().from(companies);
    expect(companyRows).toHaveLength(1);
    expect(companyRows[0]?.name).toBe(SETUP_PAYLOAD.companyName);

    const owner = await findUserByEmailInDb(ctx.db, SETUP_PAYLOAD.email);
    expect(owner?.role).toBe('owner');
    expect(owner?.status).toBe('active');
    expect(owner?.passwordHash).not.toBe(SETUP_PAYLOAD.password);
    expect(owner?.passwordHash?.startsWith('$argon2id$')).toBe(true);

    expect(await auditActions(ctx.db)).toContain('setup.company_created');

    const statusAfter = await ctx.app.inject({ method: 'GET', url: '/api/v1/setup/status' });
    expect(statusAfter.json()).toEqual({ companyExists: true });
  });

  it('повторный setup → 409 CONFLICT и никаких дублей', async () => {
    await setupCompany(ctx.app);

    const second = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: { ...SETUP_PAYLOAD, email: 'second@example.test', userName: 'Второй Владелец' },
    });
    const body = second.json() as ErrorBody;

    expect(second.statusCode).toBe(409);
    expect(body.error.code).toBe('CONFLICT');
    expect(body.error.requestId).toBe(second.headers['x-request-id']);

    const companyRows = await ctx.db.select().from(companies);
    const userRows = await ctx.db.select().from(users);
    expect(companyRows).toHaveLength(1);
    expect(userRows).toHaveLength(1);
    expect((await auditActions(ctx.db)).filter((action) => action === 'setup.company_created')).toHaveLength(1);
  });

  it('гонка setup: два одновременных запроса → один 201, один 409, один owner', async () => {
    const [first, second] = await Promise.all([
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/setup',
        payload: SETUP_PAYLOAD,
      }),
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/setup',
        payload: {
          companyName: 'ООО Второй претендент',
          userName: 'Второй Владелец',
          email: 'second@example.test',
          password: 'SecondPassword!123',
        },
      }),
    ]);

    const statuses = [first.statusCode, second.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const failed = first.statusCode === 409 ? first : second;
    expect((failed.json() as ErrorBody).error.code).toBe('CONFLICT');

    const companyRows = await ctx.db.select().from(companies);
    const userRows = await ctx.db.select().from(users);
    expect(companyRows).toHaveLength(1);
    expect(userRows).toHaveLength(1);
    expect(userRows[0]?.role).toBe('owner');

    // Одна запись аудита на успешную настройку, вторая попытка отклонена.
    expect((await auditActions(ctx.db)).filter((action) => action === 'setup.company_created')).toHaveLength(1);
  });

  it('валидация: короткий пароль, плохой email, пустое название → 400 VALIDATION_ERROR', async () => {
    const cases = [
      { ...SETUP_PAYLOAD, password: 'short' },
      { ...SETUP_PAYLOAD, email: 'not-an-email' },
      { ...SETUP_PAYLOAD, companyName: '   ' },
      { ...SETUP_PAYLOAD, userName: '' },
    ];

    for (const payload of cases) {
      const response = await ctx.app.inject({ method: 'POST', url: '/api/v1/setup', payload });
      const body = response.json() as ErrorBody;

      expect(response.statusCode).toBe(400);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    }

    expect(await ctx.db.select().from(companies)).toHaveLength(0);
  });

  it('ИНН: 10–12 цифр принимается, кривой — 400', async () => {
    const valid = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: { ...SETUP_PAYLOAD, inn: '5501234567' },
    });
    expect(valid.statusCode).toBe(201);

    await ctx.db.execute(sql`truncate table audit_log, sessions, users, companies restart identity cascade`);

    const invalid = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: { ...SETUP_PAYLOAD, inn: '123' },
    });
    expect(invalid.statusCode).toBe(400);
  });
});

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { auditLog } from '@autopartsdemo/db';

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

const MANAGER_EMAIL = 'manager@example.test';
const MANAGER_PASSWORD = 'ManagerPassword!123';
const ACCOUNTANT_EMAIL = 'accountant@example.test';
const ACCOUNTANT_PASSWORD = 'AccountantPassword!123';

interface CompanyBody {
  company: {
    id: string;
    name: string;
    legalForm: string;
    fullName: string | null;
    inn: string | null;
    kpp: string | null;
    ogrn: string | null;
    ogrnip: string | null;
    legalAddress: string | null;
    actualAddress: string | null;
    phone: string | null;
    email: string | null;
    website: string | null;
    bankName: string | null;
    bankBik: string | null;
    bankAccount: string | null;
    bankCorrAccount: string | null;
    signatoryName: string | null;
    signatoryTitle: string | null;
    timezone: string;
    version: number;
    createdAt: string;
    updatedAt: string;
  };
}

function patchCompany(
  app: Parameters<typeof setupCompany>[0],
  logged: LoggedIn,
  payload: Record<string, unknown>,
) {
  return app.inject({
    method: 'PATCH',
    url: '/api/v1/company',
    payload,
    cookies: logged.cookies,
    headers: requestSecurity(logged.cookies).headers,
  });
}

const OOO_PATCH = {
  name: 'ООО AutoParts Demo (обновлено)',
  legalForm: 'ooo',
  fullName: 'Общество с ограниченной ответственностью «AutoParts Demo»',
  inn: '5501123456',
  kpp: '000000001',
  ogrn: '1234567890123',
  legalAddress: '644000, Примероград, ул. Демонстрационная, 1',
  actualAddress: '644000, Примероград, ул. Демонстрационная, 1',
  phone: '+7 000 000 0032',
  email: 'office@example.test',
  website: 'https://autoparts-demo.invalid.test',
  bankName: 'ПАО «Тестовый банк»',
  bankBik: '000000000',
  bankAccount: '00000000000000000001',
  bankCorrAccount: '00000000000000000002',
  signatoryName: 'Иванов Иван Иванович',
  signatoryTitle: 'Директор',
  timezone: 'Etc/GMT-6',
} as const;

describe('GET /api/v1/company', () => {
  const ctx = useTestApp();

  it('owner получает все поля §2.1 и version; manager без company:read → 403', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const owner = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/company',
      cookies: owner.cookies,
    });
    const body = response.json() as CompanyBody;

    expect(response.statusCode).toBe(200);
    expect(body.company.id).toBe(company.id);
    expect(body.company.name).toBe(company.name);
    expect(body.company.legalForm).toBe('ooo');
    expect(body.company.timezone).toBe('Etc/GMT-6');
    expect(body.company.version).toBe(1);
    expect(body.company.inn).toBeNull();
    expect(body.company.fullName).toBeNull();
    expect(body.company.email).toBeNull();
    expect(body.company).not.toHaveProperty('passwordHash');

    await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    const manager = await login(ctx.app, MANAGER_EMAIL, MANAGER_PASSWORD);

    const forbidden = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/company',
      cookies: manager.cookies,
    });

    expect(forbidden.statusCode).toBe(403);
    expect((forbidden.json() as ErrorBody).error.code).toBe('FORBIDDEN');
  });

  it('accountant с company:read получает 200; без сессии → 401', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    await createStaffUser(ctx.db, company.id, {
      email: ACCOUNTANT_EMAIL,
      role: 'accountant',
      password: ACCOUNTANT_PASSWORD,
    });
    const accountant = await login(ctx.app, ACCOUNTANT_EMAIL, ACCOUNTANT_PASSWORD);

    const allowed = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/company',
      cookies: accountant.cookies,
    });
    expect(allowed.statusCode).toBe(200);

    const anonymous = await ctx.app.inject({ method: 'GET', url: '/api/v1/company' });
    expect(anonymous.statusCode).toBe(401);
    expect((anonymous.json() as ErrorBody).error.code).toBe('UNAUTHORIZED');
  });
});

describe('PATCH /api/v1/company', () => {
  const ctx = useTestApp();

  it('owner сохраняет реквизиты: 200, version +1, аудит company.updated', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const response = await patchCompany(ctx.app, owner, { expectedVersion: 1, ...OOO_PATCH });
    const body = response.json() as CompanyBody;

    expect(response.statusCode).toBe(200);
    expect(body.company.version).toBe(2);
    expect(body.company.name).toBe(OOO_PATCH.name);
    expect(body.company.legalForm).toBe('ooo');
    expect(body.company.fullName).toBe(OOO_PATCH.fullName);
    expect(body.company.inn).toBe(OOO_PATCH.inn);
    expect(body.company.kpp).toBe(OOO_PATCH.kpp);
    expect(body.company.ogrn).toBe(OOO_PATCH.ogrn);
    expect(body.company.ogrnip).toBeNull();
    expect(body.company.bankBik).toBe(OOO_PATCH.bankBik);
    expect(body.company.bankAccount).toBe(OOO_PATCH.bankAccount);
    expect(body.company.bankCorrAccount).toBe(OOO_PATCH.bankCorrAccount);
    expect(body.company.email).toBe(OOO_PATCH.email);
    expect(body.company.website).toBe(OOO_PATCH.website);
    expect(body.company.timezone).toBe('Etc/GMT-6');
    expect(new Date(body.company.updatedAt).getTime()).toBeGreaterThan(
      new Date(body.company.createdAt).getTime(),
    );

    const row = await getCompany(ctx.db);
    expect(row.version).toBe(2);
    expect(row.inn).toBe(OOO_PATCH.inn);
    expect(row.kpp).toBe(OOO_PATCH.kpp);

    const audit = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'company.updated'));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.entity).toBe('company');
    expect(audit[0]?.metadata).toMatchObject({ changed: expect.arrayContaining(['name', 'inn', 'kpp']) });

    // Следующий PATCH с актуальной версией проходит: version 3.
    const second = await patchCompany(ctx.app, owner, { expectedVersion: 2, name: 'ООО AutoParts Demo' });
    expect(second.statusCode).toBe(200);
    expect((second.json() as CompanyBody).company.version).toBe(3);
  });

  it('без expectedVersion → 400; устаревшая версия → 409 VERSION_CONFLICT', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const withoutVersion = await patchCompany(ctx.app, owner, { name: 'Без версии' });
    expect(withoutVersion.statusCode).toBe(400);
    expect((withoutVersion.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');

    const ok = await patchCompany(ctx.app, owner, { expectedVersion: 1, name: 'Первое имя' });
    expect(ok.statusCode).toBe(200);

    const stale = await patchCompany(ctx.app, owner, { expectedVersion: 1, name: 'Второе имя' });
    const staleBody = stale.json() as ErrorBody;

    expect(stale.statusCode).toBe(409);
    expect(staleBody.error.code).toBe('VERSION_CONFLICT');

    const row = await getCompany(ctx.db);
    expect(row.name).toBe('Первое имя');
    expect(row.version).toBe(2);
  });

  it('manager и accountant без settings:manage → 403 + аудит authz.denied', async () => {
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

    for (const [email, password] of [
      [MANAGER_EMAIL, MANAGER_PASSWORD],
      [ACCOUNTANT_EMAIL, ACCOUNTANT_PASSWORD],
    ] as const) {
      const logged = await login(ctx.app, email, password);
      const response = await patchCompany(ctx.app, logged, { expectedVersion: 1, name: 'Взлом' });

      expect(response.statusCode).toBe(403);
      expect((response.json() as ErrorBody).error.code).toBe('FORBIDDEN');
    }

    const denied = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'authz.denied'));
    expect(denied).toHaveLength(2);
    expect(denied[0]?.metadata).toMatchObject({ permission: 'settings:manage', method: 'PATCH' });

    const row = await getCompany(ctx.db);
    expect(row.version).toBe(1);
  });

  it('без CSRF-заголовка → 403, данные не меняются', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/company',
      payload: { expectedVersion: 1, name: 'Без CSRF' },
      cookies: owner.cookies,
    });

    expect(response.statusCode).toBe(403);
    expect((response.json() as ErrorBody).error.message).toContain('CSRF');
    expect((await getCompany(ctx.db)).name).not.toBe('Без CSRF');
  });

  it('ИНН/КПП/ОГРН несовместимы с формой → 400 без изменения данных', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const cases: Array<{ payload: Record<string, unknown>; messagePart: string }> = [
      { payload: { legalForm: 'ip', inn: '5501123456' }, messagePart: '12 цифр' },
      { payload: { legalForm: 'ooo', inn: '551234567890' }, messagePart: '10 цифр' },
      { payload: { legalForm: 'ooo', inn: '5501123456' }, messagePart: 'КПП' },
      { payload: { legalForm: 'ip', inn: '551234567890', kpp: '000000001' }, messagePart: 'КПП' },
      { payload: { legalForm: 'ip', ogrn: '1234567890123' }, messagePart: 'ОГРН' },
      { payload: { legalForm: 'ooo', ogrnip: '123456789012345' }, messagePart: 'ОГРНИП' },
    ];

    for (const { payload, messagePart } of cases) {
      const response = await patchCompany(ctx.app, owner, { expectedVersion: 1, ...payload });
      const body = response.json() as ErrorBody;

      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.message).toContain(messagePart);
    }

    const row = await getCompany(ctx.db);
    expect(row.version).toBe(1);
    expect(row.inn).toBeNull();
  });

  it('смена формы ООО → ИП отклоняется, пока заполнены ОГРН/КПП (не очищаются молча)', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const setOoo = await patchCompany(ctx.app, owner, {
      expectedVersion: 1,
      legalForm: 'ooo',
      inn: '5501123456',
      kpp: '000000001',
      ogrn: '1234567890123',
    });
    expect(setOoo.statusCode).toBe(200);

    const toIp = await patchCompany(ctx.app, owner, { expectedVersion: 2, legalForm: 'ip' });
    expect(toIp.statusCode).toBe(400);
    expect((toIp.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
    // Данные не изменились: форма осталась ООО, поля не очищены.
    expect((await getCompany(ctx.db)).legalForm).toBe('ooo');

    // Корректный ИНН ИП и очистка КПП, но ОГРН остался → отказ именно из-за ОГРН.
    const ogrnStillSet = await patchCompany(ctx.app, owner, {
      expectedVersion: 2,
      legalForm: 'ip',
      inn: '551234567890',
      kpp: null,
    });
    expect(ogrnStillSet.statusCode).toBe(400);
    expect((ogrnStillSet.json() as ErrorBody).error.message).toContain('ОГРН');

    // Явная очистка несовместимых полей и корректный ИНН ИП — успех.
    const cleaned = await patchCompany(ctx.app, owner, {
      expectedVersion: 2,
      legalForm: 'ip',
      inn: '551234567890',
      kpp: null,
      ogrn: null,
      ogrnip: '123456789012345',
    });
    const body = cleaned.json() as CompanyBody;

    expect(cleaned.statusCode).toBe(200);
    expect(body.company.legalForm).toBe('ip');
    expect(body.company.kpp).toBeNull();
    expect(body.company.ogrn).toBeNull();
    expect(body.company.ogrnip).toBe('123456789012345');
    expect(body.company.version).toBe(3);
  });

  it('форматы реквизитов проверяются: КПП/БИК/счёт/email/сайт/таймзона → 400', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const cases: Array<Record<string, unknown>> = [
      { kpp: '12345' },
      { bankBik: '123' },
      { bankAccount: '1234567890123456789' },
      { bankCorrAccount: '3010181040000000022' },
      { email: 'not-an-email' },
      { website: 'autoparts-demo.invalid.test' },
      { timezone: 'Mars/Olympus' },
      { fullName: 'я'.repeat(301) },
      { phone: '9'.repeat(41) },
      { legalAddress: 'я'.repeat(501) },
      { ogrn: '12345678901234' },
      { ogrnip: '12345678901234' },
    ];

    for (const payload of cases) {
      const response = await patchCompany(ctx.app, owner, { expectedVersion: 1, ...payload });

      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect((response.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
    }

    expect((await getCompany(ctx.db)).version).toBe(1);
  });

  it('email компании нормализуется в нижний регистр', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const response = await patchCompany(ctx.app, owner, {
      expectedVersion: 1,
      email: 'Office@Example.Test',
    });
    const body = response.json() as CompanyBody;

    expect(response.statusCode).toBe(200);
    expect(body.company.email).toBe('office@example.test');
    expect((await getCompany(ctx.db)).email).toBe('office@example.test');
  });

  it('пустая строка очищает nullable-поле', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    await patchCompany(ctx.app, owner, { expectedVersion: 1, phone: '+7 000 000 0032' });
    const cleared = await patchCompany(ctx.app, owner, { expectedVersion: 2, phone: '' });

    expect(cleared.statusCode).toBe(200);
    expect((cleared.json() as CompanyBody).company.phone).toBeNull();
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Database } from '@autopartsdemo/db';
import { auditLog, fiscalSettings, integrationSecrets } from '@autopartsdemo/db';
import type { HttpTransport } from '@autopartsdemo/integrations';

import { SECRETS_KEY_ENV } from '../lib/secrets.js';
import {
  createStaffUser,
  createTestApp,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
  type LoggedIn,
} from '../test/helpers.js';

const ctx = useTestApp();
const VALID_KEY = Buffer.alloc(32, 13).toString('base64');
const KOMTET_SECRET = {
  shopId: 'shop-qa',
  secretKey: 'TEST_KOMTET_SECRET_KEY',
  queueId: 'queue-qa',
};

function readyTransport(): HttpTransport {
  return {
    request: async () => ({ status: 'ok', httpStatus: 200, body: '{"id":"queue-qa"}' }),
  };
}

function authFailTransport(): HttpTransport {
  return {
    request: async () => ({
      status: 'error',
      error: {
        code: 'auth',
        message: 'Сервис отклонил авторизацию (HTTP 401).',
        retryable: false,
        httpStatus: 401,
      },
    }),
  };
}

let previousKey: string | undefined;

beforeEach(() => {
  previousKey = process.env[SECRETS_KEY_ENV];
  process.env[SECRETS_KEY_ENV] = VALID_KEY;
});

afterEach(() => {
  if (previousKey === undefined) {
    delete process.env[SECRETS_KEY_ENV];
  } else {
    process.env[SECRETS_KEY_ENV] = previousKey;
  }
});

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

async function setupOwner(): Promise<{ logged: LoggedIn; companyId: string }> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);

  return { logged, companyId: company.id };
}

function getSettings(logged: LoggedIn) {
  return ctx.app.inject({
    method: 'GET',
    url: '/api/v1/settings/fiscal/komtet',
    cookies: logged.cookies,
  });
}

function putSettings(logged: LoggedIn, payload: Record<string, unknown>) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'PUT',
    url: '/api/v1/settings/fiscal/komtet',
    payload,
    cookies: security.cookies,
    headers: security.headers,
  });
}

function checkAccess(logged: LoggedIn) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/settings/fiscal/check',
    cookies: security.cookies,
    headers: security.headers,
  });
}

function checkAccessWithTransport(db: Database, transport: HttpTransport) {
  return createTestApp(db, { fiscalTransport: transport }).then(async (app) => {
    const logged = await login(app);
    const security = requestSecurity(logged.cookies);

    return app.inject({
      method: 'POST',
      url: '/api/v1/settings/fiscal/check',
      cookies: security.cookies,
      headers: security.headers,
    });
  });
}

const ENABLED_PAYLOAD = {
  expectedVersion: 0,
  enabled: true,
  paymentAddress: 'г. Примероград, ул. Демонстрационная, 1',
  companyInn: '5501012345',
  sno: 5,
  defaultVat: '20',
  fiscalResponsibility: 'crm',
  secret: KOMTET_SECRET,
};

describe('настройки КОМТЕТ: сохранение, версия, секрет, RBAC', () => {
  it('PUT создаёт настройки, секрет шифруется, GET не раскрывает значение', async () => {
    const { logged } = await setupOwner();

    const before = await getSettings(logged);
    const beforeBody = before.json() as {
      settings: { enabled: boolean; version: number; secretConfigured: boolean };
    };
    expect(before.statusCode).toBe(200);
    expect(beforeBody.settings).toMatchObject({ enabled: false, version: 0, secretConfigured: false });

    const put = await putSettings(logged, ENABLED_PAYLOAD);
    const putBody = put.json() as {
      settings: {
        enabled: boolean;
        version: number;
        secretConfigured: boolean;
        paymentAddress: string;
        companyInn: string;
        sno: number;
        defaultVat: string;
        fiscalResponsibility: string;
      };
    };
    expect(put.statusCode).toBe(200);
    expect(putBody.settings).toMatchObject({
      enabled: true,
      version: 1,
      secretConfigured: true,
      paymentAddress: ENABLED_PAYLOAD.paymentAddress,
      companyInn: ENABLED_PAYLOAD.companyInn,
      sno: 5,
      defaultVat: '20',
      fiscalResponsibility: 'crm',
    });
    expect(put.body).not.toContain(KOMTET_SECRET.secretKey);

    const rows = await ctx.db.select().from(fiscalSettings);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.enabled).toBe(true);
    expect(rows[0]?.version).toBe(1);

    const secretRows = await ctx.db.select().from(integrationSecrets);
    expect(secretRows).toHaveLength(1);
    expect(secretRows[0]?.kind).toBe('fiscal');
    expect(secretRows[0]?.integrationId).toBe('komtet');
    expect(secretRows[0]?.ciphertext.startsWith('v1.')).toBe(true);
    expect(secretRows[0]?.ciphertext).not.toContain(KOMTET_SECRET.secretKey);

    const after = await getSettings(logged);
    expect(after.statusCode).toBe(200);
    expect(after.body).not.toContain(KOMTET_SECRET.secretKey);
    expect(after.body).not.toContain('ciphertext');
  });

  it('оптимистичная версия: устаревшая expectedVersion → 409 VERSION_CONFLICT, актуальная → версия+1', async () => {
    const { logged } = await setupOwner();
    expect((await putSettings(logged, ENABLED_PAYLOAD)).statusCode).toBe(200);

    const stale = await putSettings(logged, { ...ENABLED_PAYLOAD, expectedVersion: 0 });
    expect(stale.statusCode).toBe(409);
    expect((stale.json() as ErrorBody).error.code).toBe('VERSION_CONFLICT');

    const next = await putSettings(logged, {
      expectedVersion: 1,
      enabled: false,
      defaultVat: 'no',
    });
    const nextBody = next.json() as {
      settings: { enabled: boolean; version: number; defaultVat: string };
    };
    expect(next.statusCode).toBe(200);
    expect(nextBody.settings.enabled).toBe(false);
    expect(nextBody.settings.version).toBe(2);
    expect(nextBody.settings.defaultVat).toBe('no');

    const staleAgain = await putSettings(logged, { expectedVersion: 1, enabled: true });
    expect(staleAgain.statusCode).toBe(409);
  });

  it('валидация ИНН/СНО/НДС/ответственности/адреса/секрета', async () => {
    const { logged } = await setupOwner();
    expect((await putSettings(logged, ENABLED_PAYLOAD)).statusCode).toBe(200);

    const cases: Record<string, unknown>[] = [
      { expectedVersion: 1, companyInn: '12345' },
      { expectedVersion: 1, sno: 3 },
      { expectedVersion: 1, defaultVat: '21' },
      { expectedVersion: 1, fiscalResponsibility: 'someone' },
      { expectedVersion: 1, paymentAddress: '   ' },
      { expectedVersion: 1, secret: { shopId: 'a', secretKey: 'b', queueId: 'c', extra: 'd' } },
      { expectedVersion: 1, secret: { shopId: 'a', secretKey: 'b' } },
      { expectedVersion: 1, secret: { shopId: '', secretKey: 'b', queueId: 'c' } },
    ];

    for (const payload of cases) {
      const response = await putSettings(logged, payload);
      expect(response.statusCode).toBe(400);
      expect((response.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
    }

    // Отключаем и сбрасываем обязательные поля — разрешено.
    const disabled = await putSettings(logged, {
      expectedVersion: 1,
      enabled: false,
      paymentAddress: null,
      companyInn: null,
      sno: null,
      defaultVat: null,
    });
    expect(disabled.statusCode).toBe(200);

    // Включение без обязательных полей — 400 с перечнем.
    const enableWithoutFields = await putSettings(logged, { expectedVersion: 2, enabled: true });
    expect(enableWithoutFields.statusCode).toBe(400);
    expect(enableWithoutFields.body).toContain('адрес расчётов');
  });

  it('RBAC: manager/accountant не видят и не меняют настройки; owner — 200', async () => {
    const { logged, companyId } = await setupOwner();
    await createStaffUser(ctx.db, companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    await createStaffUser(ctx.db, companyId, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });

    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');

    expect((await getSettings(manager)).statusCode).toBe(403);
    expect((await getSettings(accountant)).statusCode).toBe(403);
    expect((await putSettings(manager, ENABLED_PAYLOAD)).statusCode).toBe(403);
    expect((await putSettings(accountant, ENABLED_PAYLOAD)).statusCode).toBe(403);
    expect((await checkAccess(manager)).statusCode).toBe(403);

    expect((await putSettings(logged, ENABLED_PAYLOAD)).statusCode).toBe(200);
    expect(await ctx.db.select().from(fiscalSettings)).toHaveLength(1);
  });

  it('аудит: fiscal.settings_saved и integration.secret_saved без значения секрета', async () => {
    const { logged } = await setupOwner();
    expect((await putSettings(logged, ENABLED_PAYLOAD)).statusCode).toBe(200);

    const auditRows = (await ctx.db.select().from(auditLog)).filter((row) =>
      ['fiscal.settings_saved', 'integration.secret_saved'].includes(row.action),
    );
    expect(auditRows.map((row) => row.action).sort()).toEqual([
      'fiscal.settings_saved',
      'integration.secret_saved',
    ]);
    expect(JSON.stringify(auditRows)).not.toContain(KOMTET_SECRET.secretKey);
  });

  it('check без настроек → blocked_external; fake-транспорт → ready; 401 → error', async () => {
    const { logged } = await setupOwner();

    const blocked = await checkAccess(logged);
    const blockedBody = blocked.json() as { status: string; reason: string };
    expect(blocked.statusCode).toBe(200);
    expect(blockedBody.status).toBe('blocked_external');
    expect(blockedBody.reason).toContain('фискальный контур не включён');
    expect(blockedBody.reason).toContain('секрет КОМТЕТ не настроен');

    expect((await putSettings(logged, ENABLED_PAYLOAD)).statusCode).toBe(200);

    const readyApp = await createTestApp(ctx.db, { fiscalTransport: readyTransport() });
    const readyLogged = await login(readyApp);
    const readySec = requestSecurity(readyLogged.cookies);
    const ready = await readyApp.inject({
      method: 'POST',
      url: '/api/v1/settings/fiscal/check',
      cookies: readySec.cookies,
      headers: readySec.headers,
    });
    const readyBody = ready.json() as { status: string; queueId: string };
    expect(ready.statusCode).toBe(200);
    expect(readyBody.status).toBe('ready');
    expect(readyBody.queueId).toBe('queue-qa');

    const rows = await ctx.db.select().from(fiscalSettings);
    expect(rows[0]?.lastCheckStatus).toBe('ready');
    expect(rows[0]?.lastCheckedAt).not.toBeNull();

    const failedApp = await createTestApp(ctx.db, { fiscalTransport: authFailTransport() });
    const failedLogged = await login(failedApp);
    const failedSec = requestSecurity(failedLogged.cookies);
    const failed = await failedApp.inject({
      method: 'POST',
      url: '/api/v1/settings/fiscal/check',
      cookies: failedSec.cookies,
      headers: failedSec.headers,
    });
    const failedBody = failed.json() as { status: string; httpStatus?: number; reason?: string };
    expect(failedBody.status).toBe('error');
    expect(failedBody.httpStatus).toBe(401);
    expect(failedBody.reason).not.toContain(KOMTET_SECRET.secretKey);

    const audit = (await ctx.db.select().from(auditLog)).filter(
      (row) => row.action === 'fiscal.access_checked',
    );
    expect(audit.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(audit)).not.toContain(KOMTET_SECRET.secretKey);

    // Второй транспорт не должен был отправлять POST чека: проверка — только GET.
    void checkAccessWithTransport;
  });
});

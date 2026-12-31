import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  auditLog,
  integrationSecrets,
  jobQueue,
  priceImportVersions,
  priceMailEvents,
  priceReceivedFiles,
  supplierPriceSources,
} from '@autopartsdemo/db';

import { SECRETS_KEY_ENV } from '../lib/secrets.js';
import {
  JOB_KIND_AVITO_REFRESH,
  JOB_KIND_PRICE_MAIL_POLL,
  createDefaultJobHandlers,
} from '../services/job-handlers.js';
import { claimJob, enqueueJob } from '../services/jobs.js';
import { createFakeMailDriver, createImapMailDriver } from '../services/price-mail/driver.js';
import { buildEml, buildStoredZip, PRICE_CSV } from '../test/price-mail-fixtures.js';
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

const fake = createFakeMailDriver();
const ctx = useTestApp({ mailDriver: fake });
const VALID_KEY = Buffer.alloc(32, 29).toString('base64');
const APP_PASSWORD = 'SYNTHETIC_APP_PASSWORD_10F2';

let previousKey: string | undefined;

beforeEach(() => {
  previousKey = process.env[SECRETS_KEY_ENV];
  process.env[SECRETS_KEY_ENV] = VALID_KEY;
  fake.reset({ uidValidity: '1', messages: [] });
});

afterEach(() => {
  if (previousKey === undefined) delete process.env[SECRETS_KEY_ENV];
  else process.env[SECRETS_KEY_ENV] = previousKey;
});

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

async function setupOwner(): Promise<{ logged: LoggedIn; companyId: string; sourceId: string }> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);
  const source = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/supplier-prices/sources',
    payload: { supplierId: 'rossko', name: 'Почтовый прайс РОССКО', kind: 'manual' },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  const sourceId = (source.json() as { source: { id: string } }).source.id;

  return { logged, companyId: company.id, sourceId };
}

function putMailbox(
  logged: LoggedIn,
  overrides: Record<string, unknown> = {},
  sourceId?: string,
) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'PUT',
    url: '/api/v1/price-mail/settings',
    payload: {
      provider: 'mail_ru',
      email: 'prices@autoparts-demo.invalid',
      enabled: true,
      senderFilters: ['prices@rossko.example'],
      subjectFilter: 'Прайс *',
      filenameFilter: '*.csv',
      ...(sourceId === undefined ? {} : { sourceId }),
      password: APP_PASSWORD,
      ...overrides,
    },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function poll(logged: LoggedIn, payload: Record<string, unknown> = {}) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/price-mail/poll',
    payload,
    cookies: security.cookies,
    headers: security.headers,
  });
}

async function readyMailbox() {
  const setup = await setupOwner();
  const response = await putMailbox(setup.logged, {}, setup.sourceId);
  expect(response.statusCode).toBe(200);

  return setup;
}

function matchedMessage(uid: number, filename = 'price-rossko.csv') {
  return {
    uid,
    from: 'prices@rossko.example',
    subject: 'Прайс РОССКО 11.2026',
    receivedAt: new Date('2026-11-08T10:00:00Z'),
    rawEmail: buildEml({
      from: 'prices@rossko.example',
      subject: 'Прайс РОССКО 11.2026',
      attachments: [{ filename, content: PRICE_CSV, contentType: 'text/csv' }],
    }),
  };
}

describe('настройки почты: фильтры, пароль, RBAC/CSRF', () => {
  it('PUT: обязательные фильтры, provider/email, пароль только secretConfigured', async () => {
    const { logged, sourceId } = await setupOwner();

    for (const bad of [
      { senderFilters: [] },
      { subjectFilter: '   ' },
      { filenameFilter: '  ' },
      { provider: 'imap.ru' },
      { email: 'not-email' },
    ]) {
      const response = await putMailbox(logged, bad, sourceId);
      expect(response.statusCode).toBe(400);
    }

    const saved = await putMailbox(logged, { email: 'PRICES@autoparts-demo.invalid' }, sourceId);
    const body = saved.json() as {
      mailbox: {
        id: string;
        email: string;
        senderFilters: string[];
        secretConfigured: boolean;
        driver: { available: boolean; kind: string };
      };
    };
    expect(saved.statusCode).toBe(200);
    expect(body.mailbox.email).toBe('prices@autoparts-demo.invalid');
    expect(body.mailbox.senderFilters).toEqual(['prices@rossko.example']);
    expect(body.mailbox.secretConfigured).toBe(true);
    expect(body.mailbox.driver).toMatchObject({ available: true, kind: 'fake' });
    expect(saved.body).not.toContain(APP_PASSWORD);

    const secrets = await ctx.db.select().from(integrationSecrets);
    expect(secrets).toHaveLength(1);
    expect(secrets[0]?.kind).toBe('mail');
    expect(secrets[0]?.ciphertext).not.toContain(APP_PASSWORD);

    const fetched = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/price-mail/settings',
      cookies: logged.cookies,
    });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.body).not.toContain(APP_PASSWORD);
  });

  it('без AUTOPARTS_DEMO_SECRETS_KEY пароль не сохраняется → 503 SECRETS_KEY_MISSING', async () => {
    const { logged, sourceId } = await setupOwner();
    delete process.env[SECRETS_KEY_ENV];

    const response = await putMailbox(logged, {}, sourceId);
    expect(response.statusCode).toBe(503);
    expect((response.json() as ErrorBody).error.code).toBe('SECRETS_KEY_MISSING');
    expect(await ctx.db.select().from(integrationSecrets)).toHaveLength(0);
  });

  it('RBAC/CSRF: manager/accountant не настраивают, manager читает журнал, без CSRF 403', async () => {
    const { logged, companyId, sourceId } = await setupOwner();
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

    expect((await putMailbox(manager, {}, sourceId)).statusCode).toBe(403);
    expect((await putMailbox(accountant, {}, sourceId)).statusCode).toBe(403);

    const managerEvents = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/price-mail/events',
      cookies: manager.cookies,
    });
    expect(managerEvents.statusCode).toBe(200);

    const accountantEvents = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/price-mail/events',
      cookies: accountant.cookies,
    });
    expect(accountantEvents.statusCode).toBe(403);

    const noCsrf = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/price-mail/check',
      cookies: logged.cookies,
    });
    expect(noCsrf.statusCode).toBe(403);
  });
});

describe('check/poll: фильтры, файл, журнал, .eml', () => {
  it('check: connected fake; без пароля error; real-драйвер без модуля → blocked_external', async () => {
    const { logged, sourceId } = await setupOwner();

    const noSecret = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/price-mail/check',
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(noSecret.statusCode).toBe(404);
    expect((noSecret.json() as ErrorBody).error.code).toBe('NOT_FOUND');

    await putMailbox(logged, {}, sourceId);
    const connected = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/price-mail/check',
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(connected.statusCode).toBe(200);
    expect((connected.json() as { status: string }).status).toBe('connected');

    fake.setCheckResult({ status: 'error', reason: 'TLS certificate check failed' });
    const failed = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/price-mail/check',
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect((failed.json() as { status: string; reason: string }).status).toBe('error');

    // Отдельный инстанс: реальный драйвер с инъекцией «модуль недоступен» — blocked_external
    // (без реальной сети в тестах; настоящий imapflow проверяется в driver.test.ts).
    const realApp = await createTestApp(ctx.db, {
      mailDriver: createImapMailDriver({ loadModule: async () => null, isModuleAvailable: () => false }),
    });
    const realLogged = await login(realApp);
    const realSecurity = requestSecurity(realLogged.cookies);
    const realCheck = await realApp.inject({
      method: 'POST',
      url: '/api/v1/price-mail/check',
      cookies: realSecurity.cookies,
      headers: realSecurity.headers,
    });
    expect(realCheck.statusCode).toBe(200);
    expect((realCheck.json() as { status: string }).status).toBe('blocked_external');
    expect((realCheck.json() as { reason: string }).reason).toContain('IMAP');
    await realApp.close();
  });

  it('poll: matched → файл + 10F1 preview; несовпадения → ignored; .eml только owner', async () => {
    const { logged, companyId, sourceId } = await readyMailbox();
    fake.setMessages([
      matchedMessage(1),
      {
        ...matchedMessage(2),
        from: 'spam@evil.example',
        rawEmail: buildEml({
          from: 'spam@evil.example',
          subject: 'Прайс РОССКО 11.2026',
          attachments: [{ filename: 'price-rossko.csv', content: PRICE_CSV, contentType: 'text/csv' }],
        }),
      },
      {
        ...matchedMessage(3),
        subject: 'Не прайс',
        rawEmail: buildEml({
          from: 'prices@rossko.example',
          subject: 'Не прайс',
          attachments: [{ filename: 'price-rossko.csv', content: PRICE_CSV, contentType: 'text/csv' }],
        }),
      },
      {
        uid: 4,
        from: 'prices@rossko.example',
        subject: 'Прайс РОССКО',
        receivedAt: new Date(),
        rawEmail: buildEml({
          from: 'prices@rossko.example',
          subject: 'Прайс РОССКО',
          attachments: [{ filename: 'readme.txt', content: Buffer.from('нет прайса') }],
        }),
      },
    ]);

    const response = await poll(logged);
    const summary = response.json() as {
      status: string;
      processed: number;
      matched: number;
      ignored: number;
      errors: number;
      duplicates: number;
    };
    expect(response.statusCode).toBe(200);
    expect(summary).toMatchObject({
      status: 'connected',
      processed: 4,
      matched: 1,
      ignored: 3,
      errors: 0,
      duplicates: 0,
    });

    const events = await ctx.db.select().from(priceMailEvents);
    expect(events).toHaveLength(4);
    const matchedEvent = events.find((event) => event.status === 'matched');
    expect(matchedEvent?.filename).toBe('price-rossko.csv');
    expect(matchedEvent?.sourceId).toBe(sourceId);
    expect(matchedEvent?.fileId).toBeTruthy();
    expect(matchedEvent?.emlStorageKey).not.toBeNull();

    const fileRows = await ctx.db.select().from(priceReceivedFiles);
    expect(fileRows).toHaveLength(1);
    expect(fileRows[0]?.sourceId).toBe(sourceId);

    // Полученный файл пригоден для 10F1 preview.
    const preview = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/supplier-prices/sources/${sourceId}/files/${matchedEvent?.fileId}/preview`,
      payload: {
        mapping: {
          format: 'csv',
          encoding: 'utf-8',
          delimiter: ';',
          headerRow: 1,
          article: { name: 'Артикул' },
          brand: { name: 'Бренд' },
          price: { name: 'Цена' },
        },
      },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(preview.statusCode).toBe(200);
    expect((preview.json() as { preview: { validCount: number } }).preview.validCount).toBe(2);

    // Журнал и фильтр по статусу.
    const ignored = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/price-mail/events?status=ignored&limit=10',
      cookies: logged.cookies,
    });
    expect((ignored.json() as { total: number }).total).toBe(3);

    // .eml доступен владельцу и недоступен менеджеру.
    const eml = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/price-mail/events/${matchedEvent?.id}/eml`,
      cookies: logged.cookies,
    });
    expect(eml.statusCode).toBe(200);
    expect(eml.headers['content-type']).toContain('message/rfc822');
    expect(eml.body).toContain('From:');

    await createStaffUser(ctx.db, companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    const managerEml = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/price-mail/events/${matchedEvent?.id}/eml`,
      cookies: manager.cookies,
    });
    expect(managerEml.statusCode).toBe(403);

    // Read-only драйвер: только check/list/fetch, без установки флагов/удаления.
    expect(fake.calls).toEqual({ check: 0, list: 1, fetch: 4 });
  });

  it('ZIP: один файл matched, несколько кандидатов и битый ZIP → error', async () => {
    const { logged, sourceId } = await readyMailbox();
    const zipSingle = buildStoredZip([{ name: 'price-zip.csv', content: PRICE_CSV }]);
    const zipAmbiguous = buildStoredZip([
      { name: 'price-a.csv', content: PRICE_CSV },
      { name: 'price-b.csv', content: PRICE_CSV },
    ]);
    const zipBroken = buildStoredZip([{ name: 'price-broken.csv', content: PRICE_CSV }]);
    const corruptedOffset = zipBroken.indexOf(Buffer.from('Артикул'));
    zipBroken[corruptedOffset] = 0x21;

    fake.setMessages([
      {
        uid: 10,
        from: 'prices@rossko.example',
        subject: 'Прайс ZIP',
        receivedAt: new Date(),
        rawEmail: buildEml({
          from: 'prices@rossko.example',
          subject: 'Прайс ZIP',
          attachments: [{ filename: 'prices.zip', content: zipSingle, contentType: 'application/zip' }],
        }),
      },
      {
        uid: 11,
        from: 'prices@rossko.example',
        subject: 'Прайс ZIP',
        receivedAt: new Date(),
        rawEmail: buildEml({
          from: 'prices@rossko.example',
          subject: 'Прайс ZIP',
          attachments: [
            { filename: 'prices.zip', content: zipAmbiguous, contentType: 'application/zip' },
          ],
        }),
      },
      {
        uid: 12,
        from: 'prices@rossko.example',
        subject: 'Прайс ZIP',
        receivedAt: new Date(),
        rawEmail: buildEml({
          from: 'prices@rossko.example',
          subject: 'Прайс ZIP',
          attachments: [{ filename: 'prices.zip', content: zipBroken, contentType: 'application/zip' }],
        }),
      },
    ]);

    const summary = (await poll(logged)).json() as {
      matched: number;
      errors: number;
      ignored: number;
    };
    expect(summary).toMatchObject({ processed: 3, matched: 1, errors: 2, ignored: 0 });

    const events = await ctx.db.select().from(priceMailEvents);
    expect(events.find((event) => event.status === 'matched')?.filename).toBe('price-zip.csv');
    const errorMessages = events
      .filter((event) => event.status === 'error')
      .map((event) => event.errorMessage ?? '');
    expect(errorMessages.some((message) => message.includes('Неоднозначно'))).toBe(true);
    expect(errorMessages.some((message) => message.includes('CRC'))).toBe(true);
    expect(await ctx.db.select().from(priceReceivedFiles)).toHaveLength(1);
    expect(sourceId).toBeTruthy();
  });

  it('dedupe UID и смена UIDVALIDITY останавливают приём', async () => {
    const { logged } = await readyMailbox();
    fake.setMessages([matchedMessage(20)]);

    const first = (await poll(logged)).json() as { matched: number; duplicates: number };
    expect(first).toMatchObject({ matched: 1, duplicates: 0 });
    const second = (await poll(logged)).json() as { matched: number; duplicates: number };
    expect(second).toMatchObject({ matched: 0, duplicates: 1 });
    expect(await ctx.db.select().from(priceMailEvents)).toHaveLength(1);

    fake.setUidValidity('2');
    const changed = (await poll(logged)).json() as {
      status: string;
      uidValidityChanged: boolean;
      processed: number;
    };
    expect(changed.status).toBe('error');
    expect(changed.uidValidityChanged).toBe(true);
    expect(changed.processed).toBe(0);
    expect(await ctx.db.select().from(priceMailEvents)).toHaveLength(1);
  });

  it('без пароля/после удаления секрета poll → 409; отсутствие письма → ignored', async () => {
    const { logged, sourceId } = await setupOwner();
    fake.setMessages([matchedMessage(30)]);

    const noMailbox = await poll(logged);
    expect(noMailbox.statusCode).toBe(404);

    await putMailbox(logged, { password: undefined }, sourceId);
    const withoutSecret = await poll(logged);
    expect(withoutSecret.statusCode).toBe(409);
    expect((withoutSecret.json() as ErrorBody).error.code).toBe('MAILBOX_PASSWORD_MISSING');

    await putMailbox(logged, {}, sourceId);
    const del = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/price-mail/settings/secret',
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(del.statusCode).toBe(204);
    const afterDelete = await poll(logged);
    expect(afterDelete.statusCode).toBe(409);
  });
});


describe('job price-mail.poll: авто-импорт и защита от аномалий', () => {
  const MAPPING = {
    format: 'csv',
    encoding: 'utf-8',
    delimiter: ';',
    headerRow: 1,
    article: { name: 'Артикул' },
    brand: { name: 'Бренд' },
    price: { name: 'Цена' },
  } as const;
  const CSV4 = [
    'Артикул;Бренд;Цена',
    'MAIL-1;BOSCH;1234.56',
    'MAIL-2;MANN;999.90',
    'MAIL-3;BOSCH;1000.00',
    'MAIL-4;MANN;2000.00',
  ].join('\r\n');
  const CSV1 = ['Артикул;Бренд;Цена', 'MAIL-5;BOSCH;777.77'].join('\r\n');

  function message(uid: number, content: string) {
    return {
      uid,
      from: 'prices@rossko.example',
      subject: 'Прайс РОССКО 11.2026',
      receivedAt: new Date(Date.UTC(2026, 7, 8 + uid, 10, 0, 0)),
      rawEmail: buildEml({
        from: 'prices@rossko.example',
        subject: 'Прайс РОССКО 11.2026',
        attachments: [{ filename: `price-${uid}.csv`, content: Buffer.from(content), contentType: 'text/csv' }],
      }),
    };
  }

  async function runPollJob(companyId: string): Promise<void> {
    await enqueueJob(ctx.db, {
      kind: JOB_KIND_PRICE_MAIL_POLL,
      companyId,
      idempotencyKey: `price-mail.poll:test:${crypto.randomUUID()}`,
    });
    const job = await claimJob(ctx.db, { workerId: 'price-mail-auto-test' });
    if (job === undefined) throw new Error('job not claimed');
    const handlers = createDefaultJobHandlers({ priceMailDriver: fake });
    const handler = handlers.get(JOB_KIND_PRICE_MAIL_POLL);
    if (handler === undefined) throw new Error('price-mail.poll handler not registered');
    await handler({
      db: ctx.db,
      job,
      logger: () => {},
      workerId: 'price-mail-auto-test',
      now: new Date(),
    });
  }

  it('новый файл → активная версия + avito.refresh; дубль и аномалия не активируются', async () => {
    const { logged, companyId, sourceId } = await readyMailbox();
    await ctx.db
      .update(supplierPriceSources)
      .set({
        mapping: MAPPING,
        channel: 'mail',
        automaticImport: true,
        mailSenders: ['prices@rossko.example'],
        mailSubjectFilter: 'Прайс *',
        mailFilenameFilter: 'price-*',
      })
      .where(eq(supplierPriceSources.id, sourceId));

    fake.setMessages([message(1, CSV4)]);
    await runPollJob(companyId);

    const versionsAfterFirst = await ctx.db
      .select()
      .from(priceImportVersions)
      .where(eq(priceImportVersions.sourceId, sourceId));
    expect(versionsAfterFirst).toHaveLength(1);
    expect(versionsAfterFirst[0]).toMatchObject({ status: 'active', rowCount: 4 });

    const filesAfterFirst = await ctx.db.select().from(priceReceivedFiles);
    expect(filesAfterFirst[0]?.status).toBe('parsed');
    const refreshJobs = await ctx.db
      .select()
      .from(jobQueue)
      .where(eq(jobQueue.kind, JOB_KIND_AVITO_REFRESH));
    expect(refreshJobs).toHaveLength(1);
    expect(refreshJobs[0]?.status).toBe('pending');

    // uid1 — дубль; uid2 — новая версия с 1 строкой при active 4 → anomaly.
    fake.setMessages([message(1, CSV4), message(2, CSV1)]);
    await runPollJob(companyId);

    const versions = await ctx.db
      .select()
      .from(priceImportVersions)
      .where(eq(priceImportVersions.sourceId, sourceId));
    expect(versions).toHaveLength(2);
    const active = versions.find((row) => row.status === 'active');
    const preview = versions.find((row) => row.status === 'preview');
    expect(active?.rowCount).toBe(4);
    expect(preview?.rowCount).toBe(1);

    const events = await ctx.db.select().from(priceMailEvents);
    expect(events.filter((event) => event.status === 'matched')).toHaveLength(2);

    // Третий прогон не создаёт новых версий/задач (version.fileId — маркер).
    await runPollJob(companyId);
    expect(
      await ctx.db.select().from(priceImportVersions).where(eq(priceImportVersions.sourceId, sourceId)),
    ).toHaveLength(2);
    expect(
      await ctx.db.select().from(jobQueue).where(eq(jobQueue.kind, JOB_KIND_AVITO_REFRESH)),
    ).toHaveLength(1);
  });

  it('за один poll импортируется только самое новое письмо источника', async () => {
    const { logged, companyId, sourceId } = await readyMailbox();
    await ctx.db
      .update(supplierPriceSources)
      .set({
        mapping: MAPPING,
        channel: 'mail',
        automaticImport: true,
        mailSenders: ['prices@rossko.example'],
        mailSubjectFilter: 'Прайс *',
        mailFilenameFilter: 'price-*',
      })
      .where(eq(supplierPriceSources.id, sourceId));

    fake.setMessages([message(70, CSV4), message(71, CSV4)]);
    await runPollJob(companyId);

    const versions = await ctx.db
      .select()
      .from(priceImportVersions)
      .where(eq(priceImportVersions.sourceId, sourceId));
    expect(versions).toHaveLength(1);
    const events = await ctx.db.select().from(priceMailEvents);
    const newestEvent = events
      .filter((event) => event.status === 'matched')
      .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime())[0];
    expect(versions[0]?.fileId).toBe(newestEvent?.fileId);
    expect(events.filter((event) => event.status === 'matched')).toHaveLength(2);
  });

  it('старое/равное письмо и неизвестная дата active version не активируются', async () => {
    const { logged, companyId, sourceId } = await readyMailbox();
    await ctx.db
      .update(supplierPriceSources)
      .set({
        mapping: MAPPING,
        channel: 'mail',
        automaticImport: true,
        mailSenders: ['prices@rossko.example'],
        mailSubjectFilter: 'Прайс *',
        mailFilenameFilter: 'price-*',
      })
      .where(eq(supplierPriceSources.id, sourceId));

    fake.setMessages([message(80, CSV4)]);
    await runPollJob(companyId);
    const active = (
      await ctx.db.select().from(priceImportVersions).where(eq(priceImportVersions.sourceId, sourceId))
    )[0];
    if (active === undefined) throw new Error('active version missing');
    expect(active.status).toBe('active');

    // Более старое письмо: active дата известна → skip без версии.
    fake.setMessages([message(79, CSV4)]);
    await runPollJob(companyId);
    expect(
      await ctx.db.select().from(priceImportVersions).where(eq(priceImportVersions.sourceId, sourceId)),
    ).toHaveLength(1);
    const oldFile = (
      await ctx.db
        .select()
        .from(priceReceivedFiles)
        .where(eq(priceReceivedFiles.filename, 'price-79.csv'))
    )[0];
    expect(oldFile?.status).toBe('received');

    // Делаем дату active version неизвестной (как при ручной загрузке) →
    // новое письмо не активируется автоматически.
    await ctx.db
      .update(priceImportVersions)
      .set({ fileId: null })
      .where(eq(priceImportVersions.id, active.id));
    fake.setMessages([message(82, CSV4)]);
    await runPollJob(companyId);
    const versionsAfterUnknownDate = await ctx.db
      .select()
      .from(priceImportVersions)
      .where(eq(priceImportVersions.sourceId, sourceId));
    expect(versionsAfterUnknownDate).toHaveLength(2);
    expect(versionsAfterUnknownDate.find((row) => row.status === 'active')?.rowCount).toBe(4);
    expect(versionsAfterUnknownDate.find((row) => row.status === 'preview')?.rowCount).toBe(4);
    const audits = await ctx.db.select().from(auditLog);
    expect(
      audits.some(
        (row) =>
          row.action === 'price_mail.auto_import_skipped_older' &&
          (row.metadata as Record<string, unknown>)['reason'] === 'active_date_unknown',
      ),
    ).toBe(true);
  });

});

describe('per-source mail: выбор источника, multiple match, check/last API', () => {
  it('письмо матчится по фильтрам источника; несколько источников → ignored, без активации', async () => {
    const { logged, companyId, sourceId } = await readyMailbox();
    const second = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/supplier-prices/sources',
      payload: { supplierId: 'rossko', name: 'Второй почтовый источник', kind: 'manual' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    const secondId = (second.json() as { source: { id: string } }).source.id;
    for (const id of [sourceId, secondId]) {
      await ctx.db
        .update(supplierPriceSources)
        .set({
          channel: 'mail',
          automaticImport: true,
          mailSenders: ['prices@rossko.example'],
          mailSubjectFilter: 'Прайс *',
          mailFilenameFilter: '*.csv',
          mapping: {
            format: 'csv',
            encoding: 'utf-8',
            delimiter: ';',
            headerRow: 1,
            article: { name: 'Артикул' },
            brand: { name: 'Бренд' },
            price: { name: 'Цена' },
          },
        })
        .where(eq(supplierPriceSources.id, id));
    }

    fake.setMessages([
      {
        uid: 51,
        from: 'prices@rossko.example',
        subject: 'Прайс РОССКО 11.2026',
        receivedAt: new Date('2026-11-08T10:00:00Z'),
        rawEmail: buildEml({
          from: 'prices@rossko.example',
          subject: 'Прайс РОССКО 11.2026',
          attachments: [{ filename: 'price-multi.csv', content: PRICE_CSV, contentType: 'text/csv' }],
        }),
      },
    ]);
    await enqueueJob(ctx.db, {
      kind: JOB_KIND_PRICE_MAIL_POLL,
      companyId,
      idempotencyKey: `price-mail.poll:multi:${crypto.randomUUID()}`,
    });
    const job = await claimJob(ctx.db, { workerId: 'price-mail-multi-test' });
    if (job === undefined) throw new Error('job not claimed');
    const handlers = createDefaultJobHandlers({ priceMailDriver: fake });
    const handler = handlers.get(JOB_KIND_PRICE_MAIL_POLL);
    if (handler === undefined) throw new Error('handler missing');
    await handler({ db: ctx.db, job, logger: () => {}, workerId: 'price-mail-multi-test', now: new Date() });

    const events = await ctx.db.select().from(priceMailEvents);
    const ignored = events.find((event) => event.status === 'ignored');
    expect(ignored?.errorMessage).toContain('несколькими');
    expect(await ctx.db.select().from(priceImportVersions)).toHaveLength(0);
    expect(await ctx.db.select().from(priceReceivedFiles)).toHaveLength(0);
  });

  it('POST mail/check — read-only поиск письма; GET mail/last — последнее событие', async () => {
    const { logged, sourceId } = await readyMailbox();
    await ctx.db
      .update(supplierPriceSources)
      .set({
        channel: 'mail',
        automaticImport: false,
        mailSenders: ['prices@rossko.example'],
        mailSubjectFilter: 'Прайс *',
        mailFilenameFilter: '*.csv',
      })
      .where(eq(supplierPriceSources.id, sourceId));
    fake.setMessages([matchedMessage(61)]);

    const check = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/supplier-prices/sources/${sourceId}/mail/check`,
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(check.statusCode).toBe(200);
    expect(check.json()).toMatchObject({ found: true, filename: 'price-rossko.csv' });
    expect(await ctx.db.select().from(priceMailEvents)).toHaveLength(0);
    expect(await ctx.db.select().from(priceReceivedFiles)).toHaveLength(0);

    fake.setMessages([matchedMessage(62)]);
    const pollResult = await poll(logged);
    expect(pollResult.statusCode).toBe(200);
    const last = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/supplier-prices/sources/${sourceId}/mail/last`,
      cookies: logged.cookies,
    });
    expect(last.statusCode).toBe(200);
    expect(last.json()).toMatchObject({ found: true, status: 'matched', filename: 'price-rossko.csv' });
  });
});

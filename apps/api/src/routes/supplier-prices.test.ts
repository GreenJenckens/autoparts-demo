import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import { eq } from 'drizzle-orm';

import {
  jobQueue,
  priceImportVersions,
  priceImportedOffers,
  priceReceivedFiles,
  supplierPriceSources,
} from '@autopartsdemo/db';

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

const ctx = useTestApp();

const CSV = [
  'Артикул;Бренд;Наименование;Цена;Срок;Остаток',
  'A-1;BOSCH;Фильтр масляный;1 234,56;2;5',
  'A-2;MANN;Колодка;999.90;3;10-20',
  'BAD;BOSCH;Плохая цена;abc;1;1',
].join('\r\n');

const MAPPING = {
  format: 'csv',
  encoding: 'utf-8',
  delimiter: ';',
  headerRow: 1,
  article: { name: 'Артикул' },
  brand: { name: 'Бренд' },
  price: { name: 'Цена' },
  name: { name: 'Наименование' },
  deliveryDays: { name: 'Срок' },
  quantity: { name: 'Остаток' },
} as const;

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

async function setupOwner(): Promise<{ logged: LoggedIn; companyId: string }> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);

  return { logged, companyId: company.id };
}

function createSource(logged: LoggedIn, payload: Record<string, unknown> = {}) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/supplier-prices/sources',
    payload: {
      supplierId: 'rossko',
      name: 'Прайс РОССКО основной',
      kind: 'manual',
      enabled: true,
      ...payload,
    },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function uploadFile(logged: LoggedIn, sourceId: string, content: string, fileName = 'price.csv') {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/supplier-prices/sources/${sourceId}/files`,
    payload: {
      fileName,
      contentBase64: Buffer.from(content, 'utf8').toString('base64'),
    },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function uploadBase64(
  logged: LoggedIn,
  sourceId: string,
  contentBase64: string,
  fileName: string,
) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/supplier-prices/sources/${sourceId}/files`,
    payload: { fileName, contentBase64 },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function preview(logged: LoggedIn, sourceId: string, fileId: string, mapping: Record<string, unknown> = MAPPING) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/supplier-prices/sources/${sourceId}/files/${fileId}/preview`,
    payload: { mapping },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function createVersion(logged: LoggedIn, sourceId: string, fileId: string, mapping: Record<string, unknown> = MAPPING) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/supplier-prices/sources/${sourceId}/versions`,
    payload: { fileId, mapping },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function activateVersion(logged: LoggedIn, versionId: string) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/supplier-prices/versions/${versionId}/activate`,
    cookies: security.cookies,
    headers: security.headers,
  });
}

async function bootstrapSource(): Promise<{
  logged: LoggedIn;
  companyId: string;
  sourceId: string;
  fileId: string;
}> {
  const { logged, companyId } = await setupOwner();
  const source = await createSource(logged);
  const sourceBody = source.json() as { source: { id: string } };
  expect(source.statusCode).toBe(201);
  const upload = await uploadFile(logged, sourceBody.source.id, CSV);
  const uploadBody = upload.json() as { file: { id: string; sha256: string; sizeBytes: number } };
  expect(upload.statusCode).toBe(201);

  return { logged, companyId, sourceId: sourceBody.source.id, fileId: uploadBody.file.id };
}

describe('источники прайсов: валидация, RBAC, CSRF', () => {
  it('создаёт manual/url источники, валидирует URL и уникальность', async () => {
    const { logged, companyId } = await setupOwner();
    const manual = await createSource(logged);
    const manualBody = manual.json() as { source: { id: string; kind: string; mapping: unknown } };
    expect(manual.statusCode).toBe(201);
    expect(manualBody.source.kind).toBe('manual');
    expect(manualBody.source.mapping).toBeNull();

    const duplicate = await createSource(logged);
    expect(duplicate.statusCode).toBe(409);

    const badUrl = await createSource(logged, { name: 'URL без https', kind: 'url', url: 'http://example.com' });
    expect(badUrl.statusCode).toBe(400);

    const urlSource = await createSource(logged, {
      name: 'URL прайс',
      kind: 'url',
      url: 'https://example.com/prices.csv',
    });
    expect(urlSource.statusCode).toBe(201);

    const unknownSupplier = await createSource(logged, { supplierId: 'nope', name: 'Чужой' });
    expect(unknownSupplier.statusCode).toBe(400);

    const rows = await ctx.db.select().from(supplierPriceSources);
    expect(rows.filter((row) => row.companyId === companyId)).toHaveLength(2);
  });

  it('mail-канал источника: фильтры, automaticImport, PATCH; без фильтров — 400', async () => {
    const { logged } = await setupOwner();
    const created = await createSource(logged, {
      name: 'ROSSKO mail source',
      channel: 'mail',
      automaticImport: true,
      mailSenders: ['fixture-418@example.test'],
      mailSubjectFilter: '*ПРАЙС*',
      mailFilenameFilter: '*.xlsx',
    });
    expect(created.statusCode).toBe(201);
    const source = created.json() as {
      source: {
        id: string;
        channel: string;
        automaticImport: boolean;
        mailSenders: string[];
        mailSubjectFilter: string;
        mailFilenameFilter: string;
      };
    };
    expect(source.source).toMatchObject({
      channel: 'mail',
      automaticImport: true,
      mailSenders: ['fixture-418@example.test'],
      mailSubjectFilter: '*ПРАЙС*',
      mailFilenameFilter: '*.xlsx',
    });

    const patched = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/supplier-prices/sources/${source.source.id}`,
      payload: { automaticImport: false, mailFilenameFilter: '*.csv' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(patched.statusCode).toBe(200);
    expect((patched.json() as { source: { automaticImport: boolean; mailFilenameFilter: string } }).source)
      .toMatchObject({ automaticImport: false, mailFilenameFilter: '*.csv' });

    const invalid = await createSource(logged, {
      name: 'Bad mail source',
      channel: 'mail',
      automaticImport: true,
    });
    expect(invalid.statusCode).toBe(400);
  });

  it('RBAC/CSRF: manager/accountant не управляют, manager читает список, без CSRF — 403', async () => {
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

    expect((await createSource(manager)).statusCode).toBe(403);
    expect((await createSource(accountant)).statusCode).toBe(403);

    const managerList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/supplier-prices/sources',
      cookies: manager.cookies,
    });
    expect(managerList.statusCode).toBe(200);

    const accountantList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/supplier-prices/sources',
      cookies: accountant.cookies,
    });
    expect(accountantList.statusCode).toBe(403);

    const withoutCsrf = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/supplier-prices/sources',
      payload: { supplierId: 'rossko', name: 'Без CSRF', kind: 'manual' },
      cookies: logged.cookies,
    });
    expect(withoutCsrf.statusCode).toBe(403);
  });
});

describe('файл и preview: разбор, ошибки строк, отсутствие активации', () => {
  it('сохраняет файл, отдаёт preview с ошибками по строкам, версий не создаёт', async () => {
    const { logged, sourceId, fileId } = await bootstrapSource();

    const response = await preview(logged, sourceId, fileId);
    const body = response.json() as {
      preview: {
        parserVersion: string;
        format: string;
        encoding: string;
        columns: string[];
        totalDataRows: number;
        validCount: number;
        errorCount: number;
        rows: Array<{ article: string; priceKopecks: number; quantity: number | null }>;
        errors: Array<{ row: number; field: string }>;
      };
    };
    expect(response.statusCode).toBe(200);
    expect(body.preview.format).toBe('csv');
    expect(body.preview.encoding).toBe('utf-8');
    expect(body.preview.totalDataRows).toBe(3);
    expect(body.preview.validCount).toBe(2);
    expect(body.preview.errorCount).toBe(1);
    expect(body.preview.rows[0]).toMatchObject({ article: 'A-1', priceKopecks: 123_456, quantity: 5 });
    expect(body.preview.rows[1]).toMatchObject({ article: 'A-2', priceKopecks: 99_990, quantity: 10 });
    expect(body.preview.errors[0]).toMatchObject({ row: 4, field: 'price' });

    const versions = await ctx.db.select().from(priceImportVersions);
    expect(versions).toHaveLength(0);
    const files = await ctx.db.select().from(priceReceivedFiles);
    expect(files[0]?.status).toBe('parsed');
  });

  it('некорректный CSV/битый base64 — честные 400 и file.status=error', async () => {
    const { logged, sourceId, fileId } = await bootstrapSource();
    const upload = await uploadFile(logged, sourceId, 'a;b\n"x;y');
    const uploaded = upload.json() as { file: { id: string } };
    expect(upload.statusCode).toBe(201);

    const invalid = await preview(logged, sourceId, uploaded.file.id);
    expect(invalid.statusCode).toBe(400);
    expect((invalid.json() as ErrorBody).error.code).toBe('PRICE_FILE_INVALID');

    const files = await ctx.db.select().from(priceReceivedFiles);
    expect(files.find((file) => file.id === uploaded.file.id)?.status).toBe('error');

    const badUpload = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/supplier-prices/sources/${sourceId}/files`,
      payload: { fileName: 'bad.csv', contentBase64: '!!!' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(badUpload.statusCode).toBe(400);

    // Исходный валидный файл не пострадал.
    expect((await preview(logged, sourceId, fileId)).statusCode).toBe(200);
  });
});

describe('версии и активация: одна active, immutability, offers', () => {
  it('preview → version → activate; повторная активация архивирует старую; offers неизменяемы', async () => {
    const { logged, sourceId, fileId } = await bootstrapSource();

    const first = await createVersion(logged, sourceId, fileId);
    const firstBody = first.json() as { version: { id: string; status: string; rowCount: number; errorCount: number } };
    expect(first.statusCode).toBe(201);
    expect(firstBody.version).toMatchObject({ status: 'preview', rowCount: 2, errorCount: 1 });

    const second = await createVersion(logged, sourceId, fileId);
    const secondBody = second.json() as { version: { id: string } };
    expect(second.statusCode).toBe(201);
    expect(secondBody.version.id).not.toBe(firstBody.version.id);

    const activatedFirst = await activateVersion(logged, firstBody.version.id);
    expect(activatedFirst.statusCode).toBe(200);
    expect((activatedFirst.json() as { version: { status: string } }).version.status).toBe('active');

    const offersFirst = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/supplier-prices/versions/${firstBody.version.id}/offers?limit=1&offset=0`,
      cookies: logged.cookies,
    });
    const offersBody = offersFirst.json() as {
      items: Array<{ article: string; priceKopecks: number; currency: string }>;
      total: number;
      version: { status: string };
    };
    expect(offersFirst.statusCode).toBe(200);
    expect(offersBody.total).toBe(2);
    expect(offersBody.items).toHaveLength(1);
    expect(offersBody.items[0]).toMatchObject({ currency: 'RUB' });

    const activatedSecond = await activateVersion(logged, secondBody.version.id);
    expect(activatedSecond.statusCode).toBe(200);

    const versions = await ctx.db.select().from(priceImportVersions);
    const statuses = new Map(versions.map((version) => [version.id, version.status]));
    expect(statuses.get(firstBody.version.id)).toBe('archived');
    expect(statuses.get(secondBody.version.id)).toBe('active');
    expect(versions.filter((version) => version.status === 'active')).toHaveLength(1);

    const sources = await ctx.db.select().from(supplierPriceSources);
    expect(sources.find((source) => source.id === sourceId)?.activeVersionId).toBe(secondBody.version.id);

    // Immutability: offers архивной версии не изменились.
    const offersArchived = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/supplier-prices/versions/${firstBody.version.id}/offers`,
      cookies: logged.cookies,
    });
    expect((offersArchived.json() as { total: number }).total).toBe(2);
  });

  it('пустая версия → 409 PRICE_IMPORT_EMPTY; manager не активирует', async () => {
    const { logged, companyId } = await setupOwner();
    const source = await createSource(logged);
    const sourceId = (source.json() as { source: { id: string } }).source.id;
    const upload = await uploadFile(logged, sourceId, 'Артикул;Бренд;Цена\r\nBAD;X;abc\r\n');
    const fileId = (upload.json() as { file: { id: string } }).file.id;
    const minimalMapping = {
      format: 'csv',
      encoding: 'utf-8',
      delimiter: ';',
      headerRow: 1,
      article: { name: 'Артикул' },
      brand: { name: 'Бренд' },
      price: { name: 'Цена' },
    };

    const empty = await createVersion(logged, sourceId, fileId, minimalMapping);
    expect(empty.statusCode).toBe(409);
    expect((empty.json() as ErrorBody).error.code).toBe('PRICE_IMPORT_EMPTY');

    await createStaffUser(ctx.db, companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    const managerActivate = await activateVersion(manager, '00000000-0000-4000-8000-000000000000');
    expect(managerActivate.statusCode).toBe(403);
  });

  it('чужой source/file/version → 404', async () => {
    const { logged } = await bootstrapSource();
    const random = '00000000-0000-4000-8000-000000000000';

    const noSource = await uploadFile(logged, random, CSV);
    expect(noSource.statusCode).toBe(404);

    const noPreview = await preview(logged, random, random);
    expect(noPreview.statusCode).toBe(404);

    const noVersion = await activateVersion(logged, random);
    expect(noVersion.statusCode).toBe(404);
  });
});


describe('большой XLSX: bounded preview + потоковая версия', () => {
  it('preview читает только первые MAX_PREVIEW_ROWS строк, версия импортирует все 60', async () => {
    const { logged } = await setupOwner();
    const source = await createSource(logged);
    const sourceId = (source.json() as { source: { id: string } }).source.id;

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Прайс');
    sheet.addRow(['Артикул', 'Бренд', 'Цена', 'Остаток']);
    for (let index = 1; index <= 60; index += 1) {
      sheet.addRow([`A-${index}`, 'BOSCH', `${100 + index}.00`, '5']);
    }
    const base64 = Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64');
    const upload = await uploadBase64(logged, sourceId, base64, 'price.xlsx');
    expect(upload.statusCode).toBe(201);
    const fileId = (upload.json() as { file: { id: string } }).file.id;
    const mapping = {
      format: 'xlsx',
      headerRow: 1,
      article: { name: 'Артикул' },
      brand: { name: 'Бренд' },
      price: { name: 'Цена' },
      quantity: { name: 'Остаток' },
    };

    const previewResponse = await preview(logged, sourceId, fileId, mapping);
    expect(previewResponse.statusCode).toBe(200);
    const previewBody = previewResponse.json() as {
      preview: {
        totalDataRows: number;
        validCount: number;
        rows: Array<{ article: string }>;
      };
    };
    expect(previewBody.preview.rows).toHaveLength(50);
    expect(previewBody.preview.totalDataRows).toBe(50);
    expect(previewBody.preview.validCount).toBe(50);

    const versionResponse = await createVersion(logged, sourceId, fileId, mapping);
    expect(versionResponse.statusCode).toBe(201);
    const version = (versionResponse.json() as {
      version: { id: string; rowCount: number; errorCount: number };
    }).version;
    expect(version.rowCount).toBe(60);
    expect(version.errorCount).toBe(0);

    const offers = await ctx.db.select().from(priceImportedOffers);
    expect(offers).toHaveLength(60);
  });
});


describe('manual activation enqueues avito.refresh', () => {
  it('POST /versions/:id/activate ставит идемпотентный refresh для источника', async () => {
    const { logged, sourceId, fileId } = await bootstrapSource();
    const created = await createVersion(logged, sourceId, fileId);
    const version = (created.json() as { version: { id: string; sourceId: string } }).version;
    expect(created.statusCode).toBe(201);

    const activated = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/supplier-prices/versions/${version.id}/activate`,
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(activated.statusCode).toBe(200);

    const jobs = await ctx.db
      .select()
      .from(jobQueue)
      .where(eq(jobQueue.kind, 'avito.refresh'));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.payload).toMatchObject({
      sourceId,
      versionId: version.id,
      reason: 'manual_version_activated',
    });
    expect(jobs[0]?.idempotencyKey).toBe(
      `avito.refresh:${(await getCompany(ctx.db)).id}:${sourceId}:${version.id}`,
    );
  });
});

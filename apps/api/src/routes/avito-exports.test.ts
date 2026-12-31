import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

import {
  avitoExportProfiles,
  avitoFeedTokens,
  avitoGenerations,
  priceImportVersions,
  priceProfiles,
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
import { randomUUID } from 'node:crypto';

import { JOB_KIND_AVITO_REFRESH, createDefaultJobHandlers } from '../services/job-handlers.js';
import { DEFAULT_AVITO_MAX_ROWS, resolveAvitoMaxRows } from '../services/avito/index.js';
import { claimJob, enqueueJob } from '../services/jobs.js';

const ctx = useTestApp();

const FEED_KEY = Buffer.alloc(32, 41).toString('base64');
const PUBLIC_ORIGIN = 'https://crm.example.test';
const SECRETS_KEY = Buffer.alloc(32, 29).toString('base64');
let previousFeedKey: string | undefined;
let previousOrigin: string | undefined;
let previousSecretsKey: string | undefined;

beforeEach(() => {
  previousFeedKey = process.env['AUTOPARTS_DEMO_AVITO_FEED_KEY'];
  previousOrigin = process.env['AUTOPARTS_DEMO_PUBLIC_ORIGIN'];
  previousSecretsKey = process.env['AUTOPARTS_DEMO_SECRETS_KEY'];
});

afterEach(() => {
  if (previousFeedKey === undefined) delete process.env['AUTOPARTS_DEMO_AVITO_FEED_KEY'];
  else process.env['AUTOPARTS_DEMO_AVITO_FEED_KEY'] = previousFeedKey;
  if (previousOrigin === undefined) delete process.env['AUTOPARTS_DEMO_PUBLIC_ORIGIN'];
  else process.env['AUTOPARTS_DEMO_PUBLIC_ORIGIN'] = previousOrigin;
  if (previousSecretsKey === undefined) delete process.env['AUTOPARTS_DEMO_SECRETS_KEY'];
  else process.env['AUTOPARTS_DEMO_SECRETS_KEY'] = previousSecretsKey;
  delete process.env['AVITO_MAX_XML_BYTES'];
});

const CSV = [
  'Артикул;Бренд;Наименование;Цена;Срок;Остаток',
  'AV-1;BOSCH;Фильтр;1000.00;2;5',
  'AV-2;MANN;Колодка;500.50;3;7',
  'AV-3;BOSCH & CO;Свеча;2000.00;1;0',
].join('\r\n');

const MAPPING = {
  format: 'csv',
  encoding: 'utf-8',
  delimiter: ';',
  headerRow: 1,
  article: { name: 'Артикул' },
  brand: { name: 'Бренд' },
  price: { name: 'Цена' },
  deliveryDays: { name: 'Срок' },
  quantity: { name: 'Остаток' },
} as const;

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

async function setupOwner() {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);

  return { logged, companyId: company.id };
}

async function createPriceProfile(companyId: string, markupBp = 1_000): Promise<string> {
  const rows = await ctx.db
    .insert(priceProfiles)
    .values({
      companyId,
      name: `Avito ${markupBp / 100}% ${randomUUID().slice(0, 8)}`,
      markupBp,
      fixedKopecks: 0,
      rounding: 'none',
      active: true,
      version: 1,
    })
    .returning();
  const profile = rows[0];

  if (profile === undefined) throw new Error('Не удалось создать ценовой профиль');
  return profile.id;
}

async function createActiveSource(logged: LoggedIn): Promise<string> {
  const security = sec(logged);
  const source = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/supplier-prices/sources',
    payload: { supplierId: 'rossko', name: `Avito источник ${randomUUID().slice(0, 8)}`, kind: 'manual' },
    cookies: security.cookies,
    headers: security.headers,
  });
  const sourceId = (source.json() as { source: { id: string } }).source.id;
  const upload = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/supplier-prices/sources/${sourceId}/files`,
    payload: { fileName: 'avito.csv', contentBase64: Buffer.from(CSV).toString('base64') },
    cookies: security.cookies,
    headers: security.headers,
  });
  const fileId = (upload.json() as { file: { id: string } }).file.id;
  const version = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/supplier-prices/sources/${sourceId}/versions`,
    payload: { fileId, mapping: MAPPING },
    cookies: security.cookies,
    headers: security.headers,
  });
  const versionId = (version.json() as { version: { id: string } }).version.id;
  const activate = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/supplier-prices/versions/${versionId}/activate`,
    cookies: security.cookies,
    headers: security.headers,
  });
  expect(activate.statusCode).toBe(200);

  return sourceId;
}

interface DefinitionOptions {
  readonly sourceIds: readonly string[];
  readonly priceProfileId: string;
  readonly titleTemplate?: string;
  readonly brandsExclude?: string[];
  readonly brandsInclude?: string[];
  readonly category?: string;
  readonly address?: string;
  readonly maxDropPercent?: number;
  readonly mode?: 'price_stock_delivery' | 'delivery_price_stock';
}

function definition(options: DefinitionOptions): Record<string, unknown> {
  return {
    priceProfileId: options.priceProfileId,
    priceProfileVersion: 1,
    sources: options.sourceIds.map((sourceId) => ({ sourceId, warehouseIds: [] })),
    filters: {
      retailPriceMinKopecks: null,
      retailPriceMaxKopecks: null,
      brandsInclude: options.brandsInclude ?? [],
      brandsExclude: options.brandsExclude ?? [],
      minimumGuaranteedQuantity: null,
      maxSourceAgeHours: null,
    },
    dedup: { mode: options.mode ?? 'price_stock_delivery' },
    content: {
      category: options.category ?? 'Запчасти',
      goodsType: 'Автозапчасти',
      adType: 'Товар',
      condition: 'Новое',
      availability: 'В наличии',
      titleTemplate: options.titleTemplate ?? '{brand} {article}',
      descriptionTemplate: '{brand} {article} — {price}',
      managerName: 'Менеджер',
      contactPhone: '+7 000 000-00-02',
      address: options.address ?? 'Москва',
      ownStockConfirmed: true,
      photoSource: 'price',
      requirePhotos: false,
    },
    maxDropPercent: options.maxDropPercent ?? 100,
  };
}

function createProfile(
  logged: LoggedIn,
  body: {
    requestId: string;
    name: string;
    format: 'ads' | 'stock';
    baseProfileId?: string | null;
    definition: Record<string, unknown>;
  },
) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/avito-exports/profiles',
    payload: {
      requestId: body.requestId,
      draft: {
        name: body.name,
        format: body.format,
        baseProfileId: body.baseProfileId,
        definition: body.definition,
      },
    },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function patchProfile(logged: LoggedIn, profileId: string, body: Record<string, unknown>) {
  const security = sec(logged);
  const { version, ...draft } = body;

  return ctx.app.inject({
    method: 'PATCH',
    url: `/api/v1/avito-exports/profiles/${profileId}`,
    payload: { version, draft },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function generate(
  logged: LoggedIn,
  profileId: string,
  version: number,
  requestId = randomUUID(),
  maxRows?: number,
) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/avito-exports/profiles/${profileId}/generations`,
    payload: { version, requestId, ...(maxRows === undefined ? {} : { maxRows }) },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function activate(logged: LoggedIn, profileId: string, generationId: string) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/avito-exports/profiles/${profileId}/generations/${generationId}/activate`,
    cookies: security.cookies,
    headers: security.headers,
  });
}

function enable(logged: LoggedIn, profileId: string, version: number, enabled = true) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/avito-exports/profiles/${profileId}/enable`,
    payload: { version, enabled },
    cookies: security.cookies,
    headers: security.headers,
  });
}

async function readyProfile(markupBp = 1_000) {
  const setup = await setupOwner();
  const priceProfileId = await createPriceProfile(setup.companyId, markupBp);
  const sourceId = await createActiveSource(setup.logged);
  const response = await createProfile(setup.logged, {
    requestId: randomUUID(),
    name: `Avito profile ${randomUUID().slice(0, 8)}`,
    format: 'ads',
    definition: definition({ sourceIds: [sourceId], priceProfileId }),
  });
  expect(response.statusCode).toBe(201);
  const profile = response.json() as {
    id: string;
    version: number;
  };

  return { ...setup, profileId: profile.id, priceProfileId, sourceId };
}

describe('Avito profiles: definition, RBAC/CSRF, idempotency', () => {
  it('capabilities честные; manager/accountant 403; без CSRF 403', async () => {
    const { logged, companyId } = await setupOwner();
    await createStaffUser(ctx.db, companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');

    const capabilities = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/avito-exports/capabilities',
      cookies: logged.cookies,
    });
    const body = capabilities.json() as {
      scheduler: { ready: boolean };
      contract: { verified: boolean };
      publicFeed: { ready: boolean };
      storage: { ready: boolean };
      maxRows: 60_000;
    };
    expect(capabilities.statusCode).toBe(200);
    expect(body).toMatchObject({
      scheduler: { ready: false },
      contract: { verified: false },
      maxRows: 60_000,
      storage: { ready: true },
    });

    const managerCaps = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/avito-exports/capabilities',
      cookies: manager.cookies,
    });
    expect(managerCaps.statusCode).toBe(403);

    const noCsrf = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/avito-exports/profiles',
      payload: {
        requestId: randomUUID(),
        draft: { name: 'x', format: 'ads', definition: {} },
      },
      cookies: logged.cookies,
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it('validation: WH/PHOTO/TEMPLATE коды; idempotency requestId; version/format immutable', async () => {
    const { logged, companyId } = await setupOwner();
    const priceProfileId = await createPriceProfile(companyId);
    const sourceId = await createActiveSource(logged);
    const valid = definition({ sourceIds: [sourceId], priceProfileId });

    const warehouse = await createProfile(logged, {
      requestId: randomUUID(),
      name: 'WH',
      format: 'ads',
      definition: {
        ...valid,
        sources: [{ sourceId, warehouseIds: ['wh-1'] }],
      },
    });
    expect(warehouse.statusCode).toBe(400);
    expect((warehouse.json() as ErrorBody).error.code).toBe('WAREHOUSE_FILTER_UNSUPPORTED');

    const photo = await createProfile(logged, {
      requestId: randomUUID(),
      name: 'Photo',
      format: 'ads',
      definition: { ...valid, content: { ...(valid['content'] as object), photoSource: 'library' } },
    });
    expect(photo.statusCode).toBe(400);
    // 10I2: library допустима только с photoRightsConfirmed+requirePhotos, иначе validation error.
    expect((photo.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');

    const template = await createProfile(logged, {
      requestId: randomUUID(),
      name: 'Template',
      format: 'ads',
      definition: { ...valid, content: { ...(valid['content'] as object), titleTemplate: '{name}' } },
    });
    expect(template.statusCode).toBe(400);
    expect((template.json() as ErrorBody).error.code).toBe('TEMPLATE_VARIABLE_UNSUPPORTED');

    const requestId = randomUUID();
    const first = await createProfile(logged, {
      requestId,
      name: `Идемпотент ${requestId.slice(0, 6)}`,
      format: 'ads',
      definition: valid,
    });
    expect(first.statusCode).toBe(201);
    const firstBody = first.json() as { id: string; version: number };
    expect(firstBody.version).toBe(1);

    const repeated = await createProfile(logged, {
      requestId,
      name: `Идемпотент ${requestId.slice(0, 6)}`,
      format: 'ads',
      definition: valid,
    });
    expect(repeated.statusCode).toBe(200);
    expect((repeated.json() as { id: string }).id).toBe(firstBody.id);

    const conflicting = await createProfile(logged, {
      requestId,
      name: 'Другой черновик',
      format: 'ads',
      definition: valid,
    });
    expect(conflicting.statusCode).toBe(409);

    const patched = await patchProfile(logged, firstBody.id, { version: 1, name: 'Новое имя' });
    expect(patched.statusCode).toBe(200);
    expect((patched.json() as { version: number }).version).toBe(2);

    const stalePatch = await patchProfile(logged, firstBody.id, { version: 1, name: 'Ещё имя' });
    expect(stalePatch.statusCode).toBe(409);

    const formatChange = await patchProfile(logged, firstBody.id, { version: 2, format: 'stock' });
    expect(formatChange.statusCode).toBe(409);
    expect((formatChange.json() as ErrorBody).error.code).toBe('FORMAT_IMMUTABLE');

    const copy = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/avito-exports/profiles/${firstBody.id}/copy`,
      payload: { requestId: randomUUID(), name: `Копия ${requestId.slice(0, 6)}` },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(copy.statusCode).toBe(201);
    const copyBody = copy.json() as { id: string; version: number };
    expect(copyBody.id).not.toBe(firstBody.id);
    expect(copyBody.version).toBe(1);

    const stock = await createProfile(logged, {
      requestId: randomUUID(),
      name: 'Stock на базе',
      format: 'stock',
      baseProfileId: firstBody.id,
      definition: valid,
    });
    expect(stock.statusCode).toBe(201);

    const deleteBase = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/avito-exports/profiles/${firstBody.id}`,
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(deleteBase.statusCode).toBe(409);
    expect((deleteBase.json() as ErrorBody).error.code).toBe('PROFILE_IN_USE');
  });
});

describe('Avito generations: XML, report, activation, adId, guards', () => {
  it('создаёт candidate XML с розничной ценой, escape, report/preview; активация и diff', async () => {
    const { logged, profileId } = await readyProfile();

    const generated = await generate(logged, profileId, 1);
    const generation = generated.json() as {
      id: string;
      status: string;
      guards: unknown[];
      report: {
        generated: number;
        duplicates: number;
        preview: unknown[];
        diff: { previousCount: number };
      };
      xmlSha256: string;
    };
    expect(generated.statusCode).toBe(201);
    expect(generation.status).toBe('candidate');
    expect(generation.guards).toEqual([]);
    expect(generation.report.generated).toBe(3);
    expect(generation.report.preview).toHaveLength(3);
    expect(generation.report.diff.previousCount).toBe(0);
    expect(generation.xmlSha256).toMatch(/^[0-9a-f]{64}$/u);

    const xml = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${profileId}/generations/${generation.id}/xml`,
      cookies: logged.cookies,
    });
    const text = xml.body;
    expect(xml.statusCode).toBe(200);
    expect(xml.headers['content-type']).toContain('application/xml');
    expect(text).toContain('<Ads formatVersion="3" target="Avito.ru">');
    expect(text).toContain('<Price>1100.00</Price>');
    expect(text).toContain('<Price>550.55</Price>');
    expect(text).toContain('<ProductType>Для автомобилей</ProductType>');
    expect(text).toContain('<SparePartType>');
    expect(text).toContain('<OEM>');
    expect(text).toContain('BOSCH &amp; CO');
    expect(text).not.toContain('<Price>1000.00</Price>');
    expect(text).not.toContain('purchase');
    const adIds = [...text.matchAll(/<Id>([0-9a-f]{24})<\/Id>/gu)].map((match) => match[1]);
    expect(adIds).toHaveLength(3);

    const activated = await activate(logged, profileId, generation.id);
    expect(activated.statusCode).toBe(200);
    expect((activated.json() as { activeGenerationId: string }).activeGenerationId).toBe(generation.id);

    // adId стабилен между генерациями с тем же key.
    const second = (await generate(logged, profileId, 1)).json() as {
      id: string;
      report: { diff: { previousCount: number; added: number } };
    };
    expect(second.report.diff.previousCount).toBe(3);
    expect(second.report.diff.added).toBe(0);
    const xml2 = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${profileId}/generations/${second.id}/xml`,
      cookies: logged.cookies,
    });
    const adIds2 = [...xml2.body.matchAll(/<Id>([0-9a-f]{24})<\/Id>/gu)].map((match) => match[1]);
    expect(new Set(adIds2)).toEqual(new Set(adIds));

    const activatedSecond = await activate(logged, profileId, second.id);
    expect(activatedSecond.statusCode).toBe(200);
    const rows = await ctx.db.select().from(avitoGenerations);
    expect(rows.filter((row) => row.status === 'active')).toHaveLength(1);
    expect(rows.find((row) => row.id === generation.id)?.status).toBe('archived');
  });

  it('профиль 14.5% без fixed/rounding даёт корректные цены в фиде', async () => {
    const { logged, profileId } = await readyProfile(1_450);
    const generated = await generate(logged, profileId, 1);
    expect(generated.statusCode).toBe(201);
    const generation = generated.json() as { id: string; guards: unknown[] };
    expect(generation.guards).toEqual([]);

    const xml = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${profileId}/generations/${generation.id}/xml`,
      cookies: logged.cookies,
    });
    expect(xml.statusCode).toBe(200);
    expect(xml.body).toContain('<Price>1145.00</Price>');
    expect(xml.body).toContain('<Price>573.07</Price>');
    expect(xml.body).not.toContain('<Price>1100.00</Price>');
  });

  it('AVITO_MAX_ROWS: default 60000, env клампится 1..100000', () => {
    expect(DEFAULT_AVITO_MAX_ROWS).toBe(60_000);
    expect(resolveAvitoMaxRows({})).toBe(60_000);
    expect(resolveAvitoMaxRows({ AVITO_MAX_ROWS: '42000' })).toBe(42_000);
    expect(resolveAvitoMaxRows({ AVITO_MAX_ROWS: '0' })).toBe(60_000);
    expect(resolveAvitoMaxRows({ AVITO_MAX_ROWS: '100001' })).toBe(60_000);
    expect(resolveAvitoMaxRows({ AVITO_MAX_ROWS: 'abc' })).toBe(60_000);
  });

  it('env AVITO_MAX_ROWS ограничивает генерацию без явного maxRows', async () => {
    const previous = process.env['AVITO_MAX_ROWS'];
    process.env['AVITO_MAX_ROWS'] = '2';
    try {
      const { logged, profileId } = await readyProfile();
      const generated = await generate(logged, profileId, 1);
      expect(generated.statusCode).toBe(201);
      const generation = generated.json() as { report: { generated: number } };
      expect(generation.report.generated).toBe(2);
    } finally {
      if (previous === undefined) delete process.env['AVITO_MAX_ROWS'];
      else process.env['AVITO_MAX_ROWS'] = previous;
    }
  });

  it('maxRows ограничивает число объявлений в генерации', async () => {
    const { logged, profileId } = await readyProfile();

    const generated = await generate(logged, profileId, 1, randomUUID(), 2);
    expect(generated.statusCode).toBe(201);
    const generation = generated.json() as { id: string; report: { generated: number } };
    expect(generation.report.generated).toBe(2);

    const xml = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${profileId}/generations/${generation.id}/xml`,
      cookies: logged.cookies,
    });
    expect(xml.statusCode).toBe(200);
    expect([...xml.body.matchAll(/<Ad>/gu)]).toHaveLength(2);
  });

  it('guards: category/address, empty, drop; stale-активация и XML limit', async () => {
    const { logged, companyId, profileId, priceProfileId, sourceId } = await readyProfile();

    const guardedProfile = await createProfile(logged, {
      requestId: randomUUID(),
      name: `Guarded ${randomUUID().slice(0, 6)}`,
      format: 'ads',
      definition: definition({
        sourceIds: [sourceId],
        priceProfileId,
        category: '',
        address: '',
        brandsInclude: ['НЕТ-ТАКОГО'],
      }),
    });
    const guardedId = (guardedProfile.json() as { id: string }).id;
    const guardedGeneration = (await generate(logged, guardedId, 1)).json() as {
      id: string;
      guards: { code: string }[];
      report: { generated: number };
    };
    const codes = guardedGeneration.guards.map((guard) => guard.code);
    expect(codes).toEqual(expect.arrayContaining(['category_missing', 'address_missing', 'empty_result']));
    expect(guardedGeneration.report.generated).toBe(0);
    const blocked = await activate(logged, guardedId, guardedGeneration.id);
    expect(blocked.statusCode).toBe(409);
    expect((blocked.json() as ErrorBody).error.code).toBe('ACTIVATION_BLOCKED');

    // stale: изменение профиля после генерации.
    const first = (await generate(logged, profileId, 1)).json() as { id: string };
    const patch = await patchProfile(logged, profileId, { version: 1, name: 'Переименован' });
    expect(patch.statusCode).toBe(200);
    const stale = await activate(logged, profileId, first.id);
    expect(stale.statusCode).toBe(409);
    expect((stale.json() as ErrorBody).error.code).toBe('GENERATION_STALE');

    // drop guard: сужаем бренды и снижаем maxDropPercent.
    const dropId = (await createProfile(logged, {
      requestId: randomUUID(),
      name: `Drop ${randomUUID().slice(0, 6)}`,
      format: 'ads',
      definition: definition({ sourceIds: [sourceId], priceProfileId, maxDropPercent: 10 }),
    }).then((response) => response.json() as { id: string })).id;
    const dropBase = (await generate(logged, dropId, 1)).json() as { id: string };
    expect((await activate(logged, dropId, dropBase.id)).statusCode).toBe(200);
    const narrowed = await patchProfile(logged, dropId, {
      version: 1,
      definition: definition({
        sourceIds: [sourceId],
        priceProfileId,
        maxDropPercent: 10,
        brandsExclude: ['MANN', 'BOSCH & CO'],
      }),
    });
    expect(narrowed.statusCode).toBe(200);
    const dropGeneration = (await generate(logged, dropId, 2)).json() as {
      id: string;
      guards: { code: string }[];
      report: { diff: { dropPercent: number } };
    };
    expect(dropGeneration.report.diff.dropPercent).toBeGreaterThan(10);
    expect(dropGeneration.guards.map((guard) => guard.code)).toContain('drop_over_limit');
    expect((await activate(logged, dropId, dropGeneration.id)).statusCode).toBe(409);
    void companyId;

    // XML limit: действующий XML не меняется, 422.
    process.env['AVITO_MAX_XML_BYTES'] = '100';
    const limited = await generate(logged, profileId, 2);
    expect(limited.statusCode).toBe(422);
    expect((limited.json() as ErrorBody).error.code).toBe('XML_LIMIT_EXCEEDED');
  });
});

describe('Avito feed: токены, публичный/приватный feed, headers', () => {
  it('create/rotate/disable, hash в БД, публичный 200/404, headers, private Bearer', async () => {
    const { logged, companyId, profileId } = await readyProfile();
    process.env['AUTOPARTS_DEMO_AVITO_FEED_KEY'] = FEED_KEY;
    process.env['AUTOPARTS_DEMO_PUBLIC_ORIGIN'] = PUBLIC_ORIGIN;
    process.env['AUTOPARTS_DEMO_SECRETS_KEY'] = SECRETS_KEY;

    const generation = (await generate(logged, profileId, 1)).json() as { id: string };
    expect((await activate(logged, profileId, generation.id)).statusCode).toBe(200);
    const enabled = await enable(logged, profileId, 1);
    expect(enabled.statusCode).toBe(200);
    expect((enabled.json() as { version: number }).version).toBe(2);

    const token = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/avito-exports/profiles/${profileId}/feed-token`,
      payload: { version: 2, action: 'create' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    const tokenBody = token.json() as { url: string; feedTokenVersion: number; enabled: boolean };
    expect(token.statusCode).toBe(201);
    expect(tokenBody.enabled).toBe(true);
    expect(tokenBody.url.startsWith(`${PUBLIC_ORIGIN}/api/public/avito/feeds/${profileId}/`)).toBe(true);
    const rawToken = /feeds\/[0-9a-f-]+\/([0-9a-f]{64})\/feed\.xml/u.exec(tokenBody.url)?.[1];
    expect(rawToken).toMatch(/^[0-9a-f]{64}$/u);

    const feedRows = await ctx.db.select().from(avitoFeedTokens);
    expect(feedRows).toHaveLength(1);
    expect(feedRows[0]?.tokenHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(feedRows[0]?.tokenHash).not.toBe(rawToken);
    expect(companyId).toBeTruthy();

    const status = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${profileId}/feed-token`,
      cookies: logged.cookies,
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ enabled: true, tokenVersion: 1 });
    // Постоянная ссылка: owner видит URL и после создания (шифрованный токен в БД).
    expect((status.json() as { url: string }).url).toContain(rawToken);

    const publicPath = `/api/public/avito/feeds/${profileId}/${rawToken}/feed.xml`;
    const publicFeed = await ctx.app.inject({ method: 'GET', url: publicPath });
    expect(publicFeed.statusCode).toBe(200);
    expect(publicFeed.headers['content-type']).toContain('application/xml');
    expect(publicFeed.headers['cache-control']).toContain('no-store');
    expect(publicFeed.headers['x-content-type-options']).toBe('nosniff');
    expect(publicFeed.headers['referrer-policy']).toBe('no-referrer');
    expect(publicFeed.headers['content-disposition']).toContain('attachment');
    expect(publicFeed.body).toContain('<Ads formatVersion="3"');

    const headFeed = await ctx.app.inject({ method: 'HEAD', url: publicPath });
    expect(headFeed.statusCode).toBe(200);
    expect(headFeed.body).toBe('');
    expect(headFeed.headers['content-length']).toBe(String(Buffer.byteLength(publicFeed.body, 'utf8')));
    expect(headFeed.headers.etag).toBe(publicFeed.headers.etag);

    const badOrigin = await ctx.app.inject({
      method: 'GET',
      url: publicPath,
      headers: { origin: 'https://evil.example' },
    });
    expect(badOrigin.statusCode).toBe(404);

    const badToken = await ctx.app.inject({
      method: 'GET',
      url: `/api/public/avito/feeds/${profileId}/${'0'.repeat(64)}/feed.xml`,
    });
    expect(badToken.statusCode).toBe(404);

    const privateFeed = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${profileId}/feed`,
      headers: { authorization: `Bearer ${rawToken}` },
    });
    expect(privateFeed.statusCode).toBe(200);
    expect(privateFeed.body).toContain('<Ads');

    const noBearer = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${profileId}/feed`,
    });
    expect(noBearer.statusCode).toBe(401);

    const disabled = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/avito-exports/profiles/${profileId}/feed-token`,
      payload: { version: 2, action: 'disable' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(disabled.statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'GET', url: publicPath })).statusCode).toBe(404);
  });

  it('без env feed — 503 PUBLIC_FEED_NOT_CONFIGURED; manager не управляет', async () => {
    const { logged, companyId, profileId } = await readyProfile();
    delete process.env['AUTOPARTS_DEMO_AVITO_FEED_KEY'];
    delete process.env['AUTOPARTS_DEMO_PUBLIC_ORIGIN'];
    const generation = (await generate(logged, profileId, 1)).json() as { id: string };
    await activate(logged, profileId, generation.id);
    const enabled = await enable(logged, profileId, 1);
    const version = (enabled.json() as { version: number }).version;

    const token = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/avito-exports/profiles/${profileId}/feed-token`,
      payload: { version, action: 'create' },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(token.statusCode).toBe(503);
    expect((token.json() as ErrorBody).error.code).toBe('PUBLIC_FEED_NOT_CONFIGURED');

    await createStaffUser(ctx.db, companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    const managerToken = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/avito-exports/profiles/${profileId}/feed-token`,
      payload: { version, action: 'create' },
      cookies: manager.cookies,
      headers: (await requestSecurity(manager.cookies)).headers,
    });
    expect(managerToken.statusCode).toBe(403);
  });
});


describe('автообновление фидов после активации версии', () => {
  async function runRefreshJob(companyId: string, sourceId: string, versionId: string) {
    const enqueued = await enqueueJob(ctx.db, {
      kind: JOB_KIND_AVITO_REFRESH,
      companyId,
      payload: { sourceId, versionId, reason: 'test' },
      idempotencyKey: `avito.refresh:${companyId}:${sourceId}:${versionId}`,
      maxAttempts: 1,
    });
    if (!enqueued.created && enqueued.job.status !== 'pending') return enqueued.job;
    const job = await claimJob(ctx.db, { workerId: 'avito-refresh-test' });
    if (job === undefined) throw new Error('job not claimed');
    const handlers = createDefaultJobHandlers();
    const handler = handlers.get(JOB_KIND_AVITO_REFRESH);
    if (handler === undefined) throw new Error('avito.refresh handler not registered');
    await handler({
      db: ctx.db,
      job,
      logger: () => {},
      workerId: 'avito-refresh-test',
      now: new Date(),
    });

    return job;
  }

  it('job avito.refresh: генерирует кандидат без guards, активирует; повтор skip fresh', async () => {
    const { logged, companyId, profileId, sourceId } = await readyProfile();
    const enabled = await enable(logged, profileId, 1);
    expect(enabled.statusCode).toBe(200);
    const sourceRows = await ctx.db
      .select()
      .from(supplierPriceSources)
      .where(eq(supplierPriceSources.id, sourceId))
      .limit(1);
    const versionId = sourceRows[0]?.activeVersionId ?? '';
    expect(versionId).not.toBe('');

    await runRefreshJob(companyId, sourceId, versionId);

    const profile = (
      await ctx.db.select().from(avitoExportProfiles).where(eq(avitoExportProfiles.id, profileId))
    )[0];
    expect(profile?.activeGenerationId).not.toBeNull();
    const generation = (
      await ctx.db
        .select()
        .from(avitoGenerations)
        .where(eq(avitoGenerations.id, profile?.activeGenerationId ?? ''))
    )[0];
    expect(generation?.status).toBe('active');
    expect(generation?.guards).toEqual([]);

    const before = (await ctx.db.select().from(avitoGenerations)).length;
    await enqueueJob(ctx.db, {
      kind: JOB_KIND_AVITO_REFRESH,
      companyId,
      payload: { sourceId, versionId, reason: 'fresh_skip_test' },
      idempotencyKey: `avito.refresh:${companyId}:${sourceId}:${versionId}:fresh:${randomUUID()}`,
      maxAttempts: 1,
    });
    const freshJob = await claimJob(ctx.db, { workerId: 'avito-fresh-test' });
    if (freshJob === undefined) throw new Error('fresh job not claimed');
    const freshHandler = createDefaultJobHandlers().get(JOB_KIND_AVITO_REFRESH);
    if (freshHandler === undefined) throw new Error('handler missing');
    await freshHandler({
      db: ctx.db,
      job: freshJob,
      logger: () => {},
      workerId: 'avito-fresh-test',
      now: new Date(),
    });
    expect((await ctx.db.select().from(avitoGenerations)).length).toBe(before);
  });

  it('daily_stock: обновляет только stock-профили, ads не трогает', async () => {
    const { logged, companyId, profileId, priceProfileId, sourceId } = await readyProfile();
    const adsEnabled = await enable(logged, profileId, 1);
    const adsVersion = (adsEnabled.json() as { version: number }).version;
    const adsGenerated = await generate(logged, profileId, adsVersion);
    const adsGeneration = (adsGenerated.json() as { id: string }).id;
    expect((await activate(logged, profileId, adsGeneration)).statusCode).toBe(200);
    const adsActiveBefore = (
      await ctx.db.select().from(avitoExportProfiles).where(eq(avitoExportProfiles.id, profileId))
    )[0]?.activeGenerationId;
    expect(adsActiveBefore).not.toBeNull();

    const stockResponse = await createProfile(logged, {
      requestId: randomUUID(),
      name: `Stock daily ${randomUUID().slice(0, 8)}`,
      format: 'stock',
      baseProfileId: profileId,
      definition: definition({ sourceIds: [sourceId], priceProfileId }),
    });
    const stock = stockResponse.json() as { id: string };
    await enable(logged, stock.id, 1);

    await enqueueJob(ctx.db, {
      kind: JOB_KIND_AVITO_REFRESH,
      companyId,
      payload: { reason: 'daily_stock', format: 'stock' },
      idempotencyKey: `avito.refresh:daily:stock:test:${randomUUID()}`,
      maxAttempts: 1,
    });
    const job = await claimJob(ctx.db, { workerId: 'avito-daily-test' });
    if (job === undefined) throw new Error('job not claimed');
    const handler = createDefaultJobHandlers().get(JOB_KIND_AVITO_REFRESH);
    if (handler === undefined) throw new Error('handler missing');
    await handler({ db: ctx.db, job, logger: () => {}, workerId: 'avito-daily-test', now: new Date() });

    const stockProfile = (
      await ctx.db.select().from(avitoExportProfiles).where(eq(avitoExportProfiles.id, stock.id))
    )[0];
    const adsProfile = (
      await ctx.db.select().from(avitoExportProfiles).where(eq(avitoExportProfiles.id, profileId))
    )[0];
    expect(stockProfile?.activeGenerationId).not.toBeNull();
    expect(adsProfile?.activeGenerationId).toBe(adsActiveBefore);
  });


  it('генерация старше повторной активации версии не считается свежей', async () => {
    const { logged, companyId, profileId, sourceId } = await readyProfile();
    await enable(logged, profileId, 1);
    const versionId = (
      await ctx.db
        .select()
        .from(supplierPriceSources)
        .where(eq(supplierPriceSources.id, sourceId))
    )[0]?.activeVersionId;
    if (versionId === null || versionId === undefined) throw new Error('active version missing');

    await runRefreshJob(companyId, sourceId, versionId);
    const firstProfile = (
      await ctx.db.select().from(avitoExportProfiles).where(eq(avitoExportProfiles.id, profileId))
    )[0];
    const firstGenerationId = firstProfile?.activeGenerationId;
    expect(firstGenerationId).not.toBeNull();

    // Имитируем ручную повторную активацию той же версии после генерации:
    // snapshot совпадает, но activatedAt новее completedAt генерации.
    await ctx.db
      .update(priceImportVersions)
      .set({ activatedAt: new Date(Date.now() + 60 * 60 * 1_000) })
      .where(eq(priceImportVersions.id, versionId));

    await enqueueJob(ctx.db, {
      kind: JOB_KIND_AVITO_REFRESH,
      companyId,
      payload: { sourceId, versionId, reason: 'manual_reactivation_test' },
      idempotencyKey: `avito.refresh:${companyId}:${sourceId}:${versionId}:stale:${randomUUID()}`,
      maxAttempts: 1,
    });
    const job = await claimJob(ctx.db, { workerId: 'avito-stale-test' });
    if (job === undefined) throw new Error('job not claimed');
    const handler = createDefaultJobHandlers().get(JOB_KIND_AVITO_REFRESH);
    if (handler === undefined) throw new Error('handler missing');
    await handler({ db: ctx.db, job, logger: () => {}, workerId: 'avito-stale-test', now: new Date() });

    const afterProfile = (
      await ctx.db.select().from(avitoExportProfiles).where(eq(avitoExportProfiles.id, profileId))
    )[0];
    expect(afterProfile?.activeGenerationId).not.toBeNull();
    expect(afterProfile?.activeGenerationId).not.toBe(firstGenerationId);
    expect(
      await ctx.db
        .select()
        .from(avitoGenerations)
        .where(eq(avitoGenerations.profileId, profileId)),
    ).toHaveLength(2);
  });

  it('guards не пустые: кандидат создаётся, но не активируется', async () => {
    const { logged, companyId, profileId, sourceId, priceProfileId } = await readyProfile();
    await enable(logged, profileId, 1);
    const invalid = await createProfile(logged, {
      requestId: randomUUID(),
      name: `Guarded ${randomUUID().slice(0, 8)}`,
      format: 'ads',
      definition: definition({ sourceIds: [sourceId], priceProfileId, category: '' }),
    });
    const guarded = invalid.json() as { id: string };
    await enable(logged, guarded.id, 1);

    const sourceRows = await ctx.db
      .select()
      .from(supplierPriceSources)
      .where(eq(supplierPriceSources.id, sourceId))
      .limit(1);
    const versionId = sourceRows[0]?.activeVersionId ?? '';
    await runRefreshJob(companyId, sourceId, versionId);

    const guardedProfile = (
      await ctx.db.select().from(avitoExportProfiles).where(eq(avitoExportProfiles.id, guarded.id))
    )[0];
    expect(guardedProfile?.activeGenerationId).toBeNull();
    const rows = await ctx.db
      .select()
      .from(avitoGenerations)
      .where(eq(avitoGenerations.profileId, guarded.id));
    expect(rows.some((row) => row.status === 'candidate' && row.guards.length > 0)).toBe(true);
  });
});

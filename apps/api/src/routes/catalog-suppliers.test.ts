import { asc, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { auditLog, supplierConnections, supplierRoutes } from '@autopartsdemo/db';

import { createFakeRegistry } from '../test/fakes.js';
import {
  createStaffUser,
  createTestApp,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
} from '../test/helpers.js';

const ALL_SUPPLIER_IDS = [
  'rossko',
  'voskhod',
  'unicon',
  'forum',
  'atrust',
  'tiss',
  'megaros',
  'armtek',
  'partkom',
  'partkom_alt',
];

describe('GET/PATCH /api/v1/catalog/suppliers', () => {
  const ctx = useTestApp();

  it('owner получает ровно 10 источников без секретов; без ключей — blocked_external', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/suppliers',
      cookies: owner.cookies,
    });
    const body = response.json() as {
      items: Array<{ id: string; title: string; status: string; enabled: boolean; settings: unknown }>;
    };

    expect(response.statusCode).toBe(200);
    expect(body.items.map((item) => item.id)).toEqual(ALL_SUPPLIER_IDS);
    expect(body.items.every((item) => item.enabled)).toBe(true);
    expect(body.items.every((item) => item.settings !== null)).toBe(true);
    // Реальный реестр без ключей не притворяется готовым.
    expect(body.items.every((item) => item.status === 'blocked_external')).toBe(true);
    expect(body.items.some((item) => item.title.length > 0)).toBe(true);
  });

  it('PATCH сохраняет allowlist settings, пишет аудит; GET отражает и санитизирует', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const patch = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/catalog/suppliers/rossko',
      payload: {
        enabled: false,
        settings: { endpoint: 'https://api.rossko.example', account: 'ACC-1', note: 'тестовый', priority: 5 },
      },
      cookies: security.cookies,
      headers: security.headers,
    });
    const body = patch.json() as { item: { enabled: boolean; settings: Record<string, unknown> } };

    expect(patch.statusCode).toBe(200);
    expect(body.item.enabled).toBe(false);
    expect(body.item.settings).toEqual({
      endpoint: 'https://api.rossko.example',
      account: 'ACC-1',
      note: 'тестовый',
      priority: 5,
    });

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/suppliers',
      cookies: owner.cookies,
    });
    const items = (list.json() as { items: Array<{ id: string; enabled: boolean; settings: unknown }> }).items;
    expect(items.find((item) => item.id === 'rossko')?.enabled).toBe(false);
    expect(items.find((item) => item.id === 'voskhod')?.enabled).toBe(true);

    const stored = await ctx.db.select().from(supplierConnections);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.supplierId).toBe('rossko');

    const actions = (await ctx.db.select({ action: auditLog.action }).from(auditLog)).map(
      (row) => row.action,
    );
    expect(actions).toContain('catalog.supplier_updated');
  });

  it('секреты и неизвестные ключи в settings запрещены (400), неизвестный поставщик 404', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    for (const settings of [
      { apiKey: 'super-secret' },
      { token: 'x' },
      { deliveryId: 'D1' },
      { endpoint: 'not-a-url' },
      { priority: 'high' },
    ]) {
      const response = await ctx.app.inject({
        method: 'PATCH',
        url: '/api/v1/catalog/suppliers/rossko',
        payload: { settings },
        cookies: security.cookies,
        headers: security.headers,
      });
      expect(response.statusCode).toBe(400);
      expect((response.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
    }

    const unknown = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/catalog/suppliers/nope',
      payload: { enabled: true },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('статус вычисляется: ready-адаптер при enabled=false → blocked_external', async () => {
    const app = await createTestApp(ctx.db, { suppliers: createFakeRegistry({ rossko: { offers: [] } }) });

    try {
      await setupCompany(app);
      const owner = await login(app);

      const before = await app.inject({
        method: 'GET',
        url: '/api/v1/catalog/suppliers',
        cookies: owner.cookies,
      });
      const beforeItems = (before.json() as { items: Array<{ id: string; status: string }> }).items;
      expect(beforeItems.find((item) => item.id === 'rossko')?.status).toBe('ready');

      const disabled = await app.inject({
        method: 'PATCH',
        url: '/api/v1/catalog/suppliers/rossko',
        payload: { enabled: false },
        cookies: owner.cookies,
        headers: requestSecurity(owner.cookies).headers,
      });
      expect(disabled.statusCode).toBe(200);
      expect((disabled.json() as { item: { status: string } }).item.status).toBe('blocked_external');

      const after = await app.inject({
        method: 'GET',
        url: '/api/v1/catalog/suppliers',
        cookies: owner.cookies,
      });
      const afterItems = (after.json() as { items: Array<{ id: string; status: string; enabled: boolean }> }).items;
      expect(afterItems.find((item) => item.id === 'rossko')?.status).toBe('blocked_external');
      expect(afterItems.find((item) => item.id === 'rossko')?.enabled).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('RBAC: manager читает, но не пишет; accountant не читает', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    await createStaffUser(ctx.db, company.id, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    await createStaffUser(ctx.db, company.id, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');

    const managerRead = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/suppliers',
      cookies: manager.cookies,
    });
    expect(managerRead.statusCode).toBe(200);

    const managerWrite = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/catalog/suppliers/rossko',
      payload: { enabled: false },
      cookies: manager.cookies,
      headers: requestSecurity(manager.cookies).headers,
    });
    expect(managerWrite.statusCode).toBe(403);

    const accountantRead = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/suppliers',
      cookies: accountant.cookies,
    });
    expect(accountantRead.statusCode).toBe(403);
  });
});

describe('маршруты поставщиков', () => {
  const ctx = useTestApp();

  it('CRUD маршрута: 201 → список → PATCH → DELETE; аудит', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/suppliers/rossko/routes',
      payload: {
        name: 'Склад Москва',
        deliveryDaysMin: 1,
        deliveryDaysMax: 3,
        cutoffTime: '18:00',
        priority: 10,
      },
      cookies: security.cookies,
      headers: security.headers,
    });
    const route = (created.json() as { route: { id: string; name: string; cutoffTime: string | null } }).route;

    expect(created.statusCode).toBe(201);
    expect(route.name).toBe('Склад Москва');
    expect(route.cutoffTime).toBe('18:00:00');

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/suppliers/rossko/routes',
      cookies: owner.cookies,
    });
    expect((list.json() as { items: unknown[] }).items).toHaveLength(1);

    const patched = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/catalog/routes/${route.id}`,
      payload: { deliveryDaysMax: 5, active: false },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(patched.statusCode).toBe(200);
    expect((patched.json() as { route: { deliveryDaysMax: number; active: boolean } }).route).toMatchObject({
      deliveryDaysMax: 5,
      active: false,
    });

    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/catalog/routes/${route.id}`,
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(deleted.statusCode).toBe(204);

    const after = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/suppliers/rossko/routes',
      cookies: owner.cookies,
    });
    expect((after.json() as { items: unknown[] }).items).toHaveLength(0);

    const actions = (await ctx.db.select({ action: auditLog.action }).from(auditLog)).map(
      (row) => row.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining([
        'catalog.route_created',
        'catalog.route_updated',
        'catalog.route_deleted',
      ]),
    );

    const remaining = await ctx.db.select().from(supplierRoutes).orderBy(asc(supplierRoutes.createdAt));
    expect(remaining).toHaveLength(0);
  });

  it('валидация: min > max, пустое имя, кривое время → 400', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    for (const payload of [
      { name: 'X', deliveryDaysMin: 5, deliveryDaysMax: 2 },
      { name: '   ', deliveryDaysMin: 1, deliveryDaysMax: 2 },
      { name: 'X', deliveryDaysMin: 1, deliveryDaysMax: 2, cutoffTime: '25:00' },
    ]) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/catalog/suppliers/rossko/routes',
        payload,
        cookies: security.cookies,
        headers: security.headers,
      });
      expect(response.statusCode).toBe(400);
    }

    expect(await ctx.db.select().from(supplierRoutes)).toHaveLength(0);
  });

  it('404: неизвестный поставщик и несуществующий маршрут', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const unknownSupplier = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/suppliers/nope/routes',
      cookies: owner.cookies,
    });
    expect(unknownSupplier.statusCode).toBe(404);

    const missingRoute = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/catalog/routes/00000000-0000-4000-8000-000000000000',
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(missingRoute.statusCode).toBe(404);
  });
});

describe('маршруты поставщика: расширенная модель 10E', () => {
  const ctx = useTestApp();

  async function setupOwner() {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    return { owner, security: requestSecurity(owner.cookies) };
  }

  async function createRoute(
    owner: Awaited<ReturnType<typeof login>>,
    security: ReturnType<typeof requestSecurity>,
    payload: Record<string, unknown>,
    supplierId = 'rossko',
  ) {
    return ctx.app.inject({
      method: 'POST',
      url: `/api/v1/catalog/suppliers/${supplierId}/routes`,
      payload,
      cookies: security.cookies,
      headers: security.headers,
    });
  }

  function security(owner: Awaited<ReturnType<typeof login>>) {
    return requestSecurity(owner.cookies);
  }

  it('создаёт и отдаёт код, склады, фильтры, цвет и режим срока', async () => {
    const { owner, security: sec } = await setupOwner();

    const response = await createRoute(owner, sec, {
      name: 'Примероград, склад',
      code: 'OMS-1',
      priority: 5,
      enabled: true,
      warehouseIds: ['wh-1'],
      filters: {
        brands: { include: ['MANN'], exclude: ['BOSCH'] },
        articles: { include: ['OC47'], exclude: [] },
        purchasePrice: { from: 100, to: 200_000 },
        sourceMinHours: { from: 24, to: 72 },
      },
      color: '#112233',
      delivery: { mode: 'fixed', minHours: 2, maxHours: 30 },
      deliveryDaysMin: 1,
      deliveryDaysMax: 2,
      cutoffTime: '18:00',
    });

    expect(response.statusCode).toBe(201);
    const created = (response.json() as { route: Record<string, unknown> }).route;
    expect(created).toMatchObject({
      supplierId: 'rossko',
      code: 'OMS-1',
      name: 'Примероград, склад',
      enabled: true,
      active: true,
      priority: 5,
      warehouseIds: ['wh-1'],
      color: '#112233',
      delivery: { mode: 'fixed', minHours: 2, maxHours: 30, text: '' },
      deliveryDaysMin: 1,
      deliveryDaysMax: 2,
      version: 1,
      archivedAt: null,
    });
    expect(created.filters).toMatchObject({
      brands: { include: ['MANN'], exclude: ['BOSCH'] },
      purchasePrice: { from: 100, to: 200_000 },
      sourceMinHours: { from: 24, to: 72 },
    });

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/suppliers/rossko/routes',
      cookies: owner.cookies,
    });
    expect((list.json() as { items: Array<Record<string, unknown>> }).items[0]).toMatchObject({
      code: 'OMS-1',
      delivery: { mode: 'fixed' },
    });
  });

  it('версия: устаревшая expectedVersion → 409, актуальная инкрементирует version', async () => {
    const { owner, security: sec } = await setupOwner();
    const created = await createRoute(owner, sec, { name: 'A', deliveryDaysMin: 1, deliveryDaysMax: 2 });
    const route = (created.json() as { route: { id: string; version: number } }).route;

    const conflict = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/catalog/routes/${route.id}`,
      payload: { name: 'B', expectedVersion: 99 },
      cookies: sec.cookies,
      headers: sec.headers,
    });
    expect(conflict.statusCode).toBe(409);

    const updated = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/catalog/routes/${route.id}`,
      payload: { name: 'B', expectedVersion: route.version },
      cookies: sec.cookies,
      headers: sec.headers,
    });
    expect(updated.statusCode).toBe(200);
    expect((updated.json() as { route: { name: string; version: number } }).route).toMatchObject({
      name: 'B',
      version: route.version + 1,
    });
  });

  it('архив и восстановление меняют archivedAt и версию', async () => {
    const { owner, security: sec } = await setupOwner();
    const created = await createRoute(owner, sec, { name: 'Архив', deliveryDaysMin: 0, deliveryDaysMax: 1 });
    const route = (created.json() as { route: { id: string } }).route;

    const archived = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/catalog/routes/${route.id}/archive`,
      payload: { archived: true, expectedVersion: 1 },
      cookies: sec.cookies,
      headers: sec.headers,
    });
    expect(archived.statusCode).toBe(200);
    const archivedRoute = (archived.json() as { route: { archivedAt: string | null; version: number } })
      .route;
    expect(archivedRoute.archivedAt).not.toBeNull();
    expect(archivedRoute.version).toBe(2);

    const restored = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/catalog/routes/${route.id}/archive`,
      payload: { archived: false, expectedVersion: 2 },
      cookies: sec.cookies,
      headers: sec.headers,
    });
    expect(restored.statusCode).toBe(200);
    expect(
      (restored.json() as { route: { archivedAt: string | null; version: number } }).route,
    ).toMatchObject({ archivedAt: null, version: 3 });
  });

  it('копия создаётся выключенной, с новым id и версией 1', async () => {
    const { owner, security: sec } = await setupOwner();
    const created = await createRoute(owner, sec, {
      name: 'Оригинал',
      code: 'SRC',
      color: '#000000',
      delivery: { mode: 'text', text: 'по согласованию' },
      deliveryDaysMin: 0,
      deliveryDaysMax: 0,
    });
    const source = (created.json() as { route: { id: string } }).route;

    const copied = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/catalog/routes/${source.id}/copy`,
      payload: { expectedVersion: 1 },
      cookies: sec.cookies,
      headers: sec.headers,
    });
    expect(copied.statusCode).toBe(201);
    const copy = (copied.json() as { route: Record<string, unknown> }).route;
    expect(copy.id).not.toBe(source.id);
    expect(copy).toMatchObject({
      name: 'Оригинал (копия)',
      code: null,
      color: '#000000',
      enabled: false,
      active: false,
      version: 1,
      archivedAt: null,
    });
    expect((copy.delivery as { mode: string }).mode).toBe('text');
  });

  it('массовый импорт отдаёт отчёт: валидные созданы, невалидные — в failed', async () => {
    const { owner, security: sec } = await setupOwner();

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/suppliers/rossko/routes/bulk',
      payload: {
        items: [
          { name: 'Первый', code: 'B-1', deliveryDaysMin: 0, deliveryDaysMax: 1 },
          { name: 'Второй', code: 'B-2', delivery: { mode: 'fixed', minHours: 1, maxHours: 5 } },
          // Верхняя граница меньше нижней → отчёт должен сохранить ошибку.
          { name: 'Плохой', delivery: { mode: 'fixed', minHours: 10, maxHours: 2 } },
        ],
      },
      cookies: sec.cookies,
      headers: sec.headers,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      created: number;
      failed: Array<{ index: number; error: string }>;
      routes: Array<{ name: string }>;
    };
    expect(body.created).toBe(2);
    expect(body.failed).toHaveLength(1);
    expect(body.failed[0]?.index).toBe(2);
    expect(body.routes.map((item) => item.name)).toEqual(['Первый', 'Второй']);

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/suppliers/rossko/routes',
      cookies: owner.cookies,
    });
    expect((list.json() as { items: unknown[] }).items).toHaveLength(2);
  });

  it('валидация: цвет, код и противоречивый диапазон → 400', async () => {
    const { owner, security: sec } = await setupOwner();

    for (const payload of [
      { name: 'X', color: '#12', deliveryDaysMin: 0, deliveryDaysMax: 1 },
      { name: 'X', code: 'плохой код', deliveryDaysMin: 0, deliveryDaysMax: 1 },
      { name: 'X', delivery: { mode: 'text' }, deliveryDaysMin: 0, deliveryDaysMax: 1 },
      { name: 'X', deliveryDaysMin: 5, deliveryDaysMax: 1 },
      { name: 'X', filters: { purchasePrice: { from: 500, to: 100 } }, deliveryDaysMin: 0, deliveryDaysMax: 1 },
    ]) {
      const response = await createRoute(owner, sec, payload);
      expect(response.statusCode).toBe(400);
    }
  });

  it('RBAC: manager читает маршруты, но не пишет', async () => {
    const { owner, security: sec } = await setupOwner();
    const company = await getCompany(ctx.db);
    const managerPassword = 'ManagerPassword!123';
    await createStaffUser(ctx.db, company.id, {
      email: 'manager-routes@example.test',
      role: 'manager',
      password: managerPassword,
    });
    const manager = await login(ctx.app, 'manager-routes@example.test', managerPassword);
    const managerSecurity = security(manager);

    const read = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/suppliers/rossko/routes',
      cookies: manager.cookies,
    });
    expect(read.statusCode).toBe(200);

    const write = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/suppliers/rossko/routes',
      payload: { name: 'Нельзя', deliveryDaysMin: 0, deliveryDaysMax: 1 },
      cookies: manager.cookies,
      headers: managerSecurity.headers,
    });
    expect(write.statusCode).toBe(403);

    // Не влияет на данные владельца.
    const ownerRoute = await createRoute(owner, sec, { name: 'Владелец', deliveryDaysMin: 0, deliveryDaysMax: 1 });
    expect(ownerRoute.statusCode).toBe(201);
  });
});

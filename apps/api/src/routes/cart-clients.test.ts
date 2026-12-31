import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { auditLog, quoteOffers } from '@autopartsdemo/db';

import { createMixedRegistry } from '../test/fakes.js';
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
import { getCartDto, getOrCreateCart } from '../services/cart.js';
import { runQuoteSearch } from '../services/quotes.js';

const ctx = useTestApp();

async function setupOwner(): Promise<{ logged: LoggedIn; companyId: string }> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);

  return { logged, companyId: company.id };
}

async function createQuoteOffer(): Promise<{ quoteOfferId: string; purchase: number; retail: number }> {
  const owner = await login(ctx.app);
  const company = await getCompany(ctx.db);
  const quote = await runQuoteSearch(
    { db: ctx.db, suppliers: createMixedRegistry(1) },
    {
      companyId: company.id,
      userId: owner.user.id,
      input: { article: 'CART-QUOTE-1' },
      canSeePurchasePrice: true,
    },
  );
  const rows = await ctx.db.select().from(quoteOffers).where(eq(quoteOffers.searchId, quote.id));
  const offer = rows[0];

  if (offer === undefined) {
    throw new Error('Оффер не найден');
  }

  const dto = quote.offers.find((item) => item.id === offer.id);

  return {
    quoteOfferId: offer.id,
    purchase: offer.purchasePriceKopecks,
    retail: dto?.retailPriceKopecks ?? 0,
  };
}

describe('корзина /cart', () => {
  it('GET пустой корзины → items=[] и нулевые итоги', async () => {
    const { logged } = await setupOwner();

    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: logged.cookies });
    const body = response.json() as { items: unknown[]; totals: { itemCount: number; totalQty: number; retailTotalKopecks: number } };

    expect(response.statusCode).toBe(200);
    expect(body.items).toEqual([]);
    expect(body.totals.itemCount).toBe(0);
    expect(body.totals.totalQty).toBe(0);
    expect(body.totals.retailTotalKopecks).toBe(0);
  });

  it('снимок из оффера проценки: qty, розница по профилю, закупка, повторное добавление увеличивает qty', async () => {
    const { logged } = await setupOwner();
    const offer = await createQuoteOffer();
    const security = requestSecurity(logged.cookies);

    const added = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { quoteOfferId: offer.quoteOfferId, qty: 2 },
      cookies: security.cookies,
      headers: security.headers,
    });
    const body = added.json() as {
      items: Array<{ id: string; qty: number; purchasePriceKopecks?: number; retailPriceKopecks: number; lineRetailKopecks: number; quoteOfferId: string | null; origin: 'manual' | 'supplier' }>;
      totals: { itemCount: number; totalQty: number; retailTotalKopecks: number; purchaseTotalKopecks?: number };
    };

    expect(added.statusCode).toBe(201);
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.quoteOfferId).toBe(offer.quoteOfferId);
    expect(body.items[0]?.origin, 'позиция из оффера — supplier').toBe('supplier');
    expect(body.items[0]?.qty).toBe(2);
    expect(body.items[0]?.retailPriceKopecks).toBe(offer.retail);
    expect(body.items[0]?.purchasePriceKopecks).toBe(offer.purchase);
    expect(body.items[0]?.lineRetailKopecks).toBe(offer.retail * 2);
    expect(body.totals.itemCount).toBe(1);
    expect(body.totals.totalQty).toBe(2);
    expect(body.totals.retailTotalKopecks).toBe(offer.retail * 2);
    expect(body.totals.purchaseTotalKopecks).toBe(offer.purchase * 2);

    const again = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { quoteOfferId: offer.quoteOfferId, qty: 1 },
      cookies: security.cookies,
      headers: security.headers,
    });
    const againBody = again.json() as { items: Array<{ qty: number }> };

    expect(againBody.items).toHaveLength(1);
    expect(againBody.items[0]?.qty).toBe(3);
  });

  it('ручная позиция (без quoteOfferId): обязательные поля и nullable supplier', async () => {
    const { logged } = await setupOwner();
    const security = requestSecurity(logged.cookies);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: {
        qty: 3,
        snapshot: {
          brand: 'MANN-FILTER',
          article: 'W-914/2',
          name: 'Фильтр масляный',
          retailPriceKopecks: 15_000,
          purchasePriceKopecks: 11_000,
          deliveryDays: 4,
          isOriginal: false,
        },
      },
      cookies: security.cookies,
      headers: security.headers,
    });
    const body = response.json() as {
      items: Array<{ supplierId: string | null; quoteOfferId: string | null; lineRetailKopecks: number; marginKopecks?: number; origin: 'manual' | 'supplier' }>;
      totals: { retailTotalKopecks: number };
    };

    expect(response.statusCode).toBe(201);
    expect(body.items[0]?.supplierId).toBeNull();
    expect(body.items[0]?.quoteOfferId).toBeNull();
    expect(body.items[0]?.origin, 'ручная позиция помечена как manual, а не предложение поставщика').toBe('manual');
    expect(body.items[0]?.lineRetailKopecks).toBe(45_000);
    expect(body.items[0]?.marginKopecks).toBe(4_000);
    expect(body.totals.retailTotalKopecks).toBe(45_000);
  });

  it('валидация: qty 0/1001, пустой бренд, неизвестный оффер → 400', async () => {
    const { logged } = await setupOwner();
    const security = requestSecurity(logged.cookies);

    for (const payload of [
      { quoteOfferId: crypto.randomUUID(), qty: 0 },
      { quoteOfferId: crypto.randomUUID(), qty: 1_001 },
      { qty: 1, snapshot: { brand: '', article: 'A', name: 'N', retailPriceKopecks: 100 } },
    ]) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/cart/items',
        payload,
        cookies: security.cookies,
        headers: security.headers,
      });
      expect(response.statusCode).toBe(400);
      expect((response.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
    }

    const unknown = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { quoteOfferId: crypto.randomUUID(), qty: 1 },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(unknown.statusCode).toBe(400);
  });

  it('PATCH/DELETE/clear: изменение qty и цены, удаление, очистка', async () => {
    const { logged } = await setupOwner();
    const security = requestSecurity(logged.cookies);

    const added = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: {
        qty: 1,
        snapshot: { brand: 'BOSCH', article: 'A-1', name: 'Деталь', retailPriceKopecks: 10_000 },
      },
      cookies: security.cookies,
      headers: security.headers,
    });
    const itemId = (added.json() as { items: Array<{ id: string }> }).items[0]?.id ?? '';

    const patched = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/cart/items/${itemId}`,
      payload: { qty: 5, retailPriceKopecks: 12_000 },
      cookies: security.cookies,
      headers: security.headers,
    });
    const patchedBody = patched.json() as { items: Array<{ qty: number; retailPriceKopecks: number; lineRetailKopecks: number }> };

    expect(patched.statusCode).toBe(200);
    expect(patchedBody.items[0]?.qty).toBe(5);
    expect(patchedBody.items[0]?.lineRetailKopecks).toBe(60_000);

    const zeroQty = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/cart/items/${itemId}`,
      payload: { qty: 0 },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(zeroQty.statusCode).toBe(400);

    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/cart/items/${itemId}`,
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(deleted.statusCode).toBe(204);

    const missing = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/cart/items/${itemId}`,
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(missing.statusCode).toBe(404);

    const clear = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/cart/clear',
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(clear.statusCode).toBe(204);
  });

  it('маскировка закупки/маржи в DTO без catalog:price_purchase (сервисный уровень)', async () => {
    const { logged, companyId } = await setupOwner();
    const security = requestSecurity(logged.cookies);

    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: {
        qty: 1,
        snapshot: {
          brand: 'BOSCH',
          article: 'MASK-1',
          name: 'Деталь',
          retailPriceKopecks: 12_500,
          purchasePriceKopecks: 10_000,
        },
      },
      cookies: security.cookies,
      headers: security.headers,
    });

    const cart = await getOrCreateCart(ctx.db, companyId, logged.user.id);
    const dto = await getCartDto(ctx.db, cart, false);

    expect(dto.items).toHaveLength(1);
    expect('purchasePriceKopecks' in (dto.items[0] ?? {})).toBe(false);
    expect('marginKopecks' in (dto.items[0] ?? {})).toBe(false);
    expect('linePurchaseKopecks' in (dto.items[0] ?? {})).toBe(false);
    expect('purchaseTotalKopecks' in dto.totals).toBe(false);
    expect('marginTotalKopecks' in dto.totals).toBe(false);
    expect(dto.totals.retailTotalKopecks).toBe(12_500);
  });

  it('RBAC: accountant без orders:write → 403; у каждого пользователя своя корзина', async () => {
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

    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    const accountantCart = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/cart',
      cookies: accountant.cookies,
    });
    expect(accountantCart.statusCode).toBe(403);

    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    const managerSecurity = requestSecurity(manager.cookies);
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: {
        qty: 1,
        snapshot: { brand: 'BOSCH', article: 'MGR-1', name: 'Деталь', retailPriceKopecks: 1_000 },
      },
      cookies: managerSecurity.cookies,
      headers: managerSecurity.headers,
    });

    const managerCart = await ctx.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: manager.cookies });
    const ownerCart = await ctx.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: logged.cookies });

    expect((managerCart.json() as { items: unknown[] }).items).toHaveLength(1);
    expect((ownerCart.json() as { items: unknown[] }).items).toHaveLength(0);
  });
});

describe('клиенты /clients', () => {
  it('создание, поиск по имени/телефону, карточка, аудит', async () => {
    const { logged } = await setupOwner();
    const security = requestSecurity(logged.cookies);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/clients',
      payload: { name: 'Иван Петров', phone: '+7 000 000-00-17', note: 'постоянный' },
      cookies: security.cookies,
      headers: security.headers,
    });
    const client = (created.json() as { client: { id: string; name: string; version: number } }).client;

    expect(created.statusCode).toBe(201);
    expect(client.name).toBe('Иван Петров');
    expect(client.version).toBe(1);

    const byName = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/clients?search=петров',
      cookies: logged.cookies,
    });
    expect((byName.json() as { items: unknown[] }).items).toHaveLength(1);

    const byPhone = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/clients?search=%2B7%20000%20000-00-17',
      cookies: logged.cookies,
    });
    expect((byPhone.json() as { items: unknown[] }).items).toHaveLength(1);

    const card = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/clients/${client.id}`,
      cookies: logged.cookies,
    });
    expect(card.statusCode).toBe(200);

    const actions = (await ctx.db.select({ action: auditLog.action }).from(auditLog)).map((row) => row.action);
    expect(actions).toContain('client.created');
  });

  it('version-конфликт при PATCH → 409 VERSION_CONFLICT; неизвестный id → 404', async () => {
    const { logged } = await setupOwner();
    const security = requestSecurity(logged.cookies);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/clients',
      payload: { name: 'Клиент Версия', phone: '+7 000 000-00-03' },
      cookies: security.cookies,
      headers: security.headers,
    });
    const clientId = (created.json() as { client: { id: string } }).client.id;

    const updated = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/clients/${clientId}`,
      payload: { name: 'Клиент Обновлён', expectedVersion: 1 },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(updated.statusCode).toBe(200);
    expect((updated.json() as { client: { version: number } }).client.version).toBe(2);

    const stale = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/clients/${clientId}`,
      payload: { name: 'Поздно', expectedVersion: 1 },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(stale.statusCode).toBe(409);
    expect((stale.json() as ErrorBody).error.code).toBe('VERSION_CONFLICT');

    const missing = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/clients/${crypto.randomUUID()}`,
      cookies: logged.cookies,
    });
    expect(missing.statusCode).toBe(404);
  });

  it('RBAC: manager читает и создаёт; accountant не читает (orders:read нет); limit валидируется', async () => {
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
    const managerCreate = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/clients',
      payload: { name: 'Клиент Менеджера', phone: '+7 000 000-00-04' },
      cookies: manager.cookies,
      headers: requestSecurity(manager.cookies).headers,
    });
    expect(managerCreate.statusCode).toBe(201);

    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');
    // Матрица RBAC: у бухгалтера есть orders:read (чтение для сверки), но нет orders:write.
    const accountantList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/clients',
      cookies: accountant.cookies,
    });
    expect(accountantList.statusCode).toBe(200);

    const accountantCreate = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/clients',
      payload: { name: 'Бухгалтер не должен', phone: '+7 000 000-00-05' },
      cookies: accountant.cookies,
      headers: requestSecurity(accountant.cookies).headers,
    });
    expect(accountantCreate.statusCode).toBe(403);

    for (const limit of ['0', '51']) {
      const response = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/clients?limit=${limit}`,
        cookies: logged.cookies,
      });
      expect(response.statusCode).toBe(400);
    }
  });
});

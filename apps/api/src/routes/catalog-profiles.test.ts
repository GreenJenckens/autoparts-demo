import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { auditLog, priceProfileHistory, priceProfiles, quoteSearches } from '@autopartsdemo/db';

import {
  createStaffUser,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
} from '../test/helpers.js';
import { ensureDefaultProfile } from '../services/catalog-settings.js';

describe('GET /api/v1/catalog/price-profiles', () => {
  const ctx = useTestApp();

  it('owner видит профили; default первым', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const empty = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/price-profiles',
      cookies: owner.cookies,
    });
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ items: [] });

    const security = requestSecurity(owner.cookies);
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/price-profiles',
      payload: { name: 'Базовая', markupBp: 2_500, fixedKopecks: 0, rounding: 'up_1', isDefault: true },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(created.statusCode).toBe(201);

    const second = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/price-profiles',
      payload: { name: 'Опт', markupBp: 1_500, fixedKopecks: 0, rounding: 'none' },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(second.statusCode).toBe(201);

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/price-profiles',
      cookies: owner.cookies,
    });
    const body = list.json() as { items: Array<{ name: string; isDefault: boolean }> };

    expect(body.items).toHaveLength(2);
    expect(body.items[0]?.name).toBe('Базовая');
    expect(body.items[0]?.isDefault).toBe(true);
    expect(body.items[1]?.isDefault).toBe(false);
  });

  it('создание пишет историю (before=null, after=snapshot) и аудит', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/price-profiles',
      payload: { name: 'Розница', markupBp: 3_000, fixedKopecks: 500, rounding: 'up_10', isDefault: true },
      cookies: security.cookies,
      headers: security.headers,
    });
    const body = response.json() as { profile: { id: string; markupBp: number; fixedKopecks: number; rounding: string } };

    expect(response.statusCode).toBe(201);
    expect(body.profile.markupBp).toBe(3_000);
    expect(body.profile.fixedKopecks).toBe(500);
    expect(body.profile.rounding).toBe('up_10');

    const history = await ctx.db.select().from(priceProfileHistory);
    expect(history).toHaveLength(1);
    expect(history[0]?.before).toBeNull();
    expect(history[0]?.after).toMatchObject({ markupBp: 3_000, rounding: 'up_10' });

    const actions = await ctx.db.select({ action: auditLog.action }).from(auditLog);
    expect(actions.map((row) => row.action)).toContain('catalog.profile_created');
  });

  it('isDefault=true снимает флаг с другого профиля (ровно один default)', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const first = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/price-profiles',
      payload: { name: 'Первый', markupBp: 2_000, fixedKopecks: 0, rounding: 'none', isDefault: true },
      cookies: security.cookies,
      headers: security.headers,
    });
    const firstId = (first.json() as { profile: { id: string } }).profile.id;

    const second = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/price-profiles',
      payload: { name: 'Второй', markupBp: 2_500, fixedKopecks: 0, rounding: 'up_1', isDefault: true },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(second.statusCode).toBe(201);

    const rows = await ctx.db.select().from(priceProfiles);
    expect(rows.filter((row) => row.isDefault)).toHaveLength(1);
    expect(rows.find((row) => row.id === firstId)?.isDefault).toBe(false);
  });

  it('PATCH обновляет профиль, увеличивает version, пишет историю before/after и аудит', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/price-profiles',
      payload: { name: 'Черновик', markupBp: 1_000, fixedKopecks: 0, rounding: 'none', isDefault: true },
      cookies: security.cookies,
      headers: security.headers,
    });
    const createdProfile = (
      created.json() as { profile: { id: string; version: number } }
    ).profile;
    expect(createdProfile.version).toBe(1);

    const updated = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/catalog/price-profiles/${createdProfile.id}`,
      payload: { markupBp: 3_500, rounding: 'up_100' },
      cookies: security.cookies,
      headers: security.headers,
    });
    const body = updated.json() as {
      profile: { name: string; markupBp: number; rounding: string; version: number };
    };

    expect(updated.statusCode).toBe(200);
    expect(body.profile.name).toBe('Черновик');
    expect(body.profile.markupBp).toBe(3_500);
    expect(body.profile.rounding).toBe('up_100');
    expect(body.profile.version).toBe(2);

    const history = await ctx.db.select().from(priceProfileHistory);
    expect(history).toHaveLength(2);
    expect(history[1]?.before).toMatchObject({ markupBp: 1_000, version: 1 });
    expect(history[1]?.after).toMatchObject({ markupBp: 3_500, rounding: 'up_100', version: 2 });
    expect(await ctx.db.select({ action: auditLog.action }).from(auditLog)).toEqual(
      expect.arrayContaining([{ action: 'catalog.profile_updated' }]),
    );
  });

  it('expectedVersion: устаревшая версия → 409, актуальная → 200', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/price-profiles',
      payload: { name: 'Версионный', markupBp: 1_000, fixedKopecks: 0, rounding: 'none', isDefault: true },
      cookies: security.cookies,
      headers: security.headers,
    });
    const profileId = (created.json() as { profile: { id: string } }).profile.id;

    const stale = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/catalog/price-profiles/${profileId}`,
      payload: { markupBp: 2_000, expectedVersion: 5 },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(stale.statusCode).toBe(409);
    expect((stale.json() as ErrorBody).error.code).toBe('CONFLICT');

    const fresh = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/catalog/price-profiles/${profileId}`,
      payload: { markupBp: 2_000, expectedVersion: 1 },
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(fresh.statusCode).toBe(200);
    expect((fresh.json() as { profile: { version: number } }).profile.version).toBe(2);
  });

  it('preview считает цену и ничего не пишет в БД', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/price-profiles/preview',
      payload: { purchasePriceKopecks: 10_000, markupBp: 2_500, fixedKopecks: 0, rounding: 'none' },
      cookies: owner.cookies,
      headers: requestSecurity(owner.cookies).headers,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      retailPriceKopecks: 12_500,
      marginKopecks: 2_500,
      // Контракт: marginPercentBp = halfUp(margin * 10000 / purchase).
      marginPercentBp: 2_500,
    });
    expect(await ctx.db.select().from(priceProfiles)).toHaveLength(0);
    expect(await ctx.db.select().from(priceProfileHistory)).toHaveLength(0);
  });

  it('default удалять нельзя (409); обычный профиль — soft-delete 204 (active=false)', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    const defaultResponse = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/price-profiles',
      payload: { name: 'Default', markupBp: 2_500, fixedKopecks: 0, rounding: 'up_1', isDefault: true },
      cookies: security.cookies,
      headers: security.headers,
    });
    const defaultId = (defaultResponse.json() as { profile: { id: string } }).profile.id;

    const nonDefault = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/price-profiles',
      payload: { name: 'Временный', markupBp: 0, fixedKopecks: 0, rounding: 'none' },
      cookies: security.cookies,
      headers: security.headers,
    });
    const nonDefaultId = (nonDefault.json() as { profile: { id: string } }).profile.id;

    const deleteDefault = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/catalog/price-profiles/${defaultId}`,
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(deleteDefault.statusCode).toBe(409);
    expect((deleteDefault.json() as ErrorBody).error.code).toBe('CONFLICT');

    const deleteOther = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/catalog/price-profiles/${nonDefaultId}`,
      cookies: security.cookies,
      headers: security.headers,
    });
    expect(deleteOther.statusCode).toBe(204);

    // Soft-delete: строка остаётся, active=false; исторические поиски сохранят profile_id.
    const rows = await ctx.db.select().from(priceProfiles);
    expect(rows).toHaveLength(2);
    const archived = rows.find((row) => row.id === nonDefaultId);
    expect(archived?.active).toBe(false);
    expect(archived?.version).toBe(2);

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/price-profiles',
      cookies: owner.cookies,
    });
    const items = (list.json() as { items: Array<{ id: string; active: boolean }> }).items;
    expect(items.find((item) => item.id === nonDefaultId)?.active).toBe(false);

    expect(await ctx.db.select({ action: auditLog.action }).from(auditLog)).toEqual(
      expect.arrayContaining([{ action: 'catalog.profile_deleted' }]),
    );
  });

  it('валидация: плохое округление, наценка ниже -10000, отрицательная надбавка, пустое имя → 400', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);
    const security = requestSecurity(owner.cookies);

    for (const payload of [
      { name: 'X', markupBp: 1_000, fixedKopecks: 0, rounding: 'up_5' },
      { name: 'X', markupBp: -10_001, fixedKopecks: 0, rounding: 'none' },
      { name: 'X', markupBp: 1_000, fixedKopecks: -1, rounding: 'none' },
      { name: '   ', markupBp: 1_000, fixedKopecks: 0, rounding: 'none' },
      { name: 'X', markupBp: '1000', fixedKopecks: 0, rounding: 'none' },
    ]) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/catalog/price-profiles',
        payload,
        cookies: security.cookies,
        headers: security.headers,
      });

      expect(response.statusCode).toBe(400);
      expect((response.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('preview вне границ (переполнение) → 400 VALIDATION_ERROR, не 500', async () => {
    await setupCompany(ctx.app);
    const owner = await login(ctx.app);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/price-profiles/preview',
      payload: {
        purchasePriceKopecks: 1_000_000_000_000,
        markupBp: 1_000_000,
        fixedKopecks: 0,
        rounding: 'none',
      },
      cookies: owner.cookies,
      headers: requestSecurity(owner.cookies).headers,
    });

    expect(response.statusCode).toBe(400);
    expect((response.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');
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
      url: '/api/v1/catalog/price-profiles',
      cookies: manager.cookies,
    });
    expect(managerRead.statusCode).toBe(200);

    const managerWrite = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/catalog/price-profiles',
      payload: { name: 'X', markupBp: 1_000, fixedKopecks: 0, rounding: 'none' },
      cookies: manager.cookies,
      headers: requestSecurity(manager.cookies).headers,
    });
    expect(managerWrite.statusCode).toBe(403);
    expect((managerWrite.json() as ErrorBody).error.code).toBe('FORBIDDEN');

    const accountantRead = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/price-profiles',
      cookies: accountant.cookies,
    });
    expect(accountantRead.statusCode).toBe(403);
  });

  it('ensureDefaultProfile создаёт «Базовую» с наценкой 14% (1400 bp), fixed 0, rounding none; повтор идемпотентен', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);

    const created = await ensureDefaultProfile(ctx.db, company.id);
    expect(created).toMatchObject({
      companyId: company.id,
      name: 'Базовая',
      markupBp: 1_400,
      fixedKopecks: 0,
      rounding: 'none',
      isDefault: true,
      active: true,
      version: 1,
    });

    const again = await ensureDefaultProfile(ctx.db, company.id);
    expect(again.id).toBe(created.id);
    expect(again.markupBp).toBe(1_400);
    expect(await ctx.db.select().from(priceProfiles)).toHaveLength(1);
  });
});

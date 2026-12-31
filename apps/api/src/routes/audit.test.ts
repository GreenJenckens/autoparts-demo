import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { auditLog } from '@autopartsdemo/db';

import {
  createStaffUser,
  getCompany,
  login,
  setupCompany,
  useTestApp,
  type ErrorBody,
} from '../test/helpers.js';
import { seedAuditEntry } from '../test/fixtures.js';

const MANAGER_EMAIL = 'audit.manager@example.test';
const MANAGER_PASSWORD = 'ManagerPassword!123';
const ACCOUNTANT_EMAIL = 'audit.accountant@example.test';
const ACCOUNTANT_PASSWORD = 'AccountantPassword!123';

interface AuditItemBody {
  id: string;
  createdAt: string;
  action: string;
  entity: string;
  entityId: string | null;
  actor: { id: string; name: string; email: string } | null;
  metadata: Record<string, unknown>;
}

interface AuditPageBody {
  items: AuditItemBody[];
  nextCursor: string | null;
}

describe('GET /api/v1/audit', () => {
  const ctx = useTestApp();

  it('owner видит журнал; чтение не создаёт записей аудита', async () => {
    const owner = await setupCompany(ctx.app);
    const logged = await login(ctx.app);

    const countRows = async (): Promise<number> => {
      const rows = await ctx.db.select({ count: sql<number>`count(*)::int` }).from(auditLog);

      return rows[0]?.count ?? 0;
    };

    // setup.company_created + auth.login = 2 записи.
    const before = await countRows();
    expect(before).toBe(2);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/audit',
      cookies: logged.cookies,
    });
    const body = response.json() as AuditPageBody;

    expect(response.statusCode).toBe(200);
    expect(body.items).toHaveLength(2);
    expect(body.items[0]?.action).toBe('auth.login');
    expect(body.items[0]?.actor?.id).toBe(owner.id);
    expect(body.items[0]?.actor?.email).toBe('owner@example.test');
    expect(body.items.every((item) => typeof item.createdAt === 'string')).toBe(true);
    expect(body.items.every((item) => typeof item.metadata === 'object')).toBe(true);

    // Чтение журнала не создаёт новых записей аудита (append-only, только чтение).
    const after = await countRows();
    expect(after).toBe(before);

    const second = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/audit',
      cookies: logged.cookies,
    });
    expect(second.statusCode).toBe(200);
    expect(await countRows()).toBe(before);
  });

  it('manager и accountant без audit:read → 403 FORBIDDEN + аудит authz.denied; без сессии 401', async () => {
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
      const response = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/audit',
        cookies: logged.cookies,
      });

      expect(response.statusCode).toBe(403);
      expect((response.json() as ErrorBody).error.code).toBe('FORBIDDEN');
    }

    const denied = await ctx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(auditLog)
      .where(sql`${auditLog.action} = 'authz.denied'`);
    expect(denied[0]?.count).toBe(2);

    const anonymous = await ctx.app.inject({ method: 'GET', url: '/api/v1/audit' });
    expect(anonymous.statusCode).toBe(401);
  });

  it('фильтры action/entity/entityId/actorUserId/from/to работают', async () => {
    const owner = await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const manager = await createStaffUser(ctx.db, company.id, {
      email: MANAGER_EMAIL,
      role: 'manager',
      password: MANAGER_PASSWORD,
    });
    const logged = await login(ctx.app);
    const base = new Date('2026-11-01T10:00:00+06:00').getTime();

    const alphaOwner = await seedAuditEntry(ctx.db, {
      companyId: company.id,
      actorUserId: owner.id,
      action: 'test.alpha',
      entity: 'company',
      entityId: company.id,
      metadata: { marker: 1 },
      createdAt: new Date(base),
    });
    const betaManager = await seedAuditEntry(ctx.db, {
      companyId: company.id,
      actorUserId: manager.id,
      action: 'test.beta',
      entity: 'user',
      entityId: manager.id,
      metadata: { marker: 2 },
      createdAt: new Date(base + 60_000),
    });
    const alphaSystem = await seedAuditEntry(ctx.db, {
      companyId: company.id,
      actorUserId: null,
      action: 'test.alpha',
      entity: 'user',
      entityId: 'external-entity-id',
      metadata: { marker: 3 },
      createdAt: new Date(base + 120_000),
    });

    const get = async (query: string): Promise<AuditPageBody> => {
      const response = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/audit?${query}`,
        cookies: logged.cookies,
      });

      expect(response.statusCode).toBe(200);

      return response.json() as AuditPageBody;
    };

    const byAction = await get('action=test.alpha');
    expect(byAction.items.map((item) => item.id)).toEqual([alphaSystem, alphaOwner]);
    expect(byAction.items[1]?.actor?.id).toBe(owner.id);
    expect(byAction.items[0]?.actor).toBeNull();

    const byEntity = await get('entity=user');
    expect(byEntity.items.map((item) => item.id).sort()).toEqual([betaManager, alphaSystem].sort());

    const byEntityId = await get(`entityId=${manager.id}`);
    expect(byEntityId.items.map((item) => item.id)).toEqual([betaManager]);

    const byActor = await get(`actorUserId=${manager.id}`);
    expect(byActor.items.map((item) => item.id)).toEqual([betaManager]);

    const byDay = await get('from=2026-11-01&to=2026-11-01');
    expect(byDay.items.map((item) => item.id).sort()).toEqual(
      [alphaOwner, betaManager, alphaSystem].sort(),
    );

    const outside = await get('action=test.alpha&from=2026-11-02');
    expect(outside.items).toHaveLength(0);
    expect(outside.nextCursor).toBeNull();

    const combined = await get('action=test.alpha&entity=user');
    expect(combined.items.map((item) => item.id)).toEqual([alphaSystem]);
  });

  it('курсор листает без дублей и потерь; некорректный курсор/лимит → 400', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const logged = await login(ctx.app);
    const base = new Date('2026-11-02T09:00:00+06:00').getTime();
    const seeded: string[] = [];

    for (let index = 0; index < 5; index += 1) {
      seeded.push(
        await seedAuditEntry(ctx.db, {
          companyId: company.id,
          actorUserId: null,
          action: 'test.page',
          entity: 'page',
          entityId: `page-${index}`,
          createdAt: new Date(base + index * 60_000),
        }),
      );
    }

    const fetchPage = async (cursor?: string): Promise<AuditPageBody> => {
      const suffix = cursor === undefined ? '' : `&cursor=${encodeURIComponent(cursor)}`;
      const response = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/audit?action=test.page&limit=2${suffix}`,
        cookies: logged.cookies,
      });

      expect(response.statusCode).toBe(200);

      return response.json() as AuditPageBody;
    };

    const page1 = await fetchPage();
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await fetchPage(page1.nextCursor ?? '');
    expect(page2.items).toHaveLength(2);

    const page3 = await fetchPage(page2.nextCursor ?? '');
    expect(page3.items).toHaveLength(1);
    expect(page3.nextCursor).toBeNull();

    const collected = [...page1.items, ...page2.items, ...page3.items].map((item) => item.id);
    expect(collected).toHaveLength(5);
    expect(new Set(collected).size).toBe(5);
    expect(collected.sort()).toEqual([...seeded].sort());
    // Порядок: createdAt desc, id desc.
    expect(page1.items[0]?.id).toBe(seeded[4]);

    const badCursor = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/audit?cursor=not-a-real-cursor',
      cookies: logged.cookies,
    });
    expect(badCursor.statusCode).toBe(400);
    expect((badCursor.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR');

    for (const limit of ['0', '201', 'abc']) {
      const response = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/audit?limit=${limit}`,
        cookies: logged.cookies,
      });
      expect(response.statusCode, `limit=${limit}`).toBe(400);
    }
  });
});

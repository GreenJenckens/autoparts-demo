/** Заявки на подбор в CRM. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import type { AppDeps } from '../types.js';
import { siteRequests } from '@autopartsdemo/db';
import { and, desc, eq, sql } from 'drizzle-orm';
import { writeAudit } from '../services/audit.js';

const paramsSchema = z.object({ id: z.uuid('Некорректный id заявки') });
const patchSchema = z.object({ status: z.enum(['new', 'in_progress', 'done', 'cancelled']) }).strict();

const querySchema = z.object({
  before: z.uuid().optional(),
  q: z.string().trim().max(160).default(''),
  status: z.enum(['new', 'in_progress', 'done', 'cancelled']).optional(),
});

/** Page and counts share a tenant, literal text filter and one database snapshot. */
export async function listRequestPage(db: ReturnType<typeof requireDb>, companyId: string,
  {before, q, status}: z.infer<typeof querySchema>) {
  const text = sql`translate(lower(concat_ws(' ', ${siteRequests.id}::text, ${siteRequests.name}, ${siteRequests.phone},
    ${siteRequests.email}, ${siteRequests.vehicle}, ${siteRequests.part}, ${siteRequests.comment})), 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯё', 'абвгдеежзийклмнопрстуфхцчшщъыьэюяе')`;
  const digits = sql`regexp_replace(${siteRequests.phone}, '[^0-9]', '', 'g')`;
  // Bound tokens, including % and _, are literal substrings.
  const terms = q.toLowerCase().replace(/ё/g,'е').split(/\s+/u).filter(Boolean).map(token => {
    const literal = sql`strpos(${text}, ${token}) > 0`;
    const number = token.replace(/\D/g, '');
    return number && /^[+\d().-]+$/.test(token)
      ? sql`(${literal} or strpos(${digits}, ${number}) > 0)` : literal;
  });
  const scope = and(eq(siteRequests.companyId, companyId), ...terms);
  // Resolve the cursor in PostgreSQL to preserve sub-millisecond timestamp precision.
  const older = before === undefined ? undefined : sql`(${siteRequests.createdAt}, ${siteRequests.id}) <
    (select anchor.created_at, anchor.id from ${siteRequests} as anchor
     where anchor.id = ${before} and anchor.company_id = ${companyId})`;
  return db.transaction(async tx => {
    const rows = await tx
      .select()
      .from(siteRequests)
      .where(and(scope, status ? eq(siteRequests.status, status) : undefined, older))
      .orderBy(desc(siteRequests.createdAt), desc(siteRequests.id))
      .limit(101);
    const groups = await tx.select({ status: siteRequests.status, n: sql<number>`count(*)::int` })
      .from(siteRequests).where(scope).groupBy(siteRequests.status);
    const counts = { all: 0, new: 0, in_progress: 0, done: 0, cancelled: 0 };
    for (const { status: key, n } of groups) {
      if (key === 'new' || key === 'in_progress' || key === 'done' || key === 'cancelled') counts[key] = n;
      counts.all += n;
    }
    return { items: rows.slice(0, 100), nextCursor: rows.length > 100 ? rows[99]!.id : null, counts };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export async function requestRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/requests', { preHandler: requirePermission(deps, 'orders:read') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const page = await listRequestPage(db, auth.company.id, parseWithSchema(querySchema, request.query));
    return reply.send(page);
  });

  app.patch('/requests/:id', { preHandler: requirePermission(deps, 'orders:write') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(paramsSchema, request.params);
    const input = parseWithSchema(patchSchema, request.body);

    const updated = await db
      .update(siteRequests)
      .set({ status: input.status, updatedAt: new Date() })
      .where(and(eq(siteRequests.id, id), eq(siteRequests.companyId, auth.company.id)))
      .returning();

    if (updated[0] === undefined) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Заявка не найдена' } });
    }

    await writeAudit(db, {
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      action: 'site_request.status_changed',
      entity: 'site_request',
      entityId: id,
      metadata: { status: input.status },
    });

    return reply.send({ item: updated[0] });
  });
}

import { FINANCIAL_ACCOUNTS, FINANCIAL_CATEGORY_KINDS, FINANCIAL_ENTRY_KINDS } from '@autopartsdemo/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { isIsoDate } from '../lib/local-date.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  createCategory,
  createEntry,
  getSummary,
  listCategories,
  listEntries,
  reverseEntry,
  updateCategory,
} from '../services/finance.js';
import type { AppDeps } from '../types.js';

const dateSchema = z.string().refine(isIsoDate, 'Дата должна быть в формате YYYY-MM-DD');

const entriesQuerySchema = z
  .object({
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    kind: z.enum(FINANCIAL_ENTRY_KINDS).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const summaryQuerySchema = z
  .object({
    from: dateSchema.optional(),
    to: dateSchema.optional(),
  })
  .strict();

const createEntrySchema = z
  .object({
    kind: z.enum(['income', 'expense']),
    categoryId: z.uuid('Некорректный идентификатор категории').optional(),
    account: z.enum(FINANCIAL_ACCOUNTS),
    amountKopecks: z
      .number()
      .int('Сумма должна быть целым числом копеек')
      .min(1, 'Сумма должна быть больше нуля'),
    occurredAt: dateSchema.optional(),
    comment: z.string().trim().max(1_000).nullish(),
  })
  .strict();

const reverseSchema = z
  .object({
    reason: z.string().trim().min(1, 'Укажите причину сторно').max(1_000),
  })
  .strict();

const categoryParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор категории'),
});

const createCategorySchema = z
  .object({
    kind: z.enum(FINANCIAL_CATEGORY_KINDS),
    name: z.string().trim().min(1, 'Укажите название категории').max(200),
  })
  .strict();

const updateCategorySchema = z
  .object({
    name: z.string().trim().min(1, 'Укажите название категории').max(200).optional(),
    active: z.boolean().optional(),
  })
  .strict();

export async function financeRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/finance/entries',
    { preHandler: requirePermission(deps, 'finance:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(entriesQuerySchema, request.query);
      const items = await listEntries(db, auth.company.id, {
        from: query.from,
        to: query.to,
        kind: query.kind,
        limit: query.limit,
      });

      return reply.send({ items });
    },
  );

  app.post(
    '/finance/entries',
    { preHandler: requirePermission(deps, 'finance:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(createEntrySchema, request.body);
      const entry = await createEntry(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        kind: input.kind,
        categoryId: input.categoryId,
        account: input.account,
        amountKopecks: input.amountKopecks,
        occurredAt: input.occurredAt,
        comment: input.comment ?? undefined,
      });

      return reply.code(201).send({ entry });
    },
  );

  app.post(
    '/finance/entries/:id/reverse',
    { preHandler: requirePermission(deps, 'finance:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(
        z.object({ id: z.uuid('Некорректный идентификатор записи') }),
        request.params,
      );
      const input = parseWithSchema(reverseSchema, request.body);
      const entry = await reverseEntry(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        entryId: id,
        reason: input.reason,
      });

      return reply.code(201).send({ entry });
    },
  );

  app.get(
    '/finance/categories',
    { preHandler: requirePermission(deps, 'finance:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const items = await listCategories(db, auth.company.id);

      return reply.send({ items });
    },
  );

  app.post(
    '/finance/categories',
    { preHandler: requirePermission(deps, 'finance:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(createCategorySchema, request.body);
      const category = await createCategory(db, {
        companyId: auth.company.id,
        kind: input.kind,
        name: input.name,
      });

      return reply.code(201).send({ category });
    },
  );

  app.patch(
    '/finance/categories/:id',
    { preHandler: requirePermission(deps, 'finance:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(categoryParamsSchema, request.params);
      const input = parseWithSchema(updateCategorySchema, request.body);
      const category = await updateCategory(db, {
        companyId: auth.company.id,
        categoryId: id,
        name: input.name,
        active: input.active,
      });

      return reply.send({ category });
    },
  );

  app.get(
    '/finance/summary',
    { preHandler: requirePermission(deps, 'finance:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(summaryQuerySchema, request.query);
      const summary = await getSummary(db, auth.company.id, { from: query.from, to: query.to });

      return reply.send(summary);
    },
  );
}

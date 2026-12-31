import { ConflictError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import { supplierRoutes } from '@autopartsdemo/db';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { isUniqueViolation, requireDb } from '../lib/db.js';
import { invalidateSupplierRuntime, supplierRegistryFor } from '../lib/supplier-runtime.js';
import {
  computedSupplierStatus,
  mergeSupplierSettings,
  sanitizeSupplierSettings,
  validateSupplierSettings,
} from '../lib/suppliers.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { writeAudit } from '../services/audit.js';
import { hasSecret, listSecretPresence } from '../services/integration-secrets.js';
import {
  listSupplierConnections,
  toSupplierRouteDto,
  upsertSupplierConnection,
  type SupplierItemDto,
  type SupplierRouteDto,
} from '../services/catalog-settings.js';
import {
  buildSupplierRouteWriteValues,
  supplierRouteValuesFromRow,
  SUPPLIER_ROUTE_DELIVERY_MODES,
  type SupplierRouteWriteValues,
} from '../services/supplier-routes.js';
import type { AppDeps } from '../types.js';

const supplierParamsSchema = z.object({
  id: z.string().min(1, 'Укажите поставщика'),
});

const routeParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор маршрута'),
});

const cutoffTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Время отсечки в формате HH:MM');

const supplierPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const routeLiteralListSchema = z.array(z.string().trim().min(1).max(3000)).max(200);
const routeLiteralFilterSchema = z
  .object({
    include: routeLiteralListSchema.optional(),
    exclude: routeLiteralListSchema.optional(),
  })
  .strict();
const routePriceRangeSchema = z
  .object({
    from: z.number().int().min(0).nullable().optional(),
    to: z.number().int().min(0).nullable().optional(),
  })
  .strict();
const routeHoursRangeSchema = z
  .object({
    from: z.number().int().min(0).max(87_600).nullable().optional(),
    to: z.number().int().min(0).max(87_600).nullable().optional(),
  })
  .strict();
const routeFiltersSchema = z
  .object({
    brands: routeLiteralFilterSchema.optional(),
    articles: routeLiteralFilterSchema.optional(),
    description: routeLiteralFilterSchema.optional(),
    purchasePrice: routePriceRangeSchema.optional(),
    sourceMinHours: routeHoursRangeSchema.optional(),
  })
  .strict();
const routeDeliverySchema = z
  .object({
    mode: z.enum(SUPPLIER_ROUTE_DELIVERY_MODES),
    minHours: z.number().int().min(0).max(87_600).nullable().optional(),
    maxHours: z.number().int().min(0).max(87_600).nullable().optional(),
    text: z.string().trim().max(3000).optional(),
  })
  .strict();

const routeCreateSchema = z
  .object({
    name: z.string().trim().min(1, 'Укажите название маршрута').max(200, 'Название слишком длинное'),
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Код: от 1 до 64 букв, цифр, «-» или «_»')
      .nullish(),
    deliveryDaysMin: z.number().int().min(0).max(3650).optional(),
    deliveryDaysMax: z.number().int().min(0).max(3650).optional(),
    cutoffTime: cutoffTimeSchema.nullish(),
    priority: z.number().int().min(-1_000).max(1_000).optional(),
    active: z.boolean().optional(),
    enabled: z.boolean().optional(),
    warehouseIds: z.array(z.string().trim().min(1).max(128)).max(200).optional(),
    filters: routeFiltersSchema.optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'Цвет задаётся в формате #rrggbb')
      .nullish(),
    delivery: routeDeliverySchema.optional(),
  })
  .strict();

const routePatchSchema = routeCreateSchema
  .partial()
  .extend({ expectedVersion: z.number().int().min(1).optional() })
  .strict();

const routeBulkSchema = z
  .object({ items: z.array(routeCreateSchema).min(1).max(100) })
  .strict();

const routeCopySchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Код: от 1 до 64 букв, цифр, «-» или «_»')
      .nullish(),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict();

const routeArchiveSchema = z
  .object({
    archived: z.boolean(),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict();

function routeInsertPayload(
  companyId: string,
  supplierId: string,
  values: SupplierRouteWriteValues,
): typeof supplierRoutes.$inferInsert {
  return { companyId, supplierId, ...values };
}

function assertRouteVersion(row: { readonly version: number }, expectedVersion: number | undefined): void {
  if (expectedVersion !== undefined && expectedVersion !== row.version) {
    throw new ConflictError('Маршрут изменён другим запросом. Обновите список и повторите.');
  }
}

function routeCodeConflict(error: unknown): boolean {
  return isUniqueViolation(error);
}

export async function catalogSuppliersRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/catalog/suppliers',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const registry = await supplierRegistryFor(deps, auth.company.id);
      const connections = await listSupplierConnections(db, auth.company.id);
      const supplierSecrets = await listSecretPresence(db, auth.company.id, 'supplier');

      const items: SupplierItemDto[] = registry.list().map((adapter) => {
        const connection = connections.get(adapter.id);
        const enabled = connection?.enabled ?? true;

        return {
          id: adapter.id,
          title: adapter.title,
          // enabled=false → blocked_external («отключён»); без ключей адаптер тоже blocked.
          status: computedSupplierStatus(enabled, adapter.status()),
          enabled,
          settings: sanitizeSupplierSettings(connection?.settings ?? {}),
          secretConfigured: supplierSecrets.has(adapter.id),
        };
      });

      return reply.send({ items });
    },
  );

  app.patch(
    '/catalog/suppliers/:id',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const registry = await supplierRegistryFor(deps, auth.company.id);
      const { id } = parseWithSchema(supplierParamsSchema, request.params);

      if (!registry.has(id)) {
        throw new NotFoundError('Поставщик не найден');
      }

      const input = parseWithSchema(supplierPatchSchema, request.body);

      const connections = await listSupplierConnections(db, auth.company.id);
      const existing = connections.get(id);

      let settings = existing?.settings === undefined ? undefined : sanitizeSupplierSettings(existing.settings);

      if (input.settings !== undefined) {
        const patch = validateSupplierSettings(input.settings);
        settings = mergeSupplierSettings(settings ?? {}, patch);
      }

      const connection = await upsertSupplierConnection(db, {
        companyId: auth.company.id,
        supplierId: id,
        enabled: input.enabled,
        settings,
      });

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'catalog.supplier_updated',
        entity: 'supplier_connection',
        entityId: id,
        metadata: {
          enabled: connection.enabled,
          settingsKeys: Object.keys(sanitizeSupplierSettings(connection.settings)),
        },
      });

      // Настройки/включение изменились: сбрасываем кэш компании, чтобы
      // следующий запрос (и этот ответ) собрал реестр заново без рестарта.
      invalidateSupplierRuntime(auth.company.id);
      const freshRegistry = await supplierRegistryFor(deps, auth.company.id);

      const adapter = freshRegistry.get(id);
      const item: SupplierItemDto = {
        id: adapter.id,
        title: adapter.title,
        status: computedSupplierStatus(connection.enabled, adapter.status()),
        enabled: connection.enabled,
        settings: sanitizeSupplierSettings(connection.settings),
        secretConfigured: await hasSecret(db, auth.company.id, 'supplier', id),
      };

      return reply.send({ item });
    },
  );

  app.get(
    '/catalog/suppliers/:id/routes',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const registry = await supplierRegistryFor(deps, auth.company.id);
      const { id } = parseWithSchema(supplierParamsSchema, request.params);

      if (!registry.has(id)) {
        throw new NotFoundError('Поставщик не найден');
      }

      const rows = await db
        .select()
        .from(supplierRoutes)
        .where(and(eq(supplierRoutes.companyId, auth.company.id), eq(supplierRoutes.supplierId, id)))
        .orderBy(asc(supplierRoutes.priority), asc(supplierRoutes.createdAt), asc(supplierRoutes.id));

      return reply.send({ items: rows.map(toSupplierRouteDto) });
    },
  );

  app.post(
    '/catalog/suppliers/:id/routes',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const registry = await supplierRegistryFor(deps, auth.company.id);
      const { id } = parseWithSchema(supplierParamsSchema, request.params);

      if (!registry.has(id)) {
        throw new NotFoundError('Поставщик не найден');
      }

      const input = parseWithSchema(routeCreateSchema, request.body);
      const values = buildSupplierRouteWriteValues(input);
      let route;

      try {
        const rows = await db
          .insert(supplierRoutes)
          .values(routeInsertPayload(auth.company.id, id, values))
          .returning();
        route = rows[0];
      } catch (error) {
        if (routeCodeConflict(error)) throw new ConflictError('Код маршрута уже используется этим поставщиком');
        throw error;
      }

      if (route === undefined) {
        throw new ValidationError('Не удалось создать маршрут поставщика');
      }

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'catalog.route_created',
        entity: 'supplier_route',
        entityId: route.id,
        metadata: { supplierId: id, name: route.name, code: route.code, enabled: route.enabled },
      });

      return reply.code(201).send({ route: toSupplierRouteDto(route) });
    },
  );

  app.post(
    '/catalog/suppliers/:id/routes/bulk',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const registry = await supplierRegistryFor(deps, auth.company.id);
      const { id } = parseWithSchema(supplierParamsSchema, request.params);

      if (!registry.has(id)) {
        throw new NotFoundError('Поставщик не найден');
      }

      const { items } = parseWithSchema(routeBulkSchema, request.body);
      const created: SupplierRouteDto[] = [];
      const failed: Array<{ readonly index: number; readonly error: string }> = [];

      for (const [index, item] of items.entries()) {
        try {
          const values = buildSupplierRouteWriteValues(item);
          const rows = await db
            .insert(supplierRoutes)
            .values(routeInsertPayload(auth.company.id, id, values))
            .returning();
          const route = rows[0];
          if (route === undefined) throw new ValidationError('Не удалось создать маршрут');
          created.push(toSupplierRouteDto(route));
        } catch (error) {
          failed.push({
            index,
            error:
              routeCodeConflict(error)
                ? 'Код маршрута уже используется этим поставщиком'
                : error instanceof Error
                  ? error.message
                  : 'Не удалось создать маршрут',
          });
        }
      }

      if (created.length > 0) {
        await writeAudit(db, {
          companyId: auth.company.id,
          actorUserId: auth.user.id,
          action: 'catalog.routes_imported',
          entity: 'supplier_route',
          entityId: id,
          metadata: { supplierId: id, created: created.length, failed: failed.length },
        });
      }

      return reply.send({ created: created.length, failed, routes: created });
    },
  );

  app.patch(
    '/catalog/routes/:id',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(routeParamsSchema, request.params);
      const input = parseWithSchema(routePatchSchema, request.body);

      const existingRows = await db
        .select()
        .from(supplierRoutes)
        .where(and(eq(supplierRoutes.id, id), eq(supplierRoutes.companyId, auth.company.id)))
        .limit(1);
      const existing = existingRows[0];

      if (existing === undefined) {
        throw new NotFoundError('Маршрут не найден');
      }

      assertRouteVersion(existing, input.expectedVersion);
      const values = buildSupplierRouteWriteValues(input, existing);
      let route;

      try {
        const updatedRows = await db
          .update(supplierRoutes)
          .set({ ...values, updatedAt: new Date() })
          .where(and(eq(supplierRoutes.id, id), eq(supplierRoutes.companyId, auth.company.id)))
          .returning();
        route = updatedRows[0];
      } catch (error) {
        if (routeCodeConflict(error)) throw new ConflictError('Код маршрута уже используется этим поставщиком');
        throw error;
      }

      if (route === undefined) {
        throw new NotFoundError('Маршрут не найден');
      }

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'catalog.route_updated',
        entity: 'supplier_route',
        entityId: route.id,
        metadata: { supplierId: route.supplierId, version: route.version },
      });

      return reply.send({ route: toSupplierRouteDto(route) });
    },
  );

  app.post(
    '/catalog/routes/:id/copy',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(routeParamsSchema, request.params);
      const input = parseWithSchema(routeCopySchema, request.body);

      const sourceRows = await db
        .select()
        .from(supplierRoutes)
        .where(and(eq(supplierRoutes.id, id), eq(supplierRoutes.companyId, auth.company.id)))
        .limit(1);
      const source = sourceRows[0];

      if (source === undefined) {
        throw new NotFoundError('Маршрут не найден');
      }

      assertRouteVersion(source, input.expectedVersion);

      const base = supplierRouteValuesFromRow(source);
      const name = (input.name ?? `${source.name} (копия)`).slice(0, 200);
      const values: SupplierRouteWriteValues = {
        ...base,
        name,
        code: input.code === undefined ? null : input.code,
        // Копия создаётся выключенной и без архивной метки.
        enabled: false,
        active: false,
        archivedAt: null,
        version: 1,
      };

      let route;
      try {
        const rows = await db
          .insert(supplierRoutes)
          .values(routeInsertPayload(auth.company.id, source.supplierId, values))
          .returning();
        route = rows[0];
      } catch (error) {
        if (routeCodeConflict(error)) throw new ConflictError('Код маршрута уже используется этим поставщиком');
        throw error;
      }

      if (route === undefined) throw new ValidationError('Не удалось скопировать маршрут');

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'catalog.route_copied',
        entity: 'supplier_route',
        entityId: route.id,
        metadata: { sourceRouteId: source.id, supplierId: source.supplierId },
      });

      return reply.code(201).send({ route: toSupplierRouteDto(route) });
    },
  );

  app.post(
    '/catalog/routes/:id/archive',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(routeParamsSchema, request.params);
      const input = parseWithSchema(routeArchiveSchema, request.body);

      const existingRows = await db
        .select()
        .from(supplierRoutes)
        .where(and(eq(supplierRoutes.id, id), eq(supplierRoutes.companyId, auth.company.id)))
        .limit(1);
      const existing = existingRows[0];

      if (existing === undefined) {
        throw new NotFoundError('Маршрут не найден');
      }

      assertRouteVersion(existing, input.expectedVersion);

      const updatedRows = await db
        .update(supplierRoutes)
        .set({
          archivedAt: input.archived ? new Date() : null,
          version: existing.version + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(supplierRoutes.id, id), eq(supplierRoutes.companyId, auth.company.id)))
        .returning();
      const route = updatedRows[0];

      if (route === undefined) throw new NotFoundError('Маршрут не найден');

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: input.archived ? 'catalog.route_archived' : 'catalog.route_restored',
        entity: 'supplier_route',
        entityId: route.id,
        metadata: { supplierId: route.supplierId, version: route.version },
      });

      return reply.send({ route: toSupplierRouteDto(route) });
    },
  );

  app.delete(
    '/catalog/routes/:id',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(routeParamsSchema, request.params);

      const deleted = await db
        .delete(supplierRoutes)
        .where(and(eq(supplierRoutes.id, id), eq(supplierRoutes.companyId, auth.company.id)))
        .returning({ id: supplierRoutes.id });
      const row = deleted[0];

      if (row === undefined) {
        throw new NotFoundError('Маршрут не найден');
      }

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'catalog.route_deleted',
        entity: 'supplier_route',
        entityId: row.id,
      });

      return reply.code(204).send();
    },
  );
}

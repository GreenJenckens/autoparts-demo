import { ConflictError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import { ROUNDING_MODES, priceProfileHistory, priceProfiles } from '@autopartsdemo/db';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { writeAudit } from '../services/audit.js';
import {
  listPriceProfiles,
  profileSnapshot,
  resolveProfile,
  toPriceProfileDto,
} from '../services/catalog-settings.js';
import { MIN_MARKUP_BP, calculateRetail } from '../services/price.js';
import type { AppDeps } from '../types.js';

const profileParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор профиля'),
});

const markupBpSchema = z
  .number()
  .int('Наценка должна быть целым числом базисных пунктов')
  .min(MIN_MARKUP_BP, 'Наценка не может быть меньше -10000 bp (-100%)');

const fixedKopecksSchema = z
  .number()
  .int('Надбавка должна быть целой суммой копеек')
  .min(0, 'Фиксированная надбавка не может быть отрицательной');

const profileCreateSchema = z
  .object({
    name: z.string().trim().min(1, 'Укажите название профиля').max(200, 'Название слишком длинное'),
    markupBp: markupBpSchema,
    fixedKopecks: fixedKopecksSchema,
    rounding: z.enum(ROUNDING_MODES),
    isDefault: z.boolean().optional(),
  })
  .strict();

const profilePatchSchema = z
  .object({
    name: z.string().trim().min(1, 'Укажите название профиля').max(200).optional(),
    markupBp: markupBpSchema.optional(),
    fixedKopecks: fixedKopecksSchema.optional(),
    rounding: z.enum(ROUNDING_MODES).optional(),
    isDefault: z.boolean().optional(),
    active: z.boolean().optional(),
    /** Оптимистичная блокировка: 409, если профиль уже изменили. */
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict();

const previewSchema = z
  .object({
    purchasePriceKopecks: z
      .number()
      .int('Закупочная цена должна быть целой суммой копеек')
      .min(0, 'Закупочная цена не может быть отрицательной'),
    markupBp: markupBpSchema,
    fixedKopecks: fixedKopecksSchema,
    rounding: z.enum(ROUNDING_MODES),
  })
  .strict();

/** RangeError расчёта (переполнение/выход за границы) — это 400, не 500. */
function calculateOrValidationError(input: Parameters<typeof calculateRetail>[0]): ReturnType<typeof calculateRetail> {
  try {
    return calculateRetail(input);
  } catch (error) {
    if (error instanceof RangeError) {
      throw new ValidationError(error.message);
    }

    throw error;
  }
}

export async function catalogProfilesRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/catalog/price-profiles',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const rows = await listPriceProfiles(db, auth.company.id);

      return reply.send({ items: rows.map(toPriceProfileDto) });
    },
  );

  app.post(
    '/catalog/price-profiles',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(profileCreateSchema, request.body);

      const created = await db.transaction(async (tx) => {
        if (input.isDefault === true) {
          await tx
            .update(priceProfiles)
            .set({ isDefault: false, updatedAt: new Date() })
            .where(
              and(eq(priceProfiles.companyId, auth.company.id), eq(priceProfiles.isDefault, true)),
            );
        }

        const rows = await tx
          .insert(priceProfiles)
          .values({
            companyId: auth.company.id,
            name: input.name,
            markupBp: input.markupBp,
            fixedKopecks: input.fixedKopecks,
            rounding: input.rounding,
            isDefault: input.isDefault ?? false,
          })
          .returning();
        const profile = rows[0];

        if (profile === undefined) {
          throw new ValidationError('Не удалось создать ценовой профиль');
        }

        await tx.insert(priceProfileHistory).values({
          companyId: auth.company.id,
          profileId: profile.id,
          actorUserId: auth.user.id,
          before: null,
          after: profileSnapshot(profile),
        });

        return profile;
      });

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'catalog.profile_created',
        entity: 'price_profile',
        entityId: created.id,
        metadata: {
          name: created.name,
          markupBp: created.markupBp,
          fixedKopecks: created.fixedKopecks,
          rounding: created.rounding,
          isDefault: created.isDefault,
        },
      });

      return reply.code(201).send({ profile: toPriceProfileDto(created) });
    },
  );

  app.post(
    '/catalog/price-profiles/preview',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const input = parseWithSchema(previewSchema, request.body);
      const result = calculateOrValidationError({
        purchasePriceKopecks: input.purchasePriceKopecks,
        markupBp: input.markupBp,
        fixedKopecks: input.fixedKopecks,
        rounding: input.rounding,
      });

      // Preview ничего не пишет в БД — только расчёт.
      return reply.send(result);
    },
  );

  app.patch(
    '/catalog/price-profiles/:id',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(profileParamsSchema, request.params);
      const input = parseWithSchema(profilePatchSchema, request.body);

      const existingRows = await db
        .select()
        .from(priceProfiles)
        .where(and(eq(priceProfiles.id, id), eq(priceProfiles.companyId, auth.company.id)))
        .limit(1);
      const existing = existingRows[0];

      if (existing === undefined) {
        throw new NotFoundError('Ценовой профиль не найден');
      }

      if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
        throw new ConflictError(
          'Профиль изменён другим пользователем: обновите страницу и повторите (expectedVersion не совпал)',
        );
      }

      const updated = await db.transaction(async (tx) => {
        if (input.isDefault === true) {
          // Снимаем флаг с других default-профилей; их версия тоже растёт.
          await tx
            .update(priceProfiles)
            .set({ isDefault: false, version: existing.version + 1, updatedAt: new Date() })
            .where(
              and(
                eq(priceProfiles.companyId, auth.company.id),
                eq(priceProfiles.isDefault, true),
                eq(priceProfiles.id, existing.id),
              ),
            );
          await tx
            .update(priceProfiles)
            .set({ isDefault: false, updatedAt: new Date() })
            .where(and(eq(priceProfiles.companyId, auth.company.id), eq(priceProfiles.isDefault, true)));
        }

        const rows = await tx
          .update(priceProfiles)
          .set({
            name: input.name ?? existing.name,
            markupBp: input.markupBp ?? existing.markupBp,
            fixedKopecks: input.fixedKopecks ?? existing.fixedKopecks,
            rounding: input.rounding ?? existing.rounding,
            isDefault: input.isDefault ?? existing.isDefault,
            active: input.active ?? existing.active,
            version: existing.version + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(priceProfiles.id, id), eq(priceProfiles.companyId, auth.company.id)))
          .returning();
        const profile = rows[0];

        if (profile === undefined) {
          throw new NotFoundError('Ценовой профиль не найден');
        }

        await tx.insert(priceProfileHistory).values({
          companyId: auth.company.id,
          profileId: profile.id,
          actorUserId: auth.user.id,
          before: profileSnapshot(existing),
          after: profileSnapshot(profile),
        });

        return profile;
      });

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'catalog.profile_updated',
        entity: 'price_profile',
        entityId: updated.id,
        metadata: {
          name: updated.name,
          markupBp: updated.markupBp,
          fixedKopecks: updated.fixedKopecks,
          rounding: updated.rounding,
          isDefault: updated.isDefault,
          active: updated.active,
          version: updated.version,
        },
      });

      return reply.send({ profile: toPriceProfileDto(updated) });
    },
  );

  app.delete(
    '/catalog/price-profiles/:id',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(profileParamsSchema, request.params);

      const existing = await resolveProfileForRead(db, auth.company.id, id);

      if (existing === null) {
        throw new NotFoundError('Ценовой профиль не найден');
      }

      if (existing.isDefault) {
        throw new ConflictError('Профиль по умолчанию удалять нельзя: назначьте другой профиль');
      }

      // Soft-delete: исторические поиски сохраняют profile_id.
      const archived = await db
        .update(priceProfiles)
        .set({ active: false, version: existing.version + 1, updatedAt: new Date() })
        .where(and(eq(priceProfiles.id, id), eq(priceProfiles.companyId, auth.company.id)))
        .returning();
      const profile = archived[0];

      if (profile === undefined) {
        throw new NotFoundError('Ценовой профиль не найден');
      }

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'catalog.profile_deleted',
        entity: 'price_profile',
        entityId: id,
        metadata: { name: existing.name, softDeleted: true },
      });

      return reply.code(204).send();
    },
  );
}

/** Профиль для архивации: ищем без фильтра active (soft-delete должен работать и для архивных). */
async function resolveProfileForRead(
  db: ReturnType<typeof requireDb>,
  companyId: string,
  profileId: string,
): Promise<{ id: string; isDefault: boolean; version: number; name: string } | null> {
  const rows = await db
    .select()
    .from(priceProfiles)
    .where(and(eq(priceProfiles.id, profileId), eq(priceProfiles.companyId, companyId)))
    .limit(1);
  const row = rows[0];

  return row === undefined ? null : { id: row.id, isDefault: row.isDefault, version: row.version, name: row.name };
}

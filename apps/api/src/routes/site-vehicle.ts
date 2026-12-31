/** Определение автомобиля по VIN/кузову и гараж покупателя (site API). */
import { AppError } from '@autopartsdemo/core';
import { siteCustomerVehicles } from '@autopartsdemo/db';
import { and, asc, count, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireSiteCustomer, siteCompanyId } from '../plugins/site-auth.js';
import { getSiteManufacturers } from '../services/site-catalog.js';
import {
  VehicleResolveError,
  attachFapiMakes,
  resolveVehicle,
  type VehicleCandidate,
} from '../services/vehicle-resolver.js';
import type { AppDeps } from '../types.js';

const resolveSchema = z
  .object({
    query: z.string().trim().min(4, 'Укажите VIN или номер кузова').max(40, 'Слишком длинный номер'),
  })
  .strict();

const nullableText = (max: number) => z.string().trim().max(max).nullable().optional();
const nullableYear = z.number().int().min(1950).max(2100).nullable().optional();

const garageCandidateSchema = z
  .object({
    kind: z.enum(['vin', 'frame', 'manual']),
    inputHash: z.string().regex(/^[a-f0-9]{64}$/u, 'Некорректный hash автомобиля'),
    inputLabel: z.string().trim().min(1).max(120),
    chassisCode: nullableText(15),
    make: z.string().trim().min(1).max(80),
    model: z.string().trim().min(1).max(120),
    generation: nullableText(80),
    bodyType: nullableText(80),
    yearsFrom: nullableYear,
    yearsTo: nullableYear,
    engine: nullableText(200),
    drive: nullableText(40),
    transmission: nullableText(80),
    confidence: z.enum(['decoded', 'verified', 'probable']).default('probable'),
    sourceUrl: z.string().trim().url().max(500).nullable().optional(),
    fapiMakeId: z.number().int().positive().nullable().optional(),
    fapiModelName: nullableText(200),
    fapiGenerationCode: nullableText(80),
  })
  .strict();

const garageParamsSchema = z.object({ id: z.string().uuid('Некорректный id автомобиля') });

const GARAGE_LIMIT = 10;

function rateLimit(max: number): {
  max: number;
  timeWindow: string;
  keyGenerator: (request: FastifyRequest) => string;
} {
  return {
    max,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.siteCustomer?.id ?? request.ip,
  };
}

function candidateDto(candidate: VehicleCandidate): Record<string, unknown> {
  return {
    id: candidate.id,
    source: candidate.source,
    make: candidate.make,
    model: candidate.model,
    generation: candidate.generation,
    bodyType: candidate.bodyType,
    yearsFrom: candidate.yearsFrom,
    yearsTo: candidate.yearsTo,
    engine: candidate.engine,
    drive: candidate.drive,
    transmission: candidate.transmission,
    confidence: candidate.confidence,
    sourceUrl: candidate.sourceUrl,
    chassisCode: candidate.chassisCode,
    notes: candidate.notes,
    fapiMakeId: candidate.fapiMakeId,
    fapiMakeName: candidate.fapiMakeName,
    fapiModelName: candidate.fapiModelName,
    fapiGenerationCode: candidate.fapiGenerationCode,
    characteristics: candidate.characteristics,
  };
}

function garageDto(row: typeof siteCustomerVehicles.$inferSelect): Record<string, unknown> {
  return {
    id: row.id,
    kind: row.kind,
    inputLabel: row.inputLabel,
    chassisCode: row.chassisCode,
    make: row.make,
    model: row.model,
    generation: row.generation,
    bodyType: row.bodyType,
    yearsFrom: row.yearsFrom,
    yearsTo: row.yearsTo,
    engine: row.engine,
    drive: row.drive,
    transmission: row.transmission,
    confidence: row.confidence,
    sourceUrl: row.sourceUrl,
    fapiMakeId: row.fapiMakeId,
    fapiModelName: row.fapiModelName,
    fapiGenerationCode: row.fapiGenerationCode,
    fapiModelId: row.fapiModelId,
    fapiModificationId: row.fapiModificationId,
    label: row.label,
    isPrimary: row.isPrimary,
    createdAt: row.createdAt.toISOString(),
  };
}

function labelFor(input: { make: string; model: string; generation?: string | null }): string {
  const generation = input.generation?.trim();
  return `${input.make} ${input.model}${generation ? ` (${generation})` : ''}`.slice(0, 200);
}

export async function siteVehicleRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.post(
    '/vehicle/resolve',
    { config: { rateLimit: rateLimit(10) } },
    async (request, reply) => {
      const customer = requireSiteCustomer(request);
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const body = parseWithSchema(resolveSchema, request.body);

      let result: Awaited<ReturnType<typeof resolveVehicle>>;
      try {
        result = await resolveVehicle({
          db,
          companyId,
          query: body.query,
          ...(deps.env.AUTO_DEV_API_KEY === undefined ? {} : { autoDevApiKey: deps.env.AUTO_DEV_API_KEY }),
        });
      } catch (error) {
        if (error instanceof VehicleResolveError) {
          throw new AppError(error.code, error.message, error.statusCode);
        }
        throw error;
      }

      let candidates: readonly VehicleCandidate[] = result.candidates;
      if (candidates.length > 0) {
        try {
          const makes = await getSiteManufacturers(deps, db, companyId);
          candidates = await attachFapiMakes(candidates, makes);
        } catch {
          // FAPI может быть недоступен/лимит — не ломаем распознавание автомобиля.
        }
      }

      void customer;
      return reply.send({
        input: result.input,
        candidates: candidates.map(candidateDto),
        warnings: result.warnings,
      });
    },
  );

  app.get('/vehicle/garage', { config: { rateLimit: rateLimit(60) } }, async (request, reply) => {
    const customer = requireSiteCustomer(request);
    const db = requireDb(deps);
    const companyId = siteCompanyId(deps);
    const rows = await db
      .select()
      .from(siteCustomerVehicles)
      .where(
        and(
          eq(siteCustomerVehicles.companyId, companyId),
          eq(siteCustomerVehicles.customerId, customer.id),
        ),
      )
      .orderBy(asc(siteCustomerVehicles.createdAt));

    return reply.send({ items: rows.map(garageDto) });
  });

  app.post('/vehicle/garage', { config: { rateLimit: rateLimit(30) } }, async (request, reply) => {
    const customer = requireSiteCustomer(request);
    const db = requireDb(deps);
    const companyId = siteCompanyId(deps);
    const body = parseWithSchema(garageCandidateSchema, request.body);

    const existing = await db
      .select({ id: siteCustomerVehicles.id })
      .from(siteCustomerVehicles)
      .where(
        and(
          eq(siteCustomerVehicles.companyId, companyId),
          eq(siteCustomerVehicles.customerId, customer.id),
          eq(siteCustomerVehicles.inputHash, body.inputHash),
        ),
      )
      .limit(1);

    if (existing.length === 0) {
      const totals = await db
        .select({ total: count() })
        .from(siteCustomerVehicles)
        .where(
          and(
            eq(siteCustomerVehicles.companyId, companyId),
            eq(siteCustomerVehicles.customerId, customer.id),
          ),
        );
      if ((totals[0]?.total ?? 0) >= GARAGE_LIMIT) {
        throw new AppError(
          'GARAGE_LIMIT',
          `В гараже уже ${GARAGE_LIMIT} автомобилей. Удалите один, чтобы добавить новый.`,
          400,
        );
      }
    }

    const label = labelFor(body);
    const now = new Date();
    const rows = await db
      .insert(siteCustomerVehicles)
      .values({
        companyId,
        customerId: customer.id,
        kind: body.kind,
        inputHash: body.inputHash,
        inputLabel: body.inputLabel,
        chassisCode: body.chassisCode ?? null,
        make: body.make,
        model: body.model,
        generation: body.generation ?? '',
        bodyType: body.bodyType ?? null,
        yearsFrom: body.yearsFrom ?? null,
        yearsTo: body.yearsTo ?? null,
        engine: body.engine ?? null,
        drive: body.drive ?? null,
        transmission: body.transmission ?? null,
        confidence: body.confidence,
        sourceUrl: body.sourceUrl ?? null,
        fapiMakeId: body.fapiMakeId ?? null,
        fapiModelName: body.fapiModelName ?? null,
        fapiGenerationCode: body.fapiGenerationCode ?? null,
        label,
        isPrimary: existing.length === 0 && (await countVehicles(db, companyId, customer.id)) === 0,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [siteCustomerVehicles.customerId, siteCustomerVehicles.inputHash],
        set: {
          kind: body.kind,
          inputLabel: body.inputLabel,
          chassisCode: body.chassisCode ?? null,
          make: body.make,
          model: body.model,
          generation: body.generation ?? '',
          bodyType: body.bodyType ?? null,
          yearsFrom: body.yearsFrom ?? null,
          yearsTo: body.yearsTo ?? null,
          engine: body.engine ?? null,
          drive: body.drive ?? null,
          transmission: body.transmission ?? null,
          confidence: body.confidence,
          sourceUrl: body.sourceUrl ?? null,
          fapiMakeId: body.fapiMakeId ?? null,
          fapiModelName: body.fapiModelName ?? null,
          fapiGenerationCode: body.fapiGenerationCode ?? null,
          label,
          updatedAt: now,
        },
      })
      .returning();

    const item = rows[0];
    if (item === undefined) throw new AppError('GARAGE_WRITE_FAILED', 'Не удалось сохранить автомобиль', 500);

    return reply.code(201).send({ item: garageDto(item) });
  });

  app.delete(
    '/vehicle/garage/:id',
    { config: { rateLimit: rateLimit(30) } },
    async (request, reply) => {
      const customer = requireSiteCustomer(request);
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const params = parseWithSchema(garageParamsSchema, request.params);
      const deleted = await db
        .delete(siteCustomerVehicles)
        .where(
          and(
            eq(siteCustomerVehicles.id, params.id),
            eq(siteCustomerVehicles.companyId, companyId),
            eq(siteCustomerVehicles.customerId, customer.id),
          ),
        )
        .returning({ id: siteCustomerVehicles.id });

      if (deleted.length === 0) {
        throw new AppError('GARAGE_NOT_FOUND', 'Автомобиль не найден', 404);
      }

      return reply.code(204).send();
    },
  );
}

async function countVehicles(
  db: ReturnType<typeof requireDb>,
  companyId: string,
  customerId: string,
): Promise<number> {
  const rows = await db
    .select({ total: count() })
    .from(siteCustomerVehicles)
    .where(
      and(
        eq(siteCustomerVehicles.companyId, companyId),
        eq(siteCustomerVehicles.customerId, customerId),
      ),
    );
  return rows[0]?.total ?? 0;
}

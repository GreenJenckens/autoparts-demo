import { AppError } from '@autopartsdemo/core';
import { LEGAL_FORMS } from '@autopartsdemo/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import {
  companyEmailSchema,
  timezoneSchema,
  websiteSchema,
} from '../lib/schemas.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { writeAudit } from '../services/audit.js';
import {
  COMPANY_PATCH_FIELDS,
  assertCompanyLegalConsistency,
  changedCompanyFields,
  isLegalForm,
  toCompanyDto,
  updateCompanyWithVersion,
  type CompanyLegalState,
  type CompanyPatch,
} from '../services/company.js';
import type { AppDeps } from '../types.js';

/** Пустая строка от формы очищает nullable-поле (в БД — null). */
function emptyToNull(value: unknown): unknown {
  return typeof value === 'string' && value.trim().length === 0 ? null : value;
}

function clearableText(max: number, label: string) {
  return z
    .preprocess(emptyToNull, z.string().trim().max(max, `${label} слишком длинное`).nullable())
    .optional();
}

function clearableDigits(digits: number, label: string) {
  return z
    .preprocess(
      emptyToNull,
      z
        .string()
        .trim()
        .regex(new RegExp(`^\\d{${digits}}$`), `${label} должен состоять из ${digits} цифр`)
        .nullable(),
    )
    .optional();
}

const innSchema = z
  .preprocess(
    emptyToNull,
    z
      .string()
      .trim()
      .regex(/^(\d{10}|\d{12})$/, 'ИНН должен состоять из 10 или 12 цифр')
      .nullable(),
  )
  .optional();

const companyPatchBodySchema = z.object({
  expectedVersion: z
    .number('Версия обязательна')
    .int('Версия должна быть целым числом')
    .min(1, 'Некорректная версия'),
  name: z
    .string()
    .trim()
    .min(1, 'Укажите название компании')
    .max(200, 'Название компании слишком длинное')
    .optional(),
  legalForm: z.enum(LEGAL_FORMS).optional(),
  fullName: clearableText(300, 'Полное наименование'),
  inn: innSchema,
  kpp: clearableDigits(9, 'КПП'),
  ogrn: clearableDigits(13, 'ОГРН'),
  ogrnip: clearableDigits(15, 'ОГРНИП'),
  legalAddress: clearableText(500, 'Юридический адрес'),
  actualAddress: clearableText(500, 'Фактический адрес'),
  phone: clearableText(40, 'Телефон'),
  email: z.preprocess(emptyToNull, companyEmailSchema.nullable()).optional(),
  website: z.preprocess(emptyToNull, websiteSchema.nullable()).optional(),
  bankName: clearableText(200, 'Название банка'),
  bankBik: clearableDigits(9, 'БИК'),
  bankAccount: clearableDigits(20, 'Расчётный счёт'),
  bankCorrAccount: clearableDigits(20, 'Корреспондентский счёт'),
  signatoryName: clearableText(200, 'ФИО подписанта'),
  signatoryTitle: clearableText(200, 'Должность подписанта'),
  timezone: timezoneSchema.optional(),
});

function versionConflict(): AppError {
  return new AppError(
    'VERSION_CONFLICT',
    'Данные компании изменились: обновите страницу и повторите сохранение',
    409,
  );
}

export async function companyRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/company', { preHandler: requirePermission(deps, 'company:read') }, async (request, reply) => {
    const auth = requireAuth(request);

    return reply.send({ company: toCompanyDto(auth.company) });
  });

  app.patch(
    '/company',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(companyPatchBodySchema, request.body);
      const current = auth.company;

      // Оптимистичная блокировка: клиент обязан прислать актуальную версию.
      if (input.expectedVersion !== current.version) {
        throw versionConflict();
      }

      const patch: CompanyPatch = {};

      for (const field of COMPANY_PATCH_FIELDS) {
        const value = input[field];

        if (value !== undefined) {
          (patch as Record<string, unknown>)[field] = value;
        }
      }

      // ИНН/КПП/ОГРН/ОГРНИП проверяются согласованно с правовой формой;
      // при смене формы несовместимые поля отклоняются, а не очищаются молча.
      const merged: CompanyLegalState = {
        legalForm: input.legalForm ?? (isLegalForm(current.legalForm) ? current.legalForm : 'ooo'),
        inn: patch.inn !== undefined ? patch.inn : current.inn,
        kpp: patch.kpp !== undefined ? patch.kpp : current.kpp,
        ogrn: patch.ogrn !== undefined ? patch.ogrn : current.ogrn,
        ogrnip: patch.ogrnip !== undefined ? patch.ogrnip : current.ogrnip,
      };

      assertCompanyLegalConsistency(merged);

      const changed = changedCompanyFields(current, patch);

      if (changed.length === 0) {
        return reply.send({ company: toCompanyDto(current) });
      }

      const updated = await updateCompanyWithVersion(db, current.id, input.expectedVersion, patch);

      if (updated === undefined) {
        throw versionConflict();
      }

      await writeAudit(db, {
        companyId: updated.id,
        actorUserId: auth.user.id,
        action: 'company.updated',
        entity: 'company',
        entityId: updated.id,
        metadata: { changed },
      });

      return reply.send({ company: toCompanyDto(updated) });
    },
  );
}

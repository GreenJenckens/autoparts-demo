import { and, eq } from 'drizzle-orm';

import { ValidationError } from '@autopartsdemo/core';
import {
  LEGAL_FORMS,
  companies,
  type Company,
  type Database,
  type LegalForm,
  type NewCompany,
} from '@autopartsdemo/db';

export function isLegalForm(value: unknown): value is LegalForm {
  return typeof value === 'string' && (LEGAL_FORMS as readonly string[]).includes(value);
}

/** DTO компании по контракту среза 5 §2.1: все поля реквизитов + version. */
export interface CompanyDto {
  readonly id: string;
  readonly name: string;
  readonly legalForm: LegalForm;
  readonly fullName: string | null;
  readonly inn: string | null;
  readonly kpp: string | null;
  readonly ogrn: string | null;
  readonly ogrnip: string | null;
  readonly legalAddress: string | null;
  readonly actualAddress: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly website: string | null;
  readonly bankName: string | null;
  readonly bankBik: string | null;
  readonly bankAccount: string | null;
  readonly bankCorrAccount: string | null;
  readonly signatoryName: string | null;
  readonly signatoryTitle: string | null;
  readonly timezone: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Поля, которые можно менять через PATCH /company (кроме version/updatedAt). */
export const COMPANY_PATCH_FIELDS = [
  'name',
  'legalForm',
  'fullName',
  'inn',
  'kpp',
  'ogrn',
  'ogrnip',
  'legalAddress',
  'actualAddress',
  'phone',
  'email',
  'website',
  'bankName',
  'bankBik',
  'bankAccount',
  'bankCorrAccount',
  'signatoryName',
  'signatoryTitle',
  'timezone',
] as const;

export type CompanyPatchField = (typeof COMPANY_PATCH_FIELDS)[number];

/** Частичный набор полей компании; `null` очищает nullable-поле. */
export type CompanyPatch = {
  readonly [K in CompanyPatchField]?: Company[K];
};

export function toCompanyDto(row: Company): CompanyDto {
  return {
    id: row.id,
    name: row.name,
    legalForm: isLegalForm(row.legalForm) ? row.legalForm : 'ooo',
    fullName: row.fullName,
    inn: row.inn,
    kpp: row.kpp,
    ogrn: row.ogrn,
    ogrnip: row.ogrnip,
    legalAddress: row.legalAddress,
    actualAddress: row.actualAddress,
    phone: row.phone,
    email: row.email,
    website: row.website,
    bankName: row.bankName,
    bankBik: row.bankBik,
    bankAccount: row.bankAccount,
    bankCorrAccount: row.bankCorrAccount,
    signatoryName: row.signatoryName,
    signatoryTitle: row.signatoryTitle,
    timezone: row.timezone,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Состояние реквизитов, по которому проверяется согласованность с правовой формой. */
export interface CompanyLegalState {
  readonly legalForm: LegalForm;
  readonly inn: string | null;
  readonly kpp: string | null;
  readonly ogrn: string | null;
  readonly ogrnip: string | null;
}

/**
 * Согласованность ИНН/КПП/ОГРН/ОГРНИП с правовой формой (контракт §2.1, §3.1).
 * Черновик разрешён: пустые поля допустимы; проверяются заполненные.
 * Несовместимые поля отклоняются (400), а не молча очищаются.
 */
export function assertCompanyLegalConsistency(state: CompanyLegalState): void {
  if (state.legalForm === 'ooo') {
    if (state.inn !== null && !/^\d{10}$/.test(state.inn)) {
      throw new ValidationError('Для ООО ИНН должен состоять из 10 цифр');
    }

    if (state.kpp !== null && !/^\d{9}$/.test(state.kpp)) {
      throw new ValidationError('КПП должен состоять из 9 цифр');
    }

    if (state.ogrn !== null && !/^\d{13}$/.test(state.ogrn)) {
      throw new ValidationError('ОГРН должен состоять из 13 цифр');
    }

    if (state.ogrnip !== null) {
      throw new ValidationError('ОГРНИП допустим только для ИП');
    }

    if (state.inn !== null && state.kpp === null) {
      throw new ValidationError('Для ООО при заполненном ИНН обязателен КПП');
    }

    return;
  }

  // ИП: ИНН из 12 цифр, ОГРНИП из 15; КПП и ОГРН не заполняются.
  if (state.inn !== null && !/^\d{12}$/.test(state.inn)) {
    throw new ValidationError('Для ИП ИНН должен состоять из 12 цифр');
  }

  if (state.ogrnip !== null && !/^\d{15}$/.test(state.ogrnip)) {
    throw new ValidationError('ОГРНИП должен состоять из 15 цифр');
  }

  if (state.kpp !== null) {
    throw new ValidationError('КПП не заполняется для ИП');
  }

  if (state.ogrn !== null) {
    throw new ValidationError('ОГРН не заполняется для ИП');
  }
}

/** Пустая строка от UI очищает nullable-поле. */
export function normalizeNullable(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }

  const trimmed = value.trim();

  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Применяет частичный PATCH к компании с оптимистичной блокировкой по version.
 * Возвращает обновлённую строку или `undefined`, если версия устарела.
 */
export async function updateCompanyWithVersion(
  db: Database,
  companyId: string,
  expectedVersion: number,
  patch: CompanyPatch,
): Promise<Company | undefined> {
  const updates: Partial<NewCompany> & { version: number; updatedAt: Date } = {
    version: expectedVersion + 1,
    updatedAt: new Date(),
  };
  const mutableUpdates = updates as Record<string, unknown>;

  for (const field of COMPANY_PATCH_FIELDS) {
    const value = patch[field];

    if (value !== undefined) {
      mutableUpdates[field] = value;
    }
  }

  const rows = await db
    .update(companies)
    .set(updates)
    .where(and(eq(companies.id, companyId), eq(companies.version, expectedVersion)))
    .returning();

  return rows[0];
}

/** Список изменившихся полей для аудита `company.updated`. */
export function changedCompanyFields(current: Company, patch: CompanyPatch): string[] {
  const changed: string[] = [];

  for (const field of COMPANY_PATCH_FIELDS) {
    const next = patch[field];

    if (next === undefined) {
      continue;
    }

    if (next !== current[field]) {
      changed.push(field);
    }
  }

  return changed;
}

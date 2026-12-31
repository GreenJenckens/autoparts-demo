/**
 * Константы документов и каталога печатных форм (срез 4b).
 * Каталог 56 форм хранится в `seed-data/print-forms.json` (источник —
 * docs/reference/print-forms-catalog.md) и импортируется seed'ом.
 */

import { readFileSync } from 'node:fs';

export const DOCUMENT_FORMATS = ['pdf', 'docx', 'xlsx'] as const;
export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number];

export const DOCUMENT_STATUSES = ['ready', 'failed'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const TEMPLATE_STATUSES = [
  'implemented',
  'not_started',
  'requires_legal_review',
  'blocked_dataset',
] as const;
export type TemplateStatus = (typeof TEMPLATE_STATUSES)[number];

export const DOCUMENT_ENTITY_TYPES = [
  'order',
  'receipt',
  'issue',
  'refund',
  'report_sales',
] as const;
export type DocumentEntityType = (typeof DOCUMENT_ENTITY_TYPES)[number];

/** Реализованные в срезе 4b формы. */
export const IMPLEMENTED_TEMPLATE_CODES = ['02', '05', '06', '07', '15', '21', '55'] as const;

/** Формы, которые можно выпускать по типу сущности. */
export const ENTITY_TEMPLATE_CODES: Readonly<Record<DocumentEntityType, readonly string[]>> = {
  order: ['02', '05'],
  receipt: ['21'],
  issue: ['06', '07'],
  refund: ['15'],
  report_sales: ['55'],
};

/** Запись каталога форм (формат seed-data/print-forms.json). */
export interface TemplateCatalogEntry {
  readonly code: string;
  readonly name: string;
  readonly base: string;
  readonly formats: readonly DocumentFormat[];
  readonly status: TemplateStatus;
}

export function isDocumentFormat(value: unknown): value is DocumentFormat {
  return typeof value === 'string' && (DOCUMENT_FORMATS as readonly string[]).includes(value);
}

export function isTemplateStatus(value: unknown): value is TemplateStatus {
  return typeof value === 'string' && (TEMPLATE_STATUSES as readonly string[]).includes(value);
}

export function isDocumentEntityType(value: unknown): value is DocumentEntityType {
  return typeof value === 'string' && (DOCUMENT_ENTITY_TYPES as readonly string[]).includes(value);
}

/** Каталог 56 форм (читается из seed-data/print-forms.json — копии docs/reference). */
export const TEMPLATE_CATALOG: readonly TemplateCatalogEntry[] = JSON.parse(
  readFileSync(new URL('../seed-data/print-forms.json', import.meta.url), 'utf8'),
) as TemplateCatalogEntry[];

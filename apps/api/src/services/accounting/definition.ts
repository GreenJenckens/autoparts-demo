import { ValidationError } from '@autopartsdemo/core';
import { z } from 'zod';

export const ACCOUNTING_TIME_ZONE = 'Etc/GMT-6';
export const ACCOUNTING_SOURCE_TYPES = ['unselected', 'crm', 'one_c'] as const;

export const accountingDraftSchema = z
  .object({
    configuration: z.string().trim().min(1).max(200),
    targetName: z.string().trim().min(1).max(200),
    startDate: z.union([
      z.literal(''),
      z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'Ожидается дата ГГГГ-ММ-ДД'),
    ]),
    bankSource: z.enum(ACCOUNTING_SOURCE_TYPES),
    cashSource: z.enum(ACCOUNTING_SOURCE_TYPES),
  })
  .strict();

export type AccountingDraft = z.infer<typeof accountingDraftSchema>;

export interface AccountingSettingsDto extends AccountingDraft {
  readonly revision: number;
  readonly sourceInstanceId: string;
  readonly status: 'not_connected';
}

export function defaultAccountingDraft(): AccountingDraft {
  return {
    configuration: '',
    targetName: '',
    startDate: '',
    bankSource: 'unselected',
    cashSource: 'unselected',
  };
}

/** Строгая календарная дата ГГГГ-ММ-ДД (не «2026-02-31»). */
export function assertCalendarDate(value: string, field = 'Дата'): string {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    throw new ValidationError(`${field}: ожидается ГГГГ-ММ-ДД`);
  }

  const parsed = new Date(`${value}T00:00:00Z`);

  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new ValidationError(`${field}: несуществующая календарная дата`);
  }

  return value;
}

/** Etc/GMT-6 — фиксированный UTC+6 (DST нет); границы периода включительно. */
export function periodRange(from: string, to: string): { start: Date; endExclusive: Date } {
  const start = new Date(`${from}T00:00:00+06:00`);
  const endExclusive = new Date(`${to}T00:00:00+06:00`);
  endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);

  return { start, endExclusive };
}

export function normalizeAccountingDraft(raw: unknown): AccountingDraft {
  const parsed = accountingDraftSchema.safeParse(raw);

  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const message = issue === undefined ? 'Некорректные настройки обмена' : `${issue.path.join('.')}: ${issue.message}`;
    throw new ValidationError(message);
  }

  const draft = parsed.data;

  if (draft.startDate.length > 0) assertCalendarDate(draft.startDate, 'Дата начала обмена');

  return {
    ...draft,
    configuration: draft.configuration.trim(),
    targetName: draft.targetName.trim(),
  };
}

export function accountingSourceInstanceId(companyId: string): string {
  return `autopartsdemo-${companyId}`;
}

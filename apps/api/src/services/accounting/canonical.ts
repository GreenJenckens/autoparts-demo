import { createHash } from 'node:crypto';

import { AppError } from '@autopartsdemo/core';

export const ACCOUNTING_MAX_EVENTS_PER_KIND = 20_000;
export const ACCOUNTING_MAX_PARTS = 100_000;

/** Канонический JSON: ключи объектов сортируются рекурсивно, undefined опускается. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new AppError('VALIDATION_ERROR', 'Нечисловое значение факта', 400);

    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
  }

  return 'null';
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function assertAccountingSizeLimits(
  eventsByKind: Readonly<Record<string, number>>,
  partsCount: number,
  totalEvents: number,
): void {
  for (const [kind, count] of Object.entries(eventsByKind)) {
    if (count > ACCOUNTING_MAX_EVENTS_PER_KIND) {
      throw new AppError(
        'ACCOUNTING_EVENT_LIMIT',
        `В периоде более ${ACCOUNTING_MAX_EVENTS_PER_KIND} событий вида ${kind}: сократите период`,
        422,
      );
    }
  }
  if (partsCount > ACCOUNTING_MAX_PARTS) {
    throw new AppError(
      'ACCOUNTING_PART_LIMIT',
      `В пакете более ${ACCOUNTING_MAX_PARTS} частей: сократите период`,
      422,
    );
  }
  if (totalEvents > ACCOUNTING_MAX_PARTS) {
    throw new AppError(
      'ACCOUNTING_PART_LIMIT',
      `В пакете более ${ACCOUNTING_MAX_PARTS} событий: сократите период`,
      422,
    );
  }
}

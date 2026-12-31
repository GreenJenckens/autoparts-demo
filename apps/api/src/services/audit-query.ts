import { ValidationError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import { auditLog, users } from '@autopartsdemo/db';
import { and, desc, eq, gte, lt, lte, sql, type SQL } from 'drizzle-orm';

import { isRealIsoDate, demoCityDayEndExclusive, demoCityDayStart } from '../lib/local-date.js';

export interface AuditQueryFilter {
  readonly companyId: string;
  readonly action?: string;
  readonly entity?: string;
  readonly entityId?: string;
  readonly actorUserId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly cursor?: string;
  readonly limit: number;
}

export interface AuditActorDto {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

export interface AuditItemDto {
  readonly id: string;
  readonly createdAt: string;
  readonly action: string;
  readonly entity: string;
  readonly entityId: string | null;
  readonly actor: AuditActorDto | null;
  readonly metadata: Record<string, unknown>;
}

export interface AuditPageDto {
  readonly items: AuditItemDto[];
  readonly nextCursor: string | null;
}

interface CursorPayload {
  readonly createdAt: string;
  readonly id: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ошибка формата курсора/даты — 400 VALIDATION_ERROR, без деталей БД. */
function invalidCursor(): ValidationError {
  return new ValidationError('Некорректный курсор пагинации');
}

/** Границы периода: дата YYYY-MM-DD трактуется как календарный день Etc/GMT-6. */
function parseBound(value: string, kind: 'from' | 'to'): Date {
  if (isRealIsoDate(value)) {
    return kind === 'from' ? demoCityDayStart(value) : demoCityDayEndExclusive(value);
  }

  const parsed = new Date(value);

  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError('Некорректная дата периода');
  }

  return parsed;
}

function encodeCursor(item: AuditItemDto): string {
  const payload: CursorPayload = { createdAt: item.createdAt, id: item.id };

  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): CursorPayload {
  let parsed: unknown;

  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw invalidCursor();
  }

  const createdAt = (parsed as { createdAt?: unknown }).createdAt;
  const id = (parsed as { id?: unknown }).id;

  if (
    typeof createdAt !== 'string' ||
    Number.isNaN(new Date(createdAt).getTime()) ||
    typeof id !== 'string' ||
    !UUID_PATTERN.test(id)
  ) {
    throw invalidCursor();
  }

  return { createdAt, id };
}

function toItemDto(
  entry: typeof auditLog.$inferSelect,
  actorName: string | null,
  actorEmail: string | null,
): AuditItemDto {
  const actor =
    entry.actorUserId !== null && actorName !== null && actorEmail !== null
      ? { id: entry.actorUserId, name: actorName, email: actorEmail }
      : null;

  return {
    id: entry.id,
    createdAt: entry.createdAt.toISOString(),
    action: entry.action,
    entity: entry.entity,
    entityId: entry.entityId,
    actor,
    metadata: entry.metadata,
  };
}

/**
 * Читает журнал аудита компании (append-only, только чтение).
 * Сортировка `createdAt desc, id desc`; курсор непрозрачный (base64url).
 * Запросов на запись не выполняет — чтение не создаёт записей аудита.
 */
export async function queryAuditLog(db: Database, filter: AuditQueryFilter): Promise<AuditPageDto> {
  const conditions: SQL[] = [eq(auditLog.companyId, filter.companyId)];

  if (filter.action !== undefined) {
    conditions.push(eq(auditLog.action, filter.action));
  }

  if (filter.entity !== undefined) {
    conditions.push(eq(auditLog.entity, filter.entity));
  }

  if (filter.entityId !== undefined) {
    conditions.push(eq(auditLog.entityId, filter.entityId));
  }

  if (filter.actorUserId !== undefined) {
    conditions.push(eq(auditLog.actorUserId, filter.actorUserId));
  }

  if (filter.from !== undefined) {
    conditions.push(gte(auditLog.createdAt, parseBound(filter.from, 'from')));
  }

  if (filter.to !== undefined) {
    const to = filter.to;

    conditions.push(
      isRealIsoDate(to)
        ? lt(auditLog.createdAt, parseBound(to, 'to'))
        : lte(auditLog.createdAt, parseBound(to, 'to')),
    );
  }

  if (filter.cursor !== undefined) {
    const cursor = decodeCursor(filter.cursor);

    conditions.push(
      sql`(${auditLog.createdAt}, ${auditLog.id}) < (${new Date(cursor.createdAt).toISOString()}::timestamptz, ${cursor.id}::uuid)`,
    );
  }

  // limit+1 — чтобы честно понять, есть ли следующая страница.
  const rows = await db
    .select({ entry: auditLog, actorName: users.name, actorEmail: users.email })
    .from(auditLog)
    .leftJoin(users, eq(auditLog.actorUserId, users.id))
    .where(and(...conditions))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(filter.limit + 1);

  const page = rows.slice(0, filter.limit);
  const items = page.map((row) => toItemDto(row.entry, row.actorName, row.actorEmail));
  const last = items[items.length - 1];
  const nextCursor = rows.length > filter.limit && last !== undefined ? encodeCursor(last) : null;

  return { items, nextCursor };
}

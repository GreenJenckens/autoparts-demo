import type { Client, Database } from '@autopartsdemo/db';
import { clients } from '@autopartsdemo/db';
import { and, asc, eq, ilike, or } from 'drizzle-orm';

import { versionConflict } from '../lib/orders.js';

export interface ClientDto {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly email: string | null;
  readonly note: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export function toClientDto(row: Client): ClientDto {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    note: row.note,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/** Поиск по имени/телефону (подстрока, регистронезависимо). */
export async function searchClients(
  db: Database,
  companyId: string,
  search: string | undefined,
  limit: number,
): Promise<Client[]> {
  const term = search?.trim();
  const conditions: ReturnType<typeof eq>[] = [eq(clients.companyId, companyId)];

  if (term !== undefined && term.length > 0) {
    const pattern = `%${escapeLike(term)}%`;
    const match = or(ilike(clients.name, pattern), ilike(clients.phone, pattern));

    if (match !== undefined) {
      conditions.push(match);
    }
  }

  return db
    .select()
    .from(clients)
    .where(and(...conditions))
    .orderBy(asc(clients.name))
    .limit(limit);
}

export async function getClient(
  db: Database,
  companyId: string,
  clientId: string,
): Promise<Client | undefined> {
  const rows = await db
    .select()
    .from(clients)
    .where(and(eq(clients.id, clientId), eq(clients.companyId, companyId)))
    .limit(1);

  return rows[0];
}

export async function createClient(
  db: Database,
  companyId: string,
  input: { readonly name: string; readonly phone: string; readonly email?: string | null; readonly note?: string | null },
): Promise<Client> {
  const rows = await db
    .insert(clients)
    .values({
      companyId,
      name: input.name,
      phone: input.phone,
      email: input.email ?? null,
      note: input.note ?? null,
    })
    .returning();

  const client = rows[0];

  if (client === undefined) {
    throw new Error('Не удалось создать клиента');
  }

  return client;
}

/**
 * Обновление с оптимистичной блокировкой: при `expectedVersion` сравнение
 * явное, иначе CAS по текущей версии всё равно защищает от гонки.
 */
export async function updateClient(
  db: Database,
  companyId: string,
  clientId: string,
  input: {
    readonly name?: string;
    readonly phone?: string;
    readonly email?: string | null;
    readonly note?: string | null;
    readonly expectedVersion?: number;
  },
): Promise<Client | null> {
  const existing = await getClient(db, companyId, clientId);

  if (existing === undefined) {
    return null;
  }

  if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
    throw versionConflict();
  }

  const rows = await db
    .update(clients)
    .set({
      name: input.name ?? existing.name,
      phone: input.phone ?? existing.phone,
      email: input.email === undefined ? existing.email : input.email,
      note: input.note === undefined ? existing.note : input.note,
      version: existing.version + 1,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(clients.id, clientId),
        eq(clients.companyId, companyId),
        eq(clients.version, existing.version),
      ),
    )
    .returning();

  const updated = rows[0];

  if (updated === undefined) {
    throw versionConflict();
  }

  return updated;
}

/** Поиск клиента по id+company (для заказов). */
export async function requireClient(
  db: Database,
  companyId: string,
  clientId: string,
): Promise<Client | null> {
  return (await getClient(db, companyId, clientId)) ?? null;
}

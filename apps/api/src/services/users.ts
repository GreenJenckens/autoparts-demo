import { eq, sql } from 'drizzle-orm';
import type { Database } from '@autopartsdemo/db';
import { users, type Company, type User } from '@autopartsdemo/db';
import type { Role } from '@autopartsdemo/core';
import { isRole } from '@autopartsdemo/core';

export type UserStatus = 'active' | 'invited' | 'deactivated';

const USER_STATUSES: readonly UserStatus[] = ['active', 'invited', 'deactivated'];

export function isUserStatus(value: unknown): value is UserStatus {
  return typeof value === 'string' && (USER_STATUSES as readonly string[]).includes(value);
}

/** Email нормализуется так же, как его проверяет CHECK-ограничение в БД. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export interface PublicUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: Role;
  readonly status: UserStatus;
  readonly createdAt: string;
  /** Срок действия приглашения (null у активных/деактивированных). */
  readonly inviteExpiresAt: string | null;
}

export interface PublicCompany {
  readonly id: string;
  readonly name: string;
  readonly inn: string | null;
  readonly createdAt: string;
}

/** Публичное представление сотрудника: без password_hash и хэшей токенов. */
export function toPublicUser(row: User): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: isRole(row.role) ? row.role : 'manager',
    status: isUserStatus(row.status) ? row.status : 'deactivated',
    createdAt: row.createdAt.toISOString(),
    inviteExpiresAt: row.inviteExpiresAt?.toISOString() ?? null,
  };
}

export function toPublicCompany(row: Company): PublicCompany {
  return {
    id: row.id,
    name: row.name,
    inn: row.inn,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Поиск пользователя по email без учёта регистра (индекс lower(email)). */
export async function findUserByEmail(db: Database, email: string): Promise<User | undefined> {
  const normalized = normalizeEmail(email);
  const rows = await db
    .select()
    .from(users)
    .where(eq(sql`lower(${users.email})`, normalized))
    .limit(1);

  return rows[0];
}

export async function findUserInCompany(
  db: Database,
  userId: string,
  companyId: string,
): Promise<User | undefined> {
  const rows = await db
    .select()
    .from(users)
    .where(sql`${users.id} = ${userId} and ${users.companyId} = ${companyId}`)
    .limit(1);

  return rows[0];
}

/** Поиск приглашённого по SHA-256 хэшу токена приглашения. */
export async function findUserByInviteTokenHash(
  db: Database,
  inviteTokenHash: string,
): Promise<User | undefined> {
  const rows = await db
    .select()
    .from(users)
    .where(eq(users.inviteTokenHash, inviteTokenHash))
    .limit(1);

  return rows[0];
}

/** Поиск пользователя по SHA-256 хэшу токена сброса пароля. */
export async function findUserByResetTokenHash(
  db: Database,
  resetTokenHash: string,
): Promise<User | undefined> {
  const rows = await db
    .select()
    .from(users)
    .where(eq(users.resetTokenHash, resetTokenHash))
    .limit(1);

  return rows[0];
}

export async function countActiveOwners(db: Database, companyId: string): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(users)
    .where(sql`${users.companyId} = ${companyId} and ${users.role} = 'owner' and ${users.status} = 'active'`);

  return rows[0]?.count ?? 0;
}

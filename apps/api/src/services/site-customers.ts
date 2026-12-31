/**
 * Покупатели публичного сайта: отдельный контур от CRM. В БД — только Argon2id
 * хэши паролей и SHA-256 хэши токенов; сырые токены уходят только в письма.
 */
import type { Database } from '@autopartsdemo/db';
import {
  siteCustomerSessions,
  siteCustomerTokens,
  siteCustomers,
  type SiteCustomer,
} from '@autopartsdemo/db';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';

import { randomToken, sha256Hex } from '../lib/crypto.js';

export const SITE_VERIFY_TTL_MS = 24 * 60 * 60 * 1_000;
export const SITE_RESET_TTL_MS = 60 * 60 * 1_000;
export const SITE_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1_000;

export type SiteCustomerTokenKind = 'email_verify' | 'password_reset';

export interface SiteCustomerDto {
  readonly id: string;
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly phone: string;
  readonly emailVerifiedAt: string | null;
  readonly createdAt: string;
}

export function normalizeSiteEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function toSiteCustomerDto(customer: SiteCustomer): SiteCustomerDto {
  return {
    id: customer.id,
    email: customer.email,
    firstName: customer.firstName,
    lastName: customer.lastName,
    phone: customer.phone,
    emailVerifiedAt: customer.emailVerifiedAt?.toISOString() ?? null,
    createdAt: customer.createdAt.toISOString(),
  };
}

export async function findSiteCustomerByEmail(
  db: Database,
  companyId: string,
  email: string,
): Promise<SiteCustomer | undefined> {
  const rows = await db
    .select()
    .from(siteCustomers)
    .where(
      and(
        eq(siteCustomers.companyId, companyId),
        sql`lower(${siteCustomers.email}) = ${normalizeSiteEmail(email)}`,
      ),
    )
    .limit(1);

  return rows[0];
}

export async function createSiteCustomer(
  db: Database,
  input: {
    readonly companyId: string;
    readonly email: string;
    readonly passwordHash: string;
    readonly firstName: string;
    readonly lastName: string;
    readonly phone: string;
    readonly consentAt: Date;
  },
): Promise<SiteCustomer> {
  const rows = await db
    .insert(siteCustomers)
    .values({
      companyId: input.companyId,
      email: normalizeSiteEmail(input.email),
      passwordHash: input.passwordHash,
      firstName: input.firstName,
      lastName: input.lastName,
      phone: input.phone,
      status: 'pending',
      consentAt: input.consentAt,
    })
    .returning();
  const customer = rows[0];
  if (customer === undefined) throw new Error('Не удалось создать покупателя');

  return customer;
}

export interface IssuedCustomerToken {
  readonly token: string;
  readonly hash: string;
  readonly expiresAt: Date;
}

export function issueCustomerToken(
  kind: SiteCustomerTokenKind,
  now: number = Date.now(),
): IssuedCustomerToken {
  const token = randomToken();
  const ttl = kind === 'email_verify' ? SITE_VERIFY_TTL_MS : SITE_RESET_TTL_MS;
  return { token, hash: sha256Hex(token), expiresAt: new Date(now + ttl) };
}

export async function storeCustomerToken(
  db: Database,
  customerId: string,
  kind: SiteCustomerTokenKind,
  issued: IssuedCustomerToken,
): Promise<void> {
  await db.insert(siteCustomerTokens).values({
    customerId,
    kind,
    tokenHash: issued.hash,
    expiresAt: issued.expiresAt,
  });
}

export async function findUsableCustomerToken(
  db: Database,
  kind: SiteCustomerTokenKind,
  rawToken: string,
  companyId: string,
): Promise<{ readonly id: string; readonly customerId: string } | null> {
  if (rawToken.length === 0 || rawToken.length > 500) return null;
  const rows = await db
    .select({ id: siteCustomerTokens.id, customerId: siteCustomerTokens.customerId })
    .from(siteCustomerTokens)
    .innerJoin(siteCustomers, eq(siteCustomers.id, siteCustomerTokens.customerId))
    .where(
      and(
        eq(siteCustomerTokens.tokenHash, sha256Hex(rawToken)),
        eq(siteCustomerTokens.kind, kind),
        isNull(siteCustomerTokens.usedAt),
        gt(siteCustomerTokens.expiresAt, new Date()),
        eq(siteCustomers.companyId, companyId),
      ),
    )
    .limit(1);

  return rows[0] ?? null;
}

/** Атомарно помечает токен использованным; false — уже использован/удалён. */
export async function markCustomerTokenUsed(
  db: Database,
  tokenId: string,
  usedAt: Date = new Date(),
): Promise<boolean> {
  const rows = await db
    .update(siteCustomerTokens)
    .set({ usedAt })
    .where(and(eq(siteCustomerTokens.id, tokenId), isNull(siteCustomerTokens.usedAt)))
    .returning({ id: siteCustomerTokens.id });

  return rows.length > 0;
}

export interface IssuedSiteSession {
  readonly token: string;
  readonly hash: string;
  readonly expiresAt: Date;
}

export function issueSiteSession(now: number = Date.now()): IssuedSiteSession {
  const token = randomToken();
  return {
    token,
    hash: sha256Hex(token),
    expiresAt: new Date(now + SITE_SESSION_TTL_MS),
  };
}

export async function createSiteSession(
  db: Database,
  params: {
    readonly customerId: string;
    readonly session: IssuedSiteSession;
    readonly ip: string;
    readonly userAgent: string | null;
    readonly now?: Date;
  },
): Promise<void> {
  await db.insert(siteCustomerSessions).values({
    customerId: params.customerId,
    tokenHash: params.session.hash,
    expiresAt: params.session.expiresAt,
    ip: params.ip,
    userAgent: params.userAgent,
    createdAt: params.now ?? new Date(),
  });
}

export async function revokeSiteSessionByHash(db: Database, tokenHash: string): Promise<void> {
  await db
    .update(siteCustomerSessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(siteCustomerSessions.tokenHash, tokenHash),
        isNull(siteCustomerSessions.revokedAt),
      ),
    );
}

export async function revokeAllSiteSessions(db: Database, customerId: string): Promise<void> {
  await db
    .update(siteCustomerSessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(siteCustomerSessions.customerId, customerId),
        isNull(siteCustomerSessions.revokedAt),
      ),
    );
}

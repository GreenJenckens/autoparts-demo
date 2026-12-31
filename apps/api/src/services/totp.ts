import { ConflictError, UnauthorizedError, ValidationError } from '@autopartsdemo/core';
import type { Database, User } from '@autopartsdemo/db';
import { userRecoveryCodes, userTotp, userTotpChallenges } from '@autopartsdemo/db';
import { and, count, eq, isNull, sql } from 'drizzle-orm';

import { randomToken, sha256Hex, timingSafeEqualStrings } from '../lib/crypto.js';
import { decryptUserSecret, encryptUserSecret } from '../lib/secrets.js';
import { verifyPassword } from './passwords.js';
import {
  buildOtpauthUrl,
  findTotpStep,
  generateRecoveryCodes,
  generateTotpSecret,
  verifyTotp,
} from '../lib/totp.js';

export const TOTP_PURPOSE = 'totp';
export const LOGIN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const LOGIN_CHALLENGE_MAX_ATTEMPTS = 5;
const TOTP_WINDOW = 1;

function normalizeRecoveryCode(code: string): string {
  return code.trim().toUpperCase().replace(/\s+/gu, '');
}

export interface TotpStatus {
  readonly enabled: boolean;
  readonly recoveryCodesLeft: number;
}

export async function getTotpStatus(db: Database, userId: string): Promise<TotpStatus> {
  const rows = await db
    .select({ enabledAt: userTotp.enabledAt })
    .from(userTotp)
    .where(eq(userTotp.userId, userId))
    .limit(1);

  const recovery = await db
    .select({ value: count() })
    .from(userRecoveryCodes)
    .where(and(eq(userRecoveryCodes.userId, userId), isNull(userRecoveryCodes.usedAt)));

  return {
    enabled: rows[0]?.enabledAt != null,
    recoveryCodesLeft: Number(recovery[0]?.value ?? 0),
  };
}

/** Выдаёт (или перевыпускает) неподтверждённый секрет; включение — только кодом. */
export async function setupTotp(
  db: Database,
  user: Pick<User, 'id' | 'email'>,
): Promise<{ secret: string; otpauthUrl: string }> {
  const rows = await db
    .select({ enabledAt: userTotp.enabledAt })
    .from(userTotp)
    .where(eq(userTotp.userId, user.id))
    .limit(1);

  if (rows[0]?.enabledAt != null) {
    throw new ConflictError('2FA уже включена: сначала отключите её');
  }

  const secret = generateTotpSecret();
  const secretCiphertext = encryptUserSecret(user.id, TOTP_PURPOSE, secret);
  const now = new Date();

  await db
    .insert(userTotp)
    .values({
      userId: user.id,
      secretCiphertext,
      enabledAt: null,
      lastAcceptedStep: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: userTotp.userId,
      set: {
        secretCiphertext,
        enabledAt: null,
        lastAcceptedStep: null,
        updatedAt: now,
      },
    });

  await db.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, user.id));

  return {
    secret,
    otpauthUrl: buildOtpauthUrl({ issuer: 'AutoPartsDemo', account: user.email, secret }),
  };
}

/** Подтверждает секрет кодом, включает 2FA и один раз возвращает recovery-коды. */
export async function enableTotp(
  db: Database,
  user: Pick<User, 'id'>,
  code: string,
): Promise<{ recoveryCodes: string[] }> {
  const rows = await db.select().from(userTotp).where(eq(userTotp.userId, user.id)).limit(1);
  const row = rows[0];

  if (row === undefined) {
    throw new ValidationError('Сначала запросите настройку 2FA');
  }
  if (row.enabledAt !== null) {
    throw new ConflictError('2FA уже включена');
  }

  const secret = decryptUserSecret(user.id, TOTP_PURPOSE, row.secretCiphertext);

  if (!verifyTotp(secret, code, { window: TOTP_WINDOW })) {
    throw new UnauthorizedError('Неверный код подтверждения');
  }

  const recoveryCodes = generateRecoveryCodes();

  await db.transaction(async (tx) => {
    await tx
      .update(userTotp)
      .set({ enabledAt: new Date(), lastAcceptedStep: null, updatedAt: new Date() })
      .where(eq(userTotp.userId, user.id));
    await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, user.id));
    await tx.insert(userRecoveryCodes).values(
      recoveryCodes.map((recoveryCode) => ({
        userId: user.id,
        codeHash: sha256Hex(normalizeRecoveryCode(recoveryCode)),
      })),
    );
  });

  return { recoveryCodes };
}

/** Отключает 2FA после проверки пароля и текущего TOTP-кода. */
export async function disableTotp(
  db: Database,
  user: Pick<User, 'id' | 'passwordHash'>,
  input: { password: string; code: string },
): Promise<void> {
  if (user.passwordHash === null || !(await verifyPassword(user.passwordHash, input.password))) {
    throw new UnauthorizedError('Текущий пароль неверен');
  }

  const rows = await db.select().from(userTotp).where(eq(userTotp.userId, user.id)).limit(1);
  const row = rows[0];

  if (row === undefined || row.enabledAt === null) {
    throw new ConflictError('2FA не включена');
  }

  const secret = decryptUserSecret(user.id, TOTP_PURPOSE, row.secretCiphertext);

  if (!verifyTotp(secret, input.code, { window: TOTP_WINDOW })) {
    throw new UnauthorizedError('Неверный код 2FA');
  }

  await db.transaction(async (tx) => {
    await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, user.id));
    await tx.delete(userTotpChallenges).where(eq(userTotpChallenges.userId, user.id));
    await tx.delete(userTotp).where(eq(userTotp.userId, user.id));
  });
}

/** Создаёт одноразовый challenge после успешного пароля; в БД только хэш. */
export async function createLoginChallenge(db: Database, userId: string): Promise<string> {
  const token = randomToken();
  const now = new Date();

  await db.insert(userTotpChallenges).values({
    userId,
    tokenHash: sha256Hex(token),
    expiresAt: new Date(now.getTime() + LOGIN_CHALLENGE_TTL_MS),
  });

  await db
    .delete(userTotpChallenges)
    .where(
      and(
        eq(userTotpChallenges.userId, userId),
        sql`(${userTotpChallenges.expiresAt} <= now() or ${userTotpChallenges.usedAt} is not null)`,
      ),
    );

  return token;
}

export interface LoginChallengeRow {
  readonly id: string;
  readonly userId: string;
  readonly attempts: number;
}

export async function loadLoginChallenge(
  db: Database,
  rawToken: string,
): Promise<LoginChallengeRow> {
  const rows = await db
    .select({
      id: userTotpChallenges.id,
      userId: userTotpChallenges.userId,
      attempts: userTotpChallenges.attempts,
      usedAt: userTotpChallenges.usedAt,
      expiresAt: userTotpChallenges.expiresAt,
    })
    .from(userTotpChallenges)
    .where(eq(userTotpChallenges.tokenHash, sha256Hex(rawToken)))
    .limit(1);

  const row = rows[0];

  if (
    row === undefined ||
    row.usedAt !== null ||
    row.expiresAt.getTime() <= Date.now() ||
    row.attempts >= LOGIN_CHALLENGE_MAX_ATTEMPTS
  ) {
    throw new UnauthorizedError('Код подтверждения истёк: войдите заново');
  }

  return { id: row.id, userId: row.userId, attempts: row.attempts };
}

async function consumeRecoveryCode(db: Database, userId: string, code: string): Promise<boolean> {
  const normalized = normalizeRecoveryCode(code);
  const hash = sha256Hex(normalized);
  const rows = await db
    .select({ id: userRecoveryCodes.id, codeHash: userRecoveryCodes.codeHash })
    .from(userRecoveryCodes)
    .where(
      and(
        eq(userRecoveryCodes.userId, userId),
        eq(userRecoveryCodes.codeHash, hash),
        isNull(userRecoveryCodes.usedAt),
      ),
    )
    .limit(1);

  const row = rows[0];

  if (row === undefined || !timingSafeEqualStrings(row.codeHash, hash)) {
    return false;
  }

  /**
   * Атомарно «сжигаем» код: параллельный вызов с тем же кодом обновит 0 строк
   * и получит отказ, а не второй успешный вход.
   */
  const consumed = await db
    .update(userRecoveryCodes)
    .set({ usedAt: new Date() })
    .where(and(eq(userRecoveryCodes.id, row.id), isNull(userRecoveryCodes.usedAt)))
    .returning({ id: userRecoveryCodes.id });

  return consumed.length === 1;
}

async function verifyTotpCode(db: Database, userId: string, code: string): Promise<boolean> {
  const rows = await db.select().from(userTotp).where(eq(userTotp.userId, userId)).limit(1);
  const row = rows[0];

  if (row === undefined || row.enabledAt === null) {
    return false;
  }

  const secret = decryptUserSecret(userId, TOTP_PURPOSE, row.secretCiphertext);
  const now = Date.now();
  const matchedStep = findTotpStep(secret, code, { now, window: TOTP_WINDOW });

  if (matchedStep === null) {
    return false;
  }
  if (row.lastAcceptedStep !== null && matchedStep <= row.lastAcceptedStep) {
    return false;
  }

  /**
   * Сохраняем именно совпавший шаг: иначе код из соседнего окна можно было бы
   * повторно принять в следующем 30-секундном интервале. Условный UPDATE делает
   * потребление атомарным при параллельных запросах.
   */
  const accepted = await db
    .update(userTotp)
    .set({ lastAcceptedStep: matchedStep, updatedAt: new Date() })
    .where(
      and(
        eq(userTotp.userId, userId),
        sql`(${userTotp.lastAcceptedStep} is null or ${userTotp.lastAcceptedStep} < ${matchedStep})`,
      ),
    )
    .returning({ userId: userTotp.userId });

  return accepted.length === 1;
}

/** Проверяет второй фактор: TOTP или неиспользованный recovery-код. */
export async function verifySecondFactor(
  db: Database,
  challenge: LoginChallengeRow,
  code: string,
): Promise<boolean> {
  if (await verifyTotpCode(db, challenge.userId, code)) {
    await db
      .update(userTotpChallenges)
      .set({ usedAt: new Date() })
      .where(eq(userTotpChallenges.id, challenge.id));
    return true;
  }

  if (await consumeRecoveryCode(db, challenge.userId, code)) {
    await db
      .update(userTotpChallenges)
      .set({ usedAt: new Date() })
      .where(eq(userTotpChallenges.id, challenge.id));
    return true;
  }

  const attempts = challenge.attempts + 1;

  await db
    .update(userTotpChallenges)
    .set({
      attempts,
      usedAt: attempts >= LOGIN_CHALLENGE_MAX_ATTEMPTS ? new Date() : null,
    })
    .where(eq(userTotpChallenges.id, challenge.id));

  return false;
}

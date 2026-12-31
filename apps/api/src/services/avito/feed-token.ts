import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';

import { AppError, ConflictError, NotFoundError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import { avitoExportProfiles, avitoFeedTokens, avitoGenerations } from '@autopartsdemo/db';
import { desc, eq } from 'drizzle-orm';

import { loadSecretsKey } from '../../lib/secrets.js';
import { writeAudit } from '../audit.js';
import { AVITO_AUDIT } from './domain.js';

import {
  allowInsecurePublicOrigin,
  normalizeAllowedOrigin,
} from '../../lib/origin.js';

export const AUTOPARTS_DEMO_AVITO_FEED_KEY = 'AUTOPARTS_DEMO_AVITO_FEED_KEY';
export const AUTOPARTS_DEMO_PUBLIC_ORIGIN = 'AUTOPARTS_DEMO_PUBLIC_ORIGIN';

export interface AvitoFeedConfig {
  readonly ready: boolean;
  readonly reason: string | null;
  readonly key: Buffer | null;
  readonly origin: string | null;
  readonly allowInsecureOrigin: boolean;
}



/** Ключ feed-токена (base64 32 байта) и публичный origin из env (не Host). */
export function readAvitoFeedConfig(env: NodeJS.ProcessEnv = process.env): AvitoFeedConfig {
  const rawKey = env[AUTOPARTS_DEMO_AVITO_FEED_KEY]?.trim() ?? '';
  const rawOrigin = env[AUTOPARTS_DEMO_PUBLIC_ORIGIN]?.trim() ?? '';

  if (rawKey.length === 0 && rawOrigin.length === 0) {
    return {
      ready: false,
      reason: 'AUTOPARTS_DEMO_AVITO_FEED_KEY и AUTOPARTS_DEMO_PUBLIC_ORIGIN не настроены',
      key: null,
      origin: null,
      allowInsecureOrigin: allowInsecurePublicOrigin(env),
    };
  }

  let key: Buffer | null = null;

  if (/^[A-Za-z0-9+/]+={0,2}$/u.test(rawKey) && rawKey.length > 0) {
    const decoded = Buffer.from(rawKey, 'base64');
    if (decoded.length === 32) key = decoded;
  }

  if (key === null) {
    return {
      ready: false,
      reason: 'AUTOPARTS_DEMO_AVITO_FEED_KEY: ожидается base64 32 байта',
      key: null,
      origin: normalizeAllowedOrigin(rawOrigin, allowInsecurePublicOrigin(env)),
      allowInsecureOrigin: allowInsecurePublicOrigin(env),
    };
  }

  const normalizedOrigin = normalizeAllowedOrigin(rawOrigin, allowInsecurePublicOrigin(env));
  if (normalizedOrigin === null) {
    return {
      ready: false,
      reason: allowInsecurePublicOrigin(env)
        ? 'AUTOPARTS_DEMO_PUBLIC_ORIGIN: ожидается https-origin или http private/IP origin без path/query'
        : 'AUTOPARTS_DEMO_PUBLIC_ORIGIN: ожидается https-origin без path/query',
      key,
      origin: null,
      allowInsecureOrigin: allowInsecurePublicOrigin(env),
    };
  }

  return {
    ready: true,
    reason: null,
    key,
    origin: normalizedOrigin,
    allowInsecureOrigin: allowInsecurePublicOrigin(env),
  };
}

/** HMAC_SHA256(key, JSON(["autopartsdemo-avito-public-feed-v1", ownerId, profileId, tokenVersion])). */
export function createFeedToken(input: {
  readonly key: Buffer;
  readonly ownerId: string;
  readonly profileId: string;
  readonly tokenVersion: number;
}): string {
  return createHmac('sha256', input.key)
    .update(JSON.stringify(['autopartsdemo-avito-public-feed-v1', input.ownerId, input.profileId, input.tokenVersion]))
    .digest('hex');
}

export function sha256Token(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function publicFeedUrl(origin: string, profileId: string, token: string): string {
  return `${origin}/api/public/avito/feeds/${profileId}/${token}/feed.xml`;
}

/** Публичный HTTPS-origin для фото-URL (без требования feed-ключа). */
export function readPublicOriginOnly(env: NodeJS.ProcessEnv = process.env): string | null {
  const rawOrigin = env[AUTOPARTS_DEMO_PUBLIC_ORIGIN]?.trim() ?? '';

  return normalizeAllowedOrigin(rawOrigin, allowInsecurePublicOrigin(env));
}

// ─────────────────────────────────────────────────────────────────────────────
// Постоянная ссылка автозагрузки (шифрованный токен)
// ─────────────────────────────────────────────────────────────────────────────

const AAD_PREFIX = 'autopartsdemo-avito-feed-token-v1';
const CIPHER_VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

interface FeedTokenScope {
  readonly companyId: string;
  readonly profileId: string;
  readonly tokenVersion: number;
}

function scopeAad(scope: FeedTokenScope): Buffer {
  return Buffer.from(
    JSON.stringify([AAD_PREFIX, scope.companyId, scope.profileId, scope.tokenVersion]),
    'utf8',
  );
}

/**
 * AES-256-GCM токена фида: ключ AUTOPARTS_DEMO_SECRETS_KEY (как у integration-secrets),
 * AAD привязан к companyId + profileId + tokenVersion. Формат v1.<iv>.<tag>.<ct>.
 */
export function encryptFeedToken(token: string, scope: FeedTokenScope): string {
  const key = loadSecretsKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(scopeAad(scope));
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(token, 'utf8')), cipher.final()]);

  return [
    CIPHER_VERSION,
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

/** Расшифровывает токен; бросает обычный Error (без секрета в тексте) при сбое. */
export function decryptFeedToken(ciphertext: string, scope: FeedTokenScope): string {
  const key = loadSecretsKey();
  const parts = ciphertext.split('.');

  if (parts.length !== 4 || parts[0] !== CIPHER_VERSION) {
    throw new Error('feed token ciphertext is malformed');
  }

  const [, ivPart, tagPart, dataPart] = parts;

  if (ivPart === undefined || tagPart === undefined || dataPart === undefined || dataPart.length === 0) {
    throw new Error('feed token ciphertext is incomplete');
  }

  const iv = Buffer.from(ivPart, 'base64url');
  const tag = Buffer.from(tagPart, 'base64url');
  const data = Buffer.from(dataPart, 'base64url');

  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error('feed token ciphertext has invalid iv/tag');
  }

  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(scopeAad(scope));
  decipher.setAuthTag(tag);

  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export interface FeedTokenStatus {
  readonly enabled: boolean;
  readonly permanent: boolean;
  readonly tokenVersion: number | null;
  /** URL постоянной/текущей ссылки; null, если токен старый или feed не настроен. */
  readonly url: string | null;
  /** Человекочитаемая причина, почему url недоступен (без секретов). */
  readonly reason: string | null;
}

export interface FeedTokenActionInput {
  readonly version: number;
  readonly action: 'create' | 'rotate' | 'disable';
}

export interface FeedTokenActionResult {
  readonly version: number;
  readonly action: 'create' | 'rotate' | 'disable';
  readonly feedTokenVersion: number;
  readonly enabled: boolean;
  readonly permanent: boolean;
  readonly url?: string;
  /** true для идемпотентного повторного create постоянной ссылки. */
  readonly replayed?: boolean;
}

type AvitoProfileRow = typeof avitoExportProfiles.$inferSelect;
type AvitoFeedTokenRow = typeof avitoFeedTokens.$inferSelect;

async function loadProfile(db: Database, companyId: string, profileId: string): Promise<AvitoProfileRow> {
  const rows = await db
    .select()
    .from(avitoExportProfiles)
    .where(eq(avitoExportProfiles.id, profileId))
    .limit(1);
  const profile = rows[0];

  if (profile === undefined || profile.companyId !== companyId) {
    throw new NotFoundError('Профиль Авито не найден');
  }

  return profile;
}

async function loadTokenRows(db: Database, profileId: string): Promise<AvitoFeedTokenRow[]> {
  return db
    .select()
    .from(avitoFeedTokens)
    .where(eq(avitoFeedTokens.profileId, profileId))
    .orderBy(desc(avitoFeedTokens.tokenVersion));
}

function requireFeedConfig(): { readonly key: Buffer; readonly origin: string } {
  const feed = readAvitoFeedConfig();

  if (!feed.ready || feed.key === null || feed.origin === null) {
    throw new AppError(
      'PUBLIC_FEED_NOT_CONFIGURED',
      `Публичный feed не настроен: ${feed.reason ?? 'нет ключа/origin'}`,
      503,
    );
  }

  return { key: feed.key, origin: feed.origin };
}

async function assertProfileReadyForToken(db: Database, profile: AvitoProfileRow): Promise<void> {
  if (!profile.enabled) {
    throw new AppError('ACTIVATION_BLOCKED', 'Сначала включите профиль', 409);
  }
  if (profile.activeGenerationId === null) {
    throw new AppError('ACTIVATION_BLOCKED', 'У профиля нет активной генерации', 409);
  }

  const rows = await db
    .select({ xmlSizeBytes: avitoGenerations.xmlSizeBytes, status: avitoGenerations.status })
    .from(avitoGenerations)
    .where(eq(avitoGenerations.id, profile.activeGenerationId))
    .limit(1);
  const generation = rows[0];

  if (
    generation === undefined ||
    generation.status !== 'active' ||
    generation.xmlSizeBytes === null ||
    generation.xmlSizeBytes <= 0
  ) {
    throw new AppError('ACTIVATION_BLOCKED', 'Активная генерация не содержит XML', 409);
  }
}

/**
 * Статус feed-токена для владельца: постоянная ссылка возвращается всегда
 * (расшифровывается из БД), а не только один раз после создания.
 */
export async function getAvitoFeedTokenStatus(
  db: Database,
  companyId: string,
  profileId: string,
): Promise<FeedTokenStatus> {
  const profile = await loadProfile(db, companyId, profileId);
  const rows = await loadTokenRows(db, profile.id);
  const latest = rows[0];
  const enabled = rows.find((token) => token.enabled);

  if (enabled === undefined) {
    return {
      enabled: false,
      permanent: latest?.permanent ?? false,
      tokenVersion: latest?.tokenVersion ?? null,
      url: null,
      reason: 'Feed-токен не создан или выключен',
    };
  }

  if (enabled.tokenCiphertext === null) {
    return {
      enabled: true,
      permanent: enabled.permanent,
      tokenVersion: latest?.tokenVersion ?? enabled.tokenVersion,
      url: null,
      reason:
        'URL недоступен: токен создан до включения постоянных ссылок. Пересоздайте токен (disable + create).',
    };
  }

  const feed = readAvitoFeedConfig();

  if (!feed.ready || feed.key === null || feed.origin === null) {
    return {
      enabled: true,
      permanent: enabled.permanent,
      tokenVersion: latest?.tokenVersion ?? enabled.tokenVersion,
      url: null,
      reason: `Публичный feed не настроен: ${feed.reason ?? 'нет ключа/origin'}`,
    };
  }

  let token: string;

  try {
    token = decryptFeedToken(enabled.tokenCiphertext, {
      companyId,
      profileId: profile.id,
      tokenVersion: enabled.tokenVersion,
    });
  } catch {
    return {
      enabled: true,
      permanent: enabled.permanent,
      tokenVersion: latest?.tokenVersion ?? enabled.tokenVersion,
      url: null,
      reason: 'Постоянная ссылка повреждена: пересоздайте токен (disable + create).',
    };
  }

  return {
    enabled: true,
    permanent: enabled.permanent,
    tokenVersion: latest?.tokenVersion ?? enabled.tokenVersion,
    url: publicFeedUrl(feed.origin, profile.id, token),
    reason: null,
  };
}

/**
 * create/rotate/disable feed-токена.
 * - stock: постоянная ссылка; create идемпотентен, rotate запрещён (409 FEED_TOKEN_PERMANENT);
 * - ads: прежнее поведение (create один раз, rotate выпускает новый токен).
 */
export async function changeAvitoFeedToken(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly profileId: string;
    readonly input: FeedTokenActionInput;
  },
): Promise<FeedTokenActionResult> {
  const profile = await loadProfile(db, params.companyId, params.profileId);

  if (params.input.version !== profile.version) {
    throw new AppError('VERSION_CONFLICT', 'Профиль изменился: обновите страницу', 409);
  }

  const rows = await loadTokenRows(db, profile.id);
  const enabled = rows.find((token) => token.enabled);
  const latest = rows[0];
  const now = new Date();

  if (params.input.action === 'disable') {
    if (enabled === undefined) throw new ConflictError('Активный feed-токен отсутствует');

    await db
      .update(avitoFeedTokens)
      .set({ enabled: false, revokedAt: now })
      .where(eq(avitoFeedTokens.id, enabled.id));
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: AVITO_AUDIT.feedTokenRevoked,
      entity: 'avito_feed_token',
      entityId: enabled.id,
      metadata: { profileId: profile.id, tokenVersion: enabled.tokenVersion },
    });

    return {
      version: profile.version,
      action: 'disable',
      feedTokenVersion: enabled.tokenVersion,
      enabled: false,
      permanent: enabled.permanent,
      url: undefined,
    };
  }

  const isStock = profile.format === 'stock';

  if (isStock && params.input.action === 'rotate') {
    throw new AppError(
      'FEED_TOKEN_PERMANENT',
      'Для фида остатков ссылка постоянная: ротация запрещена',
      409,
    );
  }

  // Идемпотентность постоянной ссылки: повторный create возвращает тот же URL.
  if (isStock && params.input.action === 'create' && enabled !== undefined && enabled.tokenCiphertext !== null) {
    const feed = requireFeedConfig();
    let token: string;

    try {
      token = decryptFeedToken(enabled.tokenCiphertext, {
        companyId: params.companyId,
        profileId: profile.id,
        tokenVersion: enabled.tokenVersion,
      });
    } catch {
      throw new AppError(
        'FEED_TOKEN_DECRYPT_FAILED',
        'Постоянная ссылка повреждена: пересоздайте токен (disable + create)',
        500,
      );
    }

    return {
      version: profile.version,
      action: 'create',
      feedTokenVersion: enabled.tokenVersion,
      enabled: true,
      permanent: true,
      url: publicFeedUrl(feed.origin, profile.id, token),
      replayed: true,
    };
  }

  await assertProfileReadyForToken(db, profile);
  const feed = requireFeedConfig();

  if (params.input.action === 'create' && !isStock && rows.length > 0) {
    throw new ConflictError('Feed-токен уже существует: используйте rotate');
  }
  if (params.input.action === 'rotate' && latest === undefined) {
    throw new ConflictError('Feed-токен отсутствует: сначала создайте');
  }

  const tokenVersion = (latest?.tokenVersion ?? 0) + 1;
  const token = createFeedToken({
    key: feed.key,
    ownerId: profile.createdBy ?? params.userId,
    profileId: profile.id,
    tokenVersion,
  });
  const permanent = isStock;
  const ciphertext = encryptFeedToken(token, {
    companyId: params.companyId,
    profileId: profile.id,
    tokenVersion,
  });
  const migratedLegacy = isStock && enabled !== undefined && enabled.tokenCiphertext === null;

  await db.transaction(async (tx) => {
    if (enabled !== undefined) {
      await tx
        .update(avitoFeedTokens)
        .set({ enabled: false, revokedAt: now })
        .where(eq(avitoFeedTokens.id, enabled.id));
    }
    await tx.insert(avitoFeedTokens).values({
      companyId: params.companyId,
      profileId: profile.id,
      tokenHash: sha256Token(token),
      tokenCiphertext: ciphertext,
      permanent,
      tokenVersion,
      enabled: true,
      createdBy: params.userId,
    });
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action:
      params.input.action === 'create' ? AVITO_AUDIT.feedTokenCreated : AVITO_AUDIT.feedTokenRotated,
    entity: 'avito_feed_token',
    entityId: profile.id,
    metadata: {
      profileId: profile.id,
      tokenVersion,
      permanent,
      ...(migratedLegacy ? { migratedLegacy: true } : {}),
    },
  });

  return {
    version: profile.version,
    action: params.input.action,
    feedTokenVersion: tokenVersion,
    enabled: true,
    permanent,
    url: publicFeedUrl(feed.origin, profile.id, token),
  };
}

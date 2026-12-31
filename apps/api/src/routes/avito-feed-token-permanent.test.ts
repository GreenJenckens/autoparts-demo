import { createHash, randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

import { avitoExportProfiles, avitoFeedTokens, avitoGenerations } from '@autopartsdemo/db';

import { decryptFeedToken } from '../services/avito/feed-token.js';

import {
  createTestApp,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
  type LoggedIn,
} from '../test/helpers.js';

const FEED_KEY_ENV = 'AUTOPARTS_DEMO_AVITO_FEED_KEY';
const ORIGIN_ENV = 'AUTOPARTS_DEMO_PUBLIC_ORIGIN';
const SECRETS_KEY_ENV = 'AUTOPARTS_DEMO_SECRETS_KEY';
const ORIGIN = 'https://autoparts-demo.invalid';
const SECRETS_KEY = Buffer.alloc(32, 29).toString('base64');
const FEED_KEY = Buffer.alloc(32, 41).toString('base64');

const ctx = useTestApp();

function hex64(seed: string): string {
  return createHash('sha256').update(seed).digest('hex');
}

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

function tokenOf(url: string): string {
  const match = /\/feeds\/[0-9a-f-]{36}\/([0-9a-f]{64})\/feed\.xml$/u.exec(url);
  if (match?.[1] === undefined) throw new Error(`Не удалось извлечь токен из ${url}`);
  return match[1];
}

function insertProfile(
  companyId: string,
  userId: string,
  input: { readonly name: string; readonly format: 'ads' | 'stock'; readonly baseProfileId?: string },
) {
  return ctx.db
    .insert(avitoExportProfiles)
    .values({
      companyId,
      name: input.name,
      format: input.format,
      baseProfileId: input.baseProfileId ?? null,
      definition: {},
      version: 1,
      enabled: true,
      createRequestId: randomUUID(),
      createRequestHash: hex64(`${input.name}:${randomUUID()}`),
      createdBy: userId,
    })
    .returning()
    .then((rows) => rows[0]!);
}

async function insertActiveGeneration(input: {
  readonly companyId: string;
  readonly profileId: string;
  readonly format: 'ads' | 'stock';
  readonly userId: string;
}): Promise<string> {
  const sha = hex64(`xml:${input.profileId}`);
  const rows = await ctx.db
    .insert(avitoGenerations)
    .values({
      companyId: input.companyId,
      profileId: input.profileId,
      profileVersion: 1,
      format: input.format,
      requestId: randomUUID(),
      requestHash: sha,
      status: 'active',
      snapshot: {},
      xmlSha256: sha,
      xmlSizeBytes: 128,
      guards: [],
      createdBy: input.userId,
      completedAt: new Date(),
      activatedAt: new Date(),
    })
    .returning();
  const generation = rows[0];
  if (generation === undefined) throw new Error('Не удалось создать генерацию');

  await ctx.db
    .update(avitoExportProfiles)
    .set({ activeGenerationId: generation.id, updatedAt: new Date() })
    .where(eq(avitoExportProfiles.id, input.profileId));

  return generation.id;
}

interface Fixture {
  readonly companyId: string;
  readonly userId: string;
  readonly logged: LoggedIn;
  readonly adsProfileId: string;
  readonly stockProfileId: string;
}

async function setupFixture(): Promise<Fixture> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);
  const ads = await insertProfile(company.id, logged.user.id, { name: 'Основные объявления', format: 'ads' });
  await insertActiveGeneration({
    companyId: company.id,
    profileId: ads.id,
    format: 'ads',
    userId: logged.user.id,
  });
  const stock = await insertProfile(company.id, logged.user.id, {
    name: 'Остатки',
    format: 'stock',
    baseProfileId: ads.id,
  });
  await insertActiveGeneration({
    companyId: company.id,
    profileId: stock.id,
    format: 'stock',
    userId: logged.user.id,
  });

  return {
    companyId: company.id,
    userId: logged.user.id,
    logged,
    adsProfileId: ads.id,
    stockProfileId: stock.id,
  };
}

function changeToken(fixture: Fixture, profileId: string, action: 'create' | 'rotate' | 'disable', version = 1) {
  const security = sec(fixture.logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/avito-exports/profiles/${profileId}/feed-token`,
    payload: { version, action },
    cookies: security.cookies,
    headers: security.headers,
  });
}

function getToken(fixture: Fixture, profileId: string) {
  return ctx.app.inject({
    method: 'GET',
    url: `/api/v1/avito-exports/profiles/${profileId}/feed-token`,
    cookies: fixture.logged.cookies,
  });
}

describe('Постоянная ссылка фида остатков (шифрованный токен)', () => {
  it('stock: create → permanent, url показан и после «рестарта» (из БД), hash/ciphertext сохранены', async () => {
    const previous = {
      feed: process.env[FEED_KEY_ENV],
      origin: process.env[ORIGIN_ENV],
      secrets: process.env[SECRETS_KEY_ENV],
    };
    process.env[FEED_KEY_ENV] = FEED_KEY;
    process.env[ORIGIN_ENV] = ORIGIN;
    process.env[SECRETS_KEY_ENV] = SECRETS_KEY;

    try {
      const fixture = await setupFixture();
      const created = await changeToken(fixture, fixture.stockProfileId, 'create');
      expect(created.statusCode).toBe(201);
      const createdBody = created.json() as {
        enabled: boolean;
        permanent: boolean;
        feedTokenVersion: number;
        url: string;
      };
      expect(createdBody).toMatchObject({ enabled: true, permanent: true, feedTokenVersion: 1 });
      expect(createdBody.url).toContain(`${ORIGIN}/api/public/avito/feeds/${fixture.stockProfileId}/`);
      const token = tokenOf(createdBody.url);

      const rows = await ctx.db
        .select()
        .from(avitoFeedTokens)
        .where(eq(avitoFeedTokens.profileId, fixture.stockProfileId));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.permanent).toBe(true);
      expect(rows[0]?.tokenHash).toBe(hex64(token));
      expect(rows[0]?.tokenCiphertext).not.toBeNull();
      expect(rows[0]?.tokenCiphertext).not.toContain(token);

      const status = await getToken(fixture, fixture.stockProfileId);
      expect(status.statusCode).toBe(200);
      expect(status.json()).toMatchObject({
        enabled: true,
        permanent: true,
        tokenVersion: 1,
        url: createdBody.url,
        reason: null,
      });

      // «Рестарт»: новое приложение на той же БД расшифровывает url из ciphertext.
      const restarted = await createTestApp(ctx.db);
      try {
        const restartedLogged = await login(restarted);
        const restartedStatus = await restarted.inject({
          method: 'GET',
          url: `/api/v1/avito-exports/profiles/${fixture.stockProfileId}/feed-token`,
          cookies: restartedLogged.cookies,
        });
        expect(restartedStatus.statusCode).toBe(200);
        expect((restartedStatus.json() as { url: string }).url).toBe(createdBody.url);
      } finally {
        await restarted.close();
      }
    } finally {
      const restore = (key: string, value: string | undefined) => {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      };
      restore(FEED_KEY_ENV, previous.feed);
      restore(ORIGIN_ENV, previous.origin);
      restore(SECRETS_KEY_ENV, previous.secrets);
    }
  });

  it('stock: повторный create идемпотентен — тот же url, без новой строки', async () => {
    process.env[FEED_KEY_ENV] = FEED_KEY;
    process.env[ORIGIN_ENV] = ORIGIN;
    process.env[SECRETS_KEY_ENV] = SECRETS_KEY;
    const fixture = await setupFixture();

    const first = await changeToken(fixture, fixture.stockProfileId, 'create');
    const second = await changeToken(fixture, fixture.stockProfileId, 'create');

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect((second.json() as { url: string; replayed: boolean })).toMatchObject({
      url: (first.json() as { url: string }).url,
      replayed: true,
      permanent: true,
    });
    expect(
      await ctx.db.select().from(avitoFeedTokens).where(eq(avitoFeedTokens.profileId, fixture.stockProfileId)),
    ).toHaveLength(1);
  });

  it('stock: rotate запрещён 409 FEED_TOKEN_PERMANENT', async () => {
    process.env[FEED_KEY_ENV] = FEED_KEY;
    process.env[ORIGIN_ENV] = ORIGIN;
    process.env[SECRETS_KEY_ENV] = SECRETS_KEY;
    const fixture = await setupFixture();
    await changeToken(fixture, fixture.stockProfileId, 'create');

    const rotated = await changeToken(fixture, fixture.stockProfileId, 'rotate');

    expect(rotated.statusCode).toBe(409);
    expect((rotated.json() as ErrorBody).error.code).toBe('FEED_TOKEN_PERMANENT');
  });

  it('ads: rotate выпускает новый url, старый токен → 401', async () => {
    process.env[FEED_KEY_ENV] = FEED_KEY;
    process.env[ORIGIN_ENV] = ORIGIN;
    process.env[SECRETS_KEY_ENV] = SECRETS_KEY;
    const fixture = await setupFixture();

    const created = await changeToken(fixture, fixture.adsProfileId, 'create');
    expect(created.statusCode).toBe(201);
    const createdBody = created.json() as { url: string; permanent: boolean };
    expect(createdBody.permanent).toBe(false);
    const oldToken = tokenOf(createdBody.url);

    const rotated = await changeToken(fixture, fixture.adsProfileId, 'rotate');
    expect(rotated.statusCode).toBe(200);
    const rotatedBody = rotated.json() as { url: string; feedTokenVersion: number };
    expect(rotatedBody.feedTokenVersion).toBe(2);
    expect(rotatedBody.url).not.toBe(createdBody.url);
    const newToken = tokenOf(rotatedBody.url);
    expect(newToken).not.toBe(oldToken);

    const status = await getToken(fixture, fixture.adsProfileId);
    expect((status.json() as { url: string }).url).toBe(rotatedBody.url);

    const oldPrivate = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${fixture.adsProfileId}/feed`,
      headers: { authorization: `Bearer ${oldToken}` },
    });
    expect(oldPrivate.statusCode).toBe(401);

    const newPrivate = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${fixture.adsProfileId}/feed`,
      headers: { authorization: `Bearer ${newToken}` },
    });
    expect(newPrivate.statusCode).not.toBe(401);
  });

  it('старая строка без ciphertext: GET возвращает url=null и честную причину', async () => {
    process.env[FEED_KEY_ENV] = FEED_KEY;
    process.env[ORIGIN_ENV] = ORIGIN;
    process.env[SECRETS_KEY_ENV] = SECRETS_KEY;
    const fixture = await setupFixture();
    await ctx.db.insert(avitoFeedTokens).values({
      companyId: fixture.companyId,
      profileId: fixture.stockProfileId,
      tokenHash: hex64('legacy-token'),
      tokenVersion: 1,
      enabled: true,
      createdBy: fixture.userId,
    });

    const status = await getToken(fixture, fixture.stockProfileId);

    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ enabled: true, permanent: false, url: null });
    expect((status.json() as { reason: string }).reason).toContain('Пересоздайте');
    expect(status.body).not.toContain('legacy-token');
  });

  it('stock: create поверх legacy-строки заменяет её постоянной ссылкой (старый токен 401)', async () => {
    process.env[FEED_KEY_ENV] = FEED_KEY;
    process.env[ORIGIN_ENV] = ORIGIN;
    process.env[SECRETS_KEY_ENV] = SECRETS_KEY;
    const fixture = await setupFixture();
    const legacyToken = 'f'.repeat(64);
    await ctx.db.insert(avitoFeedTokens).values({
      companyId: fixture.companyId,
      profileId: fixture.stockProfileId,
      tokenHash: hex64(legacyToken),
      tokenVersion: 1,
      enabled: true,
      createdBy: fixture.userId,
    });

    const created = await changeToken(fixture, fixture.stockProfileId, 'create');
    expect(created.statusCode).toBe(201);
    const createdBody = created.json() as { url: string; permanent: boolean; feedTokenVersion: number };
    expect(createdBody).toMatchObject({ permanent: true, feedTokenVersion: 2 });

    const rows = await ctx.db
      .select()
      .from(avitoFeedTokens)
      .where(eq(avitoFeedTokens.profileId, fixture.stockProfileId));
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.enabled)).toHaveLength(1);

    const oldPrivate = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${fixture.stockProfileId}/feed`,
      headers: { authorization: `Bearer ${legacyToken}` },
    });
    expect(oldPrivate.statusCode).toBe(401);

    const newPrivate = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/avito-exports/profiles/${fixture.stockProfileId}/feed`,
      headers: { authorization: `Bearer ${tokenOf(createdBody.url)}` },
    });
    expect(newPrivate.statusCode).not.toBe(401);
  });

  it('ciphertext привязан к companyId+profileId+tokenVersion (AAD), иначе не расшифровывается', async () => {
    process.env[FEED_KEY_ENV] = FEED_KEY;
    process.env[ORIGIN_ENV] = ORIGIN;
    process.env[SECRETS_KEY_ENV] = SECRETS_KEY;
    const fixture = await setupFixture();
    const created = await changeToken(fixture, fixture.stockProfileId, 'create');
    const url = (created.json() as { url: string }).url;
    const token = tokenOf(url);
    const rows = await ctx.db
      .select()
      .from(avitoFeedTokens)
      .where(eq(avitoFeedTokens.profileId, fixture.stockProfileId));
    const ciphertext = rows[0]?.tokenCiphertext ?? '';

    expect(
      decryptFeedToken(ciphertext, {
        companyId: fixture.companyId,
        profileId: fixture.stockProfileId,
        tokenVersion: 1,
      }),
    ).toBe(token);

    expect(() =>
      decryptFeedToken(ciphertext, {
        companyId: fixture.companyId,
        profileId: fixture.adsProfileId,
        tokenVersion: 1,
      }),
    ).toThrow();
    expect(() =>
      decryptFeedToken(ciphertext, {
        companyId: fixture.companyId,
        profileId: fixture.stockProfileId,
        tokenVersion: 2,
      }),
    ).toThrow();
  });
});

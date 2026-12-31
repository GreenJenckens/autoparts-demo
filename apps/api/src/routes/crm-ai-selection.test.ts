import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import { loadEnv, type Env } from '@autopartsdemo/config';
import type { Role } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.js';
import { sha256Hex } from '../lib/crypto.js';
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME } from '../lib/cookies.js';
import { buildRequestLoggerOptions } from '../lib/log-redaction.js';
import {
  AI_NO_CANDIDATES_WARNING,
  AI_NO_OFFERS_WARNING,
  AI_NON_OEM_FILTERED_WARNING,
  AI_PARTIAL_OFFERS_WARNING,
  AI_PHOTO_MAX_BASE64_LENGTH,
} from '../services/ai-selection/config.js';
import {
  AI_PROVIDER_USER_AGENT,
  type DeepSeekFetch,
  type DeepSeekRequestInit,
} from '../services/ai-selection/deepseek.js';
import type {
  AiAnalogsLoader,
  SiteOffersLoader,
  SiteOffersLoaderInput,
} from '../services/ai-selection/selection.js';
import type {
  AiToolDefinition,
  AiToolExecution,
  AiToolkit,
  AiToolkitOptions,
} from '../services/ai-selection/toolkit.js';
import type { SiteOffer, SiteOffersResult } from '../services/site-offers.js';
import type { AppDeps } from '../types.js';

/**
 * CRM ИИ-подбор через реальный buildApp/inject, но БЕЗ реальной БД, сети и поставщиков:
 * - registerAuth читает «сессию сотрудника» из минимального fake-db (только цепочка
 *   select().from().innerJoin().innerJoin().where().limit(); insert().values() — для аудита отказов);
 * - роль/сотрудник/компания задаются fake-db на запрос (эмулирует cookie-сессию staff);
 * - loadSiteOffers замокан (для проверки production-загрузчика), DeepSeek fetch и
 *   crmAiOffersLoader инжектируются фейками;
 * - никаких обращений к PostgreSQL, DeepSeek или поставщикам.
 */

const siteOffersMock = vi.hoisted(() => ({ loadSiteOffers: vi.fn() }));

vi.mock('../services/site-offers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/site-offers.js')>();
  return { ...actual, loadSiteOffers: siteOffersMock.loadSiteOffers };
});

const KEY = 'fixture-only-ai-key-2';
const VIN = '000DEMAA5T0000001';
const VIN_MASKED = '000D•••••••••0001';
const MODEL_NAME_MARKER = 'ИИ-НАЗВАНИЕ-НЕЛЬЗЯ';
const MODEL_OUTPUT_MARKER = 'МОДЕЛЬ_ОТВЕТ_МАРКЕР';
const PROVIDER_BODY_MARKER = 'PROVIDER_SENSITIVE_DETAIL_42';

const OWNER_ID = '33333333-3333-4333-8333-333333333331';
const MANAGER_ID = '33333333-3333-4333-8333-333333333332';
const ACCOUNTANT_ID = '33333333-3333-4333-8333-333333333333';
const COMPANY_ID = '22222222-2222-4222-8222-222222222222';
const SITE_COMPANY_ID = '00000000-0000-4000-8000-000000000001';

const SESSION_COOKIE = 'autopartsdemo_session';
const SESSION_TOKEN = 'staff-session-token-opaque';
const CSRF_TOKEN = 'staff-csrf-token-opaque';

function makeEnv(overrides: Record<string, string | undefined> = {}): Env {
  return loadEnv({
    AI_PARTS_ENABLED: "true",
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://127.0.0.1:5433/autopartsdemo',
    LOG_LEVEL: 'silent',
    SITE_ORIGIN: 'http://127.0.0.1:5174',
    CRM_ORIGIN: 'http://127.0.0.1:5173',
    SITE_COMPANY_ID,
    DEEPSEEK_API_KEY: KEY,
    ...overrides,
  });
}

interface StaffRow {
  readonly role: Role;
  readonly userId: string;
  readonly companyId: string;
}

interface FakeStaffDb {
  readonly db: Database;
  /** Строки аудита, записанные через insert().values() (например, authz.denied). */
  readonly audits: Array<Record<string, unknown>>;
  /** Сколько раз registerAuth сходила в «БД» за контекстом сессии. */
  readonly authQueries: () => number;
  /** Эмулирует cookie-сессию конкретного сотрудника (или анонима при null). */
  readonly as: (role: Role, userId?: string) => void;
  readonly logout: () => void;
}

function createFakeStaffDb(initial: StaffRow): FakeStaffDb {
  const audits: Array<Record<string, unknown>> = [];
  let current: StaffRow | null = initial;
  let authQueries = 0;

  const db = {
    select: () => {
      authQueries += 1;
      return {
        from: () => ({
          innerJoin: () => ({
            innerJoin: () => ({
              where: () => ({
                limit: async () => {
                  if (current === null) return [];
                  return [
                    {
                      session: {
                        revokedAt: null,
                        expiresAt: new Date(Date.now() + 3_600_000),
                      },
                      user: {
                        id: current.userId,
                        companyId: current.companyId,
                        role: current.role,
                        status: 'active',
                      },
                      company: { id: current.companyId },
                    },
                  ];
                },
              }),
            }),
          }),
        }),
      };
    },
    insert: () => ({
      values: async (row: Record<string, unknown>) => {
        audits.push(row);
      },
    }),
  };

  return {
    db: db as unknown as Database,
    audits,
    authQueries: () => authQueries,
    as: (role, userId) => {
      current = { role, userId: userId ?? initial.userId, companyId: initial.companyId };
    },
    logout: () => {
      current = null;
    },
  };
}

function offer(overrides: Partial<SiteOffer> = {}): SiteOffer {
  return {
    brand: 'BOSCH',
    article: 'F-1',
    name: 'Фильтр Bosch F-1',
    retailPriceKopecks: 10_000,
    quantity: 2,
    deliveryDays: 2,
    isOriginal: false,
    ...overrides,
  };
}

function offersResult(offers: readonly SiteOffer[], overrides: Partial<SiteOffersResult> = {}): SiteOffersResult {
  return {
    availability: 'in_stock',
    offers,
    photo: null,
    yandexUrl: 'https://yandex.ru/images/search?text=BOSCH%20F-1',
    fetchedAt: new Date().toISOString(),
    ...overrides,
  };
}

function modelContent(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    vehicle: {
      vin: VIN,
      make: 'Honda',
      model: 'Accord',
      year: 2009,
      engine: '2.4 K24Z2',
      bodyType: 'седан',
      confidence: 'high',
      notes: [],
    },
    items: [
      { brand: 'BOSCH', article: 'F-1', kind: 'oem', reason: 'Подходит по двигателю', confidence: 'high' },
    ],
    warnings: [],
    ...overrides,
  });
}

interface FetchCall {
  readonly url: string;
  readonly init: DeepSeekRequestInit;
}

function completionResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-crm-route',
      choices: [{ index: 0, message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 9, completion_tokens: 13 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function fakeFetch(
  respond: (call: FetchCall) => Response | Promise<Response> = () => completionResponse(modelContent()),
): { readonly fetchImpl: DeepSeekFetch; readonly calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      const call = { url, init };
      calls.push(call);
      return respond(call);
    },
  };
}

function fakeLoader(
  offersByKey: Record<string, SiteOffer[] | 'throw'> = {},
): { readonly loadOffers: SiteOffersLoader; readonly calls: SiteOffersLoaderInput[] } {
  const calls: SiteOffersLoaderInput[] = [];
  return {
    calls,
    loadOffers: async (input) => {
      calls.push(input);
      const entry = offersByKey[`${input.brand}|${input.article}`];
      if (entry === 'throw') throw new Error(`supplier down ${PROVIDER_BODY_MARKER}`);
      return offersResult(entry ?? []);
    },
  };
}

function messageResponse(
  message: Record<string, unknown>,
  usage: unknown = { prompt_tokens: 9, completion_tokens: 13 },
): Response {
  const isToolTurn = Array.isArray(message['tool_calls']) && message['tool_calls'].length > 0;
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-crm-route-agent',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', ...message },
          finish_reason: isToolTurn ? 'tool_calls' : 'stop',
        },
      ],
      usage,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

const FAKE_TOOL_NAMES = ['decode_vin', 'web_search', 'web_fetch', 'fapi_get_crosses', 'check_offers'] as const;

type FakeCrmToolHandler = (
  args: Record<string, unknown>,
  callIndex: number,
) => AiToolExecution | Promise<AiToolExecution>;

/** Фейковый toolkit без сети: 5 определений, decode_vin по умолчанию успешен. */
function createFakeCrmToolkit(handlers: Record<string, FakeCrmToolHandler> = {}): {
  readonly toolkit: AiToolkit;
  readonly calls: Array<{ name: string; args: unknown; callIndex: number }>;
} {
  const calls: Array<{ name: string; args: unknown; callIndex: number }> = [];
  const definitions: AiToolDefinition[] = FAKE_TOOL_NAMES.map((name) => ({
    type: 'function',
    function: { name, description: `Инструмент ${name}`, parameters: { type: 'object', properties: {} } },
  }));
  const withDefault: Record<string, FakeCrmToolHandler> = {
    decode_vin: () => ({
      result: {
        ok: true,
        vin: VIN,
        best: {
          make: 'Honda',
          model: 'Accord',
          year: 2009,
          engine: '2.4 K24Z2',
          bodyType: 'седан',
          confidence: 'high',
          source: 'nhtsa',
        },
        warnings: [],
      },
      trace: { name: 'decode_vin', ok: true, summary: 'VIN декодирован' },
    }),
    ...handlers,
  };
  return {
    calls,
    toolkit: {
      definitions,
      execute: async (name, args, callIndex) => {
        calls.push({ name, args, callIndex });
        const handler = withDefault[name];
        if (handler !== undefined) return handler(args as Record<string, unknown>, callIndex);
        return { result: { ok: true, tool: name }, trace: { name, ok: true, summary: `${name}: ok` } };
      },
    },
  };
}

interface CrmApp {
  readonly app: FastifyInstance;
  readonly env: Env;
  readonly fakeDb: FakeStaffDb;
  readonly fetchSpy: ReturnType<typeof fakeFetch>;
  readonly loader: ReturnType<typeof fakeLoader>;
  readonly toolkitOptions: AiToolkitOptions[];
}

async function createCrmApp(
  options: {
    env?: Record<string, string | undefined>;
    role?: Role;
    userId?: string;
    respond?: (call: FetchCall) => Response | Promise<Response>;
    offers?: Record<string, SiteOffer[] | 'throw'>;
    useDefaultCrmLoader?: boolean;
    siteAiOffersLoader?: SiteOffersLoader;
    logger?: AppDeps['logger'];
    toolkitFactory?: (options: AiToolkitOptions) => AiToolkit;
    aiToolFetch?: typeof fetch;
    analogsLoader?: AiAnalogsLoader;
  } = {},
): Promise<CrmApp> {
  const env = makeEnv(options.env);
  const fakeDb = createFakeStaffDb({
    role: options.role ?? 'owner',
    userId: options.userId ?? OWNER_ID,
    companyId: COMPANY_ID,
  });
  const fetchSpy = fakeFetch(options.respond);
  const loader = fakeLoader(options.offers ?? { 'BOSCH|F-1': [offer()] });
  const toolkitOptions: AiToolkitOptions[] = [];
  const baseToolkitFactory = options.toolkitFactory ?? (() => createFakeCrmToolkit().toolkit);
  const defaultAnalogsLoader: AiAnalogsLoader = async ({ article }) => ({
    status: 'ready',
    items: [],
    sourceItems: [],
    article,
    fromCache: true,
    creditsDelta: 0,
  });

  const app = await buildApp({
    env,
    db: fakeDb.db,
    logger: options.logger ?? false,
    deepseekFetch: fetchSpy.fetchImpl,
    ...(options.useDefaultCrmLoader ? {} : { crmAiOffersLoader: loader.loadOffers }),
    ...(options.siteAiOffersLoader === undefined ? {} : { aiOffersLoader: options.siteAiOffersLoader }),
    aiToolkitFactory: (factoryOptions) => {
      toolkitOptions.push(factoryOptions);
      return baseToolkitFactory(factoryOptions);
    },
    ...(options.aiToolFetch === undefined ? {} : { aiToolFetch: options.aiToolFetch }),
    aiAnalogsLoader: options.analogsLoader ?? defaultAnalogsLoader,
  });

  return { app, env, fakeDb, fetchSpy, loader, toolkitOptions };
}

function getStatus(app: FastifyInstance, options: { session?: boolean } = {}) {
  const { session = true } = options;
  return app.inject({
    method: 'GET',
    url: '/api/v1/ai-selection/status',
    ...(session ? { cookies: { [SESSION_COOKIE]: SESSION_TOKEN } } : {}),
  });
}

interface PostOptions {
  readonly session?: boolean;
  readonly csrf?: 'valid' | 'missing' | 'wrong';
}

function postSelection(app: FastifyInstance, payload: unknown, options: PostOptions = {}) {
  const { session = true, csrf = 'valid' } = options;
  const cookies: Record<string, string> = {};
  const headers: Record<string, string> = {};

  if (session) cookies[SESSION_COOKIE] = SESSION_TOKEN;
  if (csrf !== 'missing') {
    cookies[CSRF_COOKIE_NAME] = CSRF_TOKEN;
    headers[CSRF_HEADER_NAME] = csrf === 'wrong' ? 'другой-токен' : CSRF_TOKEN;
  }

  return app.inject({
    method: 'POST',
    url: '/api/v1/ai-selection',
    payload: payload as Record<string, unknown>,
    cookies,
    headers,
  });
}

interface ErrorEnvelope {
  error: { code: string; message: string; requestId: string };
}

const VALID_VIN_PAYLOAD = {
  inputType: 'vin',
  vin: VIN,
  query: 'масляный фильтр',
  consent: true,
} as const;

beforeEach(() => {
  siteOffersMock.loadSiteOffers.mockReset();
});

describe('GET /api/v1/ai-selection/status: staff-only, RBAC и контракт', () => {
  it('без сессии → 401 UNAUTHORIZED; DeepSeek и загрузчик не вызываются', async () => {
    const { app, fakeDb, fetchSpy, loader } = await createCrmApp();
    try {
      const response = await getStatus(app, { session: false });
      expect(response.statusCode).toBe(401);
      const body = response.json() as ErrorEnvelope;
      expect(body.error.code).toBe('UNAUTHORIZED');
      expect(body.error.requestId).toBeTruthy();
      expect(fetchSpy.calls).toHaveLength(0);
      expect(loader.calls).toHaveLength(0);
      expect(fakeDb.authQueries()).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('бухгалтер → 403 FORBIDDEN (нет catalog:read), аудит authz.denied, без сети', async () => {
    const { app, fakeDb, fetchSpy, loader } = await createCrmApp({
      role: 'accountant',
      userId: ACCOUNTANT_ID,
    });
    try {
      const response = await getStatus(app);
      expect(response.statusCode).toBe(403);
      expect((response.json() as ErrorEnvelope).error.code).toBe('FORBIDDEN');
      expect(fakeDb.audits).toEqual([
        expect.objectContaining({
          companyId: COMPANY_ID,
          actorUserId: ACCOUNTANT_ID,
          action: 'authz.denied',
          entity: 'permission',
          entityId: 'catalog:read',
          metadata: expect.objectContaining({ permission: 'catalog:read', method: 'GET', path: '/api/v1/ai-selection/status' }),
        }),
      ]);
      expect(fetchSpy.calls).toHaveLength(0);
      expect(loader.calls).toHaveLength(0);
      expect(fakeDb.authQueries()).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('owner и manager: 200, точный контракт, available:true; ключ и base URL не отдаются', async () => {
    const { app, fakeDb, fetchSpy, loader } = await createCrmApp({
      env: { DEEPSEEK_BASE_URL: 'https://gateway.example.test/v1' },
    });
    try {
      for (const [role, userId] of [
        ['owner', OWNER_ID],
        ['manager', MANAGER_ID],
      ] as const) {
        fakeDb.as(role, userId);
        const response = await getStatus(app);
        expect(response.statusCode, role).toBe(200);
        expect(response.json(), role).toEqual({
          available: true,
          model: 'deepseek-flash',
          modelLabel: 'DeepSeek Flash 4.1',
          inputModes: ['vin', 'photo'],
          photo: { maxBytes: 8_388_608, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] },
          query: { minLength: 2, maxLength: 300 },
        });
        expect(response.body).not.toContain(KEY);
        expect(response.body).not.toContain('gateway.example.test');
        expect(response.body).not.toContain('baseUrl');
      }
      expect(fetchSpy.calls).toHaveLength(0);
      expect(loader.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('без ключа / AI_PARTS_ENABLED=false / невалидный base URL → 200 available:false, без сети', async () => {
    for (const env of [
      { DEEPSEEK_API_KEY: undefined },
      { AI_PARTS_ENABLED: 'false' },
      { DEEPSEEK_BASE_URL: 'http://api.deepseek.com' },
      { DEEPSEEK_BASE_URL: 'https://demo-user:fixture-only@example.test' },
    ]) {
      const { app, fetchSpy, loader } = await createCrmApp({ env });
      try {
        const response = await getStatus(app);
        expect(response.statusCode, JSON.stringify(env)).toBe(200);
        expect(response.json(), JSON.stringify(env)).toMatchObject({
          available: false,
          model: 'deepseek-flash',
          modelLabel: 'DeepSeek Flash 4.1',
          inputModes: ['vin', 'photo'],
          photo: { maxBytes: 8_388_608, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] },
          query: { minLength: 2, maxLength: 300 },
        });
        expect(response.body).not.toContain(KEY);
        expect(fetchSpy.calls).toHaveLength(0);
        expect(loader.calls).toHaveLength(0);
      } finally {
        await app.close();
      }
    }
  });

  it('сотрудник без сессии (истёкшая/отозванная) → 401: fake-db не вернул контекст', async () => {
    const { app, fakeDb, fetchSpy } = await createCrmApp();
    try {
      fakeDb.logout();
      const response = await getStatus(app);
      expect(response.statusCode).toBe(401);
      expect((response.json() as ErrorEnvelope).error.code).toBe('UNAUTHORIZED');
      expect(fetchSpy.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/ai-selection: агентный цикл CRM, research и DI toolkit', () => {
  it('VIN: predecode → web_search + check_offers → финальный JSON + backend-аналоги FAPI; companyId сотрудника и research в ответе', async () => {
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(String(chunk));
        callback();
      },
    });
    const searchResult = {
      ok: true,
      provider: 'duckduckgo',
      query: 'Honda Accord фильтр масляный BOSCH F-1',
      results: [{ title: 'Каталог Bosch', url: 'https://catalog.example/bosch-f1', snippet: 's' }],
      count: 1,
    };
    const responses: Response[] = [
      messageResponse(
        {
          content: null,
          reasoning: 'CRM_REASONING_PRIVATE_MARKER: проверю каталог и наличие оригинала',
          tool_calls: [
            {
              id: 'call_search',
              index: 0,
              type: 'function',
              function: { name: 'web_search', arguments: JSON.stringify({ query: searchResult.query }) },
            },
            {
              id: 'call_offers',
              index: 1,
              type: 'function',
              function: { name: 'check_offers', arguments: JSON.stringify({ brand: 'BOSCH', article: 'F-1' }) },
            },
          ],
        },
        { prompt_tokens: 10, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 6 } },
      ),
      messageResponse(
        { content: modelContent(), reasoning: 'CRM_REASONING_PRIVATE_MARKER: финал' },
        { prompt_tokens: 30, completion_tokens: 40, completion_tokens_details: { reasoning_tokens: 4 } },
      ),
    ];
    let responseIndex = 0;
    const toolCalls: Array<{ name: string; args: unknown; callIndex: number }> = [];
    const analogCalls: Array<{ brand: string; article: string; requestId: string }> = [];
    const { app, toolkitOptions, loader } = await createCrmApp({
      env: { LOG_LEVEL: 'info' },
      logger: { ...buildRequestLoggerOptions('info'), stream },
      respond: () => responses[responseIndex++]!,
      toolkitFactory: () => {
        const fake = createFakeCrmToolkit({
          web_search: () => ({ result: searchResult, trace: { name: 'web_search', ok: true, summary: 'Найдено 1' } }),
        });
        return {
          definitions: fake.toolkit.definitions,
          execute: async (name, args, callIndex) => {
            toolCalls.push({ name, args, callIndex });
            return fake.toolkit.execute(name, args, callIndex);
          },
        };
      },
      analogsLoader: async (input) => {
        analogCalls.push({ ...input });
        return {
          status: 'ready',
          items: [
            {
              brand: 'MAHLE',
              article: 'OC123',
              articleOriginal: 'OC123',
              articleNormalized: 'OC123',
              name: 'Фильтр масляный MAHLE OC123',
              isOriginal: false,
              rating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
            },
          ],
          sourceItems: [
            {
              brand: 'BOSCH',
              article: 'F-1',
              articleOriginal: 'F-1',
              articleNormalized: 'F-1',
              name: 'Фильтр масляный Bosch F-1',
              isOriginal: true,
              rating: { positive: 0, negative: 0, manufacturerConfirmed: false, level: 'consultation' },
            },
          ],
          fromCache: false,
          creditsDelta: 1,
          article: input.article,
        };
      },
    });
    const query = 'масляный фильтр';
    try {
      const response = await postSelection(app, { ...VALID_VIN_PAYLOAD, query });
      expect(response.statusCode).toBe(200);
      const body = response.json() as Record<string, any>;
      expect(body['items']).toHaveLength(1);
      expect(body['items'][0]).toMatchObject({ brand: 'BOSCH', article: 'F-1', name: 'Фильтр Bosch F-1' });
      expect(body['research']).toEqual({
        reasoningEnabled: true,
        steps: 2,
        toolCalls: 3,
        toolsUsed: ['decode_vin', 'web_search', 'check_offers', 'fapi_get_crosses'],
        sources: [{ title: 'Каталог Bosch', url: 'https://catalog.example/bosch-f1' }],
        reasoningTokens: 10,
        fapiCredits: 1,
      });
      expect(body['analogGroups']).toHaveLength(1);
      expect(body['analogGroups'][0]).toMatchObject({
        id: 'analog-1',
        itemId: 'ai-1',
        brand: 'BOSCH',
        article: 'F-1',
        name: 'Фильтр масляный Bosch F-1',
        reason: 'Подходит по двигателю',
        confidence: 'high',
        analogsStatus: 'ready',
        analogsTotal: 1,
        analogsTruncated: false,
      });
      expect(body['analogGroups'][0].analogs[0]).toMatchObject({
        brand: 'MAHLE',
        article: 'OC123',
        name: 'Фильтр масляный MAHLE OC123',
        isOriginal: false,
      });
      expect(analogCalls).toEqual([
        { brand: 'BOSCH', article: 'F-1', requestId: `${body['requestId']}:analogs:0` },
      ]);

      expect(toolCalls).toEqual([
        { name: 'decode_vin', args: { vin: VIN }, callIndex: 0 },
        { name: 'web_search', args: { query: searchResult.query }, callIndex: 1 },
        { name: 'check_offers', args: { brand: 'BOSCH', article: 'F-1' }, callIndex: 2 },
      ]);

      // Toolkit CRM создан в контексте компании сотрудника (auth.company.id), не SITE_COMPANY_ID.
      expect(toolkitOptions).toHaveLength(1);
      expect(toolkitOptions[0]!.companyId).toBe(COMPANY_ID);
      expect(toolkitOptions[0]!.companyId).not.toBe(SITE_COMPANY_ID);
      expect(toolkitOptions[0]!.requestId).toBe(body['requestId']);
      expect(toolkitOptions[0]!.loadOffers).toBe(loader.loadOffers);
      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain(VIN);
      expect(serialized).not.toContain(KEY);
      expect(serialized).not.toContain('CRM_REASONING_PRIVATE_MARKER');
      expect(serialized).not.toContain(OWNER_ID);
      expect(serialized).not.toContain(COMPANY_ID);
      expect(serialized).not.toContain('"usage"');
    } finally {
      await app.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    const logs = chunks.join('');
    expect(logs).toContain('CRM_AI_SELECTION_OK');
    expect(logs).toMatch(/"reasoningTokens":10/u);
    expect(logs).not.toContain('CRM_REASONING_PRIVATE_MARKER');
    expect(logs).not.toContain(VIN);
    expect(logs).not.toContain(KEY);
    expect(logs).not.toContain(query);
  });

  it('DI toolkit CRM: фабрика получает env, auth.company.id, requestId, CRM loadOffers, db, fapi и aiToolFetch', async () => {
    const aiToolFetch: typeof fetch = async () => {
      throw new Error('aiToolFetch не должен вызываться: decode_vin — фейк');
    };
    const info = await createCrmApp({ aiToolFetch });
    try {
      const response = await postSelection(info.app, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(200);
      const body = response.json() as { requestId: string };
      expect(info.toolkitOptions).toHaveLength(1);
      const toolkitOptions = info.toolkitOptions[0]!;
      expect(toolkitOptions.env).toBe(info.env);
      expect(toolkitOptions.companyId).toBe(COMPANY_ID);
      expect(toolkitOptions.companyId).not.toBe(SITE_COMPANY_ID);
      expect(toolkitOptions.requestId).toBe(body.requestId);
      expect(toolkitOptions.loadOffers).toBe(info.loader.loadOffers);
      expect(toolkitOptions.db).toBe(info.fakeDb.db);
      expect(toolkitOptions.fapi).toBeDefined();
      expect(toolkitOptions.fetchImpl).toBe(aiToolFetch);
    } finally {
      await info.app.close();
    }
  });
});

describe('POST /api/v1/ai-selection: доступ, RBAC и CSRF', () => {
  it('без сессии (с валидным CSRF) → 401 UNAUTHORIZED до вызова DeepSeek', async () => {
    const { app, fakeDb, fetchSpy, loader } = await createCrmApp();
    try {
      const response = await postSelection(app, VALID_VIN_PAYLOAD, { session: false });
      expect(response.statusCode).toBe(401);
      const body = response.json() as ErrorEnvelope;
      expect(body.error.code).toBe('UNAUTHORIZED');
      expect(Object.keys(body.error)).toEqual(expect.arrayContaining(['code', 'message', 'requestId']));
      expect(fetchSpy.calls).toHaveLength(0);
      expect(loader.calls).toHaveLength(0);
      expect(fakeDb.authQueries()).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('без CSRF / неверный CSRF → 403 FORBIDDEN до обработчика (даже с сессией owner)', async () => {
    const { app, fakeDb, fetchSpy, loader } = await createCrmApp();
    try {
      const missing = await postSelection(app, VALID_VIN_PAYLOAD, { csrf: 'missing' });
      expect(missing.statusCode).toBe(403);
      expect((missing.json() as ErrorEnvelope).error.code).toBe('FORBIDDEN');

      const wrong = await postSelection(app, VALID_VIN_PAYLOAD, { csrf: 'wrong' });
      expect(wrong.statusCode).toBe(403);
      expect((wrong.json() as ErrorEnvelope).error.code).toBe('FORBIDDEN');

      // Без сессии и без CSRF общий CRM-хук CSRF отвечает 403 раньше 401.
      const guestNoCsrf = await postSelection(app, VALID_VIN_PAYLOAD, { session: false, csrf: 'missing' });
      expect(guestNoCsrf.statusCode).toBe(403);

      expect(fetchSpy.calls).toHaveLength(0);
      expect(loader.calls).toHaveLength(0);
      expect(fakeDb.authQueries()).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('бухгалтер с сессией и CSRF → 403 FORBIDDEN; аудит authz.denied; сеть/загрузчик не вызываются', async () => {
    const { app, fakeDb, fetchSpy, loader } = await createCrmApp({
      role: 'accountant',
      userId: ACCOUNTANT_ID,
    });
    try {
      const response = await postSelection(app, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(403);
      expect((response.json() as ErrorEnvelope).error.code).toBe('FORBIDDEN');
      expect(fakeDb.audits).toEqual([
        expect.objectContaining({
          companyId: COMPANY_ID,
          actorUserId: ACCOUNTANT_ID,
          action: 'authz.denied',
          entity: 'permission',
          entityId: 'catalog:read',
          metadata: expect.objectContaining({
            permission: 'catalog:read',
            method: 'POST',
            path: '/api/v1/ai-selection',
          }),
        }),
      ]);
      expect(fetchSpy.calls).toHaveLength(0);
      expect(loader.calls).toHaveLength(0);
      expect(fakeDb.authQueries()).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('CSRF отклоняет POST раньше невалидного тела: без CSRF даже мусор → 403, а не 400', async () => {
    const { app } = await createCrmApp();
    try {
      const response = await postSelection(app, { hello: 'world' }, { csrf: 'missing' });
      expect(response.statusCode).toBe(403);
      expect((response.json() as ErrorEnvelope).error.code).toBe('FORBIDDEN');
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/ai-selection: строгая валидация тела', () => {
  it('consent/лишние поля/неверные VIN и query → 400 VALIDATION_ERROR до вызова DeepSeek и загрузчика', async () => {
    const { app, fakeDb, fetchSpy, loader } = await createCrmApp();
    try {
      const invalidPayloads: Array<[string, unknown]> = [
        ['consent=false', { ...VALID_VIN_PAYLOAD, consent: false }],
        ['consent="true"', { ...VALID_VIN_PAYLOAD, consent: 'true' }],
        ['consent=1', { ...VALID_VIN_PAYLOAD, consent: 1 }],
        ['consent отсутствует', { inputType: 'vin', vin: VIN, query: 'фильтр' }],
        ['лишнее поле верхнего уровня', { ...VALID_VIN_PAYLOAD, admin: true }],
        ['лишнее поле в image-like', { inputType: 'vin', vin: VIN, query: 'фильтр', consent: true, image: null }],
        ['inputType неизвестен', { inputType: 'audio', vin: VIN, query: 'фильтр', consent: true }],
        ['inputType отсутствует', { vin: VIN, query: 'фильтр', consent: true }],
        ['VIN отсутствует', { inputType: 'vin', query: 'фильтр', consent: true }],
        ['VIN 16 символов', { ...VALID_VIN_PAYLOAD, vin: '000DEMAA5T000000' }],
        ['VIN 18 символов', { ...VALID_VIN_PAYLOAD, vin: '000DEMAA5T00000016' }],
        ['VIN c I', { ...VALID_VIN_PAYLOAD, vin: '000DEMAA5T000000I' }],
        ['VIN c O', { ...VALID_VIN_PAYLOAD, vin: '000DEMAA5T000000O' }],
        ['VIN c Q', { ...VALID_VIN_PAYLOAD, vin: '000DEMAA5T000000Q' }],
        ['VIN кириллицей', { ...VALID_VIN_PAYLOAD, vin: '0Н0DEMAA5T0000001' }],
        ['VIN с не-ASCII «ſ» (toUpperCase→S)', { ...VALID_VIN_PAYLOAD, vin: '000DEMAA5T000000ſ' }],
        ['VIN с дефисом', { ...VALID_VIN_PAYLOAD, vin: '000DEMAA-5T0000001' }],
        ['VIN не строка', { ...VALID_VIN_PAYLOAD, vin: 12345678901234567 }],
        ['VIN пустой', { ...VALID_VIN_PAYLOAD, vin: '   ' }],
        ['query 1 символ после trim', { ...VALID_VIN_PAYLOAD, query: ' a ' }],
        ['query 301 символ', { ...VALID_VIN_PAYLOAD, query: 'я'.repeat(301) }],
        ['query отсутствует', { inputType: 'vin', vin: VIN, consent: true }],
        ['query не строка', { ...VALID_VIN_PAYLOAD, query: ['фильтр'] }],
        ['пустое тело', undefined],
      ];

      let index = 0;
      for (const [label, payload] of invalidPayloads) {
        index += 1;
        // У каждого запроса свой сотрудник, чтобы не упираться в лимит 5/мин при проверке валидации.
        fakeDb.as('owner', `invalid-owner-${index}`);
        const response = await postSelection(app, payload);
        expect(response.statusCode, label).toBe(400);
        const body = response.json() as ErrorEnvelope;
        expect(body.error.code, label).toBe('VALIDATION_ERROR');
        expect(body.error.requestId, label).toBeTruthy();
      }

      expect(fetchSpy.calls).toHaveLength(0);
      expect(loader.calls).toHaveLength(0);
      // Каждый запрос — ровно один SELECT registerAuth; других обращений к БД нет.
      expect(fakeDb.authQueries()).toBe(invalidPayloads.length);
    } finally {
      await app.close();
    }
  });

  it('невалидное фото → 400 AI_PHOTO_INVALID / VALIDATION_ERROR, DeepSeek и поставщики не вызываются', async () => {
    const { app, fakeDb, fetchSpy, loader } = await createCrmApp();
    try {
      const png = await sharp({ create: { width: 12, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } } })
        .png()
        .toBuffer();
      const pngBase64 = png.toString('base64');

      const photoInvalidPayloads: Array<[string, unknown]> = [
        ['GIF mediaType', { inputType: 'photo', image: { mediaType: 'image/gif', dataBase64: pngBase64 }, query: 'колодки', consent: true }],
        ['SVG mediaType', { inputType: 'photo', image: { mediaType: 'image/svg+xml', dataBase64: pngBase64 }, query: 'колодки', consent: true }],
        ['HEIC mediaType', { inputType: 'photo', image: { mediaType: 'image/heic', dataBase64: pngBase64 }, query: 'колодки', consent: true }],
        ['PNG под видом JPEG', { inputType: 'photo', image: { mediaType: 'image/jpeg', dataBase64: pngBase64 }, query: 'колодки', consent: true }],
        ['не base64', { inputType: 'photo', image: { mediaType: 'image/png', dataBase64: 'not base64!!!' }, query: 'колодки', consent: true }],
        ['data:-префикс', { inputType: 'photo', image: { mediaType: 'image/png', dataBase64: `data:image/png;base64,${pngBase64}` }, query: 'колодки', consent: true }],
        ['пустой base64', { inputType: 'photo', image: { mediaType: 'image/png', dataBase64: '' }, query: 'колодки', consent: true }],
        ['слишком длинный base64', { inputType: 'photo', image: { mediaType: 'image/png', dataBase64: 'A'.repeat(AI_PHOTO_MAX_BASE64_LENGTH + 4) }, query: 'колодки', consent: true }],
        ['текстовый мусор в base64', { inputType: 'photo', image: { mediaType: 'image/png', dataBase64: Buffer.from('plain text').toString('base64') }, query: 'колодки', consent: true }],
      ];
      let index = 0;
      for (const [label, payload] of photoInvalidPayloads) {
        index += 1;
        fakeDb.as('manager', `invalid-photo-owner-${index}`);
        const response = await postSelection(app, payload);
        expect(response.statusCode, label).toBe(400);
        const body = response.json() as ErrorEnvelope;
        expect(body.error.code, label).toBe('AI_PHOTO_INVALID');
        expect(response.body, label).not.toContain(pngBase64);
      }

      const validationPayloads: Array<[string, unknown]> = [
        ['image отсутствует', { inputType: 'photo', query: 'колодки', consent: true }],
        ['image не объект', { inputType: 'photo', image: 'строка', query: 'колодки', consent: true }],
        ['mediaType отсутствует', { inputType: 'photo', image: { dataBase64: pngBase64 }, query: 'колодки', consent: true }],
        ['dataBase64 отсутствует', { inputType: 'photo', image: { mediaType: 'image/png' }, query: 'колодки', consent: true }],
        ['лишнее поле в image', { inputType: 'photo', image: { mediaType: 'image/png', dataBase64: pngBase64, filename: 'x.png' }, query: 'колодки', consent: true }],
        ['consent=false для фото', { inputType: 'photo', image: { mediaType: 'image/png', dataBase64: pngBase64 }, query: 'колодки', consent: false }],
      ];
      for (const [label, payload] of validationPayloads) {
        index += 1;
        fakeDb.as('manager', `invalid-photo-owner-${index}`);
        const response = await postSelection(app, payload);
        expect(response.statusCode, label).toBe(400);
        expect((response.json() as ErrorEnvelope).error.code, label).toBe('VALIDATION_ERROR');
      }

      expect(fetchSpy.calls).toHaveLength(0);
      expect(loader.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/ai-selection: без ключа/выключено → 503 AI_NOT_CONFIGURED', () => {
  it('без ключа, AI_PARTS_ENABLED=false и невалидный base URL: 503 без сети/поставщиков', async () => {
    for (const env of [
      { DEEPSEEK_API_KEY: undefined },
      { AI_PARTS_ENABLED: 'false' },
      { DEEPSEEK_BASE_URL: 'http://api.deepseek.com' },
      { DEEPSEEK_BASE_URL: 'https://demo-user:fixture-only@example.test' },
    ]) {
      const { app, fakeDb, fetchSpy, loader } = await createCrmApp({ env });
      try {
        const response = await postSelection(app, VALID_VIN_PAYLOAD);
        expect(response.statusCode, JSON.stringify(env)).toBe(503);
        const body = response.json() as ErrorEnvelope;
        expect(body.error.code).toBe('AI_NOT_CONFIGURED');
        expect(body.error.message).toMatch(/временно недоступен/iu);
        expect(JSON.stringify(body)).not.toContain(KEY);
        expect(fetchSpy.calls).toHaveLength(0);
        expect(loader.calls).toHaveLength(0);
        expect(fakeDb.authQueries()).toBe(1);
      } finally {
        await app.close();
      }
    }
  });
});

describe('POST /api/v1/ai-selection: успешный VIN-подбор (owner и manager)', () => {
  it('owner: 200 DTO; DeepSeek вызван с псевдонимом crm:user (session/UA), офферы и name/цены только из loadOffers', async () => {
    const fetchSpy = fakeFetch(() =>
      completionResponse(
        JSON.stringify({
          vehicle: {
            vin: '000DEMAD9T0000004',
            make: 'Honda',
            model: 'Accord',
            year: 2009,
            engine: '2.4 K24Z2',
            bodyType: 'седан',
            confidence: 'high',
            notes: ['Поколение 8'],
          },
          items: [
            {
              brand: 'BOSCH',
              article: 'F-1',
              name: MODEL_NAME_MARKER,
              price: 1,
              kind: 'oem',
              reason: 'Подходит по двигателю',
              confidence: 'high',
            },
            { brand: 'TOYOTA', article: '04152-YZZA1', kind: 'oem', reason: 'Оригинал', confidence: 'medium' },
          ],
          warnings: [],
        }),
      ),
    );
    const loader = fakeLoader({
      'BOSCH|F-1': [
        offer({ name: 'Дорогой Bosch', retailPriceKopecks: 15_000, deliveryDays: 1 }),
        offer({ name: 'Лучший Bosch', retailPriceKopecks: 12_000, deliveryDays: 2 }),
        offer({ name: 'Долгий Bosch', retailPriceKopecks: 12_000, deliveryDays: 5 }),
      ],
      'TOYOTA|04152-YZZA1': [
        offer({ brand: 'TOYOTA', article: '04152-YZZA1', name: 'Фильтр масляный Toyota', retailPriceKopecks: 8_500, isOriginal: true }),
      ],
    });
    const siteLoaderCalls: SiteOffersLoaderInput[] = [];
    const env = makeEnv();
    const fakeDb = createFakeStaffDb({ role: 'owner', userId: OWNER_ID, companyId: COMPANY_ID });
    const app = await buildApp({
      env,
      db: fakeDb.db,
      logger: false,
      deepseekFetch: fetchSpy.fetchImpl,
      crmAiOffersLoader: loader.loadOffers,
      // Сайтовый DI-загрузчик не должен участвовать в CRM-маршруте.
      aiOffersLoader: async (input) => {
        siteLoaderCalls.push(input);
        return offersResult([offer({ name: 'НЕ ДОЛЖЕН ИСПОЛЬЗОВАТЬСЯ' })]);
      },
      // Фейковый toolkit без сети (decode_vin для VIN-режима не ходит в VIN-декодеры).
      aiToolkitFactory: () => createFakeCrmToolkit().toolkit,
      aiAnalogsLoader: async ({ article }) => ({
        status: 'ready',
        items: [],
        sourceItems: [],
        article,
        fromCache: true,
        creditsDelta: 0,
      }),
    });
    try {
      const response = await postSelection(app, {
        inputType: 'vin',
        vin: ' 000demaa 5t0000001 ',
        query: '  масляный фильтр  ',
        consent: true,
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as Record<string, any>;
      expect(body['requestId']).toMatch(/^[0-9a-f-]{36}$/u);
      expect(body).toMatchObject({
        model: 'deepseek-flash',
        modelLabel: 'DeepSeek Flash 4.1',
        inputType: 'vin',
        query: 'масляный фильтр',
        warnings: [],
        vehicle: {
          vinMasked: VIN_MASKED,
          make: 'Honda',
          model: 'Accord',
          year: 2009,
          engine: '2.4 K24Z2',
          bodyType: 'седан',
          confidence: 'high',
          notes: ['Поколение 8'],
        },
      });
      expect(Number.isNaN(Date.parse(String(body['fetchedAt'])))).toBe(false);
      expect(body['items']).toHaveLength(2);
      expect(body['items'][0]).toMatchObject({
        id: 'ai-1',
        brand: 'BOSCH',
        article: 'F-1',
        name: 'Лучший Bosch',
        kind: 'oem',
        reason: 'Подходит по двигателю',
        confidence: 'high',
        availability: 'in_stock',
        photo: null,
        yandexUrl: 'https://yandex.ru/images/search?text=BOSCH%20F-1',
      });
      expect(body['items'][0]['bestOffer']).toMatchObject({
        name: 'Лучший Bosch',
        retailPriceKopecks: 12_000,
        deliveryDays: 2,
      });
      expect(body['items'][0]['offers']).toHaveLength(3);
      expect(body['items'][1]).toMatchObject({
        id: 'ai-2',
        brand: 'TOYOTA',
        article: '04152-YZZA1',
        name: 'Фильтр масляный Toyota',
        kind: 'oem',
      });
      expect(body['items'][1]['bestOffer']).toMatchObject({ retailPriceKopecks: 8_500, isOriginal: true });

      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain(VIN);
      expect(serialized).not.toContain('000DEMAD9T0000004');
      expect(serialized).not.toContain(KEY);
      expect(serialized).not.toContain(MODEL_NAME_MARKER);
      expect(serialized).not.toContain('"usage"');
      expect(serialized).not.toMatch(/purchase|supplierId|supplier|warehouse|markup/iu);
      expect(serialized).not.toContain(OWNER_ID);
      expect(serialized).not.toContain(COMPANY_ID);

      expect(fetchSpy.calls).toHaveLength(1);
      const call = fetchSpy.calls[0]!;
      expect(call.url).toBe('https://api.deepseek.com/chat/completions');
      expect(call.init.method).toBe('POST');
      expect(call.init.redirect).toBe('manual');
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
      expect(call.init.headers['Authorization']).toBe(`Bearer ${KEY}`);
      expect(call.init.headers['Content-Type']).toBe('application/json');
      expect(call.init.headers['User-Agent']).toBe(AI_PROVIDER_USER_AGENT);
      // Псевдоним сотрудника CRM: sha256('site-ai:' + 'crm:' + userId), 32 hex, без PII.
      const expectedAlias = sha256Hex(`site-ai:crm:${OWNER_ID}`).slice(0, 32);
      expect(call.init.headers['x-opencode-session']).toBe(expectedAlias);
      expect(expectedAlias).toMatch(/^[a-f0-9]{32}$/u);
      expect(call.init.headers['x-opencode-session']).not.toBe(sha256Hex(`site-ai:${OWNER_ID}`).slice(0, 32));
      expect(JSON.stringify(call.init.headers)).not.toContain(OWNER_ID);
      expect(call.init.headers['x-opencode-session']).not.toBe(OWNER_ID);

      const payload = JSON.parse(call.init.body) as Record<string, any>;
      expect(payload).toMatchObject({
        model: 'deepseek-flash',
        thinking: { type: 'enabled' },
        temperature: 0.1,
        max_tokens: 4_096,
        tool_choice: 'auto',
      });
      // Агентный первый шаг: 4 native tools для поиска оригинала (fapi_get_crosses скрыт),
      // без response_format (он только на финальном шаге).
      expect(payload['tools']).toHaveLength(4);
      expect(payload['tools'].map((tool: { function: { name: string } }) => tool.function.name)).toEqual([
        'decode_vin',
        'web_search',
        'web_fetch',
        'check_offers',
      ]);
      expect(payload['response_format']).toBeUndefined();
      expect(payload['user']).toBe(expectedAlias);
      const messages = payload['messages'] as Array<{ role: string; content: string }>;
      expect(messages).toHaveLength(2);
      expect(messages[0]?.role).toBe('system');
      expect(messages[0]?.content).toContain('JSON');
      expect(messages[1]?.role).toBe('user');
      expect(messages[1]?.content).toContain(VIN);
      expect(messages[1]?.content).toContain('масляный фильтр');
      expect(call.init.body).not.toContain(KEY);
      expect(call.init.body).not.toContain(OWNER_ID);

      expect(loader.calls).toEqual([
        { brand: 'BOSCH', article: 'F-1' },
        { brand: 'TOYOTA', article: '04152-YZZA1' },
      ]);
      expect(siteLoaderCalls).toHaveLength(0);
      expect(siteOffersMock.loadSiteOffers).not.toHaveBeenCalled();
      expect(fakeDb.authQueries()).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('manager: 200; псевдоним считается от manager id и не совпадает с owner; DTO тот же', async () => {
    const { app, fakeDb, fetchSpy, loader } = await createCrmApp();
    try {
      fakeDb.as('manager', MANAGER_ID);
      const response = await postSelection(app, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(200);
      const body = response.json() as Record<string, any>;
      expect(body).toMatchObject({
        inputType: 'vin',
        query: 'масляный фильтр',
        vehicle: { vinMasked: VIN_MASKED, make: 'Honda', model: 'Accord', year: 2009 },
      });
      expect(body['items']).toHaveLength(1);
      expect(body['items'][0]).toMatchObject({
        name: 'Фильтр Bosch F-1',
        bestOffer: { retailPriceKopecks: 10_000 },
      });

      expect(fetchSpy.calls).toHaveLength(1);
      const call = fetchSpy.calls[0]!;
      const expectedManagerAlias = sha256Hex(`site-ai:crm:${MANAGER_ID}`).slice(0, 32);
      expect(call.init.headers['x-opencode-session']).toBe(expectedManagerAlias);
      const payload = JSON.parse(call.init.body) as { user: string };
      expect(payload.user).toBe(expectedManagerAlias);
      expect(payload.user).not.toBe(sha256Hex(`site-ai:crm:${OWNER_ID}`).slice(0, 32));
      expect(JSON.stringify(body)).not.toContain(VIN);
      expect(loader.calls).toEqual([{ brand: 'BOSCH', article: 'F-1' }]);
    } finally {
      await app.close();
    }
  });

  it('production-загрузчик: loadSiteOffers получает companyId = auth.company.id (НЕ SITE_COMPANY_ID), db и интеграции', async () => {
    siteOffersMock.loadSiteOffers.mockImplementation(async () => offersResult([offer({ name: 'Фильтр из компании' })]));
    const { app, fakeDb, fetchSpy } = await createCrmApp({ useDefaultCrmLoader: true });
    try {
      fakeDb.as('owner', OWNER_ID);
      const response = await postSelection(app, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(200);
      const body = response.json() as Record<string, any>;
      expect(body['items'][0]).toMatchObject({ name: 'Фильтр из компании' });

      expect(siteOffersMock.loadSiteOffers).toHaveBeenCalledTimes(1);
      const input = siteOffersMock.loadSiteOffers.mock.calls[0]?.[0] as Record<string, any>;
      expect(input['companyId']).toBe(COMPANY_ID);
      expect(input['companyId']).not.toBe(SITE_COMPANY_ID);
      expect(input['db']).toBe(fakeDb.db);
      expect(input['brand']).toBe('BOSCH');
      expect(input['article']).toBe('F-1');
      expect(input['suppliers']).toBeDefined();
      expect(input['photoLibraryTransport']).toBeDefined();
      expect(fetchSpy.calls).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/ai-selection: фото СТС (PNG и JPEG) → image_url', () => {
  it('PNG и JPEG пережимаются в JPEG в памяти; image_url = data:image/jpeg;base64,… detail high; VIN маскируется', async () => {
    const png = await sharp({ create: { width: 60, height: 40, channels: 3, background: { r: 200, g: 10, b: 10 } } })
      .png()
      .toBuffer();
    const jpeg = await sharp({ create: { width: 50, height: 30, channels: 3, background: { r: 20, g: 120, b: 220 } } })
      .jpeg()
      .toBuffer();
    const pngBase64 = png.toString('base64');
    const jpegBase64 = jpeg.toString('base64');

    const { app, fetchSpy, loader } = await createCrmApp();
    try {
      const inputs: ReadonlyArray<{ mediaType: string; dataBase64: string; expectedWidth: number; expectedHeight: number }> = [
        { mediaType: 'image/png', dataBase64: pngBase64, expectedWidth: 60, expectedHeight: 40 },
        { mediaType: 'image/jpeg', dataBase64: jpegBase64, expectedWidth: 50, expectedHeight: 30 },
      ];

      for (const input of inputs) {
        const response = await postSelection(app, {
          inputType: 'photo',
          image: { mediaType: input.mediaType, dataBase64: input.dataBase64 },
          query: 'колодки передние',
          consent: true,
        });
        expect(response.statusCode, input.mediaType).toBe(200);
        const body = response.json() as Record<string, any>;
        expect(body, input.mediaType).toMatchObject({
          inputType: 'photo',
          query: 'колодки передние',
          vehicle: { vinMasked: VIN_MASKED, make: 'Honda' },
        });
        expect(body['items']).toHaveLength(1);
        expect(body['items'][0]).toMatchObject({
          name: 'Фильтр Bosch F-1',
          bestOffer: { retailPriceKopecks: 10_000 },
        });
        expect(JSON.stringify(body)).not.toContain(VIN);
        expect(JSON.stringify(body)).not.toContain(KEY);
        expect(response.body).not.toContain(input.dataBase64);
      }

      expect(fetchSpy.calls).toHaveLength(2);
      for (const [index, input] of inputs.entries()) {
        const call = fetchSpy.calls[index]!;
        expect(call.url).toBe('https://api.deepseek.com/chat/completions');
        expect(call.init.headers['Authorization']).toBe(`Bearer ${KEY}`);
        expect(call.init.body).not.toContain(input.dataBase64);

        const payload = JSON.parse(call.init.body) as { messages: Array<{ role: string; content: unknown }> };
        const userContent = payload.messages[1]?.content;
        expect(Array.isArray(userContent)).toBe(true);
        const parts = userContent as Array<Record<string, any>>;
        const imagePart = parts.find((part) => part['type'] === 'image_url');
        expect(imagePart?.['image_url']?.['detail']).toBe('high');
        const url = String(imagePart?.['image_url']?.['url'] ?? '');
        expect(url.startsWith('data:image/jpeg;base64,')).toBe(true);
        const sentBase64 = url.slice('data:image/jpeg;base64,'.length);
        expect(sentBase64.startsWith('data:image/png')).toBe(false);
        expect(sentBase64).not.toBe(input.dataBase64);
        expect(sentBase64).not.toBe(pngBase64);
        expect(sentBase64).not.toBe(jpegBase64);
        const sentJpeg = Buffer.from(sentBase64, 'base64');
        expect(sentJpeg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
        const meta = await sharp(sentJpeg).metadata();
        expect(meta).toMatchObject({ format: 'jpeg', width: input.expectedWidth, height: input.expectedHeight });
        expect(meta.exif).toBeUndefined();

        const textPart = parts.find((part) => part['type'] === 'text');
        expect(textPart?.['text']).toContain('колодки передние');
        // В фото-режиме сырой VIN в текстовую часть промпта не добавляется.
        expect(JSON.stringify(payload.messages)).not.toContain(VIN);
      }

      expect(loader.calls).toEqual([
        { brand: 'BOSCH', article: 'F-1' },
        { brand: 'BOSCH', article: 'F-1' },
      ]);
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/ai-selection: офферы, предупреждения и сбои поставщиков', () => {
  it('все офферы пустые → 200 items:[] + AI_NO_OFFERS_WARNING', async () => {
    const { app, fetchSpy, loader } = await createCrmApp({ offers: {} });
    try {
      const response = await postSelection(app, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(200);
      const body = response.json() as { items: unknown[]; warnings: string[] };
      expect(body.items).toEqual([]);
      expect(body.warnings).toContain(AI_NO_OFFERS_WARNING);
      expect(fetchSpy.calls).toHaveLength(1);
      expect(loader.calls).toEqual([{ brand: 'BOSCH', article: 'F-1' }]);
    } finally {
      await app.close();
    }
  });

  it('нет кандидатов от ИИ → 200 items:[] + AI_NO_CANDIDATES_WARNING, загрузчик не вызывается', async () => {
    const { app, fetchSpy, loader } = await createCrmApp({
      respond: () => completionResponse(modelContent({ items: [] })),
    });
    try {
      const response = await postSelection(app, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(200);
      const body = response.json() as { items: unknown[]; warnings: string[] };
      expect(body.items).toEqual([]);
      expect(body.warnings).toContain(AI_NO_CANDIDATES_WARNING);
      expect(fetchSpy.calls).toHaveLength(1);
      expect(loader.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('частичный сбой загрузчика → 200, только подтверждённые офферами позиции + AI_PARTIAL_OFFERS_WARNING', async () => {
    const { app, fetchSpy } = await createCrmApp({
      respond: () =>
        completionResponse(
          modelContent({
            items: [
        { brand: 'BOSCH', article: 'F-1', kind: 'oem', reason: 'раз', confidence: 'high' },
        { brand: 'MANN', article: 'F-2', kind: 'oem', reason: 'два', confidence: 'medium' },
            ],
          }),
        ),
      offers: { 'BOSCH|F-1': [offer()], 'MANN|F-2': 'throw' },
    });
    try {
      const response = await postSelection(app, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(200);
      const body = response.json() as { items: Array<{ brand: string }>; warnings: string[] };
      expect(body.items.map((item) => item.brand)).toEqual(['BOSCH']);
      expect(body.warnings).toContain(AI_PARTIAL_OFFERS_WARNING);
      expect(JSON.stringify(body)).not.toContain(PROVIDER_BODY_MARKER);
      expect(fetchSpy.calls).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('все проверки поставщиков упали → 503 AI_SUPPLIER_CHECK_FAILED, без деталей ошибок', async () => {
    const { app, loader } = await createCrmApp({ offers: { 'BOSCH|F-1': 'throw' } });
    try {
      const response = await postSelection(app, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(503);
      const body = response.json() as ErrorEnvelope;
      expect(body.error.code).toBe('AI_SUPPLIER_CHECK_FAILED');
      expect(JSON.stringify(body)).not.toContain(PROVIDER_BODY_MARKER);
      expect(loader.calls).toEqual([{ brand: 'BOSCH', article: 'F-1' }]);
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/ai-selection: ошибки провайдера → безопасные коды', () => {
  const cases: ReadonlyArray<{
    readonly label: string;
    readonly respond: () => Response | Promise<Response>;
    readonly status: number;
    readonly code: string;
  }> = [
    { label: 'invalid JSON envelope', respond: () => new Response('not json SECRET_ENVELOPE', { status: 200 }), status: 502, code: 'AI_INVALID_RESPONSE' },
    { label: 'content не JSON', respond: () => completionResponse('not-json-SECRET_ENVELOPE'), status: 502, code: 'AI_INVALID_RESPONSE' },
    {
      label: 'content not schema',
      respond: () => completionResponse(JSON.stringify({ vehicle: {}, items: 'нет', warnings: [] })),
      status: 502,
      code: 'AI_INVALID_RESPONSE',
    },
    { label: '401', respond: () => new Response(`{"error":"${PROVIDER_BODY_MARKER}"}`, { status: 401 }), status: 503, code: 'AI_PROVIDER_AUTH' },
    { label: '402', respond: () => new Response(`{"error":"${PROVIDER_BODY_MARKER}"}`, { status: 402 }), status: 503, code: 'AI_PROVIDER_BALANCE' },
    { label: '422', respond: () => new Response(`{"error":"${PROVIDER_BODY_MARKER}"}`, { status: 422 }), status: 502, code: 'AI_PROVIDER_REJECTED' },
    { label: '429', respond: () => new Response(`{"error":"${PROVIDER_BODY_MARKER}"}`, { status: 429 }), status: 429, code: 'AI_PROVIDER_RATE_LIMITED' },
    { label: '500', respond: () => new Response(`{"error":"${PROVIDER_BODY_MARKER}"}`, { status: 500 }), status: 502, code: 'AI_PROVIDER_UNAVAILABLE' },
    {
      label: 'network',
      respond: () => {
        throw new Error(`socket hang up ${PROVIDER_BODY_MARKER}`);
      },
      status: 502,
      code: 'AI_PROVIDER_NETWORK',
    },
  ];

  for (const testCase of cases) {
    it(`${testCase.label} → ${testCase.status} ${testCase.code}; ключ/VIN/запрос/тело провайдера не эхом`, async () => {
      const { app, fetchSpy, loader } = await createCrmApp({ respond: testCase.respond });
      try {
        const response = await postSelection(app, VALID_VIN_PAYLOAD);
        expect(response.statusCode).toBe(testCase.status);
        const body = response.json() as ErrorEnvelope;
        expect(body.error.code).toBe(testCase.code);
        expect(body.error.message).toBeTruthy();
        const serialized = JSON.stringify(body);
        expect(serialized).not.toContain(KEY);
        expect(serialized).not.toContain(PROVIDER_BODY_MARKER);
        expect(serialized).not.toContain(VIN);
        expect(serialized).not.toContain('масляный фильтр');
        expect(serialized).not.toContain('SECRET_ENVELOPE');
        expect(fetchSpy.calls).toHaveLength(1);
        expect(loader.calls).toHaveLength(0);
      } finally {
        await app.close();
      }
    });
  }

  it('таймаут DeepSeek → 504 AI_TIMEOUT (env AI_PARTS_TIMEOUT_MS=1000)', async () => {
    const { app, fetchSpy } = await createCrmApp({
      env: { AI_PARTS_TIMEOUT_MS: '1000' },
      respond: () => new Promise<Response>(() => undefined),
    });
    try {
      const started = Date.now();
      const response = await postSelection(app, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(504);
      const body = response.json() as ErrorEnvelope;
      expect(body.error.code).toBe('AI_TIMEOUT');
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(fetchSpy.calls).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/ai-selection: лимиты и приватность логов', () => {
  it('rate limit 5/мин на сотрудника по user.id: 6-й запрос → 429 RATE_LIMITED, DeepSeek больше не вызывается; другой сотрудник не затронут', async () => {
    const { app, fakeDb, fetchSpy, loader } = await createCrmApp();
    try {
      fakeDb.as('owner', OWNER_ID);
      for (let index = 1; index <= 5; index += 1) {
        const response = await postSelection(app, VALID_VIN_PAYLOAD);
        expect(response.statusCode, `запрос ${index}`).toBe(200);
      }
      const sixth = await postSelection(app, VALID_VIN_PAYLOAD);
      expect(sixth.statusCode).toBe(429);
      const body = sixth.json() as ErrorEnvelope;
      expect(body.error.code).toBe('RATE_LIMITED');
      expect(fetchSpy.calls).toHaveLength(5);
      expect(loader.calls).toHaveLength(5);

      // Другой сотрудник с того же IP — отдельный bucket (ключ = user.id, не IP).
      fakeDb.as('manager', MANAGER_ID);
      const other = await postSelection(app, VALID_VIN_PAYLOAD);
      expect(other.statusCode).toBe(200);
      expect(fetchSpy.calls).toHaveLength(6);
      expect(loader.calls).toHaveLength(6);
    } finally {
      await app.close();
    }
  });

  it('status rate limit 60/мин на сотрудника: 61-й GET → 429 RATE_LIMITED, без сети', async () => {
    const { app, fetchSpy } = await createCrmApp();
    try {
      for (let index = 1; index <= 60; index += 1) {
        const response = await getStatus(app);
        expect(response.statusCode, `запрос ${index}`).toBe(200);
      }
      const sixtyFirst = await getStatus(app);
      expect(sixtyFirst.statusCode).toBe(429);
      expect((sixtyFirst.json() as ErrorEnvelope).error.code).toBe('RATE_LIMITED');
      expect(fetchSpy.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('bodyLimit 13 МиБ: тело больше лимита → 413 PAYLOAD_TOO_LARGE без обработки фото и без DeepSeek', async () => {
    const { app, fetchSpy, loader } = await createCrmApp();
    try {
      const huge = 'A'.repeat(13 * 1024 * 1024 + 1024);
      const response = await postSelection(app, {
        inputType: 'photo',
        image: { mediaType: 'image/png', dataBase64: huge },
        query: 'колодки',
        consent: true,
      });
      expect(response.statusCode).toBe(413);
      const body = response.json() as ErrorEnvelope;
      expect(body.error.code).toBe('PAYLOAD_TOO_LARGE');
      expect(body.error.message).not.toContain('AAAA');
      expect(fetchSpy.calls).toHaveLength(0);
      expect(loader.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('логи: только requestId/code/durationMs/tokens/actorUserId; без ключа, VIN, запроса, промпта, ответа модели, фото и тела провайдера', async () => {
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(String(chunk));
        callback();
      },
    });
    const png = await sharp({ create: { width: 12, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .png()
      .toBuffer();
    const pngBase64 = png.toString('base64');

    let callIndex = 0;
    const { app } = await createCrmApp({
      env: { LOG_LEVEL: 'info' },
      logger: { ...buildRequestLoggerOptions('info'), stream },
      offers: { 'BOSCH|F-1': [offer({ name: 'Фильтр Bosch F-1' })] },
      respond: () => {
        callIndex += 1;
        if (callIndex === 2) {
          return new Response(`{"error":"${PROVIDER_BODY_MARKER}"}`, { status: 500 });
        }
        return completionResponse(
          JSON.stringify({
            vehicle: { vin: VIN, make: 'Honda', model: 'Accord', year: 2009, confidence: 'high' },
        items: [{ brand: 'BOSCH', article: 'F-1', kind: 'oem', reason: MODEL_OUTPUT_MARKER, confidence: 'high' }],
            warnings: [`Сомнение ${MODEL_OUTPUT_MARKER}`],
          }),
        );
      },
    });
    const queryMarker = 'QUERY_PRIVATE_MARKER_колодки';
    let okBody: { requestId: string };
    try {
      const okResponse = await postSelection(app, { ...VALID_VIN_PAYLOAD, query: queryMarker });
      expect(okResponse.statusCode).toBe(200);
      okBody = okResponse.json() as { requestId: string };

      const errorResponse = await postSelection(app, { ...VALID_VIN_PAYLOAD, query: queryMarker });
      expect(errorResponse.statusCode).toBe(502);

      const photoResponse = await postSelection(app, {
        inputType: 'photo',
        image: { mediaType: 'image/png', dataBase64: pngBase64 },
        query: queryMarker,
        consent: true,
      });
      expect(photoResponse.statusCode).toBe(200);
    } finally {
      await app.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 50));

    const logs = chunks.join('');
    expect(logs.length).toBeGreaterThan(0);

    const entries = logs
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    const okEntries = entries.filter((entry) => entry['code'] === 'CRM_AI_SELECTION_OK');
    expect(okEntries).toHaveLength(2);
    const okEntry = okEntries.find((entry) => entry['requestId'] === okBody.requestId);
    expect(okEntry).toMatchObject({
      code: 'CRM_AI_SELECTION_OK',
      requestId: okBody.requestId,
      actorUserId: OWNER_ID,
      promptTokens: 9,
      completionTokens: 13,
    });
    expect(typeof okEntry?.['durationMs']).toBe('number');

    const failedEntry = entries.find((entry) => entry['code'] === 'AI_PROVIDER_UNAVAILABLE');
    expect(failedEntry).toBeDefined();
    expect(failedEntry).toMatchObject({ actorUserId: OWNER_ID });
    expect(String(failedEntry?.['requestId'])).toMatch(/^[0-9a-f-]{36}$/u);
    expect(typeof failedEntry?.['durationMs']).toBe('number');

    // Секреты/чувствительные данные не попали в логи ни в каком виде.
    expect(logs).not.toContain(KEY);
    expect(logs).not.toContain(VIN);
    expect(logs).not.toContain(queryMarker);
    expect(logs).not.toContain(MODEL_OUTPUT_MARKER);
    expect(logs).not.toContain(PROVIDER_BODY_MARKER);
    expect(logs).not.toContain(pngBase64.slice(0, 48));
    expect(logs).not.toContain('data:image/jpeg;base64');
    expect(logs).not.toContain('data:image/png;base64');
    expect(logs).not.toContain(SESSION_TOKEN);
    expect(logs).not.toContain(CSRF_TOKEN);
    // В success-логе ровно разрешённые поля метрик (плюс стандартные поля pino/reqId).
    for (const entry of okEntries) {
      expect(entry).toMatchObject({
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
        code: 'CRM_AI_SELECTION_OK',
        actorUserId: OWNER_ID,
      });
      expect(Object.keys(entry)).not.toEqual(expect.arrayContaining(['query', 'vin', 'body', 'headers']));
    }
  });
});

describe('POST /api/v1/ai-selection: только оригиналы и аналоги FAPI', () => {
  it('non-OEM позиция отбрасывается с AI_NON_OEM_FILTERED_WARNING; remaining OEM получает exact-оффер и analogGroup', async () => {
    const { app, toolkitOptions, loader } = await createCrmApp({
      respond: () =>
        completionResponse(
          modelContent({
            items: [
              {
                brand: 'HONDA',
                article: '51601-SDN-A02',
                kind: 'oem',
                reason: 'Оригинальный передний амортизатор Honda',
                confidence: 'high',
              },
              { brand: 'KYB', article: '341001', kind: 'aftermarket', reason: 'аналог', confidence: 'medium' },
            ],
          }),
        ),
      offers: {
        'HONDA|51601-SDN-A02': [
          offer({
            brand: 'HONDA',
            article: '51601-SDN-A02',
            name: 'Оригинальный амортизатор Honda 51601-SDN-A02',
            retailPriceKopecks: 23_000,
            isOriginal: false,
          }),
          offer({
            brand: 'KYB',
            article: '341001',
            name: 'Аналог KYB 341001',
            retailPriceKopecks: 7_000,
            isOriginal: true,
          }),
        ],
      },
    });
    try {
      const response = await postSelection(app, {
        inputType: 'vin',
        vin: VIN,
        query: 'передние амортизаторы',
        consent: true,
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as Record<string, any>;
      expect(body['items']).toHaveLength(1);
      expect(body['items'][0]).toMatchObject({
        id: 'ai-1',
        brand: 'HONDA',
        article: '51601-SDN-A02',
        kind: 'oem',
        name: 'Оригинальный амортизатор Honda 51601-SDN-A02',
        reason: 'Оригинальный передний амортизатор Honda',
      });
      expect(body['items'][0]['offers']).toHaveLength(1);
      expect(body['items'][0]['offers'][0]).toMatchObject({ brand: 'HONDA', article: '51601-SDN-A02' });
      expect(body['items'][0]['bestOffer']['retailPriceKopecks']).toBe(23_000);
      expect(body['warnings']).toEqual([AI_NON_OEM_FILTERED_WARNING]);
      expect(loader.calls).toEqual([{ brand: 'HONDA', article: '51601-SDN-A02' }]);
      expect(toolkitOptions).toHaveLength(1);
      expect(toolkitOptions[0]!.companyId).toBe(COMPANY_ID);
      expect(toolkitOptions[0]!.companyId).not.toBe(SITE_COMPANY_ID);
      expect(body['analogGroups']).toHaveLength(1);
      expect(body['analogGroups'][0]).toMatchObject({
        id: 'analog-1',
        itemId: 'ai-1',
        brand: 'HONDA',
        article: '51601-SDN-A02',
        name: 'Оригинальный амортизатор Honda 51601-SDN-A02',
        reason: 'Оригинальный передний амортизатор Honda',
        confidence: 'high',
        analogsStatus: 'ready',
        analogs: [],
        analogsTotal: 0,
        analogsTruncated: false,
      });
      expect(body['research']).toMatchObject({
        steps: 1,
        toolCalls: 1,
        toolsUsed: ['decode_vin', 'fapi_get_crosses'],
        fapiCredits: 0,
      });
      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain('KYB');
      expect(serialized).not.toContain(VIN);
      expect(serialized).not.toContain(KEY);
      expect(serialized).not.toContain(COMPANY_ID);
    } finally {
      await app.close();
    }
  });
});

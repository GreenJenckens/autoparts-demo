import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import { loadEnv, type Env } from '@autopartsdemo/config';
import type { Database } from '@autopartsdemo/db';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.js';
import {
  AI_NO_CANDIDATES_WARNING,
  AI_NO_OFFERS_WARNING,
  AI_NON_OEM_FILTERED_WARNING,
  AI_PARTIAL_OFFERS_WARNING,
  AI_PHOTO_MAX_BASE64_LENGTH,
} from '../services/ai-selection/config.js';
import type { DeepSeekFetch, DeepSeekRequestInit } from '../services/ai-selection/deepseek.js';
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
 * Маршрут ИИ-подбора через реальный buildApp/inject, но БЕЗ реальной БД и сети:
 * - site-auth читает покупателя из минимального fake-db (только цепочка select().from().innerJoin().where().limit());
 * - DeepSeek fetch и загрузчик офферов инжектируются фейками;
 * - никаких обращений к PostgreSQL, DeepSeek или поставщикам.
 */

const KEY = 'sk-synthetic-route-key';
const VIN = '000DEMAA5T0000001';
const VIN_MASKED = '000D•••••••••0001';
const MODEL_NAME_MARKER = 'ИИ-НАЗВАНИЕ-НЕЛЬЗЯ';
const MODEL_OUTPUT_MARKER = 'МОДЕЛЬ_ОТВЕТ_МАРКЕР';
const PROVIDER_BODY_MARKER = 'PROVIDER_SENSITIVE_DETAIL_42';

function makeEnv(overrides: Record<string, string | undefined> = {}): Env {
  return loadEnv({
    AI_PARTS_ENABLED: "true",
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://127.0.0.1:5433/autopartsdemo',
    LOG_LEVEL: 'silent',
    SITE_ORIGIN: 'http://127.0.0.1:5174',
    CRM_ORIGIN: 'http://127.0.0.1:5173',
    SITE_COMPANY_ID: '00000000-0000-4000-8000-000000000001',
    DEEPSEEK_API_KEY: KEY,
    ...overrides,
  });
}

interface FakeDb {
  readonly db: Database;
  readonly queries: () => number;
}

/** Минимальный fake-db: отвечает на запрос site-auth и считает число обращений (любая запись упала бы). */
function createFakeSiteDb(nextCustomerId: () => string): FakeDb {
  let queries = 0;
  const db = {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: () => ({
            limit: async () => {
              queries += 1;
              return [{ customer: { id: nextCustomerId() } }];
            },
          }),
        }),
      }),
    }),
  };
  return { db: db as unknown as Database, queries: () => queries };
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
      id: 'chatcmpl-route',
      choices: [{ index: 0, message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 9, completion_tokens: 13 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function messageResponse(
  message: Record<string, unknown>,
  usage: unknown = { prompt_tokens: 9, completion_tokens: 13 },
): Response {
  const isToolTurn = Array.isArray(message['tool_calls']) && message['tool_calls'].length > 0;
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-route-agent',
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

type FakeSiteToolHandler = (
  args: Record<string, unknown>,
  callIndex: number,
) => AiToolExecution | Promise<AiToolExecution>;

/** Фейковый toolkit без сети: определения 5 инструментов, decode_vin по умолчанию — успешный. */
function createFakeSiteToolkit(handlers: Record<string, FakeSiteToolHandler> = {}): {
  readonly toolkit: AiToolkit;
  readonly calls: Array<{ name: string; args: unknown; callIndex: number }>;
} {
  const calls: Array<{ name: string; args: unknown; callIndex: number }> = [];
  const definitions: AiToolDefinition[] = FAKE_TOOL_NAMES.map((name) => ({
    type: 'function',
    function: { name, description: `Инструмент ${name}`, parameters: { type: 'object', properties: {} } },
  }));
  const withDefault: Record<string, FakeSiteToolHandler> = {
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

interface AiApp {
  readonly app: FastifyInstance;
  readonly env: Env;
  readonly db: FakeDb;
  readonly toolkitOptions: AiToolkitOptions[];
}

async function createAiApp(options: {
  env?: Record<string, string | undefined>;
  fetchImpl?: DeepSeekFetch;
  loadOffers?: SiteOffersLoader;
  customerId?: string | (() => string);
  logger?: AppDeps['logger'];
  toolkitFactory?: (options: AiToolkitOptions) => AiToolkit;
  aiToolFetch?: typeof fetch;
  analogsLoader?: AiAnalogsLoader;
} = {}): Promise<AiApp> {
  const env = makeEnv(options.env);
  let seq = 0;
  const nextCustomerId =
    typeof options.customerId === 'function'
      ? options.customerId
      : options.customerId !== undefined
        ? () => options.customerId as string
        : () => `cust-${++seq}-${randomUUID()}`;
  const db = createFakeSiteDb(nextCustomerId);
  const toolkitOptions: AiToolkitOptions[] = [];
  const baseToolkitFactory = options.toolkitFactory ?? (() => createFakeSiteToolkit().toolkit);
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
    db: db.db,
    logger: options.logger ?? false,
    deepseekFetch: options.fetchImpl ?? fakeFetch().fetchImpl,
    aiOffersLoader: options.loadOffers ?? (async () => offersResult([])),
    aiToolkitFactory: (factoryOptions) => {
      toolkitOptions.push(factoryOptions);
      return baseToolkitFactory(factoryOptions);
    },
    ...(options.aiToolFetch === undefined ? {} : { aiToolFetch: options.aiToolFetch }),
    aiAnalogsLoader: options.analogsLoader ?? defaultAnalogsLoader,
  });
  return { app, env, db, toolkitOptions };
}

async function csrfToken(app: FastifyInstance): Promise<string> {
  const response = await app.inject({ method: 'GET', url: '/api/site/v1/auth/csrf' });
  expect(response.statusCode).toBe(204);
  const token = response.cookies.find((cookie) => cookie.name === 'site_csrf')?.value;
  if (token === undefined) throw new Error('site_csrf не выдан');
  return token;
}

interface PostOptions {
  readonly session?: boolean;
  readonly csrf?: boolean;
}

async function postAi(
  app: FastifyInstance,
  token: string,
  payload: unknown,
  options: PostOptions = {},
): Promise<ReturnType<FastifyInstance['inject']>> {
  const { session = true, csrf = true } = options;
  const cookies: Record<string, string> = {};
  if (csrf) cookies['site_csrf'] = token;
  if (session) cookies['site_session'] = 'session-token-opaque';
  return app.inject({
    method: 'POST',
    url: '/api/site/v1/ai-selection',
    payload: payload as Record<string, unknown>,
    cookies,
    ...(csrf ? { headers: { 'x-site-csrf-token': token } } : {}),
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

describe('GET /api/site/v1/ai-selection/status', () => {
  it('без ключа: публично, 200, available:false, точный контракт, без секретов', async () => {
    const { app } = await createAiApp({ env: { DEEPSEEK_API_KEY: undefined } });
    try {
      const response = await app.inject({ method: 'GET', url: '/api/site/v1/ai-selection/status' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        available: false,
        model: 'deepseek-flash',
        modelLabel: 'DeepSeek Flash 4.1',
        inputModes: ['vin', 'photo'],
        photo: { maxBytes: 8_388_608, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] },
        query: { minLength: 2, maxLength: 300 },
      });
      expect(response.body).not.toMatch(/sk-|DEEPSEEK_API_KEY|apiKey/u);
    } finally {
      await app.close();
    }
  });

  it('с ключом: available:true; ключ и base URL не отдаются', async () => {
    const { app } = await createAiApp({ env: { DEEPSEEK_BASE_URL: 'https://gateway.example.test/v1' } });
    try {
      const response = await app.inject({ method: 'GET', url: '/api/site/v1/ai-selection/status' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ available: true, model: 'deepseek-flash' });
      expect(response.body).not.toContain(KEY);
      expect(response.body).not.toContain('gateway.example.test');
      expect(response.body).not.toContain('baseUrl');
    } finally {
      await app.close();
    }
  });

  it('AI_PARTS_ENABLED=false и невалидный base URL → available:false', async () => {
    for (const env of [
      { AI_PARTS_ENABLED: 'false' },
      { DEEPSEEK_BASE_URL: 'http://api.deepseek.com' },
      { DEEPSEEK_BASE_URL: 'https://demo-user:fixture-only@example.test' },
      { DEEPSEEK_BASE_URL: 'https://api.deepseek.com?x=1' },
      { DEEPSEEK_BASE_URL: 'not a url' },
    ]) {
      const { app } = await createAiApp({ env });
      try {
        const response = await app.inject({ method: 'GET', url: '/api/site/v1/ai-selection/status' });
        expect(response.statusCode, JSON.stringify(env)).toBe(200);
        expect(response.json(), JSON.stringify(env)).toMatchObject({ available: false });
      } finally {
        await app.close();
      }
    }
  });

  it('model из env отражается в status; modelLabel всегда DeepSeek Flash 4.1', async () => {
    const { app } = await createAiApp({ env: { DEEPSEEK_MODEL: 'deepseek-flash' } });
    try {
      const response = await app.inject({ method: 'GET', url: '/api/site/v1/ai-selection/status' });
      expect(response.json()).toMatchObject({ available: true, model: 'deepseek-flash', modelLabel: 'DeepSeek Flash 4.1' });
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/site/v1/ai-selection: доступ и CSRF', () => {
  it('гость с CSRF, но без сессии покупателя → 401 UNAUTHORIZED, DeepSeek не вызывается', async () => {
    const fetchSpy = fakeFetch();
    const loader = fakeLoader({ 'BOSCH|F-1': [offer()] });
    const { app } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl, loadOffers: loader.loadOffers });
    try {
      const token = await csrfToken(app);
      const response = await postAi(app, token, VALID_VIN_PAYLOAD, { session: false });
      expect(response.statusCode).toBe(401);
      const body = response.json() as ErrorEnvelope;
      expect(body.error.code).toBe('UNAUTHORIZED');
      expect(Object.keys(body.error)).toEqual(expect.arrayContaining(['code', 'message', 'requestId']));
      expect(fetchSpy.calls).toHaveLength(0);
      expect(loader.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('без site-CSRF (гость или с сессией) → 403 FORBIDDEN до обработчика', async () => {
    const fetchSpy = fakeFetch();
    const { app } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl });
    try {
      const guest = await postAi(app, '', VALID_VIN_PAYLOAD, { session: false, csrf: false });
      expect(guest.statusCode).toBe(403);
      expect((guest.json() as ErrorEnvelope).error.code).toBe('FORBIDDEN');

      const withSession = await postAi(app, '', VALID_VIN_PAYLOAD, { session: true, csrf: false });
      expect(withSession.statusCode).toBe(403);

      const token = await csrfToken(app);
      const wrongHeader = await app.inject({
        method: 'POST',
        url: '/api/site/v1/ai-selection',
        payload: VALID_VIN_PAYLOAD,
        cookies: { site_csrf: token, site_session: 's' },
        headers: { 'x-site-csrf-token': 'другой-токен' },
      });
      expect(wrongHeader.statusCode).toBe(403);
      expect(fetchSpy.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('произвольная cookie (без site_session) не авторизует: 401, DeepSeek не вызывается', async () => {
    const fetchSpy = fakeFetch();
    const { app } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl });
    try {
      const token = await csrfToken(app);
      const response = await app.inject({
        method: 'POST',
        url: '/api/site/v1/ai-selection',
        payload: VALID_VIN_PAYLOAD,
        cookies: { site_csrf: token, some_other_cookie: 'opaque' },
        headers: { 'x-site-csrf-token': token },
      });
      expect(response.statusCode).toBe(401);
      expect(fetchSpy.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/site/v1/ai-selection: строгая валидация тела', () => {
  it('consent/лишние поля/неверные VIN и query → 400 VALIDATION_ERROR до вызова DeepSeek', async () => {
    const fetchSpy = fakeFetch();
    const loader = fakeLoader({ 'BOSCH|F-1': [offer()] });
    const { app, db } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl, loadOffers: loader.loadOffers });
    try {
      const token = await csrfToken(app);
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
      ];

      for (const [label, payload] of invalidPayloads) {
        const response = await postAi(app, token, payload);
        expect(response.statusCode, label).toBe(400);
        const body = response.json() as ErrorEnvelope;
        expect(body.error.code, label).toBe('VALIDATION_ERROR');
        expect(body.error.requestId, label).toBeTruthy();
      }

      expect(fetchSpy.calls).toHaveLength(0);
      expect(loader.calls).toHaveLength(0);
      // Каждый авторизованный запрос — ровно один SELECT site-auth; других обращений к БД нет.
      expect(db.queries()).toBe(invalidPayloads.length);
    } finally {
      await app.close();
    }
  });

  it('невалидное фото → 400 AI_PHOTO_INVALID / VALIDATION_ERROR, DeepSeek и поставщики не вызываются', async () => {
    const fetchSpy = fakeFetch();
    const loader = fakeLoader({ 'BOSCH|F-1': [offer()] });
    const { app } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl, loadOffers: loader.loadOffers });
    try {
      const token = await csrfToken(app);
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
      for (const [label, payload] of photoInvalidPayloads) {
        const response = await postAi(app, token, payload);
        expect(response.statusCode, label).toBe(400);
        expect((response.json() as ErrorEnvelope).error.code, label).toBe('AI_PHOTO_INVALID');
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
        const response = await postAi(app, token, payload);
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

describe('POST /api/site/v1/ai-selection: без ключа/выключено → 503', () => {
  it('без ключа, AI_PARTS_ENABLED=false и невалидный base URL: 503 AI_NOT_CONFIGURED без сети/поставщиков', async () => {
    for (const env of [
      { DEEPSEEK_API_KEY: undefined },
      { AI_PARTS_ENABLED: 'false' },
      { DEEPSEEK_BASE_URL: 'http://api.deepseek.com' },
      { DEEPSEEK_BASE_URL: 'https://demo-user:fixture-only@example.test' },
    ]) {
      const fetchSpy = fakeFetch();
      const loader = fakeLoader({ 'BOSCH|F-1': [offer()] });
      const { app, db } = await createAiApp({ env, fetchImpl: fetchSpy.fetchImpl, loadOffers: loader.loadOffers });
      try {
        const token = await csrfToken(app);
        const response = await postAi(app, token, VALID_VIN_PAYLOAD);
        expect(response.statusCode, JSON.stringify(env)).toBe(503);
        const body = response.json() as ErrorEnvelope;
        expect(body.error.code).toBe('AI_NOT_CONFIGURED');
        expect(body.error.message).toMatch(/временно недоступен/iu);
        expect(JSON.stringify(body)).not.toContain(KEY);
        expect(fetchSpy.calls).toHaveLength(0);
        expect(loader.calls).toHaveLength(0);
        expect(db.queries()).toBe(1);
      } finally {
        await app.close();
      }
    }
  });
});

describe('POST /api/site/v1/ai-selection: успешный VIN-подбор через buildApp', () => {
  it('200 DTO; исходящий запрос к DeepSeek корректен; name/цены только из офферов; секреты не утекли', async () => {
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
    const { app, db } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl, loadOffers: loader.loadOffers });
    try {
      const token = await csrfToken(app);
      const response = await postAi(app, token, {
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

      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain(VIN);
      expect(serialized).not.toContain('000DEMAD9T0000004');
      expect(serialized).not.toContain(KEY);
      expect(serialized).not.toContain(MODEL_NAME_MARKER);
      expect(serialized).not.toContain('"usage"');

      expect(fetchSpy.calls).toHaveLength(1);
      const call = fetchSpy.calls[0]!;
      expect(call.url).toBe('https://api.deepseek.com/chat/completions');
      expect(call.init.method).toBe('POST');
      expect(call.init.redirect).toBe('manual');
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
      expect(call.init.headers['Authorization']).toBe(`Bearer ${KEY}`);
      expect(call.init.headers['Content-Type']).toBe('application/json');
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
      expect(payload['user']).toMatch(/^[a-f0-9]{32}$/u);
      const messages = payload['messages'] as Array<{ role: string; content: string }>;
      expect(messages).toHaveLength(2);
      expect(messages[0]?.role).toBe('system');
      expect(messages[0]?.content).toContain('JSON');
      expect(messages[1]?.role).toBe('user');
      expect(messages[1]?.content).toContain(VIN);
      expect(messages[1]?.content).toContain('масляный фильтр');
      expect(call.init.body).not.toContain(KEY);

      expect(loader.calls).toEqual([
        { brand: 'BOSCH', article: 'F-1' },
        { brand: 'TOYOTA', article: '04152-YZZA1' },
      ]);
      expect(db.queries()).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('фото: PNG пережимается в JPEG в памяти, image_url = data:image/jpeg;base64,… detail high, VIN маскируется', async () => {
    const png = await sharp({ create: { width: 60, height: 40, channels: 3, background: { r: 200, g: 10, b: 10 } } })
      .png()
      .toBuffer();
    const pngBase64 = png.toString('base64');
    const fetchSpy = fakeFetch(() => completionResponse(modelContent()));
    const loader = fakeLoader({ 'BOSCH|F-1': [offer()] });
    const { app, db } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl, loadOffers: loader.loadOffers });
    try {
      const token = await csrfToken(app);
      const response = await postAi(app, token, {
        inputType: 'photo',
        image: { mediaType: 'image/png', dataBase64: pngBase64 },
        query: 'колодки передние',
        consent: true,
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as Record<string, any>;
      expect(body).toMatchObject({
        inputType: 'photo',
        query: 'колодки передние',
        vehicle: { vinMasked: VIN_MASKED, make: 'Honda' },
      });
      expect(body['items']).toHaveLength(1);
      expect(body['items'][0]).toMatchObject({ name: 'Фильтр Bosch F-1', bestOffer: { retailPriceKopecks: 10_000 } });
      expect(JSON.stringify(body)).not.toContain(VIN);
      expect(JSON.stringify(body)).not.toContain(KEY);

      expect(fetchSpy.calls).toHaveLength(1);
      const call = fetchSpy.calls[0]!;
      expect(call.url).toBe('https://api.deepseek.com/chat/completions');
      expect(call.init.headers['Authorization']).toBe(`Bearer ${KEY}`);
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
      expect(sentBase64).not.toBe(pngBase64);
      const sentJpeg = Buffer.from(sentBase64, 'base64');
      expect(sentJpeg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
      const meta = await sharp(sentJpeg).metadata();
      expect(meta).toMatchObject({ format: 'jpeg', width: 60, height: 40 });
      expect(meta.exif).toBeUndefined();

      const textPart = parts.find((part) => part['type'] === 'text');
      expect(textPart?.['text']).toContain('колодки передние');
      // В фото-режиме сырой VIN в текстовую часть промпта не добавляется.
      expect(JSON.stringify(payload.messages)).not.toContain(VIN);

      expect(loader.calls).toEqual([{ brand: 'BOSCH', article: 'F-1' }]);
      expect(db.queries()).toBe(1);
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/site/v1/ai-selection: офферы, предупреждения и сбои поставщиков', () => {
  it('все офферы пустые → 200 items:[] + AI_NO_OFFERS_WARNING', async () => {
    const fetchSpy = fakeFetch();
    const loader = fakeLoader({});
    const { app } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl, loadOffers: loader.loadOffers });
    try {
      const token = await csrfToken(app);
      const response = await postAi(app, token, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(200);
      const body = response.json() as { items: unknown[]; warnings: string[] };
      expect(body.items).toEqual([]);
      expect(body.warnings).toContain(AI_NO_OFFERS_WARNING);
    } finally {
      await app.close();
    }
  });

  it('нет кандидатов от ИИ → 200 items:[] + AI_NO_CANDIDATES_WARNING, загрузчик не вызывается', async () => {
    const fetchSpy = fakeFetch(() => completionResponse(modelContent({ items: [] })));
    const loader = fakeLoader({ 'BOSCH|F-1': [offer()] });
    const { app } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl, loadOffers: loader.loadOffers });
    try {
      const token = await csrfToken(app);
      const response = await postAi(app, token, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(200);
      const body = response.json() as { items: unknown[]; warnings: string[] };
      expect(body.items).toEqual([]);
      expect(body.warnings).toContain(AI_NO_CANDIDATES_WARNING);
      expect(loader.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('частичный сбой загрузчика → 200, только подтверждённые офферами позиции + AI_PARTIAL_OFFERS_WARNING', async () => {
    const fetchSpy = fakeFetch(() =>
      completionResponse(
        modelContent({
          items: [
        { brand: 'BOSCH', article: 'F-1', kind: 'oem', reason: 'раз', confidence: 'high' },
        { brand: 'MANN', article: 'F-2', kind: 'oem', reason: 'два', confidence: 'medium' },
          ],
        }),
      ),
    );
    const loader = fakeLoader({ 'BOSCH|F-1': [offer()], 'MANN|F-2': 'throw' });
    const { app } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl, loadOffers: loader.loadOffers });
    try {
      const token = await csrfToken(app);
      const response = await postAi(app, token, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(200);
      const body = response.json() as { items: Array<{ brand: string }>; warnings: string[] };
      expect(body.items.map((item) => item.brand)).toEqual(['BOSCH']);
      expect(body.warnings).toContain(AI_PARTIAL_OFFERS_WARNING);
      expect(JSON.stringify(body)).not.toContain(PROVIDER_BODY_MARKER);
    } finally {
      await app.close();
    }
  });

  it('все проверки поставщиков упали → 503 AI_SUPPLIER_CHECK_FAILED, без деталей ошибок', async () => {
    const fetchSpy = fakeFetch();
    const loader = fakeLoader({ 'BOSCH|F-1': 'throw' });
    const { app } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl, loadOffers: loader.loadOffers });
    try {
      const token = await csrfToken(app);
      const response = await postAi(app, token, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(503);
      const body = response.json() as ErrorEnvelope;
      expect(body.error.code).toBe('AI_SUPPLIER_CHECK_FAILED');
      expect(JSON.stringify(body)).not.toContain(PROVIDER_BODY_MARKER);
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/site/v1/ai-selection: ошибки провайдера → безопасные коды', () => {
  const cases: ReadonlyArray<{
    readonly label: string;
    readonly respond: () => Response | Promise<Response>;
    readonly status: number;
    readonly code: string;
  }> = [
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
    { label: 'invalid envelope', respond: () => new Response('not json SECRET_ENVELOPE', { status: 200 }), status: 502, code: 'AI_INVALID_RESPONSE' },
    {
      label: 'empty content',
      respond: () => new Response(JSON.stringify({ choices: [{ message: { content: '   ' } }] }), { status: 200 }),
      status: 502,
      code: 'AI_INVALID_RESPONSE',
    },
    {
      label: 'content not schema',
      respond: () => completionResponse(JSON.stringify({ vehicle: {}, items: 'нет', warnings: [] })),
      status: 502,
      code: 'AI_INVALID_RESPONSE',
    },
  ];

  for (const testCase of cases) {
    it(`${testCase.label} → ${testCase.status} ${testCase.code}; ключ/VIN/запрос/тело провайдера не эхом`, async () => {
      const fetchSpy = fakeFetch(testCase.respond);
      const loader = fakeLoader({ 'BOSCH|F-1': [offer()] });
      const { app } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl, loadOffers: loader.loadOffers });
      try {
        const token = await csrfToken(app);
        const response = await postAi(app, token, VALID_VIN_PAYLOAD);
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
    const fetchSpy = fakeFetch(() => new Promise<Response>(() => undefined));
    const { app } = await createAiApp({
      env: { AI_PARTS_TIMEOUT_MS: '1000' },
      fetchImpl: fetchSpy.fetchImpl,
    });
    try {
      const token = await csrfToken(app);
      const started = Date.now();
      const response = await postAi(app, token, VALID_VIN_PAYLOAD);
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

describe('POST /api/site/v1/ai-selection: лимиты и приватность логов', () => {
  it('rate limit 5/мин на покупателя: 6-й запрос → 429 RATE_LIMITED, DeepSeek больше не вызывается', async () => {
    const fetchSpy = fakeFetch();
    const loader = fakeLoader({ 'BOSCH|F-1': [offer()] });
    const { app } = await createAiApp({
      customerId: 'customer-rate-limit',
      fetchImpl: fetchSpy.fetchImpl,
      loadOffers: loader.loadOffers,
    });
    try {
      const token = await csrfToken(app);
      for (let index = 1; index <= 5; index += 1) {
        const response = await postAi(app, token, VALID_VIN_PAYLOAD);
        expect(response.statusCode, `запрос ${index}`).toBe(200);
      }
      const sixth = await postAi(app, token, VALID_VIN_PAYLOAD);
      expect(sixth.statusCode).toBe(429);
      const body = sixth.json() as ErrorEnvelope;
      expect(body.error.code).toBe('RATE_LIMITED');
      expect(fetchSpy.calls).toHaveLength(5);
      expect(loader.calls).toHaveLength(5);
    } finally {
      await app.close();
    }
  });

  it('bodyLimit 13 МиБ: тело больше лимита → 413 PAYLOAD_TOO_LARGE без обработки фото и без DeepSeek', async () => {
    const fetchSpy = fakeFetch();
    const loader = fakeLoader({ 'BOSCH|F-1': [offer()] });
    const { app } = await createAiApp({ fetchImpl: fetchSpy.fetchImpl, loadOffers: loader.loadOffers });
    try {
      const token = await csrfToken(app);
      const huge = 'A'.repeat(13 * 1024 * 1024 + 1024);
      const response = await postAi(app, token, {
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

  it('логи не содержат ключ, VIN, текст запроса, промпт/ответ модели, фото и тело провайдера', async () => {
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(String(chunk));
        callback();
      },
    });
    let callIndex = 0;
    const fetchSpy = fakeFetch(() => {
      callIndex += 1;
      if (callIndex === 1) {
        return completionResponse(
          JSON.stringify({
            vehicle: { vin: VIN, make: 'Honda', model: 'Accord', year: 2009, confidence: 'high' },
        items: [{ brand: 'BOSCH', article: 'F-1', kind: 'oem', reason: MODEL_OUTPUT_MARKER, confidence: 'high' }],
            warnings: [`Сомнение ${MODEL_OUTPUT_MARKER}`],
          }),
        );
      }
      return new Response(`{"error":"${PROVIDER_BODY_MARKER}"}`, { status: 500 });
    });
    const loader = fakeLoader({ 'BOSCH|F-1': [offer({ name: 'Фильтр Bosch F-1' })] });
    const { app } = await createAiApp({
      env: { LOG_LEVEL: 'info' },
      logger: { level: 'info', stream },
      fetchImpl: fetchSpy.fetchImpl,
      loadOffers: loader.loadOffers,
    });
    const queryMarker = 'QUERY_PRIVATE_MARKER_колодки';
    try {
      const token = await csrfToken(app);
      const okResponse = await postAi(app, token, { ...VALID_VIN_PAYLOAD, query: queryMarker });
      expect(okResponse.statusCode).toBe(200);
      const okBody = okResponse.json() as { requestId: string };

      const errorResponse = await postAi(app, token, { ...VALID_VIN_PAYLOAD, query: queryMarker });
      expect(errorResponse.statusCode).toBe(502);
    } finally {
      await app.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    const logs = chunks.join('');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).not.toContain(KEY);
    expect(logs).not.toContain(VIN);
    expect(logs).not.toContain(queryMarker);
    expect(logs).not.toContain(MODEL_OUTPUT_MARKER);
    expect(logs).not.toContain(PROVIDER_BODY_MARKER);
    // Безопасные поля для аудита в логах есть.
    expect(logs).toContain('AI_SELECTION_OK');
    expect(logs).toMatch(/AI_PROVIDER_UNAVAILABLE/u);
  });
});

describe('POST /api/site/v1/ai-selection: агентный цикл с инструментами и research', () => {
  it('VIN: предварительный decode_vin → tool_calls (web_search, check_offers) → финальный JSON; research в ответе, reasoningTokens в логах', async () => {
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(String(chunk));
        callback();
      },
    });
    const searchQuery = 'Honda Accord 2009 передний амортизатор KYB 341001';
    const searchResult = {
      ok: true,
      provider: 'duckduckgo',
      query: searchQuery,
      results: [{ title: 'Каталог KYB', url: 'https://catalog.example/kyb', snippet: 's' }],
      count: 1,
    };
    const offersToolResult = {
      ok: true,
      brand: 'KYB',
      article: '341001',
      availability: 'in_stock',
      offers: [],
      totalOffers: 0,
      photo: false,
      yandexUrl: 'https://yandex.ru/images/search?text=KYB%20341001',
      fetchedAt: new Date(0).toISOString(),
    };
    const responses: Response[] = [
      messageResponse(
        {
          content: null,
          reasoning: 'REASONING_PRIVATE_MARKER: проверю каталог и наличие',
          tool_calls: [
            {
              id: 'call_search',
              index: 0,
              type: 'function',
              function: { name: 'web_search', arguments: JSON.stringify({ query: searchQuery }) },
            },
            {
              id: 'call_offers',
              index: 1,
              type: 'function',
              function: { name: 'check_offers', arguments: JSON.stringify({ brand: 'KYB', article: '341001' }) },
            },
          ],
        },
        { prompt_tokens: 10, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 7 } },
      ),
      messageResponse(
        {
          content: JSON.stringify({
            vehicle: { vin: VIN, make: 'Honda', model: 'Accord', year: 2009, confidence: 'high' },
            items: [
              {
                brand: 'KYB',
                article: '341001',
                kind: 'oem',
                reason: 'Передний газомасляный амортизатор — совпадает тип детали',
                confidence: 'high',
              },
            ],
            warnings: [],
          }),
          reasoning: 'REASONING_PRIVATE_MARKER: финальный ответ',
        },
        { prompt_tokens: 30, completion_tokens: 40, completion_tokens_details: { reasoning_tokens: 5 } },
      ),
    ];
    let responseIndex = 0;
    const fetchSpy = fakeFetch(() => responses[responseIndex++]!);
    const toolCalls: Array<{ name: string; args: unknown; callIndex: number }> = [];
    const toolkitFactory = (): AiToolkit => {
      const fake = createFakeSiteToolkit({
        web_search: () => ({ result: searchResult, trace: { name: 'web_search', ok: true, summary: 'Найдено 1' } }),
        check_offers: () => ({
          result: offersToolResult,
          trace: { name: 'check_offers', ok: true, summary: 'Офферы проверены' },
        }),
      });
      return {
        definitions: fake.toolkit.definitions,
        execute: async (name, args, callIndex) => {
          toolCalls.push({ name, args, callIndex });
          return fake.toolkit.execute(name, args, callIndex);
        },
      };
    };
    const loader = fakeLoader({
      'KYB|341001': [offer({ brand: 'KYB', article: '341001', name: 'Амортизатор KYB 341001 Excel-G' })],
    });
    const { app } = await createAiApp({
      env: { LOG_LEVEL: 'info' },
      logger: { level: 'info', stream },
      fetchImpl: fetchSpy.fetchImpl,
      loadOffers: loader.loadOffers,
      toolkitFactory,
    });
    const query = 'передние амортизаторы';
    try {
      const token = await csrfToken(app);
      const response = await postAi(app, token, { ...VALID_VIN_PAYLOAD, query });
      expect(response.statusCode).toBe(200);
      const body = response.json() as Record<string, any>;
      expect(body['items']).toHaveLength(1);
      expect(body['items'][0]).toMatchObject({
        brand: 'KYB',
        article: '341001',
        name: 'Амортизатор KYB 341001 Excel-G',
      });
      expect(body['research']).toEqual({
        reasoningEnabled: true,
        steps: 2,
        toolCalls: 3,
        toolsUsed: ['decode_vin', 'web_search', 'check_offers', 'fapi_get_crosses'],
        sources: [{ title: 'Каталог KYB', url: 'https://catalog.example/kyb' }],
        reasoningTokens: 12,
        fapiCredits: 0,
      });
      expect(body['research']['toolsUsed']).not.toContain('web_fetch');

      // Сервер сам вызвал decode_vin (callIndex 0), затем исполнены оба tool call из ответа модели.
      expect(toolCalls).toEqual([
        { name: 'decode_vin', args: { vin: VIN }, callIndex: 0 },
        { name: 'web_search', args: { query: searchQuery }, callIndex: 1 },
        { name: 'check_offers', args: { brand: 'KYB', article: '341001' }, callIndex: 2 },
      ]);
      expect(fetchSpy.calls).toHaveLength(2);
      const firstPayload = JSON.parse(fetchSpy.calls[0]!.init.body) as Record<string, any>;
      expect(firstPayload['tools']).toHaveLength(4);
      expect(firstPayload['tool_choice']).toBe('auto');
      expect(firstPayload['thinking']).toEqual({ type: 'enabled' });
      expect(firstPayload['max_tokens']).toBe(4_096);
      expect(firstPayload['response_format']).toBeUndefined();
      const firstUserContent = (firstPayload['messages'] as Array<{ content: string }>)[1]!.content;
      expect(firstUserContent).toContain('<vin_decoder_result>');
      expect(firstUserContent).toContain('Accord');

      const secondPayload = JSON.parse(fetchSpy.calls[1]!.init.body) as Record<string, any>;
      expect(secondPayload['tools']).toHaveLength(4);
      const messages = secondPayload['messages'] as Array<Record<string, any>>;
      expect(messages).toHaveLength(5);
      expect(messages[2]).toMatchObject({
        role: 'assistant',
        content: null,
        reasoning: 'REASONING_PRIVATE_MARKER: проверю каталог и наличие',
      });
      expect(messages[2]!['tool_calls']).toHaveLength(2);
      expect(messages[3]).toMatchObject({
        role: 'tool',
        tool_call_id: 'call_search',
        name: 'web_search',
      });
      expect(JSON.parse(messages[3]!['content'] as string)).toEqual(searchResult);
      expect(messages[4]).toMatchObject({
        role: 'tool',
        tool_call_id: 'call_offers',
        name: 'check_offers',
      });
      expect(JSON.parse(messages[4]!['content'] as string)).toEqual(offersToolResult);

      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain(VIN);
      expect(serialized).not.toContain(KEY);
      expect(serialized).not.toContain('REASONING_PRIVATE_MARKER');
      expect(serialized).not.toContain('"usage"');
    } finally {
      await app.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    const logs = chunks.join('');
    expect(logs).toContain('AI_SELECTION_OK');
    expect(logs).toMatch(/"reasoningTokens":12/u);
    expect(logs).not.toContain('REASONING_PRIVATE_MARKER');
    expect(logs).not.toContain(VIN);
    expect(logs).not.toContain(KEY);
    expect(logs).not.toContain(query);
  });

  it('DI toolkit: фабрика получает env, site companyId, requestId, loadOffers, db, fapi и отдельный aiToolFetch', async () => {
    const fetchSpy = fakeFetch();
    const loader = fakeLoader({ 'BOSCH|F-1': [offer()] });
    const aiToolFetch: typeof fetch = async () => {
      throw new Error('aiToolFetch не должен вызываться: decode_vin — фейк');
    };
    const info = await createAiApp({
      fetchImpl: fetchSpy.fetchImpl,
      loadOffers: loader.loadOffers,
      aiToolFetch,
    });
    try {
      const token = await csrfToken(info.app);
      const response = await postAi(info.app, token, VALID_VIN_PAYLOAD);
      expect(response.statusCode).toBe(200);
      const body = response.json() as { requestId: string };
      expect(info.toolkitOptions).toHaveLength(1);
      const toolkitOptions = info.toolkitOptions[0]!;
      expect(toolkitOptions.env).toBe(info.env);
      expect(toolkitOptions.companyId).toBe('00000000-0000-4000-8000-000000000001');
      expect(toolkitOptions.requestId).toBe(body.requestId);
      expect(toolkitOptions.loadOffers).toBe(loader.loadOffers);
      expect(toolkitOptions.db).toBe(info.db.db);
      expect(toolkitOptions.fapi).toBeDefined();
      expect(toolkitOptions.fetchImpl).toBe(aiToolFetch);
    } finally {
      await info.app.close();
    }
  });

  it('только оригиналы: non-OEM отфильтрован с AI_NON_OEM_FILTERED_WARNING; analogGroups FAPI, research.fapiCredits и callbacks loader', async () => {
    const fetchSpy = fakeFetch(() =>
      completionResponse(
        JSON.stringify({
          vehicle: { vin: VIN, make: 'Honda', model: 'Accord', year: 2009, confidence: 'high' },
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
          warnings: [],
        }),
      ),
    );
    const loader = fakeLoader({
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
    });
    const analogCalls: Array<{ brand: string; article: string; requestId: string }> = [];
    const { app } = await createAiApp({
      fetchImpl: fetchSpy.fetchImpl,
      loadOffers: loader.loadOffers,
      analogsLoader: async (input) => {
        analogCalls.push({ ...input });
        return {
          status: 'ready',
          items: [
            {
              brand: 'SACHS',
              article: '315 001',
              articleOriginal: '315 001',
              articleNormalized: '315001',
              name: 'Амортизатор SACHS',
              isOriginal: false,
              rating: { positive: 1, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
            },
          ],
          sourceItems: [
            {
              brand: 'HONDA',
              article: '51601-SDN-A02',
              articleOriginal: '51601-SDN-A02',
              articleNormalized: '51601SDNA02',
              name: 'Амортизатор оригинальный Honda',
              isOriginal: true,
              rating: { positive: 0, negative: 0, manufacturerConfirmed: false, level: 'consultation' },
            },
          ],
          fromCache: false,
          creditsDelta: 2,
          article: input.article,
        };
      },
    });
    try {
      const token = await csrfToken(app);
      const response = await postAi(app, token, {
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
        availability: 'in_stock',
      });
      expect(body['items'][0]['offers']).toHaveLength(1);
      expect(body['items'][0]['offers'][0]).toMatchObject({ brand: 'HONDA', article: '51601-SDN-A02' });
      expect(body['items'][0]['bestOffer']['retailPriceKopecks']).toBe(23_000);
      expect(body['warnings']).toEqual([AI_NON_OEM_FILTERED_WARNING]);

      expect(analogCalls).toEqual([
        { brand: 'HONDA', article: '51601-SDN-A02', requestId: `${body['requestId']}:analogs:0` },
      ]);
      expect(body['analogGroups']).toEqual([
        {
          id: 'analog-1',
          itemId: 'ai-1',
          brand: 'HONDA',
          article: '51601-SDN-A02',
          name: 'Амортизатор оригинальный Honda',
          reason: 'Оригинальный передний амортизатор Honda',
          confidence: 'high',
          analogsStatus: 'ready',
          analogs: [
            {
              brand: 'SACHS',
              article: '315 001',
              articleOriginal: '315 001',
              name: 'Амортизатор SACHS',
              rating: { positive: 1, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
              isOriginal: false,
            },
          ],
          analogsTotal: 1,
          analogsTruncated: false,
        },
      ]);
      expect(body['research']).toMatchObject({
        steps: 1,
        toolCalls: 1,
        toolsUsed: ['decode_vin', 'fapi_get_crosses'],
        sources: [],
        fapiCredits: 2,
      });
      expect(loader.calls).toEqual([{ brand: 'HONDA', article: '51601-SDN-A02' }]);
      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain('KYB');
      expect(serialized).not.toContain(VIN);
      expect(serialized).not.toContain(KEY);
    } finally {
      await app.close();
    }
  });
});

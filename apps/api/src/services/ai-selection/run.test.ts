import { loadEnv, type Env } from '@autopartsdemo/config';
import { AppError } from '@autopartsdemo/core';
import { describe, expect, it } from 'vitest';

import { sha256Hex } from '../../lib/crypto.js';
import type { SiteOffer, SiteOffersResult } from '../site-offers.js';
import {
  AI_NO_CANDIDATES_WARNING,
  AI_NO_OFFERS_WARNING,
  AI_PARTIAL_OFFERS_WARNING,
} from './config.js';
import type { DeepSeekFetch, DeepSeekRequestInit } from './deepseek.js';
import { redactVinsInAiText, runAiSelection } from './run.js';
import type { SiteOffersLoader, SiteOffersLoaderInput } from './selection.js';

const KEY = 'sk-synthetic-run-key';
const VIN = '000DEMAA5T0000001';
const VIN_MASKED = '000D•••••••••0001';
const NOW = new Date('2026-12-17T10:00:00.000Z');

function envWith(overrides: Record<string, string | undefined> = {}): Env {
  return loadEnv({
    AI_PARTS_ENABLED: "true",
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://127.0.0.1:5433/autopartsdemo',
    LOG_LEVEL: 'silent',
    DEEPSEEK_API_KEY: KEY,
    ...overrides,
  });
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

function resultOf(offers: readonly SiteOffer[], overrides: Partial<SiteOffersResult> = {}): SiteOffersResult {
  return {
    availability: 'in_stock',
    offers,
    photo: null,
    yandexUrl: 'https://yandex.ru/images/search?text=test',
    fetchedAt: NOW.toISOString(),
    ...overrides,
  };
}

function modelOutput(overrides: Record<string, unknown> = {}): string {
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
      { brand: 'BOSCH', article: 'F-1', kind: 'oem', reason: 'Подходит', confidence: 'high' },
    ],
    warnings: [],
    ...overrides,
  });
}

interface Harness {
  readonly calls: Array<{ url: string; init: DeepSeekRequestInit }>;
  readonly fetchImpl: DeepSeekFetch;
  readonly loaderCalls: SiteOffersLoaderInput[];
  readonly loadOffers: SiteOffersLoader;
}

function harness(
  content: string,
  offersByKey: Record<string, SiteOffer[] | 'throw'> = {},
  options: { envelopeStatus?: number; rawEnvelope?: string; fetchReject?: Error } = {},
): Harness {
  const calls: Array<{ url: string; init: DeepSeekRequestInit }> = [];
  const loaderCalls: SiteOffersLoaderInput[] = [];
  return {
    calls,
    loaderCalls,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (options.fetchReject !== undefined) throw options.fetchReject;
      if (options.envelopeStatus !== undefined && options.envelopeStatus !== 200) {
        return new Response('{"error":"PROVIDER_SECRET_DETAIL"}', { status: options.envelopeStatus });
      }
      const raw =
        options.rawEnvelope ??
        JSON.stringify({
          id: 'chatcmpl-1',
          choices: [{ index: 0, message: { role: 'assistant', content } }],
          usage: { prompt_tokens: 11, completion_tokens: 22 },
        });
      return new Response(raw, { status: 200, headers: { 'content-type': 'application/json' } });
    },
    loadOffers: async (input) => {
      loaderCalls.push(input);
      const entry = offersByKey[`${input.brand}|${input.article}`];
      if (entry === 'throw') throw new Error('supplier down: SECRET_SUPPLIER_DETAIL');
      return resultOf(entry ?? []);
    },
  };
}

async function expectAppError(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('ожидалась AppError');
}

function payloadOf(harnessInstance: Harness): Record<string, unknown> {
  return JSON.parse(harnessInstance.calls[0]!.init.body) as Record<string, unknown>;
}

describe('runAiSelection: успешный сценарий и DTO', () => {
  it('VIN: полный DTO, name/bestOffer/offers только из реальных офферов, usage не в ответе', async () => {
    const h = harness(
      JSON.stringify({
        vehicle: {
          vin: '000DEMAD9T0000004', // модель вернула другой VIN — клиенту маскируется проверенный вход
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
            name: 'ИИ-НАЗВАНИЕ-НЕЛЬЗЯ',
            price: 1,
            kind: 'oem',
            reason: 'Подходит по двигателю',
            confidence: 'high',
          },
          { brand: 'TOYOTA', article: '04152-YZZA1', kind: 'oem', reason: 'Оригинал', confidence: 'medium' },
        ],
        warnings: ['Модель сомневается в годе выпуска'],
      }),
      {
        'BOSCH|F-1': [
          offer({ name: 'Дорогой Bosch', retailPriceKopecks: 15_000, deliveryDays: 1 }),
          offer({ name: 'Лучший Bosch', retailPriceKopecks: 12_000, deliveryDays: 2 }),
          offer({ name: 'Долгий Bosch', retailPriceKopecks: 12_000, deliveryDays: 5 }),
        ],
        'TOYOTA|04152-YZZA1': [offer({ brand: 'TOYOTA', article: '04152-YZZA1', name: 'Фильтр масляный Toyota', retailPriceKopecks: 8_500, isOriginal: true })],
      },
    );

    const result = await runAiSelection(
      {
        env: envWith(),
        customerId: 'customer-secret-id',
        loadOffers: h.loadOffers,
        requestId: 'req-1',
        fetchImpl: h.fetchImpl,
        now: () => NOW,
      },
      { inputType: 'vin', vin: ' 000demaa 5t0000001 ', query: ' масляный фильтр ' },
    );

    expect(result.response).toMatchObject({
      requestId: 'req-1',
      model: 'deepseek-flash',
      modelLabel: 'DeepSeek Flash 4.1',
      inputType: 'vin',
      query: ' масляный фильтр ',
      fetchedAt: '2026-12-17T10:00:00.000Z',
      warnings: ['Модель сомневается в годе выпуска'],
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
    expect(result.response.items).toHaveLength(2);
    expect(result.response.items[0]).toMatchObject({
      id: 'ai-1',
      brand: 'BOSCH',
      article: 'F-1',
      name: 'Лучший Bosch',
      kind: 'oem',
      reason: 'Подходит по двигателю',
      confidence: 'high',
      availability: 'in_stock',
      photo: null,
      yandexUrl: 'https://yandex.ru/images/search?text=test',
    });
    expect(result.response.items[0]?.bestOffer).toMatchObject({
      name: 'Лучший Bosch',
      retailPriceKopecks: 12_000,
      deliveryDays: 2,
    });
    expect(result.response.items[0]?.offers).toHaveLength(3);
    expect(result.response.items[1]).toMatchObject({ id: 'ai-2', brand: 'TOYOTA', article: '04152-YZZA1', name: 'Фильтр масляный Toyota' });
    expect(result.usage).toEqual({ promptTokens: 11, completionTokens: 22, reasoningTokens: 0 });
    expect(result.response.research).toEqual({
      reasoningEnabled: true,
      steps: 1,
      toolCalls: 0,
      toolsUsed: [],
      sources: [],
      reasoningTokens: 0,
      fapiCredits: 0,
    });
    // Без analogsLoader backend-обогащение FAPI не выполняется; поле присутствует всегда.
    expect(result.response.analogGroups).toEqual([]);

    const serialized = JSON.stringify(result.response);
    expect(serialized).not.toContain(VIN);
    expect(serialized).not.toContain('000DEMAD9T0000004');
    expect(serialized).not.toContain(KEY);
    expect(serialized).not.toContain('customer-secret-id');
    expect(serialized).not.toContain('ИИ-НАЗВАНИЕ-НЕЛЬЗЯ');
    expect(serialized).not.toContain('"usage"');

    expect(h.calls).toHaveLength(1);
    const call = h.calls[0]!;
    expect(call.url).toBe('https://api.deepseek.com/chat/completions');
    expect(call.init.headers['Authorization']).toBe(`Bearer ${KEY}`);
    expect(call.init.redirect).toBe('manual');
    const payload = payloadOf(h);
    expect(payload).toMatchObject({
      model: 'deepseek-flash',
      thinking: { type: 'enabled' },
      temperature: 0.1,
      max_tokens: 4_096,
    });
    // Без toolkit: tools не передаются, первый (не финальный) шаг — без response_format.
    expect(payload['tools']).toBeUndefined();
    expect(payload['response_format']).toBeUndefined();
    expect(payload['user']).toBe(sha256Hex('site-ai:customer-secret-id').slice(0, 32));
    expect(payload['user']).not.toContain('customer-secret-id');
    // OpenCode Go: обязательные клиентские заголовки, сессия = тот же псевдоним покупателя.
    expect(call.init.headers['User-Agent']).toBe('AutoPartsDemo-AI-Parts/1.0');
    expect(call.init.headers['x-opencode-session']).toBe(payload['user']);
    expect(call.init.headers['x-opencode-session']).toBe(sha256Hex('site-ai:customer-secret-id').slice(0, 32));
    expect(call.init.headers['x-opencode-session']).not.toContain('customer-secret-id');

    const messages = payload['messages'] as Array<{ role: string; content: string }>;
    expect(messages).toHaveLength(2);
    expect(messages[0]?.role).toBe('system');
    expect(messages[1]?.role).toBe('user');
    expect(messages[1]?.content).toContain(VIN);
    expect(messages[1]?.content).toContain('масляный фильтр');
    expect(JSON.parse(h.calls[0]!.init.body)['messages']).toBeDefined();
    expect(h.loaderCalls).toEqual([
      { brand: 'BOSCH', article: 'F-1' },
      { brand: 'TOYOTA', article: '04152-YZZA1' },
    ]);
  });

  it('фото: image_url data:image/jpeg;base64 + detail high; VIN маскируется из ответа модели', async () => {
    const photoBase64 = Buffer.from('fake-jpeg-bytes').toString('base64');
    const h = harness(modelOutput({ vehicle: { ...(JSON.parse(modelOutput()) as { vehicle: object }).vehicle, vin: VIN } }), {
      'BOSCH|F-1': [offer()],
    });

    const result = await runAiSelection(
      { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'req-photo', fetchImpl: h.fetchImpl, now: () => NOW },
      { inputType: 'photo', photoJpegBase64: photoBase64, query: 'передние колодки' },
    );

    expect(result.response.inputType).toBe('photo');
    expect(result.response.vehicle.vinMasked).toBe(VIN_MASKED);
    expect(JSON.stringify(result.response)).not.toContain(VIN);

    const payload = payloadOf(h);
    expect(h.calls[0]!.init.headers['User-Agent']).toBe('AutoPartsDemo-AI-Parts/1.0');
    expect(h.calls[0]!.init.headers['x-opencode-session']).toBe(sha256Hex('site-ai:c1').slice(0, 32));
    expect(h.calls[0]!.init.headers['x-opencode-session']).toBe(payload['user']);
    const messages = payload['messages'] as Array<{ role: string; content: unknown }>;
    expect(Array.isArray(messages[1]?.content)).toBe(true);
    const parts = messages[1]?.content as Array<Record<string, unknown>>;
    const textPart = parts.find((part) => part['type'] === 'text');
    const imagePart = parts.find((part) => part['type'] === 'image_url');
    expect(textPart?.['text']).toBeTypeOf('string');
    expect(textPart?.['text']).toContain('передние колодки');
    expect(imagePart?.['image_url']).toEqual({
      url: `data:image/jpeg;base64,${photoBase64}`,
      detail: 'high',
    });
    // В фото-режиме сырой VIN в промпт не добавляется.
    expect(JSON.stringify(payload['messages'])).not.toContain(VIN);
  });

  it('фото: невалидный VIN от модели → vinMasked null, ответ не падает', async () => {
    const h = harness(modelOutput({ vehicle: { vin: 'не-VIN', make: 'Honda' } }), { 'BOSCH|F-1': [offer()] });
    const result = await runAiSelection(
      { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl },
      { inputType: 'photo', photoJpegBase64: 'ZmFrZQ==', query: 'колодки' },
    );
    expect(result.response.vehicle.vinMasked).toBeNull();
    expect(JSON.stringify(result.response)).not.toContain('не-VIN');
  });

  it('фото без base64 → 400 AI_PHOTO_INVALID без запроса к провайдеру', async () => {
    const h = harness(modelOutput());
    const error = await expectAppError(
      runAiSelection(
        { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl },
        { inputType: 'photo', photoJpegBase64: '', query: 'колодки' },
      ),
    );
    expect(error.code).toBe('AI_PHOTO_INVALID');
    expect(error.statusCode).toBe(400);
    expect(h.calls).toHaveLength(0);
  });
});

describe('runAiSelection: доступность и валидация', () => {
  it('без ключа / disabled / невалидный base URL → 503 AI_NOT_CONFIGURED, ни fetch, ни supplier не вызываются', async () => {
    const attempts: Array<Record<string, string | undefined>> = [
      { DEEPSEEK_API_KEY: undefined },
      { AI_PARTS_ENABLED: 'false' },
      { DEEPSEEK_BASE_URL: 'http://api.deepseek.com' },
      { DEEPSEEK_BASE_URL: 'https://demo-user:fixture-only@example.test' },
    ];
    for (const override of attempts) {
      const h = harness(modelOutput());
      const error = await expectAppError(
        runAiSelection(
          { env: envWith(override), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl },
          { inputType: 'vin', vin: VIN, query: 'фильтр' },
        ),
      );
      expect(error.code).toBe('AI_NOT_CONFIGURED');
      expect(error.statusCode).toBe(503);
      expect(error.message).not.toContain(KEY);
      expect(h.calls).toHaveLength(0);
      expect(h.loaderCalls).toHaveLength(0);
    }
  });

  it('некорректный VIN (включая не-ASCII подмену) → 400 VALIDATION_ERROR до сетевого вызова', async () => {
    for (const badVin of ['bad', '000DEMAA5T000000', '000DEMAA5T000000I', '000DEMAA5T000000O', '0Н0DEMAA5T0000001', '000DEMAA5T000000ſ']) {
      const h = harness(modelOutput());
      const error = await expectAppError(
        runAiSelection(
          { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl },
          { inputType: 'vin', vin: badVin, query: 'фильтр' },
        ),
      );
      expect(error.code, badVin).toBe('VALIDATION_ERROR');
      expect(error.statusCode, badVin).toBe(400);
      expect(error.message, badVin).not.toContain(badVin);
      expect(h.calls, badVin).toHaveLength(0);
    }
  });
});

describe('runAiSelection: приватность — VIN не утекает в свободном тексте ответа', () => {
  it('redactVinsInAiText маскирует известный VIN (регистр/пробелы) и любые VIN-подобные токены', () => {
    const spaced = `${VIN.slice(0, 4)} ${VIN.slice(4, 10).toLowerCase()} ${VIN.slice(10)}`;
    expect(redactVinsInAiText(`VIN: ${spaced}.`, VIN, VIN_MASKED)).toBe(`VIN: ${VIN_MASKED}.`);
    expect(redactVinsInAiText('другой 000DEMAD9T0000004 в тексте', null, null)).toBe(
      'другой 000D•••••••••0004 в тексте',
    );
    expect(redactVinsInAiText('без VIN', null, null)).toBe('без VIN');
  });

  it('run: notes/warnings/reason/vehicle-текст с полным VIN возвращаются только с маской', async () => {
    const spaced = `${VIN.slice(0, 6)} ${VIN.slice(6)}`;
    const h = harness(
      JSON.stringify({
        vehicle: {
          vin: VIN,
          make: `Honda ${VIN}`,
          model: 'Accord',
          year: 2009,
          engine: `2.4 (${VIN.toLowerCase()})`,
          bodyType: 'седан',
          confidence: 'high',
          notes: [`Распознан VIN ${VIN}`, `Повтор: ${spaced}`],
        },
        items: [
          { brand: 'BOSCH', article: 'F-1', kind: 'oem', reason: `Подходит для ${VIN}`, confidence: 'high' },
        ],
        warnings: [`Проверьте VIN ${VIN}`, `Ещё раз ${spaced.toLowerCase()}`],
      }),
      { 'BOSCH|F-1': [offer()] },
    );

    const result = await runAiSelection(
      { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl, now: () => NOW },
      { inputType: 'vin', vin: VIN, query: 'фильтр' },
    );

    const serialized = JSON.stringify(result.response);
    expect(serialized).not.toContain(VIN);
    expect(serialized).not.toContain(`${VIN.slice(0, 6)} ${VIN.slice(6)}`);
    expect(result.response.vehicle.make).toBe(`Honda ${VIN_MASKED}`);
    expect(result.response.vehicle.engine).toBe(`2.4 (${VIN_MASKED})`);
    expect(result.response.vehicle.notes).toEqual([`Распознан VIN ${VIN_MASKED}`, `Повтор: ${VIN_MASKED}`]);
    expect(result.response.items[0]?.reason).toBe(`Подходит для ${VIN_MASKED}`);
    expect(result.response.warnings).toEqual([`Проверьте VIN ${VIN_MASKED}`, `Ещё раз ${VIN_MASKED}`]);
    // Провайдеру полный VIN по-прежнему передаётся (это цель запроса), но не в URL.
    expect(h.calls[0]!.url).not.toContain(VIN);
  });
});

describe('runAiSelection: ошибки провайдера и разбора', () => {
  it('HTTP 401 → AI_PROVIDER_AUTH 503, загрузчик офферов не вызывается, ключ/тело не эхом', async () => {
    const h = harness('', {}, { envelopeStatus: 401 });
    const error = await expectAppError(
      runAiSelection(
        { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl },
        { inputType: 'vin', vin: VIN, query: 'фильтр' },
      ),
    );
    expect(error.code).toBe('AI_PROVIDER_AUTH');
    expect(error.statusCode).toBe(503);
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain('PROVIDER_SECRET_DETAIL');
    expect(h.loaderCalls).toHaveLength(0);
  });

  it('HTTP 429 → AI_PROVIDER_RATE_LIMITED 429; HTTP 500 → AI_PROVIDER_UNAVAILABLE 502', async () => {
    for (const [status, code, statusCode] of [
      [429, 'AI_PROVIDER_RATE_LIMITED', 429],
      [500, 'AI_PROVIDER_UNAVAILABLE', 502],
      [422, 'AI_PROVIDER_REJECTED', 502],
      [402, 'AI_PROVIDER_BALANCE', 503],
    ] as const) {
      const h = harness('', {}, { envelopeStatus: status });
      const error = await expectAppError(
        runAiSelection(
          { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl },
          { inputType: 'vin', vin: VIN, query: 'фильтр' },
        ),
      );
      expect(error.code).toBe(code);
      expect(error.statusCode).toBe(statusCode);
      expect(h.loaderCalls).toHaveLength(0);
    }
  });

  it('сетевая ошибка → AI_PROVIDER_NETWORK 502', async () => {
    const h = harness('', {}, { fetchReject: new Error('socket hang up SECRET_SOCKET_DETAIL') });
    const error = await expectAppError(
      runAiSelection(
        { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl },
        { inputType: 'vin', vin: VIN, query: 'фильтр' },
      ),
    );
    expect(error.code).toBe('AI_PROVIDER_NETWORK');
    expect(error.statusCode).toBe(502);
    expect(error.message).not.toContain('SECRET_SOCKET_DETAIL');
    expect(h.loaderCalls).toHaveLength(0);
  });

  it('конверт не JSON / пустой content → 502 AI_INVALID_RESPONSE, офферы не запрашиваются', async () => {
    for (const rawEnvelope of [
      'not json at all SECRET_RAW_ENVELOPE',
      JSON.stringify({ choices: [{ message: { content: '   ' } }] }),
      JSON.stringify({ choices: [] }),
    ]) {
      const h = harness('', {}, { rawEnvelope });
      const error = await expectAppError(
        runAiSelection(
          { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl },
          { inputType: 'vin', vin: VIN, query: 'фильтр' },
        ),
      );
      expect(error.code).toBe('AI_INVALID_RESPONSE');
      expect(error.statusCode).toBe(502);
      expect(error.message).not.toContain('SECRET_RAW_ENVELOPE');
      expect(h.loaderCalls).toHaveLength(0);
    }
  });

  it('content — невалидный JSON/не по схеме → 502 AI_INVALID_RESPONSE, загрузчик не вызывается', async () => {
    for (const content of ['не json', '{}', JSON.stringify({ vehicle: {}, items: 'нет', warnings: [] })]) {
      const h = harness(content);
      const error = await expectAppError(
        runAiSelection(
          { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl },
          { inputType: 'vin', vin: VIN, query: 'фильтр' },
        ),
      );
      expect(error.code).toBe('AI_INVALID_RESPONSE');
      expect(error.statusCode).toBe(502);
      expect(h.loaderCalls).toHaveLength(0);
    }
  });
});

describe('runAiSelection: предупреждения и сбои поставщиков', () => {
  it('нет кандидатов от ИИ → 200 items:[] + AI_NO_CANDIDATES_WARNING', async () => {
    const h = harness(modelOutput({ items: [], warnings: ['Уточните запрос'] }));
    const result = await runAiSelection(
      { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl, now: () => NOW },
      { inputType: 'vin', vin: VIN, query: 'что-то непонятное' },
    );
    expect(result.response.items).toEqual([]);
    expect(result.response.warnings).toEqual(['Уточните запрос', AI_NO_CANDIDATES_WARNING]);
    expect(h.loaderCalls).toHaveLength(0);
  });

  it('все офферы пустые → 200 items:[] + AI_NO_OFFERS_WARNING; дубликаты warnings склеиваются без повторов', async () => {
    const h = harness(modelOutput({ warnings: [AI_NO_OFFERS_WARNING, 'Сомнение', 'Сомнение'] }), {});
    const result = await runAiSelection(
      { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl, now: () => NOW },
      { inputType: 'vin', vin: VIN, query: 'фильтр' },
    );
    expect(result.response.items).toEqual([]);
    expect(result.response.warnings).toEqual([AI_NO_OFFERS_WARNING, 'Сомнение']);
  });

  it('часть загрузчиков упала → 200, items только с офферами + AI_PARTIAL_OFFERS_WARNING', async () => {
    const content = modelOutput({
      items: [
        { brand: 'BOSCH', article: 'F-1', kind: 'oem', reason: 'раз', confidence: 'high' },
        { brand: 'MANN', article: 'F-2', kind: 'oem', reason: 'два', confidence: 'medium' },
      ],
    });
    const h = harness(content, { 'BOSCH|F-1': [offer()], 'MANN|F-2': 'throw' });
    const result = await runAiSelection(
      { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl, now: () => NOW },
      { inputType: 'vin', vin: VIN, query: 'фильтр' },
    );
    expect(result.response.items).toHaveLength(1);
    expect(result.response.items[0]?.brand).toBe('BOSCH');
    expect(result.response.warnings).toEqual([AI_PARTIAL_OFFERS_WARNING]);
    expect(JSON.stringify(result.response)).not.toContain('SECRET_SUPPLIER_DETAIL');
  });

  it('все загрузчики упали → 503 AI_SUPPLIER_CHECK_FAILED (не маскируется под «нет в наличии»)', async () => {
    const h = harness(modelOutput(), { 'BOSCH|F-1': 'throw' });
    const error = await expectAppError(
      runAiSelection(
        { env: envWith(), customerId: 'c1', loadOffers: h.loadOffers, requestId: 'r', fetchImpl: h.fetchImpl },
        { inputType: 'vin', vin: VIN, query: 'фильтр' },
      ),
    );
    expect(error.code).toBe('AI_SUPPLIER_CHECK_FAILED');
    expect(error.statusCode).toBe(503);
    expect(error.message).not.toContain('SECRET_SUPPLIER_DETAIL');
  });
});

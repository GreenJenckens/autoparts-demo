import { loadEnv, type Env } from '@autopartsdemo/config';
import { AppError } from '@autopartsdemo/core';
import { describe, expect, it } from 'vitest';

import type { DeepSeekFetch, DeepSeekRequestInit } from './deepseek.js';
import type { FapiSearchOutcome } from '../quotes.js';
import { runAiSelection, type RunAiSelectionDeps } from './run.js';
import type { SiteOffer, SiteOffersResult } from '../site-offers.js';
import type { AiAnalogsLoader, SiteOffersLoader } from './selection.js';
import type { AiToolDefinition, AiToolExecution, AiToolkit } from './toolkit.js';
import {
  AI_ANALOGS_BLOCKED_WARNING,
  AI_ANALOGS_ERROR_WARNING,
  AI_ANALOGS_RESERVE_MS,
  AI_NO_OFFERS_WARNING,
  AI_NON_OEM_FILTERED_WARNING,
  AI_NO_CANDIDATES_WARNING,
} from './config.js';

const KEY = 'fixture-only-ai-key-5';
const VIN = '000DEMAA5T0000001';
const VIN_MASKED = '000D•••••••••0001';
const NOW_MS = Date.parse('2026-12-17T10:00:00.000Z');
const NOW = new Date(NOW_MS);

const TOOL_NAMES = ['decode_vin', 'web_search', 'web_fetch', 'fapi_get_crosses', 'check_offers'] as const;
/** Инструменты, которые агент реально передаёт модели (fapi_get_crosses скрыт). */
const MODEL_TOOL_NAMES = ['decode_vin', 'web_search', 'web_fetch', 'check_offers'] as const;
type FakeToolHandler = (
  args: Record<string, unknown>,
  callIndex: number,
) => AiToolExecution | Promise<AiToolExecution>;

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
    brand: 'KYB',
    article: '341001',
    name: 'Амортизатор газомасляный KYB 341001 Excel-G',
    retailPriceKopecks: 12_000,
    quantity: 3,
    deliveryDays: 2,
    isOriginal: false,
    ...overrides,
  };
}

function resultOf(offers: readonly SiteOffer[]): SiteOffersResult {
  return {
    availability: 'in_stock',
    offers,
    photo: null,
    yandexUrl: 'https://yandex.ru/images/search?text=KYB%20341001',
    fetchedAt: NOW.toISOString(),
  };
}

function fakeLoader(): { readonly loadOffers: SiteOffersLoader; readonly calls: Array<{ brand: string; article: string }> } {
  const calls: Array<{ brand: string; article: string }> = [];
  return {
    calls,
    loadOffers: async (input) => {
      calls.push({ brand: input.brand, article: input.article });
      return resultOf([offer({ brand: input.brand, article: input.article })]);
    },
  };
}

function modelOutput(overrides: { items?: unknown[]; warnings?: string[] } = {}): string {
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
    items: overrides.items ?? [
      {
        brand: 'KYB',
        article: '341001',
        name: 'Амортизатор передний',
        kind: 'oem',
        reason: 'Передний газомасляный амортизатор — совпадает тип детали и кросс FAPI/каталог',
        confidence: 'high',
      },
    ],
    warnings: overrides.warnings ?? [],
  });
}

function usage(prompt: number, completion: number, reasoning: number): Record<string, unknown> {
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    completion_tokens_details: { reasoning_tokens: reasoning },
  };
}

interface RawToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
}

function toolCallEnvelope(
  calls: readonly RawToolCall[],
  extra: {
    readonly content?: string | null;
    readonly reasoning?: string;
    readonly reasoningContent?: string;
    readonly usage?: unknown;
    readonly finish?: string;
  } = {},
): string {
  const message: Record<string, unknown> = {
    role: 'assistant',
    content: extra.content ?? null,
    tool_calls: calls.map((call, index) => ({
      id: call.id,
      index,
      type: 'function',
      function: { name: call.name, arguments: call.arguments },
    })),
  };
  if (extra.reasoning !== undefined) message['reasoning'] = extra.reasoning;
  if (extra.reasoningContent !== undefined) message['reasoning_content'] = extra.reasoningContent;
  return JSON.stringify({
    id: 'chatcmpl-agent-run',
    object: 'chat.completion',
    choices: [{ index: 0, message, finish_reason: extra.finish ?? 'tool_calls' }],
    usage: extra.usage ?? usage(10, 20, 7),
  });
}

function finalEnvelope(
  content: string,
  extra: { readonly reasoning?: string; readonly usage?: unknown; readonly finish?: string } = {},
): string {
  const message: Record<string, unknown> = { role: 'assistant', content };
  if (extra.reasoning !== undefined) message['reasoning'] = extra.reasoning;
  return JSON.stringify({
    id: 'chatcmpl-agent-run',
    object: 'chat.completion',
    choices: [{ index: 0, message, finish_reason: extra.finish ?? 'stop' }],
    usage: extra.usage ?? usage(10, 20, 7),
  });
}

interface ScriptedCall {
  readonly url: string;
  readonly init: DeepSeekRequestInit;
  readonly payload: Record<string, any>;
}

function scriptedFetch(responses: readonly (string | Response)[]): {
  readonly fetchImpl: DeepSeekFetch;
  readonly calls: ScriptedCall[];
} {
  const calls: ScriptedCall[] = [];
  let index = 0;
  return {
    calls,
    fetchImpl: async (url, init) => {
      const raw = responses[index];
      index += 1;
      if (raw === undefined) throw new Error('неожиданный лишний запрос к DeepSeek');
      calls.push({ url, init, payload: JSON.parse(init.body) as Record<string, any> });
      return typeof raw === 'string'
        ? new Response(raw, { status: 200, headers: { 'content-type': 'application/json' } })
        : raw;
    },
  };
}

interface FakeToolkit {
  readonly toolkit: AiToolkit;
  readonly calls: Array<{ name: string; args: unknown; callIndex: number }>;
}

function fakeToolkit(handlers: Record<string, FakeToolHandler> = {}): FakeToolkit {
  const calls: Array<{ name: string; args: unknown; callIndex: number }> = [];
  const definitions: AiToolDefinition[] = TOOL_NAMES.map((name) => ({
    type: 'function',
    function: {
      name,
      description: `Инструмент ${name}`,
      parameters: { type: 'object', properties: {} },
    },
  }));
  return {
    calls,
    toolkit: {
      definitions,
      execute: async (name, args, callIndex) => {
        calls.push({ name, args, callIndex });
        const handler = handlers[name];
        if (handler !== undefined) return handler(args as Record<string, unknown>, callIndex);
        return { result: { ok: true, tool: name }, trace: { name, ok: true, summary: `${name}: ok` } };
      },
    },
  };
}

function modelToolDefinitions(toolkit: AiToolkit): readonly AiToolDefinition[] {
  return toolkit.definitions.filter((definition) =>
    (MODEL_TOOL_NAMES as readonly string[]).includes(definition.function.name),
  );
}

function fakeAnalogsLoader(
  respond: (
    input: { brand: string; article: string; requestId: string },
    index: number,
  ) => FapiSearchOutcome | Promise<FapiSearchOutcome>,
): {
  readonly loader: AiAnalogsLoader;
  readonly calls: Array<{ brand: string; article: string; requestId: string }>;
} {
  const calls: Array<{ brand: string; article: string; requestId: string }> = [];
  const loader: AiAnalogsLoader = async (input) => {
    calls.push({ ...input });
    return respond(input, calls.length - 1);
  };
  return { loader, calls };
}

function depsWith(overrides: Partial<RunAiSelectionDeps> & Pick<RunAiSelectionDeps, 'fetchImpl'>): RunAiSelectionDeps {
  return {
    env: envWith(),
    customerId: 'customer-agent-1',
    loadOffers: async () => resultOf([offer()]),
    requestId: 'req-agent-1',
    now: () => NOW,
    ...overrides,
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

const PHOTO_INPUT = { inputType: 'photo', photoJpegBase64: 'ZmFrZS1qcGVn', query: 'передние амортизаторы' } as const;
const VIN_INPUT = { inputType: 'vin', vin: VIN, query: 'передние амортизаторы' } as const;

describe('runAiSelection: агентный цикл VIN (предварительный decode_vin + tool loop)', () => {
  it('VIN: decode_vin до первого запроса, несколько tool calls за ход, reasoning в истории, research и usage суммируются', async () => {
    const decodeResult = {
      ok: true,
      vin: VIN,
      decoders: [{ source: 'nhtsa', ok: true, make: 'Honda', model: 'Accord', year: 2009, engine: '2.4 K24Z2' }],
      best: { make: 'Honda', model: 'Accord', year: 2009, engine: '2.4 K24Z2', bodyType: 'седан', confidence: 'high', source: 'nhtsa' },
      warnings: [],
    };
    const searchQuery = 'Honda Accord 2009 передний амортизатор KYB 341001';
    const webSearchResult = {
      ok: true,
      provider: 'duckduckgo',
      query: searchQuery,
      results: [
        { title: 'KYB 341001 — каталог', url: 'https://catalog.example/kayaba/341001', snippet: 's' },
        { title: 'Амортизаторы Honda Accord', url: 'https://www.kyb-europe.com/accord', snippet: 's' },
        { title: 'Дубль', url: 'https://catalog.example/kayaba/341001', snippet: 's' },
        { title: 'Плохой URL', url: 'javascript:alert(1)', snippet: 's' },
      ],
      count: 2,
      fromCache: false,
    };
    const fetchResult = {
      ok: true,
      url: 'https://catalog.example/kyb/341001-front',
      finalUrl: 'https://catalog.example/kyb/341001-front',
      title: 'Амортизаторы KYB Honda Accord — передняя ось',
      text: 'KYB 341001 — газомасляный амортизатор',
      truncated: false,
      contentType: 'text/html',
    };
    const offersResult = {
      ok: true,
      brand: 'KYB',
      article: '341001',
      availability: 'in_stock',
      offers: [],
      totalOffers: 0,
      photo: false,
      yandexUrl: 'https://yandex.ru/images/search?text=KYB%20341001',
      fetchedAt: NOW.toISOString(),
    };

    const script = scriptedFetch([
      toolCallEnvelope(
        [
          { id: 'call_search_1', name: 'web_search', arguments: JSON.stringify({ query: searchQuery }) },
          { id: 'call_offers_1', name: 'check_offers', arguments: JSON.stringify({ brand: 'KYB', article: '341001' }) },
        ],
        { reasoning: 'Сначала проверю каталог и наличие оригинала.', usage: usage(10, 20, 7) },
      ),
      toolCallEnvelope(
        [
          { id: 'call_fetch_1', name: 'web_fetch', arguments: JSON.stringify({ url: 'https://catalog.example/kyb/341001-front' }) },
          { id: 'call_search_2', name: 'web_search', arguments: JSON.stringify({ query: 'Honda Accord 2009 оригинальный амортизатор OEM' }) },
        ],
        { content: '', reasoningContent: 'Проверю страницу каталога и наличие.', usage: usage(30, 40, 15) },
      ),
      finalEnvelope(modelOutput(), { reasoning: 'Данных достаточно.', usage: usage(50, 30, 8) }),
    ]);
    const fake = fakeToolkit({
      decode_vin: () => ({ result: decodeResult, trace: { name: 'decode_vin', ok: true, summary: 'VIN декодирован' } }),
      web_search: () => ({ result: webSearchResult, trace: { name: 'web_search', ok: true, summary: 'Найдено 2 результата' } }),
      web_fetch: () => ({
        result: fetchResult,
        trace: {
          name: 'web_fetch',
          ok: true,
          summary: 'Прочитана страница: catalog.example',
          url: fetchResult.finalUrl,
          title: fetchResult.title,
        },
      }),
      check_offers: () => ({ result: offersResult, trace: { name: 'check_offers', ok: true, summary: 'Офферы найдены' } }),
    });
    const loader = fakeLoader();

    const result = await runAiSelection(
      depsWith({ fetchImpl: script.fetchImpl, toolkit: fake.toolkit, loadOffers: loader.loadOffers }),
      VIN_INPUT,
    );

    // Сервер сам вызвал decode_vin до первого обращения к модели; это callIndex 0.
    expect(fake.calls).toEqual([
      { name: 'decode_vin', args: { vin: VIN }, callIndex: 0 },
      { name: 'web_search', args: { query: searchQuery }, callIndex: 1 },
      { name: 'check_offers', args: { brand: 'KYB', article: '341001' }, callIndex: 2 },
      { name: 'web_fetch', args: { url: 'https://catalog.example/kyb/341001-front' }, callIndex: 3 },
      { name: 'web_search', args: { query: 'Honda Accord 2009 оригинальный амортизатор OEM' }, callIndex: 4 },
    ]);

    expect(script.calls).toHaveLength(3);

    // 1-й запрос: tools, thinking enabled, без response_format; user содержит блок decode_vin.
    const first = script.calls[0]!.payload;
    expect(first).toMatchObject({
      model: 'deepseek-flash',
      thinking: { type: 'enabled' },
      temperature: 0.1,
      max_tokens: 4_096,
      tool_choice: 'auto',
      tools: modelToolDefinitions(fake.toolkit),
    });
    // Модель получает только 4 инструмента: fapi_get_crosses скрыт (аналоги подбирает backend).
    expect(first['tools'].map((tool: { function: { name: string } }) => tool.function.name)).toEqual([
      'decode_vin',
      'web_search',
      'web_fetch',
      'check_offers',
    ]);
    expect(first['response_format']).toBeUndefined();
    expect(first['messages']).toHaveLength(2);
    const firstUser = first['messages'][1] as { role: string; content: string };
    expect(firstUser.role).toBe('user');
    expect(firstUser.content).toContain(`<vin>${VIN}</vin>`);
    expect(firstUser.content).toContain('<vin_decoder_result>');
    expect(firstUser.content).toContain('"best"');
    expect(firstUser.content).toContain('Accord');
    expect(firstUser.content).toContain('</vin_decoder_result>');

    // 2-й запрос: полный assistant-месседж с reasoning/tool_calls + tool-сообщения с id/name/result.
    const secondMessages = script.calls[1]!.payload['messages'] as Array<Record<string, any>>;
    expect(secondMessages).toHaveLength(5);
    expect(secondMessages[2]).toMatchObject({
      role: 'assistant',
      content: null,
      reasoning: 'Сначала проверю каталог и наличие оригинала.',
    });
    expect(secondMessages[2]!['tool_calls']).toEqual([
      {
        id: 'call_search_1',
        type: 'function',
        index: 0,
        function: { name: 'web_search', arguments: JSON.stringify({ query: searchQuery }) },
      },
      {
        id: 'call_offers_1',
        type: 'function',
        index: 1,
        function: { name: 'check_offers', arguments: JSON.stringify({ brand: 'KYB', article: '341001' }) },
      },
    ]);
    expect(secondMessages[3]).toEqual({
      role: 'tool',
      tool_call_id: 'call_search_1',
      name: 'web_search',
      content: JSON.stringify(webSearchResult),
    });
    expect(secondMessages[4]).toEqual({
      role: 'tool',
      tool_call_id: 'call_offers_1',
      name: 'check_offers',
      content: JSON.stringify(offersResult),
    });
    expect(script.calls[1]!.payload['tools']).toEqual(modelToolDefinitions(fake.toolkit));
    expect(script.calls[1]!.payload['response_format']).toBeUndefined();

    // 3-й запрос: assistant с reasoning_content и content:'' + следующие tool-сообщения.
    const thirdMessages = script.calls[2]!.payload['messages'] as Array<Record<string, any>>;
    expect(thirdMessages).toHaveLength(8);
    expect(thirdMessages[5]).toMatchObject({
      role: 'assistant',
      content: '',
      reasoning_content: 'Проверю страницу каталога и наличие.',
    });
    expect(thirdMessages[5]!['tool_calls']).toHaveLength(2);
    expect(thirdMessages[6]).toEqual({
      role: 'tool',
      tool_call_id: 'call_fetch_1',
      name: 'web_fetch',
      content: JSON.stringify(fetchResult),
    });
    expect(thirdMessages[7]).toEqual({
      role: 'tool',
      tool_call_id: 'call_search_2',
      name: 'web_search',
      content: JSON.stringify(webSearchResult),
    });

    // Итоговый DTO и research.
    expect(result.response.items).toHaveLength(1);
    expect(result.response.items[0]).toMatchObject({
      brand: 'KYB',
      article: '341001',
      name: 'Амортизатор газомасляный KYB 341001 Excel-G',
      reason: 'Передний газомасляный амортизатор — совпадает тип детали и кросс FAPI/каталог',
      availability: 'in_stock',
    });
    expect(result.response.research).toEqual({
      reasoningEnabled: true,
      steps: 3,
      toolCalls: 5,
      toolsUsed: ['decode_vin', 'web_search', 'check_offers', 'web_fetch'],
      sources: [
        { title: 'KYB 341001 — каталог', url: 'https://catalog.example/kayaba/341001' },
        { title: 'Амортизаторы Honda Accord', url: 'https://www.kyb-europe.com/accord' },
        { title: 'Амортизаторы KYB Honda Accord — передняя ось', url: 'https://catalog.example/kyb/341001-front' },
      ],
      reasoningTokens: 30,
      fapiCredits: 0,
    });
    expect(result.response.analogGroups).toEqual([]);
    expect(result.usage).toEqual({ promptTokens: 90, completionTokens: 90, reasoningTokens: 30 });
    expect(loader.calls).toEqual([{ brand: 'KYB', article: '341001' }]);

    const serialized = JSON.stringify(result.response);
    expect(serialized).not.toContain(VIN);
    expect(serialized).not.toContain(KEY);
    expect(serialized).not.toContain('Сначала проверю каталог');
    expect(serialized).not.toContain('Проверю страницу каталога');
    expect(serialized).not.toContain('Данных достаточно');
    expect(serialized).not.toContain('"usage"');
  });
});

describe('runAiSelection: принудительно финальный шаг — напоминание и одна repair-попытка', () => {
  const FINAL_REMINDER =
    'Лимит шагов/инструментов исчерпан. Не вызывай инструменты. Верни ТОЛЬКО один полный JSON-объект по схеме: vehicle{...}, items[...], warnings[...]. Не возвращай отдельный объект товара/аргументы инструмента; если данных мало — items:[].';
  const INVALID_PRODUCT_OBJECT = JSON.stringify({ brand: 'HONDA', article: '51601-SDN-A02' });

  it('(a) forced final: user-напоминание добавлено ровно один раз после tool-истории; полный JSON принят без repair', async () => {
    const env = envWith({ AI_PARTS_MAX_STEPS: '2' });
    const script = scriptedFetch([
      toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"амортизаторы"}' }], {
        usage: usage(10, 10, 2),
      }),
      finalEnvelope(modelOutput(), { usage: usage(20, 20, 3) }),
    ]);
    const fake = fakeToolkit();

    const result = await runAiSelection(
      depsWith({ env, fetchImpl: script.fetchImpl, toolkit: fake.toolkit }),
      PHOTO_INPUT,
    );

    expect(script.calls).toHaveLength(2); // валидный первый финал — repair не вызывался
    expect(fake.calls).toHaveLength(1);
    const forced = script.calls[1]!.payload;
    expect(forced['tools']).toBeUndefined();
    expect(forced['tool_choice']).toBeUndefined();
    expect(forced['response_format']).toEqual({ type: 'json_object' });
    expect(forced['thinking']).toEqual({ type: 'enabled' });
    const forcedMessages = forced['messages'] as Array<{ role: string; content: unknown }>;
    // system, user(фото), assistant(tool_calls), tool, user-напоминание
    expect(forcedMessages).toHaveLength(5);
    expect(forcedMessages[2]).toMatchObject({ role: 'assistant', content: null });
    expect(forcedMessages[3]).toMatchObject({
      role: 'tool',
      tool_call_id: 's1',
      name: 'web_search',
    });
    expect(forcedMessages[4]).toEqual({ role: 'user', content: FINAL_REMINDER });
    expect(
      forcedMessages.filter((message) => message.role === 'user' && message.content === FINAL_REMINDER),
    ).toHaveLength(1);
    expect(JSON.stringify(forcedMessages)).not.toContain('Предыдущий ответ не соответствует требуемой схеме');

    expect(result.response.items).toHaveLength(1);
    expect(result.response.items[0]).toMatchObject({ brand: 'KYB', article: '341001' });
    expect(result.response.research.steps).toBe(2);
    expect(result.usage).toEqual({ promptTokens: 30, completionTokens: 30, reasoningTokens: 5 });
  });

  it('(a2) VIN: напоминание добавляется после predecode/tool-истории, не ломает user-сообщение с <vin_decoder_result>', async () => {
    const env = envWith({ AI_PARTS_MAX_STEPS: '2' });
    const script = scriptedFetch([
      toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"Honda Accord 2009 амортизатор"}' }], {
        usage: usage(10, 10, 2),
      }),
      finalEnvelope(modelOutput(), { usage: usage(20, 20, 3) }),
    ]);
    const fake = fakeToolkit();

    const result = await runAiSelection(
      depsWith({ env, fetchImpl: script.fetchImpl, toolkit: fake.toolkit }),
      VIN_INPUT,
    );

    expect(script.calls).toHaveLength(2);
    const forcedMessages = script.calls[1]!.payload['messages'] as Array<{ role: string; content: unknown }>;
    expect(forcedMessages).toHaveLength(5); // system, user(VIN+predecode), assistant(tool_calls), tool, напоминание
    expect(forcedMessages[1]!.content).toContain('<vin_decoder_result>');
    expect(forcedMessages[4]).toEqual({ role: 'user', content: FINAL_REMINDER });
    expect(
      forcedMessages.filter((message) => message.role === 'user' && message.content === FINAL_REMINDER),
    ).toHaveLength(1);
    expect(result.response.research).toMatchObject({
      steps: 2,
      toolCalls: 2,
      toolsUsed: ['decode_vin', 'web_search'],
    });
  });

  for (const [label, invalidContent] of [
    ['отдельный объект товара вместо полного JSON', INVALID_PRODUCT_OBJECT],
    ['оборванный невалидный JSON', '{"vehicle":{"make":"Honda"},"items":['],
  ] as const) {
    it(`(b) ${label} на forced final → одна repair-попытка возвращает валидный JSON; steps/usage учитывают оба вызова`, async () => {
      const env = envWith({ AI_PARTS_MAX_STEPS: '2' });
      const script = scriptedFetch([
        toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"амортизаторы"}' }], {
          usage: usage(10, 10, 2),
        }),
        finalEnvelope(invalidContent, { reasoning: 'Финальный ответ', usage: usage(20, 20, 3) }),
        finalEnvelope(modelOutput(), { reasoning: 'Исправленный ответ', usage: usage(30, 30, 4) }),
      ]);
      const fake = fakeToolkit();

      const result = await runAiSelection(
        depsWith({ env, fetchImpl: script.fetchImpl, toolkit: fake.toolkit }),
        PHOTO_INPUT,
      );

      expect(script.calls).toHaveLength(3);
      expect(fake.calls).toHaveLength(1); // repair-вызов инструменты не использует
      const forced = script.calls[1]!.payload;
      expect(forced['tools']).toBeUndefined();
      expect(forced['response_format']).toEqual({ type: 'json_object' });

      const repair = script.calls[2]!.payload;
      expect(repair['tools']).toBeUndefined();
      expect(repair['tool_choice']).toBeUndefined();
      expect(repair['response_format']).toEqual({ type: 'json_object' });
      expect(repair['thinking']).toEqual({ type: 'enabled' });
      expect(repair['temperature']).toBe(0.1);
      expect(repair['max_tokens']).toBe(4_096);
      expect(repair['model']).toBe('deepseek-flash');

      const repairMessages = repair['messages'] as Array<Record<string, any>>;
      // system, user, assistant(tool_calls), tool, user-напоминание, assistant(невалидный content), user(repair)
      expect(repairMessages).toHaveLength(7);
      expect(repairMessages[4]).toEqual({ role: 'user', content: FINAL_REMINDER });
      expect(repairMessages[5]).toMatchObject({
        role: 'assistant',
        content: invalidContent,
        reasoning: 'Финальный ответ',
      });
      expect(repairMessages[6]!.role).toBe('user');
      expect(repairMessages[6]!.content).toContain('Предыдущий ответ не соответствует требуемой схеме.');
      expect(repairMessages[6]!.content).toContain('полный JSON-объект');
      expect(repairMessages[6]!.content).toContain('vehicle{...}, items[...], warnings[...]');
      expect(repairMessages[6]!.content).toContain('Не вызывай инструменты');
      // Напоминание не продублировано.
      expect(
        repairMessages.filter((message) => message.role === 'user' && message.content === FINAL_REMINDER),
      ).toHaveLength(1);

      expect(result.response.items).toHaveLength(1);
      expect(result.response.items[0]).toMatchObject({ brand: 'KYB', article: '341001' });
      expect(result.response.research).toMatchObject({
        reasoningEnabled: true,
        steps: 3, // шаг с tool_call + принудительный финал + repair
        toolCalls: 1,
        toolsUsed: ['web_search'],
        reasoningTokens: 9,
      });
      expect(result.usage).toEqual({ promptTokens: 60, completionTokens: 60, reasoningTokens: 9 });
      const serialized = JSON.stringify(result.response);
      expect(serialized).not.toContain('51601-SDN-A02');
      expect(serialized).not.toContain('Финальный ответ');
      expect(serialized).not.toContain('Исправленный ответ');
      expect(serialized).not.toContain('"usage"');
    });
  }

  it('(c) repair тоже невалиден → 502 AI_INVALID_RESPONSE; ровно одна repair-попытка, четвёртый ответ не запрашивается', async () => {
    const env = envWith({ AI_PARTS_MAX_STEPS: '2' });
    const script = scriptedFetch([
      toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"q"}' }], { usage: usage(10, 10, 1) }),
      finalEnvelope(INVALID_PRODUCT_OBJECT, { usage: usage(10, 10, 1) }),
      finalEnvelope(JSON.stringify({ brand: 'HONDA' }), { usage: usage(10, 10, 1) }),
      finalEnvelope(modelOutput(), { usage: usage(10, 10, 1) }), // не должен запрашиваться
    ]);
    const fake = fakeToolkit();

    const error = await expectAppError(
      runAiSelection(depsWith({ env, fetchImpl: script.fetchImpl, toolkit: fake.toolkit }), PHOTO_INPUT),
    );
    expect(error.code).toBe('AI_INVALID_RESPONSE');
    expect(error.statusCode).toBe(502);
    expect(error.message).not.toContain('51601');
    expect(script.calls).toHaveLength(3);
    expect(fake.calls).toHaveLength(1);
    expect(JSON.stringify(script.calls[2]!.payload['messages'])).toContain('Предыдущий ответ не соответствует');
  });

  it('(d) обычный ранний финальный ответ не запускает repair и не получает финальное напоминание', async () => {
    const script = scriptedFetch([finalEnvelope(modelOutput(), { usage: usage(5, 6, 1) })]);
    const fake = fakeToolkit();

    const result = await runAiSelection(
      depsWith({ fetchImpl: script.fetchImpl, toolkit: fake.toolkit }),
      PHOTO_INPUT,
    );

    expect(script.calls).toHaveLength(1);
    const payload = script.calls[0]!.payload;
    expect(payload['tools']).toEqual(modelToolDefinitions(fake.toolkit));
    expect(payload['response_format']).toBeUndefined();
    const messagesJson = JSON.stringify(payload['messages']);
    expect(messagesJson).not.toContain('Лимит шагов/инструментов исчерпан');
    expect(messagesJson).not.toContain('Предыдущий ответ не соответствует требуемой схеме');
    expect(result.response.research.steps).toBe(1);
  });

  it('(d2) невалидный ранний финал (без tool_calls, не forced) не repair-ится: сразу 502 AI_INVALID_RESPONSE, один запрос', async () => {
    const script = scriptedFetch([
      finalEnvelope(INVALID_PRODUCT_OBJECT, { usage: usage(5, 6, 1) }),
      finalEnvelope(modelOutput(), { usage: usage(5, 6, 1) }), // не должен запрашиваться
    ]);

    const error = await expectAppError(
      runAiSelection(depsWith({ fetchImpl: script.fetchImpl, toolkit: fakeToolkit().toolkit }), PHOTO_INPUT),
    );
    expect(error.code).toBe('AI_INVALID_RESPONSE');
    expect(error.statusCode).toBe(502);
    expect(script.calls).toHaveLength(1);
  });

  it('(e) время вышло до repair → 504 AI_TIMEOUT, repair-запрос не отправляется (дедлайн не превышен)', async () => {
    const env = envWith({ AI_PARTS_MAX_STEPS: '2' });
    let currentMs = NOW_MS;
    const base = scriptedFetch([
      toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"q"}' }], { usage: usage(10, 10, 1) }),
      finalEnvelope(INVALID_PRODUCT_OBJECT, { usage: usage(10, 10, 1) }),
      finalEnvelope(modelOutput(), { usage: usage(10, 10, 1) }), // не должен запрашиваться
    ]);
    const fetchImpl: DeepSeekFetch = async (url, init) => {
      const response = await base.fetchImpl(url, init);
      if (base.calls.length === 2) currentMs = NOW_MS + 500; // после финального ответа время вышло
      return response;
    };

    const started = Date.now();
    const error = await expectAppError(
      runAiSelection(
        {
          env,
          customerId: 'c1',
          loadOffers: async () => resultOf([offer()]),
          requestId: 'req-repair-deadline',
          fetchImpl,
          toolkit: fakeToolkit().toolkit,
          now: () => new Date(currentMs),
          deadline: NOW_MS + 100,
        },
        PHOTO_INPUT,
      ),
    );
    expect(error.code).toBe('AI_TIMEOUT');
    expect(error.statusCode).toBe(504);
    expect(base.calls).toHaveLength(2); // repair-запрос не отправлялся
    // Явный дедлайн ~20 с: резерв сжимается до total-1000, агенту остаётся ~1 с
    // (без резерва зависший fetch ждал бы ~20 с).
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('(e2) зависший repair-вызов ограничен остатком дедлайна → 504 AI_TIMEOUT и aborted-сигнал', async () => {
    const env = envWith({ AI_PARTS_MAX_STEPS: '2' });
    const base = scriptedFetch([
      toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"q"}' }], { usage: usage(10, 10, 1) }),
      finalEnvelope(INVALID_PRODUCT_OBJECT, { usage: usage(10, 10, 1) }),
    ]);
    const baseFetch = base.fetchImpl;
    const fetchImpl: DeepSeekFetch = async (url, init) => {
      if (base.calls.length >= 2) {
        // Третий (repair) запрос: фиксируем вызов и «зависаем» до срабатывания таймаута.
        base.calls.push({ url, init, payload: JSON.parse(init.body) as Record<string, any> });
        return new Promise<Response>(() => undefined);
      }
      return baseFetch(url, init);
    };

    const started = Date.now();
    const error = await expectAppError(
      runAiSelection(
        {
          env,
          customerId: 'c1',
          loadOffers: async () => resultOf([offer()]),
          requestId: 'req-repair-hang',
          fetchImpl,
          toolkit: fakeToolkit().toolkit,
          now: () => NOW,
          deadline: NOW_MS + 40,
        },
        PHOTO_INPUT,
      ),
    );
    expect(error.code).toBe('AI_TIMEOUT');
    expect(error.statusCode).toBe(504);
    expect(base.calls).toHaveLength(3);
    expect(base.calls[2]!.init.signal.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('(e3) ошибка провайдера на repair-вызове маппится как раньше: HTTP 500 → AI_PROVIDER_UNAVAILABLE 502', async () => {
    const env = envWith({ AI_PARTS_MAX_STEPS: '2' });
    const script = scriptedFetch([
      toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"q"}' }], { usage: usage(10, 10, 1) }),
      finalEnvelope(INVALID_PRODUCT_OBJECT, { usage: usage(10, 10, 1) }),
      new Response('{"error":"SECRET_REPAIR_PROVIDER_DETAIL"}', { status: 500 }),
    ]);

    const error = await expectAppError(
      runAiSelection(depsWith({ env, fetchImpl: script.fetchImpl, toolkit: fakeToolkit().toolkit }), PHOTO_INPUT),
    );
    expect(error.code).toBe('AI_PROVIDER_UNAVAILABLE');
    expect(error.statusCode).toBe(502);
    expect(error.message).not.toContain('SECRET_REPAIR_PROVIDER_DETAIL');
    expect(script.calls).toHaveLength(3);
  });
});

describe('runAiSelection: досрочный финал и ошибки аргументов/инструментов', () => {
  it('фото: модель не вызывает инструменты и сразу вернула итоговый JSON — принимается на первом шаге', async () => {
    const script = scriptedFetch([
      finalEnvelope(modelOutput(), { reasoning: 'Скрытое рассуждение', usage: usage(5, 6, 0) }),
    ]);
    const fake = fakeToolkit();
    const result = await runAiSelection(depsWith({ fetchImpl: script.fetchImpl, toolkit: fake.toolkit }), PHOTO_INPUT);

    expect(script.calls).toHaveLength(1);
    const payload = script.calls[0]!.payload;
    expect(payload['tools']).toEqual(modelToolDefinitions(fake.toolkit));
    expect(payload['tool_choice']).toBe('auto');
    expect(payload['thinking']).toEqual({ type: 'enabled' });
    expect(payload['response_format']).toBeUndefined();
    const userContent = payload['messages'][1].content as Array<Record<string, any>>;
    const textPart = userContent.find((part) => part['type'] === 'text');
    expect(textPart?.['text']).toContain('decode_vin');
    const imagePart = userContent.find((part) => part['type'] === 'image_url');
    expect(imagePart?.['image_url']?.['detail']).toBe('high');
    // В фото-режиме сырой VIN в промпт не добавляется (он появился только в ответе модели).
    expect(JSON.stringify(payload['messages'])).not.toContain(VIN);

    expect(fake.calls).toEqual([]);
    expect(result.response.research).toEqual({
      reasoningEnabled: true,
      steps: 1,
      toolCalls: 0,
      toolsUsed: [],
      sources: [],
      reasoningTokens: 0,
      fapiCredits: 0,
    });
    expect(result.usage).toEqual({ promptTokens: 5, completionTokens: 6, reasoningTokens: 0 });
    expect(JSON.stringify(result.response)).not.toContain('Скрытое рассуждение');
    expect(result.response.items).toHaveLength(1);
  });

  it('битый JSON аргументов и не-объект → INVALID_TOOL_ARGUMENTS (не исполняются); неизвестный инструмент и исключение toolkit → ok:false и продолжение', async () => {
    const script = scriptedFetch([
      toolCallEnvelope(
        [
          { id: 'bad_json', name: 'web_search', arguments: '{не json' },
          { id: 'bad_shape', name: 'check_offers', arguments: '["KYB","341001"]' },
          { id: 'unknown_1', name: 'unknown_tool', arguments: '{"x":1}' },
          { id: 'throws_1', name: 'web_fetch', arguments: '{"url":"https://boom.example/"}' },
        ],
        { usage: usage(10, 10, 2) },
      ),
      toolCallEnvelope([{ id: 'good_1', name: 'web_search', arguments: '{"query":"правильный запрос"}' }], {
        usage: usage(10, 10, 2),
      }),
      finalEnvelope(modelOutput(), { usage: usage(10, 10, 2) }),
    ]);
    const fake = fakeToolkit({
      unknown_tool: () => ({
        result: { ok: false, available: true, code: 'UNKNOWN_TOOL', message: 'Неизвестный инструмент' },
        trace: { name: 'unknown_tool', ok: false, summary: 'Неизвестный инструмент' },
      }),
      web_fetch: () => {
        throw new Error('SECRET_TOOL_DETAIL_должен_быть_скрыт');
      },
      web_search: () => ({
        result: { ok: true, results: [] },
        trace: { name: 'web_search', ok: true, summary: 'Поиск выполнен' },
      }),
    });

    const result = await runAiSelection(depsWith({ fetchImpl: script.fetchImpl, toolkit: fake.toolkit }), PHOTO_INPUT);

    // Невалидные аргументы не исполнялись и не расходовали callIndex.
    expect(fake.calls.map((call) => `${call.name}#${call.callIndex}`)).toEqual([
      'unknown_tool#0',
      'web_fetch#1',
      'web_search#2',
    ]);
    expect(script.calls).toHaveLength(3);

    const secondMessages = script.calls[1]!.payload['messages'] as Array<Record<string, any>>;
    const assistant = secondMessages[2]!;
    expect(assistant['role']).toBe('assistant');
    expect(assistant['tool_calls']).toHaveLength(4);
    const toolMessages = secondMessages.filter((message) => message['role'] === 'tool');
    expect(toolMessages).toHaveLength(4);
    const byId = new Map(toolMessages.map((message) => [message['tool_call_id'] as string, message]));

    for (const id of ['bad_json', 'bad_shape']) {
      const content = JSON.parse(byId.get(id)!['content'] as string) as Record<string, unknown>;
      expect(content['ok']).toBe(false);
      expect(content['code']).toBe('INVALID_TOOL_ARGUMENTS');
      expect(typeof content['message']).toBe('string');
      expect(byId.get(id)!['name']).toBe(id === 'bad_json' ? 'web_search' : 'check_offers');
    }
    expect(JSON.parse(byId.get('unknown_1')!['content'] as string)).toEqual({
      ok: false,
      available: true,
      code: 'UNKNOWN_TOOL',
      message: 'Неизвестный инструмент',
    });
    const failedContent = byId.get('throws_1')!['content'] as string;
    expect(JSON.parse(failedContent)).toMatchObject({ ok: false, code: 'TOOL_EXECUTION_FAILED' });
    expect(failedContent).not.toContain('SECRET_TOOL_DETAIL');
    expect(JSON.stringify(script.calls[1]!.payload['messages'])).not.toContain('SECRET_TOOL_DETAIL');

    // Исполнены: unknown_tool, web_fetch (бросил), web_search — 3; невалидные аргументы не считаются.
    expect(result.response.research).toEqual({
      reasoningEnabled: true,
      steps: 3,
      toolCalls: 3,
      toolsUsed: ['unknown_tool', 'web_fetch', 'web_search'],
      sources: [],
      reasoningTokens: 6,
      fapiCredits: 0,
    });
    expect(result.response.items).toHaveLength(1);
  });
});

describe('runAiSelection: лимиты инструментов, шагов и дедлайн', () => {
  it('maxToolCalls: лишние tool calls получают TOOL_CALL_LIMIT и не исполняются; usage суммируется (opencode fallback)', async () => {
    const env = envWith({ AI_PARTS_MAX_TOOL_CALLS: '2' });
    const script = scriptedFetch([
      toolCallEnvelope(
        [
          { id: 's1', name: 'web_search', arguments: '{"query":"A"}' },
          { id: 's2', name: 'web_search', arguments: '{"query":"B"}' },
          { id: 's3', name: 'web_search', arguments: '{"query":"C"}' },
          { id: 's4', name: 'check_offers', arguments: '{"brand":"KYB","article":"341001"}' },
        ],
        {
          usage: {
            prompt_tokens: 5,
            completion_tokens: 6,
            opencode: { tokens: { reasoning: 4 } },
          },
        },
      ),
      finalEnvelope(modelOutput(), {
        usage: { prompt_tokens: 7, completion_tokens: 8, completion_tokens_details: { reasoning_tokens: 9 } },
      }),
    ]);
    const fake = fakeToolkit({
      web_search: () => ({ result: { ok: true, results: [] }, trace: { name: 'web_search', ok: true, summary: 'ok' } }),
    });

    const result = await runAiSelection(
      depsWith({ env, fetchImpl: script.fetchImpl, toolkit: fake.toolkit }),
      PHOTO_INPUT,
    );

    expect(fake.calls.map((call) => `${call.name}:${(call.args as { query?: string }).query ?? ''}#${call.callIndex}`)).toEqual([
      'web_search:A#0',
      'web_search:B#1',
    ]);
    const secondMessages = script.calls[1]!.payload['messages'] as Array<Record<string, any>>;
    const toolMessages = secondMessages.filter((message) => message['role'] === 'tool');
    expect(toolMessages).toHaveLength(4);
    const limitMessage = JSON.parse(toolMessages[2]!['content'] as string) as Record<string, unknown>;
    expect(limitMessage).toEqual({
      ok: false,
      code: 'TOOL_CALL_LIMIT',
      message: 'Лимит вызовов инструментов исчерпан, сформируй итоговый ответ по имеющимся данным.',
    });
    expect(toolMessages[2]!['tool_call_id']).toBe('s3');
    expect(JSON.parse(toolMessages[3]!['content'] as string)).toEqual(limitMessage);
    expect(toolMessages[3]!['name']).toBe('check_offers');

    expect(result.response.research).toEqual({
      reasoningEnabled: true,
      steps: 2,
      toolCalls: 2,
      toolsUsed: ['web_search'],
      sources: [],
      reasoningTokens: 13,
      fapiCredits: 0,
    });
    expect(result.usage).toEqual({ promptTokens: 12, completionTokens: 14, reasoningTokens: 13 });
  });

  it('VIN: предварительный decode_vin расходует бюджет maxToolCalls; следующий вызов модели получает TOOL_CALL_LIMIT', async () => {
    const env = envWith({ AI_PARTS_MAX_TOOL_CALLS: '1' });
    const decodeResult = { ok: true, best: { make: 'Honda', model: 'Accord', year: 2009 } };
    const script = scriptedFetch([
      toolCallEnvelope(
        [{ id: 'offers_1', name: 'check_offers', arguments: '{"brand":"KYB","article":"341001"}' }],
        { usage: usage(10, 10, 3) },
      ),
      finalEnvelope(modelOutput(), { usage: usage(10, 10, 1) }),
    ]);
    const fake = fakeToolkit({
      decode_vin: () => ({ result: decodeResult, trace: { name: 'decode_vin', ok: true, summary: 'VIN декодирован' } }),
    });

    const result = await runAiSelection(depsWith({ env, fetchImpl: script.fetchImpl, toolkit: fake.toolkit }), VIN_INPUT);

    expect(fake.calls).toEqual([{ name: 'decode_vin', args: { vin: VIN }, callIndex: 0 }]);
    const secondMessages = script.calls[1]!.payload['messages'] as Array<Record<string, any>>;
    const toolMessage = secondMessages.find((message) => message['role'] === 'tool')!;
    expect(JSON.parse(toolMessage['content'] as string)).toMatchObject({ ok: false, code: 'TOOL_CALL_LIMIT' });
    expect(result.response.research).toEqual({
      reasoningEnabled: true,
      steps: 2,
      toolCalls: 1,
      toolsUsed: ['decode_vin'],
      sources: [],
      reasoningTokens: 4,
      fapiCredits: 0,
    });
  });

  it('maxSteps: последний шаг вынужденно финальный — без tools, с response_format json_object', async () => {
    const env = envWith({ AI_PARTS_MAX_STEPS: '2' });
    const script = scriptedFetch([
      toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"q"}' }], { usage: usage(10, 10, 3) }),
      finalEnvelope(modelOutput(), { usage: usage(10, 10, 2) }),
    ]);
    const fake = fakeToolkit();

    const result = await runAiSelection(depsWith({ env, fetchImpl: script.fetchImpl, toolkit: fake.toolkit }), PHOTO_INPUT);

    expect(script.calls).toHaveLength(2);
    expect(fake.calls).toHaveLength(1);
    const forced = script.calls[1]!.payload;
    expect(forced['tools']).toBeUndefined();
    expect(forced['tool_choice']).toBeUndefined();
    expect(forced['response_format']).toEqual({ type: 'json_object' });
    expect(forced['thinking']).toEqual({ type: 'enabled' });
    expect(result.response.research.steps).toBe(2);
    expect(result.usage).toEqual({ promptTokens: 20, completionTokens: 20, reasoningTokens: 5 });
  });

  it('финальный вынужденный шаг без content (даже с tool_calls) → 502 AI_INVALID_RESPONSE, лишних запросов нет', async () => {
    const env = envWith({ AI_PARTS_MAX_STEPS: '2' });
    const script = scriptedFetch([
      toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"q"}' }]),
      toolCallEnvelope([{ id: 's2', name: 'web_search', arguments: '{"query":"q2"}' }], { content: null }),
    ]);
    const fake = fakeToolkit();

    const error = await expectAppError(
      runAiSelection(depsWith({ env, fetchImpl: script.fetchImpl, toolkit: fake.toolkit }), PHOTO_INPUT),
    );
    expect(error.code).toBe('AI_INVALID_RESPONSE');
    expect(error.statusCode).toBe(502);
    expect(script.calls).toHaveLength(2);
    expect(fake.calls).toHaveLength(1);
  });

  it('finish_reason=length на промежуточном шаге → 502 AI_RESPONSE_TRUNCATED', async () => {
    const script = scriptedFetch([
      toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"q"}' }], {
        finish: 'length',
        content: null,
      }),
    ]);
    const error = await expectAppError(
      runAiSelection(depsWith({ fetchImpl: script.fetchImpl, toolkit: fakeToolkit().toolkit }), PHOTO_INPUT),
    );
    expect(error.code).toBe('AI_RESPONSE_TRUNCATED');
    expect(error.statusCode).toBe(502);
  });

  it('дедлайн истёк до первого обращения к модели → 504 AI_TIMEOUT, ни DeepSeek, ни офферов', async () => {
    const script = scriptedFetch([finalEnvelope(modelOutput())]);
    const loader = fakeLoader();
    const error = await expectAppError(
      runAiSelection(
        {
          env: envWith(),
          customerId: 'c1',
          loadOffers: loader.loadOffers,
          requestId: 'req-expired',
          fetchImpl: script.fetchImpl,
          now: () => NOW,
          deadline: NOW_MS - 1,
        },
        VIN_INPUT,
      ),
    );
    expect(error.code).toBe('AI_TIMEOUT');
    expect(error.statusCode).toBe(504);
    expect(script.calls).toHaveLength(0);
    expect(loader.calls).toHaveLength(0);
  });

  it('таймаут обращения = min(AI_PARTS_TIMEOUT_MS, остаток дедлайна): зависший fetch обрывается по дедлайну', async () => {
    let observedSignal: AbortSignal | undefined;
    const fetchImpl: DeepSeekFetch = (_url, init) => {
      observedSignal = init.signal;
      return new Promise<Response>(() => undefined);
    };
    const started = Date.now();
    const error = await expectAppError(
      runAiSelection(
        {
          env: envWith(),
          customerId: 'c1',
          loadOffers: async () => resultOf([offer()]),
          requestId: 'req-deadline',
          fetchImpl,
          toolkit: fakeToolkit().toolkit,
          now: () => NOW,
          deadline: NOW_MS + 30,
        },
        PHOTO_INPUT,
      ),
    );
    expect(error.code).toBe('AI_TIMEOUT');
    expect(error.statusCode).toBe(504);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('дедлайн истёк между шагами: после tool call следующий запрос к модели не выполняется', async () => {
    let currentMs = NOW_MS;
    const script = scriptedFetch([
      toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"q"}' }]),
      finalEnvelope(modelOutput()),
    ]);
    const fake = fakeToolkit({
      web_search: () => {
        currentMs = NOW_MS + 500;
        return { result: { ok: true, results: [] }, trace: { name: 'web_search', ok: true, summary: 'ok' } };
      },
    });
    const error = await expectAppError(
      runAiSelection(
        {
          env: envWith(),
          customerId: 'c1',
          loadOffers: async () => resultOf([offer()]),
          requestId: 'req-between',
          fetchImpl: script.fetchImpl,
          toolkit: fake.toolkit,
          now: () => new Date(currentMs),
          deadline: NOW_MS + 100,
        },
        PHOTO_INPUT,
      ),
    );
    expect(error.code).toBe('AI_TIMEOUT');
    expect(error.statusCode).toBe(504);
    expect(fake.calls).toHaveLength(1);
    expect(script.calls).toHaveLength(1);
  });

  it('зависший toolkit.execute ограничен общим дедлайном → 504 AI_TIMEOUT', async () => {
    const script = scriptedFetch([
      toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"q"}' }]),
      finalEnvelope(modelOutput()),
    ]);
    const fake = fakeToolkit({
      web_search: () => new Promise<AiToolExecution>(() => undefined),
    });
    const started = Date.now();
    const error = await expectAppError(
      runAiSelection(
        {
          env: envWith(),
          customerId: 'c1',
          loadOffers: async () => resultOf([offer()]),
          requestId: 'req-tool-deadline',
          fetchImpl: script.fetchImpl,
          toolkit: fake.toolkit,
          now: () => NOW,
          deadline: NOW_MS + 30,
        },
        PHOTO_INPUT,
      ),
    );
    expect(error.code).toBe('AI_TIMEOUT');
    expect(error.statusCode).toBe(504);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(fake.calls).toHaveLength(1);
    expect(script.calls).toHaveLength(1);
  });
});

describe('runAiSelection: валидация research.sources, кэш FAPI и редакция VIN', () => {
  it('sources: только http(s) без credentials, дедупликация, ≤8, title очищен/обрезан; FAPI credits=0 при кэше', async () => {
    const longTitle = `Второй\n  источник\t${'x'.repeat(250)}`;
    const results: Array<Record<string, unknown>> = [
      { title: 'JS', url: 'javascript:alert(1)' },
      { title: 'С кредами', url: 'https://demo-user:fixture-only@creds.example/x' },
      { title: 'FTP', url: 'ftp://files.example/a' },
      { title: 'Пусто', url: '   ' },
      { title: 'Не URL', url: 'not a url' },
      { title: 'Первый', url: 'https://one.example/a' },
      { title: 'Дубль', url: 'https://one.example/a' },
      { title: longTitle, url: 'https://two.example/b' },
      { url: 'https://three.example/c' },
      { title: 42, url: 'https://four.example/d' },
      { title: 'Пятый', url: 'https://five.example/e' },
      { title: 'Шестой', url: 'https://six.example/f' },
      { title: 'Седьмой', url: 'https://seven.example/g' },
      { title: 'Восьмой', url: 'https://eight.example/h' },
      { title: 'Девятый (сверх лимита)', url: 'https://nine.example/i' },
    ];
    const script = scriptedFetch([
      toolCallEnvelope(
        [{ id: 's1', name: 'web_search', arguments: '{"query":"q"}' }],
        { usage: usage(10, 10, 1) },
      ),
      finalEnvelope(modelOutput(), { usage: usage(10, 10, 1) }),
    ]);
    const fake = fakeToolkit({
      web_search: () => ({
        result: { ok: true, provider: 'duckduckgo', query: 'q', results, count: results.length },
        trace: { name: 'web_search', ok: true, summary: 'Найдено 15' },
      }),
    });
    const analogCalls: Array<{ brand: string; article: string; requestId: string }> = [];
    const analogsLoader = async (input: { brand: string; article: string; requestId: string }) => {
      analogCalls.push(input);
      return {
        status: 'ready' as const,
        items: [],
        sourceItems: [],
        fromCache: false,
        creditsDelta: 3,
        article: input.article,
      };
    };

    const result = await runAiSelection(
      depsWith({ fetchImpl: script.fetchImpl, toolkit: fake.toolkit, analogsLoader }),
      PHOTO_INPUT,
    );

    const research = result.response.research;
    expect(research.sources).toHaveLength(8);
    expect(research.sources.map((source) => source.url)).toEqual([
      'https://one.example/a',
      'https://two.example/b',
      'https://three.example/c',
      'https://four.example/d',
      'https://five.example/e',
      'https://six.example/f',
      'https://seven.example/g',
      'https://eight.example/h',
    ]);
    expect(research.sources[0]!.title).toBe('Первый');
    expect(research.sources[1]!.title).toBe(`Второй источник ${'x'.repeat(250)}`.slice(0, 200));
    expect(research.sources[1]!.title.length).toBe(200);
    expect(research.sources[2]!.title).toBe('three.example');
    expect(research.sources[3]!.title).toBe('four.example');
    for (const source of research.sources) {
      expect(source.url.startsWith('https://')).toBe(true);
      expect(source.url).not.toContain('user:pass');
      expect(source.title.length).toBeGreaterThan(0);
      expect(source.title.length).toBeLessThanOrEqual(200);
    }
    expect(JSON.stringify(research.sources)).not.toContain('javascript:');
    expect(JSON.stringify(research.sources)).not.toContain('ftp://');
    expect(research.toolCalls).toBe(1);
    expect(research.fapiCredits).toBe(3);
    expect(research.toolsUsed).toEqual(['web_search', 'fapi_get_crosses']);
    expect(analogCalls).toEqual([{ brand: 'KYB', article: '341001', requestId: 'req-agent-1:analogs:0' }]);
    expect(research.reasoningTokens).toBe(2);
    expect(result.usage).toEqual({ promptTokens: 20, completionTokens: 20, reasoningTokens: 2 });
  });

  it('VIN в заголовке источника маскируется, а источник с VIN в URL отбрасывается', async () => {
    const script = scriptedFetch([
      toolCallEnvelope([{ id: 's1', name: 'web_search', arguments: '{"query":"q"}' }], { usage: usage(10, 10, 1) }),
      finalEnvelope(modelOutput(), { usage: usage(10, 10, 1) }),
    ]);
    const fake = fakeToolkit({
      web_search: () => ({
        result: {
          ok: true,
          results: [
            { title: `Амортизатор для ${VIN}`, url: 'https://parts.example/accord' },
            { title: 'С VIN в ссылке', url: `https://leak.example/vin/${VIN}` },
            { title: 'Чистый источник', url: 'https://clean.example/accord' },
          ],
        },
        trace: { name: 'web_search', ok: true, summary: 'ok' },
      }),
    });

    const result = await runAiSelection(depsWith({ fetchImpl: script.fetchImpl, toolkit: fake.toolkit }), VIN_INPUT);
    const serialized = JSON.stringify(result.response);
    expect(serialized).not.toContain(VIN);
    expect(result.response.research.sources).toEqual([
      { title: `Амортизатор для ${VIN_MASKED}`, url: 'https://parts.example/accord' },
      { title: 'Чистый источник', url: 'https://clean.example/accord' },
    ]);
    // Модель получила декодированный VIN (заглушка toolkit) в user-сообщении.
    const firstUser = script.calls[0]!.payload['messages'][1].content as string;
    expect(firstUser).toContain('<vin_decoder_result>');
  });
});

function analogDto(
  overrides: Partial<import('../quotes.js').AnalogsItemDto> = {},
): import('../quotes.js').AnalogsItemDto {
  return {
    brand: 'KYB',
    article: '341001',
    articleOriginal: '341001',
    articleNormalized: '341001',
    name: 'Амортизатор KYB',
    isOriginal: false,
    rating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
    ...overrides,
  };
}

describe('runAiSelection: только оригиналы — скрытый fapi_get_crosses, non-OEM фильтр и backend-аналоги', () => {
  it('модель не получает fapi_get_crosses; её вызов → TOOL_NOT_AVAILABLE без исполнения, кредита и расхода callIndex', async () => {
    const script = scriptedFetch([
      toolCallEnvelope(
        [
          { id: 'fapi_bad', name: 'fapi_get_crosses', arguments: '{"brand":"KYB","article":"341001"}' },
          { id: 'ok_search', name: 'web_search', arguments: '{"query":"оригинальный номер Honda"}' },
        ],
        { usage: usage(10, 10, 1) },
      ),
      finalEnvelope(modelOutput(), { usage: usage(10, 10, 2) }),
    ]);
    const fake = fakeToolkit({
      fapi_get_crosses: () => ({
        result: { ok: true, creditsSpent: 5, analogs: [] },
        trace: { name: 'fapi_get_crosses', ok: true, summary: 'НЕ ДОЛЖЕН ВЫЗЫВАТЬСЯ', creditsSpent: 5 },
      }),
    });

    const result = await runAiSelection(
      depsWith({ fetchImpl: script.fetchImpl, toolkit: fake.toolkit }),
      PHOTO_INPUT,
    );

    const firstPayload = script.calls[0]!.payload;
    expect(firstPayload['tools'].map((tool: { function: { name: string } }) => tool.function.name)).toEqual([
      'decode_vin',
      'web_search',
      'web_fetch',
      'check_offers',
    ]);
    expect(JSON.stringify(firstPayload['tools'])).not.toContain('fapi_get_crosses');

    // Скрытый инструмент не исполнялся и не занял callIndex: web_search получил index 0.
    expect(fake.calls.map((call) => `${call.name}#${call.callIndex}`)).toEqual(['web_search#0']);

    const secondMessages = script.calls[1]!.payload['messages'] as Array<Record<string, any>>;
    const toolMessages = secondMessages.filter((message) => message['role'] === 'tool');
    expect(toolMessages).toHaveLength(2);
    const fapiMessage = toolMessages.find((message) => message['tool_call_id'] === 'fapi_bad')!;
    expect(fapiMessage['name']).toBe('fapi_get_crosses');
    const fapiContent = JSON.parse(fapiMessage['content'] as string) as Record<string, unknown>;
    expect(fapiContent).toMatchObject({ ok: false, code: 'TOOL_NOT_AVAILABLE' });
    expect(typeof fapiContent['message']).toBe('string');
    expect(fapiMessage['content']).not.toContain('НЕ ДОЛЖЕН ВЫЗЫВАТЬСЯ');
    expect(toolMessages.find((message) => message['tool_call_id'] === 'ok_search')).toMatchObject({
      name: 'web_search',
    });

    expect(result.response.research).toEqual({
      reasoningEnabled: true,
      steps: 2,
      toolCalls: 1,
      toolsUsed: ['web_search'],
      sources: [],
      reasoningTokens: 3,
      fapiCredits: 0,
    });
    expect(result.response.analogGroups).toEqual([]);
  });

  it('non-OEM позиции отбрасываются с AI_NON_OEM_FILTERED_WARNING; items/analogGroups только по OEM', async () => {
    const content = modelOutput({
      items: [
        { brand: 'KYB', article: '341001', kind: 'aftermarket', reason: 'аналог', confidence: 'high' },
        { brand: 'HONDA', article: '51601-SDN-A02', kind: 'oem', reason: 'Оригинал Honda', confidence: 'high' },
        { brand: 'TRW', article: 'JGM1001', kind: 'unknown', reason: 'непонятно', confidence: 'low' },
      ],
      warnings: ['Сомнение модели'],
    });
    const script = scriptedFetch([finalEnvelope(content, { usage: usage(10, 10, 0) })]);
    const fake = fakeToolkit();
    const loaderCalls: Array<{ brand: string; article: string }> = [];
    const loadOffers: SiteOffersLoader = async (input) => {
      loaderCalls.push(input);
      return resultOf([
        offer({
          brand: input.brand,
          article: input.article,
          name: `Оригинал ${input.brand} ${input.article}`,
        }),
      ]);
    };
    const analogs = fakeAnalogsLoader((input) => ({
      status: 'ready',
      items: [],
      sourceItems: [],
      article: input.article,
    }));

    const result = await runAiSelection(
      depsWith({
        fetchImpl: script.fetchImpl,
        toolkit: fake.toolkit,
        loadOffers,
        analogsLoader: analogs.loader,
      }),
      PHOTO_INPUT,
    );

    expect(fake.calls).toEqual([]);
    expect(loaderCalls).toEqual([{ brand: 'HONDA', article: '51601-SDN-A02' }]);
    expect(analogs.calls).toEqual([
      { brand: 'HONDA', article: '51601-SDN-A02', requestId: 'req-agent-1:analogs:0' },
    ]);
    expect(result.response.items).toHaveLength(1);
    expect(result.response.items[0]).toMatchObject({
      id: 'ai-1',
      brand: 'HONDA',
      article: '51601-SDN-A02',
      kind: 'oem',
      name: 'Оригинал HONDA 51601-SDN-A02',
    });
    expect(result.response.analogGroups).toHaveLength(1);
    expect(result.response.analogGroups[0]).toMatchObject({
      id: 'analog-1',
      itemId: 'ai-1',
      brand: 'HONDA',
      article: '51601-SDN-A02',
      name: 'Оригинал HONDA 51601-SDN-A02',
      analogsStatus: 'ready',
      analogs: [],
      analogsTotal: 0,
    });
    expect(result.response.warnings).toEqual(['Сомнение модели', AI_NON_OEM_FILTERED_WARNING]);
    expect(result.response.research).toMatchObject({
      steps: 1,
      toolCalls: 0,
      toolsUsed: ['fapi_get_crosses'],
      fapiCredits: 0,
      reasoningTokens: 0,
    });
  });

  it('все позиции non-OEM → items:[], analogGroups:[], ни офферы, ни FAPI не вызываются; оба warning', async () => {
    const content = modelOutput({
      items: [
        { brand: 'KYB', article: '341001', kind: 'aftermarket', reason: 'аналог', confidence: 'high' },
        { brand: 'FEBI', article: 'F-9', kind: 'unknown', reason: 'неизвестно', confidence: 'low' },
      ],
      warnings: ['Модель сомневается'],
    });
    const script = scriptedFetch([finalEnvelope(content)]);
    let loaderCalls = 0;
    const analogs = fakeAnalogsLoader((input) => ({
      status: 'ready',
      items: [],
      article: input.article,
    }));

    const result = await runAiSelection(
      depsWith({
        fetchImpl: script.fetchImpl,
        toolkit: fakeToolkit().toolkit,
        loadOffers: async () => {
          loaderCalls += 1;
          return resultOf([offer()]);
        },
        analogsLoader: analogs.loader,
      }),
      PHOTO_INPUT,
    );

    expect(loaderCalls).toBe(0);
    expect(analogs.calls).toHaveLength(0);
    expect(result.response.items).toEqual([]);
    expect(result.response.analogGroups).toEqual([]);
    expect(result.response.warnings).toEqual([
      'Модель сомневается',
      AI_NON_OEM_FILTERED_WARNING,
      AI_NO_CANDIDATES_WARNING,
    ]);
    expect(result.response.research).toMatchObject({
      steps: 1,
      toolCalls: 0,
      toolsUsed: [],
      fapiCredits: 0,
    });
  });

  it('backend-аналоги: последовательные requestId :analogs:0/1, credits суммируются, группа есть и без exact-оффера', async () => {
    const content = modelOutput({
      items: [
        { brand: 'HONDA', article: '51601-SDN-A02', kind: 'oem', reason: 'Оригинал передний', confidence: 'high' },
        { brand: 'HONDA', article: '51602-SDN-A02', kind: 'oem', reason: 'Оригинал правый', confidence: 'medium' },
      ],
    });
    const script = scriptedFetch([finalEnvelope(content, { usage: usage(10, 10, 2) })]);
    const offersByKey: Record<string, SiteOffer[]> = {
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
      'HONDA|51602-SDN-A02': [
        offer({
          brand: 'KYB',
          article: '341001',
          name: 'Аналог KYB 341001',
          retailPriceKopecks: 7_000,
          isOriginal: true,
        }),
      ],
    };
    const loadOffers: SiteOffersLoader = async (input) =>
      resultOf(offersByKey[`${input.brand}|${input.article}`] ?? []);

    const firstOutcome: FapiSearchOutcome = {
      status: 'ready',
      items: [
        analogDto({
          brand: 'KYB',
          article: '341001',
          rating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
        }),
        analogDto({
          brand: 'SACHS',
          article: '315 001',
          name: 'Амортизатор SACHS',
          rating: { positive: 0, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' },
        }),
      ],
      sourceItems: [
        analogDto({
          brand: 'HONDA',
          article: '51601-SDN-A02',
          articleOriginal: '51601-SDN-A02',
          articleNormalized: '51601-SDN-A02',
          name: 'Амортизатор оригинальный Honda',
          isOriginal: true,
          rating: { positive: 0, negative: 0, manufacturerConfirmed: false, level: 'consultation' },
        }),
      ],
      fromCache: false,
      creditsDelta: 1,
      article: '51601-SDN-A02',
    };
    const secondOutcome: FapiSearchOutcome = {
      status: 'blocked_external',
      items: [],
      article: '51602-SDN-A02',
      reason: 'FAPI не настроен',
    };
    const analogs = fakeAnalogsLoader((_input, index) => (index === 0 ? firstOutcome : secondOutcome));

    const result = await runAiSelection(
      depsWith({
        fetchImpl: script.fetchImpl,
        toolkit: fakeToolkit().toolkit,
        loadOffers,
        analogsLoader: analogs.loader,
      }),
      PHOTO_INPUT,
    );

    expect(analogs.calls).toEqual([
      { brand: 'HONDA', article: '51601-SDN-A02', requestId: 'req-agent-1:analogs:0' },
      { brand: 'HONDA', article: '51602-SDN-A02', requestId: 'req-agent-1:analogs:1' },
    ]);
    expect(result.response.items).toHaveLength(1);
    expect(result.response.items[0]).toMatchObject({
      id: 'ai-1',
      brand: 'HONDA',
      article: '51601-SDN-A02',
      kind: 'oem',
      name: 'Оригинальный амортизатор Honda 51601-SDN-A02',
      availability: 'in_stock',
    });
    expect(result.response.items[0]!.offers).toHaveLength(1);
    expect(result.response.items[0]!.offers[0]).toMatchObject({
      brand: 'HONDA',
      article: '51601-SDN-A02',
      retailPriceKopecks: 23_000,
    });
    expect(result.response.items[0]!.bestOffer.retailPriceKopecks).toBe(23_000);

    expect(result.response.analogGroups).toHaveLength(2);
    const firstGroup = result.response.analogGroups[0]!;
    expect(firstGroup).toMatchObject({
      id: 'analog-1',
      itemId: 'ai-1',
      brand: 'HONDA',
      article: '51601-SDN-A02',
      name: 'Амортизатор оригинальный Honda',
      reason: 'Оригинал передний',
      confidence: 'high',
      analogsStatus: 'ready',
      analogsTotal: 2,
      analogsTruncated: false,
    });
    expect(firstGroup.analogs.map((analog) => `${analog.brand}|${analog.article}`)).toEqual([
      'SACHS|315 001',
      'KYB|341001',
    ]);
    expect('warning' in firstGroup).toBe(false);
    expect('HONDA' === firstGroup.analogs[0]?.brand).toBe(false);

    const secondGroup = result.response.analogGroups[1]!;
    expect(secondGroup).toMatchObject({
      id: 'analog-2',
      itemId: null,
      brand: 'HONDA',
      article: '51602-SDN-A02',
      name: null,
      reason: 'Оригинал правый',
      confidence: 'medium',
      analogsStatus: 'blocked_external',
      analogs: [],
      analogsTotal: 0,
      analogsTruncated: false,
      warning: AI_ANALOGS_BLOCKED_WARNING,
    });
    // per-group warning не дублируется в глобальных warnings; items[] без офферов не даёт NO_OFFERS (есть другой item).
    expect(result.response.warnings).toEqual([]);
    expect(result.response.research).toMatchObject({
      steps: 1,
      toolCalls: 0,
      toolsUsed: ['fapi_get_crosses'],
      reasoningTokens: 2,
      fapiCredits: 1,
    });
  });

  it('ошибка/исключение аналогов не роняет подбор: группа error, остальные продолжаются, credits суммируются', async () => {
    const content = modelOutput({
      items: [
        { brand: 'HONDA', article: 'A1', kind: 'oem', reason: '1', confidence: 'high' },
        { brand: 'HONDA', article: 'A2', kind: 'oem', reason: '2', confidence: 'high' },
        { brand: 'HONDA', article: 'A3', kind: 'oem', reason: '3', confidence: 'high' },
      ],
    });
    const script = scriptedFetch([finalEnvelope(content)]);
    const analogs = fakeAnalogsLoader((input) => {
      if (input.article === 'A1') throw new Error('DB SECRET ANALOG ERROR');
      if (input.article === 'A2') {
        return {
          status: 'error',
          items: [],
          article: 'A2',
          error: { code: 'upstream_error', message: 'RAW_PROVIDER_SECRET', retryable: true },
          creditsDelta: 1,
        };
      }
      return {
        status: 'ready',
        items: [
          analogDto({
            brand: 'KYB',
            article: 'X1',
            articleOriginal: 'X1',
            articleNormalized: 'X1',
            name: 'Аналог KYB',
          }),
        ],
        sourceItems: [],
        fromCache: false,
        creditsDelta: 2,
        article: 'A3',
      };
    });

    const result = await runAiSelection(
      depsWith({
        fetchImpl: script.fetchImpl,
        toolkit: fakeToolkit().toolkit,
        loadOffers: async () => resultOf([]),
        analogsLoader: analogs.loader,
        requestId: 'req-err',
      }),
      PHOTO_INPUT,
    );

    expect(result.response.items).toEqual([]);
    expect(result.response.warnings).toEqual([AI_NO_OFFERS_WARNING]);
    expect(result.response.analogGroups).toHaveLength(3);
    expect(result.response.analogGroups[0]).toMatchObject({
      id: 'analog-1',
      itemId: null,
      analogsStatus: 'error',
      analogs: [],
      analogsTotal: 0,
      warning: AI_ANALOGS_ERROR_WARNING,
    });
    expect(result.response.analogGroups[1]).toMatchObject({
      analogsStatus: 'error',
      warning: AI_ANALOGS_ERROR_WARNING,
    });
    expect(result.response.analogGroups[2]).toMatchObject({
      analogsStatus: 'ready',
      analogsTotal: 1,
    });
    expect(result.response.analogGroups[2]!.analogs[0]).toMatchObject({ brand: 'KYB', article: 'X1' });
    expect(analogs.calls.map((call) => call.requestId)).toEqual([
      'req-err:analogs:0',
      'req-err:analogs:1',
      'req-err:analogs:2',
    ]);
    expect(result.response.research.fapiCredits).toBe(3); // 0 (throw) + 1 (error outcome) + 2 (ready)
    expect(result.response.research.toolsUsed).toEqual(['fapi_get_crosses']);
    expect(result.response.research.toolCalls).toBe(0);
    const serialized = JSON.stringify(result.response);
    expect(serialized).not.toContain('DB SECRET ANALOG ERROR');
    expect(serialized).not.toContain('RAW_PROVIDER_SECRET');
  });

  it('резерв AI_ANALOGS_RESERVE_MS: при analogsLoader агент получает дедлайн минус резерв (зависший fetch → быстрый AI_TIMEOUT)', async () => {
    let observedSignal: AbortSignal | undefined;
    const fetchImpl: DeepSeekFetch = (_url, init) => {
      observedSignal = init.signal;
      return new Promise<Response>(() => undefined);
    };
    const analogs = fakeAnalogsLoader((input) => ({ status: 'ready', items: [], article: input.article }));
    const started = Date.now();
    const error = await expectAppError(
      runAiSelection(
        {
          env: envWith(),
          customerId: 'c1',
          loadOffers: async () => resultOf([offer()]),
          requestId: 'req-reserve',
          fetchImpl,
          toolkit: fakeToolkit().toolkit,
          analogsLoader: analogs.loader,
          now: () => NOW,
          deadline: NOW_MS + AI_ANALOGS_RESERVE_MS + 40,
        },
        PHOTO_INPUT,
      ),
    );
    expect(error.code).toBe('AI_TIMEOUT');
    expect(error.statusCode).toBe(504);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(observedSignal?.aborted).toBe(true);
    expect(analogs.calls).toHaveLength(0);
  });

  it('остаток дедлайна на аналоги: зависший loader обрывается, следующие группы — error без вызова; подбор не падает', async () => {
    const env = envWith();
    const content = modelOutput({
      items: [
        { brand: 'HONDA', article: 'A1', kind: 'oem', reason: '1', confidence: 'high' },
        { brand: 'HONDA', article: 'A2', kind: 'oem', reason: '2', confidence: 'high' },
      ],
    });
    const script = scriptedFetch([finalEnvelope(content)]);
    let currentMs = NOW_MS;
    const totalDeadline = NOW_MS + AI_ANALOGS_RESERVE_MS + 100;
    const analogs = fakeAnalogsLoader((input) => {
      if (input.article === 'A1') {
        currentMs = totalDeadline + 10_000; // время вышло, пока «висит» первый запрос
        return new Promise<FapiSearchOutcome>(() => undefined);
      }
      return { status: 'ready', items: [], article: input.article };
    });

    const started = Date.now();
    const result = await runAiSelection(
      {
        env,
        customerId: 'c1',
        loadOffers: async () => {
          currentMs = totalDeadline - 60; // после офферов до дедлайна осталось 60 мс
          return resultOf([]);
        },
        requestId: 'req-analog-deadline',
        fetchImpl: script.fetchImpl,
        toolkit: fakeToolkit().toolkit,
        analogsLoader: analogs.loader,
        now: () => new Date(currentMs),
        deadline: totalDeadline,
      },
      PHOTO_INPUT,
    );

    expect(Date.now() - started).toBeLessThan(2_000);
    expect(analogs.calls).toEqual([
      { brand: 'HONDA', article: 'A1', requestId: 'req-analog-deadline:analogs:0' },
    ]);
    expect(result.response.analogGroups).toHaveLength(2);
    expect(result.response.analogGroups[0]).toMatchObject({
      id: 'analog-1',
      analogsStatus: 'error',
      analogs: [],
      analogsTotal: 0,
      warning: AI_ANALOGS_ERROR_WARNING,
    });
    expect(result.response.analogGroups[1]).toMatchObject({
      id: 'analog-2',
      analogsStatus: 'error',
      analogs: [],
      analogsTotal: 0,
      warning: AI_ANALOGS_ERROR_WARNING,
    });
    expect(result.response.research.toolsUsed).toEqual(['fapi_get_crosses']);
    expect(result.response.research.fapiCredits).toBe(0);
  });
});

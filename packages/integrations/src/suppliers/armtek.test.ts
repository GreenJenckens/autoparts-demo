/**
 * Тесты адаптера АРМТЕК (REST, Basic Auth): без ключей — blocked_external,
 * реальные ответы разбираются, неподтверждённые цена/остаток/срок и валюта не
 * превращаются в ноль, а исключаются.
 */

import { describe, expect, it } from 'vitest';

import type { HttpTransport } from '../http';
import { createFakeTransport, jsonResponse } from '../test-support/fake';
import { armtekDeliveryDays, createArmtekAdapter, parseArmtekDateTime } from './armtek';

const CONFIG = {
  login: 'login',
  password: 'password',
  vkorg: '4000',
  kunnrRg: '0000123456',
} as const;

const STUB_TRANSPORT: HttpTransport = {
  async request() {
    return {
      status: 'error',
      error: { code: 'network', message: 'тестовая сеть отключена', retryable: false },
    };
  },
};

function response(rows: readonly unknown[], status = 200): unknown {
  return {
    STATUS: status,
    MESSAGES: [],
    RESP: { ARRAY: rows },
  };
}

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    PIN: 'OC90',
    BRAND: 'MANN',
    NAME: 'Фильтр масляный',
    PRICE: '1234.56',
    RVALUE: '5',
    WAERS: 'RUB',
    DLVDT: '20261108120000',
    ANALOG: '',
    ...overrides,
  };
}

const NOW = new Date(2026, 10, 6, 12, 0, 0);

describe('АРМТЕК: доступ и контекст клиента', () => {
  it('без логина и контекста клиента — blocked_external с именами полей', async () => {
    const { transport } = createFakeTransport(() => jsonResponse(response([])));
    const adapter = createArmtekAdapter({ transport });

    expect(adapter.status()).toBe('blocked_external');
    const result = await adapter.searchByArticle({ article: 'OC90' });
    expect(result.status).toBe('blocked_external');
    if (result.status === 'blocked_external') {
      expect(result.missing).toContain('ARMTEK_LOGIN');
      expect(result.missing).toContain('ARMTEK_PASSWORD');
      expect(result.missing).toContain('ARMTEK_VKORG');
      expect(result.missing).toContain('ARMTEK_KUNNR_RG');
    }
  });

  it('без VKORG/KUNNR_RG источник не включается', async () => {
    const { transport } = createFakeTransport(() => jsonResponse(response([])));
    const adapter = createArmtekAdapter({ config: { login: 'l', password: 'p', vkorg: '', kunnrRg: '' }, transport });

    expect(adapter.status()).toBe('blocked_external');
    const result = await adapter.searchByArticle({ article: 'OC90' });
    expect(result.status).toBe('blocked_external');
    if (result.status === 'blocked_external') {
      expect(result.missing).toContain('ARMTEK_VKORG');
      expect(result.missing).not.toContain('ARMTEK_LOGIN');
    }
  });

  it('ключи есть, транспорта нет — error not_configured, а не ready', async () => {
    const adapter = createArmtekAdapter({ config: CONFIG });
    expect(adapter.status()).toBe('error');
    const result = await adapter.searchByArticle({ article: 'OC90' });
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('not_configured');
  });
});

describe('АРМТЕК: запрос и разбор', () => {
  it('POST с Basic Auth и параметрами клиента; срок и цена подтверждены', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(response([row()])));
    const adapter = createArmtekAdapter({ config: CONFIG, transport, now: () => NOW });

    const result = await adapter.searchByArticle({ article: 'OC90', brand: 'MANN' });

    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.offers).toHaveLength(1);
      expect(result.offers[0]).toMatchObject({
        brand: 'MANN',
        article: 'OC90',
        purchasePriceKopecks: 123456,
        quantity: 5,
        deliveryDays: 2,
        supplierId: 'armtek',
        isOriginal: true,
      });
    }

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.init.method).toBe('POST');
    expect(call?.url).toBe('https://ws.armtek.ru/api/ws_search/search?format=json');
    expect(call?.init.headers.Authorization).toBe(
      `Basic ${Buffer.from('login:password', 'utf8').toString('base64')}`,
    );
    const body = new URLSearchParams(call?.init.body ?? '');
    expect(body.get('VKORG')).toBe('4000');
    expect(body.get('KUNNR_RG')).toBe('0000123456');
    expect(body.get('PIN')).toBe('OC90');
    expect(body.get('BRAND')).toBe('MANN');
    expect(body.get('QUERY_TYPE')).toBe('1');
  });

  it('аналоги запрашиваются только при exactOnly=false', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(response([])));
    const adapter = createArmtekAdapter({ config: CONFIG, transport, now: () => NOW });

    await adapter.searchByArticle({ article: 'OC90', exactOnly: false });

    const body = new URLSearchParams(calls[0]?.init.body ?? '');
    expect(body.get('QUERY_TYPE')).toBe('2');
  });

  it('не-RUB, отсутствие срока и аналог при exactOnly=true отбрасываются', async () => {
    const rows = [
      row(),
      row({ WAERS: 'USD' }),
      row({ DLVDT: '', WRNTDT: '' }),
      row({ ANALOG: '1' }),
      row({ PRICE: '' }),
      row({ RVALUE: '0' }),
    ];
    const { transport } = createFakeTransport(() => jsonResponse(response(rows)));
    const adapter = createArmtekAdapter({ config: CONFIG, transport, now: () => NOW });

    const result = await adapter.searchByArticle({ article: 'OC90' });

    expect(result.status).toBe('ready');
    if (result.status === 'ready') {
      expect(result.offers.map((offer) => offer.article)).toEqual(['OC90', 'OC90']);
      expect(result.offers.map((offer) => offer.quantity)).toEqual([5, 0]);
      expect(result.warnings.length).toBeGreaterThan(0);
    }
  });

  it('пустая ARRAY — ready без предложений, без пустого успеха', async () => {
    const { transport } = createFakeTransport(() => jsonResponse(response([])));
    const adapter = createArmtekAdapter({ config: CONFIG, transport, now: () => NOW });

    const result = await adapter.searchByArticle({ article: 'OC90' });

    expect(result.status).toBe('ready');
    if (result.status === 'ready') expect(result.offers).toHaveLength(0);
  });

  it('STATUS 401 — auth; STATUS 500 — retryable upstream_error', async () => {
    for (const [status, code] of [
      [401, 'auth'],
      [500, 'upstream_error'],
    ] as const) {
      const { transport } = createFakeTransport(() => jsonResponse({ STATUS: status, MESSAGES: [], RESP: {} }));
      const adapter = createArmtekAdapter({ config: CONFIG, transport, now: () => NOW });
      const result = await adapter.searchByArticle({ article: 'OC90' });
      expect(result.status).toBe('error');
      if (result.status === 'error') expect(result.error.code).toBe(code);
    }
  });

  it('сообщение MESSAGES типа A — ошибка, данные не используются', async () => {
    const { transport } = createFakeTransport(() =>
      jsonResponse({ STATUS: 200, MESSAGES: [{ TYPE: 'A', TEXT: 'ошибка' }], RESP: { ARRAY: [row()] } }),
    );
    const adapter = createArmtekAdapter({ config: CONFIG, transport, now: () => NOW });

    const result = await adapter.searchByArticle({ article: 'OC90' });

    expect(result.status).toBe('error');
  });

  it('артикул. Демонстрационная, 1 символов — invalid_input без сетевого вызова', async () => {
    const { transport, calls } = createFakeTransport(() => jsonResponse(response([])));
    const adapter = createArmtekAdapter({ config: CONFIG, transport, now: () => NOW });

    const result = await adapter.searchByArticle({ article: 'X'.repeat(41) });

    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('invalid_input');
    expect(calls).toHaveLength(0);
  });
});

describe('АРМТЕК: дата поставки', () => {
  it('YYYYMMDDHHMMSS разбирается в дату, иначе null', () => {
    expect(parseArmtekDateTime('20261108120000')?.getFullYear()).toBe(2026);
    expect(parseArmtekDateTime('2026-11-08')).toBeNull();
    expect(parseArmtekDateTime(undefined)).toBeNull();
  });

  it('срок — целые сутки вверх, прошедшая дата — 0', () => {
    expect(armtekDeliveryDays({ DLVDT: '20261108120000' }, NOW)).toBe(2);
    expect(armtekDeliveryDays({ DLVDT: '20261101120000' }, NOW)).toBe(0);
    expect(armtekDeliveryDays({}, NOW)).toBeNull();
  });
});

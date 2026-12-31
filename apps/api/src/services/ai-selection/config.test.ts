import { loadEnv, type Env } from '@autopartsdemo/config';
import { describe, expect, it } from 'vitest';

import { normalizeDeepSeekBaseUrl, resolveAiSelectionConfig } from './config.js';
import { maskVin, normalizeVin } from './vin.js';

function envWith(overrides: Record<string, string | undefined> = {}): Env {
  return loadEnv({
    AI_PARTS_ENABLED: "true",
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://127.0.0.1:5433/autopartsdemo',
    LOG_LEVEL: 'silent',
    ...overrides,
  });
}

describe('resolveAiSelectionConfig: доступность ИИ-подбора', () => {
  it('без ключа: available=false, модель и таймауты по умолчанию, сети нет', () => {
    const resolved = resolveAiSelectionConfig(envWith());
    expect(resolved.available).toBe(false);
    expect(resolved.apiKey).toBeNull();
    expect(resolved.baseUrl).toBe('https://api.deepseek.com');
    expect(resolved.model).toBe('deepseek-flash');
    expect(resolved.timeoutMs).toBe(60_000);
    expect(resolved.totalTimeoutMs).toBe(180_000);
    expect(resolved.maxTokens).toBe(4_096);
    expect(resolved.maxSteps).toBe(8);
    expect(resolved.maxToolCalls).toBe(16);
  });

  it('читает агентные лимиты из env (per-call timeout, total timeout, max steps/tool calls)', () => {
    const resolved = resolveAiSelectionConfig(
      envWith({
        DEEPSEEK_API_KEY: 'sk-unit-test',
        AI_PARTS_TIMEOUT_MS: '45000',
        AI_PARTS_TOTAL_TIMEOUT_MS: '240000',
        AI_PARTS_MAX_TOKENS: '8192',
        AI_PARTS_MAX_STEPS: '12',
        AI_PARTS_MAX_TOOL_CALLS: '30',
      }),
    );
    expect(resolved.timeoutMs).toBe(45_000);
    expect(resolved.totalTimeoutMs).toBe(240_000);
    expect(resolved.maxTokens).toBe(8_192);
    expect(resolved.maxSteps).toBe(12);
    expect(resolved.maxToolCalls).toBe(30);
  });

  it('с ключом: available=true', () => {
    const resolved = resolveAiSelectionConfig(envWith({ DEEPSEEK_API_KEY: 'sk-unit-test' }));
    expect(resolved.available).toBe(true);
    expect(resolved.apiKey).toBe('sk-unit-test');
  });

  it('AI_PARTS_ENABLED=false выключает подбор даже с ключом', () => {
    const config = resolveAiSelectionConfig(
      envWith({ DEEPSEEK_API_KEY: 'sk-unit-test', AI_PARTS_ENABLED: 'false' }),
    );
    expect(config.available).toBe(false);
  });

  it('пустой/пробельный ключ → available=false', () => {
    expect(resolveAiSelectionConfig(envWith({ DEEPSEEK_API_KEY: '' })).available).toBe(false);
    expect(resolveAiSelectionConfig(envWith({ DEEPSEEK_API_KEY: '   ' })).available).toBe(false);
  });

  it('не-https base URL / userinfo / query → available=false без сетевых вызовов', () => {
    for (const bad of [
      'http://api.deepseek.com',
      'ftp://api.deepseek.com',
      'https://demo-user:fixture-only@example.test',
      'https://api.deepseek.com?x=1',
      'https://api.deepseek.com#frag',
      'not a url',
      'javascript:alert(1)',
    ]) {
      const config = resolveAiSelectionConfig(envWith({ DEEPSEEK_API_KEY: 'sk-unit-test', DEEPSEEK_BASE_URL: bad }));
      expect(config.available, bad).toBe(false);
      expect(config.baseUrl, bad).toBeNull();
    }
  });

  it('нормализует https base URL: убирает хвостовой слэш, сохраняет путь и порт', () => {
    expect(normalizeDeepSeekBaseUrl('https://api.deepseek.com/')).toBe('https://api.deepseek.com');
    expect(normalizeDeepSeekBaseUrl(' https://gateway.example.test:8443/v1/ ')).toBe(
      'https://gateway.example.test:8443/v1',
    );
    const config = resolveAiSelectionConfig(
      envWith({ DEEPSEEK_API_KEY: 'sk-unit-test', DEEPSEEK_BASE_URL: 'https://api.deepseek.com/' }),
    );
    expect(config.available).toBe(true);
    expect(config.baseUrl).toBe('https://api.deepseek.com');
  });
});

describe('VIN: нормализация и маска', () => {
  const VIN = '000DEMAA5T0000001';

  it('normalizeVin: trim, верхний регистр, удаление пробелов', () => {
    expect(normalizeVin('  000demaa 5t0000001  ')).toBe(VIN);
    expect(normalizeVin(VIN)).toBe(VIN);
  });

  it('normalizeVin отвергает неверную длину, I/O/Q и кириллицу', () => {
    expect(normalizeVin('000DEMAA5T000000')).toBeNull();
    expect(normalizeVin('000DEMAA5T00000016')).toBeNull();
    expect(normalizeVin('000DEMAA5T000000I')).toBeNull();
    expect(normalizeVin('000DEMAA5T000000O')).toBeNull();
    expect(normalizeVin('000DEMAA5T000000Q')).toBeNull();
    expect(normalizeVin('0Н0DEMAA5T0000001')).toBeNull();
    expect(normalizeVin(null)).toBeNull();
  });

  it('normalizeVin проверяет ASCII до toUpperCase: «ſ»/«K»-подобные подмены не превращаются в S/K', () => {
    // U+017F (Latin small letter long s) при toUpperCase() даёт ASCII «S».
    expect('ſ'.toUpperCase()).toBe('S');
    expect(normalizeVin('000DEMAA5T000000ſ')).toBeNull();
    // U+212A (Kelvin sign) канонически сворачивается NFC в ASCII «K» — тоже не принимаем.
    expect(normalizeVin('000DEMAA5T000000\u212A')).toBeNull();
    expect(normalizeVin('000DEMAA5T0000001\u200B')).toBeNull();
    // Обычные пробельные символы (в т.ч. неразрывный) по-прежнему удаляются.
    expect(normalizeVin('000demaa\u00a05t0000001')).toBe('000DEMAA5T0000001');
  });

  it('maskVin: 4 + 9 «•» + 4, полный VIN не раскрывается', () => {
    const masked = maskVin(VIN);
    expect(masked).toBe('000D•••••••••0001');
    expect(masked).toHaveLength(17);
    expect(masked?.replaceAll('•', '')).not.toBe(VIN);
    expect(maskVin('bad')).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';

import { ConfigError, loadEnv } from './env.js';

const VALID_SOURCE = {
  NODE_ENV: 'test',
  API_HOST: '127.0.0.1',
  API_PORT: '3001',
  DATABASE_URL: 'postgres://127.0.0.1:5433/autopartsdemo',
  SESSION_COOKIE_NAME: 'autopartsdemo_session',
  CRM_ORIGIN: 'http://127.0.0.1:5173',
  SITE_ORIGIN: 'http://127.0.0.1:5174',
  LOG_LEVEL: 'info',
} satisfies NodeJS.ProcessEnv;

describe('loadEnv', () => {
  it('возвращает типизированный объект для валидного окружения', () => {
    const env = loadEnv({ ...VALID_SOURCE });

    expect(env.NODE_ENV).toBe('test');
    expect(env.API_HOST).toBe('127.0.0.1');
    expect(env.API_PORT).toBe(3001);
    expect(env.DATABASE_URL).toBe('postgres://127.0.0.1:5433/autopartsdemo');
    expect(env.SESSION_COOKIE_NAME).toBe('autopartsdemo_session');
    expect(env.CRM_ORIGIN).toBe('http://127.0.0.1:5173');
    expect(env.SITE_ORIGIN).toBe('http://127.0.0.1:5174');
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.RATE_LIMIT_MAX, 'по умолчанию глобальный лимит 300/мин').toBe(300);
  });

  it('читает RATE_LIMIT_MAX из окружения и отвергает некорректные значения', () => {
    expect(loadEnv({ ...VALID_SOURCE, RATE_LIMIT_MAX: '2000' }).RATE_LIMIT_MAX).toBe(2000);
    expect(() => loadEnv({ ...VALID_SOURCE, RATE_LIMIT_MAX: '0' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, RATE_LIMIT_MAX: 'много' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, RATE_LIMIT_MAX: '20000' })).toThrowError(ConfigError);
  });

  it('бросает ConfigError с именем отсутствующего поля, если нет DATABASE_URL', () => {
    const source: NodeJS.ProcessEnv = { ...VALID_SOURCE };
    delete source.DATABASE_URL;

    expect(() => loadEnv(source)).toThrowError(ConfigError);

    try {
      loadEnv(source);
      expect.unreachable('loadEnv должен был упасть');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const configError = error as ConfigError;
      expect(configError.name).toBe('ConfigError');
      expect(configError.issues.join('\n')).toContain('DATABASE_URL');
      expect(configError.message).toContain('DATABASE_URL');
    }
  });

  it('не включает значения переменных в сообщение об ошибке (секреты не утекают)', () => {
    const source: NodeJS.ProcessEnv = {
      ...VALID_SOURCE,
      DATABASE_URL: 'mysql://user:supersecret@127.0.0.1:3306/db',
    };

    try {
      loadEnv(source);
      expect.unreachable('loadEnv должен был упасть');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).not.toContain('supersecret');
    }
  });

  it('подставляет API_PORT=3001 по умолчанию', () => {
    const source: NodeJS.ProcessEnv = { ...VALID_SOURCE };
    delete source.API_PORT;

    expect(loadEnv(source).API_PORT).toBe(3001);
  });

  it('не стартует в production без DATABASE_URL', () => {
    const source: NodeJS.ProcessEnv = { ...VALID_SOURCE, NODE_ENV: 'production' };
    delete source.DATABASE_URL;

    expect(() => loadEnv(source)).toThrowError(ConfigError);
  });

  it('отклоняет некорректные порт, NODE_ENV, LOG_LEVEL и пустой DATABASE_URL', () => {
    expect(() => loadEnv({ ...VALID_SOURCE, API_PORT: 'not-a-number' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, API_PORT: '70000' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, NODE_ENV: 'staging' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, LOG_LEVEL: 'verbose' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, DATABASE_URL: '   ' })).toThrowError(ConfigError);
  });

  it('применяет значения по умолчанию для необязательных переменных', () => {
    const env = loadEnv({ DATABASE_URL: VALID_SOURCE.DATABASE_URL });

    expect(env.NODE_ENV).toBe('development');
    expect(env.API_HOST).toBe('127.0.0.1');
    expect(env.API_PORT).toBe(3001);
    expect(env.SESSION_COOKIE_NAME).toBe('autopartsdemo_session');
    expect(env.CRM_ORIGIN).toBe('http://127.0.0.1:5173');
    expect(env.SITE_ORIGIN).toBe('http://127.0.0.1:5174');
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('нормализует origin и не пропускает лишние ключи', () => {
    const env = loadEnv({
      ...VALID_SOURCE,
      CRM_ORIGIN: 'http://127.0.0.1:5173/',
      LEAKY_EXTRA: 'ignored',
    });

    expect(env.CRM_ORIGIN).toBe('http://127.0.0.1:5173');
    expect(Object.keys(env)).not.toContain('LEAKY_EXTRA');
  });

  it('не мутирует исходный объект окружения', () => {
    const source: NodeJS.ProcessEnv = { ...VALID_SOURCE };
    const snapshot = { ...source };

    loadEnv(source);

    expect(source).toEqual(snapshot);
  });
});

describe('loadEnv: ИИ-подбор запчастей (DeepSeek)', () => {
  it('без ключа применяет безопасные значения по умолчанию, не ломая запуск', () => {
    const env = loadEnv({ ...VALID_SOURCE });

    expect(env.DEEPSEEK_API_KEY).toBeUndefined();
    expect(env.DEEPSEEK_BASE_URL).toBe('https://api.deepseek.com');
    expect(env.DEEPSEEK_MODEL).toBe('deepseek-flash');
    expect(env.AI_PARTS_ENABLED).toBe(false);
    expect(env.AI_PARTS_TIMEOUT_MS).toBe(60_000);
    expect(env.AI_PARTS_TOTAL_TIMEOUT_MS).toBe(180_000);
    expect(env.AI_PARTS_MAX_TOKENS).toBe(4_096);
    expect(env.AI_PARTS_MAX_STEPS).toBe(8);
    expect(env.AI_PARTS_MAX_TOOL_CALLS).toBe(16);
  });

  it('пустой/пробельный ключ трактуется как отсутствующий, непустой — читается', () => {
    expect(loadEnv({ ...VALID_SOURCE, DEEPSEEK_API_KEY: '' }).DEEPSEEK_API_KEY).toBeUndefined();
    expect(loadEnv({ ...VALID_SOURCE, DEEPSEEK_API_KEY: '   ' }).DEEPSEEK_API_KEY).toBeUndefined();
    expect(loadEnv({ ...VALID_SOURCE, DEEPSEEK_API_KEY: 'sk-synthetic-key' }).DEEPSEEK_API_KEY).toBe(
      'sk-synthetic-key',
    );
  });

  it('читает base URL, модель, таймаут и лимит токенов', () => {
    const env = loadEnv({
      ...VALID_SOURCE,
      DEEPSEEK_BASE_URL: 'https://gateway.example.test/v1',
      DEEPSEEK_MODEL: 'deepseek-flash',
      AI_PARTS_TIMEOUT_MS: '30000',
      AI_PARTS_TOTAL_TIMEOUT_MS: '240000',
      AI_PARTS_MAX_TOKENS: '8192',
      AI_PARTS_MAX_STEPS: '12',
      AI_PARTS_MAX_TOOL_CALLS: '24',
    });

    expect(env.DEEPSEEK_BASE_URL).toBe('https://gateway.example.test/v1');
    expect(env.DEEPSEEK_MODEL).toBe('deepseek-flash');
    expect(env.AI_PARTS_TIMEOUT_MS).toBe(30_000);
    expect(env.AI_PARTS_TOTAL_TIMEOUT_MS).toBe(240_000);
    expect(env.AI_PARTS_MAX_TOKENS).toBe(8_192);
    expect(env.AI_PARTS_MAX_STEPS).toBe(12);
    expect(env.AI_PARTS_MAX_TOOL_CALLS).toBe(24);
  });

  it('AI_PARTS_ENABLED понимает true/false/1/0 и отвергает мусор', () => {
    expect(loadEnv({ ...VALID_SOURCE, AI_PARTS_ENABLED: 'false' }).AI_PARTS_ENABLED).toBe(false);
    expect(loadEnv({ ...VALID_SOURCE, AI_PARTS_ENABLED: '0' }).AI_PARTS_ENABLED).toBe(false);
    expect(loadEnv({ ...VALID_SOURCE, AI_PARTS_ENABLED: 'true' }).AI_PARTS_ENABLED).toBe(true);
    expect(loadEnv({ ...VALID_SOURCE, AI_PARTS_ENABLED: '1' }).AI_PARTS_ENABLED).toBe(true);
    expect(loadEnv({ ...VALID_SOURCE, AI_PARTS_ENABLED: '' }).AI_PARTS_ENABLED).toBe(false);
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_ENABLED: 'sometimes' })).toThrowError(ConfigError);
  });

  it('отвергает таймаут/лимит токенов вне разумных границ', () => {
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_TIMEOUT_MS: '999' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_TIMEOUT_MS: '180001' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_TIMEOUT_MS: 'много' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_TOKENS: '255' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_TOKENS: '16385' })).toThrowError(ConfigError);
    expect(loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_TOKENS: '16384' }).AI_PARTS_MAX_TOKENS).toBe(16_384);
  });

  it('границы агентных лимитов: total timeout, max steps, max tool calls', () => {
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_TOTAL_TIMEOUT_MS: '29999' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_TOTAL_TIMEOUT_MS: '300001' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_TOTAL_TIMEOUT_MS: 'много' })).toThrowError(ConfigError);
    expect(loadEnv({ ...VALID_SOURCE, AI_PARTS_TOTAL_TIMEOUT_MS: '30000' }).AI_PARTS_TOTAL_TIMEOUT_MS).toBe(30_000);
    expect(loadEnv({ ...VALID_SOURCE, AI_PARTS_TOTAL_TIMEOUT_MS: '300000' }).AI_PARTS_TOTAL_TIMEOUT_MS).toBe(300_000);

    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_STEPS: '1' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_STEPS: '17' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_STEPS: 'много' })).toThrowError(ConfigError);
    expect(loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_STEPS: '2' }).AI_PARTS_MAX_STEPS).toBe(2);
    expect(loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_STEPS: '16' }).AI_PARTS_MAX_STEPS).toBe(16);

    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_TOOL_CALLS: '0' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_TOOL_CALLS: '41' })).toThrowError(ConfigError);
    expect(() => loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_TOOL_CALLS: 'много' })).toThrowError(ConfigError);
    expect(loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_TOOL_CALLS: '1' }).AI_PARTS_MAX_TOOL_CALLS).toBe(1);
    expect(loadEnv({ ...VALID_SOURCE, AI_PARTS_MAX_TOOL_CALLS: '40' }).AI_PARTS_MAX_TOOL_CALLS).toBe(40);
  });

  it('не включает значение ключа в сообщение ConfigError при другой некорректной переменной', () => {
    try {
      loadEnv({ ...VALID_SOURCE, DEEPSEEK_API_KEY: 'sk-synthetic-secret', AI_PARTS_TIMEOUT_MS: '0' });
      expect.unreachable('loadEnv должен был упасть');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).not.toContain('sk-synthetic-secret');
    }
  });
});

import { z } from 'zod';

/**
 * Ошибка конфигурации окружения. Бросается `loadEnv` и не содержит значений
 * переменных — только имена полей и причины (секреты не утекают в лог).
 */
export class ConfigError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Некорректная конфигурация окружения: ${issues.join('; ')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

const nodeEnvSchema = z.enum(['development', 'test', 'production']);

const logLevelSchema = z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

const databaseUrlSchema = z
  .string()
  .trim()
  .min(1, 'DATABASE_URL обязателен')
  .refine(
    (value) => /^postgres(ql)?:\/\/\S+$/.test(value),
    'DATABASE_URL должен быть строкой подключения postgres:// или postgresql://',
  );

/** Origin без завершающего слэша — в таком виде его сравнивает CORS. */
const originSchema = z
  .url('Ожидается абсолютный URL, например http://127.0.0.1:5173')
  .transform((value) => value.replace(/\/+$/, ''));

/** Пустая строка/пробелы → undefined: пустой секрет означает «не настроено», а не ошибку запуска. */
const optionalSecretSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
  z.string().trim().min(1, 'DEEPSEEK_API_KEY: пустое значение').max(4096).optional(),
);

/**
 * Булев флаг окружения: принимает true/false/1/0/yes/no/on/off (регистр не важен).
 * Пустая строка → значение по умолчанию. Некорректное значение — ConfigError.
 */
function booleanFlagSchema(defaultValue: boolean) {
  return z.preprocess((value) => {
    if (typeof value !== 'string') return value;
    const normalized = value.trim().toLowerCase();
    if (normalized.length === 0) return undefined;
    if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') return true;
    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') return false;
    return value;
  }, z.boolean({ error: 'Ожидается true или false' }).default(defaultValue));
}

export const envSchema = z.object({
  NODE_ENV: nodeEnvSchema.default('development'),
  API_HOST: z.string().trim().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
  DATABASE_URL: databaseUrlSchema,
  SESSION_COOKIE_NAME: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]+$/, 'SESSION_COOKIE_NAME: только латиница, цифры, «_» и «-»')
    .default('autopartsdemo_session'),
  CRM_ORIGIN: originSchema.default('http://127.0.0.1:5173'),
  SITE_ORIGIN: originSchema.default('http://127.0.0.1:5174'),
  /** Компания-владелец публичного сайта; без неё site API отдаёт 503. */
  SITE_COMPANY_ID: z.preprocess(
    (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
    z.uuid('SITE_COMPANY_ID должен быть UUID').optional(),
  ),
  /** Опциональный ключ Auto.dev для глобального VIN-декодера. */
  AUTO_DEV_API_KEY: z.preprocess(
    (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
    z.string().trim().min(1).optional(),
  ),
  LOG_LEVEL: logLevelSchema.default('info'),
  /**
   * Глобальный лимит запросов на IP в минуту. По умолчанию 300; поднимается только для
   * локальных e2e-прогонов (приёмка). Вход/восстановление пароля имеют отдельный,
   * более строгий лимит 10/мин и это поле не читают.
   */
  RATE_LIMIT_MAX: z.coerce
    .number()
    .int('RATE_LIMIT_MAX должен быть целым')
    .min(1, 'RATE_LIMIT_MAX >= 1')
    .max(10_000, 'RATE_LIMIT_MAX <= 10000')
    .default(300),
  /**
   * ИИ-подбор запчастей на сайте (DeepSeek, OpenAI-совместимый API).
   * Ключ — только серверный секрет; пустой/отсутствующий ключ не ломает запуск,
   * а честно переводит фичу в «недоступно» (503 AI_NOT_CONFIGURED).
   */
  DEEPSEEK_API_KEY: optionalSecretSchema,
  /** Base URL DeepSeek. Не-https значения трактуются как «ИИ не настроен», сетевых вызовов нет. */
  DEEPSEEK_BASE_URL: z
    .string()
    .trim()
    .min(1, 'DEEPSEEK_BASE_URL не может быть пустым')
    .max(2048, 'DEEPSEEK_BASE_URL слишком длинный')
    .default('https://api.deepseek.com'),
  /** Актуальный id модели DeepSeek Flash 4.1 (обслуживает DeepSeek-V4.1-Flash-1214). */
  DEEPSEEK_MODEL: z
    .string()
    .trim()
    .min(1, 'DEEPSEEK_MODEL не может быть пустым')
    .max(120, 'DEEPSEEK_MODEL слишком длинный')
    .regex(/^[A-Za-z0-9._:/-]+$/u, 'DEEPSEEK_MODEL: только латиница, цифры, «.», «_», «:», «/», «-»')
    .default('deepseek-flash'),
  /** Выключатель ИИ-подбора: false → status available=false, POST 503 AI_NOT_CONFIGURED. */
  AI_PARTS_ENABLED: booleanFlagSchema(false),
  /** Таймаут ОДНОГО обращения к DeepSeek, мс (включая чтение тела ответа). */
  AI_PARTS_TIMEOUT_MS: z.coerce
    .number()
    .int('AI_PARTS_TIMEOUT_MS должен быть целым')
    .min(1_000, 'AI_PARTS_TIMEOUT_MS >= 1000')
    .max(180_000, 'AI_PARTS_TIMEOUT_MS <= 180000')
    .default(60_000),
  /** Общий дедлайн всего агентного подбора (все шаги модели + инструменты), мс. */
  AI_PARTS_TOTAL_TIMEOUT_MS: z.coerce
    .number()
    .int('AI_PARTS_TOTAL_TIMEOUT_MS должен быть целым')
    .min(30_000, 'AI_PARTS_TOTAL_TIMEOUT_MS >= 30000')
    .max(300_000, 'AI_PARTS_TOTAL_TIMEOUT_MS <= 300000')
    .default(180_000),
  /** Максимум токенов одного ответа DeepSeek (reasoning + tool_calls / итоговый JSON). */
  AI_PARTS_MAX_TOKENS: z.coerce
    .number()
    .int('AI_PARTS_MAX_TOKENS должен быть целым')
    .min(256, 'AI_PARTS_MAX_TOKENS >= 256')
    .max(16_384, 'AI_PARTS_MAX_TOKENS <= 16384')
    .default(4_096),
  /** Максимум обращений к модели за один подбор, включая финальный вынужденный шаг. */
  AI_PARTS_MAX_STEPS: z.coerce
    .number()
    .int('AI_PARTS_MAX_STEPS должен быть целым')
    .min(2, 'AI_PARTS_MAX_STEPS >= 2')
    .max(16, 'AI_PARTS_MAX_STEPS <= 16')
    .default(8),
  /** Максимум реально исполняемых вызовов инструментов за подбор (включая предварительный decode_vin для VIN). */
  AI_PARTS_MAX_TOOL_CALLS: z.coerce
    .number()
    .int('AI_PARTS_MAX_TOOL_CALLS должен быть целым')
    .min(1, 'AI_PARTS_MAX_TOOL_CALLS >= 1')
    .max(40, 'AI_PARTS_MAX_TOOL_CALLS <= 40')
    .default(16),
});

export type Env = Readonly<z.infer<typeof envSchema>>;

function formatIssue(issue: z.ZodIssue): string {
  const path = issue.path.length > 0 ? issue.path.join('.') : '(корень)';
  return `${path}: ${issue.message}`;
}

/**
 * Разбирает и валидирует окружение.`.env` внутри пакета не читается — этим
 * занимается приложение (apps/api), чтобы пакет оставался чистым.
 *
 * @throws {ConfigError} если переменные отсутствуют или некорректны.
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    throw new ConfigError(result.error.issues.map(formatIssue));
  }

  return Object.freeze(result.data);
}

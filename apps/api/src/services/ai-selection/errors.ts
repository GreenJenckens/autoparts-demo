/** Безопасные прикладные ошибки ИИ-подбора: только коды и русские тексты, без деталей провайдера. */
import { AppError } from '@autopartsdemo/core';

import { AI_UNAVAILABLE_MESSAGE } from './config.js';

export function aiNotConfiguredError(): AppError {
  return new AppError('AI_NOT_CONFIGURED', AI_UNAVAILABLE_MESSAGE, 503);
}

export function aiInvalidResponseError(): AppError {
  return new AppError(
    'AI_INVALID_RESPONSE',
    'ИИ-подбор вернул некорректный ответ. Попробуйте повторить запрос.',
    502,
  );
}

/** Модель упёрлась в max_tokens (finish_reason='length') или не успела выдать полный ответ. */
export function aiResponseTruncatedError(): AppError {
  return new AppError(
    'AI_RESPONSE_TRUNCATED',
    'ИИ-подбор не успел сформировать полный ответ. Попробуйте повторить запрос.',
    502,
  );
}

/** Истёк таймаут одного обращения к провайдеру или общий дедлайн агентного подбора. */
export function aiTimeoutError(): AppError {
  return new AppError(
    'AI_TIMEOUT',
    'ИИ-подбор не получил ответ от DeepSeek вовремя. Попробуйте позже.',
    504,
  );
}

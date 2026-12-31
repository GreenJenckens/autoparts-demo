import { AppError, ValidationError } from '@autopartsdemo/core';
import type { FapiClient, IntegrationStatus, SupplierRegistry } from '@autopartsdemo/integrations';

import type { AppDeps } from '../types.js';

/** Реестр поставщиков: buildApp всегда подставляет его (или фейк в тестах). */
export function supplierRegistry(deps: AppDeps): SupplierRegistry {
  const registry = deps.suppliers;

  if (registry === undefined) {
    throw new AppError('SERVICE_UNAVAILABLE', 'Реестр поставщиков не сконфигурирован', 503);
  }

  return registry;
}

/** Клиент FAPI-аналогов: в production создаётся buildApp, в тестах — фейк. */
export function fapiClient(deps: AppDeps): FapiClient {
  const client = deps.fapi;

  if (client === undefined) {
    throw new AppError('SERVICE_UNAVAILABLE', 'Клиент FAPI не сконфигурирован', 503);
  }

  return client;
}

/** Разрешённые несекретные ключи настроек подключения поставщика. */
export const SUPPLIER_SETTINGS_ALLOWLIST = ['endpoint', 'account', 'note', 'priority'] as const;

export type SupplierSettingKey = (typeof SUPPLIER_SETTINGS_ALLOWLIST)[number];

export interface SupplierSettings {
  readonly [key: string]: unknown;
  readonly endpoint?: string;
  readonly account?: string;
  readonly note?: string;
  readonly priority?: number;
}

/** Ключи, похожие на секреты: хранить в БД и отдавать в API нельзя. */
const SECRET_SETTING_KEY_PATTERN =
  /(^|[_-])(key\d*|api[_-]?key|secret|password|passwd|token|authorization|bearer|private[_-]?key)([_-]|$)|secret$/i;

const MAX_TEXT_SETTING_LENGTH = 500;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Проверяет и нормализует патч настроек: только allowlist, только типы из
 * контракта. Несекретные неизвестные ключи и секреты → 400 VALIDATION_ERROR.
 */
export function validateSupplierSettings(patch: unknown): SupplierSettings {
  if (!isPlainObject(patch)) {
    throw new ValidationError('settings должен быть объектом');
  }

  const result: { endpoint?: string; account?: string; note?: string; priority?: number } = {};

  for (const [key, value] of Object.entries(patch)) {
    if (SECRET_SETTING_KEY_PATTERN.test(key)) {
      throw new ValidationError(
        `Настройки не должны содержать секреты (поле «${key}»): ключи хранятся только в окружении`,
      );
    }

    if (!(SUPPLIER_SETTINGS_ALLOWLIST as readonly string[]).includes(key)) {
      throw new ValidationError(
        `Недопустимый ключ настроек «${key}»: разрешены ${SUPPLIER_SETTINGS_ALLOWLIST.join(', ')}`,
      );
    }

    if (value === null || value === undefined) {
      continue;
    }

    if (key === 'endpoint') {
      if (typeof value !== 'string' || value.length > MAX_TEXT_SETTING_LENGTH) {
        throw new ValidationError('endpoint должен быть строкой URL длиной до 500 символов');
      }

      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        throw new ValidationError('endpoint должен быть корректным абсолютным URL');
      }

      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new ValidationError('endpoint должен использовать http:// или https://');
      }

      result.endpoint = value.trim();
      continue;
    }

    if (key === 'priority') {
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        throw new ValidationError('priority должен быть целым числом');
      }

      result.priority = value;
      continue;
    }

    // account / note
    if (typeof value !== 'string' || value.length > MAX_TEXT_SETTING_LENGTH) {
      throw new ValidationError(`${key} должен быть строкой длиной до 500 символов`);
    }

    if (key === 'account') {
      result.account = value.trim();
    } else {
      result.note = value.trim();
    }
  }

  return result;
}

/** Санитизация сохранённых настроек для отдачи в API: только allowlist. */
export function sanitizeSupplierSettings(settings: unknown): SupplierSettings {
  if (!isPlainObject(settings)) {
    return {};
  }

  const result: { endpoint?: string; account?: string; note?: string; priority?: number } = {};

  if (typeof settings.endpoint === 'string' && settings.endpoint.length > 0) {
    result.endpoint = settings.endpoint;
  }

  if (typeof settings.account === 'string') {
    result.account = settings.account;
  }

  if (typeof settings.note === 'string') {
    result.note = settings.note;
  }

  if (typeof settings.priority === 'number' && Number.isSafeInteger(settings.priority)) {
    result.priority = settings.priority;
  }

  return result;
}

/** PATCH-семантика: новый патч накладывается на существующие настройки. */
export function mergeSupplierSettings(existing: unknown, patch: SupplierSettings): SupplierSettings {
  return { ...sanitizeSupplierSettings(existing), ...patch };
}

/**
 * Статус поставщика для API: отключённый в настройках источник всегда
 * `blocked_external`; иначе — статус адаптера (без ключей он тоже blocked).
 */
export function computedSupplierStatus(enabled: boolean, adapterStatus: IntegrationStatus): IntegrationStatus {
  return enabled ? adapterStatus : 'blocked_external';
}

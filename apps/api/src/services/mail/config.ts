/**
 * SMTP-конфигурация компании: integration_secrets kind='mail',
 * integrationId='default'. Пароль хранится только в шифрованном секрете,
 * наружу/в аудит/логи не попадает.
 */
import { AppError, ValidationError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';

import {
  getSecret,
  listSecretPresence,
  saveSecret,
} from '../integration-secrets.js';

export const MAIL_SECRET_KIND = 'mail';
export const MAIL_SECRET_ID = 'default';

export interface MailConfig {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user: string;
  readonly password: string;
  readonly from: string;
  readonly fromName: string;
}

export interface LoadedMailConfig extends MailConfig {
  readonly updatedAt: string;
}

export interface MailConfigInput {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user: string;
  readonly from: string;
  readonly fromName: string;
  readonly password?: string;
}

const HOST_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,253}[A-Za-z0-9])?$/u;
const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;

function validateText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw new ValidationError(`${label}: ожидается строка`);
  const text = value.trim();
  if (text.length === 0 || text.length > max || CONTROL.test(text)) {
    throw new ValidationError(`${label}: непустая строка до ${max} символов без переводов строк`);
  }

  return text;
}

function validateEmail(value: unknown, label: string): string {
  const email = validateText(value, label, 320);
  if (!EMAIL_PATTERN.test(email)) throw new ValidationError(`${label}: некорректный email`);

  return email;
}

function validatePassword(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new ValidationError('SMTP password: непустая строка до 512 символов без переводов строк');
  }

  return value;
}

export function validateMailConfigInput(input: MailConfigInput): MailConfig {
  const host = validateText(input.host, 'SMTP host', 255);
  if (!HOST_PATTERN.test(host)) {
    throw new ValidationError('SMTP host: ожидается имя хоста или IP без схемы и path');
  }
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65_535) {
    throw new ValidationError('SMTP port: целое число 1..65535');
  }
  if (typeof input.secure !== 'boolean') throw new ValidationError('SMTP secure: boolean');
  const user = validateText(input.user, 'SMTP user', 320);
  const from = validateEmail(input.from, 'Отправитель (from)');
  const fromName = validateText(input.fromName, 'Имя отправителя', 200);
  const password = validatePassword(input.password);

  return {
    host,
    port: input.port,
    secure: input.secure,
    user,
    password,
    from,
    fromName,
  };
}

function parseStoredConfig(secret: Record<string, unknown>): MailConfig {
  return validateMailConfigInput({
    host: typeof secret['host'] === 'string' ? secret['host'] : '',
    port: typeof secret['port'] === 'number' ? secret['port'] : Number.NaN,
    secure: secret['secure'] === true,
    user: typeof secret['user'] === 'string' ? secret['user'] : '',
    password: typeof secret['password'] === 'string' ? secret['password'] : '',
    from: typeof secret['from'] === 'string' ? secret['from'] : '',
    fromName: typeof secret['fromName'] === 'string' ? secret['fromName'] : '',
  });
}

/** Конфиг + updatedAt; null — SMTP не настроен. */
export async function loadMailConfig(
  db: Database,
  companyId: string,
): Promise<LoadedMailConfig | null> {
  const presence = await listSecretPresence(db, companyId, MAIL_SECRET_KIND);
  const meta = presence.get(MAIL_SECRET_ID);
  if (meta === undefined) return null;

  const secret = await getSecret(db, {
    companyId,
    kind: MAIL_SECRET_KIND,
    integrationId: MAIL_SECRET_ID,
  });
  if (secret === null) return null;

  try {
    return { ...parseStoredConfig(secret), updatedAt: meta.updatedAt };
  } catch {
    // Секрет испорчен/неполный: не подставляем его в отправку и не раскрываем значения.
    throw new AppError(
      'MAIL_NOT_CONFIGURED',
      'Сохранённые настройки SMTP некорректны; сохраните их заново',
      503,
    );
  }
}

/** Сохраняет конфиг, сохраняя старый пароль при обновлении без password. */
export async function saveMailConfig(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly input: MailConfigInput;
  },
): Promise<LoadedMailConfig> {
  const existing = await loadMailConfig(db, params.companyId);
  const passwordInput = params.input.password;
  let password: string;

  if (passwordInput === undefined) {
    if (existing === null) {
      throw new AppError('MAIL_PASSWORD_REQUIRED', 'Укажите пароль SMTP для первой настройки', 400);
    }
    password = existing.password;
  } else {
    if (typeof passwordInput !== 'string' || passwordInput.trim().length === 0) {
      throw new ValidationError('SMTP password: непустая строка');
    }
    password = passwordInput;
  }

  const config = validateMailConfigInput({ ...params.input, password });
  const summary = await saveSecret(db, {
    companyId: params.companyId,
    userId: params.userId,
    kind: MAIL_SECRET_KIND,
    integrationId: MAIL_SECRET_ID,
    secret: { ...config },
  });

  return { ...config, updatedAt: summary.updatedAt };
}

export function mailSettingsDto(
  config: LoadedMailConfig | null,
): {
  readonly configured: boolean;
  readonly host: string | null;
  readonly port: number | null;
  readonly secure: boolean | null;
  readonly user: string | null;
  readonly from: string | null;
  readonly fromName: string | null;
  readonly passwordSet: boolean;
  readonly updatedAt: string | null;
} {
  if (config === null) {
    return {
      configured: false,
      host: null,
      port: null,
      secure: null,
      user: null,
      from: null,
      fromName: null,
      passwordSet: false,
      updatedAt: null,
    };
  }

  return {
    configured: true,
    host: config.host,
    port: config.port,
    secure: config.secure,
    user: config.user,
    from: config.from,
    fromName: config.fromName,
    passwordSet: true,
    updatedAt: config.updatedAt,
  };
}

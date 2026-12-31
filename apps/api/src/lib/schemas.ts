import { z } from 'zod';

import { ROLES } from '@autopartsdemo/core';

/** Email нормализуется (trim + lower) и проверяется после нормализации. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Слишком длинный email')
  .pipe(z.email('Некорректный email'));

/** Email компании: ≤ 200, валидный, в нижнем регистре (контракт среза 5 §2.1). */
export const companyEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(200, 'Email компании слишком длинный')
  .pipe(z.email('Некорректный email компании'));

export const newPasswordSchema = z
  .string()
  .min(10, 'Пароль должен быть не короче 10 символов')
  .max(200, 'Пароль слишком длинный');

export const roleSchema = z.enum(ROLES);

export const uuidParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор'),
});

/** Проверка IANA-таймзоны (например, Etc/GMT-6). */
export function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('ru-RU', { timeZone: value });

    return true;
  } catch {
    return false;
  }
}

export const timezoneSchema = z
  .string()
  .trim()
  .min(1, 'Укажите таймзону')
  .max(100, 'Название таймзоны слишком длинное')
  .refine(isValidTimeZone, 'Некорректная таймзона IANA');

/** Сайт компании: только http(s)://… (контракт среза 5 §2.1). */
export const websiteSchema = z
  .string()
  .trim()
  .max(200, 'Адрес сайта слишком длинный')
  .regex(/^https?:\/\/\S+$/i, 'Сайт должен начинаться с http:// или https://');

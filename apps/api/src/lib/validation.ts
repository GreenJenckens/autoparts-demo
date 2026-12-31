import { ValidationError } from '@autopartsdemo/core';
import type { z } from 'zod';

const FIELD_LABELS: Readonly<Record<string, string>> = {
  email: 'email',
  password: 'пароль',
  currentPassword: 'текущий пароль',
  newPassword: 'новый пароль',
  companyName: 'название компании',
  userName: 'имя',
  role: 'роль',
  inn: 'ИНН',
  id: 'идентификатор',
};

function humanIssue(issue: z.ZodIssue): string {
  const field = issue.path.length > 0 ? FIELD_LABELS[String(issue.path[0])] : undefined;
  const isDefaultEnglish = /^(Invalid|Unrecognized|Too small|Too big|Expected)/u.test(issue.message);

  if (isDefaultEnglish) {
    return field === undefined ? 'Проверьте данные запроса' : `Проверьте поле «${field}»`;
  }

  return issue.message;
}

/**
 * Валидирует тело/параметры запроса Zod-схемой.
 * Ошибка отдаётся единым `ValidationError` (400 VALIDATION_ERROR) с русским текстом.
 */
export function parseWithSchema<TSchema extends z.ZodType>(
  schema: TSchema,
  value: unknown,
): z.infer<TSchema> {
  const result = schema.safeParse(value);

  if (!result.success) {
    const firstIssue = result.error.issues[0];

    throw new ValidationError(firstIssue === undefined ? 'Некорректные данные запроса' : humanIssue(firstIssue));
  }

  return result.data;
}

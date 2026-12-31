/** Отправка писем CRM через SMTP (настройки в integration_secrets kind='mail'). */
import { AppError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';

import { loadMailConfig, type MailConfig } from './config.js';
import {
  MailTransportError,
  createSmtpTransport,
  type MailTransport,
} from './transport.js';

export interface SendMailInput {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export type EmailDelivery =
  | { readonly status: 'sent' }
  | { readonly status: 'failed'; readonly error: string }
  | { readonly status: 'not_configured' };

function formatFrom(config: MailConfig): string {
  // Имя уже проверено на CR/LF; кавычки в display-name экранируем.
  const name = config.fromName.replace(/["\\]/gu, '');
  return `${name} <${config.from}>`;
}

function assertRecipient(to: string): string {
  const value = to.trim();
  if (value.length > 320 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(value)) {
    throw new AppError('VALIDATION_ERROR', 'Некорректный email получателя', 400);
  }

  return value;
}

/** Бросает 503 MAIL_NOT_CONFIGURED / 502 MAIL_SEND_FAILED (без секретов). */
export async function sendMail(
  db: Database,
  companyId: string,
  input: SendMailInput,
  transportOverride?: MailTransport,
): Promise<{ readonly messageId: string }> {
  const config = await loadMailConfig(db, companyId);
  if (config === null) {
    throw new AppError('MAIL_NOT_CONFIGURED', 'SMTP не настроен', 503);
  }
  const transport = transportOverride ?? createSmtpTransport(config);
  const to = assertRecipient(input.to);

  try {
    return await transport.send({
      from: formatFrom(config),
      to,
      subject: input.subject,
      text: input.text,
      html: input.html,
    });
  } catch (error) {
    const message =
      error instanceof MailTransportError
        ? error.message
        : 'Не удалось отправить письмо через SMTP';
    throw new AppError('MAIL_SEND_FAILED', message, 502);
  }
}

/** Тестовое письмо (POST /settings/mail/test и CLI). */
export async function sendTestMail(
  db: Database,
  companyId: string,
  to?: string,
  transportOverride?: MailTransport,
): Promise<{ readonly sent: true }> {
  const config = await loadMailConfig(db, companyId);
  if (config === null) {
    throw new AppError('MAIL_NOT_CONFIGURED', 'SMTP не настроен', 503);
  }
  const subject = 'Проверка SMTP CRM AutoPartsDemo';
  const text = 'SMTP настроен корректно. Это тестовое письмо из CRM AutoPartsDemo.';
  await sendMail(
    db,
    companyId,
    {
      to: to?.trim() || config.from,
      subject,
      text,
      html: `<p>${text}</p>`,
    },
    transportOverride,
  );

  return { sent: true };
}

/** Безопасный результат для staff-ответов: не бросает наружу. */
export async function deliverMail(
  db: Database,
  companyId: string,
  input: SendMailInput,
  transportOverride?: MailTransport,
): Promise<EmailDelivery> {
  try {
    await sendMail(db, companyId, input, transportOverride);
    return { status: 'sent' };
  } catch (error) {
    if (error instanceof AppError && error.code === 'MAIL_NOT_CONFIGURED') {
      return { status: 'not_configured' };
    }
    const message =
      error instanceof AppError ? error.message : 'Не удалось отправить письмо через SMTP';
    return { status: 'failed', error: message };
  }
}

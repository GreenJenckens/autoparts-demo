/** SMTP-транспорт для писем CRM. Пароль не попадает в ошибки/логи. */
import nodemailer from 'nodemailer';

import type { MailConfig } from './config.js';

export interface MailSendInput {
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export interface MailTransport {
  send(input: MailSendInput): Promise<{ readonly messageId: string }>;
}

export class MailTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MailTransportError';
  }
}

/** Безопасный текст ошибки SMTP: без хоста/логина/пароля и тел ответа. */
export function sanitizeSmtpError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  const lower = code.toUpperCase();

  if (lower.includes('EAUTH') || lower.includes('AUTH')) {
    return 'SMTP отклонил авторизацию: проверьте логин и пароль приложения';
  }
  if (lower.includes('ETIMEDOUT') || lower.includes('TIMEOUT')) {
    return 'SMTP не ответил за отведённое время';
  }
  if (
    lower.includes('ECONNECTION') ||
    lower.includes('ECONNREFUSED') ||
    lower.includes('ENOTFOUND') ||
    lower.includes('ESOCKET')
  ) {
    return 'Не удалось подключиться к SMTP-серверу';
  }

  return 'Не удалось отправить письмо через SMTP';
}

export function createSmtpTransport(config: MailConfig): MailTransport {
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.password },
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    pool: false,
  });

  return {
    async send(input: MailSendInput): Promise<{ readonly messageId: string }> {
      try {
        const info = await transporter.sendMail({
          from: input.from,
          to: input.to,
          subject: input.subject,
          text: input.text,
          html: input.html,
        });

        return { messageId: typeof info.messageId === 'string' ? info.messageId : 'sent' };
      } catch (error) {
        throw new MailTransportError(sanitizeSmtpError(error));
      }
    },
  };
}

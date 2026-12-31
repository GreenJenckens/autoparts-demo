import { createRequire } from 'node:module';

import { PriceFileError } from '../price-import/limits.js';

export type MailProvider = 'mail_ru' | 'yandex' | 'gmail';

export const MAIL_PROVIDERS: readonly MailProvider[] = ['mail_ru', 'yandex', 'gmail'];

export function isMailProvider(value: unknown): value is MailProvider {
  return typeof value === 'string' && (MAIL_PROVIDERS as readonly string[]).includes(value);
}

export interface MailCredentials {
  readonly email: string;
  readonly password: string;
  readonly provider: MailProvider;
}

interface ImapProviderConfig {
  readonly host: string;
  readonly port: number;
  readonly secure: true;
}

/** Только TLS-порты 993; STARTTLS/25/143 не используются. */
const IMAP_PROVIDERS: Record<MailProvider, ImapProviderConfig> = {
  mail_ru: { host: 'imap.mail.ru', port: 993, secure: true },
  yandex: { host: 'imap.yandex.ru', port: 993, secure: true },
  gmail: { host: 'imap.gmail.com', port: 993, secure: true },
};

/** Таймауты соединения/приветствия/сокета: не даём зависнуть ручной проверке. */
const IMAP_TIMEOUTS = {
  connectionTimeout: 20_000,
  greetingTimeout: 15_000,
  socketTimeout: 40_000,
} as const;

export interface ImapClientOptions {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly auth: { readonly user: string; readonly pass: string; readonly loginMethod: 'LOGIN' };
  readonly connectionTimeout: number;
  readonly greetingTimeout: number;
  readonly socketTimeout: number;
  readonly disableAutoIdle: boolean;
  readonly logger: false;
  readonly tls: { readonly rejectUnauthorized: boolean; readonly servername: string };
}

export interface ImapEnvelopeAddress {
  readonly address?: string;
}

export interface ImapEnvelope {
  readonly subject?: string;
  readonly from?: readonly ImapEnvelopeAddress[];
}

export interface ImapMailbox {
  readonly uidValidity: bigint | number | string;
  readonly exists?: number;
}

export interface ImapFetchedMessage {
  readonly uid?: number;
  readonly envelope?: ImapEnvelope;
  readonly internalDate?: Date | string;
  readonly source?: Buffer;
}

/** Минимальная поверхность imapflow, нужная драйверу; тесты подменяют её целиком. */
export interface ImapSession {
  connect(): Promise<void>;
  mailboxOpen(path: string, options?: { readonly readOnly?: boolean }): Promise<ImapMailbox>;
  fetch(
    range: string,
    query: unknown,
    options?: unknown,
  ): AsyncIterable<ImapFetchedMessage>;
  fetchOne(uid: string, query: unknown, options?: unknown): Promise<ImapFetchedMessage | false>;
  logout(): Promise<void>;
  close(): void;
}

export interface ImapModule {
  readonly ImapFlow: new (options: ImapClientOptions) => ImapSession;
}

export type ImapModuleLoader = () => Promise<ImapModule | null>;

export interface ImapMailDriverOptions {
  /** Инъекция загрузчика imapflow для тестов (без реальной сети). */
  readonly loadModule?: ImapModuleLoader;
  /** Инъекция проверки наличия модуля (для теста поведения без imapflow). */
  readonly isModuleAvailable?: () => boolean;
}

const IMAP_MODULE_UNAVAILABLE_REASON =
  'IMAP-драйвер недоступен: модуль imapflow не установлен или не загружается (blocked_external).';

export interface MailCheckResult {
  readonly status: 'connected' | 'error' | 'blocked_external';
  readonly uidValidity?: string;
  readonly reason?: string;
}

export interface MailMessageMeta {
  readonly uid: number;
  readonly from: string;
  readonly subject: string;
  readonly receivedAt: Date;
}

export interface MailListResult {
  readonly uidValidity: string;
  readonly messages: readonly MailMessageMeta[];
}

/** Драйвер почты: read-only (нет методов установки флагов/удаления/перемещения). */
export interface MailDriver {
  readonly kind: 'imap' | 'fake';
  readonly available: boolean;
  readonly unavailableReason?: string;
  check(credentials: MailCredentials): Promise<MailCheckResult>;
  list(credentials: MailCredentials, limit: number): Promise<MailListResult>;
  /** Возвращает исходное .eml сообщения (не вложение): MIME разбирается сервисом. */
  fetchAttachment(credentials: MailCredentials, uid: number): Promise<{ readonly rawEmail: Buffer }>;
}

export interface FakeMailMessage extends MailMessageMeta {
  readonly rawEmail: Buffer | string;
}

export interface FakeMailDriver extends MailDriver {
  setMessages(messages: readonly FakeMailMessage[]): void;
  setUidValidity(uidValidity: string): void;
  setCheckResult(result: MailCheckResult): void;
  reset(options?: {
    readonly uidValidity?: string;
    readonly messages?: readonly FakeMailMessage[];
  }): void;
  readonly calls: { readonly check: number; readonly list: number; readonly fetch: number };
}

/** Fake IMAP-драйвер для тестов/live fake-инстанса: без сети, in-memory .eml. */
export function createFakeMailDriver(options: {
  readonly uidValidity?: string;
  readonly messages?: readonly FakeMailMessage[];
  readonly checkResult?: MailCheckResult;
} = {}): FakeMailDriver {
  let uidValidity = options.uidValidity ?? '1';
  let messages = [...(options.messages ?? [])];
  let checkResult: MailCheckResult = options.checkResult ?? { status: 'connected', uidValidity };
  const calls = { check: 0, list: 0, fetch: 0 };

  return {
    kind: 'fake',
    available: true,
    calls,
    async check() {
      calls.check += 1;
      return checkResult;
    },
    async list(_credentials, limit) {
      calls.list += 1;
      const list = messages
        .slice()
        .sort((left, right) => left.uid - right.uid)
        .slice(0, Math.max(1, Math.min(limit, 100)));

      return { uidValidity, messages: list.map(({ rawEmail: _rawEmail, ...meta }) => meta) };
    },
    async fetchAttachment(_credentials, uid) {
      calls.fetch += 1;
      const message = messages.find((candidate) => candidate.uid === uid);

      if (message === undefined) {
        throw new PriceFileError('Письмо не найдено в fake-ящике.');
      }

      return {
        rawEmail: typeof message.rawEmail === 'string' ? Buffer.from(message.rawEmail, 'utf8') : Buffer.from(message.rawEmail),
      };
    },
    setMessages(next) {
      messages = [...next];
    },
    setUidValidity(next) {
      uidValidity = next;
    },
    setCheckResult(next) {
      checkResult = next;
    },
    reset(resetOptions = {}) {
      uidValidity = resetOptions.uidValidity ?? '1';
      messages = [...(resetOptions.messages ?? [])];
      checkResult = { status: 'connected', uidValidity };
      calls.check = 0;
      calls.list = 0;
      calls.fetch = 0;
    },
  };
}

const nodeRequire = createRequire(import.meta.url);

function defaultModuleAvailable(): boolean {
  try {
    nodeRequire.resolve('imapflow');
    return true;
  } catch {
    return false;
  }
}

async function defaultLoadModule(): Promise<ImapModule | null> {
  try {
    const imported: unknown = await import('imapflow');
    if (typeof imported !== 'object' || imported === null) return null;
    const candidate = imported as { readonly ImapFlow?: unknown };
    if (typeof candidate.ImapFlow !== 'function') return null;
    return imported as unknown as ImapModule;
  } catch {
    return null;
  }
}

function isAuthFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const value = error as { readonly authenticationFailed?: unknown; readonly message?: unknown };
  if (value.authenticationFailed === true) return true;
  const message = typeof value.message === 'string' ? value.message : '';
  return /authentication|auth(?:entication)? failed|invalid credentials|login failed/i.test(message);
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function isTimeoutFailure(error: unknown, code: string | undefined): boolean {
  if (
    code === 'CONNECT_TIMEOUT' ||
    code === 'GREETING_TIMEOUT' ||
    code === 'UPGRADE_TIMEOUT' ||
    code === 'ETIMEOUT' ||
    code === 'ETIMEDOUT'
  ) {
    return true;
  }
  const message = error instanceof Error ? error.message : '';
  return /timed? ?out|timeout/i.test(message);
}

function isNetworkFailure(code: string | undefined): boolean {
  if (code === undefined) return false;
  return /^(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EPIPE|ECANCELED)$/u.test(code);
}

function isTlsFailure(error: unknown, code: string | undefined): boolean {
  if (code !== undefined && (code.startsWith('ERR_TLS') || code === 'EPROTO' || code === 'CERT_HAS_EXPIRED' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT')) {
    return true;
  }
  const message = error instanceof Error ? error.message : '';
  return /certificate|self[- ]signed|tls handshake|unable to verify/i.test(message);
}

function sanitizeReason(text: string, credentials: MailCredentials): string {
  let safe = text.replaceAll(credentials.password, '[redacted]');
  safe = safe.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 300);
  return safe.length > 0 ? safe : 'Неизвестная ошибка IMAP';
}

interface ImapFailure {
  readonly status: 'error' | 'blocked_external';
  readonly reason: string;
}

function classifyFailure(error: unknown, config: ImapProviderConfig, credentials: MailCredentials): ImapFailure {
  const code = errorCode(error);
  const host = `${config.host}:${config.port}`;

  if (isAuthFailure(error)) {
    return {
      status: 'error',
      reason: `Не удалось авторизоваться на ${host}: проверьте email и пароль приложения.`,
    };
  }
  if (isTimeoutFailure(error, code)) {
    return {
      status: 'blocked_external',
      reason: `Сервер ${host} не ответил за отведённое время. Проверьте сеть и повторите проверку.`,
    };
  }
  if (isNetworkFailure(code)) {
    return {
      status: 'blocked_external',
      reason: `Нет сетевого доступа к ${host} (${code}). Проверьте сеть и firewall.`,
    };
  }
  if (isTlsFailure(error, code)) {
    return {
      status: 'blocked_external',
      reason: `Ошибка TLS при подключении к ${host}: проверьте сертификат сервера и системное время.`,
    };
  }

  const message = error instanceof Error ? error.message : String(error);
  return { status: 'error', reason: `Ошибка IMAP (${host}): ${sanitizeReason(message, credentials)}` };
}

function failureReason(error: unknown, config: ImapProviderConfig, credentials: MailCredentials): string {
  return classifyFailure(error, config, credentials).reason;
}

function imapClientOptions(credentials: MailCredentials, config: ImapProviderConfig): ImapClientOptions {
  return {
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: credentials.email, pass: credentials.password, loginMethod: 'LOGIN' },
    connectionTimeout: IMAP_TIMEOUTS.connectionTimeout,
    greetingTimeout: IMAP_TIMEOUTS.greetingTimeout,
    socketTimeout: IMAP_TIMEOUTS.socketTimeout,
    disableAutoIdle: true,
    logger: false,
    tls: { rejectUnauthorized: true, servername: config.host },
  };
}

async function closeSession(session: ImapSession | undefined): Promise<void> {
  if (session === undefined) return;

  try {
    await session.logout();
  } catch {
    try {
      session.close();
    } catch {
      // Соединение уже закрыто/сломано — молча.
    }
  }
}

function parseReceivedAt(value: Date | string | undefined): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return new Date(0);
}

/**
 * Реальный IMAP-драйвер Mail.ru/Yandex/Gmail: TLS, LOGIN (email + пароль приложения),
 * строго read-only (INBOX открывается с readOnly: true). Соединение на один вызов,
 * закрывается в finally; пароль не логируется и не попадает в reason.
 */
export function createImapMailDriver(options: ImapMailDriverOptions = {}): MailDriver {
  const loadModule = options.loadModule ?? defaultLoadModule;
  const available = options.isModuleAvailable
    ? options.isModuleAvailable()
    : options.loadModule !== undefined
      ? true
      : defaultModuleAvailable();

  return {
    kind: 'imap',
    available,
    ...(available ? {} : { unavailableReason: IMAP_MODULE_UNAVAILABLE_REASON }),
    async check(credentials) {
      const module = await loadModule();

      if (module === null) {
        return { status: 'blocked_external', reason: IMAP_MODULE_UNAVAILABLE_REASON };
      }

      const config = IMAP_PROVIDERS[credentials.provider];
      if (config === undefined) {
        return { status: 'error', reason: 'Неподдерживаемый IMAP-провайдер.' };
      }

      let session: ImapSession | undefined;

      try {
        session = new module.ImapFlow(imapClientOptions(credentials, config));
        await session.connect();
        const mailbox = await session.mailboxOpen('INBOX', { readOnly: true });

        return { status: 'connected', uidValidity: String(mailbox.uidValidity) };
      } catch (error) {
        return classifyFailure(error, config, credentials);
      } finally {
        await closeSession(session);
      }
    },
    async list(credentials, limit) {
      const module = await loadModule();

      if (module === null) throw new PriceFileError(IMAP_MODULE_UNAVAILABLE_REASON);

      const config = IMAP_PROVIDERS[credentials.provider];
      if (config === undefined) throw new PriceFileError('Неподдерживаемый IMAP-провайдер.');

      const safeLimit = Math.max(1, Math.min(Number.isFinite(limit) ? Math.trunc(limit) : 1, 100));
      let session: ImapSession | undefined;

      try {
        session = new module.ImapFlow(imapClientOptions(credentials, config));
        await session.connect();
        const mailbox = await session.mailboxOpen('INBOX', { readOnly: true });
        const uidValidity = String(mailbox.uidValidity);
        const exists = Math.max(0, Math.trunc(mailbox.exists ?? 0));

        if (exists === 0) return { uidValidity, messages: [] };

        const start = Math.max(1, exists - safeLimit + 1);
        const messages: MailMessageMeta[] = [];

        for await (const message of session.fetch(
          `${start}:*`,
          { uid: true, envelope: true, internalDate: true },
        )) {
          const uid = message.uid;
          if (typeof uid !== 'number' || !Number.isFinite(uid)) continue;

          messages.push({
            uid,
            from: message.envelope?.from?.[0]?.address ?? '',
            subject: message.envelope?.subject ?? '',
            receivedAt: parseReceivedAt(message.internalDate),
          });

          if (messages.length >= safeLimit) break;
        }

        messages.sort((left, right) => left.uid - right.uid);

        return { uidValidity, messages };
      } catch (error) {
        throw new PriceFileError(failureReason(error, config, credentials));
      } finally {
        await closeSession(session);
      }
    },
    async fetchAttachment(credentials, uid) {
      const module = await loadModule();

      if (module === null) throw new PriceFileError(IMAP_MODULE_UNAVAILABLE_REASON);

      const config = IMAP_PROVIDERS[credentials.provider];
      if (config === undefined) throw new PriceFileError('Неподдерживаемый IMAP-провайдер.');

      let session: ImapSession | undefined;

      try {
        session = new module.ImapFlow(imapClientOptions(credentials, config));
        await session.connect();
        await session.mailboxOpen('INBOX', { readOnly: true });
        const message = await session.fetchOne(String(uid), { source: true }, { uid: true });

        if (message === false || message.source === undefined) {
          throw new PriceFileError(`Письмо UID ${uid} не найдено в INBOX.`);
        }

        return { rawEmail: Buffer.from(message.source) };
      } catch (error) {
        if (error instanceof PriceFileError) throw error;
        throw new PriceFileError(failureReason(error, config, credentials));
      } finally {
        await closeSession(session);
      }
    },
  };
}

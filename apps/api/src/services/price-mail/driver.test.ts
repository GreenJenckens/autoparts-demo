import { describe, expect, it } from 'vitest';

import { PriceFileError } from '../price-import/limits.js';
import {
  MAIL_PROVIDERS,
  createImapMailDriver,
  type ImapClientOptions,
  type ImapFetchedMessage,
  type ImapMailbox,
  type ImapModule,
  type MailCredentials,
  type MailProvider,
} from './driver.js';

const PASSWORD = 'SYNTHETIC_APP_PASSWORD_113';
const CREDENTIALS: MailCredentials = {
  email: 'prices@autoparts-demo.invalid',
  password: PASSWORD,
  provider: 'mail_ru',
};

interface Calls {
  readonly options: ImapClientOptions[];
  readonly mailboxOpens: { readonly path: string; readonly readOnly?: boolean }[];
  readonly fetches: { readonly range: string; readonly query: unknown }[];
  readonly fetchOnes: { readonly uid: string; readonly query: unknown; readonly options: unknown }[];
  connects: number;
  logouts: number;
  closes: number;
  readonly mutations: string[];
}

interface Behavior {
  readonly exists?: number;
  readonly mailboxUidValidity?: bigint;
  readonly messages?: readonly ImapFetchedMessage[];
  readonly connectError?: unknown;
  readonly openError?: unknown;
  readonly fetchError?: unknown;
  readonly fetchOneError?: unknown;
  readonly fetchOneResult?: ImapFetchedMessage | false;
}

function fakeModule(behavior: Behavior = {}): { readonly module: ImapModule; readonly calls: Calls } {
  const calls: Calls = {
    options: [],
    mailboxOpens: [],
    fetches: [],
    fetchOnes: [],
    connects: 0,
    logouts: 0,
    closes: 0,
    mutations: [],
  };

  class FakeImapFlow {
    constructor(options: ImapClientOptions) {
      calls.options.push(options);
    }

    async connect(): Promise<void> {
      calls.connects += 1;
      if (behavior.connectError !== undefined) throw behavior.connectError;
    }

    async mailboxOpen(path: string, options?: { readonly readOnly?: boolean }): Promise<ImapMailbox> {
      calls.mailboxOpens.push(options?.readOnly === undefined ? { path } : { path, readOnly: options.readOnly });
      if (behavior.openError !== undefined) throw behavior.openError;
      return { uidValidity: behavior.mailboxUidValidity ?? 123456789n, exists: behavior.exists ?? 0 };
    }

    async *fetch(range: string, query: unknown): AsyncIterableIterator<ImapFetchedMessage> {
      calls.fetches.push({ range, query });
      if (behavior.fetchError !== undefined) throw behavior.fetchError;
      for (const message of behavior.messages ?? []) yield message;
    }

    async fetchOne(uid: string, query: unknown, options?: unknown): Promise<ImapFetchedMessage | false> {
      calls.fetchOnes.push({ uid, query, options });
      if (behavior.fetchOneError !== undefined) throw behavior.fetchOneError;
      return behavior.fetchOneResult ?? false;
    }

    async logout(): Promise<void> {
      calls.logouts += 1;
    }

    close(): void {
      calls.closes += 1;
    }

    // Мутации ящика: драйвер не должен их вызывать (read-only контракт).
    async messageDelete(): Promise<boolean> {
      calls.mutations.push('messageDelete');
      return true;
    }

    async messageMove(): Promise<boolean> {
      calls.mutations.push('messageMove');
      return true;
    }

    async messageCopy(): Promise<boolean> {
      calls.mutations.push('messageCopy');
      return true;
    }

    async messageFlagsAdd(): Promise<boolean> {
      calls.mutations.push('messageFlagsAdd');
      return true;
    }

    async messageFlagsRemove(): Promise<boolean> {
      calls.mutations.push('messageFlagsRemove');
      return true;
    }

    async expunge(): Promise<boolean> {
      calls.mutations.push('expunge');
      return true;
    }
  }

  return {
    module: { ImapFlow: FakeImapFlow as unknown as ImapModule['ImapFlow'] },
    calls,
  };
}

function driverWith(module: ImapModule) {
  return createImapMailDriver({ loadModule: async () => module });
}

describe('реальный IMAP-драйвер: подключение и провайдеры', () => {
  it('check: connected, readOnly INBOX, LOGIN/TLS, соединение закрывается', async () => {
    const { module, calls } = fakeModule();
    const driver = driverWith(module);

    await expect(driver.check(CREDENTIALS)).resolves.toEqual({
      status: 'connected',
      uidValidity: '123456789',
    });

    const options = calls.options[0];
    expect(options).toMatchObject({
      host: 'imap.mail.ru',
      port: 993,
      secure: true,
      auth: { user: CREDENTIALS.email, pass: PASSWORD, loginMethod: 'LOGIN' },
      disableAutoIdle: true,
      logger: false,
      tls: { rejectUnauthorized: true, servername: 'imap.mail.ru' },
    });
    expect(options?.connectionTimeout).toBeGreaterThan(0);
    expect(options?.greetingTimeout).toBeGreaterThan(0);
    expect(options?.socketTimeout).toBeGreaterThan(0);
    expect(calls.mailboxOpens).toEqual([{ path: 'INBOX', readOnly: true }]);
    expect(calls.logouts).toBe(1);
    expect(calls.mutations).toEqual([]);
  });

  it.each([
    ['mail_ru', 'imap.mail.ru'],
    ['yandex', 'imap.yandex.ru'],
    ['gmail', 'imap.gmail.com'],
  ] as const)('check: провайдер %s → %s:993 TLS', async (provider: MailProvider, host: string) => {
    const { module, calls } = fakeModule();
    const driver = driverWith(module);

    await expect(driver.check({ ...CREDENTIALS, provider })).resolves.toMatchObject({
      status: 'connected',
    });
    expect(calls.options[0]).toMatchObject({ host, port: 993, secure: true });
  });

  it('по умолчанию драйвер сообщает available=true (imapflow установлен)', () => {
    const driver = createImapMailDriver();

    expect(driver.kind).toBe('imap');
    expect(driver.available).toBe(true);
    expect(driver.unavailableReason).toBeUndefined();
  });
});

describe('реальный IMAP-драйвер: list', () => {
  it('возвращает последние limit писем с uid/envelope/internalDate и uidValidity', async () => {
    const messages: ImapFetchedMessage[] = [
      {
        uid: 11,
        envelope: { subject: 'Прайс РОССКО', from: [{ address: 'prices@rossko.example' }] },
        internalDate: new Date('2026-11-08T09:30:00.000Z'),
      },
      {
        uid: 12,
        envelope: { subject: 'Прайс 2', from: [{ address: 'other@example.test' }] },
        internalDate: '2026-11-09T10:00:00.000Z',
      },
    ];
    const { module, calls } = fakeModule({ exists: 2, messages });
    const driver = driverWith(module);

    const result = await driver.list(CREDENTIALS, 2);

    expect(result.uidValidity).toBe('123456789');
    expect(result.messages).toEqual([
      {
        uid: 11,
        from: 'prices@rossko.example',
        subject: 'Прайс РОССКО',
        receivedAt: new Date('2026-11-08T09:30:00.000Z'),
      },
      {
        uid: 12,
        from: 'other@example.test',
        subject: 'Прайс 2',
        receivedAt: new Date('2026-11-09T10:00:00.000Z'),
      },
    ]);
    expect(calls.mailboxOpens).toEqual([{ path: 'INBOX', readOnly: true }]);
    expect(calls.fetches).toEqual([
      { range: '1:*', query: { uid: true, envelope: true, internalDate: true } },
    ]);
    expect(calls.logouts).toBe(1);
    expect(calls.mutations).toEqual([]);
  });

  it('читает только хвост INBOX: range = exists-limit+1:*', async () => {
    const { module, calls } = fakeModule({ exists: 10, messages: [{ uid: 9 }, { uid: 10 }] });
    const driver = driverWith(module);

    await driver.list(CREDENTIALS, 2);

    expect(calls.fetches[0]?.range).toBe('9:*');
  });

  it('пустой INBOX: без FETCH, messages=[]', async () => {
    const { module, calls } = fakeModule({ exists: 0 });
    const driver = driverWith(module);

    await expect(driver.list(CREDENTIALS, 5)).resolves.toEqual({ uidValidity: '123456789', messages: [] });
    expect(calls.fetches).toEqual([]);
    expect(calls.logouts).toBe(1);
  });

  it('ошибка авторизации в list → PriceFileError без пароля', async () => {
    const authError = Object.assign(new Error(`AUTHENTICATIONFAILED ${PASSWORD}`), {
      code: 'AUTHENTICATIONFAILED',
      authenticationFailed: true,
    });
    const { module } = fakeModule({ connectError: authError });
    const driver = driverWith(module);

    const failure = await driver.list(CREDENTIALS, 1).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PriceFileError);
    expect((failure as Error).message).toContain('авторизоваться');
    expect((failure as Error).message).not.toContain(PASSWORD);
  });
});

describe('реальный IMAP-драйвер: fetchAttachment', () => {
  it('возвращает rawEmail (source) для UID, mailbox readOnly', async () => {
    const raw = Buffer.from('From: prices@rossko.example\r\nSubject: Прайс\r\n\r\nbody');
    const { module, calls } = fakeModule({ fetchOneResult: { uid: 42, source: raw } });
    const driver = driverWith(module);

    await expect(driver.fetchAttachment(CREDENTIALS, 42)).resolves.toEqual({ rawEmail: raw });
    expect(calls.fetchOnes).toEqual([
      { uid: '42', query: { source: true }, options: { uid: true } },
    ]);
    expect(calls.mailboxOpens).toEqual([{ path: 'INBOX', readOnly: true }]);
    expect(calls.logouts).toBe(1);
    expect(calls.mutations).toEqual([]);
  });

  it('письмо не найдено → PriceFileError', async () => {
    const { module } = fakeModule({ fetchOneResult: false });
    const driver = driverWith(module);

    await expect(driver.fetchAttachment(CREDENTIALS, 404)).rejects.toThrow(/UID 404/u);
  });
});

describe('реальный IMAP-драйвер: ошибки и таймауты', () => {
  it('auth error → status=error, человекочитаемо, без пароля', async () => {
    const authError = Object.assign(new Error(`AUTHENTICATIONFAILED ${PASSWORD}`), {
      code: 'AUTHENTICATIONFAILED',
      authenticationFailed: true,
    });
    const { module, calls } = fakeModule({ connectError: authError });
    const driver = driverWith(module);

    const result = await driver.check(CREDENTIALS);

    expect(result.status).toBe('error');
    expect(result.reason).toContain('авторизоваться');
    expect(result.reason).not.toContain(PASSWORD);
    expect(calls.logouts).toBe(1);
  });

  it('таймаут → blocked_external с причиной', async () => {
    const timeout = Object.assign(new Error('Timeout while waiting for greeting'), {
      code: 'GREETING_TIMEOUT',
    });
    const { module } = fakeModule({ connectError: timeout });
    const driver = driverWith(module);

    const result = await driver.check(CREDENTIALS);

    expect(result.status).toBe('blocked_external');
    expect(result.reason).toMatch(/не ответил|время/u);
    expect(result.reason).not.toContain(PASSWORD);
  });

  it('сеть (ENOTFOUND) → blocked_external с кодом', async () => {
    const { module } = fakeModule({
      connectError: Object.assign(new Error('getaddrinfo ENOTFOUND imap.mail.ru'), { code: 'ENOTFOUND' }),
    });
    const driver = driverWith(module);

    const result = await driver.check(CREDENTIALS);

    expect(result.status).toBe('blocked_external');
    expect(result.reason).toContain('ENOTFOUND');
  });

  it('неизвестная ошибка санитизируется: пароль не попадает в reason', async () => {
    const { module } = fakeModule({ connectError: new Error(`IMAP parser failure: ${PASSWORD}`) });
    const driver = driverWith(module);

    const result = await driver.check(CREDENTIALS);

    expect(result.status).toBe('error');
    expect(result.reason).toContain('[redacted]');
    expect(result.reason).not.toContain(PASSWORD);
  });

  it('без модуля imapflow: available=false, check blocked_external, list/fetch бросают', async () => {
    const driver = createImapMailDriver({
      loadModule: async () => null,
      isModuleAvailable: () => false,
    });

    expect(driver.available).toBe(false);
    expect(driver.unavailableReason).toContain('imapflow');
    await expect(driver.check(CREDENTIALS)).resolves.toMatchObject({
      status: 'blocked_external',
    });
    await expect(driver.list(CREDENTIALS, 1)).rejects.toBeInstanceOf(PriceFileError);
    await expect(driver.fetchAttachment(CREDENTIALS, 1)).rejects.toBeInstanceOf(PriceFileError);
  });

  it('провайдеры ограничены mail.ru/yandex/gmail', () => {
    expect([...MAIL_PROVIDERS]).toEqual(['mail_ru', 'yandex', 'gmail']);
  });
});

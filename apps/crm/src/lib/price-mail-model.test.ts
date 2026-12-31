import { describe, expect, it } from 'vitest'

import {
  MAIL_FILTER_HELP,
  MAIL_NO_AUTO_APPLY_NOTE,
  MAIL_EVENT_STATUS_META,
  canDownloadEml,
  canManagePriceMail,
  clampPollLimit,
  driverStatusView,
  emptyPriceMailForm,
  eventsTotalPages,
  isLiteralFilterValue,
  mailboxToForm,
  mailEventStatusMeta,
  pollSummaryText,
  splitSenderFilters,
  validatePriceMailForm,
} from './price-mail-model'

const MAILBOX = {
  id: 'm1',
  provider: 'mail_ru' as const,
  email: 'fixture-417@example.test',
  enabled: true,
  senderFilters: ['*@rossko.ru'],
  subjectFilter: '*прайс*',
  filenameFilter: '*.csv',
  sourceId: null,
  lastUidValidity: null,
  lastCheckedAt: null,
  lastCheckStatus: 'not_checked',
  lastError: null,
  secretConfigured: true,
  driver: { kind: 'imap', available: false, reason: 'IMAP-драйвер не установлен' },
  updatedAt: '2026-11-08T10:00:00Z',
}

function validForm(overrides: Record<string, unknown> = {}) {
  return {
    ...emptyPriceMailForm(),
    email: 'fixture-417@example.test',
    senderFilters: '*@rossko.ru',
    subjectFilter: '*прайс*',
    filenameFilter: '*.csv',
    ...overrides,
  } as ReturnType<typeof emptyPriceMailForm>
}

describe('почта прайсов: форма', () => {
  it('пароль write-only: пустой не уходит, после сохранения форма очищается', () => {
    const withPassword = validatePriceMailForm(validForm({ password: 'app-password' }))
    expect(withPassword.payload).toMatchObject({ email: 'fixture-417@example.test', password: 'app-password', senderFilters: ['*@rossko.ru'] })
    const without = validatePriceMailForm(validForm())
    expect(without.payload).not.toHaveProperty('password')
    expect(mailboxToForm(MAILBOX).password).toBe('')
    expect(mailboxToForm(MAILBOX).senderFilters).toContain('*@rossko.ru')
  })

  it('валидация email/отправителей/фильтров/лимитов', () => {
    expect(validatePriceMailForm(validForm({ email: 'bad' })).errors.email).toBeTruthy()
    expect(validatePriceMailForm(validForm({ senderFilters: '' })).errors.senderFilters).toContain('хотя бы одного')
    expect(validatePriceMailForm(validForm({ subjectFilter: '' })).errors.subjectFilter).toBeTruthy()
    expect(validatePriceMailForm(validForm({ filenameFilter: '' })).errors.filenameFilter).toBeTruthy()
    const many = Array.from({ length: 51 }, (_, index) => `s${index}@x.ru`).join('\n')
    expect(validatePriceMailForm(validForm({ senderFilters: many })).errors.senderFilters).toContain('50')
    expect(splitSenderFilters('one@example.test, two@example.test;\n three@example.test')).toEqual(['one@example.test', 'two@example.test', 'three@example.test'])
  })

  it('драйвер blocked_external и подписиliteral/regex', () => {
    expect(driverStatusView(MAILBOX)).toMatchObject({ label: 'blocked_external', tone: 'warning', available: false, reason: 'IMAP-драйвер не установлен' })
    expect(driverStatusView(null).label).toBe('ящик не настроен')
    expect(driverStatusView({ ...MAILBOX, driver: { kind: 'imap', available: true, reason: null } }).available).toBe(true)
    expect(MAIL_FILTER_HELP).toContain('regex')
    expect(isLiteralFilterValue('*.csv')).toBe(true)
    expect(isLiteralFilterValue('a\nb')).toBe(false)
  })
})

describe('почта прайсов: журнал/итоги/права', () => {
  it('статусы событий и poll-итог', () => {
    expect(Object.keys(MAIL_EVENT_STATUS_META)).toEqual(['matched', 'ignored', 'error', 'duplicate'])
    expect(mailEventStatusMeta('matched').label).toBe('принято')
    expect(mailEventStatusMeta('duplicate').tone).toBe('warning')
    expect(
      pollSummaryText({
        status: 'blocked_external',
        reason: null,
        uidValidity: null,
        uidValidityChanged: false,
        processed: 0,
        matched: 0,
        ignored: 0,
        errors: 0,
        duplicates: 0,
        emlStored: 0,
      }),
    ).toContain('обработано 0')
  })

  it('пагинация/лимит poll/права/авто-применение', () => {
    expect(eventsTotalPages(21, 10)).toBe(3)
    expect(eventsTotalPages(0, 10)).toBe(0)
    expect(clampPollLimit('10')).toBe(10)
    expect(clampPollLimit('0')).toBeNull()
    expect(clampPollLimit('51')).toBeNull()
    expect(clampPollLimit('abc')).toBeNull()
    expect(canManagePriceMail('owner')).toBe(true)
    expect(canManagePriceMail('manager')).toBe(false)
    expect(canDownloadEml('owner')).toBe(true)
    expect(canDownloadEml('manager')).toBe(false)
    expect(MAIL_NO_AUTO_APPLY_NOTE).toContain('не активируют версии')
  })
})

import { describe, expect, it } from 'vitest'

import {
  STAFF_STATUS_META,
  deliveryOutcome,
  inviteExpiryLabel,
  inviteLink,
  isInviteExpired,
  resetLink,
  validateInviteAcceptForm,
  validateInviteForm,
  validateResetPasswordForm,
} from './staff-model'

describe('ссылки приглашения и сброса', () => {
  it('строятся от origin без двойного слэша и кодируют токен', () => {
    expect(inviteLink('http://127.0.0.1:5173', 'abc123')).toBe('http://127.0.0.1:5173/invite/abc123')
    expect(inviteLink('https://autoparts-demo.invalid/', 'abc123')).toBe('https://autoparts-demo.invalid/invite/abc123')
    expect(resetLink('http://127.0.0.1:5173', 'tok/en')).toBe('http://127.0.0.1:5173/reset/tok%2Fen')
  })
})

describe('форма приглашения', () => {
  it('нормализует email и принимает роль', () => {
    const result = validateInviteForm({ email: '  fixture-335@example.test ', role: 'manager' })
    expect(result.ok).toBe(true)
    expect(result.values.email).toBe('fixture-335@example.test')
  })

  it('неверный email и неизвестная роль отклоняются', () => {
    const badEmail = validateInviteForm({ email: 'nope', role: 'manager' })
    expect(badEmail.errors.email).toBeTruthy()

    const badRole = validateInviteForm({ email: 'fixture-2@example.test', role: 'admin' as never })
    expect(badRole.errors.role).toBeTruthy()
  })
})

describe('публичная форма принятия приглашения', () => {
  it('имя и пароль по серверной схеме', () => {
    const ok = validateInviteAcceptForm({
      name: ' Иван Петров ',
      password: 'password-123',
      confirmPassword: 'password-123',
    })
    expect(ok.ok).toBe(true)
    expect(ok.values.name).toBe('Иван Петров')

    const short = validateInviteAcceptForm({ name: 'Иван', password: 'short', confirmPassword: 'short' })
    expect(short.errors.password).toContain('10')

    const mismatch = validateInviteAcceptForm({
      name: 'Иван',
      password: 'password-123',
      confirmPassword: 'password-124',
    })
    expect(mismatch.errors.confirmPassword).toBeTruthy()

    const noName = validateInviteAcceptForm({ name: '  ', password: 'password-123', confirmPassword: 'password-123' })
    expect(noName.errors.name).toBeTruthy()
  })
})

describe('публичная форма сброса пароля', () => {
  it('проверяет длину и повтор', () => {
    expect(validateResetPasswordForm({ newPassword: 'password-123', confirmPassword: 'password-123' }).ok).toBe(true)
    expect(validateResetPasswordForm({ newPassword: 'short', confirmPassword: 'short' }).errors.newPassword).toBeTruthy()
    expect(
      validateResetPasswordForm({ newPassword: 'password-123', confirmPassword: 'password-321' }).errors.confirmPassword,
    ).toBeTruthy()
  })
})

describe('срок приглашения и статусы', () => {
  it('истечение приглашения считается по дате', () => {
    const now = Date.parse('2026-11-06T12:00:00.000Z')
    expect(isInviteExpired('2026-11-06T13:00:00.000Z', now)).toBe(false)
    expect(isInviteExpired('2026-11-06T11:00:00.000Z', now)).toBe(true)
    expect(isInviteExpired(null, now)).toBe(false)
    expect(isInviteExpired('bad-date', now)).toBe(false)
  })

  it('человеческая подпись срока и метаданные статусов', () => {
    expect(inviteExpiryLabel('2026-11-13T08:05:00.000Z')).toContain('Приглашение действует до')
    expect(inviteExpiryLabel(null)).toBeNull()
    expect(inviteExpiryLabel('bad')).toBeNull()
    expect(STAFF_STATUS_META.invited.label).toBe('приглашён')
    expect(STAFF_STATUS_META.deactivated.tone).toBe('neutral')
  })
})

describe('deliveryOutcome: email-доставка приглашений/сброса', () => {
  it('sent → notice без fallback-диалога', () => {
    expect(deliveryOutcome('sent', 'fixture-2@example.test')).toEqual({ sent: true, notice: 'Письмо отправлено на fixture-2@example.test.', fallbackReason: null })
  })
  it('failed/not_configured/undefined → fallback-ссылка с причиной', () => {
    expect(deliveryOutcome('not_configured', 'fixture-2@example.test').sent).toBe(false)
    expect(deliveryOutcome('not_configured', 'fixture-2@example.test').fallbackReason).toContain('Почта не настроена')
    expect(deliveryOutcome('failed', 'fixture-2@example.test', 'SMTP 535').fallbackReason).toContain('SMTP 535')
    expect(deliveryOutcome(undefined, 'fixture-2@example.test').sent).toBe(false)
  })
})

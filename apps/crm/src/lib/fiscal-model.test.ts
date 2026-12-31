import { describe, expect, it } from 'vitest'

import type { FiscalCheckResultDto, FiscalSettingsDto } from './fiscal-api'
import {
  EMPTY_FISCAL_FORM,
  DEFAULT_PREVIEW_FORM,
  FISCAL_CHECK_META,
  KOMTET_SNO_LABELS,
  KOMTET_VAT_LABELS,
  buildFiscalSettingsPayload,
  canCreateFiscalReceipt,
  canManageFiscalSettings,
  canPreviewFiscalReceipt,
  canReadFiscalReceipts,
  canSendReceipt,
  canSyncReceipt,
  checkStatusMeta,
  isReceiptUnknownNoRetry,
  settingsToForm,
  receiptsTotalPages,
  receiptStatusMeta,
  sumPreviewLines,
  validateFiscalPreviewForm,
  validateFiscalSettingsForm,
} from './fiscal-model'

const SETTINGS: FiscalSettingsDto = {
  enabled: true,
  paymentAddress: 'г. Примероград, ул. Демонстрационная, 1',
  companyInn: '5501012345',
  sno: 5,
  defaultVat: '20',
  fiscalResponsibility: 'crm',
  version: 3,
  lastCheckedAt: '2026-11-07T10:00:00.000Z',
  lastCheckStatus: 'blocked_external',
  lastCheckError: 'Проверка не выполнялась: секрет КОМТЕТ не настроен',
  secretConfigured: false,
  updatedAt: '2026-11-07T09:00:00.000Z',
}

describe('КОМТЕТ: подписи', () => {
  it('СНО и НДС — только теги КОМТЕТ', () => {
    expect(KOMTET_SNO_LABELS[0]).toBe('ОСН')
    expect(KOMTET_SNO_LABELS[5]).toBe('Патент')
    expect(KOMTET_VAT_LABELS['no']).toBe('Без НДС')
    expect(KOMTET_VAT_LABELS['120']).toBe('НДС 20/120')
  })

  it('статусы проверки доступа честные', () => {
    expect(checkStatusMeta('ready')).toMatchObject({ label: 'доступ есть', tone: 'success' })
    expect(checkStatusMeta('blocked_external').tone).toBe('warning')
    expect(checkStatusMeta('error').tone).toBe('danger')
    expect(FISCAL_CHECK_META['blocked_external'].description).toContain('фиктивного успеха нет')
  })
})

describe('форма настроек КОМТЕТ', () => {
  it('settingsToForm и валидация корректных настроек', () => {
    const form = settingsToForm(SETTINGS)
    expect(form).toMatchObject({
      enabled: true,
      sno: '5',
      defaultVat: '20',
      fiscalResponsibility: 'crm',
    })
    const validation = validateFiscalSettingsForm(form)
    expect(validation.ok).toBe(true)
    expect(validation.values).toMatchObject({
      paymentAddress: 'г. Примероград, ул. Демонстрационная, 1',
      companyInn: '5501012345',
      sno: 5,
      defaultVat: '20',
    })
  })

  it('невалидный ИНН, СНО и НДС отклоняются', () => {
    const badInn = validateFiscalSettingsForm({ ...EMPTY_FISCAL_FORM, companyInn: '123' })
    expect(badInn.ok).toBe(false)
    expect(badInn.errors.companyInn).toContain('10 или 12 цифр')

    const badSno = validateFiscalSettingsForm({ ...EMPTY_FISCAL_FORM, sno: '3' })
    expect(badSno.ok).toBe(false)
    expect(badSno.errors.sno).toBeTruthy()

    const badVat = validateFiscalSettingsForm({ ...EMPTY_FISCAL_FORM, defaultVat: '18' })
    expect(badVat.ok).toBe(false)
    expect(badVat.errors.defaultVat).toBeTruthy()
  })

  it('пустые строка/СНО/НДС превращаются в null, а не в пустые значения', () => {
    const validation = validateFiscalSettingsForm({ ...EMPTY_FISCAL_FORM })
    expect(validation.ok).toBe(true)
    expect(validation.values.paymentAddress).toBeNull()
    expect(validation.values.companyInn).toBeNull()
    expect(validation.values.sno).toBeNull()
    expect(validation.values.defaultVat).toBeNull()
  })

  it('PUT-тело содержит expectedVersion и все редактируемые поля', () => {
    const payload = buildFiscalSettingsPayload(settingsToForm(SETTINGS), 3)
    expect(payload).toMatchObject({
      expectedVersion: 3,
      enabled: true,
      companyInn: '5501012345',
      sno: 5,
      defaultVat: '20',
      fiscalResponsibility: 'crm',
    })
  })
})

describe('предпросмотр чека', () => {
  it('по умолчанию полный расчёт; авансовые способы пока не предлагаются', () => {
    expect(DEFAULT_PREVIEW_FORM).toMatchObject({ purpose: 'payment', paymentMethod: 'full_payment' })
    const prepay = validateFiscalPreviewForm({ ...DEFAULT_PREVIEW_FORM, paymentMethod: 'pre_payment_full' })
    expect(prepay.ok).toBe(false)
    expect(prepay.errors.paymentMethod).toContain('10B2b')
  })

  it('email/телефон валидируются и нормализуются', () => {
    const ok = validateFiscalPreviewForm({
      ...DEFAULT_PREVIEW_FORM,
      recipientEmail: ' fixture-94@example.test ',
      recipientPhone: '+7 (000) 000-00-30',
    })
    expect(ok.ok).toBe(true)
    expect(ok.recipient).toEqual({ email: 'fixture-94@example.test', phone: '+70000000030' })

    const bad = validateFiscalPreviewForm({ ...DEFAULT_PREVIEW_FORM, recipientEmail: 'not-email' })
    expect(bad.ok).toBe(false)
    expect(bad.errors.recipientEmail).toBeTruthy()
  })

  it('НДС — только тег КОМТЕТ', () => {
    expect(validateFiscalPreviewForm({ ...DEFAULT_PREVIEW_FORM, vat: '20' }).vat).toBe('20')
    expect(validateFiscalPreviewForm({ ...DEFAULT_PREVIEW_FORM, vat: '18' }).ok).toBe(false)
  })

  it('итог строк и права', () => {
    expect(sumPreviewLines([{ totalKopecks: 100 }, { totalKopecks: 250 }])).toBe(350)
    expect(canManageFiscalSettings('owner')).toBe(true)
    expect(canManageFiscalSettings('manager')).toBe(false)
    expect(canPreviewFiscalReceipt('owner')).toBe(true)
    expect(canPreviewFiscalReceipt('manager')).toBe(true)
    expect(canPreviewFiscalReceipt('accountant')).toBe(false)
  })
})

describe('проверка доступа', () => {
  it('ready/blocked/error отображаются без подмены', () => {
    const ready: FiscalCheckResultDto = { provider: 'comitet', status: 'ready', at: '2026-11-07T10:00:00Z', queueId: 'q-1' }
    expect(checkStatusMeta(ready.status).label).toBe('доступ есть')
    const blocked = checkStatusMeta('blocked_external')
    expect(blocked.tone).toBe('warning')
    expect(blocked.description).toContain('фиктивного успеха нет')
  })
})

describe('фискальные чеки: статусы и действия 10B2b', () => {
  it('статусы имеют честные подписи и описания', () => {
    expect(receiptStatusMeta('pending').label).toBe('ожидает отправки')
    expect(receiptStatusMeta('queued').label).toBe('в очереди')
    expect(receiptStatusMeta('succeeded').label).toBe('фискализирован')
    expect(receiptStatusMeta('failed').tone).toBe('danger')
    expect(receiptStatusMeta('unknown').description).toContain('повтор запрещён')
    expect(receiptStatusMeta('blocked_external').label).toBe('нет доступа')
  })

  it('отправлять можно только pending (unknown/queued/succeeded — нет)', () => {
    expect(canSendReceipt({ status: 'pending' })).toBe(true)
    expect(canSendReceipt({ status: 'unknown' })).toBe(false)
    expect(canSendReceipt({ status: 'queued' })).toBe(false)
    expect(canSendReceipt({ status: 'succeeded' })).toBe(false)
    expect(isReceiptUnknownNoRetry('unknown')).toBe(true)
    expect(isReceiptUnknownNoRetry('failed')).toBe(false)
  })

  it('сверять можно только queued/unknown и только с taskId', () => {
    expect(canSyncReceipt({ status: 'queued', taskId: 't-1' })).toBe(true)
    expect(canSyncReceipt({ status: 'unknown', taskId: 't-2' })).toBe(true)
    expect(canSyncReceipt({ status: 'queued', taskId: null })).toBe(false)
    expect(canSyncReceipt({ status: 'succeeded', taskId: 't' })).toBe(false)
  })

  it('пагинация: страницы и границы', () => {
    expect(receiptsTotalPages(0, 10)).toBe(0)
    expect(receiptsTotalPages(1, 10)).toBe(1)
    expect(receiptsTotalPages(10, 10)).toBe(1)
    expect(receiptsTotalPages(11, 10)).toBe(2)
    expect(receiptsTotalPages(31, 10)).toBe(4)
  })

  it('права: создание/отправка — orders:payment, журнал — finance:read', () => {
    expect(canCreateFiscalReceipt('owner')).toBe(true)
    expect(canCreateFiscalReceipt('manager')).toBe(true)
    expect(canCreateFiscalReceipt('accountant')).toBe(false)
    expect(canReadFiscalReceipts('owner')).toBe(true)
    // В текущем RBAC CRM у менеджера нет finance:read — журнал ему не показывается.
    expect(canReadFiscalReceipts('manager')).toBe(false)
    expect(canReadFiscalReceipts('accountant')).toBe(true)
  })
})

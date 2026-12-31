import { describe, expect, it } from 'vitest'

import type { AccountingContextDto, AccountingSettingsDto } from './accounting-api'
import {
  ACCOUNTING_LIMITATION_FALLBACKS,
  accountingStatusView,
  canManageAccounting,
  canSeeAccountingTab,
  defaultPeriodDemoCity,
  emptyAccountingForm,
  emptyPeriodWarning,
  limitationsOf,
  packageStateMeta,
  requestIdForPeriod,
  settingsToForm,
  shortHash,
  sourceLabel,
  todayInDemoCity,
  validateAccountingForm,
  validateAccountingPeriod,
} from './accounting-model'

const SETTINGS: AccountingSettingsDto = {
  configuration: 'Бухгалтерия предприятия 3.0',
  targetName: 'ООО AutoParts Demo',
  startDate: '2026-01-01',
  bankSource: 'crm',
  cashSource: 'one_c',
  revision: 2,
  sourceInstanceId: 'autopartsdemo-co1',
  status: 'not_connected',
}

describe('обмен с 1С: форма/настройки', () => {
  it('settingsToForm/validation: обязательные поля, дата, источники', () => {
    expect(settingsToForm(SETTINGS)).toMatchObject({ configuration: 'Бухгалтерия предприятия 3.0', targetName: 'ООО AutoParts Demo', startDate: '2026-01-01', bankSource: 'crm' })
    expect(validateAccountingForm(emptyAccountingForm()).errors.configuration).toBeTruthy()
    expect(validateAccountingForm(emptyAccountingForm()).errors.targetName).toBeTruthy()
    expect(validateAccountingForm({ ...emptyAccountingForm(), configuration: 'X', targetName: 'Y', startDate: '2026-02-31' }).errors.startDate).toBeTruthy()
    const ok = validateAccountingForm({ configuration: ' X ', targetName: ' Y ', startDate: '', bankSource: 'unselected', cashSource: 'crm' })
    expect(ok).toMatchObject({ ok: true, draft: { configuration: 'X', targetName: 'Y', startDate: '', bankSource: 'unselected', cashSource: 'crm' } })
  })

  it('статус/ограничения/лейблы/RBAC', () => {
    expect(accountingStatusView(SETTINGS).label).toBe('1С не подключена')
    expect(accountingStatusView(SETTINGS).description).toContain('compatibleOneCAdapter=null')
    expect(limitationsOf(null)).toEqual(ACCOUNTING_LIMITATION_FALLBACKS)
    const context = { settings: SETTINGS, packages: [], limitations: ['custom'] } as AccountingContextDto
    expect(limitationsOf(context)).toEqual(['custom'])
    expect(sourceLabel('one_c')).toBe('1С')
    expect(sourceLabel('unselected')).toBe('Не выбрано')
    expect(canManageAccounting('owner')).toBe(true)
    expect(canManageAccounting('manager')).toBe(false)
    expect(canSeeAccountingTab('manager')).toBe(false)
  })
})

describe('обмен с 1С: период DemoCity', () => {
  it('today/default period DemoCity', () => {
    const fixed = new Date('2026-11-08T19:30:00.000Z') // DemoCity = 2026-11-09 01:30
    expect(todayInDemoCity(fixed)).toBe('2026-11-09')
    expect(defaultPeriodDemoCity(fixed)).toEqual({ from: '2026-11-01', to: '2026-11-09' })
    expect(todayInDemoCity(new Date('2026-11-30T20:00:00.000Z'))).toBe('2026-12-01')
  })

  it('валидация периода: to≥from, startDate, календарь', () => {
    expect(validateAccountingPeriod({ from: '2026-11-01', to: '2026-11-08' }, '').ok).toBe(true)
    expect(validateAccountingPeriod({ from: '2026-11-08', to: '2026-11-01' }, '').errors.to).toContain('не раньше')
    expect(validateAccountingPeriod({ from: '2026-01-01', to: '2026-02-01' }, '2026-02-01').errors.from).toContain('раньше настроенной')
    expect(validateAccountingPeriod({ from: '', to: '2026-02-01' }, '').errors.from).toBeTruthy()
    expect(validateAccountingPeriod({ from: '2026-02-31', to: '2026-03-01' }, '').errors.from).toBeTruthy()
  })
})

describe('обмен с 1С: пакеты/идемпотентность', () => {
  it('пустой период warning, state, hash, requestId reuse', () => {
    expect(emptyPeriodWarning({ eventCount: 0 })).toContain('событий нет')
    expect(emptyPeriodWarning({ eventCount: 3 })).toBeNull()
    expect(packageStateMeta('prepared').label).toBe('подготовлен')
    expect(packageStateMeta('prepared').description).toContain('не «выгружено в 1С»')
    expect(shortHash('a'.repeat(64))).toBe(`${'a'.repeat(16)}…`)
    let counter = 0
    const newId = () => `id-${++counter}`
    const pending = { requestId: 'req-1', from: '2026-11-01', to: '2026-11-08', revision: 2 }
    expect(requestIdForPeriod(pending, '2026-11-01', '2026-11-08', 2, newId)).toBe('req-1')
    expect(requestIdForPeriod(pending, '2026-11-01', '2026-11-09', 2, newId)).toBe('id-1')
    expect(requestIdForPeriod(null, '2026-11-01', '2026-11-08', 2, newId)).toBe('id-2')
  })
})

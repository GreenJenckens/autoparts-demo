import { describe, expect, it } from 'vitest'

import { ApiError } from './api'
import type { CompanyDto } from './company-api'
import { describeCompanyError, isVersionConflict, normalizeCompany } from './company-api'
import {
  buildCompanyPatch,
  companyToForm,
  emptyCompanyForm,
  validateCompanyForm,
  type CompanyForm,
} from './company-model'

function makeCompany(overrides: Partial<CompanyDto> = {}): CompanyDto {
  return {
    id: 'company-1',
    name: 'AutoParts Demo',
    legalForm: 'ooo',
    fullName: null,
    inn: null,
    kpp: null,
    ogrn: null,
    ogrnip: null,
    legalAddress: null,
    actualAddress: null,
    phone: null,
    email: null,
    website: null,
    bankName: null,
    bankBik: null,
    bankAccount: null,
    bankCorrAccount: null,
    signatoryName: null,
    signatoryTitle: null,
    timezone: 'Etc/GMT-6',
    version: 3,
    updatedAt: '2026-11-06T08:00:00.000Z',
    ...overrides,
  }
}

function formWith(overrides: Partial<CompanyForm> = {}): CompanyForm {
  return { ...emptyCompanyForm(), name: 'AutoParts Demo', ...overrides }
}

describe('форма компании: черновик и форматы', () => {
  it('пустая форма с названием — валидный черновик', () => {
    const result = validateCompanyForm(formWith())
    expect(result.ok).toBe(true)
    expect(result.errors).toEqual({})
    expect(result.values.timezone).toBe('Etc/GMT-6')
  })

  it('без названия черновик не сохраняется', () => {
    const result = validateCompanyForm(formWith({ name: '   ' }))
    expect(result.ok).toBe(false)
    expect(result.errors.name).toBeTruthy()
  })

  it('ООО: ИНН 10 цифр, КПП 9, ОГРН 13', () => {
    const ok = validateCompanyForm(
      formWith({ inn: '5503012345', kpp: '550301001', ogrn: '1155543012345' }),
    )
    expect(ok.ok).toBe(true)

    const badInn = validateCompanyForm(formWith({ inn: '550301234567' }))
    expect(badInn.errors.inn).toContain('10 цифр')

    const badKpp = validateCompanyForm(formWith({ kpp: '12345' }))
    expect(badKpp.errors.kpp).toContain('9 цифр')

    const badOgrn = validateCompanyForm(formWith({ ogrn: '115554301234' }))
    expect(badOgrn.errors.ogrn).toContain('13 цифр')
  })

  it('ИП: ИНН 12 цифр и ОГРНИП 15; КПП/ОГРН очищаются', () => {
    const ok = validateCompanyForm(
      formWith({ legalForm: 'ip', inn: '550301234567', ogrnip: '315554300012345' }),
    )
    expect(ok.ok).toBe(true)

    const badInn = validateCompanyForm(formWith({ legalForm: 'ip', inn: '5503012345' }))
    expect(badInn.errors.inn).toContain('12 цифр')

    const kppForIp = validateCompanyForm(formWith({ legalForm: 'ip', kpp: '550301001' }))
    expect(kppForIp.errors.kpp).toContain('КПП не заполняется')

    const ogrnForIp = validateCompanyForm(formWith({ legalForm: 'ip', ogrn: '1155543012345' }))
    expect(ogrnForIp.errors.ogrn).toContain('ОГРН не заполняется')

    const ogrnipForOoo = validateCompanyForm(formWith({ ogrnip: '315554300012345' }))
    expect(ogrnipForOoo.errors.ogrnip).toContain('ОГРНИП не заполняется')
  })

  it('контакты: email и сайт проверяются, а не сохраняются «как набрали»', () => {
    const badEmail = validateCompanyForm(formWith({ email: 'not-an-email' }))
    expect(badEmail.errors.email).toBeTruthy()

    const badSite = validateCompanyForm(formWith({ website: 'autoparts-demo.invalid' }))
    expect(badSite.errors.website).toContain('http')

    const goodSite = validateCompanyForm(formWith({ website: 'https://autoparts-demo.invalid' }))
    expect(goodSite.ok).toBe(true)

    const lower = validateCompanyForm(formWith({ email: '  fixture-77@example.test ' }))
    expect(lower.values.email).toBe('fixture-77@example.test')
  })

  it('банковские реквизиты: БИК 9, счета по 20 цифр', () => {
    const bad = validateCompanyForm(
      formWith({ bankBik: '123', bankAccount: '1', bankCorrAccount: '2' }),
    )
    expect(bad.errors.bankBik).toBeTruthy()
    expect(bad.errors.bankAccount).toBeTruthy()
    expect(bad.errors.bankCorrAccount).toBeTruthy()
  })
})

describe('сборка PATCH: только изменения и expectedVersion', () => {
  it('неизменённая форма даёт пустой набор полей, но сохраняет версию', () => {
    const company = makeCompany({ version: 7 })
    const result = buildCompanyPatch(company, companyToForm(company))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.patch.fields).toEqual({})
    expect(result.patch.changed).toEqual([])
    expect(result.patch.expectedVersion).toBe(7)
  })

  it('отправляет только изменённые поля и очищает необязательные через null', () => {
    const company = makeCompany({ version: 2, phone: '+7 000 000 00 31', inn: '5503012345' })
    const form = companyToForm(company)
    form.name = 'AutoParts Demo Примероград'
    form.phone = ''

    const result = buildCompanyPatch(company, form)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.patch.fields).toEqual({ name: 'AutoParts Demo Примероград', phone: null })
    expect(result.patch.changed).toEqual(['name', 'phone'])
    expect(result.patch.expectedVersion).toBe(2)
  })

  it('невалидную форму не отправляет и возвращает ошибки полей', () => {
    const company = makeCompany()
    const form = companyToForm(company)
    form.inn = '123'
    const result = buildCompanyPatch(company, form)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.validation.errors.inn).toBeTruthy()
  })
})

describe('ошибки компании и конфликт версии', () => {
  it('409/VERSION_CONFLICT распознаётся и объясняет «Обновить данные»', () => {
    const conflict = new ApiError({ code: 'VERSION_CONFLICT', message: 'stale', status: 409 })
    expect(isVersionConflict(conflict)).toBe(true)
    expect(describeCompanyError(conflict)).toContain('Обновить данные')
  })

  it('403 объясняет права, а не маскируется под успех', () => {
    const forbidden = new ApiError({ code: 'FORBIDDEN', message: 'no', status: 403 })
    expect(isVersionConflict(forbidden)).toBe(false)
    expect(describeCompanyError(forbidden)).toContain('только владелец')
  })
})

describe('нормализация компании', () => {
  it('читает DTO и не выдумывает поля', () => {
    const dto = normalizeCompany({
      id: 'c1',
      name: 'AutoParts Demo',
      legalForm: 'ip',
      inn: '550301234567',
      timezone: 'Etc/GMT-6',
      version: 4,
      updatedAt: '2026-11-06T08:00:00.000Z',
    })
    expect(dto).not.toBeNull()
    expect(dto?.legalForm).toBe('ip')
    expect(dto?.kpp).toBeNull()
    expect(dto?.version).toBe(4)
  })

  it('неизвестная правовая форма — не «угадываем»', () => {
    expect(normalizeCompany({ id: 'c1', name: 'X', legalForm: 'ao' })).toBeNull()
  })
})

import { CircleAlert, Info, Loader2, RotateCw, Save, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { CompanyDto } from '../../lib/company-api'
import {
  COMPANY_FIELD_LABELS,
  LEGAL_FORM_LABELS,
  LEGAL_FORMS,
  TIMEZONE_OPTIONS,
  buildCompanyPatch,
  companyToForm,
  type CompanyFieldKey,
  type CompanyForm,
  type CompanyPatch,
} from '../../lib/company-model'
import { formatSessionDateTime } from '../../lib/settings-model'

export interface CompanyTabProps {
  company: CompanyDto
  saving: boolean
  saveError: string | null
  conflict: boolean
  reloading: boolean
  notice: string | null
  onReload: () => void
  onSave: (patch: CompanyPatch) => void
}

interface TextFieldOptions {
  hint?: string
  type?: string
  inputMode?: 'text' | 'email' | 'tel' | 'numeric'
  placeholder?: string
  wide?: boolean
}

/**
 * Вкладка «Компания»: форма ООО/ИП с `expectedVersion`.
 * Конфликт версии не теряет введённые значения: показываем объяснение и
 * кнопку «Обновить данные», а сохранение выполняем только по кнопке.
 */
export function CompanyTab({
  company,
  saving,
  saveError,
  conflict,
  reloading,
  notice,
  onReload,
  onSave,
}: CompanyTabProps) {
  const [form, setForm] = useState<CompanyForm>(() => companyToForm(company))
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<CompanyFieldKey, string>>>({})

  useEffect(() => {
    setForm(companyToForm(company))
    setFieldErrors({})
  }, [company])

  function setField<K extends CompanyFieldKey>(key: K, value: CompanyForm[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
  }

  function handleSave(): void {
    const result = buildCompanyPatch(company, form)
    if (!result.ok) {
      setFieldErrors(result.validation.errors)
      return
    }
    if (result.patch.changed.length === 0) {
      setFieldErrors({})
      return
    }
    setFieldErrors({})
    onSave(result.patch)
  }

  const isIp = form.legalForm === 'ip'
  const timezoneOptions = (TIMEZONE_OPTIONS as readonly string[]).includes(form.timezone)
    ? [...TIMEZONE_OPTIONS]
    : [form.timezone, ...TIMEZONE_OPTIONS]
  const preview = buildCompanyPatch(company, form)
  const changedLabels = preview.ok ? preview.patch.changed.map((key) => COMPANY_FIELD_LABELS[key]) : []

  function textField(key: CompanyFieldKey, label: string, options: TextFieldOptions = {}) {
    const id = `company-${key}`
    const error = fieldErrors[key] ?? null
    const hintId = options.hint ? `${id}-hint` : undefined
    const errorId = error ? `${id}-error` : undefined
    return (
      <div key={key} className={options.wide ? 'set2-field set2-field--full' : 'set2-field'}>
        <label className="set2-field__label" htmlFor={id}>
          {label}
        </label>
        <input
          id={id}
          name={key}
          type={options.type ?? 'text'}
          inputMode={options.inputMode}
          placeholder={options.placeholder}
          className="set2-input"
          value={form[key]}
          onChange={(event) => setField(key, event.target.value)}
          disabled={saving}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : hintId}
          autoComplete="off"
        />
        {error ? (
          <p id={errorId} role="alert" className="set2-field__error">
            {error}
          </p>
        ) : hintId ? (
          <p id={hintId} className="set2-field__hint">
            {options.hint}
          </p>
        ) : null}
      </div>
    )
  }

  const timezoneError = fieldErrors.timezone ?? null

  return (
    <div className="set2-layout">
      <div className="set2-stack">
        {notice ? (
          <p role="status" className="set2-notice set2-notice--ok">
            {notice}
          </p>
        ) : null}

        {saveError ? (
          <div
            role="alert"
            className={`set2-notice ${conflict ? 'set2-notice--warn' : 'set2-notice--error'}`}
          >
            {conflict ? (
              <TriangleAlert aria-hidden="true" className="set2-notice__icon" />
            ) : (
              <CircleAlert aria-hidden="true" className="set2-notice__icon" />
            )}
            <div className="set2-notice__body">
              <p className="set2-notice__title">
                {conflict ? 'Версия реквизитов устарела' : 'Реквизиты не сохранены'}
              </p>
              <p className="set2-notice__text">{saveError}</p>
              {conflict ? (
                <div className="set2-notice__actions">
                  <button
                    type="button"
                    className="set2-btn set2-btn--primary set2-btn--sm"
                    onClick={onReload}
                    disabled={reloading}
                    aria-busy={reloading || undefined}
                  >
                    {reloading ? (
                      <Loader2 aria-hidden="true" className="set2-spin" />
                    ) : (
                      <RotateCw aria-hidden="true" />
                    )}
                    Обновить данные
                    {reloading ? <span className="set2-sr-only">Обновляем</span> : null}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        <section className="set2-sheet" aria-labelledby="company-sheet-title">
          <div className="set2-sheet__head">
            <div>
              <h2 className="set2-sheet__title" id="company-sheet-title">
                Реквизиты компании
              </h2>
              <p className="set2-sheet__desc">
                ООО или ИП. Название показывается в оболочке CRM; реквизиты попадают в печатные документы. Сохранение —
                только по кнопке, каждое изменение повышает версию.
              </p>
            </div>
            <div className="set2-sheet__meta-group">
              <span className="set2-chip set2-chip--mono">версия {company.version}</span>
              {company.updatedAt ? (
                <span className="set2-sheet__meta set2-mono">
                  обновлено {formatSessionDateTime(company.updatedAt)}
                </span>
              ) : null}
            </div>
          </div>

          <div className="set2-form-section">
            <div className="set2-form-section__head">
              <h3 className="set2-form-section__title">Форма и наименование</h3>
              <p className="set2-form-section__desc">ООО или ИП. Название показывается в оболочке CRM.</p>
            </div>
            <div className="set2-form-grid set2-form-grid--2">
              <div className="set2-field">
                <label className="set2-field__label" htmlFor="company-legalForm">
                  Правовая форма
                </label>
                <select
                  id="company-legalForm"
                  className="set2-select"
                  value={form.legalForm}
                  onChange={(event) => setField('legalForm', event.target.value === 'ip' ? 'ip' : 'ooo')}
                  disabled={saving}
                  aria-describedby="company-legalForm-hint"
                >
                  {LEGAL_FORMS.map((value) => (
                    <option key={value} value={value}>
                      {LEGAL_FORM_LABELS[value]}
                    </option>
                  ))}
                </select>
                <p id="company-legalForm-hint" className="set2-field__hint">
                  От формы зависят ИНН/КПП/ОГРН/ОГРНИП.
                </p>
              </div>
              {textField('name', 'Краткое название')}
              {textField('fullName', 'Полное наименование', { hint: 'До 300 символов', wide: true })}
            </div>
          </div>

          <div className="set2-form-section">
            <div className="set2-form-section__head">
              <h3 className="set2-form-section__title">Реквизиты</h3>
              <p className="set2-form-section__desc">
                {isIp
                  ? 'Для ИП: ИНН 12 цифр и ОГРНИП 15 цифр; КПП и ОГРН не заполняются.'
                  : 'Для ООО: ИНН 10 цифр, КПП 9 цифр, ОГРН 13 цифр; ОГРНИП не заполняется.'}
              </p>
            </div>
            <div className="set2-form-grid set2-form-grid--2">
              {textField('inn', 'ИНН', { inputMode: 'numeric', hint: isIp ? '12 цифр' : '10 цифр' })}
              {isIp
                ? textField('ogrnip', 'ОГРНИП', { inputMode: 'numeric', hint: '15 цифр' })
                : textField('kpp', 'КПП', { inputMode: 'numeric', hint: '9 цифр' })}
              {isIp ? null : textField('ogrn', 'ОГРН', { inputMode: 'numeric', hint: '13 цифр' })}
            </div>
          </div>

          <div className="set2-form-section">
            <div className="set2-form-section__head">
              <h3 className="set2-form-section__title">Адреса</h3>
              <p className="set2-form-section__desc">Юридический и фактический адреса — до 500 символов.</p>
            </div>
            <div className="set2-form-grid set2-form-grid--2">
              {textField('legalAddress', 'Юридический адрес')}
              {textField('actualAddress', 'Фактический адрес')}
            </div>
          </div>

          <div className="set2-form-section">
            <div className="set2-form-section__head">
              <h3 className="set2-form-section__title">Контакты</h3>
              <p className="set2-form-section__desc">Телефон, email и сайт компании.</p>
            </div>
            <div className="set2-form-grid set2-form-grid--3">
              {textField('phone', 'Телефон', {
                type: 'tel',
                inputMode: 'tel',
                placeholder: '+7 000 000 00 31',
              })}
              {textField('email', 'Email', {
                type: 'email',
                inputMode: 'email',
                placeholder: 'fixture-347@example.test',
              })}
              {textField('website', 'Сайт', { hint: 'Начинается с http:// или https://' })}
            </div>
          </div>

          <div className="set2-form-section">
            <div className="set2-form-section__head">
              <h3 className="set2-form-section__title">Банковские реквизиты</h3>
              <p className="set2-form-section__desc">Банк, БИК и счета — для платёжных документов.</p>
            </div>
            <div className="set2-form-grid set2-form-grid--2">
              {textField('bankName', 'Банк')}
              {textField('bankBik', 'БИК', { inputMode: 'numeric', hint: '9 цифр' })}
              {textField('bankAccount', 'Расчётный счёт', { inputMode: 'numeric', hint: '20 цифр' })}
              {textField('bankCorrAccount', 'Корреспондентский счёт', { inputMode: 'numeric', hint: '20 цифр' })}
            </div>
          </div>

          <div className="set2-form-section">
            <div className="set2-form-section__head">
              <h3 className="set2-form-section__title">Подписант и часовой пояс</h3>
              <p className="set2-form-section__desc">
                Кто подписывает документы и в какой зоне считается день.
              </p>
            </div>
            <div className="set2-form-grid set2-form-grid--3">
              {textField('signatoryName', 'ФИО подписанта')}
              {textField('signatoryTitle', 'Должность подписанта')}
              <div className="set2-field">
                <label className="set2-field__label" htmlFor="company-timezone">
                  Часовой пояс
                </label>
                <select
                  id="company-timezone"
                  className="set2-select"
                  value={form.timezone}
                  onChange={(event) => setField('timezone', event.target.value)}
                  disabled={saving}
                  aria-invalid={timezoneError ? true : undefined}
                  aria-describedby={timezoneError ? 'company-timezone-error' : undefined}
                >
                  {timezoneOptions.map((zone) => (
                    <option key={zone} value={zone}>
                      {zone}
                    </option>
                  ))}
                </select>
                {timezoneError ? (
                  <p id="company-timezone-error" role="alert" className="set2-field__error">
                    {timezoneError}
                  </p>
                ) : null}
              </div>
            </div>
          </div>

          <div className="set2-form-actions">
            <button
              type="button"
              className="set2-btn set2-btn--primary"
              onClick={handleSave}
              disabled={saving}
              aria-busy={saving || undefined}
            >
              {saving ? (
                <Loader2 aria-hidden="true" className="set2-spin" />
              ) : (
                <Save aria-hidden="true" />
              )}
              Сохранить изменения
              {saving ? <span className="set2-sr-only">Сохраняем реквизиты</span> : null}
            </button>
            <button
              type="button"
              className="set2-btn set2-btn--secondary"
              onClick={onReload}
              disabled={reloading}
              aria-busy={reloading || undefined}
            >
              {reloading ? (
                <Loader2 aria-hidden="true" className="set2-spin" />
              ) : (
                <RotateCw aria-hidden="true" />
              )}
              Обновить данные
              {reloading ? <span className="set2-sr-only">Обновляем</span> : null}
            </button>
            <p className="set2-form-actions__hint">
              {!preview.ok
                ? 'Есть некорректные поля — сохранение проверит их перед отправкой.'
                : changedLabels.length === 0
                  ? 'Изменений нет.'
                  : `Изменено полей: ${changedLabels.length} (${changedLabels.join(', ')}).`}
            </p>
          </div>
        </section>
      </div>

      <aside className="set2-aside" aria-label="Параметры сохранения реквизитов">
        <div className="set2-stack">
          <section className="set2-sheet set2-sheet--wash" aria-labelledby="company-summary-title">
            <div className="set2-sheet__head">
              <h2 className="set2-sheet__title" id="company-summary-title">
                Параметры сохранения
              </h2>
              <span className="set2-sheet__meta set2-mono">optimistic lock</span>
            </div>
            <dl className="set2-kv">
              <dt>Правовая форма</dt>
              <dd>{LEGAL_FORM_LABELS[form.legalForm]}</dd>
              <dt>Часовой пояс</dt>
              <dd className="set2-mono">{form.timezone}</dd>
              <dt>Версия реквизитов</dt>
              <dd className="set2-mono">{company.version}</dd>
              <dt>Обновлено</dt>
              <dd className="set2-mono">
                {company.updatedAt ? formatSessionDateTime(company.updatedAt) : '—'}
              </dd>
              <dt>Изменено полей</dt>
              <dd className="set2-mono">
                {!preview.ok ? 'есть ошибки' : `${changedLabels.length} из ${Object.keys(form).length}`}
              </dd>
              <dt>Статус черновика</dt>
              <dd>
                {!preview.ok
                  ? 'нужно исправить поля'
                  : changedLabels.length === 0
                    ? 'совпадает с сервером'
                    : 'есть несохранённые изменения'}
              </dd>
            </dl>
          </section>

          <div className="set2-notice set2-notice--info">
            <Info aria-hidden="true" className="set2-notice__icon" />
            <div className="set2-notice__body">
              <p className="set2-notice__title">Если реквизиты изменили в другой сессии</p>
              <p className="set2-notice__text">
                Сервер вернёт конфликт версии: форма сохранит введённые значения, покажет предупреждение и предложит
                «Обновить данные». Сохранение поверх чужой версии не выполняется.
              </p>
            </div>
          </div>
        </div>
      </aside>
    </div>
  )
}

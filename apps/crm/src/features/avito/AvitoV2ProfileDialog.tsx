import * as Dialog from '@radix-ui/react-dialog'
import { CircleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { AvitoProfileDto } from '../../lib/avito-api'
import { formatMarkupPercent } from '../../lib/money'
import {
  AVITO_DEDUP_LABELS,
  AVITO_FORMAT_LABELS,
  AVITO_TEMPLATE_VARIABLES,
  emptyAvitoProfileForm,
  profileToForm,
  validateAvitoProfileForm,
  type AvitoPriceProfileOption,
  type AvitoProfileForm,
  type AvitoSourceOption,
} from '../../lib/avito-model'

import { AvitoV2Modal } from './AvitoV2Dialog'
import { AvitoV2State } from './AvitoV2Layout'

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null
  return (
    <span role="alert" className="av2-field__error">
      {message}
    </span>
  )
}

export interface AvitoProfileDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  profile: AvitoProfileDto | null
  profiles: AvitoProfileDto[]
  sources: AvitoSourceOption[]
  priceProfiles: AvitoPriceProfileOption[]
  pending: boolean
  serverError: string | null
  onSubmit: (form: AvitoProfileForm) => void
}

/**
 * Профиль выгрузки Авито в v2: те же поля, имена, aria-label, валидация и payload,
 * что и в прежней форме; меняется только разметка и классы (scoped .av2-*).
 */
export function AvitoV2ProfileDialog({
  open,
  onOpenChange,
  profile,
  profiles,
  sources,
  priceProfiles,
  pending,
  serverError,
  onSubmit,
}: AvitoProfileDialogProps) {
  const [form, setForm] = useState<AvitoProfileForm>(() => emptyAvitoProfileForm(priceProfiles[0] ?? null))
  const [errors, setErrors] = useState<Partial<Record<keyof AvitoProfileForm, string>>>({})
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setForm(profile ? profileToForm(profile) : emptyAvitoProfileForm(priceProfiles[0] ?? null))
    setErrors({})
    setSaving(false)
  }, [open, profile, priceProfiles])

  function update<K extends keyof AvitoProfileForm>(key: K, value: AvitoProfileForm[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function toggleSource(sourceId: string): void {
    setForm((current) => ({
      ...current,
      sources: current.sources.includes(sourceId)
        ? current.sources.filter((id) => id !== sourceId)
        : [...current.sources, sourceId],
    }))
  }

  function submit(): void {
    const validation = validateAvitoProfileForm(form)
    if (!validation.ok) {
      setErrors(validation.errors)
      return
    }
    setErrors({})
    setSaving(true)
    try {
      onSubmit(form)
    } finally {
      setSaving(false)
    }
  }

  const adsProfiles = profiles.filter((item) => item.format === 'ads' && item.id !== profile?.id)
  const selectedPriceProfile = priceProfiles.find((item) => item.id === form.priceProfileId) ?? null
  const templateHint = `Допустимые переменные: ${AVITO_TEMPLATE_VARIABLES.map((variable) => `{${variable}}`).join(', ')}; {name} и регулярные выражения не поддерживаются.`
  const busy = saving || pending

  return (
    <AvitoV2Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      kicker="Авито · профиль выгрузки"
      title={profile ? `Профиль Авито: ${profile.name}` : 'Новый профиль Авито'}
      description="Настройки выгрузки: источники, цена, фильтры, дедупликация и контент. Сохранение перезаписывает настройки профиля целиком и повышает версию; формат и базовый профиль изменить нельзя."
      footer={
        <>
          <Dialog.Close asChild>
            <button type="button" className="av2-btn av2-btn--ghost" disabled={busy}>
              Отмена
            </button>
          </Dialog.Close>
          <button
            type="button"
            className="av2-btn av2-btn--primary"
            onClick={submit}
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {pending ? 'Сохраняем профиль' : profile ? 'Сохранить' : 'Создать профиль'}
          </button>
        </>
      }
    >
      {serverError ? (
        <div className="av2-dialog__alert">
          <AvitoV2State kind="error" icon={<CircleAlert />} title="Профиль не сохранён" description={serverError} />
        </div>
      ) : null}

      <div className="av2-form">
        <div className="av2-form__grid av2-form__grid--identity">
          <label className="av2-field">
            <span className="av2-field__label">
              Название профиля <span className="av2-field__req">*</span>
            </span>
            <input
              className="av2-input"
              name="avitoName"
              value={form.name}
              onChange={(event) => update('name', event.target.value)}
              aria-invalid={Boolean(errors.name) || undefined}
              aria-label="Название профиля Авито"
            />
            <FieldError message={errors.name} />
          </label>
          <label className="av2-field">
            <span className="av2-field__label">Формат</span>
            <select
              className="av2-select"
              value={form.format}
              onChange={(event) => update('format', event.target.value as AvitoProfileForm['format'])}
              disabled={profile !== null}
              aria-label="Формат профиля Авито"
            >
              <option value="ads">{AVITO_FORMAT_LABELS.ads}</option>
              <option value="stock">{AVITO_FORMAT_LABELS.stock}</option>
            </select>
            {profile ? <span className="av2-field__hint">Формат нельзя изменить после создания.</span> : null}
          </label>
          {form.format === 'stock' ? (
            <label className="av2-field av2-field--full">
              <span className="av2-field__label">
                Базовый профиль объявлений <span className="av2-field__req">*</span>
              </span>
              <select
                className="av2-select"
                value={form.baseProfileId}
                onChange={(event) => update('baseProfileId', event.target.value)}
                disabled={profile !== null}
                aria-label="Базовый профиль объявлений Авито"
              >
                <option value="">Выберите профиль объявлений</option>
                {adsProfiles.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} (версия {item.version})
                  </option>
                ))}
              </select>
              <FieldError message={errors.baseProfileId} />
            </label>
          ) : null}
        </div>

        <section className="av2-form__section">
          <p className="av2-form__legend">Источники (от 1 до 20) и цена</p>
          <p className="av2-form__hint">
            Склады не фильтруются: список складов остаётся пустым. Источник без активной версии прайса заблокирует
            активацию — проверка «нет активной версии».
          </p>
          <div className="av2-sources">
            {sources.map((source) => (
              <label key={source.id} className="av2-source">
                <input
                  type="checkbox"
                  className="av2-check__box"
                  checked={form.sources.includes(source.id)}
                  onChange={() => toggleSource(source.id)}
                  aria-label={`Источник ${source.name}`}
                />
                <span className="av2-source__name">{source.name}</span>
                {source.activeVersionId ? (
                  <span className="av2-chip av2-chip--ok">активна</span>
                ) : (
                  <span className="av2-chip av2-chip--warn">нет активной</span>
                )}
              </label>
            ))}
            {sources.length === 0 ? (
              <p className="av2-form__hint">Источников прайсов нет — создайте их в Настройки → Прайсы.</p>
            ) : null}
          </div>
          <FieldError message={errors.sources} />
          <div className="av2-form__grid">
            <label className="av2-field">
              <span className="av2-field__label">
                Ценовой профиль <span className="av2-field__req">*</span>
              </span>
              <select
                className="av2-select"
                value={form.priceProfileId}
                onChange={(event) => {
                  const selected = priceProfiles.find((item) => item.id === event.target.value)
                  update('priceProfileId', event.target.value)
                  if (selected) update('priceProfileVersion', selected.version)
                }}
                aria-label="Ценовой профиль Авито"
              >
                <option value="">Выберите ценовой профиль</option>
                {priceProfiles.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · наценка {formatMarkupPercent(item.markupBp)} · версия {item.version}
                  </option>
                ))}
              </select>
              {selectedPriceProfile ? (
                <span className="av2-field__hint">
                  Выбран: {selectedPriceProfile.name} · наценка {formatMarkupPercent(selectedPriceProfile.markupBp)} ·
                  версия {selectedPriceProfile.version}.
                </span>
              ) : null}
              <FieldError message={errors.priceProfileId} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Версия ценового профиля</span>
              <input
                className="av2-input"
                name="avitoPriceVersion"
                inputMode="numeric"
                value={String(form.priceProfileVersion)}
                onChange={(event) => update('priceProfileVersion', Number(event.target.value))}
                aria-invalid={Boolean(errors.priceProfileVersion) || undefined}
                aria-label="Версия ценового профиля Авито"
              />
              <FieldError message={errors.priceProfileVersion} />
            </label>
          </div>
        </section>

        <section className="av2-form__section">
          <p className="av2-form__legend">Фильтры и дедупликация</p>
          <div className="av2-form__grid">
            <label className="av2-field">
              <span className="av2-field__label">Минимальная цена объявления, ₽</span>
              <input
                className="av2-input"
                name="avitoPriceMin"
                inputMode="decimal"
                value={form.retailMinRub}
                onChange={(event) => update('retailMinRub', event.target.value)}
                aria-invalid={Boolean(errors.retailMinRub) || undefined}
                aria-label="Минимальная цена объявления, ₽"
              />
              <span className="av2-field__hint">Объявления дешевле не выгружаются; пусто — без минимума.</span>
              <FieldError message={errors.retailMinRub} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Розничная цена до, ₽</span>
              <input
                className="av2-input"
                name="avitoPriceMax"
                inputMode="decimal"
                value={form.retailMaxRub}
                onChange={(event) => update('retailMaxRub', event.target.value)}
                aria-invalid={Boolean(errors.retailMaxRub) || undefined}
                aria-label="Розничная цена до"
              />
              <FieldError message={errors.retailMaxRub} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Бренды для выгрузки (по одному в строке)</span>
              <textarea
                className="av2-textarea"
                value={form.brandsInclude}
                onChange={(event) => update('brandsInclude', event.target.value)}
                aria-invalid={Boolean(errors.brandsInclude) || undefined}
                aria-label="Бренды для выгрузки Авито"
              />
              <FieldError message={errors.brandsInclude} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Бренды-исключения (приоритетнее списка для выгрузки)</span>
              <textarea
                className="av2-textarea"
                value={form.brandsExclude}
                onChange={(event) => update('brandsExclude', event.target.value)}
                aria-invalid={Boolean(errors.brandsExclude) || undefined}
                aria-label="Бренды-исключения Авито"
              />
              <FieldError message={errors.brandsExclude} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Минимальный остаток (пусто — не фильтровать)</span>
              <input
                className="av2-input"
                name="avitoMinQty"
                inputMode="numeric"
                value={form.minimumGuaranteedQuantity}
                onChange={(event) => update('minimumGuaranteedQuantity', event.target.value)}
                aria-invalid={Boolean(errors.minimumGuaranteedQuantity) || undefined}
                aria-label="Минимальный остаток Авито"
              />
              <FieldError message={errors.minimumGuaranteedQuantity} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Макс. возраст источника, ч</span>
              <input
                className="av2-input"
                name="avitoMaxAge"
                inputMode="numeric"
                value={form.maxSourceAgeHours}
                onChange={(event) => update('maxSourceAgeHours', event.target.value)}
                aria-invalid={Boolean(errors.maxSourceAgeHours) || undefined}
                aria-label="Макс возраст источника Авито"
              />
              <FieldError message={errors.maxSourceAgeHours} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Дедупликация</span>
              <select
                className="av2-select"
                value={form.dedupMode}
                onChange={(event) => update('dedupMode', event.target.value as AvitoProfileForm['dedupMode'])}
                aria-label="Режим дедупликации Авито"
              >
                {Object.entries(AVITO_DEDUP_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Максимальное снижение объявлений, % (0–100)</span>
              <input
                className="av2-input"
                name="avitoMaxDrop"
                inputMode="numeric"
                value={form.maxDropPercent}
                onChange={(event) => update('maxDropPercent', event.target.value)}
                aria-invalid={Boolean(errors.maxDropPercent) || undefined}
                aria-label="Максимальное снижение объявлений Авито, %"
              />
              <FieldError message={errors.maxDropPercent} />
            </label>
          </div>
        </section>

        <section className="av2-form__section">
          <p className="av2-form__legend">Контент и шаблоны</p>
          <div className="av2-form__grid">
            <label className="av2-field">
              <span className="av2-field__label">Категория</span>
              <input
                className="av2-input"
                name="avitoCategory"
                value={form.category}
                onChange={(event) => update('category', event.target.value)}
                aria-invalid={Boolean(errors.category) || undefined}
                aria-label="Категория Авито"
              />
              <FieldError message={errors.category} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Тип товара</span>
              <input
                className="av2-input"
                name="avitoGoodsType"
                value={form.goodsType}
                onChange={(event) => update('goodsType', event.target.value)}
                aria-invalid={Boolean(errors.goodsType) || undefined}
                aria-label="Тип товара Авито"
              />
              <FieldError message={errors.goodsType} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Тип объявления</span>
              <input
                className="av2-input"
                name="avitoAdType"
                value={form.adType}
                onChange={(event) => update('adType', event.target.value)}
                aria-invalid={Boolean(errors.adType) || undefined}
                aria-label="Тип объявления Авито"
              />
              <FieldError message={errors.adType} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Состояние</span>
              <input
                className="av2-input"
                name="avitoCondition"
                value={form.condition}
                onChange={(event) => update('condition', event.target.value)}
                aria-invalid={Boolean(errors.condition) || undefined}
                aria-label="Состояние Авито"
              />
              <FieldError message={errors.condition} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Наличие</span>
              <input
                className="av2-input"
                name="avitoAvailability"
                value={form.availability}
                onChange={(event) => update('availability', event.target.value)}
                aria-invalid={Boolean(errors.availability) || undefined}
                aria-label="Наличие Авито"
              />
              <FieldError message={errors.availability} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Менеджер</span>
              <input
                className="av2-input"
                name="avitoManager"
                value={form.managerName}
                onChange={(event) => update('managerName', event.target.value)}
                aria-invalid={Boolean(errors.managerName) || undefined}
                aria-label="Менеджер Авито"
              />
              <FieldError message={errors.managerName} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Телефон</span>
              <input
                className="av2-input"
                name="avitoPhone"
                value={form.contactPhone}
                onChange={(event) => update('contactPhone', event.target.value)}
                aria-invalid={Boolean(errors.contactPhone) || undefined}
                aria-label="Телефон Авито"
              />
              <FieldError message={errors.contactPhone} />
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Адрес (активация блокируется, если пусто)</span>
              <input
                className="av2-input"
                name="avitoAddress"
                value={form.address}
                onChange={(event) => update('address', event.target.value)}
                aria-invalid={Boolean(errors.address) || undefined}
                aria-label="Адрес Авито"
              />
              <FieldError message={errors.address} />
            </label>
            <label className="av2-field av2-field--full">
              <span className="av2-field__label">Шаблон заголовка (от 1 до 1000 символов)</span>
              <input
                className="av2-input"
                name="avitoTitleTemplate"
                value={form.titleTemplate}
                onChange={(event) => update('titleTemplate', event.target.value)}
                aria-invalid={Boolean(errors.titleTemplate) || undefined}
                aria-label="Шаблон заголовка Авито"
              />
              <FieldError message={errors.titleTemplate} />
              <span className="av2-field__hint">{templateHint}</span>
            </label>
            <label className="av2-field av2-field--full">
              <span className="av2-field__label">Шаблон описания (от 1 до 15000 символов)</span>
              <textarea
                className="av2-textarea av2-textarea--desc"
                value={form.descriptionTemplate}
                onChange={(event) => update('descriptionTemplate', event.target.value)}
                aria-invalid={Boolean(errors.descriptionTemplate) || undefined}
                aria-label="Шаблон описания Авито"
              />
              <FieldError message={errors.descriptionTemplate} />
            </label>
            <label className="av2-check av2-field--full">
              <input
                type="checkbox"
                className="av2-check__box"
                checked={form.ownStockConfirmed}
                onChange={(event) => update('ownStockConfirmed', event.target.checked)}
                aria-label="Собственный склад подтверждён"
              />
              <span>Подтверждаю собственный остаток (только собственный подтверждённый остаток)</span>
            </label>
            <label className="av2-field">
              <span className="av2-field__label">Источник фото</span>
              <select
                className="av2-select"
                value={form.photoSource}
                onChange={(event) => {
                  const photoSource = event.target.value as AvitoProfileForm['photoSource']
                  update('photoSource', photoSource)
                  if (photoSource === 'price') {
                    update('requirePhotos', false)
                    update('photoRightsConfirmed', false)
                  }
                }}
                aria-label="Источник фото профиля Авито"
              >
                <option value="price">Без фото — только прайс</option>
                <option value="library">Фото-библиотека</option>
              </select>
              <FieldError message={errors.photoSource} />
            </label>
            <div className="av2-checkgroup">
              <label className="av2-check">
                <input
                  type="checkbox"
                  className="av2-check__box"
                  checked={form.requirePhotos}
                  disabled={form.photoSource !== 'library'}
                  onChange={(event) => update('requirePhotos', event.target.checked)}
                  aria-label="Требовать фото для фото-библиотеки"
                />
                <span>Требовать фото (только для фото-библиотеки; иначе генерация или сохранение будут отклонены)</span>
              </label>
              <FieldError message={errors.requirePhotos} />
              {form.photoSource === 'library' ? (
                <label className="av2-check">
                  <input
                    type="checkbox"
                    className="av2-check__box"
                    checked={form.photoRightsConfirmed}
                    onChange={(event) => update('photoRightsConfirmed', event.target.checked)}
                    aria-label="Права на фото подтверждены владельцем"
                  />
                  <span>
                    Права на фото подтверждены владельцем (фото из открытых каталогов производителей)
                    <FieldError message={errors.photoRightsConfirmed} />
                  </span>
                </label>
              ) : null}
            </div>
            <p className="av2-form__warn">
              Фото из библиотеки: требуется включить «Требовать фото» и подтвердить права; CRM подбирает фото по бренду
              и артикулу и добавляет блок <code>&lt;Images&gt;</code> с публичными ссылками через приватный прокси.
              Публикация и модерация на Авито не выполняются — XML предназначен для скачивания или передачи вручную.
              Если фото-сервер недоступен, генерация завершится ошибкой, а не подставит демо-фото. Категорию и адрес
              можно оставить пустыми — тогда генерация добавит запрет активации.
            </p>
          </div>
        </section>
      </div>
    </AvitoV2Modal>
  )
}

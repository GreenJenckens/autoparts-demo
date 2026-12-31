import {
  Camera,
  CarFront,
  CircleAlert,
  Image as ImageIcon,
  LoaderCircle,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react'

import { handleTabKeyDown } from '../../components/tabs-nav'
import {
  describeAiSelectionError,
  runCrmAiSelection,
  type AiSelectionErrorInfo,
  type AiSelectionInputType,
  type AiSelectionMediaType,
  type AiSelectionResult,
  type AiSelectionStatus,
  type CrmAiSelectionInput,
} from '../../lib/ai-selection-api'
import { AiSelectionHero } from './AiSelectionHero'
import { AiSelectionResultV2 } from './AiSelectionResultV2'
import { AiIdle, AiPending, AiStatusLoading, AiUnavailable } from './AiSelectionStates'
import { useAiSelectionStatusQuery } from './queries'
import {
  formatFileSize,
  mediaTypeLabel,
  photoHint,
  readFileAsBase64,
  validateAiPhoto,
  validateQuery,
  validateVin,
  type AiFormErrors,
} from './model'

import '../catalog/sourcing-v2.css'
import './ai-selection-v2.css'

const TAB_LABELS: Record<AiSelectionInputType, string> = {
  vin: 'VIN',
  photo: 'Фото СТС',
}

type PhotoFocusTarget = 'replace' | 'upload' | null

function errorText(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'Не удалось прочитать файл. Выберите другое фото СТС.'
}

/** Внутренний экран: сессия уже гарантирована layout-гардом и RequirePermission. */
export function AiSelectionPage() {
  const statusQuery = useAiSelectionStatusQuery()

  let content
  if (!statusQuery.data && statusQuery.isPending) {
    content = <AiStatusLoading />
  } else if (!statusQuery.data && statusQuery.isError) {
    content = (
      <AiUnavailable
        error={statusQuery.error}
        busy={statusQuery.isFetching}
        onRetry={() => void statusQuery.refetch()}
      />
    )
  } else if (statusQuery.data && !statusQuery.data.available) {
    content = (
      <AiUnavailable
        busy={statusQuery.isFetching}
        onRetry={() => void statusQuery.refetch()}
      />
    )
  } else if (statusQuery.data) {
    content = <AiSelectionWorkspace status={statusQuery.data} />
  } else {
    content = <AiStatusLoading />
  }

  return (
    <div className="crm-ai">
      <AiSelectionHero />
      {content}
    </div>
  )
}

function AiSelectionWorkspace({ status }: { status: AiSelectionStatus }) {
  const tabs = status.inputModes.map((id) => ({ id, label: TAB_LABELS[id] }))
  const initialType: AiSelectionInputType = status.inputModes.includes('vin')
    ? 'vin'
    : (status.inputModes[0] ?? 'vin')

  const [inputType, setInputType] = useState<AiSelectionInputType>(initialType)
  const [vin, setVin] = useState('')
  const [query, setQuery] = useState('')
  const [photoFile, setPhotoFile] = useState<File | null>(null)
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [consent, setConsent] = useState(false)
  const [errors, setErrors] = useState<AiFormErrors>({})
  const [submitError, setSubmitError] = useState<AiSelectionErrorInfo | null>(null)
  const [result, setResult] = useState<AiSelectionResult | null>(null)
  const [pending, setPending] = useState(false)
  const [stageIndex, setStageIndex] = useState(0)

  const vinRef = useRef<HTMLInputElement>(null)
  const queryRef = useRef<HTMLTextAreaElement>(null)
  const consentRef = useRef<HTMLInputElement>(null)
  const photoInputRef = useRef<HTMLInputElement>(null)
  const uploadButtonRef = useRef<HTMLButtonElement>(null)
  const replaceButtonRef = useRef<HTMLButtonElement>(null)
  const photoFocusTargetRef = useRef<PhotoFocusTarget>(null)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const abortRef = useRef<AbortController | null>(null)
  const submitLockRef = useRef(false)

  // Уход со страницы отменяет незавершённый запрос; результат не придёт в размонтированный экран.
  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  // Blob-превью освобождается при замене/удалении фото и при размонтировании.
  useEffect(() => {
    return () => {
      if (photoPreviewUrl && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(photoPreviewUrl)
      }
    }
  }, [photoPreviewUrl])

  // После выбора фото кнопка «Выбрать» исчезает — переводим фокус на «Заменить»;
  // после удаления возвращаем фокус на «Выбрать».
  useEffect(() => {
    const target = photoFocusTargetRef.current
    if (target === 'replace' && photoFile) {
      photoFocusTargetRef.current = null
      replaceButtonRef.current?.focus()
      // Браузер/тестовый драйвер может вернуть фокус на скрытый input после change;
      // закрепляем фокус на новой кнопке по завершении текущего события.
      const timer = window.setTimeout(() => {
        if (replaceButtonRef.current?.isConnected) replaceButtonRef.current.focus()
      }, 0)
      return () => window.clearTimeout(timer)
    } else if (target === 'upload' && !photoFile) {
      photoFocusTargetRef.current = null
      uploadButtonRef.current?.focus()
      const timer = window.setTimeout(() => {
        if (uploadButtonRef.current?.isConnected) uploadButtonRef.current.focus()
      }, 0)
      return () => window.clearTimeout(timer)
    }
    return undefined
  }, [photoFile])

  useEffect(() => {
    if (!pending) {
      setStageIndex(0)
      return
    }
    setStageIndex(0)
    const first = window.setTimeout(() => setStageIndex(1), 1200)
    const second = window.setTimeout(() => setStageIndex(2), 3500)
    return () => {
      window.clearTimeout(first)
      window.clearTimeout(second)
    }
  }, [pending])

  function clearError(key: keyof AiFormErrors): void {
    setErrors((previous) => {
      if (!previous[key]) return previous
      return { ...previous, [key]: undefined }
    })
  }

  function switchInputType(next: AiSelectionInputType): void {
    if (pending || next === inputType) return
    setInputType(next)
    setErrors((previous) => ({ ...previous, vin: undefined, photo: undefined }))
    photoFocusTargetRef.current = null
  }

  function makePreviewUrl(file: File): string | null {
    if (typeof URL.createObjectURL !== 'function') return null
    return URL.createObjectURL(file)
  }

  function acceptPhotoCandidate(candidate: File | null | undefined): void {
    if (pending) return
    if (!candidate) {
      setErrors((previous) => ({ ...previous, photo: 'Прикрепите фото СТС.' }))
      return
    }
    const validation = validateAiPhoto(candidate, status.photo)
    if (!validation.ok) {
      setErrors((previous) => ({ ...previous, photo: validation.error }))
      if (photoFile) {
        replaceButtonRef.current?.focus()
      } else {
        uploadButtonRef.current?.focus()
      }
      return
    }

    clearError('photo')
    photoFocusTargetRef.current = 'replace'
    setPhotoFile(candidate)
    setPhotoPreviewUrl(makePreviewUrl(candidate))
  }

  function openPhotoPicker(): void {
    if (pending) return
    photoInputRef.current?.click()
  }

  function handlePhotoInputChange(event: ChangeEvent<HTMLInputElement>): void {
    const candidate = event.target.files?.[0] ?? null
    // Сбрасываем нативное значение, чтобы повторный выбор того же файла снова вызвал change.
    event.target.value = ''
    acceptPhotoCandidate(candidate)
  }

  function removePhoto(): void {
    if (pending) return
    photoFocusTargetRef.current = 'upload'
    setPhotoFile(null)
    setPhotoPreviewUrl(null)
    clearError('photo')
  }

  function handleDragEnter(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault()
    if (!pending) setIsDragging(true)
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault()
    if (!pending) {
      event.dataTransfer.dropEffect = 'copy'
      setIsDragging(true)
    }
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault()
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setIsDragging(false)
  }

  function handleDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault()
    setIsDragging(false)
    if (pending) return
    acceptPhotoCandidate(event.dataTransfer.files?.[0] ?? null)
  }

  function handleConsentChange(event: ChangeEvent<HTMLInputElement>): void {
    setConsent(event.target.checked)
    if (event.target.checked) clearError('consent')
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (submitLockRef.current || pending) return

    const nextErrors: AiFormErrors = {}
    let vinValue: string | null = null
    let photoMedia: AiSelectionMediaType | null = null

    if (inputType === 'vin') {
      const vinValidation = validateVin(vin)
      if (vinValidation.ok) vinValue = vinValidation.value
      else nextErrors.vin = vinValidation.error
    } else {
      const photoValidation = validateAiPhoto(photoFile, status.photo)
      if (photoValidation.ok) photoMedia = photoValidation.value
      else nextErrors.photo = photoValidation.error
    }

    const queryValidation = validateQuery(query, status.query)
    let queryValue = ''
    if (queryValidation.ok) queryValue = queryValidation.value
    else nextErrors.query = queryValidation.error

    if (!consent) {
      nextErrors.consent = 'Подтвердите согласие на передачу данных в ИИ-сервис.'
    }

    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) {
      if (nextErrors.vin) vinRef.current?.focus()
      else if (nextErrors.photo) (photoFile ? replaceButtonRef.current : uploadButtonRef.current)?.focus()
      else if (nextErrors.query) queryRef.current?.focus()
      else if (nextErrors.consent) consentRef.current?.focus()
      return
    }

    const controller = new AbortController()
    abortRef.current?.abort()
    abortRef.current = controller
    submitLockRef.current = true
    setPending(true)
    setStageIndex(0)
    setSubmitError(null)
    setResult(null)
    // Согласие относится ровно к одному запросу: после отправки его нужно подтвердить снова.
    setConsent(false)

    let input: CrmAiSelectionInput
    if (inputType === 'vin') {
      if (vinValue === null) {
        finishFailedDispatch(controller)
        return
      }
      input = { inputType: 'vin', vin: vinValue, query: queryValue, consent: true }
    } else {
      if (!photoFile || photoMedia === null) {
        finishFailedDispatch(controller)
        return
      }
      let dataBase64: string
      try {
        dataBase64 = await readFileAsBase64(photoFile)
      } catch (readError) {
        if (!controller.signal.aborted) {
          setPending(false)
          if (abortRef.current === controller) abortRef.current = null
          submitLockRef.current = false
          setErrors((previous) => ({ ...previous, photo: errorText(readError) }))
          replaceButtonRef.current?.focus()
        }
        return
      }
      if (controller.signal.aborted) return
      input = {
        inputType: 'photo',
        image: { mediaType: photoMedia, dataBase64 },
        query: queryValue,
        consent: true,
      }
    }

    try {
      const response = await runCrmAiSelection(input, { signal: controller.signal })
      if (controller.signal.aborted) return
      setResult(response)
    } catch (error) {
      if (controller.signal.aborted) return
      setSubmitError(describeAiSelectionError(error))
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      submitLockRef.current = false
      if (!controller.signal.aborted) setPending(false)
    }
  }

  function finishFailedDispatch(controller: AbortController): void {
    if (abortRef.current === controller) abortRef.current = null
    submitLockRef.current = false
    if (!controller.signal.aborted) setPending(false)
  }

  const activeType = tabs.some((tab) => tab.id === inputType) ? inputType : initialType
  const queryLength = query.trim().length
  const queryOverLimit = queryLength > status.query.maxLength
  const selectedPhotoMedia = photoFile
    ? (status.photo.mediaTypes.find((item) => item === photoFile.type) ?? 'image/jpeg')
    : null

  return (
    <div className="crm-ai-workspace">
      <section className="src2-sheet crm-ai-form" aria-labelledby="crm-ai-form-title">
        <div className="crm-ai-form__head">
          <p className="crm-ai-eyebrow">
            <span className="crm-ai-mono" aria-hidden="true">
              01
            </span>
            Исходные данные
          </p>
          <h2 className="crm-ai-form__title" id="crm-ai-form-title">
            Данные для подбора
          </h2>
          <p className="crm-ai-form__lead">
            Укажите автомобиль и опишите, что ищете. Один запрос — один ответ ИИ; результат не попадает в корзину
            автоматически.
          </p>
        </div>

        {submitError ? (
          <div className="src2-notice src2-notice--danger crm-ai-error" role="alert">
            <span className="src2-notice__icon">
              <CircleAlert aria-hidden="true" />
            </span>
            <div className="src2-notice__body">
              <p className="src2-notice__title">{submitError.title}</p>
              <p className="src2-notice__text">{submitError.message}</p>
              <p className="crm-ai-error__hint">
                Поля не очищены. Подтвердите согласие ещё раз и повторите отправку.
              </p>
            </div>
          </div>
        ) : null}

        <div className="crm-ai-tabs" role="tablist" aria-label="Способ указать автомобиль">
          {tabs.map((tab, index) => {
            const selected = activeType === tab.id
            return (
              <button
                key={tab.id}
                ref={(node) => {
                  tabRefs.current[index] = node
                }}
                id={`crm-ai-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`crm-ai-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                className="crm-ai-tab"
                disabled={pending}
                onClick={() => switchInputType(tab.id)}
                onKeyDown={(event) => {
                  if (pending) return
                  handleTabKeyDown(
                    event,
                    index,
                    tabs.length,
                    (nextIndex) => {
                      const next = tabs[nextIndex]
                      if (next) switchInputType(next.id)
                    },
                    tabRefs,
                  )
                }}
              >
                {tab.id === 'vin' ? (
                  <CarFront aria-hidden="true" />
                ) : (
                  <Camera aria-hidden="true" />
                )}
                <span>{tab.label}</span>
              </button>
            )
          })}
        </div>

        <form className="crm-ai-form__form" onSubmit={handleSubmit} noValidate aria-busy={pending || undefined}>
          <div
            id={`crm-ai-panel-${activeType}`}
            role="tabpanel"
            aria-labelledby={`crm-ai-tab-${activeType}`}
            className="crm-ai-panel"
          >
            {activeType === 'vin' ? (
              <div className="src2-field crm-ai-field">
                <label className="src2-field__label" htmlFor="crm-ai-vin">
                  VIN автомобиля
                  <span className="src2-field__req" aria-hidden="true">
                    *
                  </span>
                  <span className="src2-sr-only">обязательно для заполнения</span>
                </label>
                <div className="crm-ai-vin">
                  <CarFront aria-hidden="true" />
                  <input
                    ref={vinRef}
                    id="crm-ai-vin"
                    name="vin"
                    type="text"
                    className={`src2-input src2-input--mono crm-ai-vin__input${errors.vin ? ' src2-input--invalid' : ''}`}
                    value={vin}
                    onChange={(event) => {
                      setVin(event.target.value.toUpperCase())
                      clearError('vin')
                    }}
                    placeholder="17 символов"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    disabled={pending}
                    aria-invalid={errors.vin ? true : undefined}
                    aria-describedby={errors.vin ? 'crm-ai-vin-error' : 'crm-ai-vin-hint'}
                  />
                </div>
                {errors.vin ? (
                  <p id="crm-ai-vin-error" role="alert" className="src2-field__error">
                    {errors.vin}
                  </p>
                ) : (
                  <p id="crm-ai-vin-hint" className="src2-field__hint">
                    17 латинских букв и цифр, без I, O и Q. Регистр и пробелы нормализуются автоматически.
                  </p>
                )}
              </div>
            ) : (
              <div className="src2-field crm-ai-field">
                <span className="src2-field__label" id="crm-ai-photo-label">
                  Фото СТС
                  <span className="src2-field__req" aria-hidden="true">
                    *
                  </span>
                  <span className="src2-sr-only">обязательно для заполнения</span>
                </span>
                <input
                  ref={photoInputRef}
                  id="crm-ai-photo-input"
                  type="file"
                  className="crm-ai-sr-only"
                  accept={status.photo.mediaTypes.join(',')}
                  onChange={handlePhotoInputChange}
                  disabled={pending}
                  tabIndex={-1}
                  aria-label="Выбрать файл СТС"
                />
                <div
                  className={`crm-ai-dropzone${isDragging ? ' crm-ai-dropzone--dragging' : ''}${errors.photo ? ' crm-ai-dropzone--invalid' : ''}`}
                  role="group"
                  aria-labelledby="crm-ai-photo-label"
                  aria-describedby={errors.photo ? 'crm-ai-photo-error crm-ai-photo-hint' : 'crm-ai-photo-hint'}
                  onDragEnter={handleDragEnter}
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                >
                  {photoFile ? (
                    <div className="crm-ai-photo">
                      {photoPreviewUrl ? (
                        <img
                          className="crm-ai-photo__img"
                          src={photoPreviewUrl}
                          alt="Предпросмотр фото СТС"
                        />
                      ) : (
                        <span className="crm-ai-photo__fallback" aria-hidden="true">
                          <ImageIcon />
                        </span>
                      )}
                      <div className="crm-ai-photo__meta">
                        <p className="crm-ai-photo__name">{photoFile.name}</p>
                        <p className="crm-ai-photo__size">
                          {selectedPhotoMedia ? mediaTypeLabel(selectedPhotoMedia) : 'Файл'} ·{' '}
                          {formatFileSize(photoFile.size)}
                        </p>
                        <div className="crm-ai-photo__actions">
                          <button
                            ref={replaceButtonRef}
                            type="button"
                            className="src2-btn src2-btn--secondary crm-ai-cta"
                            onClick={openPhotoPicker}
                            disabled={pending}
                          >
                            <Upload aria-hidden="true" />
                            Заменить фото
                          </button>
                          <button
                            type="button"
                            className="src2-btn src2-btn--ghost crm-ai-cta"
                            onClick={removePhoto}
                            disabled={pending}
                          >
                            <Trash2 aria-hidden="true" />
                            Удалить фото
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="crm-ai-dropzone__empty">
                      <span className="crm-ai-dropzone__icon" aria-hidden="true">
                        <Upload />
                      </span>
                      <div className="crm-ai-dropzone__copy">
                        <p className="crm-ai-dropzone__title">Перетащите фото СТС сюда</p>
                        <p className="crm-ai-dropzone__text">
                          Или выберите файл с устройства. {photoHint(status.photo)}.
                        </p>
                      </div>
                      <button
                        ref={uploadButtonRef}
                        type="button"
                        className="src2-btn src2-btn--secondary crm-ai-cta crm-ai-dropzone__pick"
                        onClick={openPhotoPicker}
                        disabled={pending}
                      >
                        <Camera aria-hidden="true" />
                        Выбрать фото
                      </button>
                    </div>
                  )}
                </div>
                {errors.photo ? (
                  <p id="crm-ai-photo-error" role="alert" className="src2-field__error">
                    {errors.photo}
                  </p>
                ) : null}
                <p id="crm-ai-photo-hint" className="src2-field__hint">
                  {photoHint(status.photo)}. Снимок нужен, чтобы распознать автомобиль; текст с фото передаётся в
                  ИИ-сервис и не сохраняется на нашем сайте.
                </p>
              </div>
            )}

            <div className="src2-field crm-ai-field">
              <div className="crm-ai-field__top">
                <label className="src2-field__label" htmlFor="crm-ai-query">
                  Что нужно подобрать?
                  <span className="src2-field__req" aria-hidden="true">
                    *
                  </span>
                  <span className="src2-sr-only">обязательно для заполнения</span>
                </label>
                <span
                  id="crm-ai-query-counter"
                  className={`crm-ai-counter crm-ai-mono${queryOverLimit ? ' crm-ai-counter--over' : ''}`}
                  aria-live="polite"
                >
                  {queryLength} / {status.query.maxLength}
                </span>
              </div>
              <textarea
                ref={queryRef}
                id="crm-ai-query"
                name="query"
                className={`src2-input crm-ai-textarea${errors.query ? ' src2-input--invalid' : ''}`}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  clearError('query')
                }}
                rows={3}
                placeholder="Например: передние тормозные колодки или масляный фильтр…"
                disabled={pending}
                aria-invalid={errors.query ? true : undefined}
                aria-describedby={
                  errors.query
                    ? 'crm-ai-query-error crm-ai-query-hint crm-ai-query-counter'
                    : 'crm-ai-query-hint crm-ai-query-counter'
                }
              />
              <p id="crm-ai-query-hint" className="src2-field__hint">
                Название детали, узел, сторона установки или номер. От {status.query.minLength} до{' '}
                {status.query.maxLength} символов.
              </p>
              {errors.query ? (
                <p id="crm-ai-query-error" role="alert" className="src2-field__error">
                  {errors.query}
                </p>
              ) : null}
            </div>
          </div>

          <div className="crm-ai-consent-wrap">
            <label className="crm-ai-consent">
              <input
                ref={consentRef}
                id="crm-ai-consent"
                name="consent"
                type="checkbox"
                checked={consent}
                onChange={handleConsentChange}
                disabled={pending}
                aria-invalid={errors.consent ? true : undefined}
                aria-describedby={errors.consent ? 'crm-ai-consent-error' : undefined}
              />
              <span>
                Подтверждаю, что владелец автомобиля или клиент дал согласие на обработку и передачу данных для
                ИИ-подбора: VIN или фото СТС и текста запроса — через ИИ-сервис OpenCode Go для обработки моделью
                DeepSeek Flash 4.1; VIN — в VIN-декодеры (NHTSA vPIC, Auto.dev при наличии); производные запросы и
                артикулы без VIN и персональных данных — в публичные поисковые сервисы (включая DuckDuckGo) и
                автокаталоги (Exist, Emex, Autopiter и другие открытые сайты), включая чтение найденных страниц;
                артикулы и бренды — в FAPI; предложения — поставщикам.
                <span className="crm-ai-consent__note">
                  Согласие действует только на один запрос. Не указывайте в запросе ФИО, адрес и паспортные данные;
                  фото не сохраняется на нашем сайте.
                </span>
              </span>
            </label>
            {errors.consent ? (
              <p id="crm-ai-consent-error" role="alert" className="src2-field__error crm-ai-consent__error">
                {errors.consent}
              </p>
            ) : null}
          </div>

          <div className="crm-ai-submit-row">
            <button
              type="submit"
              className="src2-btn src2-btn--primary crm-ai-cta crm-ai-submit"
              disabled={pending}
              aria-busy={pending || undefined}
            >
              {pending ? (
                <LoaderCircle aria-hidden="true" className="crm-ai-spin" />
              ) : (
                <Sparkles aria-hidden="true" />
              )}
              {pending ? 'Подбираем…' : 'Подобрать с ИИ'}
            </button>
            <p className="crm-ai-submit-note">
              {pending
                ? 'ИИ рассуждает и проверяет источники — это может занять до 2–3 минут. Дождитесь ответа — повторное нажатие не отправит его снова.'
                : 'ИИ рассуждает и проверяет источники — это может занять до 2–3 минут. Один запрос расходует согласие один раз; после ответа его нужно подтвердить снова.'}
            </p>
          </div>
        </form>
      </section>

      <div className="crm-ai-stage">
        {pending ? (
          <AiPending stage={stageIndex} />
        ) : result ? (
          <AiSelectionResultV2 result={result} />
        ) : (
          <AiIdle />
        )}
      </div>
    </div>
  )
}

import { cartItemForOffer } from '../lib/catalog-cart'
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type ReactNode,
} from 'react'

import { SiteLink } from '../components/Form'
import type { CartItem } from '../lib/cart'
import {
  formatSiteRub,
  getAiSelectionStatus,
  isUnauthorized,
  normalizeResearchUrl,
  runAiSelection,
  sitePhotoUrl,
  SiteApiError,
  type AiSelectionConfidence,
  type AiSelectionInput,
  type AiSelectionInputType,
  type AiSelectionItem,
  type AiSelectionMediaType,
  type AiSelectionOffer,
  type AiSelectionResult,
  type AiSelectionStatus,
  type AiSelectionVehicle,
  type AiResearchTrace,
  type AiAnalogGroup,
  type AiAnalogRating,
} from '../lib/site-api'

export interface AiSelectionPageProps {
  onNavigate: (to: string) => void
  onUnauthorized: () => void
  onAddToCart: (item: CartItem) => boolean | void
}

type StatusState =
  | { state: 'loading' }
  | { state: 'ready'; status: AiSelectionStatus }
  | { state: 'error'; message: string }

interface SelectedPhoto {
  name: string
  size: number
  mediaType: AiSelectionMediaType
  dataBase64: string
  previewUrl: string | null
}

const STAGES = [
  'Расшифровываем VIN и данные автомобиля…',
  'ИИ рассуждает, ищет OEM-номера и кроссы FAPI…',
  'Проверяем предложения поставщиков…',
] as const

const VIN_PATTERN = /^[A-HJ-NPR-Z0-9]{17}$/u
const DEFAULT_MODEL_LABEL = 'DeepSeek Flash 4.1'
const DEFAULT_PHOTO_MAX_BYTES = 8 * 1024 * 1024
const DEFAULT_MEDIA_TYPES: AiSelectionMediaType[] = ['image/jpeg', 'image/png', 'image/webp']
const DEFAULT_QUERY_LIMITS = { minLength: 2, maxLength: 300 }
const PHOTO_PRIVACY_HINT =
  'Сфотографируйте фрагмент СТС с VIN и характеристиками автомобиля. Не отправляйте лишние данные: ФИО, адрес и другие сведения можно закрыть или обрезать.'

function SparkleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 3.5l1.8 4.9 4.9 1.8-4.9 1.8L12 16.9l-1.8-4.9-4.9-1.8 4.9-1.8L12 3.5z" />
      <path d="M19 15.5l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8.8-2.1z" />
      <path d="M5 16.5l.6 1.6 1.6.6-1.6.6L5 21l-.6-1.7-1.6-.6 1.6-.6.6-1.6z" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M5 12.5l4.2 4.2L19 6.8" />
    </svg>
  )
}

function AlertIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 4.2l8.4 14.6H3.6L12 4.2z" />
      <path d="M12 9.6v4.2" />
      <circle cx="12" cy="16.4" r=".7" fill="currentColor" stroke="none" />
    </svg>
  )
}

function InfoIcon() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5" />
      <circle cx="12" cy="7.8" r=".8" fill="currentColor" stroke="none" />
    </svg>
  )
}

function ShieldIcon() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 3.5l7 2.6v5.4c0 4.2-2.8 7.4-7 9-4.2-1.6-7-4.8-7-9V6.1l7-2.6z" />
      <path d="M9 12l2.1 2.1 4-4.2" />
    </svg>
  )
}

function PhotoIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <rect x="3.5" y="5.5" width="17" height="13" rx="2.2" />
      <circle cx="9" cy="10.2" r="1.5" />
      <path d="M4.5 17l4.6-4.2 3.2 2.8 2.5-2.2 4.7 3.6" />
    </svg>
  )
}

function UploadIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 15.5V5.8" />
      <path d="M8 9.5l4-4 4 4" />
      <path d="M4.5 14.5v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3" />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M4.5 7h15" />
      <path d="M9.5 7V4.8h5V7" />
      <path d="M6.8 7l.9 12.2h8.6L17.2 7" />
      <path d="M10.2 10.8v5" />
      <path d="M13.8 10.8v5" />
    </svg>
  )
}

function CarIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M4 14.2l1.7-4.6A2.2 2.2 0 0 1 7.8 8.1h8.4a2.2 2.2 0 0 1 2.1 1.5l1.7 4.6" />
      <path d="M3.8 14.2h16.4v3.6a1 1 0 0 1-1 1h-1.4a1 1 0 0 1-1-1v-.6H7.2v.6a1 1 0 0 1-1 1H4.8a1 1 0 0 1-1-1v-3.6z" />
      <path d="M6.8 16.6h.01M17.2 16.6h.01" />
    </svg>
  )
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M5 12h14" />
      <path d="M13.5 6.8L18.8 12l-5.3 5.2" />
    </svg>
  )
}

function SearchOffIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="10.8" cy="10.8" r="6.3" />
      <path d="M15.5 15.5l4.6 4.6" />
      <path d="M8.3 10.8h5" />
    </svg>
  )
}

function pickIcon(kind: AiSelectionInputType): ReactNode {
  return kind === 'vin' ? <CarIcon /> : <PhotoIcon />
}

function confidenceShort(value: AiSelectionConfidence): string {
  return value === 'high' ? 'высокая' : value === 'medium' ? 'средняя' : 'низкая'
}

function confidenceLabel(value: AiSelectionConfidence): string {
  return value === 'high'
    ? 'Высокая уверенность ИИ'
    : value === 'medium'
      ? 'Средняя уверенность ИИ'
      : 'Требует проверки'
}

function kindLabel(kind: AiSelectionItem['kind']): string {
  return kind === 'oem' ? 'Оригинал (OEM)' : kind === 'aftermarket' ? 'Аналог' : 'Тип не указан'
}

function vehicleTitle(vehicle: AiSelectionVehicle): string {
  const parts = [vehicle.make, vehicle.model].filter((part): part is string => Boolean(part))
  return parts.length > 0 ? parts.join(' ') : 'Автомобиль не определён'
}

function vehicleHeading(vehicle: AiSelectionVehicle): string {
  const base = [vehicle.make, vehicle.model].filter((part): part is string => Boolean(part)).join(' ')
  if (!base) return 'Автомобиль не определён'
  return vehicle.year ? `${base}, ${vehicle.year}` : base
}

function offerAvailability(offer: AiSelectionOffer): { text: string; tone: 'in' | 'order' | 'unknown' } {
  if (offer.quantity > 0 && offer.deliveryDays <= 1) {
    return { text: `В наличии: ${offer.quantity} шт.`, tone: 'in' }
  }
  if (offer.quantity > 0) {
    return { text: `Под заказ · ${offer.deliveryDays} дн.`, tone: 'order' }
  }
  if (offer.deliveryDays > 0) {
    return { text: `Под заказ · ${offer.deliveryDays} дн.`, tone: 'order' }
  }
  return { text: 'Уточняйте наличие', tone: 'unknown' }
}

function mediaLabel(value: AiSelectionMediaType): string {
  return value === 'image/jpeg' ? 'JPEG' : value === 'image/png' ? 'PNG' : 'WebP'
}

function joinMediaNames(types: readonly AiSelectionMediaType[]): string {
  const names = types.map(mediaLabel)
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} или ${names[names.length - 1] ?? ''}`
}

function photoRuleMessage(status: AiSelectionStatus): string {
  const mb = status.photo.maxBytes / (1024 * 1024)
  const mbText = Number.isInteger(mb) ? String(mb) : mb.toFixed(1).replace('.', ',')
  return `Поддерживаются ${joinMediaNames(status.photo.mediaTypes)} до ${mbText} МБ`
}

function formatFileSize(bytes: number): string {
  try {
    if (bytes < 1024) return `${bytes} Б`
    if (bytes < 1024 * 1024) {
      return `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(bytes / 1024)} КБ`
    }
    return `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(bytes / (1024 * 1024))} МБ`
  } catch {
    return `${bytes} Б`
  }
}

function formatCheckedAt(value: string): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  try {
    return date.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return null
  }
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      reject(new Error('FileReader unavailable'))
      return
    }
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.onabort = () => reject(new Error('read aborted'))
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('unexpected result'))
    }
    reader.readAsDataURL(file)
  })
}

function createPreviewUrl(file: File): string | null {
  try {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') return URL.createObjectURL(file)
  } catch {
    // предпросмотр не критичен — покажем заглушку
  }
  return null
}

function revokePreviewUrl(url: string | null): void {
  if (!url) return
  try {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
  } catch {
    // ignore
  }
}

function prefersReducedMotion(): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function focusAndReveal(node: HTMLElement | null, block: ScrollLogicalPosition = 'start'): void {
  if (!node) return
  try {
    node.focus({ preventScroll: true })
  } catch {
    try {
      node.focus()
    } catch {
      // ignore
    }
  }
  if (typeof node.scrollIntoView === 'function') {
    try {
      node.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block })
    } catch {
      // ignore
    }
  }
}

/** Понятное сообщение об ошибке запуска ИИ-подбора (без технических кодов). */
export function describeAiSelectionError(error: unknown): string {
  if (error instanceof SiteApiError) {
    if (error.status === 429 || error.status === 503 || error.status === 504) {
      return 'ИИ-подбор временно недоступен или перегружен. Попробуйте ещё раз через минуту.'
    }
    if (error.status === 401) return 'Сессия истекла. Войдите в аккаунт ещё раз.'
    if (error.code === 'AI_PHOTO_INVALID') {
      return error.message || 'Фото не подошло. Загрузите JPEG, PNG или WebP до 8 МБ.'
    }
    if (error.code === 'AI_INVALID_RESPONSE' || error.status === 502) {
      return 'ИИ вернул неожиданный ответ. Попробуйте повторить подбор.'
    }
    if (error.status === 400) return error.message || 'Проверьте введённые данные и повторите.'
    if (error.status >= 500) {
      return 'Сервис ИИ-подбора временно недоступен. Попробуйте ещё раз через минуту.'
    }
    if (error.message) return error.message
  }
  if (error instanceof TypeError) {
    return 'Не удалось связаться с сервером. Проверьте интернет и повторите попытку.'
  }
  return 'Не удалось выполнить ИИ-подбор. Повторите попытку.'
}

function describeStatusError(error: unknown): string {
  if (error instanceof SiteApiError) {
    if (error.status === 429) return 'Слишком много запросов. Подождите минуту и повторите.'
    if (error.code === 'INVALID_RESPONSE') return error.message
    if (error.status >= 500 || error.status === 0) {
      return 'Сервис ИИ-подбора временно не отвечает. Повторите попытку позже.'
    }
    return error.message || 'Не удалось проверить доступность ИИ-подбора.'
  }
  return 'Нет связи с сервером. Проверьте интернет и повторите попытку.'
}

function validateVin(value: string): string | null {
  const normalized = value.replace(/\s+/gu, '').toUpperCase()
  if (normalized.length === 0) return 'Укажите VIN автомобиля.'
  if (normalized.length !== 17) return `VIN должен состоять из 17 символов — сейчас ${normalized.length}.`
  if (!VIN_PATTERN.test(normalized)) return 'В VIN допустимы латинские буквы и цифры, без I, O и Q.'
  return null
}

function validateQuery(value: string, limits: { minLength: number; maxLength: number }): string | null {
  const trimmed = value.trim()
  if (trimmed.length === 0) return 'Опишите, что нужно подобрать.'
  if (trimmed.length < limits.minLength) {
    return `Опишите, что нужно подобрать — минимум ${limits.minLength} ${limits.minLength === 1 ? 'символ' : 'символа'}.`
  }
  if (trimmed.length > limits.maxLength) {
    return `Слишком длинный запрос: сократите до ${limits.maxLength} символов.`
  }
  return null
}

function ItemOfferArea({
  item,
  added,
  onAdd,
  onNavigate,
}: {
  item: AiSelectionItem
  added: boolean
  onAdd: (cartItem: CartItem) => void
  onNavigate: (to: string) => void
}) {
  const best = item.bestOffer
  const stock = offerAvailability(best)
  const partHref = `/catalog/part/${encodeURIComponent(best.brand)}/${encodeURIComponent(best.article)}`

  function add(): void {
    onAdd(cartItemForOffer(best))
  }

  return (
    <>
      <div className="ai-item__deal">
        <div className="ai-item__price-block">
          <p className="ai-item__price">{formatSiteRub(best.retailPriceKopecks)}</p>
          <p className={`ai-item__stock ai-item__stock--${stock.tone}`}>
            <span className="ai-item__stock-dot" aria-hidden="true" />
            {stock.text}
          </p>
          {item.offers.length > 1 ? (
            <p className="ai-item__more">Ещё предложений: {item.offers.length - 1}</p>
          ) : null}
        </div>
        <div className="ai-item__buy">
          <button
            type="button"
            className="button button--primary ai-item__add"
            disabled={best.quantity < 1}
            onClick={add}
            aria-label={best.quantity < 1 ? 'Нет в наличии' : `Добавить ${best.brand} ${best.article} в корзину`}
          >
            {best.quantity < 1 ? 'Нет в наличии' : 'В корзину'}
          </button>
          {added ? (
            <span className="ai-item__added" role="status">
              <CheckIcon />
              Добавлено в корзину
            </span>
          ) : null}
        </div>
      </div>

      <div className="ai-item__footer">
        <SiteLink href={partHref} onNavigate={onNavigate} className="ai-item__link">
          Все предложения
          <ArrowIcon />
        </SiteLink>
      </div>
    </>
  )
}

function ResultItemCard({
  item,
  added,
  onAddToCart,
  onNavigate,
}: {
  item: AiSelectionItem
  added: boolean
  onAddToCart: (item: CartItem) => boolean | void
  onNavigate: (to: string) => void
}) {
  const [imageFailed, setImageFailed] = useState(false)
  const titleId = useId()
  const best = item.bestOffer
  const showPhoto = Boolean(item.photo) && !imageFailed

  return (
    <li className="ai-items__cell">
      <article className="ai-item" aria-labelledby={titleId}>
        <div className={`ai-item__media ${showPhoto ? '' : 'ai-item__media--empty'}`}>
          {showPhoto && item.photo ? (
            <img
              src={sitePhotoUrl(item.photo.sha256)}
              alt={`Фото ${best.brand} ${best.article}`}
              loading="lazy"
              width={320}
              height={190}
              onError={() => setImageFailed(true)}
            />
          ) : (
            <div className="ai-item__no-photo">
              <PhotoIcon />
              <span>Фото по запросу</span>
              {item.yandexUrl ? (
                <a className="ai-item__yandex" href={item.yandexUrl} target="_blank" rel="noopener noreferrer">
                  Найти фото в Яндексе
                </a>
              ) : null}
            </div>
          )}
        </div>

        <div className="ai-item__body">
          <div className="ai-item__badges">
            <span className={`ai-badge ai-badge--${item.kind}`}>{kindLabel(item.kind)}</span>
            <span className={`ai-badge ai-badge--conf-${item.confidence}`}>
              Уверенность ИИ: {confidenceShort(item.confidence)}
            </span>
          </div>

          <h3 className="ai-item__name" id={titleId}>{item.name}</h3>
          <p className="ai-item__ids">
            <span className="ai-item__brand">{best.brand}</span>
            <span className="ai-item__article">{best.article}</span>
          </p>

          <p className="ai-item__reason">
            <strong>Почему подходит:</strong>{' '}
            {item.reason || 'ИИ не пояснил выбор — сверьте применимость по VIN или номеру у менеджера.'}
          </p>

          <ItemOfferArea item={item} added={added} onAdd={onAddToCart} onNavigate={onNavigate} />
        </div>
      </article>
    </li>
  )
}

function VehicleSummary({ vehicle }: { vehicle: AiSelectionVehicle }) {
  const identified = Boolean(vehicle.make || vehicle.model)
  const specs: Array<{ label: string; value: string }> = [
    { label: 'Марка', value: vehicle.make ?? '—' },
    { label: 'Модель', value: vehicle.model ?? '—' },
    { label: 'Год', value: vehicle.year ? String(vehicle.year) : '—' },
    { label: 'Двигатель', value: vehicle.engine ?? '—' },
    { label: 'Кузов', value: vehicle.bodyType ?? '—' },
    { label: 'VIN', value: vehicle.vinMasked ?? 'VIN скрыт' },
  ]

  return (
    <div className="ai-vehicle">
      <div className="ai-vehicle__head">
        <div className="ai-vehicle__icon" aria-hidden="true"><CarIcon /></div>
        <div className="ai-vehicle__titles">
          <p className="ai-vehicle__caption">Распознанный автомобиль</p>
          <h3 className="ai-vehicle__title">{vehicleHeading(vehicle)}</h3>
        </div>
        <span className={`ai-badge ai-badge--conf-${vehicle.confidence} ai-vehicle__confidence`}>
          {confidenceLabel(vehicle.confidence)}
        </span>
      </div>

      {!identified ? (
        <p className="ai-vehicle__unidentified">
          ИИ не смог уверенно определить марку и модель. Проверьте VIN или загрузите более чёткое фото СТС и попробуйте снова.
        </p>
      ) : null}

      <dl className="ai-vehicle__specs">
        {specs.map((spec) => (
          <div className="ai-vehicle__spec" key={spec.label}>
            <dt>{spec.label}</dt>
            <dd>{spec.value}</dd>
          </div>
        ))}
      </dl>

      {vehicle.notes.length > 0 ? (
        <ul className="ai-vehicle__notes" aria-label="Примечания ИИ к автомобилю">
          {vehicle.notes.map((note, index) => (
            <li key={`${index}:${note}`}>{note}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

const RESEARCH_TOOL_LABELS: Record<string, string> = {
  decode_vin: 'VIN-декодер',
  web_search: 'Поиск в интернете',
  web_fetch: 'Чтение страниц',
  fapi_get_crosses: 'FAPI-кроссы',
  check_offers: 'Проверка предложений',
}
const RESEARCH_MAX_SOURCES = 8
const RESEARCH_TITLE_MAX_LENGTH = 200

function formatResearchNumber(value: number): string {
  try {
    return new Intl.NumberFormat('ru-RU').format(value)
  } catch {
    return String(value)
  }
}

function researchHostname(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

function cleanResearchTitle(title: unknown, url: string): string {
  const text = typeof title === 'string' ? title.replace(/\s+/gu, ' ').trim() : ''
  if (text.length > 0) return text.slice(0, RESEARCH_TITLE_MAX_LENGTH)
  return researchHostname(url) || 'Источник'
}

/**
 * Компактная сводка «как проверялся подбор». Рисуем только реально использованные
 * инструменты и валидные http(s)-источники; сырой chain-of-thought сюда не попадает.
 * Пустой toolsUsed или отсутствие research → блок не выводится.
 */
function ResearchSummary({ research }: { research: AiResearchTrace }) {
  const tools: string[] = []
  for (const tool of research.toolsUsed) {
    const label = RESEARCH_TOOL_LABELS[tool]
    if (label && !tools.includes(label)) tools.push(label)
  }
  const sources: Array<{ title: string; url: string }> = []
  const seen = new Set<string>()
  for (const source of research.sources) {
    if (sources.length >= RESEARCH_MAX_SOURCES) break
    const url = normalizeResearchUrl(source.url)
    if (!url || seen.has(url)) continue
    seen.add(url)
    sources.push({ title: cleanResearchTitle(source.title, url), url })
  }
  if (tools.length === 0) return null

  return (
    <section className="ai-research" aria-labelledby="ai-research-title">
      <div className="ai-research__head">
        <h3 className="ai-research__title" id="ai-research-title">
          Как проверялся подбор
        </h3>
        <p className="ai-research__meta">
          Рассуждения включены · шагов: {formatResearchNumber(research.steps)} · инструментов:{' '}
          {formatResearchNumber(research.toolCalls)}
        </p>
      </div>
      <ul className="ai-research__tools" aria-label="Использованные инструменты">
        {tools.map((label) => (
          <li className="ai-research__tool" key={label}>
            {label}
          </li>
        ))}
      </ul>
      {sources.length > 0 ? (
        <div className="ai-research__sources-block">
          <h4 className="ai-research__sources-title">Источники</h4>
          <ul className="ai-research__sources" aria-label="Источники">
            {sources.map((source) => {
              const host = researchHostname(source.url)
              return (
                <li className="ai-research__source-item" key={source.url}>
                  <a
                    className="ai-research__source"
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span className="ai-research__source-title">{source.title}</span>
                    {host && host !== source.title ? (
                      <span className="ai-research__source-host">{host}</span>
                    ) : null}
                  </a>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

const ANALOG_RATING_LABELS: Record<AiAnalogRating['level'], { label: string; tone: 'success' | 'warning' }> = {
  manufacturer: { label: 'Подтверждено производителем', tone: 'success' },
  suitable: { label: 'Подойдут', tone: 'success' },
  consultation: { label: 'Только с консультацией специалиста', tone: 'warning' },
}
const ANALOGS_PREVIEW_LIMIT = 5
const ANALOG_RATING_UNKNOWN_LABEL = 'Рейтинг недоступен'
const ANALOG_RATING_UNKNOWN_DETAIL = 'Рейтинг недоступен: FAPI не вернул оценку взаимозаменяемости.'
const ANALOGS_EMPTY_TEXT = 'Аналоги не найдены: FAPI не вернул аналогов для этого оригинального номера.'
const ANALOGS_UNAVAILABLE_FALLBACK =
  'Не удалось проверить аналоги в FAPI. Проверьте номер в проценке или повторите позже.'
const ANALOGS_NOTE = 'FAPI отдаёт номера и названия; цены и наличие не проверены — откройте поиск предложений.'
const ITEM_NO_OFFERS_TEXT =
  'Оригинальный номер найден. Предложений поставщиков по нему сейчас нет — проверьте в поиске или у менеджера.'
const ITEM_REASON_FALLBACK = 'ИИ не пояснил выбор — сверьте применимость по VIN или номеру у менеджера.'

function catalogSearchHref(brand: string, article: string): string {
  return `/catalog/search?article=${encodeURIComponent(article)}&brand=${encodeURIComponent(brand)}`
}

function analogRatingMeta(rating: AiAnalogRating | null): {
  label: string
  tone: 'success' | 'warning' | 'neutral'
  detail: string
} {
  if (!rating) {
    return { label: ANALOG_RATING_UNKNOWN_LABEL, tone: 'neutral', detail: ANALOG_RATING_UNKNOWN_DETAIL }
  }
  const meta = ANALOG_RATING_LABELS[rating.level] ?? {
    label: ANALOG_RATING_UNKNOWN_LABEL,
    tone: 'neutral' as const,
  }
  const counts = `Подтверждают: ${rating.positive} · Возражают: ${rating.negative}`
  return { label: meta.label, tone: meta.tone, detail: `${meta.label}. ${counts}` }
}

function AnalogRatingBadge({ rating }: { rating: AiAnalogRating | null }) {
  const meta = analogRatingMeta(rating)
  return (
    <span
      className={`ai-analog__rating ai-analog__rating--${meta.tone}`}
      title={meta.detail}
      aria-label={meta.detail}
    >
      {meta.label}
    </span>
  )
}

/**
 * Аналоги оригинала из FAPI: только номера/названия/рейтинг и ссылка на поиск
 * предложений. Цен, наличия и корзины у аналогов нет — их не проверял поставщик.
 */
function AnalogList({ group, onNavigate }: { group: AiAnalogGroup; onNavigate: (to: string) => void }) {
  const [expanded, setExpanded] = useState(false)
  const listId = useId()
  const analogs = group.analogs
  const visible = expanded ? analogs : analogs.slice(0, ANALOGS_PREVIEW_LIMIT)
  const hiddenCount = Math.max(0, analogs.length - ANALOGS_PREVIEW_LIMIT)
  const isTruncated = group.analogsTruncated || group.analogsTotal > analogs.length
  const warningText =
    group.warning && group.warning.trim().length > 0
      ? group.warning
      : group.analogsStatus === 'ready'
        ? null
        : ANALOGS_UNAVAILABLE_FALLBACK

  return (
    <section className="ai-analogs" aria-label="Аналоги оригинала">
      <div className="ai-analogs__head">
        <h4 className="ai-analogs__title">Аналоги оригинала (FAPI)</h4>
        {group.analogsStatus === 'ready' && analogs.length > 0 ? (
          <p className="ai-analogs__count">
            Найдено аналогов: {formatResearchNumber(group.analogsTotal)}
          </p>
        ) : null}
      </div>

      {warningText ? (
        <p className="ai-analogs__warning" role="status">
          {warningText}
        </p>
      ) : null}

      {group.analogsStatus === 'ready' && analogs.length === 0 ? (
        <p className="ai-analogs__empty">{ANALOGS_EMPTY_TEXT}</p>
      ) : null}

      {analogs.length > 0 ? (
        <>
          <ul className="ai-analogs__list" id={listId} aria-label="Аналоги FAPI">
            {visible.map((analog, index) => (
              <li className="ai-analog" key={`${analog.brand}:${analog.article}:${index}`}>
                <div className="ai-analog__head">
                  <p className="ai-analog__ids">
                    <span className="ai-analog__brand">{analog.brand}</span>
                    <span className="ai-analog__article">{analog.article}</span>
                  </p>
                  <AnalogRatingBadge rating={analog.rating} />
                </div>
                {analog.name ? <p className="ai-analog__name">{analog.name}</p> : null}
                <SiteLink
                  href={catalogSearchHref(analog.brand, analog.article)}
                  onNavigate={onNavigate}
                  className="ai-analog__link"
                  ariaLabel={`Найти предложения: ${analog.brand} ${analog.article}`}
                >
                  Найти предложения
                  <ArrowIcon />
                </SiteLink>
              </li>
            ))}
          </ul>
          <p className="ai-analogs__note">{ANALOGS_NOTE}</p>
          {hiddenCount > 0 ? (
            <button
              type="button"
              className="ai-analogs__toggle"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? 'Свернуть' : `Показать ещё ${formatResearchNumber(hiddenCount)}`}
            </button>
          ) : null}
          {isTruncated && (expanded || hiddenCount === 0) ? (
            <p className="ai-analogs__truncated">
              Показано {formatResearchNumber(visible.length)} из {formatResearchNumber(group.analogsTotal)} аналогов FAPI
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  )
}

function AiAnalogGroupCard({
  group,
  item,
  added,
  onAdd,
  onNavigate,
}: {
  group: AiAnalogGroup
  item: AiSelectionItem | null
  added: boolean
  onAdd: (cartItem: CartItem) => void
  onNavigate: (to: string) => void
}) {
  const [imageFailed, setImageFailed] = useState(false)
  const titleId = useId()
  const showPhoto = Boolean(item?.photo) && !imageFailed
  const name = group.name?.trim() || item?.name || group.article
  const reason = group.reason.trim() || item?.reason.trim() || ITEM_REASON_FALLBACK

  return (
    <li className="ai-items__cell">
      <article className="ai-item ai-item--group" aria-labelledby={titleId}>
        <div className={`ai-item__media ${showPhoto ? '' : 'ai-item__media--empty'}`}>
          {showPhoto && item?.photo ? (
            <img
              src={sitePhotoUrl(item.photo.sha256)}
              alt={`Фото ${item.bestOffer.brand} ${item.bestOffer.article}`}
              loading="lazy"
              width={320}
              height={190}
              onError={() => setImageFailed(true)}
            />
          ) : (
            <div className="ai-item__no-photo">
              <PhotoIcon />
              <span>Фото по запросу</span>
              {item?.yandexUrl ? (
                <a className="ai-item__yandex" href={item.yandexUrl} target="_blank" rel="noopener noreferrer">
                  Найти фото в Яндексе
                </a>
              ) : null}
            </div>
          )}
        </div>

        <div className="ai-item__body">
          <div className="ai-item__badges">
            <span className="ai-badge ai-badge--oem">Оригинал (OEM)</span>
            <span className={`ai-badge ai-badge--conf-${group.confidence}`}>
              Уверенность ИИ: {confidenceShort(group.confidence)}
            </span>
          </div>

          <h3 className="ai-item__name" id={titleId}>{name}</h3>
          <p className="ai-item__ids">
            <span className="ai-item__brand">{group.brand}</span>
            <span className="ai-item__article">{group.article}</span>
          </p>
          <p className="ai-item__reason">
            <strong>Почему подходит:</strong> {reason}
          </p>

          {item ? (
            <ItemOfferArea item={item} added={added} onAdd={onAdd} onNavigate={onNavigate} />
          ) : (
            <div className="ai-item__no-offers">
              <p className="ai-item__no-offers-text">{ITEM_NO_OFFERS_TEXT}</p>
              <SiteLink
                href={catalogSearchHref(group.brand, group.article)}
                onNavigate={onNavigate}
                className="button button--secondary ai-btn-44"
              >
                Найти предложения
              </SiteLink>
            </div>
          )}

          <AnalogList group={group} onNavigate={onNavigate} />
        </div>
      </article>
    </li>
  )
}

function AiResultView({
  result,
  addedIds,
  onAddToCart,
  onItemAdded,
  onNavigate,
  onEditQuery,
  resultRef,
}: {
  result: AiSelectionResult
  addedIds: Record<string, boolean>
  onAddToCart: (item: CartItem) => boolean | void
  onItemAdded: (id: string) => void
  onNavigate: (to: string) => void
  onEditQuery: () => void
  resultRef: React.RefObject<HTMLElement | null>
}) {
  const vehicle = result.vehicle
  const hasIdentity = Boolean(vehicle.make || vehicle.model)
  const checkedAt = formatCheckedAt(result.fetchedAt)
  const items = result.items
  const groups = result.analogGroups ?? []
  const hasGroups = groups.length > 0
  const hasAny = hasGroups || items.length > 0
  const itemById = new Map(items.map((item) => [item.id, item]))
  const positionCount = hasGroups ? groups.length : items.length

  return (
    <section className="ai-result" aria-labelledby="ai-result-title" tabIndex={-1} ref={resultRef}>
      <div className="ai-result__head">
        <div>
          <p className="eyebrow"><span className="eyebrow__dot" aria-hidden="true" />Результат ИИ-подбора</p>
          <h2 className="ai-result__title" id="ai-result-title">
            {hasIdentity ? `Варианты для ${vehicleTitle(vehicle)}` : 'Варианты деталей'}
          </h2>
        </div>
        <p className="ai-result__count">
          Найдено позиций: <strong>{positionCount}</strong>
        </p>
      </div>

      <VehicleSummary vehicle={vehicle} />

      {result.warnings.length > 0 ? (
        <div className="ai-warnings" role="status" aria-live="polite">
          <p className="ai-warnings__title">
            <AlertIcon />
            Обратите внимание
          </p>
          <ul className="ai-warnings__list">
            {result.warnings.map((warning, index) => (
              <li key={`${index}:${warning}`}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {result.research ? <ResearchSummary research={result.research} /> : null}

      {!hasAny ? (
        <div className="ai-empty" role="status">
          <div className="ai-empty__icon" aria-hidden="true"><SearchOffIcon /></div>
          <h3 className="ai-empty__title">ИИ не нашёл позиции с подтверждённой ценой и наличием</h3>
          <p className="ai-empty__text">
            Мы не показываем предположительные детали и цены. Попробуйте:
          </p>
          <ul className="ai-empty__tips">
            <li>уточнить запрос — например, указать название детали или двигатель;</li>
            <li>проверить VIN или загрузить более чёткое фото СТС;</li>
            <li>повторить подбор позже — предложения поставщиков обновляются.</li>
          </ul>
          <div className="ai-empty__actions">
            <button type="button" className="button button--primary ai-btn-44" onClick={onEditQuery}>
              Изменить запрос
            </button>
            <SiteLink href="/catalog" onNavigate={onNavigate} className="button button--secondary ai-btn-44">
              Поиск по артикулу
            </SiteLink>
          </div>
        </div>
      ) : hasGroups ? (
        <ul className="ai-items" aria-label="Подобранные запчасти">
          {groups.map((group, index) => {
            const matched = group.itemId !== null ? (itemById.get(group.itemId) ?? null) : null
            return (
              <AiAnalogGroupCard
                key={`${result.requestId || result.fetchedAt || 'result'}:${group.id}:${index}`}
                group={group}
                item={matched}
                added={matched ? addedIds[matched.id] === true : false}
                onAdd={(cartItem) => {
                  if (onAddToCart(cartItem) === false) return
                  if (matched) onItemAdded(matched.id)
                }}
                onNavigate={onNavigate}
              />
            )
          })}
        </ul>
      ) : (
        <ul className="ai-items" aria-label="Подобранные запчасти">
          {items.map((item, index) => (
            <ResultItemCard
              key={`${result.requestId || result.fetchedAt || 'result'}:${item.id}:${index}`}
              item={item}
              added={addedIds[item.id] === true}
              onAddToCart={(cartItem) => {
                if (onAddToCart(cartItem) === false) return
                onItemAdded(item.id)
              }}
              onNavigate={onNavigate}
            />
          ))}
        </ul>
      )}

      <div className="ai-disclaimer" role="note">
        <span className="ai-disclaimer__icon" aria-hidden="true"><InfoIcon /></span>
        <div>
          <p>
            ИИ подбирает предварительно: перед покупкой сверьте применимость детали по VIN или номеру у менеджера.
            Цены, наличие и сроки — из предложений поставщиков на момент проверки
            {checkedAt ? ` (${checkedAt})` : ''}.
          </p>
          <p className="ai-disclaimer__model">
            Модель: {result.modelLabel}. Ответ ИИ может содержать ошибки.
          </p>
        </div>
      </div>
    </section>
  )
}

export function AiSelectionPage({ onNavigate, onUnauthorized, onAddToCart }: AiSelectionPageProps) {
  const [statusState, setStatusState] = useState<StatusState>({ state: 'loading' })
  const [statusReload, setStatusReload] = useState(0)

  const [mode, setMode] = useState<AiSelectionInputType>('vin')
  const [vin, setVin] = useState('')
  const [query, setQuery] = useState('')
  const [photo, setPhoto] = useState<SelectedPhoto | null>(null)
  const [photoReading, setPhotoReading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [consent, setConsent] = useState(false)

  const [vinError, setVinError] = useState<string | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [queryError, setQueryError] = useState<string | null>(null)
  const [consentError, setConsentError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const [submitting, setSubmitting] = useState(false)
  const [stage, setStage] = useState(0)
  const [result, setResult] = useState<AiSelectionResult | null>(null)
  const [addedIds, setAddedIds] = useState<Record<string, boolean>>({})

  const submittingRef = useRef(false)
  const uploadSeqRef = useRef(0)
  const previewUrlRef = useRef<string | null>(null)
  const onUnauthorizedRef = useRef(onUnauthorized)
  onUnauthorizedRef.current = onUnauthorized

  const vinRef = useRef<HTMLInputElement>(null)
  const queryRef = useRef<HTMLTextAreaElement>(null)
  const consentRef = useRef<HTMLInputElement>(null)
  const photoInputRef = useRef<HTMLInputElement>(null)
  const photoButtonRef = useRef<HTMLButtonElement>(null)
  const photoErrorRef = useRef<HTMLParagraphElement>(null)
  const resultRef = useRef<HTMLElement>(null)
  const submitErrorRef = useRef<HTMLDivElement>(null)
  const photoFocusRef = useRef<'selected' | 'removed' | null>(null)
  const requestAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    let active = true
    setStatusState({ state: 'loading' })
    getAiSelectionStatus()
      .then((status) => {
        if (active) setStatusState({ state: 'ready', status })
      })
      .catch((error: unknown) => {
        if (!active) return
        if (isUnauthorized(error)) {
          onUnauthorizedRef.current()
          return
        }
        setStatusState({ state: 'error', message: describeStatusError(error) })
      })
    return () => { active = false }
  }, [statusReload])

  useEffect(() => {
    if (!submitting) {
      setStage(0)
      return
    }
    const first = window.setTimeout(() => setStage(1), 1100)
    const second = window.setTimeout(() => setStage(2), 2800)
    return () => {
      window.clearTimeout(first)
      window.clearTimeout(second)
    }
  }, [submitting])

  useEffect(() => () => {
    uploadSeqRef.current += 1
    requestAbortRef.current?.abort()
    requestAbortRef.current = null
    revokePreviewUrl(previewUrlRef.current)
    previewUrlRef.current = null
  }, [])

  useEffect(() => {
    if (result) focusAndReveal(resultRef.current, 'start')
  }, [result])

  useEffect(() => {
    if (submitError) focusAndReveal(submitErrorRef.current, 'center')
  }, [submitError])

  useEffect(() => {
    if (photoError) focusAndReveal(photoErrorRef.current, 'center')
  }, [photoError])

  // После выбора/удаления файла кнопка, с которой начинали, исчезает из DOM —
  // возвращаем фокус на актуальную кнопку работы с фото, чтобы он не потерялся на body.
  useEffect(() => {
    const intent = photoFocusRef.current
    if (!intent) return
    if (intent === 'selected' ? photo !== null : photo === null) {
      photoFocusRef.current = null
      photoButtonRef.current?.focus()
    }
  }, [photo])

  const activeStatus = statusState.state === 'ready' ? statusState.status : null
  const modes: AiSelectionInputType[] =
    activeStatus && activeStatus.inputModes.length > 0 ? activeStatus.inputModes : ['vin', 'photo']
  const activeMode: AiSelectionInputType = modes.includes(mode) ? mode : (modes[0] ?? 'vin')
  const limits = activeStatus?.query ?? DEFAULT_QUERY_LIMITS
  const modelLabel = activeStatus?.modelLabel ?? DEFAULT_MODEL_LABEL
  const queryLength = query.trim().length
  const overLimit = queryLength > limits.maxLength
  const photoRule = activeStatus ? photoRuleMessage(activeStatus) : 'Поддерживаются JPEG, PNG или WebP до 8 МБ'
  const photoAccept = (activeStatus?.photo.mediaTypes ?? DEFAULT_MEDIA_TYPES).join(',')

  function clearSubmitError(): void {
    if (submitError) setSubmitError(null)
  }

  function switchMode(next: AiSelectionInputType): void {
    if (next === activeMode || submittingRef.current) return
    setMode(next)
    setVinError(null)
    setPhotoError(null)
    setQueryError(null)
    setConsentError(null)
    clearSubmitError()
    setDragging(false)
  }

  function selectPhoto(next: SelectedPhoto | null): void {
    if (previewUrlRef.current !== (next?.previewUrl ?? null)) {
      revokePreviewUrl(previewUrlRef.current)
      previewUrlRef.current = next?.previewUrl ?? null
    }
    setPhoto(next)
  }

  function removePhoto(): void {
    if (submittingRef.current) return
    uploadSeqRef.current += 1
    photoFocusRef.current = 'removed'
    setPhotoReading(false)
    setDragging(false)
    selectPhoto(null)
    setPhotoError(null)
  }

  function openFilePicker(): void {
    if (submittingRef.current || photoReading) return
    photoFocusRef.current = 'selected'
    photoInputRef.current?.click()
  }

  async function handleFile(file: File | null | undefined): Promise<void> {
    if (submittingRef.current) return
    const status = activeStatus
    if (!status || !status.available) return
    const ruleMessage = photoRuleMessage(status)
    if (!file || file.size === 0) {
      setPhotoError(ruleMessage)
      return
    }
    const allowed = status.photo.mediaTypes.includes(file.type as AiSelectionMediaType)
    if (!allowed || file.size > status.photo.maxBytes) {
      setPhotoError(ruleMessage)
      return
    }
    const mediaType = file.type as AiSelectionMediaType
    const seq = ++uploadSeqRef.current
    setPhotoError(null)
    clearSubmitError()
    setPhotoReading(true)
    const previewUrl = createPreviewUrl(file)
    try {
      const dataUrl = await readAsDataUrl(file)
      if (seq !== uploadSeqRef.current) {
        revokePreviewUrl(previewUrl)
        return
      }
      const comma = dataUrl.indexOf(',')
      const dataBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : ''
      if (!dataBase64) throw new Error('empty photo payload')
      selectPhoto({
        name: file.name || 'Фото СТС',
        size: file.size,
        mediaType,
        dataBase64,
        previewUrl,
      })
      setDragging(false)
    } catch {
      revokePreviewUrl(previewUrl)
      if (seq === uploadSeqRef.current) {
        setPhotoError('Не удалось прочитать фото. Выберите файл ещё раз.')
      }
    } finally {
      if (seq === uploadSeqRef.current) setPhotoReading(false)
    }
  }

  function handlePhotoInput(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0] ?? null
    event.target.value = ''
    void handleFile(file)
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault()
    if (submittingRef.current || photoReading) return
    if (!dragging) setDragging(true)
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>): void {
    const related = event.relatedTarget
    if (related instanceof Node && event.currentTarget.contains(related)) return
    setDragging(false)
  }

  function handleDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault()
    setDragging(false)
    photoFocusRef.current = null
    if (submittingRef.current || photoReading) return
    const file = event.dataTransfer?.files?.[0] ?? null
    void handleFile(file)
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (submittingRef.current) return
    const status = activeStatus
    if (!status || !status.available) return
    if (photoReading) return

    const nextVinError = activeMode === 'vin' ? validateVin(vin) : null
    const nextPhotoError =
      activeMode === 'photo' ? (photo ? null : 'Добавьте фото СТС — JPEG, PNG или WebP.') : null
    const nextQueryError = validateQuery(query, status.query)
    const nextConsentError = consent ? null : 'Нужно согласие на ИИ-обработку данных'

    setVinError(nextVinError)
    if (activeMode === 'photo') setPhotoError(nextPhotoError)
    else setPhotoError(null)
    setQueryError(nextQueryError)
    setConsentError(nextConsentError)
    setSubmitError(null)

    if (nextVinError) {
      vinRef.current?.focus()
      return
    }
    if (nextPhotoError) {
      photoButtonRef.current?.focus()
      return
    }
    if (nextQueryError) {
      queryRef.current?.focus()
      return
    }
    if (nextConsentError) {
      consentRef.current?.focus()
      return
    }

    const trimmedQuery = query.trim()
    let payload: AiSelectionInput
    if (activeMode === 'vin') {
      payload = {
        inputType: 'vin',
        vin: vin.replace(/\s+/gu, '').toUpperCase(),
        query: trimmedQuery,
        consent: true,
      }
    } else {
      if (!photo) return
      payload = {
        inputType: 'photo',
        image: { mediaType: photo.mediaType, dataBase64: photo.dataBase64 },
        query: trimmedQuery,
        consent: true,
      }
    }

    submittingRef.current = true
    const controller = new AbortController()
    requestAbortRef.current = controller
    setSubmitting(true)
    setStage(0)
    setSubmitError(null)
    setResult(null)
    setAddedIds({})

    runAiSelection(payload, { signal: controller.signal })
      .then((value) => {
        if (controller.signal.aborted) return
        setResult(value)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (isUnauthorized(error)) {
          onUnauthorizedRef.current()
          return
        }
        const message = describeAiSelectionError(error)
        if (error instanceof SiteApiError && error.code === 'AI_PHOTO_INVALID') {
          setPhotoError(message)
        } else {
          setSubmitError(message)
        }
      })
      .finally(() => {
        if (controller.signal.aborted) return
        if (requestAbortRef.current === controller) requestAbortRef.current = null
        submittingRef.current = false
        setSubmitting(false)
        // Согласие отдельное перед каждым запросом: после ответа ИИ его нужно отметить заново.
        setConsent(false)
      })
  }

  function editQuery(): void {
    focusAndReveal(queryRef.current, 'center')
  }

  const currentStage = STAGES[stage] ?? STAGES[0]

  return (
    <section className="ai-page" aria-labelledby="ai-title">
      <nav className="breadcrumbs" aria-label="Хлебные крошки">
        <SiteLink href="/" onNavigate={onNavigate}>Главная</SiteLink>
        <span aria-hidden="true">/</span>
        <span>ИИ-подбор</span>
      </nav>

      <div className="ai-hero">
        <div className="ai-hero__intro">
          <p className="eyebrow ai-eyebrow">
            <span className="eyebrow__dot" aria-hidden="true" />
            AutoPartsDemo AI
          </p>
          <h1 className="ai-hero__title" id="ai-title">
            Подберём запчасти <span className="ai-hero__accent">по автомобилю</span>
          </h1>
          <p className="ai-hero__lead">
            Опишите, что нужно. DeepSeek Flash 4.1 определит автомобиль по VIN или фото СТС и предложит
            запчасти; цены и наличие подтвердим у поставщиков.
          </p>
          <p className="ai-model-badge">
            <span className="ai-model-badge__icon" aria-hidden="true"><SparkleIcon /></span>
            <span>Модель ИИ: <strong>{modelLabel}</strong></span>
          </p>
          <ul className="ai-hero__points">
            <li>
              <span className="ai-hero__point-icon" aria-hidden="true"><CheckIcon /></span>
              Два способа: VIN автомобиля или фото СТС
            </li>
            <li>
              <span className="ai-hero__point-icon" aria-hidden="true"><CheckIcon /></span>
              Цены и наличие — из предложений поставщиков, без выдуманных деталей
            </li>
            <li>
              <span className="ai-hero__point-icon" aria-hidden="true"><CheckIcon /></span>
              Подбор предварительный: применимость сверите с менеджером
            </li>
          </ul>
        </div>

        <div className="ai-hero__panel">
          {statusState.state === 'loading' ? (
            <div className="ai-card ai-card--status" role="status" aria-live="polite" aria-busy="true">
              <div className="ai-card__head">
                <div className="ai-card__avatar" aria-hidden="true"><span className="spinner" /></div>
                <div>
                  <h2 className="ai-card__title">Проверяем доступность ИИ-подбора…</h2>
                  <p className="ai-card__note">Уточняем у сервера, готов ли DeepSeek Flash 4.1 принять запрос.</p>
                </div>
              </div>
              <div className="ai-skeleton" aria-hidden="true">
                <span className="ai-skeleton__line ai-skeleton__line--wide" />
                <span className="ai-skeleton__line" />
                <span className="ai-skeleton__line ai-skeleton__line--tall" />
                <span className="ai-skeleton__line ai-skeleton__line--button" />
              </div>
            </div>
          ) : null}

          {statusState.state === 'error' ? (
            <div className="ai-card ai-card--error" role="alert">
              <div className="ai-card__head">
                <div className="ai-card__avatar ai-card__avatar--danger" aria-hidden="true"><AlertIcon /></div>
                <div>
                  <h2 className="ai-card__title">Не удалось проверить доступность ИИ-подбора</h2>
                  <p className="ai-card__note">{statusState.message}</p>
                </div>
              </div>
              <div className="ai-status-actions">
                <button
                  type="button"
                  className="button button--primary ai-btn-44"
                  onClick={() => setStatusReload((value) => value + 1)}
                >
                  Повторить
                </button>
                <SiteLink href="/catalog" onNavigate={onNavigate} className="button button--secondary ai-btn-44">
                  Перейти в каталог
                </SiteLink>
              </div>
            </div>
          ) : null}

          {statusState.state === 'ready' && !statusState.status.available ? (
            <div className="ai-card ai-card--unavailable">
              <div className="ai-card__head">
                <div className="ai-card__avatar ai-card__avatar--muted" aria-hidden="true"><AlertIcon /></div>
                <div>
                  <p className="ai-card__eyebrow">AutoParts Demo AI</p>
                  <h2 className="ai-card__title">ИИ-подбор временно недоступен</h2>
                </div>
              </div>
              <p className="ai-unavailable__text">
                Сервис {statusState.status.modelLabel} сейчас не подключён или временно недоступен. Мы не показываем
                предположительные детали и цены — попробуйте ИИ-подбор позже.
              </p>
              <div className="ai-unavailable__manual">
                <p className="ai-unavailable__manual-title">
                  Пока можно найти запчасть по артикулу или названию в каталоге — или оставить заявку менеджеру на главной.
                </p>
                <div className="ai-status-actions">
                  <SiteLink href="/catalog" onNavigate={onNavigate} className="button button--primary ai-btn-44">
                    Найти по артикулу в каталоге
                  </SiteLink>
                  <SiteLink href="/" onNavigate={onNavigate} className="button button--secondary ai-btn-44">
                    На главную
                  </SiteLink>
                </div>
              </div>
              <p className="ai-card__footnote">Ручной каталог и заявка менеджеру продолжают работать как обычно.</p>
            </div>
          ) : null}

          {statusState.state === 'ready' && statusState.status.available ? (
            <section className="ai-card" aria-labelledby="ai-form-title">
              <div className="ai-card__head">
                <div className="ai-card__avatar" aria-hidden="true"><SparkleIcon /></div>
                <div>
                  <h2 className="ai-card__title" id="ai-form-title">Расскажите, что подобрать</h2>
                  <p className="ai-card__note">
                    Достаточно VIN или фото свидетельства о регистрации (СТС) и короткого описания детали.
                  </p>
                </div>
              </div>

              <form className="ai-form" onSubmit={handleSubmit} noValidate aria-busy={submitting}>
                <fieldset className="ai-modes" disabled={submitting}>
                  <legend className="ai-visually-hidden">Способ указания автомобиля</legend>
                  {modes.map((item) => (
                    <label key={item} className={`ai-mode ${activeMode === item ? 'is-active' : ''}`}>
                      <input
                        type="radio"
                        name="ai-input-mode"
                        value={item}
                        className="ai-mode__input"
                        checked={activeMode === item}
                        onChange={() => switchMode(item)}
                        disabled={submitting}
                      />
                      <span className="ai-mode__icon" aria-hidden="true">{pickIcon(item)}</span>
                      <span>{item === 'vin' ? 'По VIN' : 'Фото СТС'}</span>
                    </label>
                  ))}
                </fieldset>

                {activeMode === 'vin' ? (
                  <div key="vin-field" className="ai-field">
                    <label className="ai-label" htmlFor="ai-vin">
                      VIN автомобиля <span className="ai-required" aria-hidden="true">*</span>
                    </label>
                    <input
                      ref={vinRef}
                      id="ai-vin"
                      name="vin"
                      className="ai-input ai-input--vin"
                      value={vin}
                      onChange={(event) => {
                        setVin(event.target.value.toUpperCase().replace(/\s+/gu, ''))
                        if (vinError) setVinError(null)
                        clearSubmitError()
                      }}
                      maxLength={24}
                      autoComplete="off"
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder="Например, 000DEMAE…"
                      required
                      disabled={submitting}
                      aria-invalid={vinError ? true : undefined}
                      aria-describedby={vinError ? 'ai-vin-hint ai-vin-error' : 'ai-vin-hint'}
                    />
                    <p className="ai-hint" id="ai-vin-hint">
                      17 символов, без I, O и Q. Пробелы уберём автоматически.
                    </p>
                    {vinError ? (
                      <p className="ai-error" id="ai-vin-error" role="alert">{vinError}</p>
                    ) : null}
                  </div>
                ) : (
                  <div key="photo-field" className="ai-field">
                    <label className="ai-label" htmlFor="ai-photo-input" id="ai-photo-label">
                      Фото СТС <span className="ai-required" aria-hidden="true">*</span>
                    </label>
                    <input
                      ref={photoInputRef}
                      id="ai-photo-input"
                      name="photo"
                      className="ai-file-input"
                      type="file"
                      accept={photoAccept}
                      aria-label="Фото СТС"
                      tabIndex={-1}
                      disabled={submitting}
                      onChange={handlePhotoInput}
                    />

                    {photo ? (
                      <div className="ai-photo-selected">
                        <p className="ai-visually-hidden" role="status">
                          {`Фото «${photo.name}» выбрано.`}
                        </p>
                        <div className="ai-photo-selected__thumb">
                          {photo.previewUrl ? (
                            <img src={photo.previewUrl} alt="Предпросмотр фото СТС" />
                          ) : (
                            <span className="ai-photo-selected__fallback" aria-hidden="true"><PhotoIcon /></span>
                          )}
                        </div>
                        <div className="ai-photo-selected__meta">
                          <p className="ai-photo-selected__name">{photo.name}</p>
                          <p className="ai-photo-selected__size">
                            {formatFileSize(photo.size)} · {mediaLabel(photo.mediaType)}
                          </p>
                          <div className="ai-photo-selected__actions">
                            <button
                              ref={photoButtonRef}
                              type="button"
                              className="button button--secondary ai-btn-44"
                              onClick={openFilePicker}
                              disabled={submitting || photoReading}
                            >
                              Заменить
                            </button>
                            <button
                              type="button"
                              className="button button--secondary ai-btn-44 ai-btn-delete"
                              onClick={removePhoto}
                              disabled={submitting || photoReading}
                              aria-label="Удалить фото"
                            >
                              <TrashIcon />
                              <span>Удалить</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div
                        className={`ai-dropzone ${dragging ? 'is-dragging' : ''} ${photoError ? 'has-error' : ''}`}
                        onDragEnter={handleDragOver}
                        onDragOver={handleDragOver}
                        onDragLeave={handleDragLeave}
                        onDrop={handleDrop}
                        aria-busy={photoReading}
                        aria-describedby={photoError ? 'ai-photo-hint ai-photo-error' : 'ai-photo-hint'}
                      >
                        <div className="ai-dropzone__icon" aria-hidden="true">
                          {photoReading ? <span className="spinner" /> : <UploadIcon />}
                        </div>
                        <p className="ai-dropzone__title">
                          {photoReading ? 'Читаем фото…' : 'Перетащите фото СТС сюда'}
                        </p>
                        <p className="ai-dropzone__text">
                          или выберите файл с устройства. {photoRule}.
                        </p>
                        <button
                          ref={photoButtonRef}
                          type="button"
                          className="button button--secondary ai-btn-44 ai-dropzone__pick"
                          onClick={openFilePicker}
                          disabled={submitting || photoReading}
                        >
                          <UploadIcon />
                          Выбрать фото
                        </button>
                      </div>
                    )}

                    <p className="ai-privacy-hint" id="ai-photo-hint">
                      <span className="ai-privacy-hint__icon" aria-hidden="true"><ShieldIcon /></span>
                      <span>{PHOTO_PRIVACY_HINT}</span>
                    </p>
                    {photoError ? (
                      <p className="ai-error" id="ai-photo-error" role="alert" ref={photoErrorRef} tabIndex={-1}>
                        {photoError}
                      </p>
                    ) : null}
                  </div>
                )}

                <div className="ai-field">
                  <div className="ai-label-row">
                    <label className="ai-label" htmlFor="ai-query">
                      Что нужно подобрать? <span className="ai-required" aria-hidden="true">*</span>
                    </label>
                    <span className={`ai-counter ${overLimit ? 'is-over' : ''}`} id="ai-query-counter">
                      {queryLength} / {limits.maxLength}
                    </span>
                  </div>
                  <textarea
                    ref={queryRef}
                    id="ai-query"
                    name="query"
                    className="ai-input ai-textarea"
                    rows={3}
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value)
                      if (queryError) setQueryError(null)
                      clearSubmitError()
                    }}
                    placeholder="Например: масляный фильтр для ТО или передние тормозные колодки"
                    required
                    disabled={submitting}
                    aria-invalid={queryError ? true : undefined}
                    aria-describedby={queryError ? 'ai-query-counter ai-query-error' : 'ai-query-counter'}
                  />
                  {queryError ? (
                    <p className="ai-error" id="ai-query-error" role="alert">{queryError}</p>
                  ) : null}
                </div>

                <div className={`ai-consent ${consentError ? 'has-error' : ''}`}>
                  <div className="ai-consent__row">
                    <input
                      ref={consentRef}
                      id="ai-consent"
                      name="consent"
                      type="checkbox"
                      className="ai-checkbox"
                      checked={consent}
                      onChange={(event) => {
                        setConsent(event.target.checked)
                        if (consentError) setConsentError(null)
                        clearSubmitError()
                      }}
                      disabled={submitting}
                      required
                      aria-invalid={consentError ? true : undefined}
                      aria-describedby={consentError ? 'ai-consent-warning ai-consent-error' : 'ai-consent-warning'}
                    />
                    <label className="ai-consent__label" htmlFor="ai-consent">
                      Даю отдельное согласие на передачу данных для ИИ-подбора запчастей: VIN или фото СТС и текста
                      запроса — через ИИ-сервис OpenCode Go для обработки моделью DeepSeek; VIN — в VIN-декодеры
                      (NHTSA vPIC, Auto.dev при наличии); производные запросы и артикулы без VIN и персональных
                      данных — в публичные поисковые сервисы (включая DuckDuckGo) и автокаталоги (Exist, Emex,
                      Autopiter и другие открытые сайты), включая чтение найденных страниц; артикулы и бренды — в
                      FAPI; предложения — поставщикам. Фото СТС может содержать персональные данные — отправляйте
                      только нужный фрагмент.
                    </label>
                  </div>
                  <p className="ai-consent__warning" id="ai-consent-warning">
                    <strong>Трансграничная передача:</strong> фото СТС либо VIN и текст запроса передаются за пределы РФ
                    ИИ-сервису OpenCode Go для обработки моделью DeepSeek по правилам провайдеров; VIN также уходит
                    в VIN-декодеры NHTSA vPIC (США) и Auto.dev (если подключён), производные запросы и артикулы без
                    VIN и персональных данных — в публичные поисковые сервисы (включая DuckDuckGo) и автокаталоги
                    (Exist, Emex, Autopiter и другие открытые сайты). Не указывайте в запросе ФИО, телефон, адрес и
                    паспортные данные — они не нужны для подбора, не извлекаются из фото и не должны передаваться. На
                    нашем сайте фото не сохраняется, результаты не используются для обучения модели.
                  </p>
                  <p className="ai-consent__policy">
                    <a href="/privacy" target="_blank" rel="noreferrer">
                      Политика обработки персональных данных
                    </a>
                    <span> — согласие нужно отметить перед каждым запросом.</span>
                  </p>
                  {consentError ? (
                    <p className="ai-error" id="ai-consent-error" role="alert">{consentError}</p>
                  ) : null}
                </div>

                {submitError ? (
                  <div className="ai-error-card" role="alert" ref={submitErrorRef} tabIndex={-1}>
                    <span className="ai-error-card__icon" aria-hidden="true"><AlertIcon /></span>
                    <div>
                      <h2 className="ai-error-card__title">Не удалось выполнить ИИ-подбор</h2>
                      <p className="ai-error-card__text">{submitError}</p>
                      <p className="ai-error-card__note">
                        Введённые данные сохранены в форме — можно повторить отправку или изменить запрос.
                      </p>
                    </div>
                  </div>
                ) : null}

                <div className="ai-form__actions">
                  <button
                    type="submit"
                    className="button button--primary ai-submit"
                    disabled={submitting || photoReading}
                  >
                    {submitting ? (
                      <>
                        <span className="spinner spinner--on-accent" aria-hidden="true" />
                        Подбираем…
                      </>
                    ) : (
                      <>
                        <SparkleIcon />
                        Подобрать с ИИ
                      </>
                    )}
                  </button>
                  <p className="ai-form__note">
                    Подбор предварительный. Перед покупкой сверим применимость детали и наличие по VIN.
                  </p>
                </div>
                <p className="ai-form__timing">
                  ИИ рассуждает и проверяет источники — это может занять до 2–3 минут.
                </p>
              </form>
            </section>
          ) : null}
        </div>
      </div>

      {submitting ? (
        <section className="ai-progress" aria-label="Ход ИИ-подбора">
          <div className="ai-progress__head" aria-hidden="true">
            <span className="ai-progress__pulse"><SparkleIcon /></span>
            <div>
              <p className="ai-progress__title">ИИ-подбирает запчасти для вашего автомобиля</p>
              <p className="ai-progress__note">
                ИИ рассуждает и проверяет источники — это может занять до 2–3 минут. Не закрывайте страницу.
              </p>
            </div>
          </div>
          <p className="ai-visually-hidden" role="status" aria-live="polite" aria-atomic="true">
            {currentStage}
          </p>
          <ol className="ai-stages" aria-hidden="true">
            {STAGES.map((label, index) => {
              const state = index < stage ? 'done' : index === stage ? 'current' : 'todo'
              return (
                <li key={label} className={`ai-stage ai-stage--${state}`}>
                  <span className="ai-stage__marker">
                    {state === 'done' ? <CheckIcon /> : state === 'current' ? <span className="spinner" /> : index + 1}
                  </span>
                  <span className="ai-stage__label">{label}</span>
                </li>
              )
            })}
          </ol>
        </section>
      ) : null}

      {result ? (
        <AiResultView
          result={result}
          addedIds={addedIds}
          onAddToCart={onAddToCart}
          onItemAdded={(id) => setAddedIds((current) => (current[id] ? current : { ...current, [id]: true }))}
          onNavigate={onNavigate}
          onEditQuery={editQuery}
          resultRef={resultRef}
        />
      ) : null}
    </section>
  )
}

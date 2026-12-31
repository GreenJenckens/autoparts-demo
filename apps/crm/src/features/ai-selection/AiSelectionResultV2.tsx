import { Link } from '@tanstack/react-router'
import {
  CarFront,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  Copy,
  ExternalLink,
  ImageOff,
  Info,
  Search,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import { useId, useState } from 'react'

import {
  normalizeResearchUrl,
  type AiAnalogGroup,
  type AiAnalogRating,
  type AiResearchTrace,
  type AiSelectionItem,
  type AiSelectionResult,
} from '../../lib/ai-selection-api'
import { copyTextToClipboard } from '../../lib/clipboard'
import { safeFormatRub } from '../../lib/money'
import { analogRatingView, type AnalogRatingView } from '../catalog/analog-rating'
import {
  aiConfidenceLabel,
  aiKindLabel,
  formatCount,
  formatOfferAvailability,
  formatResultTimestamp,
  moreOffersLabel,
  pluralCount,
} from './model'

interface CopyNotice {
  ok: boolean
  text: string
}

/** Карточка распознанного автомобиля: только то, что вернул сервер, без досочинённых полей. */
export function AiVehicleCardV2({ result }: { result: AiSelectionResult }) {
  const { vehicle } = result
  const title =
    vehicle.make || vehicle.model
      ? [vehicle.make, vehicle.model].filter(Boolean).join(' ')
      : 'Автомобиль не распознан'
  const yearLabel = vehicle.year !== null ? String(vehicle.year) : 'Не указан'

  return (
    <section className="crm-ai-vehicle" aria-labelledby="crm-ai-vehicle-title">
      <div className="crm-ai-vehicle__head">
        <div className="crm-ai-vehicle__heading">
          <p className="crm-ai-eyebrow">
            <CarFront aria-hidden="true" />
            Распознанный автомобиль
          </p>
          <h3 className="crm-ai-vehicle__title" id="crm-ai-vehicle-title">
            {title}
          </h3>
        </div>
        <span
          className="crm-ai-badge crm-ai-badge--confidence"
          data-confidence={vehicle.confidence}
        >
          {aiConfidenceLabel(vehicle.confidence)}
        </span>
      </div>

      <dl className="crm-ai-vehicle__grid">
        <div className="crm-ai-vehicle__cell crm-ai-vehicle__cell--vin">
          <dt>VIN</dt>
          <dd className="crm-ai-mono">{vehicle.vinMasked ?? 'Не определён'}</dd>
        </div>
        <div className="crm-ai-vehicle__cell">
          <dt>Марка</dt>
          <dd>{vehicle.make ?? 'Не указана'}</dd>
        </div>
        <div className="crm-ai-vehicle__cell">
          <dt>Модель</dt>
          <dd>{vehicle.model ?? 'Не указана'}</dd>
        </div>
        <div className="crm-ai-vehicle__cell">
          <dt>Год выпуска</dt>
          <dd>{yearLabel}</dd>
        </div>
        <div className="crm-ai-vehicle__cell">
          <dt>Двигатель</dt>
          <dd>{vehicle.engine ?? 'Не указан'}</dd>
        </div>
        <div className="crm-ai-vehicle__cell">
          <dt>Тип кузова</dt>
          <dd>{vehicle.bodyType ?? 'Не указан'}</dd>
        </div>
      </dl>

      {vehicle.notes.length > 0 ? (
        <div className="crm-ai-vehicle__notes">
          <h4>Заметки модели</h4>
          <ul>
            {vehicle.notes.map((note, index) => (
              <li key={`${index}-${note}`}>{note}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

function OfferLine({ offer }: { offer: AiSelectionItem['bestOffer'] }) {
  return (
    <li className="crm-ai-more__item">
      <div className="crm-ai-more__what">
        <strong className="crm-ai-mono">
          {offer.brand} {offer.article}
        </strong>
        <span>{offer.name}</span>
      </div>
      <div className="crm-ai-more__terms">
        <strong className="crm-ai-mono">{safeFormatRub(offer.retailPriceKopecks)}</strong>
        <span>{formatOfferAvailability(offer)}</span>
      </div>
    </li>
  )
}

interface AiSelectionItemCardV2Props {
  item: AiSelectionItem
  index: number
  onCopy: (item: AiSelectionItem) => void
}

/**
 * Карточка позиции: фото сайта в CRM не запрашивается (эндпоинт требует
 * сессию покупателя), поэтому показывается честный placeholder и ссылка на
 * карточку Яндекса, если сервер её вернул.
 */
export function AiSelectionItemCardV2({ item, index, onCopy }: AiSelectionItemCardV2Props) {
  const headingId = `crm-ai-item-${index}-title`
  const codeId = `crm-ai-item-${index}-code`
  const moreLabel = moreOffersLabel(item.offers.length)
  const extraOffers = item.offers.slice(1)
  const reason =
    item.reason.trim() ||
    'Модель не пояснила выбор. Проверьте применимость по VIN или номеру детали перед заказом.'

  return (
    <article className="crm-ai-item" aria-labelledby={headingId}>
      <div className="crm-ai-item__photo">
        <ImageOff aria-hidden="true" />
        <span>Фото по запросу</span>
      </div>

      <div className="crm-ai-item__body">
        <div className="crm-ai-item__head">
          <div className="crm-ai-item__ident">
            <p className="crm-ai-item__code crm-ai-mono" id={codeId}>
              <span>{item.brand}</span>
              <span className="crm-ai-item__code-sep" aria-hidden="true">
                /
              </span>
              <span>{item.article}</span>
            </p>
            <h3 className="crm-ai-item__name" id={headingId}>
              {item.name}
            </h3>
          </div>
          <div className="crm-ai-item__badges">
            <span className="crm-ai-badge" data-kind={item.kind}>
              {aiKindLabel(item.kind)}
            </span>
            <span className="crm-ai-badge crm-ai-badge--confidence" data-confidence={item.confidence}>
              {aiConfidenceLabel(item.confidence)}
            </span>
          </div>
        </div>

        <div className="crm-ai-reason">
          <p className="crm-ai-reason__label">Почему подходит</p>
          <p className="crm-ai-reason__text">{reason}</p>
        </div>

        <div className="crm-ai-offer">
          <div className="crm-ai-offer__price">
            <span className="crm-ai-offer__label">Лучшее предложение</span>
            <strong className="crm-ai-offer__value">{safeFormatRub(item.bestOffer.retailPriceKopecks)}</strong>
            <span className="crm-ai-offer__hint">предварительная розница</span>
          </div>
          <div className="crm-ai-offer__terms">
            <span className="crm-ai-offer__stock">{formatOfferAvailability(item.bestOffer)}</span>
            <span className="crm-ai-offer__note">
              {item.offers.length > 1
                ? `Предложений поставщиков в подборке: ${formatCount(item.offers.length)}`
                : 'Подтверждённый оффер поставщика'}
            </span>
          </div>
        </div>

        {moreLabel && extraOffers.length > 0 ? (
          <details className="crm-ai-more">
            <summary className="crm-ai-more__summary">{moreLabel}</summary>
            <ul className="crm-ai-more__list">
              {extraOffers.map((offer, offerIndex) => (
                <OfferLine key={`${index}-${offerIndex}-${offer.brand}-${offer.article}`} offer={offer} />
              ))}
            </ul>
          </details>
        ) : null}

        {item.yandexUrl ? (
          <p className="crm-ai-item__external">
            <a href={item.yandexUrl} target="_blank" rel="noopener noreferrer">
              Открыть на Яндексе
              <ExternalLink aria-hidden="true" />
            </a>
          </p>
        ) : null}

        <div className="crm-ai-item__actions">
          <Link
            to="/procenka"
            search={{ article: item.article, brand: item.brand }}
            className="src2-btn src2-btn--primary crm-ai-cta crm-ai-item__action"
            aria-describedby={codeId}
          >
            Проверить в проценке
          </Link>
          <button
            type="button"
            className="src2-btn src2-btn--secondary crm-ai-cta crm-ai-item__action"
            onClick={() => onCopy(item)}
            aria-describedby={codeId}
          >
            <Copy aria-hidden="true" />
            Скопировать артикул
          </button>
        </div>
      </div>
    </article>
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
 * «Проверка ИИ»: только реально использованные инструменты и валидные http(s)-источники.
 * Сырой chain-of-thought, промпт, аргументы и внутренние кредиты FAPI не показываются.
 * Пустой toolsUsed или отсутствие research → блок не выводится.
 */
export function AiResearchCardV2({ research }: { research: AiResearchTrace }) {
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
    <section className="crm-ai-research" aria-labelledby="crm-ai-research-title">
      <div className="crm-ai-research__head">
        <h3 className="crm-ai-research__title" id="crm-ai-research-title">
          Проверка ИИ
        </h3>
        <p className="crm-ai-research__meta">
          Рассуждения включены · шагов: {formatCount(research.steps)} · инструментов:{' '}
          {formatCount(research.toolCalls)} · токенов рассуждений: {formatCount(research.reasoningTokens)}
        </p>
      </div>
      <ul className="crm-ai-research__tools" aria-label="Использованные инструменты">
        {tools.map((label) => (
          <li className="crm-ai-research__tool" key={label}>
            {label}
          </li>
        ))}
      </ul>
      {sources.length > 0 ? (
        <div className="crm-ai-research__sources-block">
          <h4 className="crm-ai-research__sources-title">Открытые источники</h4>
          <ul className="crm-ai-research__sources" aria-label="Открытые источники">
            {sources.map((source) => {
              const host = researchHostname(source.url)
              return (
                <li className="crm-ai-research__source-item" key={source.url}>
                  <a
                    className="crm-ai-research__source"
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span className="crm-ai-research__source-title">{source.title}</span>
                    {host && host !== source.title ? (
                      <span className="crm-ai-research__source-host">{host}</span>
                    ) : null}
                    <ExternalLink aria-hidden="true" />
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

const AI_ANALOGS_PREVIEW_LIMIT = 5
const AI_ANALOGS_EMPTY_TEXT = 'Аналоги не найдены: FAPI не вернул аналогов для этого оригинального номера.'
const AI_ANALOGS_UNAVAILABLE_FALLBACK =
  'Не удалось проверить аналоги в FAPI. Проверьте номер в проценке или повторите позже.'
const AI_ANALOGS_NOTE = 'FAPI отдаёт номера и названия; цены и наличие не проверены — откройте поиск предложений.'
const AI_ANALOG_NO_OFFERS_TEXT = 'Оригинальный номер найден, предложений поставщиков по нему сейчас нет.'
const AI_ITEM_REASON_FALLBACK =
  'Модель не пояснила выбор. Проверьте применимость по VIN или номеру детали перед заказом.'

function AnalogRatingIcon({ icon }: { icon: AnalogRatingView['icon'] }) {
  const Icon = icon === 'shield' ? ShieldCheck : icon === 'check' ? CircleCheck : icon === 'alert' ? CircleAlert : CircleHelp
  return <Icon aria-hidden="true" />
}

function AiAnalogRatingBadge({ rating }: { rating: AiAnalogRating | null }) {
  const view = analogRatingView(rating)
  return (
    <span
      className={`crm-ai-analog__rating crm-ai-analog__rating--${view.tone}`}
      title={view.detail}
      aria-label={view.detail}
    >
      <AnalogRatingIcon icon={view.icon} />
      {view.label}
    </span>
  )
}

/**
 * Аналоги оригинала из FAPI: только номера/названия/рейтинг и переход в проценку.
 * Цен, наличия и корзины у аналогов нет — FAPI их не отдаёт.
 */
function AiAnalogListV2({ group }: { group: AiAnalogGroup }) {
  const [expanded, setExpanded] = useState(false)
  const listId = useId()
  const analogs = group.analogs
  const visible = expanded ? analogs : analogs.slice(0, AI_ANALOGS_PREVIEW_LIMIT)
  const hiddenCount = Math.max(0, analogs.length - AI_ANALOGS_PREVIEW_LIMIT)
  const isTruncated = group.analogsTruncated || group.analogsTotal > analogs.length
  const warningText =
    group.warning && group.warning.trim().length > 0
      ? group.warning
      : group.analogsStatus === 'ready'
        ? null
        : AI_ANALOGS_UNAVAILABLE_FALLBACK

  return (
    <section className="crm-ai-analogs" aria-label="Аналоги оригинала">
      <div className="crm-ai-analogs__head">
        <h4 className="crm-ai-analogs__title">Аналоги оригинала (FAPI)</h4>
        {group.analogsStatus === 'ready' && analogs.length > 0 ? (
          <p className="crm-ai-analogs__count">Найдено аналогов: {formatCount(group.analogsTotal)}</p>
        ) : null}
      </div>

      {warningText ? (
        <p className="crm-ai-analogs__warning" role="status">
          {warningText}
        </p>
      ) : null}

      {group.analogsStatus === 'ready' && analogs.length === 0 ? (
        <p className="crm-ai-analogs__empty">{AI_ANALOGS_EMPTY_TEXT}</p>
      ) : null}

      {analogs.length > 0 ? (
        <>
          <ul className="crm-ai-analogs__list" id={listId} aria-label="Аналоги FAPI">
            {visible.map((analog, analogIndex) => (
              <li className="crm-ai-analog" key={`${analog.brand}:${analog.article}:${analogIndex}`}>
                <div className="crm-ai-analog__head">
                  <p className="crm-ai-analog__ids">
                    <span className="crm-ai-analog__brand crm-ai-mono">{analog.brand}</span>
                    <span className="crm-ai-analog__article crm-ai-mono">{analog.article}</span>
                  </p>
                  <AiAnalogRatingBadge rating={analog.rating} />
                </div>
                {analog.name ? <p className="crm-ai-analog__name">{analog.name}</p> : null}
                <Link
                  to="/procenka"
                  search={{ article: analog.article, brand: analog.brand }}
                  className="crm-ai-analog__link"
                  aria-label={`Проверить в проценке: ${analog.brand} ${analog.article}`}
                >
                  Проверить в проценке: {analog.brand} {analog.article}
                </Link>
              </li>
            ))}
          </ul>
          <p className="crm-ai-analogs__note">{AI_ANALOGS_NOTE}</p>
          {hiddenCount > 0 ? (
            <button
              type="button"
              className="crm-ai-analogs__toggle"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? 'Свернуть' : `Показать ещё ${formatCount(hiddenCount)}`}
            </button>
          ) : null}
          {isTruncated && (expanded || hiddenCount === 0) ? (
            <p className="crm-ai-analogs__truncated">
              Показано {formatCount(visible.length)} из {formatCount(group.analogsTotal)} аналогов FAPI
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  )
}

/**
 * Карточка оригинального номера из analogGroups: офферы/действия только если
 * itemId нашёлся в items; иначе честное сообщение и переход в проценку.
 */
export function AiAnalogGroupCardV2({
  group,
  item,
  index,
  onCopy,
}: {
  group: AiAnalogGroup
  item: AiSelectionItem | null
  index: number
  onCopy: (item: AiSelectionItem) => void
}) {
  const headingId = `crm-ai-group-${index}-title`
  const codeId = `crm-ai-group-${index}-code`
  const name = group.name?.trim() || item?.name || group.article
  const reason = group.reason.trim() || item?.reason.trim() || AI_ITEM_REASON_FALLBACK
  const moreLabel = item ? moreOffersLabel(item.offers.length) : null
  const extraOffers = item ? item.offers.slice(1) : []

  return (
    <article className="crm-ai-item crm-ai-item--group" aria-labelledby={headingId}>
      <div className="crm-ai-item__photo">
        <ImageOff aria-hidden="true" />
        <span>Фото по запросу</span>
      </div>

      <div className="crm-ai-item__body">
        <div className="crm-ai-item__head">
          <div className="crm-ai-item__ident">
            <p className="crm-ai-item__code crm-ai-mono" id={codeId}>
              <span>{group.brand}</span>
              <span className="crm-ai-item__code-sep" aria-hidden="true">
                /
              </span>
              <span>{group.article}</span>
            </p>
            <h3 className="crm-ai-item__name" id={headingId}>
              {name}
            </h3>
          </div>
          <div className="crm-ai-item__badges">
            <span className="crm-ai-badge" data-kind="oem">
              Оригинал (OEM)
            </span>
            <span className="crm-ai-badge crm-ai-badge--confidence" data-confidence={group.confidence}>
              {aiConfidenceLabel(group.confidence)}
            </span>
          </div>
        </div>

        <div className="crm-ai-reason">
          <p className="crm-ai-reason__label">Почему подходит</p>
          <p className="crm-ai-reason__text">{reason}</p>
        </div>

        {item ? (
          <>
            <div className="crm-ai-offer">
              <div className="crm-ai-offer__price">
                <span className="crm-ai-offer__label">Лучшее предложение</span>
                <strong className="crm-ai-offer__value">{safeFormatRub(item.bestOffer.retailPriceKopecks)}</strong>
                <span className="crm-ai-offer__hint">предварительная розница</span>
              </div>
              <div className="crm-ai-offer__terms">
                <span className="crm-ai-offer__stock">{formatOfferAvailability(item.bestOffer)}</span>
                <span className="crm-ai-offer__note">
                  {item.offers.length > 1
                    ? `Предложений поставщиков в подборке: ${formatCount(item.offers.length)}`
                    : 'Подтверждённый оффер поставщика'}
                </span>
              </div>
            </div>

            {moreLabel && extraOffers.length > 0 ? (
              <details className="crm-ai-more">
                <summary className="crm-ai-more__summary">{moreLabel}</summary>
                <ul className="crm-ai-more__list">
                  {extraOffers.map((offer, offerIndex) => (
                    <OfferLine key={`${index}-${offerIndex}-${offer.brand}-${offer.article}`} offer={offer} />
                  ))}
                </ul>
              </details>
            ) : null}

            {item.yandexUrl ? (
              <p className="crm-ai-item__external">
                <a href={item.yandexUrl} target="_blank" rel="noopener noreferrer">
                  Открыть на Яндексе
                  <ExternalLink aria-hidden="true" />
                </a>
              </p>
            ) : null}

            <div className="crm-ai-item__actions">
              <Link
                to="/procenka"
                search={{ article: item.article, brand: item.brand }}
                className="src2-btn src2-btn--primary crm-ai-cta crm-ai-item__action"
                aria-describedby={codeId}
              >
                Проверить в проценке
              </Link>
              <button
                type="button"
                className="src2-btn src2-btn--secondary crm-ai-cta crm-ai-item__action"
                onClick={() => onCopy(item)}
                aria-describedby={codeId}
              >
                <Copy aria-hidden="true" />
                Скопировать артикул
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="crm-ai-no-offers">{AI_ANALOG_NO_OFFERS_TEXT}</p>
            <div className="crm-ai-item__actions">
              <Link
                to="/procenka"
                search={{ article: group.article, brand: group.brand }}
                className="src2-btn src2-btn--primary crm-ai-cta crm-ai-item__action"
              >
                Проверить в проценке
              </Link>
            </div>
          </>
        )}

        <AiAnalogListV2 group={group} />
      </div>
    </article>
  )
}

export function AiSelectionResultV2({ result }: { result: AiSelectionResult }) {
  const [copyNotice, setCopyNotice] = useState<CopyNotice | null>(null)
  const fetchedLabel = formatResultTimestamp(result.fetchedAt)
  const groups = result.analogGroups ?? []
  const hasGroups = groups.length > 0
  const hasItems = result.items.length > 0
  const hasAny = hasGroups || hasItems
  const positionCount = hasGroups ? groups.length : result.items.length
  const countLabel = pluralCount(positionCount, 'позиция', 'позиции', 'позиций')
  const itemById = new Map(result.items.map((item) => [item.id, item]))
  const inputLabel = result.inputType === 'vin' ? 'По VIN' : 'По фото СТС'

  async function handleCopy(item: AiSelectionItem): Promise<void> {
    const ok = await copyTextToClipboard(item.article)
    setCopyNotice(
      ok
        ? { ok: true, text: `Артикул ${item.brand} ${item.article} скопирован.` }
        : {
            ok: false,
            text: `Не удалось скопировать артикул ${item.brand} ${item.article}. Выделите его вручную.`,
          },
    )
  }

  return (
    <section className="crm-ai-result" aria-labelledby="crm-ai-result-title">
      <header className="crm-ai-result__head">
        <div className="crm-ai-result__intro" role="status" aria-live="polite">
          <p className="crm-ai-eyebrow">
            <span className="crm-ai-mono" aria-hidden="true">
              02
            </span>
            Результат подбора
          </p>
          <h2 className="crm-ai-result__title" id="crm-ai-result-title">
            {hasAny ? `Найдено ${countLabel}` : 'Подходящих позиций не найдено'}
          </h2>
          {result.query ? (
            <p className="crm-ai-result__query">
              Запрос: <q>{result.query}</q>
            </p>
          ) : null}
        </div>

        <ul className="crm-ai-result__meta" aria-label="Параметры подбора">
          <li>{inputLabel}</li>
          <li>{result.modelLabel}</li>
          {fetchedLabel ? (
            <li>
              <time dateTime={result.fetchedAt}>{fetchedLabel}</time>
            </li>
          ) : null}
        </ul>
      </header>

      {result.warnings.length > 0 ? (
        <section className="crm-ai-warnings" aria-labelledby="crm-ai-warnings-title">
          <div className="crm-ai-warnings__head">
            <TriangleAlert aria-hidden="true" />
            <h3 id="crm-ai-warnings-title">Предупреждения</h3>
          </div>
          <ul>
            {result.warnings.map((warning, index) => (
              <li key={`${index}-${warning}`}>{warning}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <AiVehicleCardV2 result={result} />

      {result.research ? <AiResearchCardV2 research={result.research} /> : null}

      {hasGroups ? (
        <ul className="crm-ai-items" aria-label="Найденные позиции">
          {groups.map((group, index) => {
            const matched = group.itemId !== null ? (itemById.get(group.itemId) ?? null) : null
            return (
              <li key={`${group.id}-${index}`} className="crm-ai-items__li">
                <AiAnalogGroupCardV2
                  group={group}
                  item={matched}
                  index={index}
                  onCopy={(next) => void handleCopy(next)}
                />
              </li>
            )
          })}
        </ul>
      ) : hasItems ? (
        <ul className="crm-ai-items" aria-label="Найденные позиции">
          {result.items.map((item, index) => (
            <li key={`${item.id}-${index}`} className="crm-ai-items__li">
              <AiSelectionItemCardV2 item={item} index={index} onCopy={(next) => void handleCopy(next)} />
            </li>
          ))}
        </ul>
      ) : (
        <div className="crm-ai-empty" role="status">
          <span className="crm-ai-empty__icon" aria-hidden="true">
            <Search />
          </span>
          <div className="crm-ai-empty__body">
            <h3 className="crm-ai-empty__title">Попробуйте описать деталь точнее</h3>
            <p className="crm-ai-empty__text">
              ИИ не выбрал ни одной подтверждённой позиции по этому запросу. Это не значит, что детали нет в наличии:
              уточните название, узел, сторону установки или номер детали и отправьте новый запрос. Можно также
              проверить наличие в проценке вручную.
            </p>
          </div>
          <Link to="/procenka" className="src2-btn src2-btn--secondary crm-ai-cta crm-ai-empty__action">
            <Search aria-hidden="true" />
            Перейти в проценку
          </Link>
        </div>
      )}

      <p
        className="crm-ai-copy-status"
        role="status"
        aria-live="polite"
        data-ok={copyNotice ? (copyNotice.ok ? 'true' : 'false') : undefined}
      >
        {copyNotice ? (
          <>
            {copyNotice.ok ? (
              <CircleCheck aria-hidden="true" />
            ) : (
              <CircleAlert aria-hidden="true" />
            )}
            <span>{copyNotice.text}</span>
          </>
        ) : null}
      </p>

      <p className="crm-ai-disclaimer">
        <Info aria-hidden="true" />
        Предварительный подбор ИИ; проверьте применимость по VIN/номеру детали; розница сайта +14%, не закупочная
        цена.
      </p>
    </section>
  )
}

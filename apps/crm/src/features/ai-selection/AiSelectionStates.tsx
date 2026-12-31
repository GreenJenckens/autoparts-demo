import { CircleAlert, Info, LoaderCircle, RefreshCw, Sparkles } from 'lucide-react'

import { describeApiError } from '../../lib/api'

/** Честные этапы ожидания одного POST /ai-selection; подписи не обещают серверный прогресс. */
export const PENDING_STAGE_TEXTS = [
  'Расшифровываем VIN и проверяем автомобиль…',
  'ИИ рассуждает, ищет OEM-номера и кроссы FAPI…',
  'Проверяем предложения поставщиков…',
] as const

export function AiStatusLoading() {
  return (
    <section
      className="src2-sheet crm-ai-state crm-ai-state--loading"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label="Загрузка доступности ИИ-подбора"
    >
      <div className="crm-ai-state__body">
        <span className="crm-ai-state__icon" aria-hidden="true">
          <LoaderCircle className="crm-ai-spin" />
        </span>
        <div className="crm-ai-state__copy">
          <h2 className="crm-ai-state__title">Проверяем доступность ИИ-подбора…</h2>
          <p className="crm-ai-state__text">Уточняем у сервера CRM, настроен ли ИИ-сервис и какие лимиты действуют.</p>
        </div>
        <button type="button" className="src2-btn src2-btn--secondary crm-ai-cta" disabled aria-busy="true">
          Проверяем…
        </button>
      </div>
      <div className="crm-ai-state__skeleton" aria-hidden="true">
        <span className="crm-ai-skel" />
        <span className="crm-ai-skel" />
        <span className="crm-ai-skel crm-ai-skel--short" />
      </div>
    </section>
  )
}

export interface AiUnavailableProps {
  /** Ошибка запроса статуса; отсутствует, если сервер ответил available:false. */
  error?: unknown
  busy: boolean
  onRetry: () => void
}

export function AiUnavailable({ error, busy, onRetry }: AiUnavailableProps) {
  const failed = error !== undefined && error !== null
  return (
    <section
      className="src2-sheet crm-ai-state crm-ai-state--unavailable"
      role={failed ? 'alert' : 'status'}
      aria-labelledby="crm-ai-unavailable-title"
    >
      <div className="crm-ai-state__body">
        <span className="crm-ai-state__icon crm-ai-state__icon--alert" aria-hidden="true">
          <CircleAlert />
        </span>
        <div className="crm-ai-state__copy">
          <h2 className="crm-ai-state__title" id="crm-ai-unavailable-title">
            ИИ-подбор временно недоступен
          </h2>
          <p className="crm-ai-state__text">
            {failed
              ? `Не удалось проверить доступность ИИ-подбора. ${describeApiError(error)}`
              : 'Сервис ИИ-подбора сейчас отключён или не настроен. Форма не отправляет запросы, а демонстрационные результаты не показываются.'}
          </p>
          <p className="crm-ai-state__note">
            Повторите проверку позже. Если сервис должен работать — сообщите владельцу или администратору CRM.
          </p>
        </div>
        <button
          type="button"
          className="src2-btn src2-btn--secondary crm-ai-cta crm-ai-state__retry"
          onClick={onRetry}
          disabled={busy}
          aria-busy={busy || undefined}
        >
          {busy ? (
            <LoaderCircle className="crm-ai-spin" aria-hidden="true" />
          ) : (
            <RefreshCw aria-hidden="true" />
          )}
          {busy ? 'Проверяем…' : 'Повторить'}
        </button>
      </div>
    </section>
  )
}

/** Правая колонка до первого запроса: объясняет процесс без выдуманных результатов. */
export function AiIdle() {
  return (
    <section className="crm-ai-idle" aria-labelledby="crm-ai-idle-title">
      <div className="crm-ai-idle__head">
        <p className="crm-ai-eyebrow">
          <span className="crm-ai-mono" aria-hidden="true">
            02
          </span>
          Как работает подбор
        </p>
        <h2 className="crm-ai-idle__title" id="crm-ai-idle-title">
          От запроса до проверки
        </h2>
        <p className="crm-ai-idle__lead">
          ИИ помогает сузить круг кандидатов, но не заменяет проверку применимости и точной цены.
        </p>
      </div>

      <ol className="crm-ai-steps">
        <li className="crm-ai-step">
          <span className="crm-ai-step__num crm-ai-mono" aria-hidden="true">
            01
          </span>
          <div className="crm-ai-step__body">
            <h3 className="crm-ai-step__title">Опишите автомобиль и деталь</h3>
            <p className="crm-ai-step__text">
              Укажите VIN или приложите фото СТС. В запросе напишите, что ищете: узел, сторону, номер детали.
            </p>
          </div>
        </li>
        <li className="crm-ai-step">
          <span className="crm-ai-step__num crm-ai-mono" aria-hidden="true">
            02
          </span>
          <div className="crm-ai-step__body">
            <h3 className="crm-ai-step__title">DeepSeek предложит кандидатов</h3>
            <p className="crm-ai-step__text">
              Модель объяснит, почему позиция подходит, а цены и наличие возьмутся только из подтверждённых
              офферов поставщиков.
            </p>
          </div>
        </li>
        <li className="crm-ai-step">
          <span className="crm-ai-step__num crm-ai-mono" aria-hidden="true">
            03
          </span>
          <div className="crm-ai-step__body">
            <h3 className="crm-ai-step__title">Сверьте в проценке</h3>
            <p className="crm-ai-step__text">
              Розница сайта предварительная (+14%). Точную цену, наличие и применимость проверьте в проценке по
              бренду и артикулу.
            </p>
          </div>
        </li>
      </ol>

      <div className="crm-ai-idle__foot">
        <Info aria-hidden="true" />
        <p>Подбор ничего не добавляет в корзину автоматически. Позиции можно проверить по одной.</p>
      </div>
    </section>
  )
}

export function AiPending({ stage }: { stage: number }) {
  const index = Math.min(Math.max(stage, 0), PENDING_STAGE_TEXTS.length - 1)
  const stageText = PENDING_STAGE_TEXTS[index] ?? PENDING_STAGE_TEXTS[0]
  return (
    <section className="crm-ai-pending" aria-labelledby="crm-ai-pending-title" aria-busy="true">
      <div className="crm-ai-pending__status" role="status" aria-live="polite">
        <span className="crm-ai-pending__icon" aria-hidden="true">
          <LoaderCircle className="crm-ai-spin" />
        </span>
        <div className="crm-ai-pending__copy">
          <h2 className="crm-ai-pending__title" id="crm-ai-pending-title">
            Идёт ИИ-подбор
          </h2>
          <p className="crm-ai-pending__stage">{stageText}</p>
          <p className="crm-ai-pending__note">
            ИИ рассуждает и проверяет источники — это может занять до 2–3 минут. Запрос один; повторно он не
            отправляется.
          </p>
        </div>
      </div>

      <div className="crm-ai-pending__progress" aria-hidden="true">
        <span className={`crm-ai-pending__segment${index >= 0 ? ' is-on' : ''}`} />
        <span className={`crm-ai-pending__segment${index >= 1 ? ' is-on' : ''}`} />
        <span className={`crm-ai-pending__segment${index >= 2 ? ' is-on' : ''}`} />
      </div>

      <div className="crm-ai-pending__skeletons" aria-hidden="true">
        <div className="crm-ai-pending__vehicle">
          <span className="crm-ai-skel crm-ai-skel--short" />
          <span className="crm-ai-skel crm-ai-skel--title" />
          <div className="crm-ai-pending__cells">
            {[0, 1, 2, 3].map((cell) => (
              <div key={cell} className="crm-ai-pending__cell">
                <span className="crm-ai-skel crm-ai-skel--tiny" />
                <span className="crm-ai-skel" />
              </div>
            ))}
          </div>
        </div>
        <div className="crm-ai-pending__cards">
          {[0, 1].map((card) => (
            <div key={card} className="crm-ai-pending__card">
              <span className="crm-ai-skel crm-ai-skel--block" />
              <div className="crm-ai-pending__card-body">
                <span className="crm-ai-skel crm-ai-skel--title" />
                <span className="crm-ai-skel" />
                <span className="crm-ai-skel crm-ai-skel--short" />
              </div>
            </div>
          ))}
        </div>
      </div>
      <Sparkles aria-hidden="true" className="crm-ai-pending__mark" />
    </section>
  )
}

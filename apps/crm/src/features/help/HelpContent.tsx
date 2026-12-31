import { Link } from '@tanstack/react-router'
import {
  ArrowRight,
  BookOpen,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Link2,
  List,
  Search,
  X,
} from 'lucide-react'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'

import {
  HELP_SUGGESTIONS,
  helpQueryTokens,
  helpSectionMatches,
  pluralRu,
  splitHighlightedText,
} from './help-v2-model'

import './help-v2.css'

export interface HelpSection {
  id: string
  title: string
  description: string
  bullets: string[]
  limitations: string[]
  links: {
    to:
      | '/'
      | '/procenka'
      | '/photo-library'
      | '/avito'
      | '/orders'
      | '/warehouse'
      | '/finance'
      | '/documents'
      | '/reports'
      | '/audit'
      | '/settings'
      | '/staff'
      | '/help'
    label: string
  }[]
}

/**
 * Разделы справки CORE-13. Тексты — источник истины о фактическом поведении
 * системы; перенос в v2 меняет только оформление и поиск, не содержание.
 */
export const HELP_SECTIONS: readonly HelpSection[] = [
  {
    id: 'start',
    title: 'Начало работы',
    description: 'Вход, роли и станция «Смена». Все счётчики на «Смене» — реальные ответы API.',
    bullets: [
      'Вход по email и паролю сотрудника; сессия в HTTP-only cookie, CSRF защищает изменения.',
      'Три роли: владелец (всё), менеджер (заказы, склад, проценка, оплата), бухгалтер (финансы, документы, отчёты).',
      'Навигация скрывает недоступные разделы, но окончательно права проверяет сервер (403).',
    ],
    limitations: [
      'Покупатели оформляют заказы на публичном сайте. В CRM они видны в разделе «Заказы → Заказы с сайта».',
      'Поиск по разделам и действиям доступен в командной палитре — Ctrl+K.',
    ],
    links: [
      { to: '/', label: 'Смена' },
      { to: '/settings', label: 'Настройки' },
    ],
  },
  {
    id: 'procenka',
    title: 'Проценка и поставщики',
    description: 'Поиск по артикулу и бренду, статусы источников, розничная цена и наличие.',
    bullets: [
      'Каждый из 10 источников показывает собственный статус: готово / пусто / ошибка / blocked_external.',
      'Розничная цена считается по ценовому профилю; закупка и наценка к закупке видны только ролям с правом catalog:price_purchase.',
      'Готовые предложения остаются на экране, даже если часть источников недоступна.',
    ],
    limitations: [
      'Не все источники настроены: источник без ключа честно возвращает blocked_external, «подключено» для него не показывается.',
      'FAPI (аналоги) без ключа отвечает blocked_external; кэш и кредиты проверены только unit-тестами.',
      'ПартКом подключён двумя источниками: «ПартКом (пример A)» и «ПартКом (пример B)».',
    ],
    links: [
      { to: '/procenka', label: 'Подбор' },
      { to: '/photo-library', label: 'Фотобиблиотека' },
    ],
  },
  {
    id: 'orders',
    title: 'Заказы и склад',
    description: 'Корзина, заказы, закупки, приёмка, выдача и возвраты.',
    bullets: [
      'Статусы заказа: черновик → подтверждён → заказан у поставщика → принят → выдан.',
      'Выдача при долге возможна только владельцу (allowDebt); иначе сервер отвечает 409 ORDER_NOT_PAID.',
      'Приёмка может быть частичной; каждая партия и движение остатка фиксируются отдельно.',
    ],
    limitations: [
      'Доставка СДЭК и городская доставка не реализованы.',
      'Автоматический заказ поставщику без ключей недоступен: закупка помечается blocked_external.',
    ],
    links: [
      { to: '/orders', label: 'Заказы' },
      { to: '/warehouse', label: 'Склад' },
    ],
  },
  {
    id: 'finance',
    title: 'Финансы и чеки',
    description: 'Финансовый журнал, оплаты по заказу, возвраты и сторно.',
    bullets: [
      'Деньги хранятся целыми копейками; успех — только статус succeeded, pending/blocked_external баланс не меняют.',
      'Журнал append-only: ошибку исправляют сторно, а не редактированием записи.',
      'Отчёты продаж считаются по дате выдачи, а не по текущему статусу заказа.',
    ],
    limitations: [
      'Терминал Альфа-Банка и КОМТЕТ/ОФД зависят от ключей и настройки; без них операции честно показывают blocked_external.',
      'Сверка наличных и кассовая смена не реализованы.',
    ],
    links: [
      { to: '/finance', label: 'Финансы' },
      { to: '/reports', label: 'Отчёты' },
      { to: '/avito', label: 'Авито' },
    ],
  },
  {
    id: 'documents',
    title: 'Документы',
    description: 'Каталог печатных форм, выпуск файлов PDF/DOCX/XLSX и повторная печать.',
    bullets: [
      'Документ строится по неизменяемому снимку: последующие изменения заказа не меняют выпущенный файл.',
      'Повторная печать отдаёт тот же файл и SHA-256.',
      'Каталог честно помечает статусы форм: реализована / не реализована / требует юридической проверки / нет данных.',
    ],
    limitations: [
      'Из 56 форм каталога реализованы 7 (02, 05, 06, 07, 15, 21, 55); остальные 49 не выпускаются и помечены честно.',
      'Юридические формы требуют проверки юристом; DOCX/XLSX могут отличаться от старых шаблонов по вёрстке.',
    ],
    links: [{ to: '/documents', label: 'Документы' }],
  },
  {
    id: 'settings',
    title: 'Настройки, сотрудники и роли',
    description: 'Реквизиты компании, профиль, сессии, API-ключи и сотрудники.',
    bullets: [
      'Реквизиты ООО/ИП сохраняются по кнопке с проверкой версии: при конфликте показывается «Обновить данные».',
      'Смена email требует текущий пароль и завершает остальные сессии; смена пароля — тоже.',
      'API-ключ показывается один раз; в базе только SHA-256, повторно секрет не выдаётся.',
    ],
    limitations: [
      'SMTP настраивается владельцем в Настройки → Интеграции → Почта; без него приглашения и сброс пароля — одноразовые ссылки для ручной передачи.',
      'Если SMTP не настроен, ссылку сброса выдаёт владелец; при настроенной почте письмо уходит автоматически.',
    ],
    links: [
      { to: '/settings', label: 'Настройки' },
      { to: '/staff', label: 'Сотрудники' },
    ],
  },
  {
    id: 'security',
    title: 'Безопасность и аудит',
    description: 'Пароли, сессии, журнал действий и резервное копирование.',
    bullets: [
      'Пароли — Argon2id, сессии — только хэши токенов с TTL 7 дней, CSRF на изменения.',
      'Журнал аудита append-only: только чтение, доступ у владельца, фильтры и курсор.',
      'Резервное копирование БД выполняется по timers-скриптам; восстановление проверяется в отдельной БД.',
    ],
    limitations: [
      'Редактирования и экспорта аудита нет; срок хранения записей ещё не утверждён.',
      'Timers резервирования БД настроены; файловые каталоги (документы, прайсы, Avito XML, фото) в проверенные бэкапы не входят — это остаётся риском.',
      'Аудит не заменяет историю входов за пределами CRM.',
    ],
    links: [{ to: '/audit', label: 'Аудит' }],
  },
  {
    id: 'not-implemented',
    title: 'Что не реализовано',
    description: 'Честный список ограничений первого запуска — без «скоро» на месте работающих функций.',
    bullets: [
      'Десять источников (включая ПартКом — магазин и СТО) работают по ключам: без ключа источник показывает blocked_external. То же — у FAPI, терминала и КОМТЕТ.',
      '49 из 56 печатных форм не реализованы; девять выборок отчётов SWD-036 реализуются частично.',
      '1С: есть только подготовка и выгрузка пакетов, реальный обмен не подключён. Клиентский экспорт не реализован.',
      'Android-клиент не выпущен. Заказ покупателя с сайта не отправляет закупку поставщику автоматически.',
    ],
    limitations: [],
    links: [{ to: '/help', label: 'Справка' }],
  },
]

/** Активный раздел из hash: поддерживаются якоря #help-<id> и короткие #<id>. */
function sectionIdFromHash(): string | null {
  if (typeof window === 'undefined') {
    return null
  }
  const raw = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash
  if (!raw) {
    return null
  }
  let hash = raw
  try {
    hash = decodeURIComponent(raw)
  } catch {
    // некорректный процентный код — оставляем как есть
  }
  const direct = hash.startsWith('help-') ? hash.slice('help-'.length) : hash
  return HELP_SECTIONS.some((section) => section.id === direct) ? direct : null
}

/** matchMedia-хук для выбора бокового (desktop) или складного (mobile) оглавления. */
function useMediaQuery(query: string, fallback: boolean): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return fallback
    }
    return window.matchMedia(query).matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return
    }
    const mql = window.matchMedia(query)
    const update = (): void => setMatches(mql.matches)
    update()
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', update)
      return () => mql.removeEventListener('change', update)
    }
    mql.addListener(update)
    return () => mql.removeListener(update)
  }, [query])

  return matches
}

/** Подсветка совпадений поиска: исходный текст сохраняется символ в символ. */
function Highlighted({ text, tokens }: { text: string; tokens: readonly string[] }) {
  if (tokens.length === 0) {
    return <>{text}</>
  }
  return (
    <>
      {splitHighlightedText(text, tokens).map((part, index) =>
        part.match ? (
          <mark key={index} className="hlp2-mark">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  )
}

/**
 * Встроенная справка `/help` (CORE-13) в v2: hero, поиск по разделам с
 * подсветкой и пустым состоянием, оглавление с активным разделом (боковое
 * на desktop, складное на мобильном), якоря #help-<id> и клавиша «/».
 */
export function HelpContent() {
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState<string>(() => sectionIdFromHash() ?? HELP_SECTIONS[0]?.id ?? '')
  const searchRef = useRef<HTMLInputElement>(null)
  const tocDetailsRef = useRef<HTMLDetailsElement>(null)
  const pendingScrollRef = useRef<string | null>(null)
  const suppressSpyUntilRef = useRef(0)
  const isDesktopToc = useMediaQuery('(min-width: 1024px)', true)

  const tokens = useMemo(() => helpQueryTokens(query), [query])
  const searching = tokens.length > 0
  const visibleSections = useMemo<readonly HelpSection[]>(
    () => (searching ? HELP_SECTIONS.filter((section) => helpSectionMatches(section, tokens)) : HELP_SECTIONS),
    [searching, tokens],
  )
  const visibleKey = visibleSections.map((section) => section.id).join('|')
  const currentId = visibleSections.some((section) => section.id === activeId) ? activeId : (visibleSections[0]?.id ?? null)
  const currentSection = HELP_SECTIONS.find((section) => section.id === currentId) ?? null

  const sectionsCount = HELP_SECTIONS.length
  const bulletsCount = HELP_SECTIONS.reduce((sum, section) => sum + section.bullets.length, 0)
  const limitationsCount = HELP_SECTIONS.reduce((sum, section) => sum + section.limitations.length, 0)

  const statusText = !searching
    ? `${sectionsCount} ${pluralRu(sectionsCount, 'раздел', 'раздела', 'разделов')}`
    : visibleSections.length === 0
      ? 'Ничего не найдено'
      : `Найдено ${visibleSections.length} из ${sectionsCount} разделов`

  // «/» — фокус в поиск по справке, если пользователь не печатает в поле.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
        return
      }
      if (event.key !== '/') {
        return
      }
      const target = event.target as HTMLElement | null
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
        return
      }
      event.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Ручная правка hash или переход по якорю извне — синхронизируем активный раздел.
  useEffect(() => {
    function onHashChange(): void {
      const id = sectionIdFromHash()
      if (id) {
        setActiveId(id)
      }
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  // Scrollspy: активный раздел в оглавлении следует за прокруткой. Геометрия
  // считается по живым getBoundingClientRect (rAF-троттлинг), а не по
  // устаревшим записям IntersectionObserver: при плавной прокрутке и на
  // мобильном со липким оглавлением это даёт детерминированный активный пункт.
  useEffect(() => {
    if (typeof window === 'undefined') {
      return
    }
    const ids = visibleKey ? visibleKey.split('|') : []
    if (ids.length === 0) {
      return
    }
    let alive = true
    let frame: number | null = null
    const update = (): void => {
      frame = null
      if (!alive || Date.now() < suppressSpyUntilRef.current) {
        return
      }
      const compact = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches
      // Линия чтения: на мобильном ниже липкой мачты (56) + контекста (44) + оглавления (~56).
      const line = compact ? 210 : 140
      let current: string | null = null
      let measured = 0
      for (const id of ids) {
        const node = document.getElementById(`help-${id}`)
        if (!node) {
          continue
        }
        const rect = node.getBoundingClientRect()
        // jsdom без layout отдаёт нулевые прямоугольники — не выдумываем активный раздел.
        if (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.bottom === 0) {
          continue
        }
        measured += 1
        if (rect.top <= line) {
          current = id
        }
      }
      if (measured === 0) {
        return
      }
      const next = current ?? ids[0] ?? null
      if (next) {
        setActiveId((previous) => (previous === next ? previous : next))
      }
    }
    const schedule = (): void => {
      if (frame !== null) {
        return
      }
      if (typeof window.requestAnimationFrame === 'function') {
        frame = window.requestAnimationFrame(() => update())
      } else {
        frame = window.setTimeout(update, 16)
      }
    }
    update()
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    return () => {
      alive = false
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      if (frame !== null) {
        if (typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(frame)
        } else {
          window.clearTimeout(frame)
        }
      }
    }
  }, [visibleKey])

  // Клик по разделу во время поиска: сначала сбрасываем фильтр, затем плавно
  // прокручиваем к разделу, когда он снова отрисован.
  useEffect(() => {
    if (searching || !pendingScrollRef.current) {
      return
    }
    const targetId = pendingScrollRef.current
    pendingScrollRef.current = null
    const node = document.getElementById(targetId)
    if (!node) {
      return
    }
    setActiveId(targetId.replace(/^help-/, ''))
    const reduceMotion =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    try {
      suppressSpyUntilRef.current = Date.now() + 900
      if (typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' })
      }
      window.history.replaceState(null, '', `#${targetId}`)
    } catch {
      // history/scroll недоступны (встроенное окружение) — раздел всё равно виден
    }
  }, [searching, query])

  function clearSearch(focusInput = true): void {
    setQuery('')
    if (focusInput) {
      searchRef.current?.focus()
    }
  }

  function applySuggestion(term: string): void {
    setQuery(term)
    searchRef.current?.focus()
  }

  function handleSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Escape' && query !== '') {
      event.preventDefault()
      setQuery('')
    }
  }

  function handleTocClick(event: ReactMouseEvent<HTMLAnchorElement>, sectionId: string): void {
    setActiveId(sectionId)
    if (tocDetailsRef.current && tocDetailsRef.current.open) {
      tocDetailsRef.current.open = false
    }
    if (searching) {
      event.preventDefault()
      // Пока идёт программная плавная прокрутка, scrollspy не перебивает выбранный раздел.
      suppressSpyUntilRef.current = Date.now() + 900
      pendingScrollRef.current = `help-${sectionId}`
      setQuery('')
    }
  }

  const tocLinks = HELP_SECTIONS.map((section) => {
    const active = currentId === section.id
    return (
      <li key={section.id}>
        <a
          href={`#help-${section.id}`}
          className={`hlp2-toc__link${active ? ' is-active' : ''}`}
          aria-current={active ? 'location' : undefined}
          data-help-toc={section.id}
          onClick={(event) => handleTocClick(event, section.id)}
        >
          {section.title}
        </a>
      </li>
    )
  })

  return (
    <div className="hlp2" data-screen="help">
      <header className="hlp2-hero">
        <div className="hlp2-hero__main">
          <p className="hlp2-hero__kicker">
            <span className="hlp2-hero__tick" aria-hidden="true" />
            <span>Система</span>
            <span className="hlp2-hero__dot" aria-hidden="true">
              ·
            </span>
            <span>Справка</span>
          </p>
          <div className="hlp2-hero__title-row">
            <h1 className="hlp2-hero__title">Помощь</h1>
            <span className="hlp2-chip">
              <BookOpen aria-hidden="true" />
              Справка по продукту
            </span>
          </div>
          <p className="hlp2-hero__lede">
            Как устроена CRM «AutoParts Demo» и что пока не реализовано. Текст совпадает с фактическим поведением системы.
          </p>
          <p className="hlp2-hero__meta">
            <span>
              {sectionsCount} {pluralRu(sectionsCount, 'раздел', 'раздела', 'разделов')}
            </span>
            <span className="hlp2-hero__dot" aria-hidden="true">
              ·
            </span>
            <span>
              {bulletsCount} {pluralRu(bulletsCount, 'пункт', 'пункта', 'пунктов')} «Как работает»
            </span>
            <span className="hlp2-hero__dot" aria-hidden="true">
              ·
            </span>
            <span>
              {limitationsCount} {pluralRu(limitationsCount, 'ограничение', 'ограничения', 'ограничений')}
            </span>
            <span className="hlp2-hero__dot" aria-hidden="true">
              ·
            </span>
            <span>доступно всем ролям</span>
            <span className="hlp2-hero__dot" aria-hidden="true">
              ·
            </span>
            <span className="hlp2-hero__code">CORE-13</span>
          </p>
        </div>
      </header>

      <div className="hlp2-searchbar" role="search" aria-label="Поиск по разделам справки">
        <div className="hlp2-search">
          <label className="hlp2-sr-only" htmlFor="hlp2-q">
            Поиск по справке
          </label>
          <Search aria-hidden="true" className="hlp2-search__icon" />
          <input
            ref={searchRef}
            id="hlp2-q"
            name="helpSearch"
            type="search"
            className="hlp2-search__input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="Поиск по справке: Авито, 1С, документы, роли"
            autoComplete="off"
            enterKeyHint="search"
            aria-describedby="hlp2-search-hint"
            aria-controls="hlp2-content"
          />
          {query ? (
            <button
              type="button"
              className="hlp2-search__clear"
              aria-label="Очистить поиск"
              onClick={() => clearSearch(true)}
            >
              <X aria-hidden="true" />
            </button>
          ) : (
            <kbd className="hlp2-kbd hlp2-search__kbd" aria-hidden="true">
              /
            </kbd>
          )}
        </div>
        <span className="hlp2-status" aria-live="polite">
          {statusText}
        </span>
      </div>
      <p className="hlp2-searchhint" id="hlp2-search-hint">
        Поиск идёт по заголовкам, описаниям, пунктам «Как работает», ограничениям и названиям ссылок; совпадения
        подсвечиваются. <kbd className="hlp2-kbd">/</kbd> — фокус в поиск, <kbd className="hlp2-kbd">Esc</kbd> — очистить.
        Поиск работает только по этой странице и не меняет данные CRM.
      </p>

      <div className="hlp2-layout">
        {isDesktopToc ? (
          <nav className="hlp2-toc hlp2-toc--desktop" aria-label="Разделы справки">
            <p className="hlp2-toc__title">Разделы</p>
            <ul className="hlp2-toc__list">{tocLinks}</ul>
            <p className="hlp2-toc__note">
              Доступ к разделам зависит от роли; окончательно права проверяет сервер. Подсветка в списке показывает,
              какой раздел открыт сейчас.
            </p>
          </nav>
        ) : (
          <details className="hlp2-toc hlp2-toc--mobile" ref={tocDetailsRef}>
            <summary className="hlp2-toc__summary">
              <span className="hlp2-toc__summary-label">
                <List aria-hidden="true" />
                <span>Разделы</span>
              </span>
              <span className="hlp2-toc__summary-current">{currentSection?.title ?? 'Список разделов'}</span>
              <ChevronDown aria-hidden="true" className="hlp2-toc__chevron" />
            </summary>
            <div className="hlp2-toc__panel">
              <ul className="hlp2-toc__list">{tocLinks}</ul>
              <p className="hlp2-toc__note">
                Доступ к разделам зависит от роли; окончательно права проверяет сервер. Во время поиска в списке остаются
                все разделы — клик по разделу сбросит поиск и откроет его.
              </p>
            </div>
          </details>
        )}

        <div className="hlp2-content" id="hlp2-content">
          {!searching ? (
            <aside className="hlp2-intro" aria-label="О справке">
              <span className="hlp2-intro__icon" aria-hidden="true">
                <CircleAlert />
              </span>
              <div className="hlp2-intro__body">
                <p className="hlp2-intro__title">Справка описывает фактическое поведение</p>
                <p className="hlp2-intro__text">
                  Текст сверен с текущим состоянием CRM. Ограничения перечислены честно: там, где нет ключей или
                  реализации, интерфейс показывает <code className="hlp2-code">blocked_external</code> или «не
                  реализовано», а не имитацию успеха.
                </p>
              </div>
            </aside>
          ) : null}

          {searching && visibleSections.length === 0 ? (
            <div className="hlp2-state hlp2-state--empty" role="status">
              <span className="hlp2-state__icon" aria-hidden="true">
                <Search />
              </span>
              <div className="hlp2-state__body">
                <p className="hlp2-state__title">Ничего не найдено</p>
                <p className="hlp2-state__text">
                  В справке нет раздела по запросу «{query.trim()}». Попробуйте одно слово или один из запросов ниже:
                  поиск идёт по заголовкам, описанию, пунктам «Как работает», ограничениям и названиям ссылок.
                </p>
                <div className="hlp2-state__actions">
                  <button
                    type="button"
                    className="hlp2-btn hlp2-btn--primary hlp2-btn--sm"
                    onClick={() => clearSearch(true)}
                  >
                    <X aria-hidden="true" />
                    Сбросить поиск
                  </button>
                </div>
                <div className="hlp2-suggestions">
                  <span className="hlp2-suggestions__label">Попробуйте:</span>
                  {HELP_SUGGESTIONS.map((term) => (
                    <button
                      key={term}
                      type="button"
                      className="hlp2-suggest"
                      onClick={() => applySuggestion(term)}
                    >
                      {term}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : null}

          {visibleSections.length > 0 ? (
            <div className="hlp2-sections" id="hlp2-sections">
              {visibleSections.map((section) => (
                <section
                  key={section.id}
                  id={`help-${section.id}`}
                  className="hlp2-section"
                  data-help-section={section.id}
                  aria-labelledby={`help-h-${section.id}`}
                >
                  <div className="hlp2-section__head">
                    <h2 className="hlp2-section__title" id={`help-h-${section.id}`}>
                      <Highlighted text={section.title} tokens={tokens} />
                    </h2>
                    <a
                      className="hlp2-anchor"
                      href={`#help-${section.id}`}
                      aria-label={`Якорь раздела «${section.title}»`}
                      title="Ссылка на этот раздел"
                      onClick={() => setActiveId(section.id)}
                    >
                      <Link2 aria-hidden="true" />
                    </a>
                  </div>
                  <p className="hlp2-section__desc">
                    <Highlighted text={section.description} tokens={tokens} />
                  </p>
                  <div className="hlp2-grid">
                    <div className="hlp2-col hlp2-col--how">
                      <h3 className="hlp2-col__title">
                        <span className="hlp2-col__tick hlp2-col__tick--ok" aria-hidden="true" />
                        Как работает
                      </h3>
                      <ul className="hlp2-list">
                        {section.bullets.map((bullet) => (
                          <li key={bullet} className="hlp2-list__item">
                            <CircleCheck aria-hidden="true" className="hlp2-list__icon hlp2-list__icon--ok" />
                            <span className="hlp2-list__text">
                              <Highlighted text={bullet} tokens={tokens} />
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="hlp2-col hlp2-col--limits">
                      <h3 className="hlp2-col__title">
                        <span className="hlp2-col__tick hlp2-col__tick--warn" aria-hidden="true" />
                        Ограничения
                      </h3>
                      {section.limitations.length === 0 ? (
                        <p className="hlp2-col__none">Дополнительных ограничений в этом разделе нет.</p>
                      ) : (
                        <ul className="hlp2-list hlp2-list--limits">
                          {section.limitations.map((limitation) => (
                            <li key={limitation} className="hlp2-list__item hlp2-list__item--limit">
                              <span className="hlp2-limit-tag">ограничение</span>
                              <span className="hlp2-list__text hlp2-list__text--limit">
                                <Highlighted text={limitation} tokens={tokens} />
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                  {section.links.length > 0 ? (
                    <div className="hlp2-links" role="group" aria-label={`Переходы из раздела «${section.title}»`}>
                      {section.links.map((link) => (
                        <Link key={`${section.id}-${link.to}`} to={link.to} className="hlp2-link">
                          <span>
                            <Highlighted text={link.label} tokens={tokens} />
                          </span>
                          <ArrowRight aria-hidden="true" />
                        </Link>
                      ))}
                    </div>
                  ) : null}
                </section>
              ))}
            </div>
          ) : null}

          <p className="hlp2-footnote">
            Справка по продукту «AutoParts Demo» · CORE-13. Страница доступна всем ролям; доступ к разделам CRM проверяет
            сервер. Текст описывает текущее состояние системы, а не демонстрационные данные.
          </p>
        </div>
      </div>
    </div>
  )
}

/**
 * Публичная заглушка на время разработки каталога.
 * Задача — реклама: контакты магазина и переходы на Авито и карты.
 * Никаких внутренних сущностей CRM (заказы, поставщики, закупка) здесь нет.
 */

import { useState, type FormEvent } from 'react'

import { Brand } from '../components/Brand'
import { SiteLink } from '../components/Form'
import { submitPickRequest } from '../lib/site-api'
import { describeSiteError } from '../lib/site-api'

const PHONE_TEXT = '+7 000 000 00 00';
const PHONE_HREF = "#demo-contact";
const EMAIL = 'contact@example.invalid';

const AVITO_URL = "#demo-contact";
const YANDEX_MAPS_URL = "#demo-contact";
const GIS_URL = "#demo-contact";

function SparkleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 3.5l1.8 4.9 4.9 1.8-4.9 1.8L12 16.9l-1.8-4.9-4.9-1.8 4.9-1.8L12 3.5z" />
      <path d="M19 15.5l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8.8-2.1z" />
      <path d="M5 16.5l.6 1.6 1.6.6-1.6.6L5 21l-.6-1.7-1.6-.6 1.6-.6.6-1.6z" />
    </svg>
  );
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M5 12h14" />
      <path d="M13.5 6.8L18.8 12l-5.3 5.2" />
    </svg>
  );
}

export function StubLanding({ onNavigate }: { onNavigate: (to: string) => void }) {
  const [pickOpen, setPickOpen] = useState(false)
  const [pick, setPick] = useState({ name: '', phone: '', vehicle: '', part: '' })
  const [pickState, setPickState] = useState<'idle' | 'sending' | 'sent'>('idle')
  const [pickError, setPickError] = useState<string | null>(null)

  function submitPick(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    setPickState('sending')
    setPickError(null)
    submitPickRequest({ ...pick, vehicle: pick.vehicle.trim() || undefined })
      .then(() => setPickState('sent'))
      .catch((error: unknown) => {
        setPickError(describeSiteError(error))
        setPickState('idle')
      })
  }

  function submitArticle(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const form = event.currentTarget
    const input = form.elements.namedItem('article')
    const value = input instanceof HTMLInputElement ? input.value.trim() : ''
    if (value.length === 0) return
    onNavigate(`/catalog/search?article=${encodeURIComponent(value)}`)
  }

  return (
    <div className="stub">
      <a className="skip-link" href="#stub-main">
        Перейти к содержимому
      </a>

      <aside className="topbar" aria-label="Контактная информация">
        <div className="container topbar__inner">
          <span className="topbar__city">Примероград · Демо-магазин</span>
          <span className="topbar__hours">Демо-режим</span>
          <a className="topbar__phone" href={PHONE_HREF}>
            {PHONE_TEXT}
          </a>
          <span className="topbar__hint">Самовывоз в рабочие часы</span>
        </div>
      </aside>

      <header className="stub-header">
        <div className="container stub-header__inner">
          <Brand onNavigate={onNavigate} />
          <nav className="stub-header__nav" aria-label="Личный кабинет">
            <a className="stub-header__link" href="/catalog">Каталог</a>
            <a className="stub-header__link" href="/account" aria-label="Личный кабинет"><span className="stub-header__long">Личный </span>кабинет</a>
            <a className="stub-header__phone" href={PHONE_HREF}>{PHONE_TEXT}</a>
          </nav>
        </div>
      </header>

      <main id="stub-main" tabIndex={-1} className="container stub-main">
        <section className="stub-hero" aria-labelledby="stub-title">
          <div className="stub-hero__intro">
            <p className="eyebrow">
              <span className="eyebrow__dot" aria-hidden="true" />
              Автозапчасти для иномарок в Примероград
            </p>
            <h1 className="stub-hero__title" id="stub-title">
              Нужная деталь — <span className="accent">по наличию и цене</span>
            </h1>
            <p className="stub-hero__lead">
              Сравните цену и срок поставки по артикулу. Нет номера? Поможем подобрать деталь.
            </p>
          </div>

          <div className="stub-hero__panel">
            <form className="stub-search" onSubmit={submitArticle} role="search" aria-label="Поиск по артикулу">
              <label className="stub-search__label" htmlFor="stub-article">Артикул или OEM-номер</label>
              <div className="stub-search__row">
                <input
                  id="stub-article"
                  name="article"
                  className="stub-search__input"
                  placeholder="Например, 0 986 494 585"
                  autoComplete="off"
                />
                <button type="submit" className="button button--primary">Найти</button>
              </div>
              <p className="stub-search__hint">
                Не знаете артикул? Подберём по телефону:{' '}
                <a className="contact-link" href={PHONE_HREF}>{PHONE_TEXT}</a>{' '}
                или через ИИ-подбор по VIN или фото СТС.
              </p>
            </form>

            <div className="stub-ai">
              <div className="stub-ai__icon" aria-hidden="true">
                <SparkleIcon />
              </div>
              <div className="stub-ai__body">
                <p className="stub-ai__kicker">AutoParts Demo AI</p>
                <h2 className="stub-ai__title">ИИ-подбор по VIN или фото СТС</h2>
                <p className="stub-ai__text">
                  Опишите, что нужно подобрать. DeepSeek Flash 4.1 определит автомобиль по VIN или фото СТС
                  и предложит подходящие запчасти с ценами — наличие и сроки уточним перед покупкой.
                </p>
                <div className="stub-ai__actions">
                  <SiteLink href="/vehicle" onNavigate={onNavigate} className="button button--primary stub-ai__cta">
                    ИИ-подбор по VIN или фото СТС
                    <ArrowIcon />
                  </SiteLink>
                  <span className="stub-ai__note">Доступно после входа в личный кабинет</span>
                </div>
              </div>
            </div>

            <div className="stub-pick">
              <button
                type="button"
                className="stub-pick__toggle"
                onClick={() => setPickOpen((value) => !value)}
                aria-expanded={pickOpen}
              >
                {pickOpen ? 'Скрыть форму подбора' : 'Не нашли деталь? Запросить подбор у менеджера'}
              </button>
              {pickOpen ? (
                pickState === 'sent' ? (
                  <p className="stub-pick__done" role="status">
                    Заявка отправлена — менеджер свяжется с вами в рабочее время.
                  </p>
                ) : (
                  <form className="stub-pick__form" onSubmit={submitPick}>
                    <input
                      className="stub-search__input"
                      aria-label="Имя"
                      placeholder="Имя"
                      required
                      value={pick.name}
                      onChange={(event) => setPick({ ...pick, name: event.target.value })}
                    />
                    <input
                      className="stub-search__input"
                      aria-label="Телефон"
                      placeholder="Телефон"
                      required
                      value={pick.phone}
                      onChange={(event) => setPick({ ...pick, phone: event.target.value })}
                    />
                    <input
                      className="stub-search__input"
                      aria-label="Марка и год"
                      placeholder="Марка и год (необязательно)"
                      value={pick.vehicle}
                      onChange={(event) => setPick({ ...pick, vehicle: event.target.value })}
                    />
                    <input
                      className="stub-search__input"
                      aria-label="Артикул или название детали"
                      placeholder="Артикул или название детали"
                      required
                      value={pick.part}
                      onChange={(event) => setPick({ ...pick, part: event.target.value })}
                    />
                    {pickError ? <p className="field__error" role="alert">{pickError}</p> : null}
                    <button type="submit" className="button button--primary" disabled={pickState === 'sending'}>
                      {pickState === 'sending' ? 'Отправляем…' : 'Отправить запрос'}
                    </button>
                  </form>
                )
              ) : null}
            </div>
          </div>

          <div className="stub-hero__footer">
            <div className="stub-hero__actions">
              <SiteLink href="/catalog" onNavigate={onNavigate} className="button button--primary">
                Открыть каталог
              </SiteLink>
              <a className="button button--secondary" href={AVITO_URL}>
                Мы на Авито
              </a>
              <a className="button button--secondary" href={YANDEX_MAPS_URL}>
                Яндекс Карты
              </a>
              <a className="button button--secondary" href={GIS_URL}>
                2ГИС
              </a>
            </div>

            <p className="stub-hero__note">
              Поиск в каталоге открыт без регистрации. По вопросам подбора или самовывоза позвоните нам в рабочее время.
            </p>
          </div>
        </section>

        <section className="stub-contacts" aria-label="Контакты">
          <article className="contact-card">
            <h2 className="contact-card__title">Адрес</h2>
            <p className="contact-card__value">
              Примероград,
              <br />
              Демонстрационная 1
            </p>
            <p className="contact-card__note">
              Самовывоз. Вход со стороны улицы.{' '}
              <a className="contact-link" href={YANDEX_MAPS_URL}>
                Открыть на карте
              </a>
            </p>
          </article>

          <article className="contact-card">
            <h2 className="contact-card__title">Телефон</h2>
            <p className="contact-card__value">
              <a className="contact-link" href={PHONE_HREF}>
                {PHONE_TEXT}
              </a>
            </p>
            <p className="contact-card__note">Уточним наличие, цену и срок поставки.</p>
          </article>

          <article className="contact-card">
            <h2 className="contact-card__title">Почта</h2>
            <p className="contact-card__value contact-card__value--small">
              <a className="contact-link" href={`mailto:${EMAIL}`}>
                {EMAIL}
              </a>
            </p>
            <p className="contact-card__note">Пришлите артикул или описание — ответим с подбором.</p>
          </article>

          <article className="contact-card">
            <h2 className="contact-card__title">Часы работы</h2>
            <p className="contact-card__value">Демо-режим</p>
            <p className="contact-card__note">Сб–вс — по телефону, доставка по Примероград.</p>
          </article>
        </section>

        <section className="stub-links" aria-label="Где нас найти">
          <h2 className="stub-links__title">Где нас найти</h2>
          <ul className="stub-links__list">
            <li>
              <a href={AVITO_URL}>
                Авито — витрина с наличием и ценами
              </a>
            </li>
            <li>
              <a href={YANDEX_MAPS_URL}>
                Яндекс Карты — адрес, отзывы, маршрут
              </a>
            </li>
            <li>
              <a href={GIS_URL}>
                2ГИС — карточка магазина и телефон
              </a>
            </li>
          </ul>
        </section>
      </main>

      <footer id="demo-contact" className="stub-footer">
        <div className="container stub-footer__inner">
          <p className="stub-footer__brand">AutoParts Demo</p>
          <p className="stub-footer__text">
            Примероград · Демо-магазин · Демо-режим ·{' '}
            <a className="stub-footer__link" href={PHONE_HREF}>
              {PHONE_TEXT}
            </a>
          </p>
          <p className="stub-footer__links">
            <a href="/privacy">Политика конфиденциальности</a>
            <span aria-hidden="true"> · </span>
            <a href="/offer">Публичная оферта</a>
          </p>
          <p className="stub-footer__copy">© {new Date().getFullYear()} AutoParts Demo. Автозапчасти в Примероград.</p>
        </div>
      </footer>
    </div>
  );
}

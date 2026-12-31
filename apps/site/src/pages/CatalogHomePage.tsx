import { useState } from 'react'

import { SiteLink } from '../components/Form'
import { SearchHistoryChips } from '../components/SearchHistoryChips'
import { SearchQueryForm } from '../components/SearchQueryForm'
import { readSearchHistory, type SearchHistoryEntry } from '../lib/search-history'
import { DELIVERY_LEGEND } from '../lib/search-model'

const PHONE_HREF = "#demo-contact"
const PHONE_LABEL = "+7 000 000 00 00"

/** Стартовая страница поиска запчастей: строка поиска, подсказки, легенда и последние поиски. */
export function CatalogHomePage({ onNavigate }: { onNavigate: (to: string) => void }) {
  const [history] = useState<SearchHistoryEntry[]>(() => readSearchHistory())

  function runSearch(article: string, brand: string): void {
    const params = new URLSearchParams()
    params.set('article', article)
    if (brand) params.set('brand', brand)
    onNavigate(`/catalog/search?${params.toString()}`)
  }

  return (
    <div className="sres-page">
      <div className="sres-wrap">
        <section className="sres-search-band sres-home" aria-labelledby="catalog-title">
          <p className="sres-kicker">AutoParts Demo · каталог запчастей</p>
          <h1 className="sres-home__title" id="catalog-title">
            Поиск запчастей
          </h1>
          <p className="sres-home__lead">
            Введите артикул или OEM-номер детали — покажем предложения поставщиков с ценой, наличием и сроком
            поставки. Бренд можно выбрать вручную или искать по всем брендам сразу.
          </p>
          <SearchQueryForm initialArticle="" initialBrand="" onSearch={runSearch} autoFocus />
          <SearchHistoryChips entries={history} onPick={(entry) => runSearch(entry.article, entry.brand)} />
        </section>

        <div className="sres-home__grid">
          <section className="sres-home__how" aria-labelledby="sres-how-title">
            <h2 className="sres-home__h2" id="sres-how-title">
              Как работает поиск
            </h2>
            <ul className="sres-home__steps">
              <li>
                <b>Точный номер.</b> Ищем по артикулу; с выбранным брендом — по паре «бренд + номер», без нечётких
                совпадений и масок.
              </li>
              <li>
                <b>Оригиналы и аналоги.</b> По умолчанию варианты идут от ближайшего срока. У каждой строки указаны тип детали и остаток у поставщика.
              </li>
              <li>
                <b>Фильтры и сортировка.</b> Можно сузить выдачу по бренду, сроку, наличию, цене и типу предложения,
                а затем отсортировать по сроку, цене или бренду.
              </li>
            </ul>
            <h2 className="sres-home__h2 sres-home__h2--small">Сроки поставки</h2>
            <ul className="sres-legend sres-legend--home" aria-label="Сроки поставки">
              {DELIVERY_LEGEND.map((item) => (
                <li key={item.tone}>
                  <i className={`sres-rail__bar sres-rail__bar--${item.tone}`} aria-hidden="true" />
                  <span>{item.label}</span>
                </li>
              ))}
            </ul>
          </section>

          <aside className="sres-home__cta" aria-labelledby="sres-home-cta-title">
            <p className="sres-kicker">Не знаете артикул?</p>
            <h2 className="sres-home__h2" id="sres-home-cta-title">
              Подберём по VIN или фото СТС
            </h2>
            <p>
              ИИ-подбор определит автомобиль и предложит детали с ценами и наличием. Если нужного номера нет —
              оставьте заявку менеджеру.
            </p>
            <div className="sres-home__actions">
              <SiteLink href="/vehicle" onNavigate={onNavigate} className="sres-btn sres-btn--dark">
                Подобрать по VIN или фото СТС
              </SiteLink>
              <a className="sres-btn sres-btn--quiet" href={PHONE_HREF}>
                {PHONE_LABEL}
              </a>
            </div>
            <p className="sres-home__note">
              Менеджер: {PHONE_LABEL} · Примероград · Демо-магазин · Демо-режим
            </p>
          </aside>
        </div>
      </div>
    </div>
  )
}

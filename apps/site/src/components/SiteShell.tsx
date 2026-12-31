import { useState, type ReactNode } from 'react'

import type { Customer, GarageVehicle } from '../lib/site-api'
import { Brand } from './Brand'
import { SiteLink } from './Form'

function CartIcon() {
  return (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M3 4h2l2.4 11.2a2 2 0 0 0 2 1.6h7.9a2 2 0 0 0 1.9-1.5L21 8H6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="9.2" cy="20" r="1.2" /><circle cx="17.8" cy="20" r="1.2" />
    </svg>
  )
}

function SparkleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M11 3.8l1.7 4.6 4.6 1.7-4.6 1.7L11 16.4l-1.7-4.6-4.6-1.7 4.6-1.7L11 3.8z" />
      <path d="M18.4 15.2l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7.7-1.9z" />
    </svg>
  )
}


export function SiteShell({
  children,
  customer,
  sessionLoading,
  activeVehicle,
  cartItemsCount,
  pathname,
  onNavigate,
}: {
  children: ReactNode
  customer: Customer | null
  sessionLoading: boolean
  activeVehicle: GarageVehicle | null
  cartItemsCount: number
  pathname?: string
  onNavigate: (to: string) => void
}) {
  const [headerQuery, setHeaderQuery] = useState('')
  function submitHeaderSearch(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const article = headerQuery.trim()
    if (article.length === 0) return
    onNavigate(`/catalog/search?article=${encodeURIComponent(article)}`)
  }

  return (
    <>
      <a className="skip-link" href="#site-main">Перейти к содержимому</a>

      <aside className="topbar" aria-label="Контактная информация">
        <div className="container topbar__inner">
          <span className="topbar__city">Примероград · Демо-магазин</span>
          <span className="topbar__hours">Демо-режим</span>
          <a className="topbar__phone" href="#demo-contact">+7 000 000 00 00</a>
          <span className="topbar__hint">Самовывоз и доставка по Примероград</span>
        </div>
      </aside>

      <header className="shop-header">
        <div className="container shop-header__main">
          <div className="shop-header__brand">
            <Brand onNavigate={onNavigate} />
          </div>

          <SiteLink href="/catalog" onNavigate={onNavigate} className="catalog-button">
            <span className="catalog-button__burger" aria-hidden="true"><i /><i /><i /></span>
            Каталог
          </SiteLink>

          <form className="header-search" onSubmit={submitHeaderSearch} role="search" aria-label="Поиск по артикулу">
            <input
              className="header-search__input"
              value={headerQuery}
              onChange={(event) => setHeaderQuery(event.target.value)}
              placeholder="Артикул или OEM-номер"
              aria-label="Артикул или OEM-номер"
              autoComplete="off"
            />
            <button className="header-search__submit" type="submit">Найти</button>
          </form>

          <SiteLink href="/cart" onNavigate={onNavigate} className="header-action header-action--cart" ariaLabel={cartItemsCount ? `Корзина, товаров: ${cartItemsCount}` : 'Корзина'}>
            <CartIcon />
            <span className="header-action__label">Корзина</span>
            {cartItemsCount > 0 ? <span className="header-action__badge" aria-label={`Товаров в корзине: ${cartItemsCount}`}>{cartItemsCount}</span> : null}
          </SiteLink>

          {sessionLoading ? (
            <span className="header-account header-account--loading">Загружаем…</span>
          ) : customer ? (
            <SiteLink href="/account" onNavigate={onNavigate} className="header-account" ariaLabel={`Личный кабинет: ${customer.firstName || 'Покупатель'}`}>
              <span className="header-account__avatar" aria-hidden="true">{customer.firstName.slice(0, 1) || '•'}</span>
              <span className="header-account__text"><span>Кабинет</span><strong>{customer.firstName || 'Покупатель'}</strong></span>
            </SiteLink>
          ) : (
            <SiteLink href="/login" onNavigate={onNavigate} className="header-account header-account--login">Войти</SiteLink>
          )}
        </div>

        <nav className="shop-nav" aria-label="Разделы магазина">
          <div className="container shop-nav__inner">
            <SiteLink href="/vehicle" onNavigate={onNavigate} className="shop-nav__link shop-nav__link--ai" ariaCurrent={pathname === '/vehicle' || pathname === '/ai-selection' ? 'page' : undefined}>
              <SparkleIcon />
              ИИ-подбор
            </SiteLink>
            <SiteLink href="/catalog" onNavigate={onNavigate} className="shop-nav__link" ariaCurrent={pathname === '/catalog' ? 'page' : pathname?.startsWith('/catalog/part/') ? 'location' : undefined}>Каталог</SiteLink>
            <SiteLink href="/catalog/search" onNavigate={onNavigate} className="shop-nav__link" ariaCurrent={pathname === '/catalog/search' ? 'page' : undefined}>Поиск по артикулу</SiteLink>
            <span className="shop-nav__divider" aria-hidden="true" />
            <a className="shop-nav__link shop-nav__link--muted" href="#delivery">Доставка и оплата</a>
            <a className="shop-nav__link shop-nav__link--muted" href="#contacts">Контакты</a>
          </div>
        </nav>
      </header>

      <main className="site-main container" id="site-main" tabIndex={-1}>
        {children}
      </main>

      <footer className="site-footer" id="contacts">
        <div className="container site-footer__grid">
          <div>
            <Brand onNavigate={onNavigate} />
            <p className="site-footer__copy">© 2026 AutoParts Demo · магазин автозапчастей</p>
            <p className="site-footer__note">Примероград · Демо-магазин · Демо-режим</p>
          </div>
          <div>
            <h2 className="site-footer__title">Покупателям</h2>
            <SiteLink href="/catalog" onNavigate={onNavigate} className="site-footer__link">Каталог</SiteLink>
            <SiteLink href="/vehicle" onNavigate={onNavigate} className="site-footer__link">ИИ-подбор по VIN или фото СТС</SiteLink>
            <SiteLink href="/cart" onNavigate={onNavigate} className="site-footer__link">Корзина</SiteLink>
            <SiteLink href="/account" onNavigate={onNavigate} className="site-footer__link">Личный кабинет</SiteLink>
          </div>
          <div id="delivery">
            <h2 className="site-footer__title">Доставка и оплата</h2>
            <p className="site-footer__note">Самовывоз — бесплатно, в рабочие часы.</p>
            <p className="site-footer__note">Доставка по Примероград — по согласованию с менеджером.</p>
            <p className="site-footer__note">Оплата: картой онлайн или при получении.</p>
          </div>
          <div>
            <h2 className="site-footer__title">Контакты</h2>
            <a className="site-footer__link" href="#demo-contact">+7 000 000 00 00</a>
            <a className="site-footer__link" href="#demo-contact">fixture-44@example.test</a>
            <p className="site-footer__note">Пришлите артикул или фото детали — ответим.</p>
          </div>
        </div>
      </footer>
    </>
  )
}

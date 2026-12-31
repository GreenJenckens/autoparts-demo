import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'

import { RouteBoundary } from './components/RouteBoundary'
import { SiteShell } from './components/SiteShell'
import { CatalogGate } from './pages/CatalogGate'
import { CatalogHomePage } from './pages/CatalogHomePage'
import { StubLanding } from './pages/StubLanding'
import {
  deleteGarageVehicle,
  listGarage,
  me,
  saveGarageVehicle,
  type Customer,
  type GarageVehicle,
  type VehicleCandidate,
  type VehicleResolveResult,
} from './lib/site-api'
import {
  addToCart,
  cartCount,
  cartQuantityLimit,
  cartLineKey,
  MAX_CART_LINES,
  loadCart,
  removeFromCart,
  restoreCartLine,
  type RemovedCartLine,
  updateCartQuantity,
  writeCart,
  type CartItem,
} from './lib/cart'

import { authStepHref, siteReturnTarget, siteTitle } from './lib/site-navigation'

const AccountPage = lazy(() => import('./pages/AccountPage').then(m => ({ default: m.AccountPage })))
const AiSelectionPage = lazy(() => import('./pages/AiSelectionPage').then(m => ({ default: m.AiSelectionPage })))
const CatalogSearchPage = lazy(() => import('./pages/CatalogSearchPage').then(m => ({ default: m.CatalogSearchPage })))
const CartPage = lazy(() => import('./pages/CartPage').then(m => ({ default: m.CartPage })))
const CheckoutPage = lazy(() => import('./pages/CheckoutPage').then(m => ({ default: m.CheckoutPage })))
const ProductPage = lazy(() => import('./pages/ProductPage').then(m => ({ default: m.ProductPage })))
const PrivacyPage = lazy(() => import('./pages/LegalPage').then(m => ({ default: m.PrivacyPage })))
const OfferPage = lazy(() => import('./pages/LegalPage').then(m => ({ default: m.OfferPage })))
const PaymentReturnPage = lazy(() => import('./pages/PaymentReturnPage').then(m => ({ default: m.PaymentReturnPage })))
const LoginPage = lazy(() => import('./pages/LoginPage').then(m => ({ default: m.LoginPage })))
const RegisterPage = lazy(() => import('./pages/RegisterPage').then(m => ({ default: m.RegisterPage })))
const ResetConfirmPage = lazy(() => import('./pages/ResetPage').then(m => ({ default: m.ResetConfirmPage })))
const ResetRequestPage = lazy(() => import('./pages/ResetPage').then(m => ({ default: m.ResetRequestPage })))
const VerifyPage = lazy(() => import('./pages/VerifyPage').then(m => ({ default: m.VerifyPage })))

const ACTIVE_VEHICLE_KEY = 'autoparts-demo.invalid.v1'

function currentPath(): string {
  return typeof window === 'undefined' ? '/' : window.location.pathname + window.location.search
}

function navigate(to: string): void {
  window.history.pushState({}, '', to)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

function catalogHrefForVehicle(vehicle: GarageVehicle): string {
  const params = new URLSearchParams()
  if (vehicle.fapiMakeId) params.set('makeId', String(vehicle.fapiMakeId))
  params.set('make', vehicle.make)
  params.set('model', vehicle.fapiModelName ?? vehicle.model)
  if (vehicle.fapiGenerationCode) params.set('generation', vehicle.fapiGenerationCode)
  if (vehicle.chassisCode) params.set('chassis', vehicle.chassisCode)
  return `/catalog?${params.toString()}`
}

export function App() {
  const [path, setPath] = useState(currentPath)
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [sessionLoading, setSessionLoading] = useState(true)
  const [loadedGarageOwner, setLoadedGarageOwner] = useState<string | null>(null)
  const [garage, setGarage] = useState<GarageVehicle[]>([])
  const [activeVehicleId, setActiveVehicleId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null
    return window.localStorage.getItem(ACTIVE_VEHICLE_KEY)
  })
  const [initialCart] = useState(loadCart)
  const [cart, setCart] = useState<CartItem[]>(initialCart.items)
  const lastCart = useRef(JSON.stringify(initialCart.items))
  const legacyCart = useRef(initialCart.legacySnapshot)
  const [removed, setRemoved] = useState<RemovedCartLine | null>(null)
  const [toast, setToast] = useState<{ title: string; detail: string; tone: 'ok' | 'limit'; pointer: boolean; leaving: boolean } | null>(null)
  const pointerInput = useRef(false)
  useEffect(() => {
    const pointer = () => { pointerInput.current = true }
    const keyboard = () => { pointerInput.current = false }
    window.addEventListener('pointerdown', pointer, true)
    window.addEventListener('keydown', keyboard, true)
    return () => {
      window.removeEventListener('pointerdown', pointer, true)
      window.removeEventListener('keydown', keyboard, true)
    }
  }, [])
  function showCartFeedback(title: string, detail: string, tone: 'ok' | 'limit') {
    setToast({ title, detail, tone, pointer: pointerInput.current, leaving: false })
  }

  useEffect(() => {
    let cancelled = false
    me()
      .then((value) => { if (!cancelled) setCustomer(value) })
      .catch(() => { if (!cancelled) setCustomer(null) })
      .finally(() => { if (!cancelled) setSessionLoading(false) })
    return () => { cancelled = true }
  }, [])

  const garageOwner = customer?.id
  useEffect(() => {
    let cancelled = false
    setLoadedGarageOwner(null)
    setGarage([])
    if (garageOwner) {
      listGarage().then(items => {
        if (!cancelled) { setGarage(items); setLoadedGarageOwner(garageOwner) }
      }).catch(() => { /* Never erase the stored choice on a temporary failure. */ })
    }
    return () => { cancelled = true }
  }, [garageOwner])

  useEffect(() => {
    const onPopState = (): void => setPath(currentPath())
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const previousRoute = useRef(path)
  useEffect(() => {
    if (previousRoute.current !== path) {
      const main = document.getElementById('site-main') ?? document.getElementById('stub-main')
      main?.focus({ preventScroll: true })
      previousRoute.current = path
    }
    setToast(null) // Feedback from the previous screen must not cover this screen's primary action.
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [path])

  useEffect(() => {
    const serialized = JSON.stringify(cart)
    if (serialized === lastCart.current) return
    if (writeCart(cart, legacyCart.current)) {
      lastCart.current = serialized
      legacyCart.current = null
    }
  }, [cart])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => {
      setToast(current => current !== toast ? current : toast.leaving ? null : { ...toast, leaving: true })
    }, toast.leaving ? 150 : toast.tone === 'limit' ? 6500 : 4400)
    return () => window.clearTimeout(timer)
  }, [toast])

  const activeVehicle =
    garage.find((vehicle) => vehicle.id === activeVehicleId)
    ?? garage.find((vehicle) => vehicle.isPrimary)
    ?? garage[0]
    ?? null

  useEffect(() => {
    if (!garageOwner || loadedGarageOwner !== garageOwner) return
    if (activeVehicle === null) {
      if (activeVehicleId !== null) {
        setActiveVehicleId(null)
        window.localStorage.removeItem(ACTIVE_VEHICLE_KEY)
      }
      return
    }
    if (activeVehicle.id !== activeVehicleId) {
      setActiveVehicleId(activeVehicle.id)
      window.localStorage.setItem(ACTIVE_VEHICLE_KEY, activeVehicle.id)
    }
  }, [activeVehicle, activeVehicleId, garageOwner, loadedGarageOwner])

  const params = new URLSearchParams(path.includes('?') ? path.slice(path.indexOf('?')) : '')
  const pathname = path.split('?')[0] ?? '/'
  const returnTo = siteReturnTarget(params.get('returnTo'))
  useEffect(() => { document.title = siteTitle(pathname) }, [pathname])
  // A checkout draft survives cart ⇄ checkout, not leaving the flow or changing identity.
  useEffect(() => {
    if (pathname !== '/cart') setRemoved(null)
  }, [pathname, customer?.id])
  const onSessionExpired = useCallback((): void => {
    setCustomer(null)
    setGarage([])
    navigate(authStepHref('/login', path))
  }, [path])
  const catalogGuard = (content: React.ReactNode, returnTo = path): React.ReactNode => {
    if (sessionLoading) return <p className="catalog-state" role="status">Проверяем сессию…</p>
    if (!customer) return <CatalogGate onNavigate={navigate} returnTo={returnTo} />
    return content
  }
  async function removeVehicle(id: string): Promise<void> {
    await deleteGarageVehicle(id)
    setGarage((current) => {
      const next = current.filter((vehicle) => vehicle.id !== id)
      if (activeVehicleId === id) {
        const fallback = next[0] ?? null
        setActiveVehicleId(fallback?.id ?? null)
        if (fallback) window.localStorage.setItem(ACTIVE_VEHICLE_KEY, fallback.id)
        else window.localStorage.removeItem(ACTIVE_VEHICLE_KEY)
      }
      return next
    })
  }

  function activateVehicle(id: string): void {
    const vehicle = garage.find((item) => item.id === id)
    if (!vehicle) return
    setActiveVehicleId(id)
    window.localStorage.setItem(ACTIVE_VEHICLE_KEY, id)
    navigate(catalogHrefForVehicle(vehicle))
  }

  function handleAddToCart(item: CartItem): boolean {
    if (cart.length >= MAX_CART_LINES && !cart.some((row) => cartLineKey(row) === cartLineKey(item))) {
      showCartFeedback('Корзина заполнена', 'В заказе не больше 20 разных позиций. Освободите место в корзине.', 'limit')
      return false
    }
    setRemoved(null)
    const matching = cart.find(row => cartLineKey(row) === cartLineKey(item))
    const limit = cartQuantityLimit({ ...matching, ...item })
    if (limit === 0 || (matching && matching.quantity >= limit)) {
      if (matching && limit > 0) setCart(current => addToCart(current, item))
      showCartFeedback('Не добавлено', limit ? `В корзине уже доступный максимум: ${limit} шт.` : 'Предложение закончилось', 'limit')
      return false
    }
    setCart((current) => addToCart(current, item))
    showCartFeedback('Добавлено в корзину', `${item.brand} ${item.article} · ${Math.min(limit, (matching?.quantity ?? 0) + item.quantity)} шт.`, 'ok')
    return true
  }

  function handleQuantity(key: string, quantity: number): void {
    setCart((current) => updateCartQuantity(current, key, quantity))
  }

  function handleRemove(key: string): void {
    setToast(null)
    const index = cart.findIndex(row => cartLineKey(row) === key)
    const item = cart[index]
    if (!item) return
    setRemoved({ item, index })
    setCart(current => removeFromCart(current, key))
  }

  function onOrderCreated(): void {
    setRemoved(null)
    setToast(null)
    setCart([])
  }

  // Публичная заглушка на время разработки каталога: без оболочки с корзиной и входом.
  if (pathname === '/') {
    return <StubLanding onNavigate={navigate} />
  }

  let page: React.ReactNode
  if (pathname === '/payment/return' || pathname === '/payment/fail') {
    page = (
      <PaymentReturnPage
        orderId={params.get('orderId')}
        failed={pathname === '/payment/fail'}
        onNavigate={navigate}
      />
    )
  } else if (pathname === '/privacy') page = <PrivacyPage />
  else if (pathname === '/offer') page = <OfferPage />
  else if (pathname === '/vehicle' || pathname === '/ai-selection') {
    page = catalogGuard(
      <AiSelectionPage
        onNavigate={navigate}
        onUnauthorized={onSessionExpired}
        onAddToCart={handleAddToCart}
      />,
      path,
    )
  } else if (pathname === '/catalog') {
    // Поиск запчастей публичный: гостю не нужен вход, корзина хранится локально.
    page = <CatalogHomePage onNavigate={navigate} />
  } else if (pathname === '/catalog/search') {
    page = (
      <CatalogSearchPage
        article={params.get('article') ?? ''}
        brand={params.get('brand') ?? ''}
        onNavigate={navigate}
        onAddToCart={handleAddToCart}
      />
    )
  } else if (pathname.startsWith('/catalog/part/')) {
    const rest = pathname.slice('/catalog/part/'.length)
    const slash = rest.indexOf('/')
    const brand = slash >= 0 ? decodeURIComponent(rest.slice(0, slash)) : ''
    const article = slash >= 0 ? decodeURIComponent(rest.slice(slash + 1)) : ''
    page = brand && article
      ? catalogGuard(
          <ProductPage
            brand={brand}
            article={article}
            onNavigate={navigate}
            onUnauthorized={onSessionExpired}
            onAddToCart={handleAddToCart}
          />,
        )
      : <section className="account account--empty"><h1 className="auth__title">Деталь не найдена</h1><p className="auth__lead">В адресе карточки нет бренда или артикула.</p></section>
  }
  else if (pathname === '/cart') {
    page = <CartPage items={cart} removed={removed} onRestore={() => {
      if (!removed) return
      setCart(current => restoreCartLine(current, removed))
      setRemoved(null)
      showCartFeedback('Позиция восстановлена', `${removed.item.brand} ${removed.item.article}`, 'ok')
    }} onQuantity={handleQuantity} onRemove={handleRemove} onNavigate={navigate} />
  } else if (pathname === '/checkout') {
    if (sessionLoading) page = <p className="catalog-state" role="status">Проверяем сессию…</p>
    else if (!customer) {
      page = (
        <section className="account account--empty" aria-labelledby="checkout-gate-title">
          <h1 className="auth__title" id="checkout-gate-title">Войдите, чтобы оформить заказ</h1>
          <p className="auth__lead">Корзина сохранится, а после входа вы вернётесь к оформлению.</p>
          <div className="auth__actions">
            <button type="button" className="button button--primary" onClick={() => navigate(`/login?returnTo=${encodeURIComponent('/checkout')}`)}>Войти</button>
            <button type="button" className="button button--secondary" onClick={() => navigate(authStepHref('/register', path))}>Регистрация</button>
          </div>
        </section>
      )
    } else {
      page = <CheckoutPage customer={customer} items={cart} onNavigate={navigate} onUnauthorized={onSessionExpired} onOrderCreated={onOrderCreated} />
    }
  }
  else if (pathname === '/register') page = <RegisterPage onNavigate={navigate} returnTo={returnTo} />
  else if (pathname === '/login') {
    page = <LoginPage onNavigate={navigate} returnTo={returnTo} onAuthenticated={setCustomer} reason={params.get('reason')} article={params.get('article')} />
  } else if (pathname === '/account') {
    page = (
      <AccountPage
        customer={customer}
        garage={garage}
        onNavigate={navigate}
        onLoggedOut={() => { setCustomer(null); setGarage([]); navigate('/') }}
        onRemoveVehicle={removeVehicle}
        onActivateVehicle={activateVehicle}
      />
    )
  } else if (pathname === '/reset') page = <ResetRequestPage onNavigate={navigate} returnTo={returnTo} />
  else if (pathname.startsWith('/reset/')) page = <ResetConfirmPage returnTo={returnTo} token={decodeURIComponent(pathname.slice('/reset/'.length))} onNavigate={navigate} />
  else if (pathname.startsWith('/verify/')) page = <VerifyPage returnTo={returnTo} token={decodeURIComponent(pathname.slice('/verify/'.length))} onNavigate={navigate} />
  else {
    page = (
      <section className="account account--empty"><h1 className="auth__title">Страница не найдена</h1><p className="auth__lead">Проверьте адрес или вернитесь на главную.</p><a className="button button--primary" href="/">На главную</a></section>
    )
  }

  return (
    <SiteShell
      customer={customer}
      sessionLoading={sessionLoading}
      activeVehicle={activeVehicle}
      cartItemsCount={cartCount(cart)}
      pathname={pathname}
      onNavigate={navigate}
    >
      <RouteBoundary key={pathname}>
        <Suspense fallback={<p className="catalog-state" role="status">Загружаем страницу…</p>}>{page}</Suspense>
      </RouteBoundary>
      {toast && <div className="site-toast" role="status" aria-atomic="true" data-tone={toast.tone}
        data-pointer={toast.pointer} data-leaving={toast.leaving}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {toast.tone === 'ok' ? <><circle cx="12" cy="12" r="9" /><path d="m8 12 2.6 2.6L16 9" /></> : <><path d="m12 3 9 17H3Z" /><path d="M12 9v4m0 3h.01" /></>}
        </svg>
        <div><strong>{toast.title}</strong><span>{toast.detail}</span></div>
      </div>}
    </SiteShell>
  )
}

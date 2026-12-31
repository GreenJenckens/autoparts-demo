import { authStepHref } from '../lib/site-navigation'
import { SiteLink } from '../components/Form'

export function CatalogGate({
  onNavigate,
  returnTo = '/catalog',
}: {
  onNavigate: (to: string) => void
  returnTo?: string
}) {
  const isPart = returnTo.startsWith('/catalog/part/')
  return (
    <section className="catalog-gate" aria-labelledby="catalog-gate-title">
      <div className="catalog-gate__card">
        <p className="eyebrow"><span className="eyebrow__dot" aria-hidden="true" />Личный кабинет</p>
        <h1 className="auth__title" id="catalog-gate-title">{isPart ? 'Войдите, чтобы открыть карточку детали' : 'Войдите, чтобы воспользоваться ИИ-подбором'}</h1>
        <p className="auth__lead">Поиск по артикулу доступен без регистрации. После входа вы вернётесь на выбранную страницу.</p>
        <div className="auth__actions">
          <SiteLink href={authStepHref('/login', returnTo)} onNavigate={onNavigate} className="button button--primary">Войти</SiteLink>
          <SiteLink href={authStepHref('/register', returnTo)} onNavigate={onNavigate} className="button button--secondary">Регистрация</SiteLink>
        </div>
      </div>
    </section>
  )
}

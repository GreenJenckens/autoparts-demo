import { Component, type ReactNode } from 'react'

/** A stale or temporarily unavailable route chunk must not blank out the site shell. */
export class RouteBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override render() {
    if (!this.state.failed) return this.props.children
    return <section className="catalog-state" role="alert">
      <h1>Не удалось открыть страницу</h1>
      <p>Проверьте соединение и попробуйте ещё раз.</p>
      <button className="button button--primary" type="button" onClick={() => window.location.reload()}>Обновить страницу</button>
    </section>
  }
}

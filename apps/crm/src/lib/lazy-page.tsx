import { Suspense, lazy, type ComponentType, type ReactElement } from 'react'

import { RouteFallback } from '../components/RouteFallback'

/**
 * Ленивая страница маршрута (code-splitting по разделам).
 *
 * - модуль раздела грузится отдельным чанком через `import()`;
 * - Suspense-фолбэк в стиле дизайн-системы (`RouteFallback`);
 * - `.preload()` сохранён для `defaultPreload: 'intent'`, но до первого рендера
 *   оболочки он НЕ ждёт чанк: иначе `router.load()` на жёсткой загрузке deep-link
 *   блокирует первый рендер и пользователь видит пустой экран вместо фолбэка.
 *   После первого рендера (`markLazyPreloadReady`) наведение на ссылку снова
 *   прогревает чанк заранее.
 *
 * Загрузка одного и того же раздела не дублируется: промис импорта кэшируется.
 */
export type LazyPageComponent = (() => ReactElement) & {
  preload: () => Promise<void>
}

/** Ставится после первого рендера оболочки CRM (см. AppShell). */
let preloadReady = false

export function markLazyPreloadReady(): void {
  preloadReady = true
}

export function lazyPage<TModule extends object>(
  importer: () => Promise<TModule>,
  exportName: keyof TModule & string,
): LazyPageComponent {
  let modulePromise: Promise<TModule> | null = null

  const load = (): Promise<TModule> => {
    if (modulePromise === null) {
      modulePromise = importer()
    }
    return modulePromise
  }

  const LazyComponent = lazy(async () => {
    const module = await load()
    const exported = (module as Record<string, unknown>)[exportName]
    if (typeof exported !== 'function') {
      throw new Error(`Ленивый раздел не экспортирует компонент «${String(exportName)}».`)
    }
    return { default: exported as ComponentType }
  })

  const Page = (() => (
    <Suspense fallback={<RouteFallback />}>
      <LazyComponent />
    </Suspense>
  )) as LazyPageComponent

  Page.preload = async () => {
    if (!preloadReady) {
      // Первый рендер не должен ждать чанки разделов: фолбэк покажет Suspense.
      return
    }
    await load()
  }

  return Page
}

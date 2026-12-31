import { useSyncExternalStore } from 'react'

/**
 * Реестр v2: до 1200 px заказы показываются карточками, на широком экране —
 * плотной таблицей. В jsdom без matchMedia возвращаем таблицу (как на desktop).
 */
const COMPACT_QUERY = '(max-width: 1199px)'

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {}
  }
  const media = window.matchMedia(COMPACT_QUERY)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

function getSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia(COMPACT_QUERY).matches
}

export function useOrdersV2Compact(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false)
}

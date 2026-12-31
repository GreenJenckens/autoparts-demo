import type { KeyboardEvent, MutableRefObject } from 'react'

/**
 * Roving tabindex для role="tab": стрелки/Home/End перемещают активную вкладку,
 * фокус остаётся в полосе вкладок. Audit defect 8.
 */
export function handleTabKeyDown(
  event: KeyboardEvent<HTMLElement>,
  index: number,
  count: number,
  onSelect: (nextIndex: number) => void,
  refs: MutableRefObject<Array<HTMLButtonElement | null>>,
): void {
  let next: number | null = null
  if (event.key === 'ArrowRight') next = (index + 1) % count
  else if (event.key === 'ArrowLeft') next = (index - 1 + count) % count
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = count - 1
  if (next === null) return
  event.preventDefault()
  onSelect(next)
  window.requestAnimationFrame(() => refs.current[next]?.focus())
}

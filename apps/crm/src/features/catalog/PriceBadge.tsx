import { cn } from '@autopartsdemo/ui'

import { safeFormatRub } from './purchase'

export interface PriceBadgeProps {
  kopecks: number
  /** Подпись над ценой: «розница» по умолчанию. */
  label?: string
  size?: 'md' | 'lg'
  className?: string
}

/** Розничная цена: всегда рубли из целых копеек, без float. */
export function PriceBadge({ kopecks, label = 'розница', size = 'lg', className }: PriceBadgeProps) {
  return (
    <span className={cn('flex flex-col items-end leading-tight', className)}>
      <span className="text-[11px] font-medium uppercase tracking-wide text-muted">{label}</span>
      <span className={cn('font-semibold tabular-nums text-text', size === 'lg' ? 'text-lg' : 'text-sm')}>
        {safeFormatRub(kopecks)}
      </span>
    </span>
  )
}

import { cn } from '../lib/cn'

const BRAND_ASSETS = {
  light: '/brand/autopartsdemo-logo-h-color-compact.svg',
  dark: '/brand/autopartsdemo-logo-h-inverse-compact.svg',
  mark: '/brand/autopartsdemo-icon-192.svg',
} as const

/** Исходные пропорции горизонтального логотипа v1.2 (1491×118, без слогана, после выравнивания машинки). */
const LOGO_WIDTH = 1491
const LOGO_HEIGHT = 118

export interface DemoMarkProps {
  className?: string
  /** Если задан — знак получает доступное имя, иначе считается декоративным. */
  title?: string
}

/**
 * Знак «AutoParts Demo» v1.2: скруглённая плитка с пульсом и автомобилем
 * (палитра «Сигнальный лист»). Квадратный PNG рассчитан на размеры 28–48 px.
 * Без `title` знак декоративный (`alt=""`, `aria-hidden`), с `title` — `img`.
 */
export function DemoMark({ className, title }: DemoMarkProps) {
  const accessible = typeof title === 'string' && title.length > 0

  return (
    <img
      src={BRAND_ASSETS.mark}
      alt={accessible ? title : ''}
      role={accessible ? 'img' : undefined}
      aria-hidden={accessible ? undefined : true}
      draggable={false}
      width={192}
      height={192}
      className={cn('size-8 shrink-0 select-none', className)}
    />
  )
}

export interface DemoLogoProps {
  className?: string
  markClassName?: string
  wordmarkClassName?: string
  size?: 'sm' | 'md' | 'lg'
  /** Показывать ли название рядом со знаком. */
  showWordmark?: boolean
}

const logoHeightClasses: Record<NonNullable<DemoLogoProps['size']>, string> = {
  // Высоты = прежние h-6/h-7/h-10 × 118/173: вордмарк и знак сохраняют прежний визуальный размер.
  sm: 'h-[16.37px]',
  md: 'h-[19.1px]',
  lg: 'h-[27.28px]',
}

const markSizeClasses: Record<NonNullable<DemoLogoProps['size']>, string> = {
  sm: 'size-7',
  md: 'size-8',
  lg: 'size-10',
}

/**
 * Логотип «AutoParts Demo» v1.2: горизонтальный лок-ап из брендбука, перекрашенный
 * в сигнальную палитру. Показываются оба варианта, CSS переключает цветной
 * (светлая тема) и инверсный (тёмная тема) по `[data-theme='dark']`.
 * Без словаря (`showWordmark={false}`) выводится квадратный знак.
 */
export function DemoLogo({
  className,
  markClassName,
  size = 'md',
  showWordmark = true,
}: DemoLogoProps) {
  if (!showWordmark) {
    return <DemoMark className={cn(markSizeClasses[size], className, markClassName)} />
  }

  return (
    <span className={cn('inline-flex shrink-0 items-center', className)}>
      <img
        src={BRAND_ASSETS.light}
        alt="AutoParts Demo"
        width={LOGO_WIDTH}
        height={LOGO_HEIGHT}
        draggable={false}
        className={cn('pulse-logo-light w-auto shrink-0 select-none', logoHeightClasses[size], markClassName)}
      />
      <img
        src={BRAND_ASSETS.dark}
        alt="AutoParts Demo"
        width={LOGO_WIDTH}
        height={LOGO_HEIGHT}
        draggable={false}
        className={cn('pulse-logo-dark w-auto shrink-0 select-none', logoHeightClasses[size], markClassName)}
      />
    </span>
  )
}

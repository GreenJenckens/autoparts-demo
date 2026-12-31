const LOGO_INVERSE = '/brand/autopartsdemo-logo-h-inverse-compact.svg'
const MARK = '/brand/autopartsdemo-icon-192.svg'

/**
 * Единый бренд для тёмных поверхностей сайта: мачты, футера и панели входа.
 * Логотип уже содержит словесный знак, поэтому текстовый дубль не нужен.
 * На узких экранах полный логотип заменяется знаком, чтобы не ломать шапку.
 */
export function Brand({
  onNavigate,
  className,
}: {
  onNavigate?: (to: string) => void
  className?: string
}) {
  const classes = ['brand', className].filter(Boolean).join(' ')
  const content = (
    <>
      <img
        className="brand__logo"
        src={LOGO_INVERSE}
        width={1491}
        height={118}
        alt=""
        draggable={false}
      />
      <img
        className="brand__mark"
        src={MARK}
        width={192}
        height={192}
        alt=""
        draggable={false}
      />
      <span className="brand__compact-name" aria-hidden="true">AutoParts Demo</span>
    </>
  )

  return (
    <a
      href="/"
      className={classes}
      aria-label="AutoParts Demo — на главную"
      onClick={onNavigate
        ? (event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
            event.preventDefault()
            onNavigate('/')
          }
        : undefined}
    >
      {content}
    </a>
  )
}

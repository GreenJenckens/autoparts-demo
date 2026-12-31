// Shared by the storefront and its mail builder. Never keep auth tokens, personal form
// values, arbitrary query strings, or external URLs in a post-login destination.
const views = new Set(['/', '/account', '/cart', '/checkout', '/catalog', '/vehicle', '/ai-selection'])
// OEM references can contain a literal slash (e.g. MANN W 610/9); canonical
// URLs encode it inside a single route component rather than adding a path level.
const plainPart = /^[\p{L}\p{N} ._()+'/&,-]{1,96}$/u

function isPart(value: string): boolean {
  return plainPart.test(value) && value.split('/').every(piece => piece !== '' && piece !== '.' && piece !== '..')
}

function cleanPart(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw)
    return isPart(decoded) ? decoded : null
  } catch { return null }
}

export function siteReturnTarget(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 1024 || !value.startsWith('/') || value.startsWith('//') ||
      /[\\#\u0000-\u001f\u007f]/u.test(value)) return null
  const q = value.indexOf('?')
  const path = q < 0 ? value : value.slice(0, q)
  if (views.has(path)) return path
  if (path === '/catalog/search') {
    const source = new URLSearchParams(q < 0 ? '' : value.slice(q + 1))
    const query = new URLSearchParams()
    for (const key of ['article', 'brand']) {
      const item = source.get(key)
      if (item && isPart(item)) query.set(key, item)
    }
    return query.size ? path + '?' + query.toString() : path
  }
  const match = /^\/catalog\/part\/([^/]+)\/([^/]+)$/u.exec(path)
  if (!match) return null
  const brand = cleanPart(match[1]!), article = cleanPart(match[2]!)
  return brand && article ? '/catalog/part/' + encodeURIComponent(brand) + '/' + encodeURIComponent(article) : null
}

export function authStepHref(step: string, value: unknown): string {
  const target = siteReturnTarget(value)
  return target ? step + '?returnTo=' + encodeURIComponent(target) : step
}

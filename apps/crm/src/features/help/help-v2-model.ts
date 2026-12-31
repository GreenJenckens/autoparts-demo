/**
 * Модель экрана «Помощь» v2: клиентский поиск по статическим разделам справки
 * и подсветка совпадений. Тексты разделов не меняются и не подменяются
 * демо-данными; поиск работает только по этой странице.
 */

export interface HelpSearchableSection {
  title: string
  description: string
  bullets: readonly string[]
  limitations: readonly string[]
  links: readonly { label: string }[]
}

/** Нормализация текста: регистр, «ё» → «е», пробелы. */
export function normalizeHelpText(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Поисковый запрос → токены (все должны встретиться в одном разделе). */
export function helpQueryTokens(query: string): string[] {
  const normalized = normalizeHelpText(query)
  return normalized ? normalized.split(' ').filter(Boolean) : []
}

/** Всё, по чему ищет справка: заголовок, описание, пункты, ограничения, ссылки. */
export function helpSectionHaystack(section: HelpSearchableSection): string {
  return normalizeHelpText(
    [
      section.title,
      section.description,
      ...section.bullets,
      ...section.limitations,
      ...section.links.map((link) => link.label),
    ].join(' '),
  )
}

export function helpSectionMatches(section: HelpSearchableSection, tokens: readonly string[]): boolean {
  if (tokens.length === 0) {
    return true
  }
  const haystack = helpSectionHaystack(section)
  return tokens.every((token) => haystack.includes(token))
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Регулярное выражение подсветки: длинные токены раньше коротких, «е» ловит
 * и «ё» (запрос «еще» подсветит «ещё»).
 */
export function helpHighlightRegex(tokens: readonly string[]): RegExp | null {
  const unique = [...new Set(tokens.filter(Boolean))].sort((a, b) => b.length - a.length)
  if (unique.length === 0) {
    return null
  }
  try {
    const source = unique.map((token) => escapeRegExp(token).replace(/е/g, '[её]')).join('|')
    return new RegExp(`(${source})`, 'gi')
  } catch {
    return null
  }
}

export interface HelpTextPart {
  text: string
  match: boolean
}

/** Текст → части с флагом совпадения; исходные символы сохраняются как есть. */
export function splitHighlightedText(text: string, tokens: readonly string[]): HelpTextPart[] {
  const regex = helpHighlightRegex(tokens)
  if (!regex || text.length === 0) {
    return [{ text, match: false }]
  }
  const parts: HelpTextPart[] = []
  let last = 0
  regex.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex += 1
      continue
    }
    if (match.index > last) {
      parts.push({ text: text.slice(last, match.index), match: false })
    }
    parts.push({ text: match[0], match: true })
    last = match.index + match[0].length
  }
  if (last < text.length) {
    parts.push({ text: text.slice(last), match: false })
  }
  return parts.length > 0 ? parts : [{ text, match: false }]
}

/** Русская форма множественного числа: 1 раздел, 2 раздела, 8 разделов. */
export function pluralRu(count: number, one: string, few: string, many: string): string {
  const mod10 = Math.abs(count) % 10
  const mod100 = Math.abs(count) % 100
  if (mod10 === 1 && mod100 !== 11) {
    return one
  }
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return few
  }
  return many
}

/** Подсказки пустого поиска — только термины, реально встречающиеся в разделах. */
export const HELP_SUGGESTIONS = ['Авито', '1С', 'документы', 'роли', 'аудит', 'сторно'] as const

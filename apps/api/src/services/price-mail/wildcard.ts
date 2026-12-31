/** Литеральный wildcard (`*` — любая последовательность) без regex; Unicode NFC. */
export function wildcardMatches(value: string, pattern: string): boolean {
  const text = value.normalize('NFC').toUpperCase();
  const rule = pattern.normalize('NFC').toUpperCase();
  let textIndex = 0;
  let ruleIndex = 0;
  let star = -1;
  let retry = 0;

  while (textIndex < text.length) {
    if (rule[ruleIndex] === text[textIndex]) {
      textIndex += 1;
      ruleIndex += 1;
    } else if (rule[ruleIndex] === '*') {
      star = ruleIndex;
      ruleIndex += 1;
      retry = textIndex;
    } else if (star !== -1) {
      ruleIndex = star + 1;
      textIndex = retry + 1;
      retry = textIndex;
    } else {
      return false;
    }
  }

  while (ruleIndex < rule.length && rule[ruleIndex] === '*') ruleIndex += 1;

  return ruleIndex === rule.length;
}

/** Фильтры не должны быть пустыми; `*`/литералы допустимы, regex-семантика не исполняется. */
export function assertMailFilter(value: string, field: string): string {
  const text = value.normalize('NFC').trim();

  if (text.length === 0 || text.length > 500) {
    throw new Error(`${field} должен быть непустой строкой до 500 символов`);
  }
  if (/[\u0000-\u001f\u007f]/u.test(text)) {
    throw new Error(`${field} содержит управляющие символы`);
  }

  return text;
}

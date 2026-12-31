/**
 * Минимальный безопасный XML-читатель для SOAP-ответов ROSSKO.
 *
 * Зависимостей нет (пакет не добавляет библиотек). Поддерживается ровно тот
 * подмножество XML, которое нужно для разбора SOAP-envelope: элементы,
 * вложенность, текстовые узлы, пространства имён через префиксы. DOCTYPE,
 * ENTITY и CDATA отклоняются, чтобы исключить XXE; неизвестные сущности
 * считаются ошибкой формата. Это контрактный разборщик: полноценная XML-
 * библиотека появится только после отдельного согласования с Лидом.
 */

export interface XmlNode {
  /** Локальное имя без префикса пространства имён. */
  readonly name: string;
  readonly children: readonly XmlNode[];
  readonly text: string;
}

interface Frame {
  readonly name: string;
  readonly children: XmlNode[];
  text: string;
}

function localName(qualified: string): string {
  const separator = qualified.lastIndexOf(':');
  return separator === -1 ? qualified : qualified.slice(separator + 1);
}

function decodeXmlText(value: string): string | null {
  if (value.includes('\u0000')) return null;
  const decoded = value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/gu, (whole, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        break;
    }
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return isScalarCodePoint(code) ? String.fromCodePoint(code) : '\u0000';
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return isScalarCodePoint(code) ? String.fromCodePoint(code) : '\u0000';
    }
    // Неизвестная сущность: не подставляем догадку.
    void whole;
    return '\u0000';
  });
  return decoded.includes('\u0000') ? null : decoded;
}

function isScalarCodePoint(code: number): boolean {
  return (
    Number.isSafeInteger(code) &&
    code > 0 &&
    code <= 0x10ffff &&
    !(code >= 0xd800 && code <= 0xdfff)
  );
}

export function parseXml(source: string): XmlNode | null {
  if (/<!DOCTYPE/iu.test(source) || /<!ENTITY/iu.test(source) || /<!\[CDATA\[/u.test(source)) {
    return null;
  }
  const text = source
    .replace(/<\?[\s\S]*?\?>/gu, '')
    .replace(/<!--[\s\S]*?-->/gu, '');
  const token = /<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^"'>])*?)(\/?)>/gu;
  const stack: Frame[] = [];
  let root: XmlNode | null = null;
  let roots = 0;
  let failed = false;
  let cursor = 0;

  const complete = (frame: Frame): void => {
    const decoded = decodeXmlText(frame.text);
    if (decoded === null) {
      failed = true;
      return;
    }
    const node: XmlNode = { name: frame.name, children: frame.children, text: decoded.trim() };
    if (stack.length === 0) {
      root = node;
      roots += 1;
    } else {
      stack[stack.length - 1]?.children.push(node);
    }
  };

  for (;;) {
    const match = token.exec(text);
    const chunk = text.slice(cursor, match === null ? text.length : match.index);
    if (stack.length > 0) {
      const frame = stack[stack.length - 1];
      if (frame !== undefined) frame.text += chunk;
    } else if (chunk.trim().length > 0) {
      return null; // текст вне корневого элемента
    }
    if (match === null) break;
    cursor = token.lastIndex;

    const closing = match[1] === '/';
    const name = localName(match[2] ?? '');
    const selfClosing = (match[4] ?? '') === '/';
    if (name.length === 0) return null;

    if (closing) {
      const frame = stack.pop();
      if (frame === undefined || frame.name !== name) return null;
      complete(frame);
      if (failed) return null;
    } else if (selfClosing) {
      stack.push({ name, children: [], text: '' });
      const frame = stack.pop();
      if (frame === undefined) return null;
      complete(frame);
      if (failed) return null;
    } else {
      stack.push({ name, children: [], text: '' });
    }
    if (roots > 1) return null;
  }

  if (failed || stack.length !== 0 || roots !== 1) return null;
  return root;
}

export function findChild(node: XmlNode | undefined, name: string): XmlNode | undefined {
  if (node === undefined) return undefined;
  return node.children.find((child) => child.name === name);
}

export function findChildren(node: XmlNode | undefined, name: string): readonly XmlNode[] {
  if (node === undefined) return [];
  return node.children.filter((child) => child.name === name);
}

/** Текст дочернего элемента; null — элемента нет или он пуст. */
export function childText(
  node: XmlNode | undefined,
  name: string,
  maximum: number,
  required = false,
): string | null {
  const child = findChild(node, name);
  if (child === undefined || child.children.length > 0) {
    if (required) throw new XmlShapeError(`Отсутствует или повреждён элемент ${name}.`);
    return null;
  }
  const value = child.text;
  if (value.length > maximum) throw new XmlShapeError(`Элемент ${name} превышает допустимый размер.`);
  if (required && value.length === 0) throw new XmlShapeError(`Пустой обязательный элемент ${name}.`);
  return value.length === 0 ? null : value;
}

export class XmlShapeError extends Error {
  override readonly name = 'XmlShapeError';
}

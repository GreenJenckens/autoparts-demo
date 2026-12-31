import { describe, expect, it } from 'vitest';

import { wildcardMatches } from './wildcard.js';
import { buildStoredZip, PRICE_CSV } from '../../test/price-mail-fixtures.js';
import { extractZipEntries } from './zip.js';
import { parseEml } from './mime.js';
import { buildEml } from '../../test/price-mail-fixtures.js';

describe('литеральные фильтры (без regex)', () => {
  it('`*` — полный wildcard; спецсимволы regex буквальны', () => {
    expect(wildcardMatches('Прайс РОССКО 11.2026', 'Прайс *')).toBe(true);
    expect(wildcardMatches('прайс росс ко', 'Прайс *')).toBe(true);
    expect(wildcardMatches('Прайс', 'Прайс *')).toBe(false);
    expect(wildcardMatches('price-rossko.csv', 'price*.csv')).toBe(true);
    expect(wildcardMatches('a.b', '.*')).toBe(false);
    expect(wildcardMatches('.*', '.*')).toBe(true);
    expect(wildcardMatches('anything', '*')).toBe(true);
  });
});

describe('MIME .eml: вложения и заголовки', () => {
  it('разбирает CSV-вложение, From/Subject/дату', () => {
    const eml = buildEml({
      from: 'Prices <prices@rossko.example>',
      subject: '=?UTF-8?B?0J/RgNCw0LnRgSDRgNC+0YHRgdC60L4=?=',
      date: new Date('2026-11-08T09:30:00Z'),
      attachments: [{ filename: 'price-rossko.csv', content: PRICE_CSV, contentType: 'text/csv' }],
    });
    const parsed = parseEml(eml);

    expect(parsed.from).toBe('prices@rossko.example');
    expect(parsed.subject).toBe('Прайс росско');
    expect(parsed.date?.toISOString()).toBe('2026-11-08T09:30:00.000Z');
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]?.filename).toBe('price-rossko.csv');
    expect(parsed.attachments[0]?.content.toString('utf8')).toContain('MAIL-1');
  });

  it('несколько вложений, HTML-тело инертно, письмо без вложений', () => {
    const eml = buildEml({
      from: 'prices@rossko.example',
      subject: 'Прайс',
      htmlBody: '<script>alert(1)</script><b>Прайс</b>',
      attachments: [
        { filename: 'a.csv', content: Buffer.from('a;b\n1;2'), contentType: 'text/csv' },
        { filename: 'b.txt', content: Buffer.from('text'), contentType: 'text/plain' },
      ],
    });
    const parsed = parseEml(eml);

    expect(parsed.attachments.map((attachment) => attachment.filename)).toEqual(['a.csv', 'b.txt']);
    expect(parsed.attachments[0]?.content.toString('utf8')).toContain('1;2');

    const empty = parseEml(buildEml({ from: 'x@y.example', subject: 'Без вложений' }));
    expect(empty.attachments).toHaveLength(0);
  });
});

describe('ZIP-вложение: один файл, CRC, safety', () => {
  it('извлекает один/два файла', () => {
    const zip = buildStoredZip([
      { name: 'price.csv', content: PRICE_CSV },
      { name: 'readme.txt', content: Buffer.from('ok') },
    ]);
    const entries = extractZipEntries(zip);

    expect(entries.map((entry) => entry.name)).toEqual(['price.csv', 'readme.txt']);
    expect(entries[0]?.data.toString('utf8')).toContain('MAIL-2');
  });

  it('отвергает путь вне архива, вложенный архив и битый CRC', () => {
    expect(() => extractZipEntries(buildStoredZip([{ name: '../evil.csv', content: Buffer.from('x') }]))).toThrow(
      'недопустимое имя',
    );
    expect(() => extractZipEntries(buildStoredZip([{ name: 'inner.zip', content: Buffer.from('x') }]))).toThrow(
      'Вложенные архивы',
    );

    const zip = buildStoredZip([{ name: 'price.csv', content: Buffer.from('hello') }]);
    const corrupted = Buffer.from(zip);
    const dataOffset = corrupted.indexOf(Buffer.from('hello'));
    corrupted[dataOffset] = 'X'.charCodeAt(0);
    expect(() => extractZipEntries(corrupted)).toThrow('CRC');
  });

  it('ZIP двумя файлами для одного шаблона — кандидаты видны вызывающему', () => {
    const zip = buildStoredZip([
      { name: 'price-a.csv', content: PRICE_CSV },
      { name: 'price-b.csv', content: PRICE_CSV },
    ]);
    const entries = extractZipEntries(zip);
    const matching = entries.filter((entry) => /^price-.*\.csv$/u.test(entry.name));

    expect(matching).toHaveLength(2);
  });
});

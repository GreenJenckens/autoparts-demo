import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import { PriceFileError } from './limits.js';
import {
  applyPriceMapping,
  createPriceMappingCursor,
  parsePriceKopecks,
  type PriceMapping,
} from './mapping.js';
import {
  decodePriceText,
  parseDelimited,
  parseHtmlTable,
  parsePriceFile,
  parseXlsx,
  streamPriceFile,
  parseXml,
} from './parsers.js';

function expectPriceError(fn: () => unknown, fragment: string): void {
  try {
    fn();
    throw new Error('Ожидалась ошибка разбора прайса');
  } catch (error) {
    expect(error).toBeInstanceOf(PriceFileError);
    expect((error as Error).message).toContain(fragment);
  }
}

describe('CSV/TXT: разделители, кавычки, CRLF и лимиты', () => {
  it('разбирает кавычки и escaped-кавычки, определяет ; автоматически', () => {
    const parsed = parseDelimited('Артикул;Бренд;Описание\r\n"AB-1";"BOSCH";"Фильтр ""премиум"""\r\nAB-2;MANN;Колодка\r\n');

    expect(parsed.delimiter).toBe(';');
    expect(parsed.rows).toEqual([
      ['Артикул', 'Бренд', 'Описание'],
      ['AB-1', 'BOSCH', 'Фильтр "премиум"'],
      ['AB-2', 'MANN', 'Колодка'],
    ]);
  });

  it('поддерживает нужный разделитель и LF', () => {
    const parsed = parseDelimited('a,b,c\n1,2,3\n', ',');

    expect(parsed.rows).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
  });

  it('честно падает на незакрытой кавычке и HTML вместо CSV', () => {
    expectPriceError(() => parseDelimited('a;b\n"x;y', ';'), 'кавычек');
    expectPriceError(() => parseDelimited('<!doctype html><html><body>x</body></html>', ';'), 'HTML/XML');
  });
});

describe('кодировки', () => {
  it('декодирует CP1251 явно и авто (невалидный UTF-8)', () => {
    const cp1251 = Buffer.from([0x41, 0x72, 0x74, 0xd0, 0xf0, 0xe8, 0xea, 0xf3, 0xeb]); // Артикул (A + 8 bytes)
    const explicit = decodePriceText(cp1251, 'cp1251');
    expect(explicit.encoding).toBe('cp1251');
    expect(explicit.text.startsWith('A')).toBe(true);

    const auto = decodePriceText(cp1251, 'auto');
    expect(auto.encoding).toBe('cp1251');
    expect(auto.text).not.toContain('\uFFFD');
  });

  it('декодирует UTF-16LE с BOM и снимает BOM', () => {
    const bytes = Buffer.from('\uFEFFАртикул;Цена\nA-1;10,00', 'utf16le');
    const decoded = decodePriceText(bytes, 'auto');

    expect(decoded.encoding).toBe('utf-16le');
    expect(decoded.text.startsWith('Артикул')).toBe(true);
  });
});

describe('XLSX: сохранённые значения вместо формул', () => {
  it('читает лист по имени, числа и результат формулы', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Прайс');
    sheet.addRow(['Артикул', 'Бренд', 'Цена', 'Формула']);
    sheet.addRow(['X-1', 'BOSCH', 1234.56, { formula: 'B2*2', result: 2469.12 }]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

    const parsed = await parseXlsx(buffer, 'Прайс');

    expect(parsed.sheet).toBe('Прайс');
    expect(parsed.rows[0]).toEqual(['Артикул', 'Бренд', 'Цена', 'Формула']);
    expect(parsed.rows[1]).toEqual(['X-1', 'BOSCH', '1234.56', '2469.12']);
  });

  it('при нескольких листах требует имя листа; XLS отклоняется', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Первый').addRow(['a']);
    workbook.addWorksheet('Второй').addRow(['b']);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

    await expect(parseXlsx(buffer, null)).rejects.toBeInstanceOf(PriceFileError);
    await expect(parseXlsx(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), null)).rejects.toBeInstanceOf(
      PriceFileError,
    );
  });
});

describe('XLSX: регрессия маленьких книг (гонка WorkbookReader)', () => {
  it('стабильно читает книги из 1 и 4 строк: parseXlsx, parsePriceFile, streamPriceFile', async () => {
    async function workbookBuffer(rows: readonly (readonly string[])[]): Promise<Buffer> {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Прайс');
      for (const row of rows) sheet.addRow(row);

      return Buffer.from(await workbook.xlsx.writeBuffer());
    }

    const oneRow = await workbookBuffer([['Артикул', 'Цена', 'Остаток']]);
    const fourRows = [
      ['Артикул', 'Цена', 'Остаток'],
      ['A-1', '10.00', '1'],
      ['A-2', '20.00', '2'],
      ['A-3', '30.00', '3'],
    ];
    const fourRowsBuffer = await workbookBuffer(fourRows);

    // Гонка unzipper/ExcelJS проявлялась не каждый запуск: повторяем чтение,
    // чтобы регрессия воспроизводилась надёжно.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(parseXlsx(oneRow, 'Прайс')).resolves.toEqual({
        sheet: 'Прайс',
        rows: [['Артикул', 'Цена', 'Остаток']],
      });

      await expect(parsePriceFile(fourRowsBuffer, 'price.xlsx')).resolves.toMatchObject({
        format: 'xlsx',
        sheet: 'Прайс',
        rows: fourRows,
      });

      const streamed: string[][] = [];
      const info = await streamPriceFile(fourRowsBuffer, 'price.xlsx', { format: 'xlsx' }, (row, rowIndex) => {
        streamed.push([...row]);
        return rowIndex === 2 ? false : undefined;
      });

      expect(info).toMatchObject({ format: 'xlsx', sheet: 'Прайс', scannedRows: 3 });
      expect(streamed).toEqual(fourRows.slice(0, 3));
    }
  });
});

describe('XML: явный путь повторяющейся записи', () => {
  it('разбирает плоские записи и получает колонки из полей', () => {
    const xml = `<?xml version="1.0"?><catalog><item><article>A-1</article><brand>BOSCH</brand><price>10.50</price></item><item><article>A-2</article><brand>MANN</brand><price>20,00</price></item></catalog>`;
    const parsed = parseXml(xml, 'catalog/item');

    expect(parsed.columns).toEqual(['article', 'brand', 'price']);
    expect(parsed.rows).toEqual([
      ['A-1', 'BOSCH', '10.50'],
      ['A-2', 'MANN', '20,00'],
    ]);
  });

  it('запрещает DTD/сущности, вложенность и неверный путь', () => {
    expectPriceError(
      () => parseXml('<?xml version="1.0"?><!DOCTYPE x><catalog><item><a>1</a></item></catalog>', 'catalog/item'),
      'DTD',
    );
    expectPriceError(
      () => parseXml('<catalog><item><a><b>1</b></a></item></catalog>', 'catalog/item'),
      'плоско',
    );
    expectPriceError(() => parseXml('<catalog></catalog>', 'catalog/item'), 'не найдено');
  });
});

describe('HTML-таблица: инертная, без script/colspan', () => {
  it('разбирает плоскую таблицу, пропускает script/style и декодирует сущности', () => {
    const html = `
      <html><body>
        <table><tr><th>Артикул</th><th>Цена</th></tr>
          <tr><td><span>A-1</span></td><td>10&nbsp;500,50</td></tr>
          <tr><td>A&2</td><td>20.00</td></tr>
        </table>
        <script>alert('x')</script>
      </body></html>`;
    const parsed = parseHtmlTable(html, 1);

    expect(parsed.rows).toEqual([
      ['Артикул', 'Цена'],
      ['A-1', '10 500,50'],
      ['A&2', '20.00'],
    ]);
  });

  it('запрещает объединённые ячейки и отсутствие таблицы', () => {
    expectPriceError(
      () => parseHtmlTable('<table><tr><td colspan="2">x</td></tr></table>', 1),
      'Объединённые',
    );
    expectPriceError(() => parseHtmlTable('<div>нет таблицы</div>', 1), 'таблица');
  });
});

describe('цена → копейки без float', () => {
  it('точные десятичные строки', () => {
    expect(parsePriceKopecks('1 234,56')).toBe(123_456);
    expect(parsePriceKopecks('1234.56')).toBe(123_456);
    expect(parsePriceKopecks('1,234.56')).toBe(123_456);
    expect(parsePriceKopecks('0')).toBe(0);
    expect(parsePriceKopecks('12,3')).toBe(1_230);
    expect(parsePriceKopecks('999.90')).toBe(99_990);
    expect(parsePriceKopecks(1234.56)).toBe(123_456);
  });

  it('не превращает некорректную цену в ноль', () => {
    expect(parsePriceKopecks('')).toBeNull();
    expect(parsePriceKopecks('  ')).toBeNull();
    expect(parsePriceKopecks('-5')).toBeNull();
    expect(parsePriceKopecks('12.345')).toBeNull();
    expect(parsePriceKopecks('abc')).toBeNull();
    expect(parsePriceKopecks(Number.NaN)).toBeNull();
  });
});

describe('applyPriceMapping: колонки, бренд, ошибки строк', () => {
  const rows = [
    ['Артикул', 'Бренд', 'Наименование', 'Цена', 'Срок', 'Остаток'],
    ['A-1', 'BOSCH', 'Фильтр', '1 234,56', '2', '5'],
    ['A-2', 'MANN', 'Колодка', '999.90', '3', '10-20'],
    ['BAD', 'BOSCH', 'Плохая', 'abc', '1', '1'],
  ];

  const mapping: PriceMapping = {
    article: { name: 'Артикул' },
    brand: { name: 'Бренд' },
    price: { name: 'Цена' },
    name: { name: 'Наименование' },
    deliveryDays: { name: 'Срок' },
    quantity: { name: 'Остаток' },
  };

  it('валидные строки, ошибки по строкам, количества-диапазоны', () => {
    const result = applyPriceMapping(rows, mapping);

    expect(result.validCount).toBe(2);
    expect(result.totalDataRows).toBe(3);
    expect(result.errorCount).toBe(1);
    expect(result.offers[0]).toMatchObject({
      brand: 'BOSCH',
      article: 'A-1',
      priceKopecks: 123_456,
      deliveryDays: 2,
      quantity: 5,
    });
    expect(result.offers[1]).toMatchObject({ article: 'A-2', quantity: 10 });
    expect(result.errors[0]).toMatchObject({ row: 4, field: 'price' });
  });

  it('fixedBrand и колонки по индексам; нулевой заголовок', () => {
    const result = applyPriceMapping(
      [
        ['A-1', '10,00'],
        ['A-2', '20,00'],
      ],
      {
        headerRow: 0,
        article: { index: 0 },
        price: { index: 1 },
        fixedBrand: 'BOSCH',
      },
    );

    expect(result.validCount).toBe(2);
    expect(result.offers.map((offer) => offer.brand)).toEqual(['BOSCH', 'BOSCH']);
  });

  it('ошибки mapping: нет бренда, неизвестная колонка', () => {
    expectPriceError(
      () => applyPriceMapping(rows, { article: { name: 'Артикул' }, price: { name: 'Цена' } }),
      'бренда',
    );
    expectPriceError(
      () =>
        applyPriceMapping(rows, {
          article: { name: 'Нет такой' },
          brand: { name: 'Бренд' },
          price: { name: 'Цена' },
        }),
      'не найдена',
    );
  });
});

describe('parsePriceFile: формат и лимиты', () => {
  it('определяет CSV по расширению и XLSX по магии', async () => {
    const csv = Buffer.from('a;b\n1;2\n');
    const parsed = await parsePriceFile(csv, 'price.csv');

    expect(parsed.format).toBe('csv');
    expect(parsed.rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);

    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Лист').addRow(['a', 'b']);
    const xlsx = Buffer.from(await workbook.xlsx.writeBuffer());
    const parsedXlsx = await parsePriceFile(xlsx, 'price.xlsx');

    expect(parsedXlsx.format).toBe('xlsx');
    expect(parsedXlsx.rows[0]).toEqual(['a', 'b']);
  });

  it('пустой файл — ошибка', async () => {
    await expect(parsePriceFile(Buffer.alloc(0), 'empty.csv')).rejects.toBeInstanceOf(PriceFileError);
  });
});


describe('streamPriceFile: bounded XLSX и mapping cursor', () => {
  async function workbookBuffer(rows: readonly (readonly (string | number)[])[]): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Прайс');
    for (const row of rows) sheet.addRow(row);

    return Buffer.from(await workbook.xlsx.writeBuffer());
  }

  it('отдаёт XLSX-строки по одной и останавливается по false', async () => {
    const buffer = await workbookBuffer([
      ['Артикул', 'Бренд', 'Цена'],
      ['A-1', 'BOSCH', '10.00'],
      ['A-2', 'MANN', '20.00'],
      ['A-3', 'BOSCH', '30.00'],
    ]);
    const rows: string[][] = [];
    const info = await streamPriceFile(buffer, 'price.xlsx', { format: 'xlsx' }, async (row, index) => {
      rows.push([...row]);
      return index >= 1 ? false : undefined;
    });

    expect(info).toMatchObject({ format: 'xlsx', sheet: 'Прайс', scannedRows: 2 });
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual(['A-1', 'BOSCH', '10.00']);
  });

  it('пустой лист и лишние колонки — PriceFileError', async () => {
    const empty = await workbookBuffer([]);
    await expect(parseXlsx(empty, 'Прайс')).rejects.toThrow('не содержит строк');

    const wide = await workbookBuffer([
      Array.from({ length: 65 }, (_value, index) => `c${index + 1}`),
      Array.from({ length: 65 }, () => 'x'),
    ]);
    await expect(parseXlsx(wide, 'Прайс')).rejects.toThrow('больше 64 колонок');
  });

  it('mapping cursor без заголовка и с заголовком даёт те же счётчики/офферы', async () => {
    const csv = [
      ['Артикул', 'Бренд', 'Цена'],
      ['A-1', 'BOSCH', '10.00'],
      ['A-2', 'MANN', '20.00'],
      ['BAD', 'BOSCH', 'oops'],
    ];
    const mapping: PriceMapping = {
      headerRow: 1,
      article: { name: 'Артикул' },
      brand: { name: 'Бренд' },
      price: { name: 'Цена' },
    };
    const cursor = createPriceMappingCursor(mapping);
    const offers = [];
    for (let index = 0; index < csv.length; index += 1) {
      const result = cursor.consume(csv[index]!, index);
      if (result?.offer !== undefined) offers.push(result.offer);
    }
    cursor.finish();

    const expected = applyPriceMapping(csv, mapping);
    expect(offers).toEqual(expected.offers);
    expect(cursor.totalDataRows).toBe(expected.totalDataRows);
    expect(cursor.validCount).toBe(expected.validCount);
    expect(cursor.errorCount).toBe(expected.errorCount);

    const noHeader = createPriceMappingCursor({
      headerRow: 0,
      article: { index: 0 },
      price: { index: 1 },
      fixedBrand: 'BOSCH',
    });
    const first = noHeader.consume(['A-10', '99,90'], 0);
    noHeader.finish();
    expect(first?.offer).toMatchObject({ article: 'A-10', brand: 'BOSCH', priceKopecks: 9_990 });
  });
});

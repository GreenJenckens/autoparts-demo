import type { DocumentFormat } from '@autopartsdemo/db';
import {
  AlignmentType,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import ExcelJS from 'exceljs';

export interface RenderableDocument {
  readonly templateCode: string;
  readonly templateName: string;
  readonly snapshot: Record<string, unknown>;
}

export interface DocumentRenderer {
  render(format: DocumentFormat, document: RenderableDocument): Promise<Buffer>;
}

/** Ошибка рендера: файл/успех не подменяются заглушкой. */
export class RenderFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RenderFailedError';
  }
}

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
}

function asArray(value: unknown): Json[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

function text(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

function escapeHtml(value: unknown): string {
  return text(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function money(value: unknown): string {
  const numeric = typeof value === 'number' ? value : Number(value);

  if (!Number.isFinite(numeric)) return '';

  const rubles = Math.trunc(numeric / 100);
  const kopecks = Math.abs(numeric % 100);

  return `${rubles.toLocaleString('ru-RU')},${String(kopecks).padStart(2, '0')} ₽`;
}

interface TableModel {
  readonly title: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly totals?: readonly string[];
}

function buildTable(snapshot: Json): TableModel {
  const receipt = asRecord(snapshot.receipt);
  const issue = asRecord(snapshot.issue);
  const refund = asRecord(snapshot.refund);
  const report = asRecord(snapshot.report_sales ?? snapshot);
  const rows = asArray(report.rows);

  if (Object.keys(receipt).length > 0) {
    const items = asArray(receipt.items);
    const hasPurchase = items.some((item) => item.purchasePriceKopecks !== undefined);
    const columns = ['Бренд', 'Артикул', 'Наименование', 'Ожидается', 'Принято', ...(hasPurchase ? ['Закупка'] : [])];

    return {
      title: 'Позиции приёмки',
      columns,
      rows: items.map((item) => [
        text(item.brand),
        text(item.article),
        text(item.name),
        text(item.qtyExpected),
        text(item.qtyReceived),
        ...(hasPurchase ? [money(item.purchasePriceKopecks)] : []),
      ]),
    };
  }

  if (Object.keys(issue).length > 0) {
    return {
      title: 'Позиции выдачи',
      columns: ['Бренд', 'Артикул', 'Наименование', 'Кол-во', 'Цена', 'Сумма'],
      rows: asArray(issue.items).map((item) => [
        text(item.brand),
        text(item.article),
        text(item.name),
        text(item.qty),
        money(item.retailPriceKopecks),
        money(item.sumKopecks),
      ]),
    };
  }

  if (Object.keys(refund).length > 0) {
    return {
      title: 'Возврат денежных средств',
      columns: ['Показатель', 'Значение'],
      rows: [
        ['Сумма возврата', money(refund.amountKopecks)],
        ['Основание', text(refund.reason)],
        ['Способ', text(refund.paymentMethod)],
      ],
    };
  }

  if (rows.length > 0) {
    return {
      title: 'Продажи за период',
      columns: ['Дата', 'Заказ', 'Бренд', 'Артикул', 'Наименование', 'Кол-во', 'Цена', 'Сумма'],
      rows: rows.map((row) => [
        text(row.date),
        text(row.orderNumber),
        text(row.brand),
        text(row.article),
        text(row.name),
        text(row.qty),
        money(row.retailPriceKopecks),
        money(row.sumKopecks),
      ]),
      totals: [
        'Итого',
        '',
        '',
        '',
        text(asRecord(asRecord(snapshot).totals).qty),
        '',
        '',
        money(asRecord(asRecord(snapshot).totals).sumKopecks),
      ],
    };
  }

  const order = asRecord(snapshot.order);
  return {
    title: 'Позиции заказа',
    columns: ['Бренд', 'Артикул', 'Наименование', 'Кол-во', 'Цена', 'Сумма'],
    rows: asArray(order.items).map((item) => [
      text(item.brand),
      text(item.article),
      text(item.name),
      text(item.qty),
      money(item.retailPriceKopecks),
      money(item.sumKopecks),
    ]),
    totals: ['Итого', '', '', '', '', money(order.totalRetailKopecks)],
  };
}

function headerLines(snapshot: Json, documentName: string): string[] {
  const company = asRecord(snapshot.company);
  const lines = [text(company.name)];
  if (text(company.inn)) lines.push(`ИНН: ${text(company.inn)}`);
  lines.push(documentName);
  lines.push(`Документ № ${text(snapshot.documentNumber)} от ${text(snapshot.generatedAt)}`);
  return lines;
}

function summaryLines(snapshot: Json): string[] {
  const order = asRecord(snapshot.order);
  const lines: string[] = [];

  if (Object.keys(order).length > 0) {
    const client = asRecord(order.client);
    lines.push(
      `Заказ № ${text(order.number)}, статус: ${text(order.status)}, клиент: ${text(client.name)}, тел.: ${text(client.phone)}`,
    );
    const payment = asRecord(order.payment);
    if (Object.keys(payment).length > 0) {
      lines.push(
        `Оплачено: ${money(payment.paid)}, возвращено: ${money(payment.refunded)}, баланс: ${money(payment.balance)}, статус оплаты: ${text(payment.status)}`,
      );
      if (money(payment.balance) !== '0,00 ₽') {
        lines.push('Черновик: оплата не подтверждена в полном объёме.');
      }
    }
  }

  const receipt = asRecord(snapshot.receipt);
  if (Object.keys(receipt).length > 0) {
    lines.push(`Приёмка: ${text(receipt.status)}`);
  }

  const issue = asRecord(snapshot.issue);
  if (Object.keys(issue).length > 0) {
    lines.push(`Выдача № ${text(issue.number)} от ${text(issue.createdAt)}`);
  }

  const refund = asRecord(snapshot.refund);
  if (Object.keys(refund).length > 0) {
    lines.push(`Возврат № ${text(refund.number)} от ${text(refund.createdAt)}`);
  }

  const period = asRecord(snapshot.period);
  if (Object.keys(period).length > 0) {
    lines.push(`Период: ${text(period.from)} — ${text(period.to)}`);
  }

  return lines;
}

function buildHtml(document: RenderableDocument, snapshot: Json): string {
  const table = buildTable(snapshot);
  const header = headerLines(snapshot, document.templateName);
  const summary = summaryLines(snapshot);
  const head = header
    .map(
      (line, index) =>
        `<div class="${index === 0 ? 'company' : 'meta'}">${escapeHtml(line)}</div>`,
    )
    .join('');
  const summaryHtml = summary.map((line) => `<p>${escapeHtml(line)}</p>`).join('');
  const tableHtml = `
    <h2>${escapeHtml(table.title)}</h2>
    <table>
      <thead><tr>${table.columns.map((column) => `<th>${escapeHtml(column)}</th>`).join('')}</tr></thead>
      <tbody>${table.rows
        .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`)
        .join('')}</tbody>
      ${
        table.totals === undefined
          ? ''
          : `<tfoot><tr>${table.totals
              .map((cell) => `<th>${escapeHtml(cell)}</th>`)
              .join('')}</tr></tfoot>`
      }
    </table>`;

  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${escapeHtml(
    document.templateName,
  )}</title><style>
    body { font-family: Arial, sans-serif; font-size: 12px; color: #111; padding: 24px; }
    .company { font-size: 18px; font-weight: 700; margin-bottom: 4px; }
    .meta { margin-bottom: 2px; }
    h1 { font-size: 16px; margin: 16px 0 8px; }
    h2 { font-size: 13px; margin: 16px 0 8px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { border: 1px solid #999; padding: 4px 6px; text-align: left; vertical-align: top; }
    tfoot th { background: #f2f2f2; }
    .note { margin-top: 16px; color: #555; font-size: 11px; }
  </style></head><body>
    ${head}
    <h1>${escapeHtml(document.templateName)}</h1>
    ${summaryHtml}
    ${tableHtml}
    <p class="note">Документ сформирован автоматически. Печать не выполняет оплату, отгрузку и фискальную операцию.</p>
  </body></html>`;
}

async function renderPdf(document: RenderableDocument, snapshot: Json): Promise<Buffer> {
  try {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });

    try {
      const page = await browser.newPage();
      await page.setContent(buildHtml(document, snapshot), { waitUntil: 'load' });
      const pdf = await page.pdf({ format: 'A4', printBackground: true });
      return Buffer.from(pdf);
    } finally {
      await browser.close();
    }
  } catch (error) {
    throw new RenderFailedError(
      `PDF-рендерер недоступен: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function renderDocx(document: RenderableDocument, snapshot: Json): Promise<Buffer> {
  try {
    const table = buildTable(snapshot);
    const header = headerLines(snapshot, document.templateName);
    const summary = summaryLines(snapshot);
    const children = [
      ...header.map(
        (line, index) =>
          new Paragraph({
            children: [new TextRun({ text: line, bold: index === 0, size: index === 0 ? 28 : 22 })],
            heading: index === 0 ? HeadingLevel.HEADING_1 : undefined,
          }),
      ),
      ...summary.map((line) => new Paragraph({ children: [new TextRun({ text: line })] })),
      new Paragraph({
        children: [new TextRun({ text: table.title, bold: true })],
        spacing: { before: 240, after: 120 },
      }),
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: table.columns.map(
              (column) =>
                new TableCell({
                  children: [new Paragraph({ children: [new TextRun({ text: column, bold: true })] })],
                }),
            ),
          }),
          ...table.rows.map(
            (row) =>
              new TableRow({
                children: row.map(
                  (cell) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: cell })] })] }),
                ),
              }),
          ),
          ...(table.totals === undefined
            ? []
            : [
                new TableRow({
                  children: table.totals.map(
                    (cell) =>
                      new TableCell({
                        children: [new Paragraph({ children: [new TextRun({ text: cell, bold: true })] })],
                      }),
                  ),
                }),
              ]),
        ],
      }),
      new Paragraph({
        alignment: AlignmentType.LEFT,
        spacing: { before: 240 },
        children: [
          new TextRun({
            text: 'Документ сформирован автоматически. Печать не выполняет оплату, отгрузку и фискальную операцию.',
            italics: true,
            size: 18,
          }),
        ],
      }),
    ];

    const built = new Document({ sections: [{ children }] });
    return Buffer.from(await Packer.toBuffer(built));
  } catch (error) {
    throw new RenderFailedError(
      `DOCX-рендерер недоступен: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function renderXlsx(document: RenderableDocument, snapshot: Json): Promise<Buffer> {
  try {
    const table = buildTable(snapshot);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'AutoPartsDemo CRM Next';
    const sheet = workbook.addWorksheet('Документ');
    const header = headerLines(snapshot, document.templateName);

    for (const line of header) {
      sheet.addRow([line]);
    }

    for (const line of summaryLines(snapshot)) {
      sheet.addRow([line]);
    }

    sheet.addRow([]);
    sheet.addRow([table.title]);
    const headerRow = sheet.addRow([...table.columns]);
    headerRow.font = { bold: true };

    for (const row of table.rows) {
      sheet.addRow([...row]);
    }

    if (table.totals !== undefined) {
      sheet.addRow([...table.totals]);
    }

    sheet.addRow([]);
    sheet.addRow(['Документ сформирован автоматически. Печать не выполняет оплату, отгрузку и фискальную операцию.']);
    sheet.columns.forEach((column) => {
      column.width = 22;
    });

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  } catch (error) {
    throw new RenderFailedError(
      `XLSX-рендерер недоступен: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Реальный рендерер: Playwright Chromium (PDF), docx, exceljs. */
export function createDocumentRenderer(): DocumentRenderer {
  return {
    async render(format: DocumentFormat, document: RenderableDocument): Promise<Buffer> {
      const snapshot = asRecord(document.snapshot);

      if (format === 'pdf') return renderPdf(document, snapshot);
      if (format === 'docx') return renderDocx(document, snapshot);
      return renderXlsx(document, snapshot);
    },
  };
}

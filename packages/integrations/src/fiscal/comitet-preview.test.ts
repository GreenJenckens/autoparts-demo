/**
 * Тесты чистого построителя предпросмотра чека КОМТЕТ (срез 10B1, task-42).
 * Без сети, БД и секретов: только вход → предпросмотр и детерминированный хеш.
 */

import { describe, expect, it } from 'vitest';
import type { KomtetPreview, KomtetPreviewInput, KomtetVat } from './comitet-preview';
import {
  KOMTET_SNO_VALUES,
  KOMTET_VAT_RATES,
  buildKomtetReceiptPreview,
  canonicalizeKomtetPreview,
  komtetPreviewHash,
} from './comitet-preview';
import { buildKomtetReceiptPreview as buildFromPackageIndex } from '../index';

const INN10 = '5501234567';
const INN12 = '550123456789';
const FULL_TOTAL = 350_000; // 2 × 125050 + 99900

function validInput(overrides: Partial<KomtetPreviewInput> = {}): KomtetPreviewInput {
  return {
    purpose: 'payment',
    paymentMethod: 'full_payment',
    lines: [
      {
        orderLineId: 'line-1',
        name: 'Фильтр масляный',
        article: 'OC47',
        brand: 'MANN',
        qty: 2,
        priceKopecks: 125_050,
        vat: '20',
      },
      {
        orderLineId: 'line-2',
        name: 'Колодки тормозные',
        article: '0986AB',
        brand: 'BOSCH',
        qty: 1,
        priceKopecks: 99_900,
        vat: '20',
      },
    ],
    payments: [{ method: 'cash', amountKopecks: FULL_TOTAL }],
    allocations: [
      { orderLineId: 'line-1', amountKopecks: 250_100 },
      { orderLineId: 'line-2', amountKopecks: 99_900 },
    ],
    recipient: { email: 'buyer@example.com', phone: null },
    print: false,
    company: { paymentAddress: 'Примероград · Демо-магазин', inn: INN10, sno: 1 },
    ...overrides,
  };
}

function hasIssue(preview: KomtetPreview, fragment: string): boolean {
  return preview.issues.some((issue) => issue.includes(fragment));
}

function expectCanSend(preview: KomtetPreview, expected: boolean): void {
  expect(preview.canSend).toBe(expected);
  if (expected) expect(preview.issues).toEqual([]);
  else expect(preview.issues.length).toBeGreaterThan(0);
}

describe('валидный чек и точные копейки', () => {
  it('собирает чек без issues: суммы позиций/оплат/распределения совпадают', () => {
    const preview = buildKomtetReceiptPreview(validInput());
    expectCanSend(preview, true);
    expect(preview).toMatchObject({
      previewVersion: 1,
      purpose: 'payment',
      paymentMethod: 'full_payment',
      currency: 'RUB',
      totalKopecks: FULL_TOTAL,
      print: false,
      warnings: [],
    });
    expect(preview.lines).toHaveLength(2);
    expect(preview.lines[0]).toMatchObject({
      orderLineId: 'line-1',
      qty: 2,
      priceKopecks: 125_050,
      totalKopecks: 250_100,
      vat: '20',
      paymentObject: 'product',
      paymentMethod: 'full_payment',
    });
    expect(preview.lines[1]).toMatchObject({
      orderLineId: 'line-2',
      totalKopecks: 99_900,
    });
    expect(preview.payments).toEqual([
      { type: 'cash', amountKopecks: FULL_TOTAL, sourceMethod: 'cash' },
    ]);
    expect(preview.previewHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(preview.company).toEqual({
      paymentAddress: 'Примероград · Демо-магазин',
      inn: INN10,
      sno: 1,
    });
  });

  it('наименование номенклатуры содержит бренд, артикул и название', () => {
    const preview = buildKomtetReceiptPreview(validInput());
    expect(preview.lines[0]?.name).toBe('MANN OC47 Фильтр масляный');
  });

  it('пустые реквизиты компании: место расчёта и СНО обязательны', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({ company: { paymentAddress: '', inn: INN10, sno: 1 } }),
    );
    expect(hasIssue(preview, 'место расчёта')).toBe(true);
    expectCanSend(preview, false);
  });

  it('допустимые СНО — только 0/1/2/4/5', () => {
    expect(KOMTET_SNO_VALUES).toEqual([0, 1, 2, 4, 5]);
    for (const sno of KOMTET_SNO_VALUES) {
      const preview = buildKomtetReceiptPreview(
        validInput({ company: { paymentAddress: 'Примероград', inn: INN10, sno } }),
      );
      expect(preview.company.sno).toBe(sno);
      expect(preview.canSend).toBe(true);
    }
    const invalid = buildKomtetReceiptPreview(
      validInput({ company: { paymentAddress: 'Примероград', inn: INN10, sno: 3 } }),
    );
    expect(hasIssue(invalid, 'СНО')).toBe(true);
    expectCanSend(invalid, false);
  });
});

describe('способы оплаты КОМТЕТ', () => {
  it('СБП передаётся как card (тег 1081) с sourceMethod sbp', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({
        payments: [{ method: 'sbp', amountKopecks: FULL_TOTAL }],
        print: true,
        recipient: { email: null, phone: null },
      }),
    );
    expectCanSend(preview, true);
    expect(preview.payments).toEqual([
      { type: 'card', amountKopecks: FULL_TOTAL, sourceMethod: 'sbp' },
    ]);
    expect(preview.warnings.join(' ')).toContain('напечатан');
  });

  it('карта передаётся как card с sourceMethod card', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({ payments: [{ method: 'card', amountKopecks: FULL_TOTAL }] }),
    );
    expectCanSend(preview, true);
    expect(preview.payments[0]).toEqual({
      type: 'card',
      amountKopecks: FULL_TOTAL,
      sourceMethod: 'card',
    });
  });

  it('смешанная оплата сохраняет формы и суммы', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({
        payments: [
          { method: 'cash', amountKopecks: 100_000 },
          { method: 'card', amountKopecks: 150_000 },
          { method: 'sbp', amountKopecks: 100_000 },
        ],
      }),
    );
    expectCanSend(preview, true);
    expect(preview.payments.map((payment) => [payment.type, payment.sourceMethod])).toEqual([
      ['cash', 'cash'],
      ['card', 'card'],
      ['card', 'sbp'],
    ]);
  });
});

describe('сверка сумм', () => {
  it('сумма оплат не равна сумме чека — issue', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({ payments: [{ method: 'cash', amountKopecks: FULL_TOTAL - 1 }] }),
    );
    expect(hasIssue(preview, 'Сумма оплат')).toBe(true);
    expectCanSend(preview, false);
  });

  it('сумма распределения не равна сумме чека — issue', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({
        allocations: [
          { orderLineId: 'line-1', amountKopecks: 250_100 },
          { orderLineId: 'line-2', amountKopecks: 99_899 },
        ],
      }),
    );
    expect(hasIssue(preview, 'Сумма распределения')).toBe(true);
    expectCanSend(preview, false);
  });

  it('при частичной предоплате распределение обязательно по каждой позиции', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({
        paymentMethod: 'pre_payment_part',
        payments: [{ method: 'cash', amountKopecks: 100_000 }],
        allocations: [{ orderLineId: 'line-1', amountKopecks: 100_000 }],
      }),
    );
    expect(hasIssue(preview, 'Частичная предоплата требует распределения')).toBe(true);
    expectCanSend(preview, false);
  });

  it('частичная предоплата с полным распределением проходит при равных суммах', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({ paymentMethod: 'pre_payment_part' }),
    );
    expectCanSend(preview, true);
    expect(preview.paymentMethod).toBe('pre_payment_part');
  });

  it('нулевая сумма чека — issue', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({
        lines: [
          {
            orderLineId: 'line-1',
            name: 'Бесплатная позиция',
            article: 'X',
            brand: 'Y',
            qty: 1,
            priceKopecks: 0,
            vat: 'no',
          },
        ],
        payments: [{ method: 'cash', amountKopecks: 0 }],
        allocations: [],
      }),
    );
    expect(hasIssue(preview, 'Сумма чека должна быть положительной')).toBe(true);
    expectCanSend(preview, false);
  });
});

describe('позиции: пусто, дубли, НДС, количество', () => {
  it('пустой список позиций — issue', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({ lines: [], payments: [], allocations: [] }),
    );
    expect(hasIssue(preview, 'нет позиций')).toBe(true);
    expectCanSend(preview, false);
    expect(preview.totalKopecks).toBe(0);
  });

  it('повторяющийся orderLineId — issue', () => {
    const input = validInput();
    const preview = buildKomtetReceiptPreview({
      ...input,
      lines: [input.lines[0]!, input.lines[0]!],
    });
    expect(hasIssue(preview, 'повторяющийся идентификатор')).toBe(true);
    expectCanSend(preview, false);
  });

  it('недопустимая ставка НДС — issue, чек не отправляется', () => {
    expect(KOMTET_VAT_RATES).toContain('20');
    const input = validInput();
    const preview = buildKomtetReceiptPreview({
      ...input,
      lines: [
        { ...input.lines[0]!, vat: '18' as unknown as KomtetVat },
        input.lines[1]!,
      ],
    });
    expect(hasIssue(preview, 'НДС')).toBe(true);
    expectCanSend(preview, false);
    expect(preview.lines[0]?.vat).toBe('no');
  });

  it('дробное количество не принимается', () => {
    const input = validInput();
    const preview = buildKomtetReceiptPreview({
      ...input,
      lines: [{ ...input.lines[0]!, qty: 1.5 }, input.lines[1]!],
    });
    expect(hasIssue(preview, 'количество должно быть целым')).toBe(true);
    expectCanSend(preview, false);
  });
});

describe('ИНН и безналичная оплата', () => {
  it('card без ИНН — issue', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({
        payments: [{ method: 'card', amountKopecks: FULL_TOTAL }],
        company: { paymentAddress: 'Примероград', inn: '', sno: 1 },
      }),
    );
    expect(hasIssue(preview, 'ИНН')).toBe(true);
    expectCanSend(preview, false);
  });

  it('12-значный ИНН подходит для безналичной оплаты', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({
        payments: [{ method: 'card', amountKopecks: FULL_TOTAL }],
        company: { paymentAddress: 'Примероград', inn: INN12, sno: 1 },
      }),
    );
    expectCanSend(preview, true);
    expect(preview.company.inn).toBe(INN12);
  });

  it('некорректный ИНН отклоняется и для наличной оплаты', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({ company: { paymentAddress: 'Примероград', inn: '123456789', sno: 1 } }),
    );
    expect(hasIssue(preview, 'ИНН должен содержать 10 или 12 цифр')).toBe(true);
    expectCanSend(preview, false);
  });
});

describe('получатель и печать', () => {
  it('без email/телефона и без печати — issue', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({ print: false, recipient: { email: null, phone: null } }),
    );
    expect(hasIssue(preview, 'email или телефон')).toBe(true);
    expectCanSend(preview, false);
  });

  it('для печати получатель не обязателен: warning, а не блокировка', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({ print: true, recipient: { email: null, phone: null } }),
    );
    expectCanSend(preview, true);
    expect(preview.warnings).toHaveLength(1);
    expect(preview.warnings[0]).toContain('напечатан');
  });

  it('некорректные email и телефон — issues', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({ recipient: { email: 'bad@', phone: 'phone' } }),
    );
    expect(hasIssue(preview, 'email')).toBe(true);
    expect(hasIssue(preview, 'телефон')).toBe(true);
    expectCanSend(preview, false);
  });

  it('телефон нормализуется без потери цифр', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({ recipient: { email: null, phone: '8 (000) 000-00-18' } }),
    );
    expectCanSend(preview, true);
    expect(preview.recipient).toEqual({ email: null, phone: '80000000018' });
  });

  it('email приводится к нижнему регистру', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({ recipient: { email: 'Buyer@Example.COM', phone: null } }),
    );
    expect(preview.recipient.email).toBe('buyer@example.com');
  });
});

describe('распределение оплаты', () => {
  it('позиция из распределения отсутствует в чеке — issue', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({
        allocations: [
          { orderLineId: 'line-1', amountKopecks: 250_100 },
          { orderLineId: 'line-2', amountKopecks: 99_900 },
          { orderLineId: 'line-3', amountKopecks: 1 },
        ],
      }),
    );
    expect(hasIssue(preview, 'неизвестная позиция line-3')).toBe(true);
    expectCanSend(preview, false);
  });

  it('распределено больше стоимости позиции — issue', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({
        allocations: [
          { orderLineId: 'line-1', amountKopecks: 250_200 },
          { orderLineId: 'line-2', amountKopecks: 99_800 },
        ],
      }),
    );
    expect(hasIssue(preview, 'больше стоимости позиции')).toBe(true);
    expectCanSend(preview, false);
  });
});

describe('назначение и способ расчёта', () => {
  it('settlement принимается как назначение чека', () => {
    const preview = buildKomtetReceiptPreview(
      validInput({ purpose: 'settlement', print: true, recipient: { email: null, phone: null } }),
    );
    expectCanSend(preview, true);
    expect(preview.purpose).toBe('settlement');
  });

  it('недопустимые purpose и paymentMethod — issues', () => {
    const preview = buildKomtetReceiptPreview({
      ...validInput(),
      purpose: 'unknown' as KomtetPreviewInput['purpose'],
      paymentMethod: 'unknown' as KomtetPreviewInput['paymentMethod'],
    });
    expect(hasIssue(preview, 'Назначение чека')).toBe(true);
    expect(hasIssue(preview, 'Способ расчёта')).toBe(true);
    expectCanSend(preview, false);
  });

  it('небулев print — issue', () => {
    const preview = buildKomtetReceiptPreview({
      ...validInput(),
      print: 'false' as unknown as boolean,
    });
    expect(hasIssue(preview, 'print')).toBe(true);
    expectCanSend(preview, false);
  });
});

describe('previewHash', () => {
  it('стабилен для одинаковых данных и совпадает с komtetPreviewHash', () => {
    const first = buildKomtetReceiptPreview(validInput());
    const second = buildKomtetReceiptPreview(validInput());
    expect(first.previewHash).toBe(second.previewHash);
    expect(first.previewHash).toBe(komtetPreviewHash(first));
    expect(first.previewHash).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('не зависит от порядка ключей во входном объекте', () => {
    const input = validInput();
    const reordered: KomtetPreviewInput = {
      company: { ...input.company },
      print: input.print,
      recipient: { ...input.recipient },
      allocations: input.allocations.map((item) => ({
        amountKopecks: item.amountKopecks,
        orderLineId: item.orderLineId,
      })),
      payments: input.payments.map((item) => ({
        amountKopecks: item.amountKopecks,
        method: item.method,
      })),
      lines: input.lines.map((line) => ({
        vat: line.vat,
        priceKopecks: line.priceKopecks,
        qty: line.qty,
        brand: line.brand,
        article: line.article,
        name: line.name,
        orderLineId: line.orderLineId,
      })),
      paymentMethod: input.paymentMethod,
      purpose: input.purpose,
    };
    expect(buildKomtetReceiptPreview(reordered).previewHash).toBe(
      buildKomtetReceiptPreview(input).previewHash,
    );
  });

  it('изменяется при изменении содержимого чека', () => {
    const base = buildKomtetReceiptPreview(validInput());
    const changedContact = buildKomtetReceiptPreview(
      validInput({ recipient: { email: 'other@example.com', phone: null } }),
    );
    expect(changedContact.previewHash).not.toBe(base.previewHash);

    const changedTotal = buildKomtetReceiptPreview(
      validInput({
        lines: [
          {
            orderLineId: 'line-1',
            name: 'Фильтр масляный',
            article: 'OC47',
            brand: 'MANN',
            qty: 3,
            priceKopecks: 125_050,
            vat: '20',
          },
          validInput().lines[1]!,
        ],
        payments: [{ method: 'cash', amountKopecks: 475_050 }],
        allocations: [
          { orderLineId: 'line-1', amountKopecks: 375_150 },
          { orderLineId: 'line-2', amountKopecks: 99_900 },
        ],
      }),
    );
    expect(changedTotal.previewHash).not.toBe(base.previewHash);
  });

  it('хеш не включает issues/warnings: невалидный purpose даёт тот же чек', () => {
    const base = buildKomtetReceiptPreview(validInput());
    const invalidPurpose = buildKomtetReceiptPreview({
      ...validInput(),
      purpose: 'unknown' as KomtetPreviewInput['purpose'],
    });
    expect(invalidPurpose.issues.length).toBeGreaterThan(0);
    expect(invalidPurpose.purpose).toBe('payment');
    expect(invalidPurpose.previewHash).toBe(base.previewHash);
  });

  it('канонический JSON сортирует ключи и не поддерживает float', () => {
    expect(canonicalizeKomtetPreview({ b: 1, a: { d: 2, c: [3, 'x'] } })).toBe(
      '{"a":{"c":[3,"x"],"d":2},"b":1}',
    );
    expect(() => canonicalizeKomtetPreview(1.5)).toThrow(/безопасные целые/u);
  });
});

describe('устойчивость и целочисленность', () => {
  it('мусорный вход не бросает исключение, а возвращает blocked-предпросмотр', () => {
    const preview = buildKomtetReceiptPreview(null);
    expect(preview.canSend).toBe(false);
    expect(preview.issues.length).toBeGreaterThan(0);
    expect(preview.lines).toEqual([]);
    expect(preview.payments).toEqual([]);
    expect(preview.totalKopecks).toBe(0);
    expect(preview.previewHash).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('целые копейки без float-артефактов', () => {
    const preview = buildKomtetReceiptPreview({
      purpose: 'payment',
      paymentMethod: 'full_payment',
      lines: [
        {
          orderLineId: 'line-1',
          name: 'Позиция',
          article: 'X',
          brand: 'Y',
          qty: 3,
          priceKopecks: 3_333,
          vat: 'no',
        },
      ],
      payments: [{ method: 'cash', amountKopecks: 9_999 }],
      allocations: [{ orderLineId: 'line-1', amountKopecks: 9_999 }],
      recipient: { email: null, phone: null },
      print: true,
      company: { paymentAddress: 'Примероград', inn: '', sno: 0 },
    });
    expectCanSend(preview, true);
    expect(preview.totalKopecks).toBe(9_999);
    expect(preview.lines[0]?.totalKopecks).toBe(9_999);
    expect(Number.isInteger(preview.totalKopecks)).toBe(true);
    expect(preview.lines.every((line) => Number.isInteger(line.totalKopecks))).toBe(true);
    expect(preview.lines.every((line) => Number.isInteger(line.priceKopecks))).toBe(true);
    expect(preview.payments.every((payment) => Number.isInteger(payment.amountKopecks))).toBe(true);
    expect(preview.previewHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(preview)).not.toContain('0.30000000000000004');
  });

  it('экспортируется из публичного index.ts', () => {
    expect(typeof buildFromPackageIndex).toBe('function');
    expect(buildFromPackageIndex(validInput()).canSend).toBe(true);
  });
});

describe('intent sellReturn и исходная квитанция', () => {
  it('по умолчанию intent=sell, sourceReceiptId=null; продажа не меняется', () => {
    const preview = buildKomtetReceiptPreview(validInput());
    expect(preview.intent).toBe('sell');
    expect(preview.sourceReceiptId).toBeNull();
  });

  it('sellReturn с sourceReceiptId проходит и меняет previewHash', () => {
    const sell = buildKomtetReceiptPreview(validInput());
    const refund = buildKomtetReceiptPreview(
      validInput({ intent: 'sellReturn', sourceReceiptId: 'receipt-source-1' }),
    );
    expect(refund.intent).toBe('sellReturn');
    expect(refund.sourceReceiptId).toBe('receipt-source-1');
    expect(refund.canSend).toBe(true);
    expect(refund.previewHash).not.toBe(sell.previewHash);

    const anotherSource = buildKomtetReceiptPreview(
      validInput({ intent: 'sellReturn', sourceReceiptId: 'receipt-source-2' }),
    );
    expect(anotherSource.previewHash).not.toBe(refund.previewHash);
  });

  it('sellReturn без sourceReceiptId и неизвестный intent — issue, fallback sell', () => {
    const missingSource = buildKomtetReceiptPreview(validInput({ intent: 'sellReturn' }));
    expect(hasIssue(missingSource, 'исходная фискализированная sale-квитанция')).toBe(true);
    expectCanSend(missingSource, false);

    const invalidIntent = buildKomtetReceiptPreview(
      validInput({ intent: 'refund' as never }),
    );
    expect(invalidIntent.intent).toBe('sell');
    expect(hasIssue(invalidIntent, 'Intent чека')).toBe(true);
    expectCanSend(invalidIntent, false);
  });
});

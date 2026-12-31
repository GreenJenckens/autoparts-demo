import { AppError } from '@autopartsdemo/core';
import { describe, expect, it } from 'vitest';

import { AI_MAX_CANDIDATES } from './config.js';
import { parseAiSelectionOutput } from './output.js';

function validOutput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    vehicle: {
      vin: '000DEMAA5T0000001',
      make: 'Toyota',
      model: 'Camry',
      year: 2011,
      engine: '2.5 2AR-FE',
      bodyType: 'седан',
      confidence: 'high',
    },
    items: [{ brand: 'BOSCH', article: '0 986 452 000', kind: 'aftermarket', reason: 'Подходит', confidence: 'high' }],
    warnings: [],
    ...overrides,
  };
}

function expectInvalid(content: string): AppError {
  try {
    parseAiSelectionOutput(content);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe('AI_INVALID_RESPONSE');
    expect(appError.statusCode).toBe(502);
    return appError;
  }
  throw new Error('ожидалась ошибка AI_INVALID_RESPONSE');
}

describe('parseAiSelectionOutput: строгий разбор ответа модели', () => {
  it('нормализует vehicle/items/warnings и чистит тексты', () => {
    const parsed = parseAiSelectionOutput(
      JSON.stringify({
        vehicle: {
          vin: ' 000demaa 5t0000001 ',
          make: '  Toyota\t ',
          model: 'Camry\u0000',
          year: '2011',
          engine: ' 2.5   2AR-FE ',
          bodyType: 'седан',
          confidence: 'HIGH',
          notes: ['  Заметка  ', '', 42, 'x'.repeat(400)],
        },
        items: [
          {
            brand: ' bosch ',
            article: ' 0 986 452 000 ',
            name: 'ИИ-НАЗВАНИЕ',
            price: 999,
            kind: 'Aftermarket',
            reason: '  Подходит\tпо каталогу  ',
            confidence: 'Medium',
          },
          { brand: 'TOYOTA', article: '04152-YZZA1', kind: 'OEM', confidence: 'HIGH', reason: 'Оригинал' },
          { brand: 'MANN', article: 'C 26 001', kind: 'что-то', confidence: 'что-то' },
        ],
        warnings: ['  Сомнение  ', 'Сомнение', '', 7],
      }),
    );

    expect(parsed.vehicle).toEqual({
      vin: '000DEMAA5T0000001',
      make: 'Toyota',
      model: 'Camry',
      year: 2011,
      engine: '2.5 2AR-FE',
      bodyType: 'седан',
      confidence: 'high',
      notes: ['Заметка', 'x'.repeat(300)],
    });
    expect(parsed.items).toEqual([
      {
        brand: 'BOSCH',
        article: '0 986 452 000',
        kind: 'aftermarket',
        reason: 'Подходит по каталогу',
        confidence: 'medium',
      },
      { brand: 'TOYOTA', article: '04152-YZZA1', kind: 'oem', reason: 'Оригинал', confidence: 'high' },
      { brand: 'MANN', article: 'C 26 001', kind: 'unknown', reason: '', confidence: 'low' },
    ]);
    expect(parsed.warnings).toEqual(['Сомнение']);
    // Поля name/price из ответа модели не попадают в разобранные кандидаты.
    expect(JSON.stringify(parsed)).not.toContain('ИИ-НАЗВАНИЕ');
    expect(Object.keys(parsed.items[0] ?? {})).not.toContain('name');
  });

  it('дедуплицирует кандидатов по brand+article и оставляет не более 5 валидных', () => {
    const rawItems = [
      { brand: 'BOSCH', article: 'F-1' },
      { brand: ' bosch ', article: ' f-1 ' },
      { brand: '', article: 'NO-BRAND' },
      { brand: 'BAD|BRAND', article: 'X-1' },
      { brand: 'A'.repeat(121), article: 'TOO-LONG-BRAND' },
      { article: 'NO-BRAND-FIELD' },
      'not-an-object',
      { brand: 'MANN', article: 'F-2' },
      { brand: 'FEBI', article: 'F-3' },
      { brand: 'LEMFORDER', article: 'F-4' },
      { brand: 'TRW', article: 'F-5' },
      { brand: 'SACHS', article: 'F-6' },
    ];
    const parsed = parseAiSelectionOutput(JSON.stringify(validOutput({ items: rawItems })));

    expect(parsed.items).toHaveLength(AI_MAX_CANDIDATES);
    expect(parsed.items.map((item) => `${item.brand}|${item.article}`)).toEqual([
      'BOSCH|F-1',
      'MANN|F-2',
      'FEBI|F-3',
      'LEMFORDER|F-4',
      'TRW|F-5',
    ]);
  });

  it('не принимает VIN из ответа модели с не-ASCII подменой и оставляет только валидный', () => {
    const parsed = parseAiSelectionOutput(
      JSON.stringify(validOutput({ vehicle: { ...(validOutput()['vehicle'] as object), vin: '000DEMAA5T000000ſ' } })),
    );
    expect(parsed.vehicle.vin).toBeNull();

    const valid = parseAiSelectionOutput(JSON.stringify(validOutput()));
    expect(valid.vehicle.vin).toBe('000DEMAA5T0000001');
  });

  it('некорректный год/уверенность/заметки деградируют безопасно, а не роняют разбор', () => {
    for (const [year, expected] of [
      ['1949', null],
      ['2101', null],
      [2020, 2020],
      ['2020', 2020],
      ['abc', null],
      [2020.5, null],
      [null, null],
    ] as const) {
      const parsed = parseAiSelectionOutput(
        JSON.stringify(
          validOutput({
            vehicle: {
              year,
              confidence: 'неизвестно',
              notes: 'не-массив',
            },
          }),
        ),
      );
      expect(parsed.vehicle.year, String(year)).toBe(expected);
      expect(parsed.vehicle.confidence).toBe('low');
      expect(parsed.vehicle.notes).toEqual([]);
      expect(parsed.vehicle.make).toBeNull();
      expect(parsed.items).toHaveLength(1);
    }
  });

  it('ограничивает warnings: не более 10 уникальных, длина до 300, без пустых', () => {
    const warnings = Array.from({ length: 15 }, (_value, index) => `Предупреждение ${index + 1}`);
    const parsed = parseAiSelectionOutput(JSON.stringify(validOutput({ warnings })));
    expect(parsed.warnings).toHaveLength(10);
    expect(parsed.warnings[0]).toBe('Предупреждение 1');
    expect(parsed.warnings[9]).toBe('Предупреждение 10');

    const long = parseAiSelectionOutput(JSON.stringify(validOutput({ warnings: ['я'.repeat(500)] })));
    expect(long.warnings[0]).toHaveLength(300);
  });

  it('пустой/невалидный JSON, не-объект и отсутствие обязательных секций → 502 AI_INVALID_RESPONSE', () => {
    const secretMarker = 'SECRET_MARKER_RAW_MODEL_OUTPUT';
    const invalidContents = [
      '',
      '   ',
      'not json',
      '```json\n{}\n```',
      JSON.stringify(null),
      JSON.stringify([]),
      JSON.stringify({ ...validOutput(), items: [], vehicle: undefined }),
      JSON.stringify(validOutput({ items: 'нет' })),
      JSON.stringify(validOutput({ vehicle: 'нет' })),
      JSON.stringify({ vehicle: {}, items: [], warnings: [] }).replace('"vehicle":{}', `"vehicle":"${secretMarker}"`),
    ];
    for (const content of invalidContents) {
      const error = expectInvalid(content);
      expect(error.message).not.toContain('SECRET_MARKER');
      expect(error.message).not.toContain('not json');
    }
  });

  it('не-массив warnings и пустые items допустимы (items: [] — валидный ответ «нет вариантов»)', () => {
    const parsed = parseAiSelectionOutput(JSON.stringify(validOutput({ items: [], warnings: 'странно' })));
    expect(parsed.items).toEqual([]);
    expect(parsed.warnings).toEqual([]);
  });
});

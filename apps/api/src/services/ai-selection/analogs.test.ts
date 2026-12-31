import { describe, expect, it } from 'vitest';

import type { AnalogsItemDto, FapiSearchOutcome } from '../quotes.js';
import {
  AI_ANALOGS_BLOCKED_WARNING,
  AI_ANALOGS_ERROR_WARNING,
  AI_MAX_ANALOGS_PER_ORIGINAL,
} from './config.js';
import { buildAnalogGroup, type AiAnalogGroup } from './analogs.js';

const CANDIDATE = {
  brand: 'HONDA',
  article: '51601-SDN-A02',
  reason: 'Оригинальный передний амортизатор Honda — номер каталога Honda',
  confidence: 'high' as const,
};

function dto(overrides: Partial<AnalogsItemDto> = {}): AnalogsItemDto {
  return {
    brand: 'KYB',
    article: '341001',
    articleOriginal: '341001',
    articleNormalized: '341001',
    name: 'Амортизатор газомасляный KYB',
    isOriginal: false,
    rating: { positive: 1, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
    ...overrides,
  };
}

function outcome(overrides: Partial<FapiSearchOutcome> = {}): FapiSearchOutcome {
  return {
    status: 'ready',
    items: [],
    sourceItems: [],
    article: CANDIDATE.article,
    ...overrides,
  };
}

function groupOf(outcomeValue: FapiSearchOutcome, options: { item?: { id: string; name: string } | null; index?: number } = {}): AiAnalogGroup {
  return buildAnalogGroup({
    candidate: CANDIDATE,
    index: options.index ?? 0,
    item: options.item ?? null,
    outcome: outcomeValue,
  });
}

describe('buildAnalogGroup: ready — маппинг, фильтр оригиналов, сортировка, рейтинг', () => {
  it('берёт только аналоги (без sourceItems/самого OEM/isOriginal), дедуплицирует и сортирует как toolkit', () => {
    const sourceItems = [
      dto({
        brand: 'HONDA',
        article: '51601-SDN-A02',
        articleOriginal: '51601-SDN-A02',
        name: 'Амортизатор оригинальный Honda',
        isOriginal: true,
        rating: { positive: 0, negative: 0, manufacturerConfirmed: false, level: 'consultation' },
      }),
      dto({
        brand: 'HONDA',
        article: '51602-SDN-A02',
        articleOriginal: '51602-SDN-A02',
        name: 'Соседний оригинальный амортизатор Honda',
        isOriginal: true,
        rating: { positive: 0, negative: 0, manufacturerConfirmed: false, level: 'consultation' },
      }),
    ];
    const items: AnalogsItemDto[] = [
      // consultation: positive 5, negative 2
      dto({
        brand: 'TRW',
        article: 'JGM1001',
        name: 'Амортизатор TRW',
        rating: { positive: 5, negative: 2, manufacturerConfirmed: false, level: 'consultation' },
      }),
      // suitable: positive 3
      dto({
        brand: 'BILSTEIN',
        article: '22-123456',
        name: 'Амортизатор BILSTEIN',
        rating: { positive: 3, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
      }),
      // suitable: positive 1
      dto({
        brand: 'KYB',
        article: '341001',
        name: 'Амортизатор KYB',
        rating: { positive: 1, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
      }),
      // дубль KYB (иной регистр/пробелы) — остаётся первый
      dto({
        brand: ' kyb ',
        article: ' 341001 ',
        name: 'Дубль KYB',
        rating: { positive: 1, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
      }),
      // consultation: positive 5, negative 1 → выше TRW по negative asc
      dto({
        brand: 'FEBI',
        article: '27000',
        name: 'Амортизатор FEBI',
        rating: { positive: 5, negative: 1, manufacturerConfirmed: false, level: 'consultation' },
      }),
      // manufacturer: всегда первый
      dto({
        brand: 'SACHS',
        article: '315 001',
        name: 'Амортизатор SACHS',
        rating: { positive: 0, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' },
      }),
      // сам оригинал, просочившийся в items, — исключается
      dto({
        brand: ' HONDA ',
        article: '51601-sdn-a02',
        name: 'Оригинал не аналог',
        rating: { positive: 99, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' },
      }),
      // запись, совпадающая с sourceItems, — исключается
      dto({
        brand: 'HONDA',
        article: '51602-SDN-A02',
        articleOriginal: '51602-SDN-A02',
        name: 'Соседний оригинал не аналог',
        rating: { positive: 99, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' },
      }),
      // isOriginal:true — не аналог
      dto({
        brand: 'TOYOTA',
        article: '48510-12345',
        name: 'Оригинал Toyota',
        isOriginal: true,
        rating: { positive: 99, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' },
      }),
    ];

    const group = groupOf(outcome({ items, sourceItems }), { item: { id: 'ai-1', name: 'Оффер оригинала' }, index: 0 });

    expect(group).toMatchObject({
      id: 'analog-1',
      itemId: 'ai-1',
      brand: 'HONDA',
      article: '51601-SDN-A02',
      name: 'Амортизатор оригинальный Honda',
      reason: CANDIDATE.reason,
      confidence: 'high',
      analogsStatus: 'ready',
      analogsTotal: 5,
      analogsTruncated: false,
    });
    expect('warning' in group).toBe(false);
    expect(group.analogs.map((analog) => `${analog.brand}|${analog.article}`)).toEqual([
      'SACHS|315 001',
      'BILSTEIN|22-123456',
      'KYB|341001',
      'FEBI|27000',
      'TRW|JGM1001',
    ]);
    expect(group.analogs[2]).toEqual({
      brand: 'KYB',
      article: '341001',
      articleOriginal: '341001',
      name: 'Амортизатор KYB',
      rating: { positive: 1, negative: 0, manufacturerConfirmed: false, level: 'suitable' },
      isOriginal: false,
    });
    expect(group.analogs[0]?.rating).toEqual({
      positive: 0,
      negative: 0,
      manufacturerConfirmed: true,
      level: 'manufacturer',
    });
    for (const analog of group.analogs) {
      expect(analog.isOriginal).toBe(false);
      expect(analog.brand).not.toBe('HONDA');
    }
  });

  it('сортировка: positive desc, negative asc при равном уровне/positive', () => {
    const items = [
      dto({ brand: 'A', article: '1', rating: { positive: 5, negative: 3, manufacturerConfirmed: false, level: 'consultation' } }),
      dto({ brand: 'B', article: '2', rating: { positive: 5, negative: 1, manufacturerConfirmed: false, level: 'consultation' } }),
      dto({ brand: 'C', article: '3', rating: { positive: 7, negative: 4, manufacturerConfirmed: false, level: 'consultation' } }),
    ];
    const group = groupOf(outcome({ items }));
    expect(group.analogs.map((analog) => analog.brand)).toEqual(['C', 'B', 'A']);
  });

  it('пустой ready → analogsStatus ready, analogs:[], analogsTotal:0, без warning', () => {
    const group = groupOf(outcome({ items: [], sourceItems: [] }), { item: { id: 'ai-1', name: 'Оффер Honda' } });
    expect(group.analogsStatus).toBe('ready');
    expect(group.analogs).toEqual([]);
    expect(group.analogsTotal).toBe(0);
    expect(group.analogsTruncated).toBe(false);
    expect(group.name).toBe('Оффер Honda');
    expect('warning' in group).toBe(false);
  });

  it('rating отсутствует/невалиден → rating:null и уровень consultation; articleOriginal опускается при пустом значении', () => {
    const bad = dto({
      brand: 'KYB',
      article: '341001',
      articleOriginal: '',
      name: 'Без рейтинга',
      rating: null as unknown as AnalogsItemDto['rating'],
    });
    const group = groupOf(outcome({ items: [bad, dto({ brand: 'FEBI', article: '1' })] }));
    const noRating = group.analogs.find((analog) => analog.brand === 'KYB');
    expect(noRating?.rating).toBeNull();
    expect(noRating !== undefined && 'articleOriginal' in noRating).toBe(false);
    // Без рейтинга — consultation; FEBI suitable идёт раньше.
    expect(group.analogs.map((analog) => analog.brand)).toEqual(['FEBI', 'KYB']);
  });
});

describe('buildAnalogGroup: имя оригинала, itemId и обрезка', () => {
  it('name: совпавший sourceItem → иначе первый sourceItem → иначе имя оффера → иначе null', () => {
    const matchingSource = [
      dto({ brand: 'TOYOTA', article: 'OTHER', name: 'Первый sourceItem' }),
      dto({
        brand: 'HONDA',
        article: '51601-SDN-A02',
        articleOriginal: '51601-SDN-A02',
        name: 'Совпавший оригинал',
      }),
    ];
    expect(groupOf(outcome({ sourceItems: matchingSource }), { item: { id: 'ai-1', name: 'Оффер' } }).name).toBe(
      'Совпавший оригинал',
    );

    const firstOnly = [dto({ brand: 'TOYOTA', article: 'OTHER', name: 'Первый sourceItem' })];
    expect(groupOf(outcome({ sourceItems: firstOnly }), { item: { id: 'ai-1', name: 'Оффер' } }).name).toBe(
      'Первый sourceItem',
    );

    expect(groupOf(outcome({ sourceItems: [] }), { item: { id: 'ai-1', name: 'Оффер Honda' } }).name).toBe(
      'Оффер Honda',
    );
    expect(groupOf(outcome({ sourceItems: [] }), { item: null }).name).toBeNull();
    expect(groupOf(outcome({ sourceItems: [] }), { item: null }).itemId).toBeNull();
  });

  it('без exact-оффера itemId:null; id = analog-(index+1); имя из sourceItems остаётся', () => {
    const group = groupOf(
      outcome({
        sourceItems: [dto({ brand: 'HONDA', article: '51601-SDN-A02', name: 'Оригинал из FAPI' })],
      }),
      { item: null, index: 3 },
    );
    expect(group.id).toBe('analog-4');
    expect(group.itemId).toBeNull();
    expect(group.name).toBe('Оригинал из FAPI');
  });

  it('cap: analogs ≤ AI_MAX_ANALOGS_PER_ORIGINAL (20), analogsTotal до обрезки, analogsTruncated=true', () => {
    const items = Array.from({ length: 25 }, (_, index) =>
      dto({
        brand: 'BRAND',
        article: `ART-${String(index).padStart(2, '0')}`,
        name: `Аналог ${index}`,
        rating: {
          positive: 24 - index,
          negative: 0,
          manufacturerConfirmed: false,
          level: 'consultation' as const,
        },
      }),
    );
    const group = groupOf(outcome({ items }));
    expect(AI_MAX_ANALOGS_PER_ORIGINAL).toBe(20);
    expect(group.analogs).toHaveLength(20);
    expect(group.analogsTotal).toBe(25);
    expect(group.analogsTruncated).toBe(true);
    expect(group.analogs[0]?.article).toBe('ART-00');
    expect(group.analogs[19]?.article).toBe('ART-19');
  });
});

describe('buildAnalogGroup: blocked_external и error — безопасные группы без аналогов', () => {
  it('blocked_external → analogs:[], total:0, warning AI_ANALOGS_BLOCKED_WARNING; имя из оффера или null', () => {
    const blocked = groupOf(
      { status: 'blocked_external', items: [], article: CANDIDATE.article, reason: 'FAPI: нет ключа SECRET' },
      { item: { id: 'ai-1', name: 'Оффер Honda' } },
    );
    expect(blocked).toMatchObject({
      analogsStatus: 'blocked_external',
      analogs: [],
      analogsTotal: 0,
      analogsTruncated: false,
      warning: AI_ANALOGS_BLOCKED_WARNING,
      itemId: 'ai-1',
      name: 'Оффер Honda',
    });
    expect(JSON.stringify(blocked)).not.toContain('SECRET');

    const noItem = groupOf({ status: 'blocked_external', items: [], article: CANDIDATE.article }, { item: null });
    expect(noItem.name).toBeNull();
    expect(noItem.itemId).toBeNull();
  });

  it('error → analogs:[], warning AI_ANALOGS_ERROR_WARNING; сырые ошибки провайдера не утекают', () => {
    const errorGroup = groupOf(
      {
        status: 'error',
        items: [],
        article: CANDIDATE.article,
        error: { code: 'upstream_error', message: 'RAW_PROVIDER_SECRET', retryable: true },
      },
      { item: null },
    );
    expect(errorGroup.analogsStatus).toBe('error');
    expect(errorGroup.analogs).toEqual([]);
    expect(errorGroup.analogsTotal).toBe(0);
    expect(errorGroup.warning).toBe(AI_ANALOGS_ERROR_WARNING);
    expect(JSON.stringify(errorGroup)).not.toContain('RAW_PROVIDER_SECRET');
  });
});

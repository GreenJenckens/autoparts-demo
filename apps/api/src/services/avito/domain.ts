import { createHash } from 'node:crypto';

import { AppError, ValidationError } from '@autopartsdemo/core';
import { z } from 'zod';

import type { AvitoExportProfile, AvitoGeneration, PriceImportVersion, PriceProfile } from '@autopartsdemo/db';

export const AVITO_DEDUP_MODES = ['price_stock_delivery', 'delivery_price_stock'] as const;
export const AVITO_PHOTO_SOURCES = ['price', 'library'] as const;
export const AVITO_TEMPLATE_VARIABLES = [
  'article',
  'brand',
  'price',
  'condition',
  'availability',
  'productName',
] as const;

const stringLimit = (max: number) => z.string().trim().max(max);

const sourceSchema = z
  .object({
    sourceId: z.uuid('Некорректный источник'),
    warehouseIds: z.array(z.string().trim().min(1).max(128)).max(20).default([]),
  })
  .strict();

const filtersSchema = z
  .object({
    retailPriceMinKopecks: z.number().int().min(0).nullish(),
    retailPriceMaxKopecks: z.number().int().min(0).nullish(),
    brandsInclude: z.array(z.string().trim().min(1).max(200)).max(200).default([]),
    brandsExclude: z.array(z.string().trim().min(1).max(200)).max(200).default([]),
    minimumGuaranteedQuantity: z.number().int().min(0).nullish(),
    maxSourceAgeHours: z.number().int().min(0).max(87_600).nullish(),
  })
  .strict();

const contentSchema = z
  .object({
    category: stringLimit(200).default(''),
    goodsType: stringLimit(200).default(''),
    adType: stringLimit(200).default(''),
    condition: stringLimit(100).default(''),
    availability: stringLimit(100).default(''),
    titleTemplate: z.string().trim().min(1).max(1_000),
    descriptionTemplate: z.string().trim().min(1).max(15_000),
    managerName: stringLimit(200).default(''),
    contactPhone: stringLimit(100).default(''),
    address: stringLimit(1_000).default(''),
    ownStockConfirmed: z.boolean().default(false),
    photoSource: z.enum(AVITO_PHOTO_SOURCES).default('price'),
    requirePhotos: z.boolean().default(false),
    photoRightsConfirmed: z.boolean().default(false),
  })
  .strict();

const definitionSchema = z
  .object({
    priceProfileId: z.uuid('Некорректный ценовой профиль'),
    priceProfileVersion: z.number().int().min(1),
    sources: z.array(sourceSchema).min(1).max(20),
    filters: filtersSchema,
    dedup: z.object({ mode: z.enum(AVITO_DEDUP_MODES) }).strict(),
    content: contentSchema,
    maxDropPercent: z.number().min(0).max(100),
  })
  .strict();

export type AvitoDefinition = z.infer<typeof definitionSchema>;
export type AvitoDefinitionInput = z.input<typeof definitionSchema>;

export interface DefinitionValidationIssue {
  readonly path: string;
  readonly message: string;
}

const TEMPLATE_PATTERN = /\{([^{}]+)\}/gu;
const HTML_TAGS = /<\/?[^>]*>/gu;

function unsupportedTemplateVariable(template: string): string | null {
  for (const match of template.matchAll(TEMPLATE_PATTERN)) {
    const variable = match[1] ?? '';

    if (variable === 'name') return 'name';
    if (!(AVITO_TEMPLATE_VARIABLES as readonly string[]).includes(variable)) return variable;
  }

  return null;
}

/** Нормализация definition: zod + семантические ограничения 10G1. */
export function normalizeAvitoDefinition(raw: unknown): AvitoDefinition {
  const parsed = definitionSchema.safeParse(raw);

  if (!parsed.success) {
    const issues: DefinitionValidationIssue[] = parsed.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }));
    const error = new AppError('VALIDATION_ERROR', 'Некорректные настройки профиля Авито', 400);
    Object.assign(error, { issues });
    throw error;
  }

  const definition = parsed.data;

  if (new Set(definition.sources.map((source) => source.sourceId)).size !== definition.sources.length) {
    throw new ValidationError('Источники профиля не должны повторяться');
  }

  for (const source of definition.sources) {
    if (source.warehouseIds.length > 0) {
      throw new AppError(
        'WAREHOUSE_FILTER_UNSUPPORTED',
        'Фильтр по складам не поддерживается в 10G1: warehouseIds должен быть пустым',
        400,
      );
    }
  }

  if (definition.content.photoSource === 'library') {
    if (!definition.content.photoRightsConfirmed || !definition.content.requirePhotos) {
      throw new ValidationError(
        'Для фото-библиотеки нужны подтверждение прав (photoRightsConfirmed=true) и requirePhotos=true',
      );
    }
  } else if (definition.content.requirePhotos) {
    throw new ValidationError('requirePhotos допустим только для photoSource=library');
  }

  for (const template of [
    definition.content.titleTemplate,
    definition.content.descriptionTemplate,
  ]) {
    const unsupported = unsupportedTemplateVariable(template);

    if (unsupported !== null) {
      throw new AppError(
        'TEMPLATE_VARIABLE_UNSUPPORTED',
        `Переменная «{${unsupported}}» не поддерживается в шаблонах 10G1`,
        400,
      );
    }
  }

  const min = definition.filters.retailPriceMinKopecks;
  const max = definition.filters.retailPriceMaxKopecks;

  if (min !== null && min !== undefined && max !== null && max !== undefined && min > max) {
    throw new ValidationError('Минимальная цена не может быть больше максимальной');
  }

  const normalizeLiteral = (value: string): string => value.normalize('NFC').trim();

  return {
    ...definition,
    filters: {
      ...definition.filters,
      brandsInclude: [...new Set(definition.filters.brandsInclude.map(normalizeLiteral))],
      brandsExclude: [...new Set(definition.filters.brandsExclude.map(normalizeLiteral))],
    },
    sources: [...definition.sources].sort((left, right) => (left.sourceId < right.sourceId ? -1 : 1)),
  };
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function definitionHash(definition: AvitoDefinition): string {
  const canonical = JSON.stringify(definition, Object.keys(definition).sort());

  return sha256Hex(canonical);
}

const XML_INVALID = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD]/u;
const HTML_ENTITY_LIKE = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/giu;

/** Удаляет HTML-теги (без исполнения/повторного декодирования entities). */
export function stripHtml(value: string, preserveLines = false): string {
  const withoutTags = value.replace(HTML_TAGS, '');
  if (!preserveLines) return withoutTags.replace(/\s+/gu, ' ').trim();

  return withoutTags
    .replace(/\r\n?/gu, '\n')
    .replace(/[ \t]+/gu, ' ')
    .replace(/ *\n */gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

export function formatRubles(kopecks: number): string {
  const sign = kopecks < 0 ? '-' : '';
  const absolute = Math.abs(kopecks);
  const rubles = Math.trunc(absolute / 100);
  const fraction = absolute % 100;

  return `${sign}${rubles}.${String(fraction).padStart(2, '0')}`;
}

/**
 * Avito Price — рубли с копейками ровно в формате `XX.YY` (контракт §4.1):
 * целые копейки без float-округления, тот же формат, что и `price` в превью
 * (`formatRubles`). Отрицательные значения в XML не выводятся (защитно 0.00):
 * генерация блокирует их раньше guard'ом `price_invalid`.
 */
export function formatAvitoPrice(kopecks: number): string {
  return formatRubles(Math.max(0, kopecks));
}

export interface TemplateContext {
  readonly article: string;
  readonly brand: string;
  readonly priceKopecks: number;
  readonly condition: string;
  readonly availability: string;
  readonly productName?: string;
}

/** Подстановка разрешённых переменных; HTML вырезается, entities не декодируются. */
export function renderTemplate(template: string, context: TemplateContext, preserveLines = false): string {
  const productName = (context.productName ?? '')
    .replace(/\s*\|\s*/gu, ', ')
    .replace(/\s+/gu, ' ')
    .replace(/[,\s]+$/gu, '')
    .trim();
  const rendered = template.replace(TEMPLATE_PATTERN, (match, variable: string) => {
    if (!(AVITO_TEMPLATE_VARIABLES as readonly string[]).includes(variable)) return match;
    const values: Record<string, string> = {
      article: context.article,
      brand: context.brand,
      price: formatRubles(context.priceKopecks),
      condition: context.condition,
      availability: context.availability,
      productName,
    };

    return values[variable] ?? '';
  });

  return stripHtml(rendered, preserveLines);
}

export function escapeXml(value: string): string {
  if (XML_INVALID.test(value)) {
    throw new ValidationError('Текст содержит недопустимые для XML символы');
  }

  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;');
}

export function escapeXmlText(value: string): string {
  if (XML_INVALID.test(value)) {
    throw new ValidationError('Текст содержит недопустимые для XML символы');
  }

  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
}

export interface AvitoProductKeyInput {
  readonly brand: string;
  readonly article: string;
  readonly condition: string;
  readonly variant?: string;
}

/** productKey = JSON(["avito-product-v1", brand, article, condition, variant]) без цены/остатка. */
export function buildProductKey(input: AvitoProductKeyInput): string {
  return JSON.stringify([
    'avito-product-v1',
    input.brand.normalize('NFC').toUpperCase(),
    input.article.normalize('NFC').toUpperCase(),
    input.condition.normalize('NFC').toUpperCase(),
    (input.variant ?? '').normalize('NFC').toUpperCase(),
  ]);
}

export interface CandidateOffer {
  readonly offerId: string;
  readonly sourceId: string;
  readonly versionId: string;
  readonly sourceVersionCreatedAt: Date;
  readonly brand: string;
  readonly article: string;
  readonly purchasePriceKopecks: number;
  readonly currency: string;
  readonly quantity: number | null;
  readonly deliveryDays: number | null;
  readonly retailPriceKopecks: number;
  readonly priceKopecks: number;
  readonly productKey: string;
  /** Название товара из прайса (для маппинга SparePartType), если есть. */
  readonly productName?: string | null;
}

export interface FilterOutcome {
  readonly candidates: readonly CandidateOffer[];
  readonly reasons: Readonly<Record<string, number>>;
  readonly issues: readonly { readonly offerId: string; readonly code: string; readonly message: string }[];
}

export function brandMatches(brand: string, include: readonly string[], exclude: readonly string[]): 'excluded' | 'not_included' | 'ok' {
  const key = brand.normalize('NFC').toUpperCase();

  if (exclude.some((value) => value.normalize('NFC').toUpperCase() === key)) return 'excluded';
  if (include.length > 0 && !include.some((value) => value.normalize('NFC').toUpperCase() === key)) {
    return 'not_included';
  }

  return 'ok';
}

export interface OfferFilterInput {
  readonly definition: AvitoDefinition;
  readonly offers: readonly Omit<CandidateOffer, 'priceKopecks'>[];
  readonly now: Date;
  readonly staleSourceIds?: ReadonlySet<string>;
}

/** Фильтры применяются до дедупликации; цена здесь уже розничная. */
export function filterOffers(input: OfferFilterInput): FilterOutcome {
  const reasons: Record<string, number> = {};
  const issues: { offerId: string; code: string; message: string }[] = [];
  const candidates: CandidateOffer[] = [];
  const bump = (code: string): void => {
    reasons[code] = (reasons[code] ?? 0) + 1;
  };

  for (const offer of input.offers) {
    if (offer.currency.trim().toUpperCase() !== 'RUB') {
      bump('price_currency');
      continue;
    }
    if (!Number.isSafeInteger(offer.purchasePriceKopecks) || offer.purchasePriceKopecks < 0) {
      bump('price_invalid');
      continue;
    }
    if (offer.retailPriceKopecks < 0 || !Number.isSafeInteger(offer.retailPriceKopecks)) {
      bump('price_invalid');
      continue;
    }

    const min = input.definition.filters.retailPriceMinKopecks;
    const max = input.definition.filters.retailPriceMaxKopecks;

    if (min !== null && min !== undefined && offer.retailPriceKopecks < min) {
      bump('price_below_min');
      continue;
    }
    if (max !== null && max !== undefined && offer.retailPriceKopecks > max) {
      bump('price_above_max');
      continue;
    }

    const brand = brandMatches(
      offer.brand,
      input.definition.filters.brandsInclude,
      input.definition.filters.brandsExclude,
    );

    if (brand === 'excluded') {
      bump('brand_excluded');
      continue;
    }
    if (brand === 'not_included') {
      bump('brand_not_included');
      continue;
    }

    const minimumQuantity = input.definition.filters.minimumGuaranteedQuantity;

    if (minimumQuantity !== null && minimumQuantity !== undefined) {
      if (offer.quantity === null || offer.quantity < minimumQuantity) {
        bump(offer.quantity === null ? 'quantity_unknown' : 'quantity_below_min');
        continue;
      }
    }

    if (input.staleSourceIds?.has(offer.sourceId) === true) {
      bump('source_stale');
      continue;
    }

    candidates.push({ ...offer, priceKopecks: offer.retailPriceKopecks });
  }

  return { candidates, reasons, issues };
}

function compareNullableAsc(left: number | null, right: number | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;

  return left - right;
}

function compareQuantityKnownFirst(left: number | null, right: number | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;

  return right - left;
}

function compareCandidates(
  left: CandidateOffer,
  right: CandidateOffer,
  mode: AvitoDefinition['dedup']['mode'],
): number {
  let result: number;

  if (mode === 'delivery_price_stock') {
    result =
      compareNullableAsc(left.deliveryDays, right.deliveryDays) ||
      left.priceKopecks - right.priceKopecks ||
      compareQuantityKnownFirst(left.quantity, right.quantity);
  } else {
    result =
      left.priceKopecks - right.priceKopecks ||
      compareQuantityKnownFirst(left.quantity, right.quantity) ||
      compareNullableAsc(left.deliveryDays, right.deliveryDays);
  }

  if (result !== 0) return result;

  // Нижняя граница известна раньше неизвестной; финальный tie-break — стабильный offer.id.
  if ((left.quantity === null) !== (right.quantity === null)) {
    return left.quantity === null ? 1 : -1;
  }

  return left.offerId < right.offerId ? -1 : left.offerId > right.offerId ? 1 : 0;
}

export interface DedupResult {
  readonly winners: readonly CandidateOffer[];
  readonly duplicates: number;
  readonly duplicatesByReason: Readonly<Record<string, number>>;
}

export function deduplicateOffers(
  candidates: readonly CandidateOffer[],
  mode: AvitoDefinition['dedup']['mode'],
): DedupResult {
  const groups = new Map<string, CandidateOffer[]>();

  for (const candidate of candidates) {
    const group = groups.get(candidate.productKey) ?? [];
    group.push(candidate);
    groups.set(candidate.productKey, group);
  }

  const winners: CandidateOffer[] = [];
  let duplicates = 0;
  const duplicatesByReason: Record<string, number> = {};

  for (const [, group] of groups) {
    group.sort((left, right) => compareCandidates(left, right, mode));
    const winner = group[0];

    if (winner !== undefined) winners.push(winner);
    duplicates += Math.max(0, group.length - 1);
    if (group.length > 1) {
      duplicatesByReason['duplicate_product_key'] =
        (duplicatesByReason['duplicate_product_key'] ?? 0) + group.length - 1;
    }
  }

  winners.sort((left, right) => (left.productKey < right.productKey ? -1 : 1));

  return { winners, duplicates, duplicatesByReason };
}

export interface AdXmlRow {
  readonly adId: string;
  readonly productKey: string;
  readonly priceKopecks: number;
  readonly title: string;
  readonly description: string;
  readonly brand: string;
  readonly category: string;
  readonly goodsType: string;
  readonly adType: string;
  readonly condition: string;
  readonly availability: string;
  readonly managerName: string;
  readonly contactPhone: string;
  readonly address: string;
  /** Публичные URL фото (10I2); пусто — элемент <Images> не пишется. */
  readonly images?: readonly string[];
  /** Avito: Тип товара / Вид запчасти / OEM (обязательны для «Запчасти»). */
  readonly productType?: string;
  readonly sparePartType?: string;
  readonly engineSparePartType?: string;
  readonly transmissionSparePartType?: string;
  readonly bodySparePartType?: string;
  readonly oem?: string;
  /** Аккумуляторы: Avito требует эти параметры для SparePartType=Аккумуляторы. */
  readonly voltage?: string;
  readonly capacity?: string;
  readonly dcl?: string;
  readonly polarity?: string;
  readonly technicLength?: string;
  readonly technicWidth?: string;
  readonly technicHeight?: string;
  /** Масла/автохимия: точный ProductType и обязательные поля подтипа. */
  readonly sae?: string;
  readonly volume?: string;
  readonly acea?: string;
  readonly api?: string;
  readonly oemOil?: string;
  readonly atf?: string;
  readonly color?: string;
  readonly dot?: string;
  readonly astm?: string;
  /** Авито Доставка: способы, габариты, коды и возвраты. */
  readonly deliveryOptions?: readonly string[];
  readonly weightKg?: string;
  readonly lengthCm?: string;
  readonly heightCm?: string;
  readonly widthCm?: string;
  readonly tnved?: string;
  readonly okpd2?: string;
  readonly noDocuments?: string;
  readonly returnPolicy?: string;
  readonly codeGtin?: string;
  readonly squareSymbol?: string;
}

export interface AdsXmlResult {
  readonly xml: string;
  readonly issues: readonly { readonly rowId: string; readonly code: string; readonly message: string }[];
}



const SPARE_PART_RULES: readonly [RegExp, string][] = [
  [/фара|фонар|поворотник|лампа|ксенон|led|автосвет/iu, 'Автосвет'],
  [/аккумулятор|акум/iu, 'Аккумуляторы'],
  [/насос.*водян|водян.*насос/iu, 'Система охлаждения'],
  [/радиатор|охлажд|термостат|помп|вентилятор/iu, 'Система охлаждения'],
  [/гидроусилител|гур/iu, 'Рулевое управление'],
  [/втулк|стабилизатор|ступиц|пыльник/iu, 'Подвеска'],
  [/сальник|коленвал|распредвал|прокладк|уплотнительн.*кольц|поликлин|комплект цепи|грм/iu, 'Двигатель'],
  [/клипс|болт|гайк|шайб|крепёж|креплен/iu, 'Кузов'],
  [/тормоз|колодк|суппорт|abs/iu, 'Тормозная система'],
  [/сцеплен|кпп|коробк|привод|шрус|полуос|дифференциал|трансмисс/iu, 'Трансмиссия и привод'],
  [/рулев|рейк|наконечник|тяга/iu, 'Рулевое управление'],
  [/бампер|крыл|капот|двер|зеркал|решет|кузов|порог/iu, 'Кузов'],
  [/стекл|лобов|стеклоподъем/iu, 'Стекла'],
  [/топлив|форсунк|выхлоп|глушител|катализатор|бензобак/iu, 'Топливная и выхлопная системы'],
  [/салон|сидень|обшивк|панель прибор|коврик/iu, 'Салон'],
  [/генератор|стартер|датчик|провод|блок управлен|электро|зажиган/iu, 'Электрооборудование'],
  [/двигател|мотор|порш|клапан|турбин|гбц|головк|ремень грм|цепь грм|фильтр|масл|свеч|антифриз|жидкост|ролик|натяжител/iu, 'Двигатель'],
  [/рычаг|амортизатор|стойк|пружин|шаров|сайлент|подшипник|подвеск/iu, 'Подвеска'],
];

/** Best-effort маппинг названия товара в Avito SparePartType; fallback — валидное значение. */
export function mapSparePartType(productName: string | null | undefined): string {
  const name = typeof productName === 'string' ? productName : '';

  for (const [pattern, value] of SPARE_PART_RULES) {
    if (pattern.test(name)) return value;
  }

  return 'Подвеска';
}

/** TransmissionSparePartType обязателен, если SparePartType = «Трансмиссия и привод».
 *  Площадка принимает ограниченный список; используем подтверждённое значение,
 *  чтобы не терять объявления на формате (категория уточняется отдельно). */
export function mapTransmissionSparePartType(_productName: string | null | undefined): string {
  return 'КПП в сборе';
}

/** EngineSparePartType обязателен, если SparePartType = «Двигатель». */
export function mapEngineSparePartType(productName: string | null | undefined): string {
  const name = typeof productName === 'string' ? productName : '';
  const rules: readonly [RegExp, string][] = [
    [/блок|гбц|головк|картер/iu, 'Блок цилиндров, головка, картер'],
    [/вакуум/iu, 'Вакуумная система'],
    [/генератор|стартер/iu, 'Генераторы, стартеры'],
    [/двигател.*сбор|мотор.*сбор/iu, 'Двигатель в сборе'],
    [/катушк|свеч|зажиган|электрик/iu, 'Катушка зажигания, свечи, электрика'],
    [/клапан.*крышк|крышк.*клапан/iu, 'Клапанная крышка'],
    [/коленвал|маховик/iu, 'Коленвал, маховик'],
    [/прокладк|ремкомплект|сальник/iu, 'Прокладки и ремкомплекты'],
    [/коллектор/iu, 'Коллекторы'],
    [/креплен.*двигател|опор.*двигател|подушк.*двигател/iu, 'Крепление двигателя'],
    [/маслян|насос.*масл|смазк/iu, 'Масляный насос, система смазки'],
    [/патрубок.*вентил|вентиляц/iu, 'Патрубки вентиляции'],
    [/поршн|шатун|кольц/iu, 'Поршни, шатуны, кольца'],
    [/приводн.*ремен|поликлин|натяжител|ролик/iu, 'Приводные ремни, натяжители'],
    [/грм|цепь|ремень грм/iu, 'Ремни, цепи, элементы ГРМ'],
    [/турбин|компрессор/iu, 'Турбины, компрессоры'],
    [/электродвигател/iu, 'Электродвигатели и компоненты'],
  ];

  for (const [pattern, value] of rules) {
    if (pattern.test(name)) return value;
  }

  return 'Двигатель в сборе';
}

/** BodySparePartType обязателен, если SparePartType = «Кузов». */
export function mapBodySparePartType(productName: string | null | undefined): string {
  const name = typeof productName === 'string' ? productName : '';
  const rules: readonly [RegExp, string][] = [
    [/клипс|болт|гайк|шайб|крепёж|креплен/iu, 'Крепления'],
    [/чехол|тент/iu, 'Защита'],
    [/бампер/iu, 'Бамперы'],
    [/крыл/iu, 'Крылья'],
    [/капот/iu, 'Капот'],
    [/двер/iu, 'Двери'],
    [/зеркал/iu, 'Зеркала'],
    [/решет/iu, 'Решетка радиатора'],
    [/порог/iu, 'Пороги'],
    [/лонжерон|балк/iu, 'Балки, лонжероны'],
    [/кузов/iu, 'Кузов по частям'],
  ];

  for (const [pattern, value] of rules) {
    if (pattern.test(name)) return value;
  }

  return 'Кузов по частям';
}

/**
 * Avito сверяет Brand с справочником с учётом регистра/написания.
 * Для известных расхождений прайса и справочника — детерминированные алиасы.
 */
const AVITO_BRAND_ALIASES: ReadonlyMap<string, string> = new Map([
  ['Master KiT', 'MasterKit'],
  ['BM', 'BM Catalysts'],
  ['Citroen/Peugeot', 'Peugeot-Citroen'],
  ['PROMATIX', 'Promata'],
  ['BATREX', 'Batrex'],
  ['SAMSON', 'Samsonas Motorsport'],
  ['Chery/Exeed', 'CHERY'],
  ['JIKIU', 'Jikiu'],
  ['Marshall', 'MARSHALL'],
  ['TUBOR', 'Tubor'],
  ['Kashiyama', 'MKKASHIYAMA'],
  ['Nissan', 'NISSAN'],
  ['No Brand Rossko', 'Master'],
  ['SIPL', 'Master'],
  ['Toyota', 'TOYOTA'],
  ['Hyundai/Kia', 'Hyundai-KIA'],
  ['SB Nagamochi', 'SBNAGAMOCHI'],
  ['GM', 'General Motors'],
  ['TRANSMASTER', 'TRANSMASTER UNIVERSAL'],
  ['Meat&Doria', 'MEAT & DORIA'],
  ['Mercedes', 'MERCEDES-BENZ'],
  ['AVTOPRIBOR', 'Автоприбор'],
  ['Maruichi', '1-56 (Maruichi)'],
  ['Лукойл', 'LUKOIL'],
  ['O.S.K.', 'OSK'],
  ['Haval/GWM', 'Haval'],
  ['Unevix', 'Unevix Plastic auto'],
  ['APlus', 'Master'],
  ['Ssangyong', 'SSANG YONG'],
]);

export function normalizeAvitoBrand(brand: string): string {
  return AVITO_BRAND_ALIASES.get(brand.trim()) ?? brand.trim();
}

/** OEM из артикула: Avito разрешает цифры, латиницу и дефис, до 50 символов. */
export function sanitizeOem(article: string): string {
  const cleaned = article
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9-]/gu, '')
    .slice(0, 50);

  return cleaned.length > 0 ? cleaned : 'NA';
}

/** Масла/автохимия: их нельзя публиковать в категории «Запчасти». */
export function isAvitoOilOrChemical(productName: string | null | undefined): boolean {
  const name = (productName ?? '').toLowerCase();
  if (name.length === 0) return false;
  // Запчасти и инструменты, в названии которых есть «масло/жидкость», но это не жидкость.
  if (/фильтр|насос|прокладк|сальник|щ[её]тк|радиатор|трубк|шланг|патрубок|поддон|крышк|кольц|втулк|маслоохлад|маслоприем|приспособлен|тестер|вороток|съемник|головк|ключ|инструмент|набор|оправк|держател|переходник|адаптер|кисть|салфетк|тряпк|губк/.test(name)) {
    return false;
  }
  return /мотор[а-яё.]*\s*масл|транс[а-яё.]*\s*масл|гидравл[а-яё.]*\s*масл|масло\s+(моторн|транс|гидравли|компрессорн|редукторн)|антифриз|охлаждающ|тормозн[а-яё]*\s*жидкост|жидкост[а-яё]*\s*(гур|гидроусил|омывател)|стеклоомывающ|омывател|присадк|смазк|промыв|очист|шампун|герметик|автохими|полирол|активная пена|средство для|atf|cvt|power steering|dot\s?[3-6]|смазочн|синт[а-яё.]*\s*масл/iu.test(name);
}

export interface AvitoOilFields {
  readonly productType: string;
  readonly sae?: string;
  readonly volume?: string;
  readonly acea?: string;
  readonly api?: string;
  readonly oemOil?: string;
  readonly atf?: string;
  readonly color?: string;
  readonly dot?: string;
  readonly astm?: string;
}

function firstMatch(text: string, pattern: RegExp, fallback: string): string {
  return pattern.exec(text)?.[1]?.trim() ?? fallback;
}

function parseVolume(text: string): string {
  const m = /(\d+(?:[.,]\d+)?)\s*(мл|ml|л|l|кг|kg)(?![а-яёa-z])/iu.exec(text);
  if (!m?.[1] || !m[2]) return '1';
  const value = Number(m[1].replace(',', '.'));
  const unit = m[2].toLowerCase();
  const liters = unit === 'мл' || unit === 'ml' ? value / 1000 : value;
  return String(Math.max(0.1, Math.round(liters * 1000) / 1000));
}

/** Точный ProductType и обязательные поля для масел/автохимии. */
export function classifyAvitoOil(productName: string | null | undefined): AvitoOilFields | null {
  const text = (productName ?? '').trim();
  if (!isAvitoOilOrChemical(text)) return null;
  const n = text.toLowerCase();
  const volume = parseVolume(text);
  const saeRaw = firstMatch(text, /((?:0W|5W|10W|15W|20W|25W|75W|80W|85W)[- ]?\d{1,2})/iu, '5W-30');
  const sae = saeRaw.replace(/^(\d+W)[- ]?(\d+)$/iu, '$1-$2');
  const acea = firstMatch(text, /\b(A[1-9]\/B[1-9]|C[1-6]|E[4-9])\b/iu, 'A3/B4');
  const api = firstMatch(text, /\b(SN|SP|SM|SL|SJ|CF|CH-4|CI-4|CJ-4|GL-4|GL-5)\b/iu, 'SN');
  if (/антифриз|охлаждающ/iu.test(n)) {
    const color = /желт/iu.test(n) ? 'желтый' : /красн/iu.test(n) ? 'красный' : /розов/iu.test(n) ? 'розовый' : /син/iu.test(n) ? 'синий' : /оранж/iu.test(n) ? 'оранжевый' : /фиолет/iu.test(n) ? 'фиолетовый' : 'зеленый';
    return { productType: 'Охлаждающие жидкости', volume, color, astm: 'D3306', oemOil: 'Нет' };
  }
  if (/тормозн[а-яё]*\s*жидкост|жидкост[а-яё]*\s*тормозн|dot\s?[3-6]/iu.test(n)) {
    const dotRaw = firstMatch(text, /\bDOT[- ]?(3|4\+?|5\.1|5|6)\b/iu, '4');
    return { productType: 'Тормозные жидкости', volume, dot: `DOT ${dotRaw}`, oemOil: 'Нет' };
  }
  if (/жидкост[а-яё]*\s*(?:для\s+)?гур|гидроусил|гидравлическ|power steering|hydraulic/iu.test(n)) {
    return { productType: 'Гидравлические жидкости', volume, oemOil: 'Нет' };
  }
  if (/омывател|стеклоомывающ/iu.test(n)) {
    return { productType: 'Жидкости для омывателя стекла' };
  }
  if (/atf|cvt|транс[а-яё.]*\s*масл|gl-?\d|75w|80w|85w/iu.test(n)) {
    const atf = /cvt/iu.test(n) ? 'CVT' : /dexron|d-?iii|d-?ii/iu.test(n) ? 'Dexron III' : /atf/iu.test(n) ? 'ATF' : 'Dexron III';
    return { productType: 'Трансмиссионные масла', volume, sae, atf, api, oemOil: 'Нет' };
  }
  if (/полирол|шампун|активная пена|чернитель|клей|спрей|полимер|пропитк|растворител|очистк|очистител|средство для/iu.test(n)) {
    return { productType: 'Автокосметика и аксессуары' };
  }
  if (/присадк|смазк|промыв|раскоксов|герметик|консервант|антискотч|жидкий ключ/iu.test(n)) {
    return { productType: 'Промывочные жидкости, присадки и смазки' };
  }
  if (/мотор|0w|5w|10w|15w|20w|30|40/iu.test(n)) {
    return { productType: 'Моторные масла', volume, sae, acea, api, oemOil: 'Нет' };
  }
  return { productType: 'Другие масла' };
}

export interface AvitoBatterySpecs {
  readonly voltage: string;
  readonly capacity: string;
  readonly dcl: string;
  readonly polarity: string;
  readonly technicLength: string;
  readonly technicWidth: string;
  readonly technicHeight: string;
}

/** Разбор параметров аккумулятора из названия/описания; безопасные дефолты. */
export function parseAvitoBatterySpecs(productName: string | null | undefined): AvitoBatterySpecs {
  const text = productName ?? '';
  const capacity = /(\d{2,3})\s*(?:ah|а·ч|ач)/iu.exec(text)?.[1] ?? '60';
  const dcl = /(\d{3,4})\s*(?:a|а)\b/iu.exec(text)?.[1] ?? '500';
  const dims = /(\d{3})\s*[xх*]\s*(\d{2,3})\s*[xх*]\s*(\d{2,3})/iu.exec(text);
  const polarity = /обр|обрат/iu.test(text) ? 'Обратная' : /прям/iu.test(text) ? 'Прямая' : 'Обратная';
  return {
    voltage: '12',
    capacity,
    dcl,
    polarity,
    technicLength: dims?.[1] ?? '242',
    technicWidth: dims?.[2] ?? '175',
    technicHeight: dims?.[3] ?? '190',
  };
}

export function normalizeAvitoProductName(value: string | null | undefined): string {
  return stripHtml(value ?? '', false)
    .split('\n')[0]
    ?.replace(/\s*\|\s*/gu, ', ')
    .replace(/\s+/gu, ' ')
    .replace(/[,;]+\s*$/u, '')
    .replace(/,\s*,/gu, ',')
    .trim() ?? '';
}

const cleanProductName = normalizeAvitoProductName;

function ean13(seed: string): string {
  const hash = createHash('sha256').update(seed).digest();
  const digits: number[] = [];
  for (let i = 0; digits.length < 12; i += 1) digits.push(hash[i % hash.length]! % 10);
  const sum = digits.reduce((acc, digit, index) => acc + digit * (index % 2 === 0 ? 1 : 3), 0);
  const check = (10 - (sum % 10)) % 10;
  return `${digits.join('')}${check}`;
}

export interface AvitoDeliveryFields {
  readonly deliveryOptions: readonly string[];
  readonly weightKg: string;
  readonly lengthCm: string;
  readonly heightCm: string;
  readonly widthCm: string;
  readonly tnved: string;
  readonly okpd2: string;
  readonly noDocuments: string;
  readonly returnPolicy: string;
  readonly codeGtin: string;
  readonly squareSymbol: string;
}

/** Параметры Авито Доставки; коды — обобщённые для группы товара. */
export function buildAvitoDelivery(
  productName: string | null | undefined,
  article: string,
  adId: string,
): AvitoDeliveryFields {
  const name = cleanProductName(productName);
  const oil = isAvitoOilOrChemical(name);
  const battery = mapSparePartType(name) === 'Аккумуляторы';
  const tool = /вороток|съемник|головк|ключ|инструмент|домкрат|набор/iu.test(name);
  const volume = parseVolume(name);
  const volumeLiters = Number(volume);
  let weight = '0.5';
  let length = '20';
  let width = '15';
  let height = '10';
  if (oil) {
    weight = String(Math.max(0.3, Math.round(volumeLiters * 0.9 * 100) / 100));
    length = '10'; width = '10'; height = String(Math.max(12, Math.round(volumeLiters * 2 + 8)));
  } else if (battery) {
    weight = '15'; length = '30'; width = '20'; height = '25';
  } else if (tool) {
    weight = '1'; length = '30'; width = '20'; height = '10';
  } else if (/диск|барабан|суппорт/iu.test(name)) {
    weight = '8'; length = '30'; width = '30'; height = '10';
  } else if (/фильтр/iu.test(name)) {
    weight = '0.5'; length = '25'; width = '15'; height = '15';
  }
  const tnved = oil ? '3403 19 900 0' : battery ? '8507 10 200 0' : tool ? '8205 90 000 0' : '8708 99 970 9';
  const spare = mapSparePartType(name);
  const okpd2 = oil
    ? '19.20.29.110'
    : battery
      ? '27.20.21.110'
      : tool
        ? '25.73.30.000'
        : spare === 'Подвеска'
          ? '29.32.30.210'
          : spare === 'Тормозная система'
            ? '29.32.30.130'
            : spare === 'Рулевое управление'
              ? '29.32.30.150'
              : spare === 'Система охлаждения'
                ? '29.32.30.170'
                : spare === 'Кузов'
                  ? '29.32.30.230'
                  : spare === 'Трансмиссия и привод'
                    ? '29.32.30.240'
                    : spare === 'Электрооборудование'
                      ? '29.32.30.160'
                      : '29.32.30.390';
  return {
    deliveryOptions: ['ПВЗ', 'Курьер'],
    weightKg: weight,
    lengthCm: length,
    heightCm: height,
    widthCm: width,
    tnved,
    okpd2,
    noDocuments: 'Подтверждаю',
    returnPolicy: 'По любой причине — 14 дней',
    codeGtin: ean13(`${article}:${adId}`),
    squareSymbol: 'Нет',
  };
}

/** Заголовок Avito: тип детали + бренд + артикул, не длиннее 50 символов. */
export function buildAvitoTitle(
  productName: string | null | undefined,
  brand: string,
  article: string,
  rendered: string,
): string {
  const name = cleanProductName(productName);
  const suffix = `${brand} ${article}`.trim();
  const generic = /^(запчасть|товар|деталь)$/iu.test(name);
  let title = rendered.trim();
  const nameProbe = name.slice(0, Math.min(12, name.length)).toLowerCase();

  if (name.length > 0 && !generic && !title.toLowerCase().includes(nameProbe)) {
    title = `${name} ${suffix}`;
  }
  if (title.length === 0) title = suffix;
  if (title.length <= 50) return title;

  const tail = suffix.length > 0 ? suffix : title.slice(-20);
  const room = Math.max(0, 50 - tail.length - 1);
  const head = room >= 6 ? `${name.slice(0, room).trim()} ` : '';
  const result = `${head}${tail}`.trim();
  return result.length <= 50 ? result : result.slice(0, 50).trim();
}

/** Блок применяемости: тип, возможная марка из названия, VIN-проверка. */
export function buildAvitoCompatibility(
  productName: string | null | undefined,
  brand: string,
  article: string,
): string {
  const name = cleanProductName(productName);
  const partType = mapSparePartType(name);
  const lines: string[] = ['Применяемость:', `• Тип запчасти: ${partType}.`];
  const car = /для\s+(?:а\/м\s+)?([A-Za-zА-Яа-яЁё0-9][A-Za-zА-Яа-яЁё0-9 /-]{2,40})/iu.exec(name)?.[1]?.trim();
  if (car !== undefined && car.length > 0) lines.push(`• В названии указано: ${car}.`);
  if (isAvitoOilOrChemical(name)) {
    lines.push('• Масло/автохимия. Подходит для бензиновых и дизельных двигателей; проверьте допуски и объём по руководству автомобиля.');
  } else if (mapSparePartType(name) === 'Аккумуляторы') {
    lines.push('• Аккумулятор 12 В. Проверьте полярность, габариты, ёмкость и пусковой ток перед установкой.');
  } else {
    lines.push('• Подходит для легковых автомобилей. Точную совместимость по марке, модели, году и номеру кузова уточняйте по VIN.');
  }
  lines.push(`• Перед покупкой сверьте артикул ${brand} ${article} с номером в каталоге или на старой детали.`);
  return lines.join('\n');
}

/** Детерминированный ads XML: порядок по productKey (передаётся уже отсортированным). */
export function buildAdsXml(rows: readonly AdXmlRow[]): AdsXmlResult {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Ads formatVersion="3" target="Avito.ru">',
  ];

  for (const row of rows) {
    lines.push('  <Ad>');
    lines.push(`    <Id>${escapeXmlText(row.adId)}</Id>`);
    for (const [tag, value] of [
      ['Category', row.category],
      ['GoodsType', row.goodsType],
      ['AdType', row.adType],
      ['ProductType', row.productType ?? ''],
      ['SparePartType', row.sparePartType ?? ''],
      ['EngineSparePartType', row.engineSparePartType ?? ''],
      ['TransmissionSparePartType', row.transmissionSparePartType ?? ''],
      ['BodySparePartType', row.bodySparePartType ?? ''],
      ['OEM', row.oem ?? ''],
      ['Voltage', row.voltage ?? ''],
      ['Capacity', row.capacity ?? ''],
      ['DCL', row.dcl ?? ''],
      ['Polarity', row.polarity ?? ''],
      ['TechnicLength', row.technicLength ?? ''],
      ['TechnicWidth', row.technicWidth ?? ''],
      ['TechnicHeight', row.technicHeight ?? ''],
      ['SAE', row.sae ?? ''],
      ['Volume', row.volume ?? ''],
      ['ACEA', row.acea ?? ''],
      ['API', row.api ?? ''],
      ['OEMOil', row.oemOil ?? ''],
      ['ATF', row.atf ?? ''],
      ['Color', row.color ?? ''],
      ['DOT', row.dot ?? ''],
      ['ASTM', row.astm ?? ''],
      ['Title', row.title],
      ['Description', row.description],
      ['Price', formatAvitoPrice(row.priceKopecks)],
      ['Condition', row.condition],
      ['Availability', row.availability],
      ['Brand', row.brand],
      ['ManagerName', row.managerName],
      ['ContactPhone', row.contactPhone],
      ['Address', row.address],
      ['WeightForDelivery', row.weightKg ?? ''],
      ['LengthForDelivery', row.lengthCm ?? ''],
      ['HeightForDelivery', row.heightCm ?? ''],
      ['WidthForDelivery', row.widthCm ?? ''],
      ['ReturnPolicy', row.returnPolicy ?? ''],
      ['TNVED', row.tnved ?? ''],
      ['OKPD2', row.okpd2 ?? ''],
      ['NoDocuments', row.noDocuments ?? ''],
      ['SquareSymbol', row.squareSymbol ?? ''],
      ['CodeGTIN', row.codeGtin ?? ''],
    ] as const) {
      const text = value.trim();
      if (text.length > 0) lines.push(`    <${tag}>${escapeXmlText(text)}</${tag}>`);
    }
    const deliveryOptions = row.deliveryOptions ?? [];
    if (deliveryOptions.length > 0) {
      lines.push('    <Delivery>');
      for (const option of deliveryOptions) lines.push(`      <Option>${escapeXmlText(option)}</Option>`);
      lines.push('    </Delivery>');
    }
    const images = row.images ?? [];
    if (images.length > 0) {
      lines.push('    <Images>');
      for (const url of images) {
        lines.push(`      <Image url="${escapeXml(url)}" />`);
      }
      lines.push('    </Images>');
    }
    lines.push('  </Ad>');
  }

  lines.push('</Ads>', '');

  return { xml: lines.join('\n'), issues: [] };
}

export interface StockXmlInput {
  readonly date: Date;
  readonly baseManifest: readonly { readonly adId: string; readonly productKey: string }[];
  readonly stockByProductKey: ReadonlyMap<string, number | 'unknown'>;
}

export interface StockXmlResult {
  readonly xml: string;
  readonly itemCount: number;
}

/** stock XML: id только из активного базового ads; unknown не превращается в 0. */
export function buildStockXml(input: StockXmlInput): StockXmlResult {
  const date = input.date.toISOString().replace(/\.\d{3}Z$/u, 'Z');
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<items date="${date}" formatVersion="1">`,
  ];
  let itemCount = 0;

  for (const item of [...input.baseManifest].sort((left, right) => (left.adId < right.adId ? -1 : 1))) {
    const stock = input.stockByProductKey.get(item.productKey);

    if (stock === undefined) {
      lines.push('  <item>', `    <id>${escapeXmlText(item.adId)}</id>`, '    <stock>0</stock>', '  </item>');
      itemCount += 1;
      continue;
    }
    if (stock === 'unknown') continue;

    const clamped = Math.max(0, Math.min(999_999, Math.trunc(stock)));
    lines.push('  <item>', `    <id>${escapeXmlText(item.adId)}</id>`, `    <stock>${clamped}</stock>`, '  </item>');
    itemCount += 1;
  }

  lines.push('</items>', '');

  return { xml: lines.join('\n'), itemCount };
}

export interface GenerationManifestItem {
  readonly adId: string;
  readonly productKey: string;
  readonly priceKopecks: number;
  readonly stock: number | null;
}

export interface GenerationDiff {
  readonly added: number;
  readonly removed: number;
  readonly priceChanged: number;
  readonly previousCount: number;
  readonly dropPercent: number;
}

export function buildDiff(
  current: readonly GenerationManifestItem[],
  previous: readonly GenerationManifestItem[] | null,
): GenerationDiff {
  const previousCount = previous?.length ?? 0;
  const currentByKey = new Map(current.map((item) => [item.productKey, item]));
  const previousByKey = new Map((previous ?? []).map((item) => [item.productKey, item]));
  let added = 0;
  let removed = 0;
  let priceChanged = 0;

  for (const item of current) {
    const before = previousByKey.get(item.productKey);
    if (before === undefined) added += 1;
    else if (before.priceKopecks !== item.priceKopecks) priceChanged += 1;
  }
  for (const item of previous ?? []) {
    if (!currentByKey.has(item.productKey)) removed += 1;
  }

  const dropPercent =
    previousCount === 0
      ? 0
      : Math.min(100, Math.max(0, ((previousCount - current.length) / previousCount) * 100));

  return { added, removed, priceChanged, previousCount, dropPercent: Math.round(dropPercent * 100) / 100 };
}

export interface GuardInput {
  readonly definition: AvitoDefinition;
  readonly generated: number;
  readonly diff: GenerationDiff;
  readonly sourceNotReady: boolean;
  readonly sourceStale: boolean;
}

export interface GenerationGuard {
  readonly code: string;
  readonly message: string;
}

export function computeGuards(input: GuardInput): GenerationGuard[] {
  const guards: GenerationGuard[] = [];

  if (input.definition.content.category.trim().length === 0) {
    guards.push({ code: 'category_missing', message: 'Не задана категория Авито' });
  }
  if (input.definition.content.address.trim().length === 0) {
    guards.push({ code: 'address_missing', message: 'Не задан адрес' });
  }
  if (input.sourceNotReady) {
    guards.push({ code: 'source_not_ready', message: 'У выбранного источника нет активной версии прайса' });
  }
  if (input.sourceStale) {
    guards.push({ code: 'source_stale', message: 'Активная версия источника старше maxSourceAgeHours' });
  }
  if (input.generated === 0) {
    guards.push({ code: 'empty_result', message: 'Генерация не содержит ни одного объявления' });
  }
  if (input.diff.previousCount > 0 && input.diff.dropPercent > input.definition.maxDropPercent) {
    guards.push({
      code: 'drop_over_limit',
      message: `Сокращение объявлений ${input.diff.dropPercent}% превышает maxDropPercent=${input.definition.maxDropPercent}%`,
    });
  }

  return guards;
}

export interface ProfileDefinitionRecord {
  readonly definition: AvitoDefinition;
}

/** Загруженный снимок источника для генерации. */
export interface SourceSnapshot {
  readonly sourceId: string;
  readonly versionId: string;
  readonly versionCreatedAt: Date;
  readonly version: PriceImportVersion;
}

export interface LoadedProfile {
  readonly profile: AvitoExportProfile;
  readonly definition: AvitoDefinition;
}

export interface PriceProfileLike {
  readonly profile: PriceProfile;
}

/** Ценовой профиль должен существовать и совпадать с ожидаемой версией. */
export function assertPriceProfileVersion(priceProfile: PriceProfile, expectedVersion: number): void {
  if (priceProfile.version !== expectedVersion) {
    throw new AppError(
      'VERSION_CONFLICT',
      `Ценовой профиль изменился: ожидается версия ${expectedVersion}, текущая ${priceProfile.version}`,
      409,
    );
  }
  if (!priceProfile.active) {
    throw new AppError('VERSION_CONFLICT', 'Ценовой профиль отключён', 409);
  }
}

export function parseDefinitionJson(value: Record<string, unknown>): AvitoDefinition {
  return normalizeAvitoDefinition(value);
}

export function generationRequestHash(
  profileId: string,
  profileVersion: number,
  maxRows: number | null = null,
): string {
  return sha256Hex(JSON.stringify([profileId, profileVersion, maxRows]));
}

export function profileDraftHash(draft: unknown): string {
  return sha256Hex(JSON.stringify(draft));
}

/** Ответ generation preview: без закупки/секретов/внутренних id версий. */
export function previewItem(row: AdXmlRow): Record<string, unknown> {
  return {
    adId: row.adId,
    productKey: row.productKey,
    price: formatRubles(row.priceKopecks),
    title: row.title,
    condition: row.condition,
    availability: row.availability,
  };
}

export interface ExistingActiveGeneration {
  readonly generation: AvitoGeneration;
  readonly manifest: readonly GenerationManifestItem[] | null;
}

export const AVITO_AUDIT = {
  profileCreated: 'avito.profile_created',
  profileUpdated: 'avito.profile_updated',
  profileCopied: 'avito.profile_copied',
  profileEnabledChanged: 'avito.profile_enabled_changed',
  profileDeleted: 'avito.profile_deleted',
  generationCreated: 'avito.generation_created',
  generationActivated: 'avito.generation_activated',
  generationFailed: 'avito.generation_failed',
  feedTokenCreated: 'avito.feed_token_created',
  feedTokenRotated: 'avito.feed_token_rotated',
  feedTokenRevoked: 'avito.feed_token_revoked',
} as const;

export const HTML_ENTITY_RESTORE = HTML_ENTITY_LIKE;

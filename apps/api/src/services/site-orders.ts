/** Заявки/заказы покупателей сайта: состав, розничная сумма, контакты. */
import { randomUUID } from 'node:crypto';

import type { Database } from '@autopartsdemo/db';
import { siteOrderItems, siteOrders } from '@autopartsdemo/db';
import { and, desc, eq, inArray } from 'drizzle-orm';

import { calcApplyKopecks, getBonusBalance } from './bonuses.js';
import { loadSiteOffers } from './site-offers.js';
import { loadSiteOffers as loadConfirmedOffers } from './site-offers-v3.js';

export const SITE_ORDER_ITEM_UNAVAILABLE = 'SITE_ORDER_ITEM_UNAVAILABLE';
export const SITE_ORDER_LIMIT = 'SITE_ORDER_LIMIT';

export class SiteOrderError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = 'SiteOrderError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface SiteOrderItemInput {
  readonly brand: string;
  readonly article: string;
  readonly name?: string;
  readonly quantity: number;
  readonly expectedPriceKopecks?: number | undefined;
  readonly expectedDeliveryDays?: number | undefined;
}

export interface CreateSiteOrderInput {
  readonly db: Database;
  readonly companyId: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly phone: string;
  readonly email: string;
  readonly deliveryMethod: 'pickup' | 'delivery';
  readonly address?: string;
  readonly comment?: string;
  readonly items: readonly SiteOrderItemInput[];
  /** Сколько бонусов клиент хочет списать (лимит 30% и баланс проверит сервис). */
  readonly useBonusesKopecks?: number;
  readonly suppliers?: Parameters<typeof loadSiteOffers>[0]['suppliers'];
  readonly photoLibraryTransport?: Parameters<typeof loadSiteOffers>[0]['photoLibraryTransport'];
}

export interface SiteOrderItemDto {
  readonly id: string;
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly priceKopecks: number;
  readonly quantity: number;
  readonly deliveryDays: number;
}

export interface SiteOrderDto {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly totalKopecks: number;
  readonly customerName: string;
  readonly phone: string;
  readonly email: string;
  readonly deliveryMethod: 'pickup' | 'delivery';
  readonly address: string | null;
  readonly comment: string | null;
  readonly createdAt: string;
  readonly items: readonly SiteOrderItemDto[];
}

interface ResolvedLine {
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly priceKopecks: number;
  readonly quantity: number;
  readonly deliveryDays: number;
}

const MAX_ITEMS = 20;
const MAX_QUANTITY = 99;

function normalizeText(value: string, max: number): string {
  return value.trim().slice(0, max);
}

function itemKey(brand: string, article: string): string {
  return `${brand.trim().toUpperCase()}|${article.trim().toUpperCase()}`;
}

/** Пересчитывает цену по актуальным офферам и собирает строки заказа. */
async function resolveLines(input: CreateSiteOrderInput): Promise<ResolvedLine[]> {
  const merged = new Map<string, { brand: string; article: string; name: string; quantity: number }>();
  for (const item of input.items) {
    const brand = normalizeText(item.brand, 120);
    const article = normalizeText(item.article, 240);
    if (brand.length === 0 || article.length === 0) {
      throw new SiteOrderError('VALIDATION_ERROR', 'В заказе есть позиция без бренда или артикула', 400);
    }
    const quantity = Math.min(MAX_QUANTITY, Math.max(1, Math.trunc(item.quantity)));
    const key = itemKey(brand, article);
    const existing = merged.get(key);
    if (existing === undefined) {
      merged.set(key, {
        brand,
        article,
        name: normalizeText(item.name ?? `${brand} ${article}`, 240) || `${brand} ${article}`,
        quantity,
      });
    } else {
      existing.quantity = Math.min(MAX_QUANTITY, existing.quantity + quantity);
    }
  }

  const entries = [...merged.values()];
  if (entries.length === 0) {
    throw new SiteOrderError('VALIDATION_ERROR', 'Корзина пуста', 400);
  }
  if (entries.length > MAX_ITEMS) {
    throw new SiteOrderError(SITE_ORDER_LIMIT, `В одном заказе не больше ${MAX_ITEMS} позиций`, 400);
  }

  const resolved = await Promise.all(
    entries.map(async (entry) => {
      const result = await loadSiteOffers({
        db: input.db,
        companyId: input.companyId,
        brand: entry.brand,
        article: entry.article,
        ...(input.suppliers === undefined ? {} : { suppliers: input.suppliers }),
        ...(input.photoLibraryTransport === undefined
          ? {}
          : { photoLibraryTransport: input.photoLibraryTransport }),
      });
      // Не подменяем заказанный артикул более дешёвым аналогом: сначала ищем
      // точное совпадение бренда+артикула, затем — предложение, которое сам
      // поставщик пометил как оригинал для этого запроса.
      const identity = (value: string): string =>
        value.normalize('NFC').toUpperCase().replace(/[^A-Z0-9А-ЯЁ]/gu, '');
      const exact = result.offers.filter(
        (offer) =>
          identity(offer.brand) === identity(entry.brand) &&
          identity(offer.article) === identity(entry.article),
      );
      const eligible = exact.length > 0 ? exact : result.offers.filter((offer) => offer.isOriginal);
      const cheapest = [...eligible].sort(
        (a, b) =>
          a.retailPriceKopecks - b.retailPriceKopecks || a.deliveryDays - b.deliveryDays,
      )[0];
      if (cheapest === undefined) {
        throw new SiteOrderError(
          SITE_ORDER_ITEM_UNAVAILABLE,
          `Позиция ${entry.brand} ${entry.article} недоступна для заказа`,
          400,
        );
      }
      return {
        brand: entry.brand,
        article: entry.article,
        name: cheapest.name || entry.name || `${entry.brand} ${entry.article}`,
        priceKopecks: cheapest.retailPriceKopecks,
        quantity: entry.quantity,
        deliveryDays: cheapest.deliveryDays,
      };
    }),
  );

  return resolved;
}

type ConfirmedInput = Omit<CreateSiteOrderInput, 'items'> & {
  items: readonly (SiteOrderItemInput & { expectedPriceKopecks: number; expectedDeliveryDays: number })[]
}
function hasConfirmedTerms(items: CreateSiteOrderInput['items']): items is ConfirmedInput['items'] {
  return items.length > 0 && items.every(i => i.expectedPriceKopecks !== undefined && i.expectedDeliveryDays !== undefined);
}

async function resolveConfirmedLines(input: ConfirmedInput): Promise<ResolvedLine[]> {
  const grouped = new Map<string, ConfirmedInput["items"][number]>()
  for (const item of input.items) {
    if (!item.brand.trim() || !item.article.trim() || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_QUANTITY) {
      throw new SiteOrderError('VALIDATION_ERROR', 'Проверьте состав корзины', 400)
    }
    const key = JSON.stringify([item.brand.trim().toUpperCase(), item.article.trim().toUpperCase(), item.expectedPriceKopecks, item.expectedDeliveryDays])
    const quantity = (grouped.get(key)?.quantity ?? 0) + item.quantity
    if (quantity > MAX_QUANTITY) throw new SiteOrderError(SITE_ORDER_LIMIT, 'Не более 99 штук в позиции', 400)
    grouped.set(key, { ...item, quantity })
  }
  if (!grouped.size || grouped.size > MAX_ITEMS) throw new SiteOrderError(SITE_ORDER_LIMIT, 'В заказе должно быть от 1 до 20 позиций', 400)
  const searches = new Map<string, ReturnType<typeof loadConfirmedOffers>>()
  const identity = (s: string) => s.trim().normalize('NFC').toUpperCase()
  return Promise.all([...grouped.values()].map(async (item) => {
    const key = JSON.stringify([identity(item.brand), identity(item.article)])
    let promise = searches.get(key)
    if (!promise) {
      promise = loadConfirmedOffers({
        db: input.db, companyId: input.companyId, brand: item.brand, article: item.article, forCheckout: true,
        expectedTerms: [...grouped.values()].filter(row => identity(row.brand) === identity(item.brand) &&
          identity(row.article) === identity(item.article)).map(row => ({
            price: row.expectedPriceKopecks, days: row.expectedDeliveryDays, quantity: row.quantity,
          })),
        ...(input.suppliers === undefined ? {} : { suppliers: input.suppliers }),
        ...(input.photoLibraryTransport === undefined ? {} : { photoLibraryTransport: input.photoLibraryTransport }),
      })
      searches.set(key, promise)
    }
    const offer = (await promise).offers.find(o => identity(o.brand) === identity(item.brand) &&
      identity(o.article) === identity(item.article) && o.retailPriceKopecks === item.expectedPriceKopecks && o.deliveryDays === item.expectedDeliveryDays)
    if (!offer || offer.quantity < item.quantity) {
      throw new SiteOrderError(SITE_ORDER_ITEM_UNAVAILABLE, 'Цена, срок или остаток изменились. Выберите актуальное предложение в каталоге.', 409)
    }
    return { brand: offer.brand, article: offer.article, name: offer.name || item.name || item.article, priceKopecks: offer.retailPriceKopecks, deliveryDays: offer.deliveryDays, quantity: item.quantity }
  }))
}

function orderNumber(now: Date): string {
  return `SA-${now.toISOString().slice(0, 10).replace(/-/gu, '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

function toOrderDto(
  order: typeof siteOrders.$inferSelect,
  items: readonly (typeof siteOrderItems.$inferSelect)[],
): SiteOrderDto {
  return {
    id: order.id,
    number: order.number,
    status: order.status,
    totalKopecks: order.totalKopecks,
    customerName: order.customerName,
    phone: order.phone,
    email: order.email,
    deliveryMethod: order.deliveryMethod === 'delivery' ? 'delivery' : 'pickup',
    address: order.address,
    comment: order.comment,
    createdAt: order.createdAt.toISOString(),
    items: items.map((item) => ({
      id: item.id,
      brand: item.brand,
      article: item.article,
      name: item.name,
      priceKopecks: item.priceKopecks,
      quantity: item.quantity,
      deliveryDays: item.deliveryDays,
    })),
  };
}

export async function createSiteOrder(input: CreateSiteOrderInput): Promise<SiteOrderDto> {
  const wantsConfirmation = input.items.some(i => i.expectedPriceKopecks !== undefined || i.expectedDeliveryDays !== undefined);
  if (wantsConfirmation && !hasConfirmedTerms(input.items))
    throw new SiteOrderError('VALIDATION_ERROR', 'Для каждой позиции укажите цену и срок вместе.', 400);
  const lines = hasConfirmedTerms(input.items)
    ? await resolveConfirmedLines({ ...input, items: input.items })
    : await resolveLines(input);
  const subtotalKopecks = lines.reduce((sum, line) => sum + line.priceKopecks * line.quantity, 0);
  const bonusBalance = await getBonusBalance(input.db, input.companyId, input.phone);
  const bonusSpentKopecks = calcApplyKopecks(
    input.useBonusesKopecks ?? 0,
    bonusBalance,
    subtotalKopecks,
  );
  const totalKopecks = subtotalKopecks - bonusSpentKopecks;
  const now = new Date();
  const number = orderNumber(now);

  const result = await input.db.transaction(async (tx) => {
    const insertedOrders = await tx
      .insert(siteOrders)
      .values({
        companyId: input.companyId,
        customerId: input.customerId,
        number,
        status: 'new',
        totalKopecks,
        bonusSpentKopecks,
        customerName: normalizeText(input.customerName, 200),
        phone: normalizeText(input.phone, 40),
        email: normalizeText(input.email, 320).toLowerCase(),
        deliveryMethod: input.deliveryMethod,
        address: input.address === undefined ? null : normalizeText(input.address, 500),
        comment: input.comment === undefined ? null : normalizeText(input.comment, 1000),
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    const order = insertedOrders[0];
    if (order === undefined) throw new SiteOrderError('SITE_ORDER_WRITE_FAILED', 'Не удалось создать заказ', 500);

    const insertedItems = await tx
      .insert(siteOrderItems)
      .values(
        lines.map((line) => ({
          orderId: order.id,
          brand: line.brand,
          article: line.article,
          name: line.name,
          priceKopecks: line.priceKopecks,
          quantity: line.quantity,
          deliveryDays: line.deliveryDays,
        })),
      )
      .returning();

    return { order, items: insertedItems };
  });

  return toOrderDto(result.order, result.items);
}

export async function listSiteOrders(
  db: Database,
  companyId: string,
  customerId: string,
): Promise<readonly SiteOrderDto[]> {
  const orders = await db
    .select()
    .from(siteOrders)
    .where(and(eq(siteOrders.companyId, companyId), eq(siteOrders.customerId, customerId)))
    .orderBy(desc(siteOrders.createdAt))
    .limit(50);
  return ordersWithItems(db, orders);
}

async function ordersWithItems(db: Database, orders: (typeof siteOrders.$inferSelect)[]): Promise<readonly SiteOrderDto[]> {
  if (!orders.length) return [];
  const items = await db
    .select()
    .from(siteOrderItems)
    .where(inArray(siteOrderItems.orderId, orders.map((order) => order.id)));
  const byOrder = new Map<string, (typeof siteOrderItems.$inferSelect)[]>();
  for (const item of items) {
    const list = byOrder.get(item.orderId) ?? [];
    list.push(item);
    byOrder.set(item.orderId, list);
  }
  return orders.map((order) => toOrderDto(order, byOrder.get(order.id) ?? []));
}

/** Staff see the original website purchase, not another potentially executable order. */
export async function listIncomingSiteOrders(db: Database, companyId: string, offset: number, limit: number) {
  const orders = await db.select().from(siteOrders).where(eq(siteOrders.companyId, companyId))
    .orderBy(desc(siteOrders.createdAt), desc(siteOrders.id)).offset(offset).limit(limit + 1);
  return { items: await ordersWithItems(db, orders.slice(0, limit)), hasMore: orders.length > limit };
}

export async function getSiteOrder(
  db: Database,
  companyId: string,
  customerId: string,
  orderId: string,
): Promise<SiteOrderDto | null> {
  const orders = await db
    .select()
    .from(siteOrders)
    .where(
      and(
        eq(siteOrders.id, orderId),
        eq(siteOrders.companyId, companyId),
        eq(siteOrders.customerId, customerId),
      ),
    )
    .limit(1);
  const order = orders[0];
  if (order === undefined) return null;
  const items = await db.select().from(siteOrderItems).where(eq(siteOrderItems.orderId, order.id));
  return toOrderDto(order, items);
}

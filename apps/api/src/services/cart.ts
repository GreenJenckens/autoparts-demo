import { ValidationError } from '@autopartsdemo/core';
import type { Cart, CartItem, Database, PriceProfile } from '@autopartsdemo/db';
import { cartItems, carts, priceProfiles, quoteOffers, quoteSearches } from '@autopartsdemo/db';
import { and, asc, eq } from 'drizzle-orm';

import { DEFAULT_PROFILE } from './catalog-settings.js';
import { calculateRetail } from './price.js';
import { lineKopecks, sumKopecksSafe } from '../lib/orders.js';

export interface CartItemDto {
  readonly id: string;
  readonly position: number;
  readonly supplierId: string | null;
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly qty: number;
  readonly retailPriceKopecks: number;
  readonly purchasePriceKopecks?: number;
  readonly marginKopecks?: number;
  readonly lineRetailKopecks: number;
  readonly linePurchaseKopecks?: number;
  readonly lineMarginKopecks?: number;
  readonly deliveryDays: number;
  readonly isOriginal: boolean;
  readonly quoteOfferId: string | null;
  /** manual — позиция введена вручную, а не получена от поставщика (срез 7). */
  readonly origin: 'manual' | 'supplier';
}

export interface CartTotalsDto {
  readonly itemCount: number;
  readonly totalQty: number;
  readonly retailTotalKopecks: number;
  readonly purchaseTotalKopecks?: number;
  readonly marginTotalKopecks?: number;
}

export interface CartDto {
  readonly items: readonly CartItemDto[];
  readonly totals: CartTotalsDto;
}

export interface ManualCartSnapshot {
  readonly supplierId?: string | null;
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly retailPriceKopecks: number;
  readonly purchasePriceKopecks?: number;
  readonly deliveryDays?: number;
  readonly isOriginal?: boolean;
}

/** Одна корзина на пользователя: создаётся лениво. */
export async function getOrCreateCart(
  db: Database,
  companyId: string,
  userId: string,
): Promise<Cart> {
  const existing = await db
    .select()
    .from(carts)
    .where(and(eq(carts.companyId, companyId), eq(carts.userId, userId)))
    .limit(1);

  const cart = existing[0];

  if (cart !== undefined) {
    return cart;
  }

  const rows = await db.insert(carts).values({ companyId, userId }).returning();
  const created = rows[0];

  if (created === undefined) {
    throw new ValidationError('Не удалось создать корзину');
  }

  return created;
}

function toCartItemDto(row: CartItem, canSeePurchase: boolean): CartItemDto {
  const lineRetailKopecks = lineKopecks(row.qty, row.retailPriceKopecks);
  const base = {
    id: row.id,
    position: row.position,
    supplierId: row.supplierId,
    brand: row.brand,
    article: row.article,
    name: row.name,
    qty: row.qty,
    retailPriceKopecks: row.retailPriceKopecks,
    lineRetailKopecks,
    deliveryDays: row.deliveryDays,
    isOriginal: row.isOriginal,
    quoteOfferId: row.quoteOfferId,
    origin: (row.quoteOfferId === null ? 'manual' : 'supplier') as 'manual' | 'supplier',
  };

  if (!canSeePurchase || row.purchasePriceKopecks === null) {
    return base;
  }

  const linePurchaseKopecks = lineKopecks(row.qty, row.purchasePriceKopecks);
  const marginKopecks = row.retailPriceKopecks - row.purchasePriceKopecks;

  return {
    ...base,
    purchasePriceKopecks: row.purchasePriceKopecks,
    marginKopecks,
    linePurchaseKopecks,
    lineMarginKopecks: lineRetailKopecks - linePurchaseKopecks,
  };
}

export function toCartDto(rows: readonly CartItem[], canSeePurchase: boolean): CartDto {
  const items = rows.map((row) => toCartItemDto(row, canSeePurchase));
  const retailTotalKopecks = sumKopecksSafe(items.map((item) => item.lineRetailKopecks));
  const purchaseTotalKopecks = sumKopecksSafe(
    items.map((item) => item.linePurchaseKopecks ?? 0),
  );
  const marginTotalKopecks = sumKopecksSafe(items.map((item) => item.lineMarginKopecks ?? 0));

  const totals = canSeePurchase
    ? {
        itemCount: items.length,
        totalQty: items.reduce((sum, item) => sum + item.qty, 0),
        retailTotalKopecks,
        purchaseTotalKopecks,
        marginTotalKopecks,
      }
    : {
        itemCount: items.length,
        totalQty: items.reduce((sum, item) => sum + item.qty, 0),
        retailTotalKopecks,
      };

  return { items, totals };
}

export async function getCartRows(db: Database, cartId: string): Promise<CartItem[]> {
  return db.select().from(cartItems).where(eq(cartItems.cartId, cartId)).orderBy(asc(cartItems.position));
}

export async function getCartDto(
  db: Database,
  cart: Cart,
  canSeePurchase: boolean,
): Promise<CartDto> {
  return toCartDto(await getCartRows(db, cart.id), canSeePurchase);
}

async function nextPosition(db: Database, cartId: string): Promise<number> {
  const rows = await db
    .select({ position: cartItems.position })
    .from(cartItems)
    .where(eq(cartItems.cartId, cartId))
    .orderBy(asc(cartItems.position));

  const last = rows[rows.length - 1]?.position ?? 0;

  return last + 1;
}

/** Снимок оффера проценки: закупка из quote_offers, розница — по профилю поиска. */
export async function resolveQuoteOfferSnapshot(
  db: Database,
  companyId: string,
  quoteOfferId: string,
): Promise<{
  supplierId: string;
  brand: string;
  article: string;
  name: string;
  purchasePriceKopecks: number;
  retailPriceKopecks: number;
  deliveryDays: number;
  isOriginal: boolean;
}> {
  const rows = await db
    .select({ offer: quoteOffers, search: quoteSearches })
    .from(quoteOffers)
    .innerJoin(quoteSearches, eq(quoteOffers.searchId, quoteSearches.id))
    .where(and(eq(quoteOffers.id, quoteOfferId), eq(quoteSearches.companyId, companyId)))
    .limit(1);

  const row = rows[0];

  if (row === undefined) {
    throw new ValidationError('Предложение проценки не найдено');
  }

  if (row.offer.quantity <= 0) throw new ValidationError('У поставщика нет подтверждённого остатка. Обновите проценку или выберите другое предложение.');

  let profile: PriceProfile | undefined;

  if (row.search.profileId !== null) {
    profile = (
      await db
        .select()
        .from(priceProfiles)
        .where(and(eq(priceProfiles.id, row.search.profileId), eq(priceProfiles.companyId, companyId)))
        .limit(1)
    )[0];
  }

  const markupBp = profile?.markupBp ?? DEFAULT_PROFILE.markupBp;
  const fixedKopecks = profile?.fixedKopecks ?? DEFAULT_PROFILE.fixedKopecks;
  const rounding = (profile?.rounding ?? DEFAULT_PROFILE.rounding) as PriceProfile['rounding'];

  const calculation = calculateRetail({
    purchasePriceKopecks: row.offer.purchasePriceKopecks,
    markupBp,
    fixedKopecks,
    rounding: rounding as Parameters<typeof calculateRetail>[0]['rounding'],
  });

  return {
    supplierId: row.offer.supplierId,
    brand: row.offer.brand,
    article: row.offer.article,
    name: row.offer.name,
    purchasePriceKopecks: row.offer.purchasePriceKopecks,
    retailPriceKopecks: calculation.retailPriceKopecks,
    deliveryDays: row.offer.deliveryDays,
    isOriginal: row.offer.isOriginal,
  };
}

export async function addItemFromQuote(
  db: Database,
  companyId: string,
  cart: Cart,
  quoteOfferId: string,
  qty: number,
): Promise<void> {
  const snapshot = await resolveQuoteOfferSnapshot(db, companyId, quoteOfferId);

  const existing = await db
    .select()
    .from(cartItems)
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.quoteOfferId, quoteOfferId)))
    .limit(1);

  const current = existing[0];

  if (current !== undefined) {
    const nextQty = current.qty + qty;

    if (nextQty > 1000) {
      throw new ValidationError('Количество позиции не может быть больше 1000');
    }

    await db
      .update(cartItems)
      .set({ qty: nextQty, updatedAt: new Date() })
      .where(eq(cartItems.id, current.id));
  } else {
    await db.insert(cartItems).values({
      cartId: cart.id,
      position: await nextPosition(db, cart.id),
      supplierId: snapshot.supplierId,
      brand: snapshot.brand,
      article: snapshot.article,
      name: snapshot.name,
      qty,
      purchasePriceKopecks: snapshot.purchasePriceKopecks,
      retailPriceKopecks: snapshot.retailPriceKopecks,
      deliveryDays: snapshot.deliveryDays,
      isOriginal: snapshot.isOriginal,
      quoteOfferId,
    });
  }

  await db.update(carts).set({ updatedAt: new Date() }).where(eq(carts.id, cart.id));
}

export async function addManualItem(
  db: Database,
  cart: Cart,
  snapshot: ManualCartSnapshot,
  qty: number,
): Promise<void> {
  await db.insert(cartItems).values({
    cartId: cart.id,
    position: await nextPosition(db, cart.id),
    supplierId: snapshot.supplierId ?? null,
    brand: snapshot.brand,
    article: snapshot.article,
    name: snapshot.name,
    qty,
    purchasePriceKopecks: snapshot.purchasePriceKopecks ?? null,
    retailPriceKopecks: snapshot.retailPriceKopecks,
    deliveryDays: snapshot.deliveryDays ?? 0,
    isOriginal: snapshot.isOriginal ?? false,
    quoteOfferId: null,
  });

  await db.update(carts).set({ updatedAt: new Date() }).where(eq(carts.id, cart.id));
}

export async function updateCartItem(
  db: Database,
  cart: Cart,
  itemId: string,
  patch: { readonly qty?: number; readonly retailPriceKopecks?: number },
): Promise<boolean> {
  const existing = await db
    .select()
    .from(cartItems)
    .where(and(eq(cartItems.id, itemId), eq(cartItems.cartId, cart.id)))
    .limit(1);

  const item = existing[0];

  if (item === undefined) {
    return false;
  }

  await db
    .update(cartItems)
    .set({
      qty: patch.qty ?? item.qty,
      retailPriceKopecks: patch.retailPriceKopecks ?? item.retailPriceKopecks,
      updatedAt: new Date(),
    })
    .where(eq(cartItems.id, item.id));

  await db.update(carts).set({ updatedAt: new Date() }).where(eq(carts.id, cart.id));

  return true;
}

export async function deleteCartItem(
  db: Database,
  cart: Cart,
  itemId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(cartItems)
    .where(and(eq(cartItems.id, itemId), eq(cartItems.cartId, cart.id)))
    .returning({ id: cartItems.id });

  if (deleted.length === 0) {
    return false;
  }

  await db.update(carts).set({ updatedAt: new Date() }).where(eq(carts.id, cart.id));

  return true;
}

export async function clearCart(db: Database, cart: Cart): Promise<void> {
  await db.delete(cartItems).where(eq(cartItems.cartId, cart.id));
  await db.update(carts).set({ updatedAt: new Date() }).where(eq(carts.id, cart.id));
}

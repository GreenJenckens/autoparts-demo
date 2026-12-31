import { randomUUID } from 'node:crypto';

import { NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Database, OrderItem, SupplierOrder } from '@autopartsdemo/db';
import {
  auditLog,
  orderItems,
  quoteOffers,
  quoteSearches,
  orderStatusHistory,
  orders,
  supplierOrderContacts,
  supplierOrderItems,
  supplierOrders,
} from '@autopartsdemo/db';
import type {
  Offer,
  SupplierAdapter,
  SupplierId,
  SupplierOrderContext,
  SupplierOrderRequest,
  SupplierOrderResult,
  SupplierRegistry,
} from '@autopartsdemo/integrations';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../lib/db.js';
import { duplicateSupplierOrder, invalidTransition, notSupported } from '../lib/orders.js';
import { supplierRegistryFor } from '../lib/supplier-runtime.js';
import { writeAudit } from './audit.js';
import { getOrderRow, getOrderItems } from './orders.js';

export const SUPPLIER_ORDER_ACTIVE_STATUSES = ['draft', 'sent', 'confirmed', 'blocked_external'] as const;

/**
 * Выбор предложения поставщика для отправки заказа: остаток должен покрывать
 * количество, сохранённый склад имеет приоритет, среди остальных берётся
 * самый короткий срок. Предложение без `warehouseId` тоже годится — ТИСС,
 * Форум, Восход и А-Траст заказывают по внутреннему коду товара.
 */
export function pickSupplyOffer(
  offers: readonly Offer[],
  quantity: number,
  storedWarehouseId: string | null,
): Offer | undefined {
  const candidates = offers.filter((offer) => offer.quantity >= quantity);
  if (candidates.length === 0) return undefined;

  if (storedWarehouseId !== null) {
    const stored = candidates.find((offer) => offer.warehouseId === storedWarehouseId);
    if (stored !== undefined) return stored;
  }

  const withStock = candidates.filter((offer) => offer.warehouseId !== undefined);
  const pool = withStock.length > 0 ? withStock : candidates;
  return [...pool].sort((left, right) => left.deliveryDays - right.deliveryDays)[0];
}

export interface SupplierOrderQueueItemDto {
  readonly id: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly supplierId: string;
  readonly supplierTitle?: string;
  readonly status: string;
  readonly externalOrderId: string | null;
  readonly sendMethod: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly sentAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly itemCount: number;
  readonly qtyTotal: number;
  readonly availableActions: readonly string[];
}

export type SupplierOrderSendResult =
  | {
      readonly status: 'sent';
      readonly id: string;
      readonly supplierId: string;
      readonly orderId: string;
      readonly externalOrderId: string | null;
      readonly sentAt: string;
    }
  | {
      readonly status: 'blocked_external';
      readonly id: string;
      readonly supplierId: string;
      readonly orderId: string;
      readonly errorCode: string;
      readonly errorMessage: string;
      readonly missing: readonly string[];
    }
  | {
      readonly status: 'failed';
      readonly id: string;
      readonly supplierId: string;
      readonly orderId: string;
      readonly errorCode: string;
      readonly errorMessage: string;
    };

export async function getSupplierOrderRow(
  db: Database,
  companyId: string,
  supplierOrderId: string,
): Promise<SupplierOrder | undefined> {
  const rows = await db
    .select()
    .from(supplierOrders)
    .where(and(eq(supplierOrders.id, supplierOrderId), eq(supplierOrders.companyId, companyId)))
    .limit(1);

  return rows[0];
}

async function loadSupplierOrderItems(
  db: Database,
  supplierOrderId: string,
): Promise<
  Array<{
    supplierItemId: string;
    orderItemId: string;
    qty: number;
    comment: string | null;
    warehouseId: string | null;
    unitPriceKopecks: number | null;
    brand: string | null;
    article: string | null;
    orderItem: OrderItem;
  }>
> {
  const rows = await db
    .select({ supplierItem: supplierOrderItems, orderItem: orderItems })
    .from(supplierOrderItems)
    .innerJoin(orderItems, eq(supplierOrderItems.orderItemId, orderItems.id))
    .where(eq(supplierOrderItems.supplierOrderId, supplierOrderId));

  return rows.map((row) => ({
    supplierItemId: row.supplierItem.id,
    orderItemId: row.supplierItem.orderItemId,
    qty: row.supplierItem.qty,
    comment: row.supplierItem.comment,
    warehouseId: row.supplierItem.warehouseId,
    unitPriceKopecks: row.supplierItem.unitPriceKopecks,
    brand: row.supplierItem.brand,
    article: row.supplierItem.article,
    orderItem: row.orderItem,
  }));
}

const MEGAROS = 'megaros';
const INSTANT = 'megaros-instant-v1';
const REVIEW = 'megaros_reconcile';
const PRECHECK = 'megaros_preflight';
const REVIEW_TEXT = 'Статус попытки нужно сверить с Мегаросом. Повторная отправка заблокирована.';
function canClaim(row: SupplierOrder): boolean {
  return row.params?.protocol === INSTANT && row.externalOrderId === null && row.sentAt === null &&
    row.sendMethod === null && ((row.status === 'draft' && row.errorCode === null) ||
    (row.status === 'blocked_external' && row.errorCode === PRECHECK));
}

function availableActions(row: SupplierOrder): readonly string[] {
  if (row.supplierId === MEGAROS && !canClaim(row)) return [];
  const { status } = row;
  return status === 'draft' || status === 'blocked_external' || status === 'failed'
    ? ['send', 'mark_sent']
    : [];
}

export async function toSupplierOrderQueueItem(
  db: Database,
  row: SupplierOrder,
  supplierTitle?: string,
): Promise<SupplierOrderQueueItemDto> {
  const order = await getOrderRow(db, row.companyId, row.orderId);
  const items = await loadSupplierOrderItems(db, row.id);

  return {
    id: row.id,
    orderId: row.orderId,
    orderNumber: order?.number ?? 0,
    supplierId: row.supplierId,
    ...(supplierTitle === undefined ? {} : { supplierTitle }),
    status: row.status,
    externalOrderId: row.externalOrderId,
    sendMethod: row.sendMethod,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    sentAt: row.sentAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    itemCount: items.length,
    qtyTotal: items.reduce((sum, item) => sum + item.qty, 0),
    availableActions: availableActions(row),
  };
}

export async function listSupplierOrders(
  db: Database,
  companyId: string,
  status: string | undefined,
  limit: number,
  titles: ReadonlyMap<string, string> = new Map(),
): Promise<SupplierOrderQueueItemDto[]> {
  const conditions = [eq(supplierOrders.companyId, companyId)];

  if (status !== undefined) {
    conditions.push(eq(supplierOrders.status, status));
  }

  const rows = await db
    .select()
    .from(supplierOrders)
    .where(and(...conditions))
    .orderBy(asc(supplierOrders.createdAt))
    .limit(limit);

  const result: SupplierOrderQueueItemDto[] = [];

  for (const row of rows) {
    result.push(await toSupplierOrderQueueItem(db, row, titles.get(row.supplierId)));
  }

  return result;
}

export interface SupplierOrderItemInput {
  readonly orderItemId: string;
  readonly qty: number;
  readonly comment?: string;
}

/** Параметры, выбранные в окне заказа поставщику (только из API поставщика). */
export interface SupplierOrderParamsInput {
  readonly paymentMethodId?: string;
  readonly shipmentOfficeId?: string;
  readonly shipmentDate?: string;
  readonly accountScope?: string;
  readonly deliveryMethodId?: string;
  readonly addressId?: string;
  readonly organizationId?: string;
  readonly partialDelivery?: boolean;
  readonly contactName: string;
  readonly contactPhone: string;
  readonly comment?: string;
}

export interface CreateSupplierOrderParams {
  readonly companyId: string;
  readonly userId: string;
  readonly orderId: string;
  readonly supplierId: string;
  readonly orderItemIds?: readonly string[];
  readonly items?: readonly SupplierOrderItemInput[];
  readonly params?: SupplierOrderParamsInput;
}

/** Создаёт заказ поставщику из позиций заказа; при необходимости двигает заказ в supplier_ordered. */
export async function createSupplierOrder(
  db: Database,
  params: CreateSupplierOrderParams,
): Promise<SupplierOrderQueueItemDto> {
  const order = await getOrderRow(db, params.companyId, params.orderId);

  if (order === undefined) {
    throw new NotFoundError('Заказ не найден');
  }

  if (order.status !== 'confirmed' && order.status !== 'supplier_ordered') {
    throw invalidTransition(
      `Заказ поставщику создаётся из confirmed/supplier_ordered, текущий статус «${order.status}»`,
    );
  }

  const items = await getOrderItems(db, order.id);
  const supplierItems = items.filter((item) => item.supplierId === params.supplierId);

  if (supplierItems.length === 0) {
    throw new ValidationError('В заказе нет позиций этого поставщика');
  }

  let selected = supplierItems;

  if (params.orderItemIds !== undefined && params.orderItemIds.length > 0) {
    const allowed = new Set(supplierItems.map((item) => item.id));
    const requested = params.orderItemIds.filter((id) => allowed.has(id));

    if (requested.length !== params.orderItemIds.length) {
      throw new ValidationError('Некоторые позиции не относятся к этому поставщику или заказу');
    }

    selected = supplierItems.filter((item) => params.orderItemIds?.includes(item.id));
  }

  // Позиции с количеством и комментариями из окна заказа (новый путь).
  const selectedRows =
    params.items !== undefined && params.items.length > 0
      ? params.items.map((input) => {
          const item = supplierItems.find((candidate) => candidate.id === input.orderItemId);

          if (item === undefined) {
            throw new ValidationError('Позиция не относится к этому поставщику или заказу');
          }
          if (!Number.isInteger(input.qty) || input.qty <= 0 || input.qty > item.qty) {
            throw new ValidationError(`Некорректное количество для позиции «${item.article}»`);
          }

          return {
            item,
            qty: input.qty,
            comment: input.comment?.trim() || null,
          };
        })
      : selected.map((item) => ({ item, qty: item.qty, comment: null }));

  if (selectedRows.length === 0) {
    throw new ValidationError('Выберите хотя бы одну позицию для заказа поставщику');
  }

  const totalKopecks = selectedRows.reduce(
    (sum, row) => sum + row.qty * (row.item.purchasePriceKopecks ?? 0),
    0,
  );
  const orderParams = params.params;

  const activeRows = await db
    .select({ id: supplierOrders.id })
    .from(supplierOrders)
    .where(
      and(
        eq(supplierOrders.companyId, params.companyId),
        eq(supplierOrders.orderId, order.id),
        eq(supplierOrders.supplierId, params.supplierId),
        // Old failed/cancelled attempts may already exist at Megaros. A new local
        // id must not bypass reconciliation even when the partial UNIQUE permits it.
        params.supplierId === MEGAROS ? undefined : inArray(supplierOrders.status, [...SUPPLIER_ORDER_ACTIVE_STATUSES]),
      ),
    )
    .limit(1);

  if (activeRows.length > 0) {
    throw duplicateSupplierOrder();
  }

  let supplierOrderId: string;

  try {
    supplierOrderId = await db.transaction(async (tx) => {
      const insertedRows = await tx
        .insert(supplierOrders)
        .values({
          companyId: params.companyId,
          orderId: order.id,
          supplierId: params.supplierId,
          status: 'draft',
          currency: 'RUB',
          totalKopecks,
          ...(params.supplierId === MEGAROS ? { params: { protocol: INSTANT } } : {}),
          ...(orderParams === undefined
            ? {}
            : {
                contactName: params.supplierId === MEGAROS ? null : orderParams.contactName.trim(),
                contactPhone: params.supplierId === MEGAROS ? null : orderParams.contactPhone.trim(),
                paymentMethodId: orderParams.paymentMethodId ?? null,
                deliveryMethodId: orderParams.deliveryMethodId ?? null,
                addressId: orderParams.addressId ?? null,
                organizationId: orderParams.organizationId?.trim() || null,
                partialDelivery: orderParams.partialDelivery === true,
                comment: orderParams.comment?.trim() || null,
                params: {
                  paymentMethodId: orderParams.paymentMethodId ?? null,
                  deliveryMethodId: orderParams.deliveryMethodId ?? null,
                  addressId: orderParams.addressId ?? null,
                  organizationId: orderParams.organizationId ?? null,
                  partialDelivery: orderParams.partialDelivery === true,
                  ...(params.supplierId === MEGAROS
                    ? { protocol: INSTANT, shipmentOfficeId: orderParams.shipmentOfficeId ?? null,
                        shipmentDate: orderParams.shipmentDate ?? null, accountScope: orderParams.accountScope ?? null }
                    : { contactName: orderParams.contactName.trim(), contactPhone: orderParams.contactPhone.trim() }),
                  comment: orderParams.comment?.trim() ?? null,
                },
                checkStatus: 'not_checked',
              }),
        })
        .returning();
      const supplierOrder = insertedRows[0];

      if (supplierOrder === undefined) {
        throw new Error('Не удалось создать заказ поставщику');
      }

      await tx.insert(supplierOrderItems).values(
        selectedRows.map((row) => ({
          supplierOrderId: supplierOrder.id,
          orderItemId: row.item.id,
          qty: row.qty,
          brand: row.item.brand,
          article: row.item.article,
          unitPriceKopecks: row.item.purchasePriceKopecks ?? null,
          comment: row.comment,
        })),
      );

      if (order.status === 'confirmed' && params.supplierId !== MEGAROS) {
        const updatedRows = await tx
          .update(orders)
          .set({ status: 'supplier_ordered', version: order.version + 1, updatedAt: new Date() })
          .where(
            and(
              eq(orders.id, order.id),
              eq(orders.companyId, params.companyId),
              eq(orders.version, order.version),
            ),
          )
          .returning({ id: orders.id });

        if (updatedRows.length === 0) {
          throw invalidTransition('Заказ уже изменён: обновите карточку');
        }

        await tx.insert(orderStatusHistory).values({
          orderId: order.id,
          fromStatus: 'confirmed',
          toStatus: 'supplier_ordered',
          reason: `Создан заказ поставщику (${params.supplierId})`,
          actorUserId: params.userId,
        });
      }

      return supplierOrder.id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw duplicateSupplierOrder();
    }

    throw error;
  }

  const row = await getSupplierOrderRow(db, params.companyId, supplierOrderId);

  if (row === undefined) {
    throw new NotFoundError('Заказ поставщику не найден');
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'supplier_order.created',
    entity: 'supplier_order',
    entityId: row.id,
    metadata: {
      orderId: order.id,
      supplierId: params.supplierId,
      itemCount: selected.length,
      orderStatusMoved: order.status === 'confirmed' && params.supplierId !== MEGAROS,
    },
  });

  return toSupplierOrderQueueItem(db, row);
}

type CustomerOrder = NonNullable<Awaited<ReturnType<typeof getOrderRow>>>;
type PurchaseItem = Awaited<ReturnType<typeof loadSupplierOrderItems>>[number];
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

function blockedMegaros(row: SupplierOrder, message: string, code = PRECHECK): SupplierOrderSendResult {
  return { status: 'blocked_external', id: row.id, orderId: row.orderId, supplierId: MEGAROS,
    errorCode: code, errorMessage: message, missing: [] };
}
function reviewOrSent(row: SupplierOrder): SupplierOrderSendResult {
  if (row.status === 'sent' && row.sentAt && row.externalOrderId && row.sendMethod === 'api') {
    return { status:'sent', id:row.id, supplierId:row.supplierId, orderId:row.orderId,
      externalOrderId:row.externalOrderId, sentAt:row.sentAt.toISOString() };
  }
  return blockedMegaros(row, REVIEW_TEXT, REVIEW);
}

const norm = (s: string) => s.trim().toUpperCase();
const textParam = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined;

/** R4 intentionally retained the warehouse and quote id, not the transient ABCP
 * itemKey. Recover it only from ONE current row with the saved business identity. */
async function exactOffer(db: Database, companyId: string, item: OrderItem, qty: number, adapter: SupplierAdapter) {
  if (!item.quoteOfferId || item.supplierId !== MEGAROS || !item.purchasePriceKopecks ||
    qty <= 0 || !Number.isSafeInteger(qty) || qty > item.qty || item.issuedQty || item.returnedQty) {
    throw new ValidationError('Не подтверждена исходная строка Мегароса, количество или доступность позиции заказа.');
  }
  const [q] = await db.select({ offer:quoteOffers }).from(quoteOffers)
    .innerJoin(quoteSearches, eq(quoteSearches.id, quoteOffers.searchId))
    .where(and(eq(quoteOffers.id,item.quoteOfferId),eq(quoteSearches.companyId,companyId))).limit(1);
  const old = q?.offer;
  if (!old || old.supplierId !== MEGAROS || !old.warehouseId ||
    norm(old.brand) !== norm(item.brand) || norm(old.article) !== norm(item.article) ||
    old.purchasePriceKopecks !== item.purchasePriceKopecks || old.deliveryDays !== item.deliveryDays) {
    throw new ValidationError('Склад или условия исходной котировки Мегароса не подтверждены.');
  }
  const result = await adapter.searchByArticle({brand:item.brand,article:item.article,exactOnly:true});
  if (result.status !== 'ready' || result.partial || result.warnings.length > 0) {
    throw new ValidationError(result.status === 'blocked_external' ? result.reason :
      'Не удалось полностью проверить актуальные предложения Мегароса.');
  }
  const hits = result.offers.filter(o => o.supplierId === MEGAROS && o.isOriginal &&
    norm(o.brand) === norm(old.brand) && norm(o.article) === norm(old.article) &&
    o.warehouseId === old.warehouseId && o.purchasePriceKopecks === old.purchasePriceKopecks &&
    o.deliveryDays === old.deliveryDays);
  const hit = hits[0];
  if (hits.length !== 1 || !hit?.supplierProductId || !hit.warehouseId || hit.quantity < qty) {
    throw new ValidationError('Исходное предложение не найдено однозначно: проверьте цену, срок, склад и остаток.');
  }
  return hit;
}

type MegarosLocalLine = NonNullable<SupplierOrderRequest['megarosLocalLine']>;
type MegarosReceipt = NonNullable<Extract<SupplierOrderResult,{status:'ready'}>['megarosReceipt']>;

/** Server-only scope: never take eligibility or business identity from HTTP parameters. */
function identifyMegarosLine(companyId:string,order:CustomerOrder,item:OrderItem,qty:number,offer:Offer):MegarosLocalLine|undefined {
  if(order.companyId!==companyId || order.status!=='confirmed' || item.orderId!==order.id ||
    item.supplierId!==MEGAROS || item.qty!==qty || item.issuedQty || item.returnedQty ||
    !item.quoteOfferId || !offer.warehouseId || !item.isOriginal || !offer.isOriginal ||
    norm(item.brand)!==norm(offer.brand) || norm(item.article)!==norm(offer.article) ||
    item.purchasePriceKopecks!==offer.purchasePriceKopecks || item.deliveryDays!==offer.deliveryDays) return;
  return {companyId:order.companyId,orderId:order.id,orderItemId:item.id,quoteOfferId:item.quoteOfferId,
    warehouseId:offer.warehouseId,brand:norm(offer.brand),article:norm(offer.article),quantity:item.qty,
    unitPriceKopecks:offer.purchasePriceKopecks,deliveryDays:offer.deliveryDays};
}

/** Store only typed supplier facts, never raw request/response data or customer prices. */
function observedReceipt(r:MegarosReceipt|undefined):MegarosReceipt|undefined {
  if(!r || typeof r.supplierOrderNumber!=='string' || !/^[-\w.]{1,96}$/.test(r.supplierOrderNumber) ||
    !Number.isSafeInteger(r.quantity) || r.quantity<=0 ||
    ![r.unitPriceKopecks,r.accountOrderSumKopecks,r.deliveryCostKopecks,r.checkoutQuoteKopecks].every(n=>Number.isSafeInteger(n)&&n>=0) ||
    !['one_time_risk_accepted','fixed_verified'].includes(r.commercialTerms)) return;
  return {supplierOrderNumber:r.supplierOrderNumber,unitPriceKopecks:r.unitPriceKopecks,
    quantity:r.quantity,accountOrderSumKopecks:r.accountOrderSumKopecks,deliveryCostKopecks:r.deliveryCostKopecks,
    checkoutQuoteKopecks:r.checkoutQuoteKopecks,commercialTerms:r.commercialTerms};
}

async function moveMegarosOrder(tx: Tx, row: SupplierOrder, userId: string, reason: string) {
  const changed = await tx.update(orders).set({status:'supplier_ordered',
    version:sql`${orders.version} + 1`,updatedAt:new Date()})
    .where(and(eq(orders.id,row.orderId),eq(orders.companyId,row.companyId),eq(orders.status,'confirmed')))
    .returning({id:orders.id});
  if (changed.length) await tx.insert(orderStatusHistory).values({orderId:row.orderId,
    fromStatus:'confirmed',toStatus:'supplier_ordered',reason,actorUserId:userId});
}

async function markMegarosManually(db: Database,row: SupplierOrder,
  args:{userId:string;note:string;purchaseNumber?:string}):Promise<SupplierOrderQueueItemDto> {
  const updated = await db.transaction(async tx => {
    const [locked] = await tx.select().from(supplierOrders).where(and(eq(supplierOrders.id,row.id),
      eq(supplierOrders.companyId,row.companyId))).for('update');
    if (!locked || !canClaim(locked)) throw invalidTransition(REVIEW_TEXT);
    const now=new Date();
    const [out]=await tx.update(supplierOrders).set({status:'sent',sendMethod:'manual',sentAt:now,
      externalOrderId:args.purchaseNumber?.trim()||null,errorCode:null,errorMessage:null,updatedAt:now})
      .where(eq(supplierOrders.id,locked.id)).returning();
    if (!out) throw invalidTransition('Черновик изменился.');
    await moveMegarosOrder(tx,out,args.userId,'Закупка у Мегароса отмечена отправленной вручную.');
    return out;
  });
  await writeAudit(db,{companyId:row.companyId,actorUserId:args.userId,action:'supplier_order.sent',
    entity:'supplier_order',entityId:row.id,metadata:{method:'manual',note:args.note,supplierId:MEGAROS}});
  return toSupplierOrderQueueItem(db,updated);
}

function linesSignature(items:readonly Pick<PurchaseItem,'orderItemId'|'qty'>[]):string {
  return JSON.stringify(items.map(i=>[i.orderItemId,i.qty]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
}
async function sendMegaros(db:Database,row:SupplierOrder,adapter:SupplierAdapter,order:CustomerOrder,userId:string,
  freshItems?:readonly SupplierOrderItemInput[], input?:SupplierOrderParamsInput):Promise<SupplierOrderSendResult> {
  const scope=adapter.orderAccountScope?.();
  const params = input ?? row.params ?? {};
  if (!adapter.submitOrder || !scope || scope!==params.accountScope ||
    (row.params?.accountScope != null && row.params.accountScope!==scope) || !/^[0-9a-f]{64}$/.test(scope)) {
    return blockedMegaros(row,'Настройки аккаунта не совпадают с подтверждёнными условиями. Заново откройте окно закупки.');
  }
  const items=await loadSupplierOrderItems(db,row.id);
  if ((freshItems === undefined)!==(input === undefined) || (freshItems &&
    linesSignature(freshItems)!==linesSignature(items))) throw new ValidationError('Состав заказа не совпадает с черновиком.');
  if (items.length!==1 || row.currency!=='RUB' || order.status!=='confirmed' ||
    row.totalKopecks!==items.reduce((a,i)=>a+(i.unitPriceKopecks??0)*i.qty,0)) {
    return blockedMegaros(row,'Статус, сумма или состав заказа изменились.');
  }
  const lines:SupplierOrderRequest['lines'][number][]=[];
  let identified:MegarosLocalLine|undefined;
  for (const item of items) {
    if (item.orderItem.orderId!==order.id || item.unitPriceKopecks!==item.orderItem.purchasePriceKopecks ||
      item.brand!==item.orderItem.brand || item.article!==item.orderItem.article) {
      return blockedMegaros(row,'Исходная строка заказа изменилась.');
    }
    try {
      const offer=await exactOffer(db,row.companyId,item.orderItem,item.qty,adapter);
      identified=identifyMegarosLine(row.companyId,order,item.orderItem,item.qty,offer);
      if(!identified) return blockedMegaros(row,'Исходная строка, её количество или статус заказа не подтверждены.');
      if (item.warehouseId && offer.warehouseId!==item.warehouseId) return blockedMegaros(row,'Склад заказа изменился.');
      lines.push({offer,warehouseId:offer.warehouseId,supplierProductId:offer.supplierProductId,quantity:item.qty});
    } catch (error) {
      return blockedMegaros(row,error instanceof ValidationError ? error.message : 'Ошибка чтения актуального предложения.');
    }
  }
  const megarosLocalLine=identified;
  if(!megarosLocalLine) return blockedMegaros(row,'Не подтверждена точная строка закупки.');
  const resolved={ paymentMethodId:textParam(params.paymentMethodId),deliveryMethodId:textParam(params.deliveryMethodId),
    addressId:textParam(params.addressId),shipmentOfficeId:textParam(params.shipmentOfficeId),shipmentDate:textParam(params.shipmentDate) };
  // This transaction COMMITS before calling the adapter. A crash at any later
  // point leaves the purchase counted as active but unavailable to send/mark-sent.
  const claim=await db.transaction(async tx=>{
    const [locked]=await tx.select().from(supplierOrders).where(and(eq(supplierOrders.id,row.id),
      eq(supplierOrders.companyId,row.companyId))).for('update');
    if (!locked) throw new NotFoundError('Закупка не найдена.');
    if (!canClaim(locked)) return { acquired:false as const, row:locked };
    if (locked.orderId!==order.id || locked.totalKopecks!==row.totalKopecks || locked.currency!=='RUB' ||
      (locked.params?.accountScope!=null && locked.params.accountScope!==scope)) throw invalidTransition('Параметры закупки изменились.');
    const bound=await tx.select().from(supplierOrderItems).where(eq(supplierOrderItems.supplierOrderId,row.id)).for('update');
    if(bound.length!==1||bound[0]!.orderItemId!==megarosLocalLine.orderItemId||bound[0]!.qty!==megarosLocalLine.quantity||
      bound[0]!.unitPriceKopecks!==megarosLocalLine.unitPriceKopecks||bound[0]!.warehouseId!==items[0]!.warehouseId) {
      throw invalidTransition('Сохранённая строка закупки изменилась.');
    }
    const previous=await tx.select({id:supplierOrders.id}).from(supplierOrders).where(and(
      eq(supplierOrders.orderId,row.orderId),eq(supplierOrders.supplierId,MEGAROS),eq(supplierOrders.companyId,row.companyId)));
    if (previous.some(x=>x.id!==row.id)) throw invalidTransition(REVIEW_TEXT);
    const [lockedOrder]=await tx.select({status:orders.status,version:orders.version}).from(orders)
      .where(and(eq(orders.id,order.id),eq(orders.companyId,row.companyId))).for('update');
    if (!lockedOrder||lockedOrder.version!==order.version||lockedOrder.status!==order.status) {
      throw invalidTransition('Заказ изменён, обновите карточку.');
    }
    const lockedItems=await tx.select().from(orderItems).where(eq(orderItems.orderId,row.orderId)).for('update');
    if (lockedItems.length!==items.length||items.some(i=>{
      const li=lockedItems.find(x=>x.id===i.orderItemId); const oi=i.orderItem;
      return !li || !li.isOriginal||li.issuedQty||li.returnedQty||li.qty!==oi.qty||li.quoteOfferId!==oi.quoteOfferId||
        li.purchasePriceKopecks!==oi.purchasePriceKopecks||li.deliveryDays!==oi.deliveryDays||
        li.article!==oi.article||li.brand!==oi.brand||li.supplierId!==MEGAROS;
    })) throw invalidTransition('Позиции изменились, обновите карточку.');
    const now=new Date();
    const attempt={clientOrderNumber:row.id,megarosLocalLine,companyId:row.companyId,accountScope:scope,claimedAt:now.toISOString(),
      totalKopecks:row.totalKopecks,conditions:resolved,lines:lines.map((l,idx)=>({orderItemId:items[idx]!.orderItemId,
      quoteOfferId:items[idx]!.orderItem.quoteOfferId,brand:l.offer.brand,article:l.offer.article,warehouseId:l.warehouseId,
      supplierProductId:l.supplierProductId,qty:l.quantity,unitPriceKopecks:l.offer.purchasePriceKopecks,deliveryDays:l.offer.deliveryDays}))};
    await tx.update(supplierOrders).set({status:'blocked_external',errorCode:REVIEW,errorMessage:REVIEW_TEXT,
      params:{...locked.params,...resolved,accountScope:scope,attempt},updatedAt:now})
      .where(eq(supplierOrders.id,row.id));
    return {acquired:true as const};
  });
  if (!claim.acquired) return reviewOrSent(claim.row);
  let result:Awaited<ReturnType<NonNullable<SupplierAdapter['submitOrder']>>>;
  try {
    result=await adapter.submitOrder({requestId:row.id,megarosLocalLine,accountScope:scope,historySince:order.createdAt.toISOString(),
      contact:{name:'',phone:''},deliveryParts:false,deliveryId:resolved.deliveryMethodId,addressId:resolved.addressId,
      paymentId:resolved.paymentMethodId,shipmentOfficeId:resolved.shipmentOfficeId,shipmentDate:resolved.shipmentDate,lines});
  } catch {
    // Unknown whether an exception occurred before or after the POST. Never retry it.
    return blockedMegaros(row,REVIEW_TEXT,REVIEW);
  }
  if (result.status==='blocked_external') {
    // Adapter contract: blocked_external is returned ONLY before POST. A
    // blocked preflight can be retried manually; don't erase evidence of it.
    await db.update(supplierOrders).set({errorCode:PRECHECK,errorMessage:result.reason,updatedAt:new Date()})
      .where(and(eq(supplierOrders.id,row.id),eq(supplierOrders.errorCode,REVIEW)));
    return {...blockedMegaros(row,result.reason) as Extract<SupplierOrderSendResult,{status:'blocked_external'}>,missing:result.missing};
  }
  const evidence=observedReceipt(result.megarosReceipt);
  const ids=result.status==='ready'?result.externalOrderIds:result.observedExternalOrderIds??[];
  const observedExternalOrderIds=[...new Set([...ids,...(evidence?[evidence.supplierOrderNumber]:[])])]
    .filter(id=>typeof id==='string' && /^[-\w.]{1,96}$/.test(id)).slice(0,64);
  const observation={...(observedExternalOrderIds.length?{observedExternalOrderIds}:{}),...(evidence?{megarosReceipt:evidence}:{})};
  const metadata={method:'api',supplierId:MEGAROS,clientOrderNumber:row.id,...observation};
  // The fixed-price legacy result can contain only the corroborated order id.
  // One-time-risk mode must include a receipt on the adapter's ready path.
  if(result.status!=='ready'||ids.length!==1||!/^[-\w.]{1,96}$/.test(ids[0]??'')||
    (result.megarosReceipt!==undefined && (!evidence || evidence.supplierOrderNumber!==ids[0] ||
     evidence.quantity!==megarosLocalLine.quantity || evidence.checkoutQuoteKopecks!==row.totalKopecks))){
    // A receipt obtained during an ambiguous response is evidence, not proof of successful placement.
    if(Object.keys(observation).length) await db.transaction(async tx=>{
      const [updated]=await tx.update(supplierOrders).set({
        params:sql`coalesce(${supplierOrders.params}, '{}'::jsonb) || ${JSON.stringify(observation)}::jsonb`,
        updatedAt:new Date()}).where(and(eq(supplierOrders.id,row.id),eq(supplierOrders.companyId,row.companyId),
          eq(supplierOrders.status,'blocked_external'),eq(supplierOrders.errorCode,REVIEW))).returning({id:supplierOrders.id});
      if(!updated) throw invalidTransition(REVIEW_TEXT);
      await tx.insert(auditLog).values({companyId:row.companyId,actorUserId:userId,action:'supplier_order.reconciliation_required',
        entity:'supplier_order',entityId:row.id,metadata});
    });
    return blockedMegaros(row,REVIEW_TEXT,REVIEW);
  }
  const sentAt=new Date(), externalOrderId=ids[0]!;
  await db.transaction(async tx=>{
    const [sent]=await tx.update(supplierOrders).set({status:'sent',sendMethod:'api',externalOrderId,
      ...(evidence?{params:sql`coalesce(${supplierOrders.params}, '{}'::jsonb) || ${JSON.stringify({megarosReceipt:evidence})}::jsonb`}:{}),
      sentAt,updatedAt:sentAt,errorCode:null,errorMessage:null}).where(and(eq(supplierOrders.id,row.id),
      eq(supplierOrders.companyId,row.companyId),eq(supplierOrders.status,'blocked_external'),eq(supplierOrders.errorCode,REVIEW))).returning({id:supplierOrders.id});
    if(!sent) throw invalidTransition(REVIEW_TEXT);
    await moveMegarosOrder(tx,row,userId,'Мегарос подтвердил позиции закупки через API.');
    await tx.insert(auditLog).values({companyId:row.companyId,actorUserId:userId,action:'supplier_order.sent',
      entity:'supplier_order',entityId:row.id,metadata});
  });
  return {status:'sent',id:row.id,orderId:row.orderId,supplierId:MEGAROS,externalOrderId,sentAt:sentAt.toISOString()};
}

/** Отправка через адаптер поставщика: честные blocked_external/failed, без фиктивного успеха. */
export async function sendSupplierOrder(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly supplierOrderId: string;
    readonly suppliers: SupplierRegistry;
    readonly items?: readonly SupplierOrderItemInput[];
    readonly orderParams?: SupplierOrderParamsInput;
  },
): Promise<SupplierOrderSendResult> {
  const row = await getSupplierOrderRow(db, params.companyId, params.supplierOrderId);

  if (row === undefined) {
    throw new NotFoundError('Заказ поставщику не найден');
  }

  if (row.supplierId === MEGAROS && !canClaim(row)) return reviewOrSent(row);
  if (row.supplierId !== MEGAROS && (params.items !== undefined || params.orderParams !== undefined)) {
    throw new ValidationError('Параметры повторного подтверждения предназначены только для Мегароса.');
  }
  if (row.status !== 'draft' && row.status !== 'blocked_external' && row.status !== 'failed') {
    throw invalidTransition(`Отправить можно draft/blocked_external/failed, текущий статус «${row.status}»`);
  }

  // Per-company реестр: секреты из хранилища (10A2) с fallback на env/live.
  const registry = await supplierRegistryFor(
    { db, suppliers: params.suppliers },
    params.companyId,
  );
  const adapter = registry.get(row.supplierId);

  if (typeof adapter.submitOrder !== 'function') {
    throw notSupported(
      `Поставщик «${adapter.title}» не поддерживает отправку заказа через API: используйте ручную отметку (mark-sent)`,
    );
  }

  const order = await getOrderRow(db, params.companyId, row.orderId);

  if (order === undefined) {
    throw new NotFoundError('Заказ не найден');
  }

  if (row.supplierId === MEGAROS) {
    return sendMegaros(db, row, adapter, order, params.userId, params.items, params.orderParams);
  }
  const items = await loadSupplierOrderItems(db, row.id);
  const lines: Array<SupplierOrderRequest['lines'][number]> = [];
  let blockedReason: string | null = null;

  for (const item of items) {
    const brand = item.brand ?? item.orderItem.brand;
    const article = item.article ?? item.orderItem.article;

    // Склад и product_id не сохраняются в заказе клиента (они живут в поиске
    // поставщика): перед отправкой подтверждаем актуальное предложение заново.
    // Без этого ТИСС/Форум/Восход/А-Траст получали заказ без внутреннего кода
    // товара и не могли его оформить.
    const search = await adapter.searchByArticle({ article, brand, exactOnly: true });

    if (search.status === 'blocked_external') {
      blockedReason = search.reason;
      break;
    }
    if (search.status !== 'ready') {
      throw new ValidationError(
        `Не удалось подтвердить склад для «${article}»: ${search.error.message}`,
      );
    }

    const pick = pickSupplyOffer(search.offers, item.qty, item.warehouseId);
    const warehouseId = pick?.warehouseId ?? item.warehouseId;
    const supplierProductId = pick?.supplierProductId ?? null;

    if (warehouseId === null && supplierProductId === null) {
      throw new ValidationError(
        `У поставщика нет подтверждённого остатка для «${brand} ${article}» (${item.qty} шт.).`,
      );
    }

    if (warehouseId !== null && warehouseId !== item.warehouseId) {
      await db
        .update(supplierOrderItems)
        .set({ warehouseId })
        .where(eq(supplierOrderItems.id, item.supplierItemId));
    }

    lines.push({
      quantity: item.qty,
      ...(warehouseId === null ? {} : { warehouseId }),
      ...(supplierProductId === null ? {} : { supplierProductId }),
      ...(item.comment === null ? {} : { comment: item.comment }),
      offer: {
        brand,
        article,
        name: item.orderItem.name,
        purchasePriceKopecks: item.unitPriceKopecks ?? item.orderItem.purchasePriceKopecks ?? 0,
        quantity: item.qty,
        deliveryDays: item.orderItem.deliveryDays,
        supplierId: row.supplierId as SupplierId,
        isOriginal: item.orderItem.isOriginal,
        ...(warehouseId === null ? {} : { warehouseId }),
        ...(supplierProductId === null ? {} : { supplierProductId }),
      },
    });
  }

  const result = await adapter.submitOrder({
    requestId: randomUUID(),
    contact: {
      name: row.contactName ?? order.clientName,
      phone: row.contactPhone ?? order.clientPhone,
    },
    ...(row.deliveryMethodId === null ? {} : { deliveryId: row.deliveryMethodId }),
    ...(row.addressId === null ? {} : { addressId: row.addressId }),
    ...(row.paymentMethodId === null ? {} : { paymentId: row.paymentMethodId }),
    ...(row.organizationId === null ? {} : { requisiteId: row.organizationId }),
    ...(row.comment === null ? {} : { comment: row.comment }),
    deliveryParts: row.partialDelivery,
    lines: blockedReason === null ? lines : [],
  });

  if (result.status === 'ready') {
    const sentAt = new Date();
    await db
      .update(supplierOrders)
      .set({
        status: 'sent',
        externalOrderId: result.externalOrderIds.join(','),
        sendMethod: 'api',
        sentAt,
        errorCode: null,
        errorMessage: null,
        updatedAt: sentAt,
      })
      .where(and(eq(supplierOrders.id, row.id), eq(supplierOrders.companyId, params.companyId)));

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'supplier_order.sent',
      entity: 'supplier_order',
      entityId: row.id,
      metadata: { method: 'api', supplierId: row.supplierId },
    });

    return {
      status: 'sent',
      id: row.id,
      supplierId: row.supplierId,
      orderId: row.orderId,
      externalOrderId: result.externalOrderIds.length > 0 ? result.externalOrderIds.join(',') : null,
      sentAt: sentAt.toISOString(),
    };
  }

  if (result.status === 'blocked_external') {
    await db
      .update(supplierOrders)
      .set({
        status: 'blocked_external',
        sendMethod: null,
        errorCode: 'not_configured',
        errorMessage: result.reason,
        updatedAt: new Date(),
      })
      .where(and(eq(supplierOrders.id, row.id), eq(supplierOrders.companyId, params.companyId)));

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'supplier_order.blocked',
      entity: 'supplier_order',
      entityId: row.id,
      metadata: { supplierId: row.supplierId, missing: [...result.missing] },
    });

    return {
      status: 'blocked_external',
      id: row.id,
      supplierId: row.supplierId,
      orderId: row.orderId,
      errorCode: 'not_configured',
      errorMessage: result.reason,
      missing: result.missing,
    };
  }

  await db
    .update(supplierOrders)
    .set({
      status: 'failed',
      errorCode: result.error.code,
      errorMessage: result.error.message,
      updatedAt: new Date(),
    })
    .where(and(eq(supplierOrders.id, row.id), eq(supplierOrders.companyId, params.companyId)));

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'supplier_order.failed',
    entity: 'supplier_order',
    entityId: row.id,
    metadata: { supplierId: row.supplierId, errorCode: result.error.code },
  });

  return {
    status: 'failed',
    id: row.id,
    supplierId: row.supplierId,
    orderId: row.orderId,
    errorCode: result.error.code,
    errorMessage: result.error.message,
  };
}

/** Ручная отправка без API: явно помечается send_method='manual'. */
export async function markSupplierOrderSent(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly supplierOrderId: string;
    readonly note: string;
    readonly purchaseNumber?: string;
  },
): Promise<SupplierOrderQueueItemDto> {
  const row = await getSupplierOrderRow(db, params.companyId, params.supplierOrderId);

  if (row === undefined) {
    throw new NotFoundError('Заказ поставщику не найден');
  }

  if (row.supplierId === MEGAROS) return markMegarosManually(db, row, params);
  if (row.status !== 'draft' && row.status !== 'blocked_external' && row.status !== 'failed') {
    throw invalidTransition(`Отметить отправленным можно draft/blocked_external/failed, текущий «${row.status}»`);
  }

  const sentAt = new Date();
  const updatedRows = await db
    .update(supplierOrders)
    .set({
      status: 'sent',
      // Ручная отметка: номер закупки вводит сотрудник; без номера остаётся null (не выдумываем).
      externalOrderId: params.purchaseNumber?.trim() ?? null,
      sendMethod: 'manual',
      sentAt,
      errorCode: null,
      errorMessage: null,
      updatedAt: sentAt,
    })
    .where(and(eq(supplierOrders.id, row.id), eq(supplierOrders.companyId, params.companyId)))
    .returning();
  const updated = updatedRows[0];

  if (updated === undefined) {
    throw new NotFoundError('Заказ поставщику не найден');
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'supplier_order.sent',
    entity: 'supplier_order',
    entityId: updated.id,
    metadata: { method: 'manual', note: params.note, supplierId: updated.supplierId },
  });

  return toSupplierOrderQueueItem(db, updated);
}

export interface SupplierOrderPreflightPosition {
  readonly verifiedOffer?: { unitPriceKopecks: number; availableQty: number; deliveryDays: number };
  readonly orderItemId: string;
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly qty: number;
  readonly purchasePriceKopecks: number | null;
}

export interface SupplierOrderPreflightDto {
  readonly supplierId: string;
  readonly title: string;
  readonly status: SupplierOrderContext['status'];
  readonly code?: string;
  readonly observedExternalOrderIds?: readonly string[];
  readonly accountScope?: string;
  readonly shipmentOffices?: SupplierOrderContext['shipmentOffices'];
  readonly shipmentDates?: SupplierOrderContext['shipmentDates'];
  readonly orderVersion?: 1 | 2;
  readonly existingDraft?: { id: string; items: readonly { orderItemId: string; qty: number }[] };
  readonly reason?: string;
  readonly missing?: readonly string[];
  readonly currency: string;
  readonly capabilities: SupplierOrderContext['capabilities'];
  readonly paymentMethods: SupplierOrderContext['paymentMethods'];
  readonly deliveryMethods: SupplierOrderContext['deliveryMethods'];
  readonly addresses: SupplierOrderContext['addresses'];
  readonly organizations: SupplierOrderContext['organizations'];
  readonly warnings: readonly string[];
  readonly positions: readonly SupplierOrderPreflightPosition[];
  readonly contact: { readonly name: string; readonly phone: string } | null;
}

function blockedContext(adapter: { id: string; title: string }): SupplierOrderContext {
  return {
    supplierId: adapter.id as SupplierId,
    title: adapter.title,
    status: 'blocked_external',
    ...(adapter.id === MEGAROS
      ? { code: 'local_adapter_missing', reason: 'В установленном адаптере CRM не реализована загрузка условий заказа. Права поставщика не проверялись.' }
      : { reason: 'Поставщик не передаёт справочники для оформления заказа через API.' }),
    missing: [],
    currency: 'RUB',
    capabilities: { submitOrder: false, checkOrder: false, partialDelivery: false, lineComments: false, paymentMethods: false },
    paymentMethods: [],
    deliveryMethods: [],
    addresses: [],
    organizations: [],
    warnings: [],
  };
}

/** Дескриптор окна заказа: справочники и возможности только из API поставщика. */
export async function preflightSupplierOrder(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly userName: string;
    readonly orderId: string;
    readonly supplierId: string;
    readonly addressId?: string;
    readonly suppliers: SupplierRegistry;
  },
): Promise<SupplierOrderPreflightDto> {
  const order = await getOrderRow(db, params.companyId, params.orderId);

  if (order === undefined) {
    throw new NotFoundError('Заказ не найден');
  }

  const originalItems = await getOrderItems(db, order.id);
  const items = originalItems.filter(
    (item) => item.supplierId === params.supplierId,
  );

  if (items.length === 0) {
    throw new ValidationError('В заказе нет позиций этого поставщика');
  }

  const registry = await supplierRegistryFor(
    { db, suppliers: params.suppliers },
    params.companyId,
  );
  const adapter = registry.get(params.supplierId);
  let existingDraft: SupplierOrderPreflightDto['existingDraft'];
  let context: SupplierOrderContext;
  const verified = new Map<string,NonNullable<SupplierOrderPreflightPosition['verifiedOffer']>>();
  let observedExternalOrderIds:readonly string[]|undefined;
  let accountScope: string | undefined;
  if (params.supplierId === MEGAROS) {
    const prior = await db.select().from(supplierOrders).where(and(eq(supplierOrders.companyId,params.companyId),
      eq(supplierOrders.orderId,order.id),eq(supplierOrders.supplierId,MEGAROS)));
    const closed = prior.find(p=>!canClaim(p));
    if (closed || prior.length > 1) {
      const refs=closed?.params?.observedExternalOrderIds;
      if(Array.isArray(refs)) observedExternalOrderIds=refs.filter((id):id is string=>typeof id==='string'&&/^[-\w.]{1,96}$/.test(id)).slice(0,64);
      const done=closed && ['sent','received','confirmed'].includes(closed.status);
      context={...blockedContext(adapter),code:done?'megaros_already_ordered':REVIEW,
        reason:done?'Закупка уже оформлена, повторная отправка не требуется.':REVIEW_TEXT};
    } else if (!adapter.loadOrderContext) {
      context=blockedContext(adapter);
    } else {
      if (prior[0]) existingDraft={id:prior[0].id,
        items:(await loadSupplierOrderItems(db,prior[0].id)).map(i=>({orderItemId:i.orderItemId,qty:i.qty}))};
      let minDeadlineHours:number|undefined, maxDeadlineHours:number|undefined;
      let offerIssue:string|undefined;
      let megarosLocalLine:MegarosLocalLine|undefined;
      accountScope=adapter.orderAccountScope?.()??undefined;
      if (accountScope && adapter.status()==='ready') {
        const selected = existingDraft?.items ?? items.map(i=>({orderItemId:i.id,qty:i.qty}));
        if(selected.length!==1 || originalItems.length!==1 || order.status!=='confirmed'){
          offerIssue='Нужна одна полная строка подтверждённого заказа.';
        }
        for(const selectedItem of offerIssue?[]:selected){
          const item=items.find(i=>i.id===selectedItem.orderItemId);
          if(!item){ offerIssue='Строка черновика не найдена в заказе.';break; }
          try{
            const offer=await exactOffer(db,params.companyId,item,selectedItem.qty,adapter);
            megarosLocalLine=identifyMegarosLine(params.companyId,order,item,selectedItem.qty,offer);
            if(!megarosLocalLine){offerIssue='Не подтверждена исходная строка или её количество.';break;}
            const lo=offer.supplierMeta?.minDeadlineHours,hi=offer.supplierMeta?.maxDeadlineHours;
            if(typeof lo!=='number'||typeof hi!=='number'||!Number.isSafeInteger(lo)||!Number.isSafeInteger(hi)||lo<0||hi<lo){
              offerIssue='Сроки предложения не подтверждены Мегаросом.';break;
            }
            verified.set(item.id,{unitPriceKopecks:offer.purchasePriceKopecks,availableQty:offer.quantity,deliveryDays:offer.deliveryDays});
            minDeadlineHours=Math.max(minDeadlineHours??0,lo);
            maxDeadlineHours=Math.max(maxDeadlineHours??0,hi);
          }catch(error){offerIssue=error instanceof ValidationError?error.message:'Не удалось проверить выбранное предложение.';break;}
        }
      }
      if(offerIssue){verified.clear();megarosLocalLine=undefined;}
      try{
        context=await adapter.loadOrderContext({addressId:params.addressId,minDeadlineHours,maxDeadlineHours,...(megarosLocalLine?{megarosLocalLine}:{})});
      }catch{
        context={...blockedContext(adapter),status:'error',code:'context_unavailable',reason:'Не удалось получить условия заказа.'};
      }
      if(context.status==='ready'&&(!accountScope || offerIssue)){
        context={...context,code:'megaros_offer_unverified',capabilities:{...context.capabilities,submitOrder:false},
          warnings:[...context.warnings,offerIssue??'Не подтверждена учётная запись Мегароса.']};
      } else if(context.status!=='ready'&&!context.code && context.missing?.length){
        context={...context,code:'not_configured'};
      }
    }
  } else {
    context=typeof adapter.loadOrderContext==='function'?await adapter.loadOrderContext():blockedContext(adapter);
  }
  const saved = params.supplierId===MEGAROS?null:await getSupplierOrderContact(db, params.companyId, params.userId);
  return {
    ...context,
    ...(observedExternalOrderIds?.length?{observedExternalOrderIds}:{}),
    ...(accountScope?{accountScope}:{}),
    ...(existingDraft?{existingDraft}:{}),
    title: context.title ?? adapter.title,
    positions: items.map((item) => ({
      ...(verified.has(item.id)?{verifiedOffer:verified.get(item.id)!}:{}),
      orderItemId: item.id,
      brand: item.brand,
      article: item.article,
      name: item.name,
      qty: item.qty,
      purchasePriceKopecks: item.purchasePriceKopecks,
    })),
    contact: params.supplierId===MEGAROS ? null : saved ?? { name: params.userName, phone: '' },
  };
}

export async function getSupplierOrderContact(
  db: Database,
  companyId: string,
  userId: string,
): Promise<{ readonly name: string; readonly phone: string } | null> {
  const rows = await db
    .select({ name: supplierOrderContacts.name, phone: supplierOrderContacts.phone })
    .from(supplierOrderContacts)
    .where(
      and(eq(supplierOrderContacts.companyId, companyId), eq(supplierOrderContacts.userId, userId)),
    )
    .limit(1);

  return rows[0] ?? null;
}

/** Сохраняет контакт закупки текущего сотрудника (у каждого аккаунта свой). */
export async function saveSupplierOrderContact(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly name: string;
    readonly phone: string;
  },
): Promise<{ readonly name: string; readonly phone: string }> {
  const name = params.name.trim();
  const phone = params.phone.trim();

  if (name.length === 0 || phone.length === 0) {
    throw new ValidationError('Укажите имя и телефон контактного лица');
  }

  const rows = await db
    .insert(supplierOrderContacts)
    .values({
      companyId: params.companyId,
      userId: params.userId,
      name,
      phone,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [supplierOrderContacts.companyId, supplierOrderContacts.userId],
      set: { name, phone, updatedAt: new Date() },
    })
    .returning({ name: supplierOrderContacts.name, phone: supplierOrderContacts.phone });

  const row = rows[0];

  if (row === undefined) {
    throw new ValidationError('Не удалось сохранить контакт');
  }

  return row;
}

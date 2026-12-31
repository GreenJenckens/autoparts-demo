import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  MOVEMENT_KINDS,
  ORDER_STATUSES,
  ORDER_TRANSITIONS,
  RECEIPT_STATUSES,
  RESERVATION_STATUSES,
  RETURN_KINDS,
  SUPPLIER_ORDER_STATUSES,
} from './schema/orders-constants.js';
import {
  cartItems,
  carts,
  clients,
  issueItems,
  issues,
  lots,
  orderItems,
  orderStatusHistory,
  orders,
  receiptItems,
  receipts,
  reservations,
  returnItems,
  returns,
  stockMovements,
  supplierOrderItems,
  supplierOrders,
} from './schema/index.js';

function configOf(table: PgTable) {
  return getTableConfig(table);
}

function columnOf(table: PgTable, name: string): PgColumn {
  const column = configOf(table).columns.find((candidate) => candidate.name === name);

  if (column === undefined) {
    throw new Error(`Колонка ${name} не найдена в ${configOf(table).name}`);
  }

  return column;
}

function indexOf(table: PgTable, name: string) {
  const index = configOf(table).indexes.find((candidate) => candidate.config.name === name);

  if (index === undefined) {
    throw new Error(`Индекс ${name} не найден в ${configOf(table).name}`);
  }

  return index;
}

function checkNames(table: PgTable): string[] {
  return configOf(table).checks.map((check) => check.name);
}

function indexColumnName(column: unknown): string | null {
  if (typeof column === 'object' && column !== null && 'name' in column) {
    const name = (column as { name?: unknown }).name;

    return typeof name === 'string' ? name : null;
  }

  return null;
}

function identityOf(table: PgTable, columnName: string): string | undefined {
  const column = columnOf(table, columnName) as unknown as {
    generatedIdentity?: { type?: string };
  };

  return column.generatedIdentity?.type;
}

describe('константы заказов', () => {
  it('статусы и переходы соответствуют контракту', () => {
    expect(ORDER_STATUSES).toEqual([
      'draft',
      'confirmed',
      'supplier_ordered',
      'received',
      'ready',
      'issued',
      'cancelled',
    ]);
    expect(ORDER_TRANSITIONS.draft).toEqual(['confirmed', 'cancelled']);
    expect(ORDER_TRANSITIONS.issued).toEqual([]);
    expect(SUPPLIER_ORDER_STATUSES).toContain('blocked_external');
    expect(RECEIPT_STATUSES).toEqual(['draft', 'partially_received', 'received', 'cancelled']);
    expect(RESERVATION_STATUSES).toEqual(['active', 'released', 'consumed']);
    expect(MOVEMENT_KINDS).toContain('receipt_in');
    expect(RETURN_KINDS).toEqual(['customer', 'supplier']);
  });
});

describe('схема заказов и склада (миграция 0002)', () => {
  it('содержит 17 таблиц контракта (всего 31 в БД)', () => {
    expect(
      [
        carts,
        cartItems,
        clients,
        orders,
        orderItems,
        orderStatusHistory,
        supplierOrders,
        supplierOrderItems,
        receipts,
        receiptItems,
        lots,
        reservations,
        stockMovements,
        issues,
        issueItems,
        returns,
        returnItems,
      ].map((table) => configOf(table).name),
    ).toEqual([
      'carts',
      'cart_items',
      'clients',
      'orders',
      'order_items',
      'order_status_history',
      'supplier_orders',
      'supplier_order_items',
      'receipts',
      'receipt_items',
      'lots',
      'reservations',
      'stock_movements',
      'issues',
      'issue_items',
      'returns',
      'return_items',
    ]);
  });

  it('carts: одна корзина на (company_id, user_id)', () => {
    const unique = indexOf(carts, 'carts_company_user_uq');

    expect(unique.config.unique).toBe(true);
    expect(unique.config.columns.map(indexColumnName)).toEqual(['company_id', 'user_id']);
  });

  it('cart_items: qty>0, nullable supplier/purchase, snapshot-поля', () => {
    expect(columnOf(cartItems, 'qty').notNull).toBe(true);
    expect(columnOf(cartItems, 'purchase_price_kopecks').notNull).toBe(false);
    expect(columnOf(cartItems, 'supplier_id').notNull).toBe(false);
    expect(columnOf(cartItems, 'quote_offer_id').notNull).toBe(false);
    expect(checkNames(cartItems)).toEqual(
      expect.arrayContaining(['cart_items_qty_check', 'cart_items_retail_check', 'cart_items_supplier_id_check']),
    );
  });

  it('clients: version, индексы поиска по lower(name) и телефону', () => {
    expect(columnOf(clients, 'version').default).toBe(1);

    const nameIndex = indexOf(clients, 'clients_company_name_lower_idx');
    expect(nameIndex.config.columns.map(indexColumnName)).toEqual(['company_id', null]);
    expect(nameIndex.config.columns[1]?.constructor.name).toBe('SQL');

    const phoneIndex = indexOf(clients, 'clients_company_phone_idx');
    expect(phoneIndex.config.columns.map(indexColumnName)).toEqual(['company_id', 'phone']);
    expect(checkNames(clients)).toEqual(
      expect.arrayContaining(['clients_name_not_empty_check', 'clients_phone_not_empty_check']),
    );
  });

  it('orders: identity number, unique(company, request_id), CHECK статуса/валюты/версии', () => {
    expect(identityOf(orders, 'number')).toBe('always');
    expect(columnOf(orders, 'number').columnType).toBe('PgBigInt53');

    const requestUnique = indexOf(orders, 'orders_company_request_uq');
    expect(requestUnique.config.unique).toBe(true);
    expect(requestUnique.config.columns.map(indexColumnName)).toEqual(['company_id', 'request_id']);
    expect(indexOf(orders, 'orders_number_uq').config.unique).toBe(true);

    expect(checkNames(orders)).toEqual(
      expect.arrayContaining([
        'orders_status_check',
        'orders_currency_check',
        'orders_total_retail_check',
        'orders_version_check',
      ]),
    );
    expect(columnOf(orders, 'total_purchase_kopecks').notNull).toBe(false);
    expect(columnOf(orders, 'status').default).toBe('draft');
    expect(columnOf(orders, 'version').default).toBe(1);

    const createdIndex = indexOf(orders, 'orders_company_created_idx');
    expect(createdIndex.config.columns.map(indexColumnName)).toEqual(['company_id', 'created_at']);
  });

  it('order_items: снимок цен, issued/returned в границах qty, supplier nullable', () => {
    expect(columnOf(orderItems, 'supplier_id').notNull).toBe(false);
    expect(columnOf(orderItems, 'issued_qty').default).toBe(0);
    expect(columnOf(orderItems, 'returned_qty').default).toBe(0);
    expect(checkNames(orderItems)).toEqual(
      expect.arrayContaining([
        'order_items_qty_check',
        'order_items_issued_qty_check',
        'order_items_returned_qty_check',
      ]),
    );
    expect(indexOf(orderItems, 'order_items_order_idx').config.columns.map(indexColumnName)).toEqual([
      'order_id',
    ]);
  });

  it('order_status_history: from_status nullable, actor set null', () => {
    expect(columnOf(orderStatusHistory, 'from_status').notNull).toBe(false);
    expect(columnOf(orderStatusHistory, 'to_status').notNull).toBe(true);
    expect(columnOf(orderStatusHistory, 'actor_user_id').notNull).toBe(false);
    expect(checkNames(orderStatusHistory)).toContain('order_status_history_to_status_check');
  });

  it('supplier_orders: partial unique активного дубля, CHECK статуса/метода', () => {
    const active = indexOf(supplierOrders, 'supplier_orders_active_uq');
    expect(active.config.unique).toBe(true);
    expect(active.config.where).toBeDefined();
    expect(active.config.columns.map(indexColumnName)).toEqual(['order_id', 'supplier_id']);

    expect(checkNames(supplierOrders)).toEqual(
      expect.arrayContaining([
        'supplier_orders_supplier_id_check',
        'supplier_orders_status_check',
        'supplier_orders_send_method_check',
      ]),
    );
    expect(columnOf(supplierOrders, 'status').default).toBe('draft');
    expect(columnOf(supplierOrders, 'sent_at').notNull).toBe(false);

    const itemsUnique = indexOf(supplierOrderItems, 'supplier_order_items_order_item_uq');
    expect(itemsUnique.config.unique).toBe(true);
    expect(checkNames(supplierOrderItems)).toContain('supplier_order_items_qty_check');
  });

  it('receipts/receipt_items: одна приёмка на заказ, qty_received ≤ qty_expected', () => {
    expect(indexOf(receipts, 'receipts_order_uq').config.unique).toBe(true);
    expect(columnOf(receipts, 'status').default).toBe('draft');
    expect(columnOf(receipts, 'version').default).toBe(1);

    expect(indexOf(receiptItems, 'receipt_items_receipt_order_item_uq').config.unique).toBe(true);
    expect(checkNames(receiptItems)).toEqual(
      expect.arrayContaining(['receipt_items_qty_expected_check', 'receipt_items_qty_received_check']),
    );
  });

  it('lots: остаток > 0 partial index, 0 ≤ remaining ≤ received', () => {
    const remainingIndex = indexOf(lots, 'lots_company_remaining_idx');
    expect(remainingIndex.config.where).toBeDefined();
    expect(remainingIndex.config.columns.map(indexColumnName)).toEqual([
      'company_id',
      'qty_remaining',
    ]);
    expect(checkNames(lots)).toEqual(
      expect.arrayContaining(['lots_qty_received_check', 'lots_qty_remaining_check']),
    );
  });

  it('reservations и stock_movements: статусы/виды движений, append-only поля', () => {
    expect(checkNames(reservations)).toEqual(
      expect.arrayContaining(['reservations_qty_check', 'reservations_status_check']),
    );
    expect(columnOf(reservations, 'status').default).toBe('active');

    expect(checkNames(stockMovements)).toEqual(
      expect.arrayContaining(['stock_movements_kind_check', 'stock_movements_qty_not_zero_check']),
    );
    expect(columnOf(stockMovements, 'qty').notNull).toBe(true);
    expect(columnOf(stockMovements, 'actor_user_id').notNull).toBe(false);
    expect(
      indexOf(stockMovements, 'stock_movements_company_created_idx').config.columns.map(indexColumnName),
    ).toEqual(['company_id', 'created_at']);
  });

  it('issues/returns: identity-номера, статусы, возврат поставщику', () => {
    expect(identityOf(issues, 'number')).toBe('always');
    expect(identityOf(returns, 'number')).toBe('always');
    expect(checkNames(issues)).toContain('issues_status_check');
    expect(checkNames(returns)).toEqual(
      expect.arrayContaining(['returns_kind_check', 'returns_status_check', 'returns_reason_not_empty_check']),
    );
    expect(columnOf(returns, 'supplier_id').notNull).toBe(false);
    expect(columnOf(returnItems, 'lot_id').notNull).toBe(false);
    expect(checkNames(returnItems)).toContain('return_items_qty_check');
  });
});

import { AppError, ConflictError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import {
  financeFeeAssessments,
  financialCategories,
  financialEntries,
  lots,
  orderItems,
  orders,
  purchaseAccountingProfiles,
  purchaseDocumentVerifications,
  purchasePaymentAllocations,
  receiptItems,
  receipts,
  stockMovements,
} from '@autopartsdemo/db';
import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';

import { todayDemoCity } from '../../lib/local-date.js';
import { writeAudit } from '../audit.js';

export const PURCHASE_REGIME = ['ausn_income', 'usn_income_expenses'] as const;
export type PurchaseTaxRegime = (typeof PURCHASE_REGIME)[number];
export const PURCHASE_VAT_BASIS = ['included_nonrecoverable', 'excluded_recoverable'] as const;
export type PurchaseVatBasis = (typeof PURCHASE_VAT_BASIS)[number];
export const PURCHASE_MAX_ROWS = 10_000;

export interface PurchaseTaxProfile {
  readonly version: number;
  readonly regime: PurchaseTaxRegime;
  readonly method: 'unit_cost';
  readonly vatCostBasis: PurchaseVatBasis;
  readonly effectiveFrom: string;
  readonly confirmed: true;
}

export interface PurchaseAllocationDto {
  readonly id: string;
  readonly expenseEntryId: string;
  readonly lotId: string;
  readonly amount: string;
  readonly reason: string;
  readonly occurredAt: string;
  readonly createdAt: string;
  readonly reversed: boolean;
  readonly reversalOf: string | null;
  readonly expenseDescription: string;
}

export interface PurchaseVerificationDto {
  readonly version: number;
  readonly confirmed: boolean;
  readonly occurredAt: string | null;
  readonly reason: string;
  readonly supplierDocumentNumber: string;
  readonly supplierDocumentDate: string;
}

export interface PurchaseRegisterLine {
  readonly lotId: string;
  readonly receiptId: string;
  readonly receiptNumber: string;
  readonly receivedAt: string;
  readonly supplierId: string | null;
  readonly warehouseCode: string;
  readonly orderId: string | null;
  readonly orderNumber: number | null;
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly quantity: number;
  readonly onHandQuantity: number;
  readonly soldQuantity: number;
  readonly returnedQuantity: number;
  readonly supplierReturnedQuantity: number;
  readonly writtenOffQuantity: number;
  readonly disposedCost: string;
  readonly unitCost: string;
  readonly purchaseTotal: string;
  readonly supplierPaid: string;
  readonly unpaid: string;
  readonly soldCost: string;
  readonly recognizedGoodsExpense: string;
  readonly pendingGoodsExpense: string;
  readonly taxDoesNotReduce: boolean;
  readonly transitionReview: boolean;
  readonly verification: PurchaseVerificationDto;
  readonly pendingReasons: readonly string[];
  readonly allocations: readonly PurchaseAllocationDto[];
}

export interface PurchaseExpenseChoice {
  readonly id: string;
  readonly description: string;
  readonly category: string | null;
  readonly occurredAt: string;
  readonly amount: string;
  readonly allocated: string;
  readonly available: string;
}

export interface PurchaseAccountingSummary {
  readonly purchaseReceived: string;
  readonly supplierPaid: string;
  readonly recognizedGoodsExpense: string;
  readonly pendingGoodsExpense: string;
  readonly profileConfigured: boolean;
  readonly taxRegime: PurchaseTaxRegime | null;
  readonly taxDoesNotReduce: boolean;
  readonly transitionReview: boolean;
}

export interface PurchaseAccountingContext {
  readonly profile: PurchaseTaxProfile | null;
  readonly profileVersion: number;
  readonly lines: readonly PurchaseRegisterLine[];
  readonly expenses: readonly PurchaseExpenseChoice[];
  readonly summary: PurchaseAccountingSummary;
  readonly page: number;
  readonly limit: number;
  readonly total: number;
  readonly totalPages: number;
  readonly warnings: readonly string[];
}

interface ProfileRow {
  readonly row: typeof purchaseAccountingProfiles.$inferSelect;
}
interface VerificationRow {
  readonly row: typeof purchaseDocumentVerifications.$inferSelect;
}
interface AllocationRow {
  readonly row: typeof purchasePaymentAllocations.$inferSelect;
  readonly expenseDescription: string | null;
  readonly expenseOccurredAt: string;
  readonly expenseCategory: string | null;
}
interface LotState {
  readonly id: string;
  readonly receivedAt: Date;
  readonly quantity: number;
  readonly onHand: number;
  readonly unitCostKopecks: number;
  readonly warehouseCode: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly supplierId: string | null;
  readonly receiptId: string;
}
interface MovementRow {
  readonly lotId: string;
  readonly kind: string;
  readonly qty: number;
  readonly occurredAt: Date;
}
interface ExpenseRow {
  readonly id: string;
  readonly description: string;
  readonly category: string | null;
  readonly amountKopecks: number;
  readonly occurredAt: string;
}
interface LoadedState {
  readonly profiles: readonly ProfileRow[];
  readonly verifications: readonly VerificationRow[];
  readonly allocations: readonly AllocationRow[];
  readonly lots: readonly LotState[];
  readonly movements: readonly MovementRow[];
  readonly expenses: readonly ExpenseRow[];
  readonly deductionsByReceipt: ReadonlyMap<string, readonly VerificationRow[]>;
  readonly allocationsByLot: ReadonlyMap<string, readonly AllocationRow[]>;
  readonly movementsByLot: ReadonlyMap<string, readonly MovementRow[]>;
}

function money(value: bigint | number): string {
  const n = BigInt(value);
  const sign = n < BigInt(0) ? '-' : '';
  const absolute = n < BigInt(0) ? -n : n;

  return `${sign}${absolute / BigInt(100)}.${String(absolute % BigInt(100)).padStart(2, '0')}`;
}

/** Рубли 2dp → копейки (BigInt, без float). */
export function purchaseMinor(value: unknown): bigint {
  if (typeof value !== 'string' || !/^\d{1,12}(?:[.,]\d{1,2})?$/u.test(value.trim())) {
    throw new ValidationError('Укажите сумму в рублях с точностью до копейки');
  }
  const [whole, fraction = ''] = value.trim().replace(',', '.').split('.');
  const minor = BigInt(whole ?? '0') * BigInt(100) + BigInt(fraction.padEnd(2, '0'));
  if (minor < BigInt(1) || minor > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ValidationError('Сумма должна быть положительной и в пределах учёта');
  }

  return minor;
}

function assertDate(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    throw new ValidationError(`${field}: ожидается ГГГГ-ММ-ДД`);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new ValidationError(`${field}: указана несуществующая дата`);
  }

  return value;
}

function dateAtDemoCity(value: string): Date {
  return new Date(`${value}T00:00:00+06:00`);
}

function assertText(value: unknown, field: string): string {
  const text = typeof value === 'string' ? value.trim().normalize('NFC') : '';
  if (text.length < 2 || text.length > 500 || /[\u0000-\u001f\u007f]/u.test(text)) {
    throw new ValidationError(`${field}: 2–500 символов без control-символов`);
  }

  return text;
}

function normalizeProfile(row: ProfileRow): PurchaseTaxProfile {
  const definition = row.row.definition as Omit<PurchaseTaxProfile, 'version'>;

  return { ...definition, version: row.row.version };
}

function latestProfileRow(profiles: readonly ProfileRow[]): ProfileRow | undefined {
  return profiles.at(-1);
}

function profileAt(profiles: readonly ProfileRow[], at: Date): PurchaseTaxProfile | null {
  const rows = profiles.filter((row) => row.row.effectiveAt.getTime() < at.getTime());
  const row = rows.at(-1);

  return row === undefined ? null : normalizeProfile(row);
}

function transitionReview(profiles: readonly ProfileRow[], at: Date): boolean {
  const regimes = new Set(
    profiles
      .filter((row) => row.row.effectiveAt.getTime() < at.getTime())
      .map((row) => normalizeProfile(row).regime),
  );

  return regimes.size > 1;
}

function indexBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();

  for (const row of rows) {
    const value = key(row);
    const list = map.get(value);

    if (list === undefined) map.set(value, [row]);
    else list.push(row);
  }

  return map;
}

/** Лимит 10 000 партий/расходов: неполные итоги не показываются, 422. */
export function assertPurchaseRowLimit(lotsCount: number, expensesCount: number): void {
  if (lotsCount > PURCHASE_MAX_ROWS || expensesCount > PURCHASE_MAX_ROWS) {
    throw new AppError(
      'PURCHASE_LIMIT_EXCEEDED',
      `Закупочный регистр превысил ${PURCHASE_MAX_ROWS} партий или расходов. Требуется расширение серверной выборки; неполные итоги не показываются.`,
      422,
    );
  }
}

async function loadState(db: Database, companyId: string): Promise<LoadedState> {
  const profileRows = await db
    .select()
    .from(purchaseAccountingProfiles)
    .where(eq(purchaseAccountingProfiles.companyId, companyId))
    .orderBy(asc(purchaseAccountingProfiles.version));
  const verificationRows = await db
    .select()
    .from(purchaseDocumentVerifications)
    .where(eq(purchaseDocumentVerifications.companyId, companyId))
    .orderBy(asc(purchaseDocumentVerifications.version));
  const allocationRows = await db
    .select({
      row: purchasePaymentAllocations,
      expenseDescription: financialEntries.comment,
      expenseOccurredAt: financialEntries.occurredAt,
      expenseCategory: financialCategories.name,
    })
    .from(purchasePaymentAllocations)
    .innerJoin(financialEntries, eq(financialEntries.id, purchasePaymentAllocations.expenseEntryId))
    .leftJoin(financialCategories, eq(financialCategories.id, financialEntries.categoryId))
    .where(eq(purchasePaymentAllocations.companyId, companyId))
    .orderBy(asc(purchasePaymentAllocations.createdAt), asc(purchasePaymentAllocations.id));
  const lotRows = await db
    .select({
      id: lots.id,
      receivedAt: lots.createdAt,
      quantity: lots.qtyReceived,
      onHand: lots.qtyRemaining,
      unitCostKopecks: lots.purchasePriceKopecks,
      warehouseCode: lots.warehouseCode,
      orderId: orderItems.orderId,
      orderNumber: orders.number,
      brand: orderItems.brand,
      article: orderItems.article,
      name: orderItems.name,
      supplierId: orderItems.supplierId,
      receiptId: receipts.id,
    })
    .from(lots)
    .innerJoin(receiptItems, eq(receiptItems.id, lots.receiptItemId))
    .innerJoin(receipts, eq(receipts.id, receiptItems.receiptId))
    .innerJoin(orders, eq(orders.id, receipts.orderId))
    .innerJoin(orderItems, eq(orderItems.id, lots.orderItemId))
    .where(
      and(
        eq(lots.companyId, companyId),
        inArray(receipts.status, ['partially_received', 'received']),
      ),
    )
    .orderBy(desc(lots.createdAt), desc(lots.id))
    .limit(PURCHASE_MAX_ROWS + 1);
  const movementRows = await db
    .select({
      lotId: stockMovements.lotId,
      kind: stockMovements.kind,
      qty: stockMovements.qty,
      occurredAt: stockMovements.createdAt,
    })
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.companyId, companyId),
        inArray(stockMovements.kind, ['issue_out', 'return_in', 'supplier_return_out']),
      ),
    )
    .orderBy(asc(stockMovements.createdAt), asc(stockMovements.id));
  const expenseRows = await db
    .select({
      id: financialEntries.id,
      description: financialEntries.comment,
      category: financialCategories.name,
      amountKopecks: financialEntries.amountKopecks,
      occurredAt: financialEntries.occurredAt,
    })
    .from(financialEntries)
    .leftJoin(financialCategories, eq(financialCategories.id, financialEntries.categoryId))
    .where(
      and(
        eq(financialEntries.companyId, companyId),
        eq(financialEntries.kind, 'expense'),
        sql`not exists (
          select 1 from ${financeFeeAssessments}
          where ${financeFeeAssessments.companyId} = ${companyId}
            and ${financeFeeAssessments.linkedExpenseId} = ${financialEntries.id}
        )`,
      ),
    )
    .orderBy(desc(financialEntries.occurredAt), desc(financialEntries.createdAt))
    .limit(PURCHASE_MAX_ROWS + 1);

  assertPurchaseRowLimit(lotRows.length, expenseRows.length);

  const lotsState: LotState[] = lotRows.map((row) => ({
    id: row.id,
    receivedAt: row.receivedAt,
    quantity: row.quantity,
    onHand: row.onHand,
    unitCostKopecks: row.unitCostKopecks,
    warehouseCode: row.warehouseCode,
    orderId: row.orderId,
    orderNumber: row.orderNumber,
    brand: row.brand,
    article: row.article,
    name: row.name,
    supplierId: row.supplierId,
    receiptId: row.receiptId,
  }));
  const movements: MovementRow[] = movementRows.map((row) => ({
    lotId: row.lotId ?? '',
    kind: row.kind,
    qty: row.qty,
    occurredAt: row.occurredAt,
  }));

  return {
    profiles: profileRows.map((row) => ({ row })),
    verifications: verificationRows.map((row) => ({ row })),
    allocations: allocationRows,
    lots: lotsState,
    movements,
    expenses: expenseRows.map((row) => ({
      id: row.id,
      description: row.description ?? 'Расход без описания',
      category: row.category,
      amountKopecks: row.amountKopecks,
      occurredAt: row.occurredAt,
    })),
    deductionsByReceipt: new Map(),
    allocationsByLot: indexBy(allocationRows, (row) => row.row.lotId),
    movementsByLot: indexBy(movements, (row) => row.lotId),
  };
}

interface Recognition {
  readonly total: bigint;
  readonly paid: bigint;
  readonly sold: bigint;
  readonly disposed: bigint;
  readonly recognized: bigint;
  readonly transitionReview: boolean;
  readonly changes: readonly { readonly at: Date; readonly amount: bigint }[];
}

function verificationDto(
  verification: VerificationRow | undefined,
): PurchaseVerificationDto {
  return {
    version: verification?.row.version ?? 0,
    confirmed: verification?.row.confirmed === true,
    occurredAt: verification?.row.occurredAt.toISOString() ?? null,
    reason: verification?.row.reason ?? '',
    supplierDocumentNumber: verification?.row.supplierDocumentNumber ?? '',
    supplierDocumentDate: verification?.row.supplierDocumentDate ?? '',
  };
}

function latestVerification(
  state: LoadedState,
  receiptId: string,
  at: Date,
): VerificationRow | undefined {
  return state.verifications
    .filter((row) => row.row.receiptId === receiptId && row.row.occurredAt.getTime() < at.getTime())
    .sort((left, right) => left.row.version - right.row.version)
    .at(-1);
}

function recognizedTimeline(state: LoadedState, lot: LotState, to: Date): Recognition {
  const total = BigInt(lot.unitCostKopecks) * BigInt(lot.quantity);
  const events: {
    at: Date;
    paid?: bigint;
    sold?: bigint;
    disposed?: bigint;
    profile?: ProfileRow;
    verification?: VerificationRow;
    movement?: MovementRow;
  }[] = [{ at: lot.receivedAt }];

  for (const profile of state.profiles) events.push({ at: profile.row.effectiveAt, profile });
  for (const verification of state.verifications) {
    if (verification.row.receiptId === lot.receiptId) {
      events.push({ at: verification.row.occurredAt, verification });
    }
  }
  for (const allocation of state.allocationsByLot.get(lot.id) ?? []) {
    events.push({
      at: allocation.row.occurredAt,
      paid: BigInt(allocation.row.amountKopecks) * (allocation.row.reversalOf === null ? BigInt(1) : BigInt(-1)),
    });
  }
  for (const movement of state.movementsByLot.get(lot.id) ?? []) {
    if (movement.kind === 'issue_out') {
      events.push({
        at: movement.occurredAt,
        sold: BigInt(-movement.qty) * BigInt(lot.unitCostKopecks),
      });
    } else if (movement.kind === 'return_in') {
      events.push({
        at: movement.occurredAt,
        sold: BigInt(-movement.qty) * BigInt(lot.unitCostKopecks),
      });
    } else {
      events.push({
        at: movement.occurredAt,
        disposed: BigInt(-movement.qty) * BigInt(lot.unitCostKopecks),
      });
    }
  }

  events.sort((left, right) => left.at.getTime() - right.at.getTime());
  let paid = BigInt(0);
  let sold = BigInt(0);
  let disposed = BigInt(0);
  let recognized = BigInt(0);
  let profile: ProfileRow | undefined;
  let verification: VerificationRow | undefined;
  let previousRegime: PurchaseTaxRegime | null = null;
  let transition = false;
  const changes: { at: Date; amount: bigint }[] = [];

  for (let index = 0; index < events.length; ) {
    const at = events[index]!.at;

    if (at.getTime() >= to.getTime()) break;

    do {
      const event = events[index]!;
      paid += event.paid ?? BigInt(0);
      sold += event.sold ?? BigInt(0);
      disposed += event.disposed ?? BigInt(0);
      if (event.profile !== undefined && (profile === undefined || event.profile.row.version > profile.row.version)) {
        profile = event.profile;
      }
      if (
        event.verification !== undefined &&
        (verification === undefined || event.verification.row.version > verification.row.version)
      ) {
        verification = event.verification;
      }
      index += 1;
    } while (index < events.length && events[index]!.at.getTime() === at.getTime());

    const definition = profile === undefined ? null : normalizeProfile(profile);
    if (definition !== null && previousRegime !== null && previousRegime !== definition.regime) {
      transition = true;
    }
    if (definition !== null) previousRegime = definition.regime;

    const verified = verification?.row;
    const supported =
      definition !== null &&
      definition.confirmed === true &&
      definition.regime === 'usn_income_expenses' &&
      definition.method === 'unit_cost' &&
      definition.vatCostBasis === 'included_nonrecoverable' &&
      lot.supplierId !== null &&
      lot.supplierId.trim().length > 0 &&
      verified?.confirmed === true &&
      (verified.supplierDocumentNumber ?? '').length > 0 &&
      (verified.supplierDocumentDate ?? '').length > 0;
    const candidates = [paid, sold, total - disposed];
    let next = transition
      ? recognized
      : supported
        ? candidates.reduce((left, right) => (left < right ? left : right))
        : BigInt(0);

    if (next < BigInt(0)) next = BigInt(0);
    if (next !== recognized) {
      changes.push({ at, amount: next - recognized });
      recognized = next;
    }
  }

  return { total, paid, sold, disposed, recognized, transitionReview: transition, changes };
}

function pendingReasons(
  lot: LotState,
  verification: PurchaseVerificationDto,
  profile: PurchaseTaxProfile | null,
  recognition: Recognition,
): string[] {
  const reasons: string[] = [];

  if (profile === null) {
    reasons.push('Не подтверждён налоговый профиль и способ управленческого учёта закупок.');
  } else if (profile.regime === 'ausn_income') {
    reasons.push('АУСН «Доходы»: закупки и себестоимость не уменьшают налоговую базу; ожидания вычета нет.');
  } else if (profile.vatCostBasis !== 'included_nonrecoverable') {
    reasons.push('Входящий НДС к вычету: отдельная подтверждённая стоимость без НДС пока не задана; налоговая сумма не рассчитана.');
  }
  if (recognition.transitionReview) {
    reasons.push('Менялся объект налогообложения: переходящие остатки требуют отдельной сверки; автоматического переноса/сторно нет.');
  }
  if (!verification.confirmed) reasons.push('Первичный документ поставщика не проверен ответственным.');
  if (!verification.supplierDocumentNumber || !verification.supplierDocumentDate) {
    reasons.push('Не указаны номер и дата первичного документа поставщика.');
  }
  if (lot.supplierId === null || lot.supplierId.trim().length === 0) {
    reasons.push('В позиции заказа не подтверждён поставщик.');
  }
  if (recognition.paid < recognition.total) reasons.push('Оплата поставщику распределена не на всю стоимость партии.');
  if (recognition.sold < recognition.total) reasons.push('Не весь товар реализован покупателям с учётом возвратов.');
  if (recognition.disposed > BigInt(0)) {
    reasons.push('Стоимость возврата поставщику исключена из ожидаемых расходов на реализованный товар.');
  }

  return reasons;
}

function registerLines(state: LoadedState, at: Date): PurchaseRegisterLine[] {
  const profile = profileAt(state.profiles, at);
  const taxDoesNotReduce = profile?.regime === 'ausn_income';
  const lines: PurchaseRegisterLine[] = [];

  for (const lot of state.lots) {
    if (lot.receivedAt.getTime() >= at.getTime()) continue;
    const recognition = recognizedTimeline(state, lot, at);
    const verification = verificationDto(latestVerification(state, lot.receiptId, at));
    const movements = (state.movementsByLot.get(lot.id) ?? []).filter(
      (movement) => movement.occurredAt.getTime() < at.getTime(),
    );
    const returnedQuantity = movements
      .filter((movement) => movement.kind === 'return_in')
      .reduce((sum, movement) => sum + movement.qty, 0);
    const soldQuantity =
      movements
        .filter((movement) => movement.kind === 'issue_out')
        .reduce((sum, movement) => sum + -movement.qty, 0) - returnedQuantity;
    const supplierReturnedQuantity = movements
      .filter((movement) => movement.kind === 'supplier_return_out')
      .reduce((sum, movement) => sum + -movement.qty, 0);
    const activeAllocations = (state.allocationsByLot.get(lot.id) ?? []).filter(
      (allocation) =>
        allocation.row.reversalOf === null && allocation.row.occurredAt.getTime() < at.getTime(),
    );
    const reversedIds = new Set(
      state.allocations
        .filter(
          (allocation) =>
            allocation.row.reversalOf !== null && allocation.row.occurredAt.getTime() < at.getTime(),
        )
        .map((allocation) => allocation.row.reversalOf),
    );
    const allocations: PurchaseAllocationDto[] = activeAllocations.map((allocation) => ({
      id: allocation.row.id,
      expenseEntryId: allocation.row.expenseEntryId,
      lotId: allocation.row.lotId,
      amount: money(allocation.row.amountKopecks),
      reason: allocation.row.reason,
      occurredAt: allocation.row.occurredAt.toISOString(),
      createdAt: allocation.row.createdAt.toISOString(),
      reversed: reversedIds.has(allocation.row.id),
      reversalOf: allocation.row.reversalOf,
      expenseDescription: allocation.expenseDescription ?? 'Расход',
    }));
    const total = recognition.total;
    const pending = total - recognition.disposed - recognition.recognized;

    lines.push({
      lotId: lot.id,
      receiptId: lot.receiptId,
      receiptNumber: String(lot.orderNumber),
      receivedAt: lot.receivedAt.toISOString(),
      supplierId: lot.supplierId,
      warehouseCode: lot.warehouseCode,
      orderId: lot.orderId,
      orderNumber: lot.orderNumber,
      brand: lot.brand,
      article: lot.article,
      name: lot.name,
      quantity: lot.quantity,
      onHandQuantity: lot.onHand,
      soldQuantity,
      returnedQuantity,
      supplierReturnedQuantity,
      writtenOffQuantity: 0,
      disposedCost: money(recognition.disposed),
      unitCost: money(lot.unitCostKopecks),
      purchaseTotal: money(total),
      supplierPaid: money(recognition.paid),
      unpaid: money(total - recognition.paid),
      soldCost: money(recognition.sold),
      recognizedGoodsExpense: taxDoesNotReduce ? '0.00' : money(recognition.recognized),
      pendingGoodsExpense: taxDoesNotReduce
        ? '0.00'
        : money(pending > BigInt(0) ? pending : BigInt(0)),
      taxDoesNotReduce,
      transitionReview: recognition.transitionReview,
      verification,
      pendingReasons: pendingReasons(lot, verification, profile, recognition),
      allocations,
    });
  }

  return lines;
}

function expenseChoices(state: LoadedState): PurchaseExpenseChoice[] {
  const allocated = new Map<string, bigint>();

  for (const allocation of state.allocations) {
    if (allocation.row.reversalOf !== null) continue;
    const reversed = state.allocations.some(
      (other) =>
        other.row.reversalOf === allocation.row.id && other.row.reversalOf !== null,
    );
    if (reversed) continue;
    allocated.set(
      allocation.row.expenseEntryId,
      (allocated.get(allocation.row.expenseEntryId) ?? BigInt(0)) +
        BigInt(allocation.row.amountKopecks),
    );
  }

  return state.expenses.map((expense) => {
    const used = allocated.get(expense.id) ?? BigInt(0);
    const available = BigInt(expense.amountKopecks) - used;

    return {
      id: expense.id,
      description: expense.description,
      category: expense.category,
      occurredAt: expense.occurredAt,
      amount: money(expense.amountKopecks),
      allocated: money(used),
      available: money(available > BigInt(0) ? available : BigInt(0)),
    };
  });
}

function buildSummary(
  state: LoadedState,
  from: Date,
  to: Date,
): PurchaseAccountingSummary {
  let purchaseReceived = BigInt(0);
  let supplierPaid = BigInt(0);
  let recognized = BigInt(0);
  let pending = BigInt(0);

  for (const lot of state.lots) {
    if (lot.receivedAt.getTime() >= to.getTime()) continue;
    const recognition = recognizedTimeline(state, lot, to);

    if (lot.receivedAt.getTime() >= from.getTime()) purchaseReceived += recognition.total;
    const remaining = recognition.total - recognition.disposed - recognition.recognized;
    if (remaining > BigInt(0)) pending += remaining;
    for (const change of recognition.changes) {
      if (change.at.getTime() >= from.getTime() && change.at.getTime() < to.getTime()) {
        recognized += change.amount;
      }
    }
  }

  for (const allocation of state.allocations) {
    if (allocation.row.reversalOf !== null) continue;
    const reversed = state.allocations.some(
      (other) => other.row.reversalOf === allocation.row.id,
    );
    if (reversed) continue;
    const occurredAt = dateAtDemoCity(allocation.expenseOccurredAt);
    if (occurredAt.getTime() >= from.getTime() && occurredAt.getTime() < to.getTime()) {
      supplierPaid += BigInt(allocation.row.amountKopecks);
    }
  }

  const profile = profileAt(state.profiles, to);
  const taxDoesNotReduce = profile?.regime === 'ausn_income';

  return {
    purchaseReceived: money(purchaseReceived),
    supplierPaid: money(supplierPaid),
    recognizedGoodsExpense: money(recognized),
    pendingGoodsExpense: taxDoesNotReduce ? '0.00' : money(pending),
    profileConfigured: profile !== null,
    taxRegime: profile?.regime ?? null,
    taxDoesNotReduce,
    transitionReview: transitionReview(state.profiles, to),
  };
}

function warningsFor(state: LoadedState, at: Date): string[] {
  const warnings: string[] = [
    'Регистр показывает реальные поступления, себестоимость и распределённые оплаты. Привязка расхода не отправляет деньги и не создаёт повторный расход.',
    'Новая схема хранит только RUB; иностранная валюта закупок не поддерживается.',
    'Налоговые регистры, НДС и КУДиР не рассчитываются; суммы не подтверждены бухгалтером.',
    'В схеме нет ИНН/юрлица поставщика и нет списаний (writeoff): идентификация — supplierId, доступны четыре вида движений.',
  ];
  const profile = profileAt(state.profiles, at);
  if (profile === null) {
    warnings.push('Налоговый профиль не подтверждён: налоговый расход остаётся ожидающим.');
  } else if (profile.regime === 'ausn_income') {
    warnings.push('АУСН «Доходы»: закупки не уменьшают налоговую базу; налоговый расход и ожидание вычета равны нулю.');
  } else {
    warnings.push('УСН «доходы минус расходы»: предварительный расход ограничен подтверждённой первичкой, оплаченной и реализованной стоимостью; это подготовка данных, не готовая КУДиР.');
  }
  if (transitionReview(state.profiles, at)) {
    warnings.push('В истории менялся объект налогообложения. Переходящие остатки требуют отдельной сверки; ранее признанные расходы автоматически не сторнируются.');
  }
  const unverified = state.lots.filter(
    (lot) => !verificationDto(latestVerification(state, lot.receiptId, at)).confirmed,
  ).length;
  if (unverified > 0) warnings.push(`${unverified} поступлений(я) без подтверждённой проверки первички.`);

  return warnings;
}

export interface PurchaseQuery {
  readonly from?: string | null;
  readonly to?: string | null;
  readonly page: number;
  readonly limit: number;
  readonly query?: string | null;
}

export async function getPurchaseAccountingContext(
  db: Database,
  companyId: string,
  input: PurchaseQuery,
): Promise<PurchaseAccountingContext> {
  const state = await loadState(db, companyId);
  const now = new Date();
  const from =
    input.from === undefined || input.from === null || input.from.length === 0
      ? new Date(0)
      : dateAtDemoCity(assertDate(input.from, 'Начало периода'));
  const to =
    input.to === undefined || input.to === null || input.to.length === 0
      ? new Date(now.getTime() + 1)
      : new Date(
          dateAtDemoCity(assertDate(input.to, 'Конец периода')).getTime() + 24 * 3_600_000,
        );
  if (from.getTime() >= to.getTime()) {
    throw new ValidationError('Конец периода должен быть не раньше начала');
  }

  const query = (input.query ?? '').trim().toLocaleLowerCase('ru');
  if (query.length > 200) throw new ValidationError('Строка поиска длиннее 200 символов');
  const allLines = registerLines(state, now);
  const lines = allLines.filter(
    (line) =>
      query.length === 0 ||
      [line.article, line.brand, line.name, line.orderNumber, line.supplierId]
        .join(' ')
        .toLocaleLowerCase('ru')
        .includes(query),
  );
  const page = Math.max(1, input.page);
  const limit = Math.max(1, Math.min(100, input.limit));
  const latest = latestProfileRow(state.profiles);

  return {
    profile: latest === undefined ? null : normalizeProfile(latest),
    profileVersion: latest?.row.version ?? 0,
    lines: lines.slice((page - 1) * limit, page * limit),
    expenses: expenseChoices(state),
    summary: buildSummary(state, from, to),
    page,
    limit,
    total: lines.length,
    totalPages: Math.ceil(lines.length / limit),
    warnings: warningsFor(state, to),
  };
}

export async function savePurchaseProfile(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly version: number;
    readonly draft: {
      readonly regime: PurchaseTaxRegime;
      readonly method: 'unit_cost';
      readonly vatCostBasis: PurchaseVatBasis;
      readonly effectiveFrom: string;
      readonly confirmed: true;
    };
  },
): Promise<PurchaseTaxProfile> {
  const draft = params.draft;

  if (!(PURCHASE_REGIME as readonly string[]).includes(draft.regime)) {
    throw new ValidationError('Неизвестный налоговый режим');
  }
  if (draft.method !== 'unit_cost') throw new ValidationError('Метод оценки: только unit_cost');
  if (!(PURCHASE_VAT_BASIS as readonly string[]).includes(draft.vatCostBasis)) {
    throw new ValidationError('Некорректная основа учёта НДС');
  }
  if (draft.confirmed !== true) throw new ValidationError('Подтвердите фактический налоговый профиль');
  if (draft.regime === 'ausn_income' && draft.vatCostBasis !== 'included_nonrecoverable') {
    throw new ValidationError('Для АУСН «Доходы» выберите стоимость без вычета входящего НДС');
  }
  const effectiveFrom = assertDate(draft.effectiveFrom, 'Дата начала');
  const rows = await db
    .select()
    .from(purchaseAccountingProfiles)
    .where(eq(purchaseAccountingProfiles.companyId, params.companyId))
    .orderBy(desc(purchaseAccountingProfiles.version))
    .limit(1);
  const current = rows[0];
  const currentVersion = current?.version ?? 0;

  if (currentVersion !== params.version) {
    throw new AppError(
      'VERSION_CONFLICT',
      `Профиль изменился: ожидается версия ${currentVersion}, передана ${params.version}`,
      409,
    );
  }

  const definition = {
    version: currentVersion + 1,
    regime: draft.regime,
    method: 'unit_cost' as const,
    vatCostBasis: draft.vatCostBasis,
    effectiveFrom,
    confirmed: true as const,
  };

  try {
    const inserted = await db
      .insert(purchaseAccountingProfiles)
      .values({
        companyId: params.companyId,
        version: definition.version,
        definition: definition as unknown as Record<string, unknown>,
        effectiveAt: dateAtDemoCity(effectiveFrom),
      })
      .returning();
    const row = inserted[0];

    if (row === undefined) throw new Error('Не удалось сохранить профиль');

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'purchase.profile_saved',
      entity: 'purchase_accounting_profile',
      entityId: row.id,
      metadata: { version: row.version, regime: definition.regime, effectiveFrom },
    });

    return normalizeProfile({ row });
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error as { code?: string }).code === '23505') {
      throw new AppError('VERSION_CONFLICT', 'Профиль изменён параллельно. Обновите регистр', 409);
    }
    throw error;
  }
}

export interface SaveVerificationInput {
  readonly receiptId: string;
  readonly version: number;
  readonly confirmed: boolean;
  readonly reason: string;
  readonly supplierDocumentNumber?: string | null;
  readonly supplierDocumentDate?: string | null;
}

export async function verifyPurchaseDocument(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly input: SaveVerificationInput;
  },
): Promise<PurchaseVerificationDto> {
  const receiptRows = await db
    .select({ id: receipts.id })
    .from(receipts)
    .where(and(eq(receipts.id, params.input.receiptId), eq(receipts.companyId, params.companyId)))
    .limit(1);

  if (receiptRows[0] === undefined) throw new NotFoundError('Поступление не найдено');

  const reason = assertText(params.input.reason, 'Основание проверки');
  const supplierDocumentNumber =
    params.input.supplierDocumentNumber === undefined || params.input.supplierDocumentNumber === null
      ? ''
      : params.input.supplierDocumentNumber.trim();
  const supplierDocumentDate =
    params.input.supplierDocumentDate === undefined || params.input.supplierDocumentDate === null
      ? ''
      : params.input.supplierDocumentDate.trim();

  if (supplierDocumentNumber.length > 160) throw new ValidationError('Номер документа длиннее 160 символов');
  if (supplierDocumentDate.length > 0) assertDate(supplierDocumentDate, 'Дата документа');
  if (params.input.confirmed && (supplierDocumentNumber.length === 0 || supplierDocumentDate.length === 0)) {
    throw new ValidationError('Для подтверждения первички нужны номер и дата документа поставщика');
  }

  const currentRows = await db
    .select({ version: purchaseDocumentVerifications.version })
    .from(purchaseDocumentVerifications)
    .where(
      and(
        eq(purchaseDocumentVerifications.companyId, params.companyId),
        eq(purchaseDocumentVerifications.receiptId, params.input.receiptId),
      ),
    )
    .orderBy(desc(purchaseDocumentVerifications.version))
    .limit(1);
  const currentVersion = currentRows[0]?.version ?? 0;

  if (currentVersion !== params.input.version) {
    throw new AppError(
      'VERSION_CONFLICT',
      `Проверка изменилась: ожидается версия ${currentVersion}, передана ${params.input.version}`,
      409,
    );
  }

  try {
    const inserted = await db
      .insert(purchaseDocumentVerifications)
      .values({
        companyId: params.companyId,
        receiptId: params.input.receiptId,
        version: currentVersion + 1,
        confirmed: params.input.confirmed,
        reason,
        supplierDocumentNumber: supplierDocumentNumber.length > 0 ? supplierDocumentNumber : null,
        supplierDocumentDate: supplierDocumentDate.length > 0 ? supplierDocumentDate : null,
        occurredAt: new Date(),
      })
      .returning();
    const row = inserted[0];

    if (row === undefined) throw new Error('Не удалось сохранить проверку документа');

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'purchase.document_verification_saved',
      entity: 'purchase_document_verification',
      entityId: row.id,
      metadata: { receiptId: params.input.receiptId, version: row.version, confirmed: row.confirmed },
    });

    return verificationDto({ row });
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error as { code?: string }).code === '23505') {
      throw new AppError('VERSION_CONFLICT', 'Проверка изменена параллельно. Обновите регистр', 409);
    }
    throw error;
  }
}

async function availableForExpense(db: Database, companyId: string, expenseId: string): Promise<{
  amountKopecks: number;
  allocatedKopecks: number;
} | null> {
  const rows = await db
    .select({ amountKopecks: financialEntries.amountKopecks })
    .from(financialEntries)
    .where(
      and(
        eq(financialEntries.id, expenseId),
        eq(financialEntries.companyId, companyId),
        eq(financialEntries.kind, 'expense'),
        sql`not exists (
          select 1 from ${financeFeeAssessments}
          where ${financeFeeAssessments.companyId} = ${companyId}
            and ${financeFeeAssessments.linkedExpenseId} = ${financialEntries.id}
        )`,
      ),
    )
    .limit(1);
  const expense = rows[0];

  if (expense === undefined) return null;

  const allocations = await db
    .select({
      total: sql<string>`coalesce(sum(${purchasePaymentAllocations.amountKopecks}), 0)::text`,
    })
    .from(purchasePaymentAllocations)
    .where(
      and(
        eq(purchasePaymentAllocations.companyId, companyId),
        eq(purchasePaymentAllocations.expenseEntryId, expenseId),
        sql`${purchasePaymentAllocations.reversalOf} is null`,
        sql`not exists (
          select 1 from purchase_payment_allocations reversal
          where reversal.company_id = ${companyId}
            and reversal.reversal_of = ${purchasePaymentAllocations.id}
        )`,
      ),
    );

  return {
    amountKopecks: expense.amountKopecks,
    allocatedKopecks: Number(allocations[0]?.total ?? '0'),
  };
}

async function lotAvailable(
  db: Database,
  companyId: string,
  lotId: string,
): Promise<bigint | null> {
  const rows = await db
    .select({
      total: sql<string>`(${lots.purchasePriceKopecks} * ${lots.qtyReceived})::text`,
    })
    .from(lots)
    .where(and(eq(lots.id, lotId), eq(lots.companyId, companyId)))
    .limit(1);
  const lot = rows[0];

  if (lot === undefined) return null;

  const allocatedRows = await db
    .select({
      total: sql<string>`coalesce(sum(${purchasePaymentAllocations.amountKopecks}), 0)::text`,
    })
    .from(purchasePaymentAllocations)
    .where(
      and(
        eq(purchasePaymentAllocations.companyId, companyId),
        eq(purchasePaymentAllocations.lotId, lotId),
        sql`${purchasePaymentAllocations.reversalOf} is null`,
        sql`not exists (
          select 1 from purchase_payment_allocations reversal
          where reversal.company_id = ${companyId}
            and reversal.reversal_of = ${purchasePaymentAllocations.id}
        )`,
      ),
    );

  return BigInt(lot.total) - BigInt(allocatedRows[0]?.total ?? '0');
}

export interface AllocatePaymentInput {
  readonly requestId: string;
  readonly expenseEntryId: string;
  readonly lotId: string;
  readonly amountRub: string;
  readonly occurredAt?: string | null;
  readonly reason: string;
}

export async function allocatePurchasePayment(
  db: Database,
  params: { readonly companyId: string; readonly userId: string; readonly input: AllocatePaymentInput },
): Promise<{ readonly allocation: PurchaseAllocationDto; readonly replayed: boolean }> {
  const amount = purchaseMinor(params.input.amountRub);
  const reason = assertText(params.input.reason, 'Основание распределения');
  const existingRows = await db
    .select()
    .from(purchasePaymentAllocations)
    .where(
      and(
        eq(purchasePaymentAllocations.companyId, params.companyId),
        eq(purchasePaymentAllocations.requestId, params.input.requestId),
      ),
    )
    .limit(1);
  const existing = existingRows[0];
  const expense = await availableForExpense(db, params.companyId, params.input.expenseEntryId);
  const lotRemaining = await lotAvailable(db, params.companyId, params.input.lotId);

  if (expense === null) throw new NotFoundError('Расход не найден или связан с комиссией');
  if (lotRemaining === null) throw new NotFoundError('Партия не найдена');

  if (existing !== undefined) {
    const same =
      existing.expenseEntryId === params.input.expenseEntryId &&
      existing.lotId === params.input.lotId &&
      BigInt(existing.amountKopecks) === amount &&
      existing.reversalOf === null;
    if (!same) throw new ConflictError('requestId уже использован для другого распределения');

    return {
      replayed: true,
      allocation: await allocationDto(db, params.companyId, existing.id),
    };
  }

  const expenseAvailable = BigInt(expense.amountKopecks) - BigInt(expense.allocatedKopecks);
  if (amount > expenseAvailable) {
    throw new AppError('ALLOCATION_EXCEEDS_EXPENSE', 'Сумма превышает доступный остаток расхода', 409);
  }
  if (amount > lotRemaining) {
    throw new AppError('ALLOCATION_EXCEEDS_LOT', 'Сумма превышает нераспределённую стоимость партии', 409);
  }

  const occurredDate = params.input.occurredAt === undefined || params.input.occurredAt === null
    ? null
    : assertDate(params.input.occurredAt, 'Дата распределения');
  const occurredAt = occurredDate === null ? new Date() : dateAtDemoCity(occurredDate);

  try {
    const inserted = await db
      .insert(purchasePaymentAllocations)
      .values({
        companyId: params.companyId,
        expenseEntryId: params.input.expenseEntryId,
        lotId: params.input.lotId,
        amountKopecks: Number(amount),
        reversalOf: null,
        reason,
        occurredAt,
        requestId: params.input.requestId,
      })
      .returning();
    const row = inserted[0];

    if (row === undefined) throw new Error('Не удалось сохранить распределение');

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'purchase.payment_allocated',
      entity: 'purchase_payment_allocation',
      entityId: row.id,
      metadata: { allocationId: row.id, expenseEntryId: row.expenseEntryId, lotId: row.lotId },
    });

    return { replayed: false, allocation: await allocationDto(db, params.companyId, row.id) };
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error as { code?: string }).code === '23505') {
      const replayRows = await db
        .select()
        .from(purchasePaymentAllocations)
        .where(
          and(
            eq(purchasePaymentAllocations.companyId, params.companyId),
            eq(purchasePaymentAllocations.requestId, params.input.requestId),
          ),
        )
        .limit(1);
      const replay = replayRows[0];

      if (replay !== undefined) {
        return {
          replayed: true,
          allocation: await allocationDto(db, params.companyId, replay.id),
        };
      }
      throw new ConflictError('Распределение изменено параллельно. Обновите регистр');
    }
    throw error;
  }
}

export async function reversePurchaseAllocation(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly allocationId: string;
    readonly requestId: string;
    readonly reason: string;
  },
): Promise<{ readonly replayed: boolean }> {
  const reason = assertText(params.reason, 'Основание сторно');
  const existingRows = await db
    .select()
    .from(purchasePaymentAllocations)
    .where(
      and(
        eq(purchasePaymentAllocations.companyId, params.companyId),
        eq(purchasePaymentAllocations.requestId, params.requestId),
      ),
    )
    .limit(1);

  if (existingRows[0] !== undefined) return { replayed: true };

  const rows = await db
    .select()
    .from(purchasePaymentAllocations)
    .where(
      and(
        eq(purchasePaymentAllocations.id, params.allocationId),
        eq(purchasePaymentAllocations.companyId, params.companyId),
      ),
    )
    .limit(1);
  const original = rows[0];

  if (original === undefined) throw new NotFoundError('Распределение не найдено');
  if (original.reversalOf !== null) throw new AppError('ALLOCATION_NOT_ACTIVE', 'Сторно нельзя сторнировать', 409);

  const reversalExists = await db
    .select({ id: purchasePaymentAllocations.id })
    .from(purchasePaymentAllocations)
    .where(
      and(
        eq(purchasePaymentAllocations.companyId, params.companyId),
        eq(purchasePaymentAllocations.reversalOf, original.id),
      ),
    )
    .limit(1);

  if (reversalExists[0] !== undefined) {
    throw new AppError('ALLOCATION_NOT_ACTIVE', 'Распределение уже отменено', 409);
  }

  try {
    const inserted = await db
      .insert(purchasePaymentAllocations)
      .values({
        companyId: params.companyId,
        expenseEntryId: original.expenseEntryId,
        lotId: original.lotId,
        amountKopecks: original.amountKopecks,
        reversalOf: original.id,
        reason,
        occurredAt: new Date(),
        requestId: params.requestId,
      })
      .returning();
    const row = inserted[0];

    if (row === undefined) throw new Error('Не удалось сохранить сторно');

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'purchase.payment_allocation_reversed',
      entity: 'purchase_payment_allocation',
      entityId: row.id,
      metadata: { allocationId: row.id, reversalOf: original.id },
    });

    return { replayed: false };
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error as { code?: string }).code === '23505') {
      return { replayed: true };
    }
    throw error;
  }
}

async function allocationDto(
  db: Database,
  companyId: string,
  allocationId: string,
): Promise<PurchaseAllocationDto> {
  const rows = await db
    .select({
      row: purchasePaymentAllocations,
      expenseDescription: financialEntries.comment,
    })
    .from(purchasePaymentAllocations)
    .innerJoin(financialEntries, eq(financialEntries.id, purchasePaymentAllocations.expenseEntryId))
    .where(
      and(
        eq(purchasePaymentAllocations.id, allocationId),
        eq(purchasePaymentAllocations.companyId, companyId),
      ),
    )
    .limit(1);
  const row = rows[0];

  if (row === undefined) throw new NotFoundError('Распределение не найдено');

  const reversed = await db
    .select({ id: purchasePaymentAllocations.id })
    .from(purchasePaymentAllocations)
    .where(
      and(
        eq(purchasePaymentAllocations.companyId, companyId),
        eq(purchasePaymentAllocations.reversalOf, row.row.id),
      ),
    )
    .limit(1);

  return {
    id: row.row.id,
    expenseEntryId: row.row.expenseEntryId,
    lotId: row.row.lotId,
    amount: money(row.row.amountKopecks),
    reason: row.row.reason,
    occurredAt: row.row.occurredAt.toISOString(),
    createdAt: row.row.createdAt.toISOString(),
    reversed: reversed.length > 0,
    reversalOf: row.row.reversalOf,
    expenseDescription: row.expenseDescription ?? 'Расход',
  };
}

export async function getPurchaseExpenses(
  db: Database,
  companyId: string,
): Promise<readonly PurchaseExpenseChoice[]> {
  return expenseChoices(await loadState(db, companyId));
}

/** Синтетические даты для тестов/диагностики не используются в API. */
export function purchaseToday(): string {
  return todayDemoCity();
}

import { and, asc, eq, gte, inArray, lt } from 'drizzle-orm';
import type { Database } from '@autopartsdemo/db';
import {
  companies,
  financialCategories,
  financialEntries,
  fiscalReceipts,
  issueItems,
  issues,
  lots,
  orderItems,
  orders,
  payments,
  receiptItems,
  receipts,
  refunds,
  returnItems,
  returns,
  stockMovements,
} from '@autopartsdemo/db';

import { canonicalJson, sha256Hex, assertAccountingSizeLimits } from './canonical.js';
import type { AccountingDraft } from './definition.js';

export interface AccountingEvent {
  readonly id: string;
  readonly kind: string;
  readonly version: number;
  readonly hash: string;
  readonly occurredAt: string;
  readonly accountingAction: string;
  readonly payload: Record<string, unknown>;
}

export interface AccountingOrganization {
  readonly id: string;
  readonly name: string;
  readonly legalForm: string;
  readonly fullName: string | null;
  readonly inn: string | null;
  readonly kpp: string | null;
  readonly ogrn: string | null;
  readonly ogrnip: string | null;
  readonly legalAddress: string | null;
}

export interface AccountingFiscalEvidence {
  readonly id: string;
  readonly kind: string;
  readonly purpose: string | null;
  readonly totalKopecks: string;
  readonly state: string;
  readonly fiscalDocNo: string | null;
  readonly provider: string;
  readonly paymentId: string | null;
  readonly refundId: string | null;
  readonly createdAt: string;
}

export interface AccountingFactBundle {
  readonly events: readonly AccountingEvent[];
  readonly fiscalEvidence: readonly AccountingFiscalEvidence[];
  readonly warnings: readonly string[];
  readonly organization: AccountingOrganization | null;
  readonly countsByKind: Readonly<Record<string, number>>;
}

function toIso(value: Date): string {
  return value.toISOString();
}

function toDateOnlyIso(value: string): string {
  return `${value}T00:00:00+06:00`;
}

function event(input: {
  readonly id: string;
  readonly kind: string;
  readonly occurredAt: string;
  readonly accountingAction: string;
  readonly payload: Record<string, unknown>;
}): AccountingEvent {
  return {
    id: input.id,
    kind: input.kind,
    version: 1,
    hash: sha256Hex(canonicalJson(input.payload)),
    occurredAt: input.occurredAt,
    accountingAction: input.accountingAction,
    payload: input.payload,
  };
}

function moneyGroup(method: string): 'cash' | 'bank' {
  return method === 'cash' ? 'cash' : 'bank';
}

function moneyAction(method: string, draft: AccountingDraft): string {
  const source = moneyGroup(method) === 'cash' ? draft.cashSource : draft.bankSource;

  if (source === 'unselected') return 'requires_source_selection';
  if (source === 'one_c') return 'match_existing_or_resolve_source';

  return 'requires_target_mapping';
}

function sortEvents(events: AccountingEvent[]): AccountingEvent[] {
  return events.sort((left, right) => {
    const leftTime = Date.parse(left.occurredAt);
    const rightTime = Date.parse(right.occurredAt);

    return leftTime - rightTime || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  });
}

const BASE_LIMITATIONS = [
  '1С не подключена: compatibleOneCAdapter=null, importedIntoOneC=false. Пакет — внутренний JSON AutoPartsDemo, не EnterpriseData.',
  'Налоговые регистры, НДС и КУДиР не подтверждены: taxRegisterStatus=not_confirmed. Требуется проверка бухгалтером.',
  'Банковская выписка, зарплата, основные средства и операции вне CRM в пакет не входят.',
  'Закупочные факты (комиссии, профили, распределения) не включены — 10J ещё не перенесён.',
  'Оригиналы файлов первички не входят в пакет; сохраняются только метаданные и честный documentaryStatus.',
];

export function accountingLimitations(): readonly string[] {
  return BASE_LIMITATIONS;
}

/**
 * Собирает immutable-факты компании за период: склад, деньги, фискальные подтверждения.
 * Закупочные факты 10J не выдумываются; события сортируются occurredAt+id, хэш — sha256 payload.
 */
export async function loadAccountingFacts(
  db: Database,
  params: {
    readonly companyId: string;
    readonly from: string;
    readonly to: string;
    readonly draft: AccountingDraft;
    readonly start: Date;
    readonly endExclusive: Date;
  },
): Promise<AccountingFactBundle> {
  const companyId = params.companyId;
  const { start, endExclusive, from, to } = params;
  const events: AccountingEvent[] = [];

  const companyRows = await db
    .select()
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  const company = companyRows[0] ?? null;

  const receiptRows = await db
    .select({
      receipt: receipts,
      orderNumber: orders.number,
      clientId: orders.clientId,
      clientName: orders.clientName,
      item: receiptItems,
      position: orderItems.position,
      brand: orderItems.brand,
      article: orderItems.article,
      name: orderItems.name,
    })
    .from(receipts)
    .innerJoin(orders, eq(orders.id, receipts.orderId))
    .leftJoin(receiptItems, eq(receiptItems.receiptId, receipts.id))
    .leftJoin(orderItems, eq(orderItems.id, receiptItems.orderItemId))
    .where(
      and(
        eq(receipts.companyId, companyId),
        inArray(receipts.status, ['partially_received', 'received']),
        gte(receipts.createdAt, start),
        lt(receipts.createdAt, endExclusive),
      ),
    )
    .orderBy(asc(receipts.createdAt), asc(receipts.id));

  const receiptDocs = new Map<
    string,
    {
      id: string;
      status: string;
      createdAt: Date;
      orderNumber: number;
      clientId: string | null;
      clientName: string;
      lines: Record<string, unknown>[];
    }
  >();

  for (const row of receiptRows) {
    const current = receiptDocs.get(row.receipt.id) ?? {
      id: row.receipt.id,
      status: row.receipt.status,
      createdAt: row.receipt.createdAt,
      orderNumber: row.orderNumber,
      clientId: row.clientId,
      clientName: row.clientName,
      lines: [],
    };

    if (row.item !== null && row.position !== null) {
      current.lines.push({
        itemId: row.item.id,
        orderItemId: row.item.orderItemId,
        position: row.position,
        brand: row.brand,
        article: row.article,
        name: row.name,
        qtyExpected: row.item.qtyExpected,
        qtyReceived: row.item.qtyReceived,
        purchasePriceKopecks: String(row.item.purchasePriceKopecks),
        purchaseTotalKopecks: String(row.item.qtyReceived * row.item.purchasePriceKopecks),
      });
    }
    receiptDocs.set(row.receipt.id, current);
  }

  for (const document of receiptDocs.values()) {
    const payload = {
      id: document.id,
      documentType: 'receipt',
      status: document.status,
      documentNumber: null,
      documentDate: toIso(document.createdAt),
      orderNumber: document.orderNumber,
      supplierDocumentNumber: null,
      supplierDocumentDate: null,
      counterparty: { type: 'customer', name: document.clientName, id: document.clientId },
      documentaryStatus: 'unknown',
      attachments: [],
      lines: document.lines,
    };
    events.push(
      event({
        id: `warehouse:receipt:${document.id}`,
        kind: 'warehouse.receipt',
        occurredAt: toIso(document.createdAt),
        accountingAction: 'requires_target_mapping',
        payload,
      }),
    );
  }

  const issueRows = await db
    .select({
      issue: issues,
      orderNumber: orders.number,
      clientId: orders.clientId,
      clientName: orders.clientName,
      item: issueItems,
      position: orderItems.position,
      brand: orderItems.brand,
      article: orderItems.article,
      name: orderItems.name,
      lotPrice: lots.purchasePriceKopecks,
    })
    .from(issues)
    .innerJoin(orders, eq(orders.id, issues.orderId))
    .leftJoin(issueItems, eq(issueItems.issueId, issues.id))
    .leftJoin(orderItems, eq(orderItems.id, issueItems.orderItemId))
    .leftJoin(lots, eq(lots.id, issueItems.lotId))
    .where(
      and(
        eq(issues.companyId, companyId),
        gte(issues.createdAt, start),
        lt(issues.createdAt, endExclusive),
      ),
    )
    .orderBy(asc(issues.createdAt), asc(issues.id));

  const issueDocs = new Map<
    string,
    {
      id: string;
      number: number;
      createdAt: Date;
      orderNumber: number;
      clientId: string | null;
      clientName: string;
      lines: Record<string, unknown>[];
    }
  >();

  for (const row of issueRows) {
    const current = issueDocs.get(row.issue.id) ?? {
      id: row.issue.id,
      number: row.issue.number,
      createdAt: row.issue.createdAt,
      orderNumber: row.orderNumber,
      clientId: row.clientId,
      clientName: row.clientName,
      lines: [],
    };

    if (row.item !== null && row.position !== null) {
      current.lines.push({
        itemId: row.item.id,
        orderItemId: row.item.orderItemId,
        lotId: row.item.lotId,
        position: row.position,
        brand: row.brand,
        article: row.article,
        name: row.name,
        qty: row.item.qty,
        purchasePriceKopecks: row.lotPrice === null ? null : String(row.lotPrice),
        purchaseTotalKopecks: row.lotPrice === null ? null : String(row.item.qty * row.lotPrice),
      });
    }
    issueDocs.set(row.issue.id, current);
  }

  for (const document of issueDocs.values()) {
    const payload = {
      id: document.id,
      documentType: 'issue',
      status: 'issued',
      documentNumber: String(document.number),
      documentDate: toIso(document.createdAt),
      orderNumber: document.orderNumber,
      counterparty: { type: 'customer', name: document.clientName, id: document.clientId },
      documentaryStatus: 'unknown',
      attachments: [],
      lines: document.lines,
    };
    events.push(
      event({
        id: `warehouse:issue:${document.id}`,
        kind: 'warehouse.issue',
        occurredAt: toIso(document.createdAt),
        accountingAction: 'requires_target_mapping',
        payload,
      }),
    );
  }

  const returnRows = await db
    .select({
      returnRow: returns,
      orderNumber: orders.number,
      clientId: orders.clientId,
      clientName: orders.clientName,
      item: returnItems,
      position: orderItems.position,
      brand: orderItems.brand,
      article: orderItems.article,
      name: orderItems.name,
    })
    .from(returns)
    .innerJoin(orders, eq(orders.id, returns.orderId))
    .leftJoin(returnItems, eq(returnItems.returnId, returns.id))
    .leftJoin(orderItems, eq(orderItems.id, returnItems.orderItemId))
    .where(
      and(
        eq(returns.companyId, companyId),
        gte(returns.createdAt, start),
        lt(returns.createdAt, endExclusive),
      ),
    )
    .orderBy(asc(returns.createdAt), asc(returns.id));

  const returnDocs = new Map<
    string,
    {
      id: string;
      kind: string;
      number: number;
      status: string;
      reason: string;
      amountKopecks: number | null;
      supplierId: string | null;
      createdAt: Date;
      orderNumber: number;
      clientId: string | null;
      clientName: string;
      lines: Record<string, unknown>[];
    }
  >();

  for (const row of returnRows) {
    const current = returnDocs.get(row.returnRow.id) ?? {
      id: row.returnRow.id,
      kind: row.returnRow.kind,
      number: row.returnRow.number,
      status: row.returnRow.status,
      reason: row.returnRow.reason,
      amountKopecks: row.returnRow.amountKopecks,
      supplierId: row.returnRow.supplierId,
      createdAt: row.returnRow.createdAt,
      orderNumber: row.orderNumber,
      clientId: row.clientId,
      clientName: row.clientName,
      lines: [],
    };

    if (row.item !== null && row.position !== null) {
      current.lines.push({
        itemId: row.item.id,
        orderItemId: row.item.orderItemId,
        lotId: row.item.lotId,
        position: row.position,
        brand: row.brand,
        article: row.article,
        name: row.name,
        qty: row.item.qty,
        purchasePriceKopecks:
          row.item.purchasePriceKopecks === null ? null : String(row.item.purchasePriceKopecks),
        purchaseTotalKopecks:
          row.item.purchasePriceKopecks === null
            ? null
            : String(row.item.qty * row.item.purchasePriceKopecks),
      });
    }
    returnDocs.set(row.returnRow.id, current);
  }

  for (const document of returnDocs.values()) {
    const isCustomer = document.kind === 'customer';
    const payload = {
      id: document.id,
      documentType: 'return',
      returnKind: isCustomer ? 'customer_return' : 'supplier_return',
      status: document.status,
      documentNumber: String(document.number),
      documentDate: toIso(document.createdAt),
      reason: document.reason,
      amountKopecks: document.amountKopecks === null ? null : String(document.amountKopecks),
      orderNumber: document.orderNumber,
      counterparty: isCustomer
        ? { type: 'customer', name: document.clientName, id: document.clientId }
        : { type: 'supplier', supplierId: document.supplierId, name: null, id: null },
      documentaryStatus: 'unknown',
      attachments: [],
      lines: document.lines,
    };
    events.push(
      event({
        id: `warehouse:return:${document.id}`,
        kind: isCustomer ? 'warehouse.customer_return' : 'warehouse.supplier_return',
        occurredAt: toIso(document.createdAt),
        accountingAction: 'requires_target_mapping',
        payload,
      }),
    );
  }

  const movementRows = await db
    .select()
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.companyId, companyId),
        inArray(stockMovements.kind, [
          'receipt_in',
          'issue_out',
          'return_in',
          'supplier_return_out',
        ]),
        gte(stockMovements.createdAt, start),
        lt(stockMovements.createdAt, endExclusive),
      ),
    )
    .orderBy(asc(stockMovements.createdAt), asc(stockMovements.id));

  for (const movement of movementRows) {
    const payload = {
      id: movement.id,
      kind: movement.kind,
      qty: movement.qty,
      warehouseCode: movement.warehouseCode,
      lotId: movement.lotId,
      orderId: movement.orderId,
      orderItemId: movement.orderItemId,
      reason: movement.reason,
      occurredAt: toIso(movement.createdAt),
    };
    events.push(
      event({
        id: `warehouse:stock:${movement.id}`,
        kind: 'warehouse.stock_movement',
        occurredAt: toIso(movement.createdAt),
        accountingAction: 'requires_target_mapping',
        payload,
      }),
    );
  }

  const paymentRows = await db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.companyId, companyId),
        eq(payments.status, 'succeeded'),
        gte(payments.createdAt, start),
        lt(payments.createdAt, endExclusive),
      ),
    )
    .orderBy(asc(payments.createdAt), asc(payments.id));

  for (const payment of paymentRows) {
    const occurredAt = payment.paidAt ?? payment.createdAt;
    const payload = {
      id: payment.id,
      method: payment.method,
      methodGroup: payment.method === 'cash' ? 'cash' : 'bank',
      amountKopecks: String(payment.amountKopecks),
      orderId: payment.orderId,
      status: payment.status,
      occurredAt: toIso(occurredAt),
    };
    events.push(
      event({
        id: `money:payment:${payment.id}`,
        kind: 'money.payment',
        occurredAt: toIso(occurredAt),
        accountingAction: moneyAction(payment.method, params.draft),
        payload,
      }),
    );
  }

  const refundRows = await db
    .select()
    .from(refunds)
    .where(
      and(
        eq(refunds.companyId, companyId),
        eq(refunds.status, 'succeeded'),
        gte(refunds.createdAt, start),
        lt(refunds.createdAt, endExclusive),
      ),
    )
    .orderBy(asc(refunds.createdAt), asc(refunds.id));

  for (const refund of refundRows) {
    const payload = {
      id: refund.id,
      method: refund.method,
      methodGroup: refund.method === 'cash' ? 'cash' : 'bank',
      amountKopecks: String(refund.amountKopecks),
      reason: refund.reason,
      orderId: refund.orderId,
      paymentId: refund.paymentId,
      status: refund.status,
      occurredAt: toIso(refund.createdAt),
    };
    events.push(
      event({
        id: `money:refund:${refund.id}`,
        kind: 'money.refund',
        occurredAt: toIso(refund.createdAt),
        accountingAction: moneyAction(refund.method, params.draft),
        payload,
      }),
    );
  }

  const entryRows = await db
    .select({
      entry: financialEntries,
      categoryName: financialCategories.name,
      categoryKind: financialCategories.kind,
    })
    .from(financialEntries)
    .leftJoin(financialCategories, eq(financialCategories.id, financialEntries.categoryId))
    .where(
      and(
        eq(financialEntries.companyId, companyId),
        gte(financialEntries.occurredAt, from),
        lt(financialEntries.occurredAt, addOneDay(to)),
      ),
    )
    .orderBy(asc(financialEntries.occurredAt), asc(financialEntries.id));

  for (const row of entryRows) {
    const entry = row.entry;
    const payload = {
      id: entry.id,
      kind: entry.kind,
      account: entry.account,
      amountKopecks: String(entry.amountKopecks),
      category:
        entry.categoryId === null
          ? null
          : { id: entry.categoryId, name: row.categoryName, kind: row.categoryKind },
      occurredAt: entry.occurredAt,
      source: entry.source,
      orderId: entry.orderId,
      paymentId: entry.paymentId,
      refundId: entry.refundId,
      reversalOfId: entry.reversalOfId,
      comment: entry.comment,
    };
    events.push(
      event({
        id: `finance:entry:${entry.id}`,
        kind: 'finance.entry',
        occurredAt: toDateOnlyIso(entry.occurredAt),
        accountingAction: 'match_existing_or_resolve_source',
        payload,
      }),
    );
  }

  const fiscalRows = await db
    .select()
    .from(fiscalReceipts)
    .where(
      and(
        eq(fiscalReceipts.companyId, companyId),
        gte(fiscalReceipts.createdAt, start),
        lt(fiscalReceipts.createdAt, endExclusive),
      ),
    )
    .orderBy(asc(fiscalReceipts.createdAt), asc(fiscalReceipts.id));

  const fiscalEvidence: AccountingFiscalEvidence[] = fiscalRows.map((receipt) => ({
    id: receipt.id,
    kind: receipt.kind,
    purpose: receipt.purpose,
    totalKopecks: String(receipt.amountKopecks),
    state: receipt.status,
    fiscalDocNo: receipt.fiscalDocNo,
    provider: receipt.provider,
    paymentId: receipt.paymentId,
    refundId: receipt.refundId,
    createdAt: toIso(receipt.createdAt),
  }));

  const countsByKind: Record<string, number> = {};
  for (const item of events) countsByKind[item.kind] = (countsByKind[item.kind] ?? 0) + 1;
  assertAccountingSizeLimits(countsByKind, 0, events.length);

  const warnings: string[] = [...BASE_LIMITATIONS];

  if (company === null || !company.inn || !company.fullName) {
    warnings.push('Не заполнены ИНН или юридическое наименование своей организации. Требуется проверить реквизиты перед загрузкой в 1С.');
  }
  if (params.draft.bankSource === 'unselected' || params.draft.cashSource === 'unselected') {
    warnings.push('Не выбран основной источник банковских или кассовых операций. Требуется сопоставление перед загрузкой в 1С.');
  }
  if (receiptDocs.size > 0) {
    warnings.push('Поступления не содержат подтверждённого оригинала поставщика (documentaryStatus=unknown). Комплект первички требует проверки.');
  }
  if (events.length === 0) {
    warnings.push('В выбранном периоде нет фактов для обмена. Пустой пакет допустим, но требует проверки периода и настроек.');
  }

  return {
    events: sortEvents(events),
    fiscalEvidence,
    warnings,
    organization:
      company === null
        ? null
        : {
            id: company.id,
            name: company.name,
            legalForm: company.legalForm,
            fullName: company.fullName,
            inn: company.inn,
            kpp: company.kpp,
            ogrn: company.ogrn,
            ogrnip: company.ogrnip,
            legalAddress: company.legalAddress,
          },
    countsByKind,
  };
}

function addOneDay(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);

  return date.toISOString().slice(0, 10);
}

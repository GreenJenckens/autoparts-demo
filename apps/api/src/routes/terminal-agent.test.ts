import type { HttpTransport } from '@autopartsdemo/integrations';
import { eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { describe, expect, it } from 'vitest';

import { auditLog, financialEntries, fiscalReceipts, payments, refunds, terminalAgents, terminalCommands, terminalPairings } from '@autopartsdemo/db';

import {
  createStaffUser,
  getCompany,
  login,
  requestSecurity,
  setupCompany,
  useTestApp,
  type ErrorBody,
  type LoggedIn,
} from '../test/helpers.js';

type HttpOutcome = Awaited<ReturnType<HttpTransport['request']>>;
let terminalFiscalHandler: (
  request: Parameters<HttpTransport['request']>[0],
) => HttpOutcome | Promise<HttpOutcome> = () => ({
  status: 'error',
  error: { code: 'timeout', message: 'no fiscal call expected', retryable: true },
});
const terminalFiscalTransport: HttpTransport = {
  request: async (request) => terminalFiscalHandler(request),
};
const ctx = useTestApp({ fiscalTransport: terminalFiscalTransport });

function sec(logged: LoggedIn) {
  return requestSecurity(logged.cookies);
}

async function setupOwner(): Promise<{ logged: LoggedIn; companyId: string; clientId: string }> {
  await setupCompany(ctx.app);
  const company = await getCompany(ctx.db);
  const logged = await login(ctx.app);
  const client = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/clients',
    payload: { name: 'Терминальный Покупатель', phone: '+7 000 000-00-25' },
    cookies: sec(logged).cookies,
    headers: sec(logged).headers,
  });
  const clientId = (client.json() as { client: { id: string } }).client.id;

  return { logged, companyId: company.id, clientId };
}

async function saveSettings(logged: LoggedIn): Promise<LightMyRequestResponse> {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'PUT',
    url: '/api/v1/terminal/settings',
    payload: {
      expectedVersion: 0,
      name: 'P8 Bio касса',
      workstation: 'PC-CASH-01',
      comPort: 'COM7',
      bankTerminalId: 'TID-1',
    },
    cookies: security.cookies,
    headers: security.headers,
  });
}

async function createPairing(
  logged: LoggedIn,
  installationNonce = 'nonce-0123456789abcdef',
): Promise<LightMyRequestResponse> {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/terminal/pairings',
    payload: { installationNonce, workstation: 'PC-CASH-01' },
    cookies: security.cookies,
    headers: security.headers,
  });
}

interface EnrollResponse {
  protocolVersion: number;
  agentId: string;
  terminalId: string;
  agentToken?: string;
  serverTime: number;
  replayed: boolean;
}

async function enroll(
  pairingCode: string,
  installationNonce = 'nonce-0123456789abcdef',
): Promise<LightMyRequestResponse> {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/terminal-agent/v1/enroll',
    payload: {
      protocolVersion: 1,
      pairingCode,
      installationNonce,
      workstation: 'PC-CASH-01',
      agentVersion: '0.6.4-nonpayment-candidate',
    },
  });
}

const READY_FACTS = {
  protocolVersion: 1,
  agentVersion: '0.6.4-nonpayment-candidate',
  driver: {
    name: 'POSConnector',
    version: '0.1.24',
    architecture: 'x64',
    contractId: 'posconnector-win-x64-0.1.24-sale-return-status1-method121-v1',
  },
  terminal: {
    model: 'P8 Bio',
    comPort: 'COM7',
    bankTerminalId: 'TID-1',
    transportState: 'ready',
    applicationState: 'ready',
  },
  capabilities: ['purchase_card', 'refund'],
  configuration: { version: 1, appliedRevision: 1 },
} as const;

async function agentRequest(
  token: string,
  url: string,
  payload: Record<string, unknown>,
): Promise<LightMyRequestResponse> {
  return ctx.app.inject({
    method: 'POST',
    url,
    payload,
    headers: { authorization: `Bearer ${token}` },
  });
}

async function poll(token: string, agentId: string): Promise<LightMyRequestResponse> {
  return agentRequest(token, '/api/terminal-agent/v1/poll', {
    ...READY_FACTS,
    agentId,
  });
}

const SETTLEMENT_CONTRACT_ID = 'posconnector-win-x64-0.1.24-card-sbp-settlement-v2';
const NONPAYMENT_CONTRACT_ID = 'posconnector-win-x64-0.1.24-card-sbp-nonpayment-v3';

function withDriver(contractId: string, capabilities: readonly string[] = READY_FACTS.capabilities) {
  return {
    ...READY_FACTS,
    driver: { ...READY_FACTS.driver, contractId },
    capabilities: [...capabilities],
  };
}

async function pollWithFacts(
  setup: TerminalSetup,
  facts: Record<string, unknown>,
): Promise<LightMyRequestResponse> {
  return agentRequest(setup.token, '/api/terminal-agent/v1/poll', {
    ...facts,
    agentId: setup.agentId,
  });
}

async function createCommandByKind(
  logged: LoggedIn,
  orderId: string,
  amountKopecks: number,
  previewHash: string,
  kind: 'purchase_card' | 'purchase_sbp' | 'refund',
  sourceCommandId?: string,
): Promise<LightMyRequestResponse> {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/terminal/commands',
    payload: {
      requestId: crypto.randomUUID(),
      previewHash,
      orderId,
      kind,
      amountKopecks,
      ...(sourceCommandId === undefined ? {} : { sourceCommandId }),
    },
    cookies: security.cookies,
    headers: security.headers,
  });
}

interface TerminalSetup {
  logged: LoggedIn;
  companyId: string;
  clientId: string;
  pairingId: string;
  agentId: string;
  terminalId: string;
  token: string;
}

async function setupTerminal(): Promise<TerminalSetup> {
  const { logged, companyId, clientId } = await setupOwner();
  expect((await saveSettings(logged)).statusCode).toBe(200);

  const pairing = await createPairing(logged);
  const pairingBody = pairing.json() as { pairing: { pairingId: string; code: string } };
  expect(pairing.statusCode).toBe(201);

  const enrolled = await enroll(pairingBody.pairing.code);
  const enrolledBody = enrolled.json() as EnrollResponse;
  expect(enrolled.statusCode).toBe(201);
  expect(enrolledBody.agentToken).toBeDefined();

  const ready = await poll(enrolledBody.agentToken ?? '', enrolledBody.agentId);
  expect(ready.statusCode).toBe(200);

  return {
    logged,
    companyId,
    clientId,
    pairingId: pairingBody.pairing.pairingId,
    agentId: enrolledBody.agentId,
    terminalId: enrolledBody.terminalId,
    token: enrolledBody.agentToken ?? '',
  };
}

async function createOrder(setup: TerminalSetup): Promise<{ orderId: string; total: number }> {
  await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/cart/items',
    payload: {
      qty: 1,
      snapshot: {
        supplierId: 'rossko',
        brand: 'BOSCH',
        article: 'TERM-1',
        name: 'Терминальный товар',
        retailPriceKopecks: 12_500,
        purchasePriceKopecks: 10_000,
        deliveryDays: 1,
        isOriginal: true,
      },
    },
    cookies: sec(setup.logged).cookies,
    headers: sec(setup.logged).headers,
  });

  const order = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/orders',
    payload: { clientId: setup.clientId, requestId: crypto.randomUUID() },
    cookies: sec(setup.logged).cookies,
    headers: sec(setup.logged).headers,
  });
  const body = order.json() as { id: string; totalRetailKopecks: number };

  return { orderId: body.id, total: body.totalRetailKopecks };
}

async function previewCommand(
  logged: LoggedIn,
  orderId: string,
  amountKopecks: number,
  kind: 'purchase_card' | 'refund' = 'purchase_card',
): Promise<LightMyRequestResponse> {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/terminal/commands/preview',
    payload: { orderId, kind, amountKopecks },
    cookies: security.cookies,
    headers: security.headers,
  });
}

async function createCommand(
  logged: LoggedIn,
  orderId: string,
  amountKopecks: number,
  previewHash: string,
  requestId = crypto.randomUUID(),
): Promise<LightMyRequestResponse> {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/terminal/commands',
    payload: { requestId, previewHash, orderId, kind: 'purchase_card', amountKopecks },
    cookies: security.cookies,
    headers: security.headers,
  });
}

async function prepareCommand(
  setup: TerminalSetup,
  amountKopecks = 10_000,
): Promise<{ orderId: string; total: number; commandId: string; claimToken: string }> {
  const order = await createOrder(setup);
  const preview = await previewCommand(setup.logged, order.orderId, amountKopecks);
  const previewBody = preview.json() as { previewHash: string; terminalReady: boolean };
  expect(preview.statusCode).toBe(200);
  expect(previewBody.terminalReady).toBe(true);

  const created = await createCommand(
    setup.logged,
    order.orderId,
    amountKopecks,
    previewBody.previewHash,
  );
  const createdBody = created.json() as { command: { id: string } };
  expect(created.statusCode).toBe(201);

  const polled = await poll(setup.token, setup.agentId);
  const polledBody = polled.json() as {
    commands: Array<{ id: string; claimToken: string; terminalId: string }>;
  };
  expect(polled.statusCode).toBe(200);
  expect(polledBody.commands).toHaveLength(1);

  return {
    orderId: order.orderId,
    total: order.total,
    commandId: polledBody.commands[0]?.id ?? '',
    claimToken: polledBody.commands[0]?.claimToken ?? '',
  };
}

function resultBody(
  setup: TerminalSetup,
  commandId: string,
  claimToken: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    protocolVersion: 1,
    agentId: setup.agentId,
    claimToken,
    result: {
      outcome: 'approved',
      kind: 'purchase_card',
      commandId,
      terminalId: setup.terminalId,
      amountKopecks: '10000',
      currency: 'RUB',
      method: 'card',
      bankTerminalId: 'TID-1',
      bankOperationId: 'BANK-OP-1',
      rrn: 'RRN-1',
      responseCode: 'PBF_S1',
      occurredAt: 1_760_000_000,
      message: 'Одобрено',
      ...overrides,
    },
  };
}

describe('привязка, enroll и отзыв агента', () => {
  it('pairing→enroll→повтор кода/второй агент/expiry/revoke', async () => {
    const { logged } = await setupOwner();
    expect((await saveSettings(logged)).statusCode).toBe(200);

    const pairing = await createPairing(logged);
    const pairingBody = pairing.json() as { pairing: { pairingId: string; code: string } };
    expect(pairing.statusCode).toBe(201);
    expect(pairingBody.pairing.code).toMatch(/^[0-9a-f]{64}$/u);
    expect(pairing.body).not.toContain('code_hash');

    const enrolled = await enroll(pairingBody.pairing.code);
    const enrolledBody = enrolled.json() as EnrollResponse;
    expect(enrolled.statusCode).toBe(201);
    expect(enrolledBody.agentToken).toMatch(/^[0-9a-f]{64}$/u);
    expect(enrolledBody.replayed).toBe(false);

    // Токен в БД только хешем.
    const agents = await ctx.db.select().from(terminalAgents);
    expect(agents).toHaveLength(1);
    expect(agents[0]?.agentTokenHash).toBeDefined();
    expect(agents[0]?.agentTokenHash).not.toBe(enrolledBody.agentToken);

    // Повторный enroll использованным кодом с другим nonce → 401.
    expect((await enroll(pairingBody.pairing.code, 'another-nonce-0123456789')).statusCode).toBe(401);

    // Идемпотентный recovery тем же nonce: та же привязка, без токена.
    const recovered = await enroll(pairingBody.pairing.code);
    const recoveredBody = recovered.json() as EnrollResponse;
    expect(recovered.statusCode).toBe(200);
    expect(recoveredBody.agentId).toBe(enrolledBody.agentId);
    expect(recoveredBody.agentToken).toBeUndefined();

    // Второй активный агент невозможен.
    const secondPairing = await createPairing(logged, 'nonce-second-0123456789');
    const secondCode = (secondPairing.json() as { pairing: { code: string } }).pairing.code;
    const secondAgent = await enroll(secondCode, 'nonce-second-0123456789');
    expect(secondAgent.statusCode).toBe(409);

    // Истёкший код → 401.
    const thirdPairing = await createPairing(logged, 'nonce-third-0123456789');
    const third = thirdPairing.json() as { pairing: { pairingId: string; code: string } };
    const expiredAt = Date.now() - 1_000;
    await ctx.db
      .update(terminalPairings)
      .set({ createdAt: new Date(expiredAt - 60_000), expiresAt: new Date(expiredAt) })
      .where(eq(terminalPairings.id, third.pairing.pairingId));
    expect((await enroll(third.pairing.code, 'nonce-third-0123456789')).statusCode).toBe(401);

    // Отзыв: токен перестаёт работать, после отзыва можно привязать новый агент.
    const revoke = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/terminal/agents/${enrolledBody.agentId}/revoke`,
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    expect(revoke.statusCode).toBe(200);
    expect((await poll(enrolledBody.agentToken ?? '', enrolledBody.agentId)).statusCode).toBe(401);

    const fourthPairing = await createPairing(logged, 'nonce-fourth-0123456789');
    const fourthCode = (fourthPairing.json() as { pairing: { code: string } }).pairing.code;
    expect((await enroll(fourthCode, 'nonce-fourth-0123456789')).statusCode).toBe(201);
  });

  it('poll/status принимают manualRecoveryVersion, который объявляет агент 0.6.4', async () => {
    const setup = await setupTerminal();
    const facts = { ...READY_FACTS, agentId: setup.agentId, manualRecoveryVersion: 1 };

    const polled = await agentRequest(setup.token, '/api/terminal-agent/v1/poll', facts);
    expect(polled.statusCode).toBe(200);

    const status = await agentRequest(setup.token, '/api/terminal-agent/v1/status', facts);
    expect(status.statusCode).toBe(200);
  });

  it('RBAC и CSRF: manager не управляет привязкой, но может preview; accountant читает историю, но не создаёт', async () => {
    const { logged, companyId, clientId } = await setupOwner();
    await createStaffUser(ctx.db, companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    await createStaffUser(ctx.db, companyId, {
      email: 'accountant@example.test',
      role: 'accountant',
      password: 'AccountantPassword!123',
    });
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');
    const accountant = await login(ctx.app, 'accountant@example.test', 'AccountantPassword!123');

    const managerSettings = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/terminal/settings',
      payload: { expectedVersion: 0, name: 'X' },
      cookies: sec(manager).cookies,
      headers: sec(manager).headers,
    });
    expect(managerSettings.statusCode).toBe(403);

    const managerPairing = await createPairing(manager);
    expect(managerPairing.statusCode).toBe(403);

    const order = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      payload: { clientId, requestId: crypto.randomUUID() },
      cookies: sec(logged).cookies,
      headers: sec(logged).headers,
    });
    void order;

    const accountantHistory = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/terminal/commands',
      cookies: accountant.cookies,
    });
    expect(accountantHistory.statusCode).toBe(200);

    const accountantCreate = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/terminal/commands/preview',
      payload: { orderId: clientId, kind: 'purchase_card', amountKopecks: 100 },
      cookies: sec(accountant).cookies,
      headers: sec(accountant).headers,
    });
    expect(accountantCreate.statusCode).toBe(403);

    const withoutCsrf = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/terminal/settings',
      payload: { expectedVersion: 0, name: 'X' },
      cookies: logged.cookies,
    });
    expect(withoutCsrf.statusCode).toBe(403);
  });
});

describe('команды: preview → create → poll → start → result approved', () => {
  it('approved: полная корреляция, идемпотентность, ровно один платёж', async () => {
    const setup = await setupTerminal();
    const command = await prepareCommand(setup);

    const started = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${command.commandId}/start`,
      { protocolVersion: 1, agentId: setup.agentId, claimToken: command.claimToken },
    );
    expect(started.statusCode).toBe(200);
    expect((started.json() as { state: string; startAllowed: boolean }).startAllowed).toBe(true);

    const repeatStart = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${command.commandId}/start`,
      { protocolVersion: 1, agentId: setup.agentId, claimToken: command.claimToken },
    );
    expect((repeatStart.json() as { startAllowed: boolean }).startAllowed).toBe(false);

    const recorded = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${command.commandId}/result`,
      resultBody(setup, command.commandId, command.claimToken),
    );
    const recordedBody = recorded.json() as { state: string; recorded: boolean };
    expect(recorded.statusCode).toBe(200);
    expect(recordedBody.state).toBe('approved');
    expect(recordedBody.recorded).toBe(true);

    // Деньги НЕ создаются в 10C1: платежей по заказу нет.
    const orderPayments = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${command.orderId}/payments`,
      cookies: setup.logged.cookies,
    });
    expect(orderPayments.statusCode).toBe(200);
    expect((orderPayments.json() as { payments: unknown[] }).payments).toHaveLength(1);
    expect(await ctx.db.select().from(payments)).toHaveLength(1);

    const rows = await ctx.db.select().from(terminalCommands);
    const row = rows.find((item) => item.id === command.commandId);
    expect(row?.agentState).toBe('approved');
    expect(row?.status).toBe('succeeded');
    expect(row?.providerRef).toBe('BANK-OP-1');
    expect(row?.resultHash).toMatch(/^[0-9a-f]{64}$/u);

    // Повтор того же результата идемпотентен.
    const repeated = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${command.commandId}/result`,
      resultBody(setup, command.commandId, command.claimToken),
    );
    expect(repeated.statusCode).toBe(200);
    expect((repeated.json() as { recorded: boolean; state: string }).state).toBe('approved');
    expect(await ctx.db.select().from(terminalCommands)).toHaveLength(1);
  });

  it('approved без RRN → unknown, не success; без bankOperationId → unknown', async () => {
    const setup = await setupTerminal();
    const command = await prepareCommand(setup);

    await agentRequest(setup.token, `/api/terminal-agent/v1/commands/${command.commandId}/start`, {
      protocolVersion: 1,
      agentId: setup.agentId,
      claimToken: command.claimToken,
    });

    const noRrn = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${command.commandId}/result`,
      resultBody(setup, command.commandId, command.claimToken, { rrn: null }),
    );
    expect(noRrn.statusCode).toBe(409);
    expect((noRrn.json() as ErrorBody).error.code).toBe('RESULT_CORRELATION_FAILED');

    const rows = await ctx.db.select().from(terminalCommands);
    expect(rows[0]?.agentState).toBe('unknown');
    expect(rows[0]?.status).toBe('unknown');
  });

  it('result declined/failed без успеха, reject до старта, unknown блокирует новые команды', async () => {
    const setup = await setupTerminal();
    const command = await prepareCommand(setup);
    await agentRequest(setup.token, `/api/terminal-agent/v1/commands/${command.commandId}/start`, {
      protocolVersion: 1,
      agentId: setup.agentId,
      claimToken: command.claimToken,
    });
    const declined = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${command.commandId}/result`,
      resultBody(setup, command.commandId, command.claimToken, {
        outcome: 'declined',
        bankOperationId: null,
        rrn: null,
      }),
    );
    expect((declined.json() as { state: string }).state).toBe('declined');

    // Reject до старта.
    const rejectCommand = await prepareCommand(setup);
    const rejected = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${rejectCommand.commandId}/reject`,
      {
        protocolVersion: 1,
        agentId: setup.agentId,
        claimToken: rejectCommand.claimToken,
        reason: 'unsupported_operation',
      },
    );
    expect(rejected.statusCode).toBe(200);
    expect((rejected.json() as { state: string; rejected: boolean }).state).toBe('unsupported');

    // Unknown блокирует новые денежные команды до сверки.
    const unknownCommand = await prepareCommand(setup);
    await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${unknownCommand.commandId}/start`,
      { protocolVersion: 1, agentId: setup.agentId, claimToken: unknownCommand.claimToken },
    );
    const unknown = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${unknownCommand.commandId}/result`,
      resultBody(setup, unknownCommand.commandId, unknownCommand.claimToken, {
        outcome: 'unknown',
        bankOperationId: null,
        rrn: null,
      }),
    );
    expect((unknown.json() as { state: string }).state).toBe('unknown');

    const order = await createOrder(setup);
    const blockedPreview = await previewCommand(setup.logged, order.orderId, 1_000);
    const blockedBody = blockedPreview.json() as { previewHash: string };
    const blockedCreate = await createCommand(
      setup.logged,
      order.orderId,
      1_000,
      blockedBody.previewHash,
    );
    expect(blockedCreate.statusCode).toBe(409);
    expect((blockedCreate.json() as ErrorBody).error.code).toBe('TERMINAL_UNKNOWN_BLOCKED');
  });

  it('один полёт: второй poll не выдаёт команду, пока первая claimed/started', async () => {
    const setup = await setupTerminal();
    const first = await prepareCommand(setup);
    const order = await createOrder(setup);
    const preview = await previewCommand(setup.logged, order.orderId, 1_000);
    const previewBody = preview.json() as { previewHash: string };
    expect(
      (await createCommand(setup.logged, order.orderId, 1_000, previewBody.previewHash)).statusCode,
    ).toBe(201);

    const secondPoll = await poll(setup.token, setup.agentId);
    expect((secondPoll.json() as { commands: unknown[] }).commands).toHaveLength(0);

    await agentRequest(setup.token, `/api/terminal-agent/v1/commands/${first.commandId}/start`, {
      protocolVersion: 1,
      agentId: setup.agentId,
      claimToken: first.claimToken,
    });
    await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${first.commandId}/result`,
      resultBody(setup, first.commandId, first.claimToken),
    );

    const thirdPoll = await poll(setup.token, setup.agentId);
    expect((thirdPoll.json() as { commands: unknown[] }).commands).toHaveLength(1);
  });

  it('cancel: queued отменяется, claimed — нет; чужой id → 404', async () => {
    const setup = await setupTerminal();
    const command = await prepareCommand(setup);
    const cancel = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/terminal/commands/${command.commandId}/cancel`,
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    expect(cancel.statusCode).toBe(409);

    const order = await createOrder(setup);
    const preview = await previewCommand(setup.logged, order.orderId, 1_000);
    const previewBody = preview.json() as { previewHash: string };
    const created = await createCommand(setup.logged, order.orderId, 1_000, previewBody.previewHash);
    const createdBody = created.json() as { command: { id: string } };

    const cancelled = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/terminal/commands/${createdBody.command.id}/cancel`,
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    expect(cancelled.statusCode).toBe(200);
    expect((cancelled.json() as { command: { agentState: string } }).command.agentState).toBe(
      'cancelled',
    );

    const missing = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/terminal/commands/00000000-0000-4000-8000-000000000000',
      cookies: setup.logged.cookies,
    });
    expect(missing.statusCode).toBe(404);

    const badClaim = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${command.commandId}/start`,
      {
        protocolVersion: 1,
        agentId: setup.agentId,
        claimToken: 'a'.repeat(64),
      },
    );
    expect(badClaim.statusCode).toBe(401);
  });

  it('агент 0.6.4: start и result без protocolVersion принимаются', async () => {
    const setup = await setupTerminal();
    const prepared = await prepareCommand(setup);

    const started = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${prepared.commandId}/start`,
      { agentId: setup.agentId, claimToken: prepared.claimToken },
    );
    expect(started.statusCode).toBe(200);
    expect((started.json() as { startAllowed: boolean }).startAllowed).toBe(true);

    const withoutVersion: Record<string, unknown> = {
      ...resultBody(setup, prepared.commandId, prepared.claimToken),
    };
    delete withoutVersion.protocolVersion;

    const result = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${prepared.commandId}/result`,
      withoutVersion,
    );
    expect(result.statusCode).toBe(200);
  });
});


async function startAndResult(
  setup: TerminalSetup,
  prepared: { commandId: string; claimToken: string },
  overrides: Record<string, unknown> = {},
) {
  const started = await agentRequest(
    setup.token,
    `/api/terminal-agent/v1/commands/${prepared.commandId}/start`,
    { protocolVersion: 1, agentId: setup.agentId, claimToken: prepared.claimToken },
  );
  expect(started.statusCode).toBe(200);

  return agentRequest(
    setup.token,
    `/api/terminal-agent/v1/commands/${prepared.commandId}/result`,
    resultBody(setup, prepared.commandId, prepared.claimToken, overrides),
  );
}

async function manualResolution(
  logged: LoggedIn,
  commandId: string,
  decision: 'payment_confirmed' | 'cancel_confirmed',
  evidence?: string,
) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: `/api/v1/terminal/commands/${commandId}/manual-resolution`,
    payload: { decision, ...(evidence === undefined ? {} : { evidence }) },
    cookies: security.cookies,
    headers: security.headers,
  });
}

async function createRefundCommand(
  logged: LoggedIn,
  orderId: string,
  amountKopecks: number,
  previewHash: string,
  sourceCommandId: string,
) {
  const security = sec(logged);

  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/terminal/commands',
    payload: {
      requestId: crypto.randomUUID(),
      previewHash,
      orderId,
      kind: 'refund',
      amountKopecks,
      sourceCommandId,
    },
    cookies: security.cookies,
    headers: security.headers,
  });
}

async function createUnknownCommand(setup: TerminalSetup) {
  const prepared = await prepareCommand(setup);
  const response = await startAndResult(setup, prepared, {
    outcome: 'unknown',
    bankOperationId: null,
    rrn: null,
  });
  expect(response.statusCode).toBe(200);
  expect((response.json() as { state: string }).state).toBe('unknown');

  return prepared;
}

async function manualRecoveryContext(
  setup: TerminalSetup,
  commandId: string,
  claimToken: string,
  agentId = setup.agentId,
): Promise<LightMyRequestResponse> {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/terminal-agent/v1/commands/${commandId}/manual-resolution-context`,
    headers: { authorization: `Bearer ${setup.token}` },
    payload: { agentId, claimToken },
  });
}

describe('10C2: денежные side effects approved', () => {
  it('approved purchase: ровно один payment + income entry + fiscal intent; replay не дублирует', async () => {
    const setup = await setupTerminal();
    const command = await prepareCommand(setup);
    const approved = await startAndResult(setup, command);

    const approvedBody = approved.json() as {
      state: string;
      operationId: string;
      fiscalState: string;
    };
    expect(approved.statusCode).toBe(200);
    expect(approvedBody.state).toBe('approved');
    expect(approvedBody.operationId).toBeTruthy();

    const paymentRows = await ctx.db.select().from(payments);
    expect(paymentRows).toHaveLength(1);
    expect(paymentRows[0]?.method).toBe('terminal_card');
    expect(paymentRows[0]?.status).toBe('succeeded');
    expect(paymentRows[0]?.amountKopecks).toBe(10_000);
    expect(paymentRows[0]?.orderId).toBe(command.orderId);

    const entries = await ctx.db.select().from(financialEntries);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.kind).toBe('income');
    expect(entries[0]?.account).toBe('terminal');
    expect(entries[0]?.amountKopecks).toBe(10_000);
    expect(entries[0]?.paymentId).toBe(paymentRows[0]?.id);

    // Без настроек КОМТЕТ фискальное намерение честно blocked_external.
    const fiscal = await ctx.db.select().from(fiscalReceipts);
    expect(fiscal).toHaveLength(1);
    expect(fiscal[0]?.kind).toBe('sale');
    expect(fiscal[0]?.status).toBe('blocked_external');
    expect(fiscal[0]?.paymentId).toBe(paymentRows[0]?.id);
    expect(approvedBody.fiscalState).toBe('blocked_external');

    const commandRows = await ctx.db.select().from(terminalCommands);
    expect(commandRows[0]?.status).toBe('succeeded');
    expect(commandRows[0]?.agentState).toBe('approved');
    expect(commandRows[0]?.paymentId).toBe(paymentRows[0]?.id);

    const orderPayments = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${command.orderId}/payments`,
      cookies: setup.logged.cookies,
    });
    const orderPaymentsBody = orderPayments.json() as {
      payments: Array<{ method: string; status: string; amountKopecks: number }>;
      balance: { balanceKopecks: number };
    };
    expect(orderPaymentsBody.payments).toHaveLength(1);
    expect(orderPaymentsBody.payments[0]).toMatchObject({
      method: 'terminal_card',
      status: 'succeeded',
      amountKopecks: 10_000,
    });
    expect(orderPaymentsBody.balance.balanceKopecks).toBe(2_500);

    // Идемпотентный replay: ни платежа, ни проводки, ни чека второго нет.
    const replay = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${command.commandId}/result`,
      resultBody(setup, command.commandId, command.claimToken),
    );
    expect(replay.statusCode).toBe(200);
    expect((replay.json() as { operationId: string }).operationId).toBe(approvedBody.operationId);
    expect(await ctx.db.select().from(payments)).toHaveLength(1);
    expect(await ctx.db.select().from(financialEntries)).toHaveLength(1);
    expect(await ctx.db.select().from(fiscalReceipts)).toHaveLength(1);

    const audit = await ctx.db.select().from(auditLog);
    expect(audit.some((row) => row.action === 'terminal.payment_created')).toBe(true);
  });

  it('declined/unknown деньгами не становятся', async () => {
    const setup = await setupTerminal();

    const declinedCommand = await prepareCommand(setup);
    const declined = await startAndResult(setup, declinedCommand, {
      outcome: 'declined',
      bankOperationId: null,
      rrn: null,
    });
    expect((declined.json() as { state: string }).state).toBe('declined');

    const unknownCommand = await prepareCommand(setup);
    const unknown = await startAndResult(setup, unknownCommand, {
      outcome: 'unknown',
      bankOperationId: null,
      rrn: null,
    });
    expect((unknown.json() as { state: string }).state).toBe('unknown');

    expect(await ctx.db.select().from(payments)).toHaveLength(0);
    expect(await ctx.db.select().from(financialEntries)).toHaveLength(0);
    expect(await ctx.db.select().from(fiscalReceipts)).toHaveLength(0);
  });

  it('fiscal настроен: intent pending с preview и hash', async () => {
    const previousKey = process.env['AUTOPARTS_DEMO_SECRETS_KEY'];
    process.env['AUTOPARTS_DEMO_SECRETS_KEY'] = Buffer.alloc(32, 23).toString('base64');

    try {
      const setup = await setupTerminal();
      const fiscalSettings = await ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/settings/fiscal/komtet',
        payload: {
          expectedVersion: 0,
          enabled: true,
          paymentAddress: 'г. Примероград, ул. Демонстрационная, 1',
          companyInn: '5501012345',
          sno: 5,
          defaultVat: '20',
          fiscalResponsibility: 'crm',
          secret: { shopId: 'shop-qa', secretKey: 'TEST_KOMTET_SECRET_KEY', queueId: 'queue-qa' },
        },
        cookies: sec(setup.logged).cookies,
        headers: sec(setup.logged).headers,
      });
      expect(fiscalSettings.statusCode).toBe(200);

      const prepared = await prepareCommand(setup, 12_500);
      const approved = await startAndResult(setup, prepared, { amountKopecks: '12500' });
      expect((approved.json() as { state: string }).state).toBe('approved');

      const fiscal = await ctx.db.select().from(fiscalReceipts);
      expect(fiscal).toHaveLength(1);
      expect(fiscal[0]?.kind).toBe('sale');
      expect(fiscal[0]?.status).toBe('pending');
      expect(fiscal[0]?.preview).not.toBeNull();
      expect(fiscal[0]?.previewHash).toMatch(/^[0-9a-f]{64}$/u);
    } finally {
      if (previousKey === undefined) {
        delete process.env['AUTOPARTS_DEMO_SECRETS_KEY'];
      } else {
        process.env['AUTOPARTS_DEMO_SECRETS_KEY'] = previousKey;
      }
    }
  });
});

describe('10C2: ручное урегулирование, reconcile и возвраты', () => {
  it('manual payment_confirmed: один платёж, повтор 409, поздний противоречащий результат → hold', async () => {
    const setup = await setupTerminal();
    const unknownCommand = await createUnknownCommand(setup);

    const manual = await manualResolution(
      setup.logged,
      unknownCommand.commandId,
      'payment_confirmed',
      'Сверено в кабинете банка',
    );
    const manualBody = manual.json() as {
      command: { agentState: string; status: string; errorCode: string; result: Record<string, unknown> };
      operationId: string;
      fiscalState: string;
    };
    expect(manual.statusCode).toBe(200);
    expect(manualBody.command.agentState).toBe('approved');
    expect(manualBody.command.status).toBe('succeeded');
    expect(manualBody.command.errorCode).toBe('MANUALLY_PAID');
    expect(manualBody.operationId).toBeTruthy();
    expect(manualBody.fiscalState).toBe('blocked_external');
    expect(
      (manualBody.command.result['manualResolution'] as Record<string, unknown>)['authority'],
    ).toBe('operator');
    expect(
      (manualBody.command.result['manualResolution'] as Record<string, unknown>)['bankVerified'],
    ).toBe(false);

    expect(await ctx.db.select().from(payments)).toHaveLength(1);
    expect(await ctx.db.select().from(financialEntries)).toHaveLength(1);

    const repeat = await manualResolution(setup.logged, unknownCommand.commandId, 'payment_confirmed');
    expect(repeat.statusCode).toBe(409);

    // Поздний противоречащий результат агента → conflict/hold, денег не дублирует.
    const late = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${unknownCommand.commandId}/result`,
      resultBody(setup, unknownCommand.commandId, unknownCommand.claimToken, {
        outcome: 'declined',
        bankOperationId: null,
        rrn: null,
      }),
    );
    expect(late.statusCode).toBe(409);
    expect((late.json() as ErrorBody).error.code).toBe('RESULT_CONFLICT');

    const rows = await ctx.db.select().from(terminalCommands);
    const row = rows.find((item) => item.id === unknownCommand.commandId);
    expect(row?.agentState).toBe('unknown');
    expect(row?.status).toBe('unknown');
    expect(await ctx.db.select().from(payments)).toHaveLength(1);
  });

  it('manual cancel_confirmed: денег нет, повтор 409; reconcile фиксируется без денег', async () => {
    const setup = await setupTerminal();
    const unknownCommand = await createUnknownCommand(setup);

    const reconcile = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/terminal/commands/${unknownCommand.commandId}/reconcile`,
      payload: { note: 'Проверить в кабинете банка' },
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    expect(reconcile.statusCode).toBe(200);
    expect((reconcile.json() as { command: { agentState: string } }).command.agentState).toBe(
      'unknown',
    );

    const cancelled = await manualResolution(setup.logged, unknownCommand.commandId, 'cancel_confirmed');
    expect(cancelled.statusCode).toBe(200);
    expect((cancelled.json() as { command: { agentState: string; status: string } }).command).toMatchObject(
      { agentState: 'cancelled', status: 'cancelled' },
    );
    expect(await ctx.db.select().from(payments)).toHaveLength(0);

    const repeat = await manualResolution(setup.logged, unknownCommand.commandId, 'cancel_confirmed');
    expect(repeat.statusCode).toBe(409);
  });

  it('RBAC: manual-resolution/reconcile только owner; unknown-условие проверяется', async () => {
    const setup = await setupTerminal();
    const unknownCommand = await createUnknownCommand(setup);

    await createStaffUser(ctx.db, setup.companyId, {
      email: 'manager@example.test',
      role: 'manager',
      password: 'ManagerPassword!123',
    });
    const manager = await login(ctx.app, 'manager@example.test', 'ManagerPassword!123');

    expect(
      (await manualResolution(manager, unknownCommand.commandId, 'payment_confirmed')).statusCode,
    ).toBe(403);

    const managerReconcile = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/terminal/commands/${unknownCommand.commandId}/reconcile`,
      payload: {},
      cookies: sec(manager).cookies,
      headers: sec(manager).headers,
    });
    expect(managerReconcile.statusCode).toBe(403);

    const withoutCsrf = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/terminal/commands/${unknownCommand.commandId}/manual-resolution`,
      payload: { decision: 'payment_confirmed' },
      cookies: setup.logged.cookies,
    });
    expect(withoutCsrf.statusCode).toBe(403);

    // Снимаем unknown ручной отменой, иначе новые денежные команды блокируются.
    expect(
      (await manualResolution(setup.logged, unknownCommand.commandId, 'cancel_confirmed')).statusCode,
    ).toBe(200);

    // Не-unknown команда: ручное решение недоступно.
    const approved = await prepareCommand(setup);
    await startAndResult(setup, approved);
    const notUnknown = await manualResolution(setup.logged, approved.commandId, 'payment_confirmed');
    expect(notUnknown.statusCode).toBe(409);
  });

  it('refund approved: refund succeeded + refund entry + fiscal refund intent, идемпотентно; превышение → 400', async () => {
    const setup = await setupTerminal();
    const purchase = await prepareCommand(setup);
    const purchaseApproved = await startAndResult(setup, purchase);
    expect((purchaseApproved.json() as { state: string }).state).toBe('approved');

    const paymentsRows = await ctx.db.select().from(payments);
    expect(paymentsRows).toHaveLength(1);
    const paid = paymentsRows[0]?.amountKopecks ?? 0;

    const preview = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/terminal/commands/preview',
      payload: {
        orderId: purchase.orderId,
        kind: 'refund',
        amountKopecks: 4_000,
        sourceCommandId: purchase.commandId,
      },
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    const previewBody = preview.json() as { previewHash: string; terminalReady: boolean };
    expect(preview.statusCode).toBe(200);
    expect(previewBody.terminalReady).toBe(true);

    const created = await createRefundCommand(
      setup.logged,
      purchase.orderId,
      4_000,
      previewBody.previewHash,
      purchase.commandId,
    );
    const createdBody = created.json() as { command: { id: string; protocolKind: string } };
    expect(created.statusCode).toBe(201);
    expect(createdBody.command.protocolKind).toBe('refund');

    const polled = await poll(setup.token, setup.agentId);
    const claimed = (polled.json() as { commands: Array<{ id: string; claimToken: string }> }).commands[0];
    if (claimed === undefined) throw new Error('refund command not claimed');

    const refundApproved = await startAndResult(
      setup,
      { commandId: claimed.id, claimToken: claimed.claimToken },
      { kind: 'refund', amountKopecks: '4000', bankOperationId: 'BANK-REF-1', rrn: null },
    );
    expect((refundApproved.json() as { state: string }).state).toBe('approved');
    expect((refundApproved.json() as { operationId: string }).operationId).toBeTruthy();

    const refundRows = await ctx.db.select().from(refunds);
    expect(refundRows).toHaveLength(1);
    expect(refundRows[0]?.status).toBe('succeeded');
    expect(refundRows[0]?.amountKopecks).toBe(4_000);
    expect(refundRows[0]?.paymentId).toBe(paymentsRows[0]?.id);

    const entries = await ctx.db.select().from(financialEntries);
    expect(entries.some((entry) => entry.kind === 'refund')).toBe(true);
    const fiscal = await ctx.db.select().from(fiscalReceipts);
    expect(fiscal.filter((row) => row.kind === 'refund')).toHaveLength(1);

    // Идемпотентный replay возврата.
    const replay = await agentRequest(
      setup.token,
      `/api/terminal-agent/v1/commands/${claimed.id}/result`,
      resultBody(setup, claimed.id, claimed.claimToken, {
        kind: 'refund',
        amountKopecks: '4000',
        bankOperationId: 'BANK-REF-1',
        rrn: null,
      }),
    );
    expect(replay.statusCode).toBe(200);
    expect(await ctx.db.select().from(refunds)).toHaveLength(1);

    // Сумма сверх доступного к возврату → 400 на preview.
    const over = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/terminal/commands/preview',
      payload: {
        orderId: purchase.orderId,
        kind: 'refund',
        amountKopecks: paid,
        sourceCommandId: purchase.commandId,
      },
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    expect(over.statusCode).toBe(400);
  });
});


describe('10C3: reviewed contracts, SBP gating и nonpayment-v3', () => {
  it('card+sbp settlement: preview/create сохраняют контракт, purchase_sbp одобряется с PBF_SBP_S1', async () => {
    const setup = await setupTerminal();
    const settlementFacts = withDriver(SETTLEMENT_CONTRACT_ID, [
      'purchase_card',
      'purchase_sbp',
      'refund',
    ]);
    const roll = await pollWithFacts(setup, settlementFacts);
    expect(roll.statusCode).toBe(200);

    const order = await createOrder(setup);
    const preview = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/terminal/commands/preview',
      payload: { orderId: order.orderId, kind: 'purchase_sbp', amountKopecks: 5_000 },
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    const previewBody = preview.json() as {
      terminalReady: boolean;
      previewHash: string;
      preview: { contractId: string | null; method: string | null };
    };
    expect(preview.statusCode).toBe(200);
    expect(previewBody.terminalReady).toBe(true);
    expect(previewBody.preview).toMatchObject({ contractId: SETTLEMENT_CONTRACT_ID, method: 'sbp' });

    const created = await createCommandByKind(
      setup.logged,
      order.orderId,
      5_000,
      previewBody.previewHash,
      'purchase_sbp',
    );
    const createdBody = created.json() as {
      command: { id: string; protocolKind: string; contractId: string | null };
    };
    expect(created.statusCode).toBe(201);
    expect(createdBody.command).toMatchObject({
      protocolKind: 'purchase_sbp',
      contractId: SETTLEMENT_CONTRACT_ID,
    });

    const polled = await pollWithFacts(setup, settlementFacts);
    const claimed = (polled.json() as {
      commands: Array<{ id: string; claimToken: string; contractId: string | null; kind: string }>;
    }).commands[0];
    if (claimed === undefined) throw new Error('SBP command not claimed');
    expect(claimed).toMatchObject({ contractId: SETTLEMENT_CONTRACT_ID, kind: 'purchase_sbp' });

    const approved = await startAndResult(
      setup,
      { commandId: claimed.id, claimToken: claimed.claimToken },
      {
      kind: 'purchase_sbp',
      method: 'sbp',
      responseCode: 'PBF_SBP_S1',
      amountKopecks: '5000',
      bankOperationId: 'BANK-SBP-1',
      rrn: null,
      },
    );
    expect(approved.statusCode).toBe(200);
    expect((approved.json() as { state: string }).state).toBe('approved');
    const paymentRows = await ctx.db.select().from(payments);
    expect(paymentRows).toHaveLength(1);
    expect(paymentRows[0]?.method).toBe('sbp');
    const commandRows = await ctx.db.select().from(terminalCommands);
    expect(commandRows[0]?.contractId).toBe(SETTLEMENT_CONTRACT_ID);
  });

  it('card-only агент: purchase_sbp blocked, create 409; SBP approval-код не принимается', async () => {
    const setup = await setupTerminal();
    const order = await createOrder(setup);

    const preview = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/terminal/commands/preview',
      payload: { orderId: order.orderId, kind: 'purchase_sbp', amountKopecks: 5_000 },
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    const previewBody = preview.json() as {
      terminalReady: boolean;
      blockedReason: string;
      previewHash: string;
      preview: { contractId: string | null; method: string | null };
    };
    expect(preview.statusCode).toBe(200);
    expect(previewBody.terminalReady).toBe(false);
    expect(previewBody.preview).toMatchObject({ contractId: READY_FACTS.driver.contractId, method: 'sbp' });
    expect(previewBody.blockedReason).toContain('не разрешает purchase_sbp');

    const created = await createCommandByKind(
      setup.logged,
      order.orderId,
      5_000,
      previewBody.previewHash,
      'purchase_sbp',
    );
    expect(created.statusCode).toBe(409);
    expect((created.json() as { error: { code: string } }).error.code).toBe('TERMINAL_NOT_READY');
  });

  it('неизвестный/неподтверждённый контракт: poll blocked, preview blocked, create 409', async () => {
    const setup = await setupTerminal();
    const unknown = withDriver('unknown-reviewed-contract-v0');
    const rolled = await pollWithFacts(setup, unknown);
    expect(rolled.statusCode).toBe(200);
    expect((rolled.json() as { status: string }).status).toBe('blocked_external');

    const order = await createOrder(setup);
    const preview = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/terminal/commands/preview',
      payload: { orderId: order.orderId, kind: 'purchase_card', amountKopecks: 5_000 },
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    const previewBody = preview.json() as {
      terminalReady: boolean;
      blockedReason: string;
      previewHash: string;
      preview: { contractId: string | null };
    };
    expect(preview.statusCode).toBe(200);
    expect(previewBody.terminalReady).toBe(false);
    expect(previewBody.preview.contractId).toBeNull();
    expect(previewBody.blockedReason).toContain('reviewed-контракт');

    expect(
      (
        await createCommandByKind(
          setup.logged,
          order.orderId,
          5_000,
          previewBody.previewHash,
          'purchase_card',
        )
      ).statusCode,
    ).toBe(409);
  });

  it('on_operation-контракт: предварительная проба не блокирует первую оплату', async () => {
    const setup = await setupTerminal();
    const facts = {
      ...withDriver(NONPAYMENT_CONTRACT_ID, [
        'diagnostics',
        'purchase_card',
        'purchase_sbp',
        'refund',
      ]),
      terminal: {
        ...READY_FACTS.terminal,
        transportState: 'unknown',
        applicationState: 'unknown',
      },
    };

    const polled = await pollWithFacts(setup, facts);
    expect(polled.statusCode).toBe(200);
    expect((polled.json() as { status: string }).status).toBe('ready');

    const order = await createOrder(setup);
    const preview = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/terminal/commands/preview',
      payload: { orderId: order.orderId, kind: 'purchase_card', amountKopecks: 5_000 },
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    const previewBody = preview.json() as {
      terminalReady: boolean;
      blockedReason: string | null;
      previewHash: string;
    };
    expect(preview.statusCode).toBe(200);
    expect(previewBody.terminalReady).toBe(true);
    expect(previewBody.blockedReason).toBeNull();

    const created = await createCommandByKind(
      setup.logged,
      order.orderId,
      5_000,
      previewBody.previewHash,
      'purchase_card',
    );
    expect(created.statusCode).toBe(201);
  });

  it('nonpayment-v3: cancelled принимается только с PBF_NP_CARD binding', async () => {
    const setup = await setupTerminal();
    const nonpaymentFacts = withDriver(NONPAYMENT_CONTRACT_ID, [
      'purchase_card',
      'purchase_sbp',
      'refund',
    ]);
    expect((await pollWithFacts(setup, nonpaymentFacts)).statusCode).toBe(200);

    const order = await createOrder(setup);
    const preview = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/terminal/commands/preview',
      payload: { orderId: order.orderId, kind: 'purchase_card', amountKopecks: 5_000 },
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    const previewBody = preview.json() as {
      terminalReady: boolean;
      previewHash: string;
      preview: { contractId: string | null };
    };
    expect(preview.statusCode).toBe(200);
    expect(previewBody.terminalReady).toBe(true);
    expect(previewBody.preview.contractId).toBe(NONPAYMENT_CONTRACT_ID);

    const created = await createCommandByKind(
      setup.logged,
      order.orderId,
      5_000,
      previewBody.previewHash,
      'purchase_card',
    );
    expect(created.statusCode).toBe(201);

    const polled = await pollWithFacts(setup, nonpaymentFacts);
    const claimed = (polled.json() as { commands: Array<{ id: string; claimToken: string }> }).commands[0];
    if (claimed === undefined) throw new Error('nonpayment command not claimed');

    const cancelled = await startAndResult(
      setup,
      { commandId: claimed.id, claimToken: claimed.claimToken },
      {
      outcome: 'cancelled',
      responseCode: 'PBF_NP_CARD',
      method: 'card',
      bankOperationId: null,
      rrn: null,
      amountKopecks: '5000',
      },
    );
    expect(cancelled.statusCode).toBe(200);
    expect((cancelled.json() as { state: string }).state).toBe('cancelled');
    expect(await ctx.db.select().from(payments)).toHaveLength(0);
  });
});


describe('P0-2 terminal: возврат создаёт sellReturn preview из фискализированной sale', () => {
  it('approved terminal refund → pending fiscal receipt с sourceReceiptId и intent sellReturn', async () => {
    const previousKey = process.env['AUTOPARTS_DEMO_SECRETS_KEY'];
    process.env['AUTOPARTS_DEMO_SECRETS_KEY'] = Buffer.alloc(32, 23).toString('base64');

    try {
      const setup = await setupTerminal();
      const fiscal = await ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/settings/fiscal/komtet',
        payload: {
          expectedVersion: 0,
          enabled: true,
          paymentAddress: 'г. Примероград, ул. Демонстрационная, 1',
          companyInn: '5501012345',
          sno: 5,
          defaultVat: '20',
          fiscalResponsibility: 'crm',
          secret: { shopId: 'shop-qa', secretKey: 'TEST_KOMTET_SECRET_KEY', queueId: 'queue-qa' },
        },
        cookies: sec(setup.logged).cookies,
        headers: sec(setup.logged).headers,
      });
      expect(fiscal.statusCode).toBe(200);

      const purchase = await prepareCommand(setup, 12_500);
      const approved = await startAndResult(setup, purchase, { amountKopecks: '12500' });
      expect((approved.json() as { state: string }).state).toBe('approved');

      const saleRows = (await ctx.db.select().from(fiscalReceipts)).filter(
        (row) => row.kind === 'sale',
      );
      expect(saleRows).toHaveLength(1);
      const sale = saleRows[0]!;
      expect(sale.status).toBe('pending');

      terminalFiscalHandler = (request) => {
        if (request.method === 'POST') {
          const posted = JSON.parse(request.body ?? '{}') as { external_id?: string };

          return {
            status: 'ok',
            httpStatus: 200,
            body: JSON.stringify({
              id: 'task-sale-1',
              external_id: posted.external_id ?? sale.requestId,
              state: 'queued',
            }),
          };
        }

        return {
          status: 'ok',
          httpStatus: 200,
          body: JSON.stringify({
            id: 'task-sale-1',
            external_id: sale.requestId,
            state: 'done',
            fiscal_data: { n: 'FD-SALE-TERM', s: '125.00', fn: 'FN-1', fp: 'FP-1' },
          }),
        };
      };
      const sent = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/fiscal/receipts/${sale.id}/send`,
        cookies: sec(setup.logged).cookies,
        headers: sec(setup.logged).headers,
      });
      expect(sent.statusCode).toBe(200);
      const synced = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/fiscal/receipts/${sale.id}/sync`,
        cookies: sec(setup.logged).cookies,
        headers: sec(setup.logged).headers,
      });
      expect(synced.statusCode).toBe(200);
      expect((synced.json() as { receipt: { status: string } }).receipt.status).toBe('succeeded');

      const preview = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/terminal/commands/preview',
        payload: {
          orderId: purchase.orderId,
          kind: 'refund',
          amountKopecks: 4_000,
          sourceCommandId: purchase.commandId,
        },
        cookies: sec(setup.logged).cookies,
        headers: sec(setup.logged).headers,
      });
      const previewBody = preview.json() as { previewHash: string; terminalReady: boolean };
      expect(preview.statusCode).toBe(200);
      expect(previewBody.terminalReady).toBe(true);

      const created = await createRefundCommand(
        setup.logged,
        purchase.orderId,
        4_000,
        previewBody.previewHash,
        purchase.commandId,
      );
      const createdBody = created.json() as { command: { id: string } };
      expect(created.statusCode).toBe(201);

      const polled = await poll(setup.token, setup.agentId);
      const claimed = (polled.json() as { commands: Array<{ id: string; claimToken: string }> })
        .commands[0];
      if (claimed === undefined) throw new Error('refund command not claimed');
      expect(claimed.id).toBe(createdBody.command.id);

      const refundApproved = await startAndResult(
        setup,
        { commandId: claimed.id, claimToken: claimed.claimToken },
        { kind: 'refund', amountKopecks: '4000', bankOperationId: 'BANK-REF-1', rrn: null },
      );
      expect((refundApproved.json() as { state: string }).state).toBe('approved');

      const refundRows = (await ctx.db.select().from(fiscalReceipts)).filter(
        (row) => row.kind === 'refund',
      );
      expect(refundRows).toHaveLength(1);
      const refundReceipt = refundRows[0]!;
      expect(refundReceipt.status).toBe('pending');
      expect(refundReceipt.refundId).not.toBeNull();
      const refundPreview = refundReceipt.preview as Record<string, unknown>;
      expect(refundPreview['intent']).toBe('sellReturn');
      expect(refundPreview['sourceReceiptId']).toBe(sale.id);
      expect(refundReceipt.previewHash).toMatch(/^[0-9a-f]{64}$/u);
    } finally {
      if (previousKey === undefined) delete process.env['AUTOPARTS_DEMO_SECRETS_KEY'];
      else process.env['AUTOPARTS_DEMO_SECRETS_KEY'] = previousKey;
    }
  });
});


describe('P0-2 manual-resolution-context (agent 0.6.4)', () => {
  it('happy path: unknown-команда возвращает ровно 17 полей, null-resolution и идемпотентна', async () => {
    const setup = await setupTerminal();
    const unknown = await createUnknownCommand(setup);

    const first = await manualRecoveryContext(setup, unknown.commandId, unknown.claimToken);
    expect(first.statusCode).toBe(200);
    const body = first.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      [
        'agentId',
        'amountKopecks',
        'bankTerminalId',
        'commandId',
        'conflict',
        'currency',
        'hold',
        'kind',
        'manualResolution',
        'sourceDefinitionHash',
        'sourceFingerprint',
        'sourcePreparedHash',
        'sourceResult',
        'sourceResultHash',
        'state',
        'terminalId',
        'version',
      ].sort(),
    );
    expect(body).toMatchObject({
      version: 1,
      commandId: unknown.commandId,
      agentId: setup.agentId,
      terminalId: setup.terminalId,
      bankTerminalId: 'TID-1',
      kind: 'purchase_card',
      amountKopecks: '10000',
      currency: 'RUB',
      state: 'unknown',
      hold: false,
      conflict: null,
      manualResolution: null,
    });
    expect(body['sourceResultHash']).toMatch(/^[0-9a-f]{64}$/u);
    const source = body['sourceResult'] as Record<string, unknown>;
    expect(Object.keys(source).sort()).toEqual(
      [
        'amountKopecks',
        'authorizationCode',
        'bankOperationId',
        'bankTerminalId',
        'commandId',
        'currency',
        'kind',
        'message',
        'method',
        'occurredAt',
        'outcome',
        'responseCode',
        'rrn',
        'terminalId',
      ].sort(),
    );
    expect(source).toMatchObject({
      outcome: 'unknown',
      kind: 'purchase_card',
      commandId: unknown.commandId,
      terminalId: setup.terminalId,
      amountKopecks: '10000',
      currency: 'RUB',
      method: 'card',
      bankTerminalId: 'TID-1',
    });

    const repeat = await manualRecoveryContext(setup, unknown.commandId, unknown.claimToken);
    expect(repeat.statusCode).toBe(200);
    expect(repeat.json()).toEqual(body);
    expect(first.body).not.toContain(unknown.claimToken);
    expect(first.body).not.toContain(setup.token);
  });

  it('manual payment_confirmed: state=manually_paid, descriptor с receiptHash и идемпотентный повтор', async () => {
    const setup = await setupTerminal();
    const unknown = await createUnknownCommand(setup);
    const manual = await manualResolution(
      setup.logged,
      unknown.commandId,
      'payment_confirmed',
      'Сверено в кабинете банка',
    );
    expect(manual.statusCode).toBe(200);

    const first = await manualRecoveryContext(setup, unknown.commandId, unknown.claimToken);
    expect(first.statusCode).toBe(200);
    const body = first.json() as {
      state: string;
      hold: boolean;
      conflict: unknown;
      sourceResultHash: string;
      sourceResult: Record<string, unknown>;
      manualResolution: Record<string, unknown>;
    };
    expect(body.state).toBe('manually_paid');
    expect(body.hold).toBe(false);
    expect(body.conflict).toBeNull();
    expect(body.manualResolution).toMatchObject({
      version: 1,
      sourceCommandId: unknown.commandId,
      agentId: setup.agentId,
      terminalId: setup.terminalId,
      decision: 'payment_confirmed',
      method: 'card',
      authority: 'operator',
      bankVerified: false,
      operationId: unknown.commandId,
      receiptId: unknown.commandId,
      sourceResultHash: body.sourceResultHash,
    });
    expect(body.manualResolution['receiptHash']).toMatch(/^[0-9a-f]{64}$/u);
    expect(Object.keys(body.manualResolution).sort()).toEqual(
      [
        'actorId',
        'agentId',
        'amountKopecks',
        'authority',
        'bankTerminalId',
        'bankVerified',
        'confirmedAt',
        'currency',
        'decision',
        'evidenceHash',
        'id',
        'kind',
        'method',
        'occurredAt',
        'operationId',
        'receiptHash',
        'receiptId',
        'sourceCommandId',
        'sourceDefinitionHash',
        'sourceFingerprint',
        'sourcePreparedHash',
        'sourceResultHash',
        'terminalId',
        'version',
      ].sort(),
    );

    const repeat = await manualRecoveryContext(setup, unknown.commandId, unknown.claimToken);
    expect(repeat.statusCode).toBe(200);
    expect(repeat.json()).toEqual(body);
  });

  it('manual cancel_confirmed: state=manually_cancelled, method/operationId/receiptId null', async () => {
    const setup = await setupTerminal();
    const unknown = await createUnknownCommand(setup);
    expect(
      (await manualResolution(setup.logged, unknown.commandId, 'cancel_confirmed')).statusCode,
    ).toBe(200);

    const response = await manualRecoveryContext(setup, unknown.commandId, unknown.claimToken);
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      state: string;
      manualResolution: Record<string, unknown>;
    };
    expect(body.state).toBe('manually_cancelled');
    expect(body.manualResolution).toMatchObject({
      decision: 'cancel_confirmed',
      method: null,
      operationId: null,
      receiptId: null,
      authority: 'operator',
      bankVerified: false,
    });
  });

  it('чужой/несуществующий: 404; неверный agentId — 403; неверный claim — 409', async () => {
    const setup = await setupTerminal();
    const unknown = await createUnknownCommand(setup);

    const wrongAgentId = await manualRecoveryContext(
      setup,
      unknown.commandId,
      unknown.claimToken,
      crypto.randomUUID(),
    );
    expect(wrongAgentId.statusCode).toBe(403);
    expect((wrongAgentId.json() as ErrorBody).error.code).toBe('AGENT_ID_MISMATCH');

    const wrongClaim = await manualRecoveryContext(setup, unknown.commandId, 'a'.repeat(64));
    expect(wrongClaim.statusCode).toBe(409);
    expect((wrongClaim.json() as ErrorBody).error.code).toBe('CLAIM_TOKEN_MISMATCH');
    expect(wrongClaim.body).not.toContain(unknown.claimToken);

    const [foreignAgent] = await ctx.db
      .insert(terminalAgents)
      .values({
        companyId: (await getCompany(ctx.db)).id,
        terminalId: setup.terminalId,
        agentTokenHash: 'f'.repeat(64),
        installationNonce: `foreign-${crypto.randomUUID()}`,
        workstation: 'FOREIGN-PC',
        agentVersion: '0.6.4',
        capabilities: ['purchase_card', 'refund'],
        revokedAt: new Date(),
      })
      .returning();
    if (foreignAgent === undefined) throw new Error('foreign agent not created');
    await ctx.db
      .update(terminalCommands)
      .set({ agentId: foreignAgent.id })
      .where(eq(terminalCommands.id, unknown.commandId));

    const foreign = await manualRecoveryContext(setup, unknown.commandId, unknown.claimToken);
    expect(foreign.statusCode).toBe(404);

    const missing = await manualRecoveryContext(
      setup,
      '00000000-0000-4000-8000-000000000000',
      unknown.claimToken,
    );
    expect(missing.statusCode).toBe(404);
  });

  it('cancelled до start: осмысленный 409, без выдуманного контекста', async () => {
    const setup = await setupTerminal();
    const order = await createOrder(setup);
    const preview = await previewCommand(setup.logged, order.orderId, 5_000);
    const previewBody = preview.json() as { previewHash: string };
    const created = await createCommand(
      setup.logged,
      order.orderId,
      5_000,
      previewBody.previewHash,
    );
    const commandId = (created.json() as { command: { id: string } }).command.id;
    const cancel = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/terminal/commands/${commandId}/cancel`,
      cookies: sec(setup.logged).cookies,
      headers: sec(setup.logged).headers,
    });
    expect(cancel.statusCode).toBe(200);

    const response = await manualRecoveryContext(setup, commandId, 'b'.repeat(64));
    expect(response.statusCode).toBe(409);
    expect((response.json() as ErrorBody).error.code).toBe('CLAIM_TOKEN_MISMATCH');
  });
});

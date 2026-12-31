import { Socket } from "node:net";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";

type EnvSource = Readonly<Record<string, string | undefined>>;
function truthy(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true";
}

/** Live connections require two deliberately set runtime flags; demo is the default. */
export function explicitLiveMode(env: EnvSource = process.env): boolean {
  return truthy(env.AUTOPARTS_DEMO_ENABLE_LIVE) && truthy(env.LIVE_MODE);
}
export function explicitSupplierOrders(env: EnvSource = process.env): boolean {
  return explicitLiveMode(env) && truthy(env.LIVE_ALLOW_ORDERS);
}
function demoPort(env: EnvSource): number {
  const port = Number(env.AUTOPARTS_DEMO_DB_PORT || "55492");
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid demo database port.");
  return port;
}
function localHost(host: unknown): boolean {
  return host === undefined || host === "localhost" || host === "127.0.0.1" ||
    host === "::1" || host === "[::1]";
}
export function assertSafeDemoDatabase(databaseUrl: string, env: EnvSource = process.env): void {
  if (explicitLiveMode(env)) return;
  let url: URL;
  try { url = new URL(databaseUrl); } catch { throw new Error("Invalid demo database URL."); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) ||
      !url.hostname || !localHost(url.hostname) ||
      Number(url.port) !== demoPort(env) ||
      !["/autoparts_demo", "/autoparts_demo_test"].includes(url.pathname) ||
      url.search || url.hash) {
    throw new Error("Demo mode only allows a dedicated local autoparts_demo database on the configured port.");
  }
}
export function assertDemoListenHost(host: string, env: EnvSource = process.env): void {
  if (!explicitLiveMode(env) && (!host || !localHost(host))) {
    throw new Error("Demo mode must listen on loopback.");
  }
}

/** Node normalizes Socket.connect arguments in multiple forms. In demo mode allow only
 * the dedicated loopback PostgreSQL port. No remote supplier, SMTP, payment, photo, or AI. */
export function demoSocketAllowed(args: readonly unknown[], port: number): boolean {
  const a = Array.isArray(args[0]) ? args[0] : args;
  const first = a[0];
  if (typeof first === "number") {
    return first === port && localHost(typeof a[1] === "string" ? a[1] : undefined);
  }
  if (first && typeof first === "object") {
    const options = first as Record<string, unknown>;
    return !options.path && Number(options.port) === port && localHost(options.host);
  }
  return false;
}
let installed = false;
export function installDemoNetworkGuard(env: EnvSource = process.env): void {
  if (explicitLiveMode(env) || installed) return;
  const port = demoPort(env);
  const original = Socket.prototype.connect;
  Socket.prototype.connect = function (this: Socket, ...args: unknown[]): Socket {
    if (!demoSocketAllowed(args, port)) {
      throw new Error("External connection blocked by AutoParts Demo offline mode.");
    }
    return Reflect.apply(original, this, args) as Socket;
  } as typeof original;
  const originalLookup = dns.lookup;
  const lookupGuard = function (host: string, ...args: unknown[]): unknown {
    if (localHost(host)) return Reflect.apply(originalLookup, dns, [host, ...args]);
    const callback = [...args].reverse().find(value => typeof value === "function");
    const error = Object.assign(new Error("External DNS blocked by AutoParts Demo offline mode."), { code: "EAI_AGAIN" });
    if (callback) { queueMicrotask(() => Reflect.apply(callback as (...x: unknown[]) => void, undefined, [error])); return; }
    throw error;
  };
  dns.lookup = lookupGuard as typeof dns.lookup;
  const api = dns as unknown as Record<string, unknown>;
  for (const key of Object.keys(api).filter(key => key.startsWith("resolve") || key === "reverse")) {
    if (typeof api[key] !== "function") continue;
    api[key] = (...args: unknown[]) => {
      const callback = [...args].reverse().find(value => typeof value === "function");
      const error = Object.assign(new Error("External DNS blocked by AutoParts Demo offline mode."), { code: "EAI_AGAIN" });
      if (callback) { queueMicrotask(() => Reflect.apply(callback as (...x: unknown[]) => void, undefined, [error])); return; }
      throw error;
    };
  }
  const promises = dns.promises as unknown as Record<string, unknown>;
  const originalPromiseLookup = dns.promises.lookup;
  promises.lookup = (host: string, ...args: unknown[]) => localHost(host)
    ? Reflect.apply(originalPromiseLookup, dns.promises, [host, ...args])
    : Promise.reject(Object.assign(new Error("External DNS blocked by AutoParts Demo offline mode."), { code: "EAI_AGAIN" }));
  for (const key of Object.keys(promises).filter(key => key.startsWith("resolve") || key === "reverse")) {
    if (typeof promises[key] === "function") promises[key] = () => Promise.reject(Object.assign(new Error("External DNS blocked by AutoParts Demo offline mode."), { code: "EAI_AGAIN" }));
  }
  syncBuiltinESMExports();
  installed = true;
}

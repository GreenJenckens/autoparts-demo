import { describe, it, expect } from "vitest";
import { assertSafeDemoDatabase, assertDemoListenHost, demoSocketAllowed, explicitLiveMode, explicitSupplierOrders } from "./demo-safety.js";
describe("demo fail-closed defaults", () => {
  it("needs independent live and order opt-ins", () => {
    expect(explicitLiveMode({ LIVE_MODE: "1" })).toBe(false);
    expect(explicitLiveMode({ AUTOPARTS_DEMO_ENABLE_LIVE: "1" })).toBe(false);
    const live = { LIVE_MODE: "1", AUTOPARTS_DEMO_ENABLE_LIVE: "1" };
    expect(explicitLiveMode(live)).toBe(true);
    expect(explicitSupplierOrders(live)).toBe(false);
    expect(explicitSupplierOrders({ ...live, LIVE_ALLOW_ORDERS: "1" })).toBe(true);
  });
  it("protects dedicated database and interface", () => {
    expect(() => assertSafeDemoDatabase("postgresql://127.0.0.1:55492/autoparts_demo", {})).not.toThrow();
    expect(() => assertSafeDemoDatabase("postgresql://127.0.0.1:55492/autoparts_demo_test", {})).not.toThrow();
    for (const url of ["postgresql://example.invalid:55492/autoparts_demo", "postgresql://127.0.0.1:5432/autoparts_demo", "postgresql://127.0.0.1:55492/postgres", "postgresql://127.0.0.1:55492/autoparts_demo?host=other.example"]) {
      expect(() => assertSafeDemoDatabase(url, {})).toThrow();
    }
    expect(() => assertDemoListenHost("0.0.0.0", {})).toThrow();
    expect(() => assertDemoListenHost("127.0.0.1", {})).not.toThrow();
  });
  it("rejects all external socket forms without doing network I/O", () => {
    expect(demoSocketAllowed([{ port: 55492, host: "127.0.0.1" }], 55492)).toBe(true);
    expect(demoSocketAllowed([[{ port: 55492, host: "localhost" }]], 55492)).toBe(true);
    expect(demoSocketAllowed([55492, "127.0.0.1"], 55492)).toBe(true);
    for (const args of [[443,"example.invalid"], [{ port: 55492, host: "example.invalid" }], [{ port: 443, host: "127.0.0.1" }], ["/tmp/another-socket"], [{ path: "/tmp/another-socket" }]]) {
      expect(demoSocketAllowed(args, 55492)).toBe(false);
    }
  });
});

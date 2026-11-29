import { describe, expect, it, vi } from "vitest";
import worker from "../infra/cloudflare/worker/src/index.js";

function mockEnvironment(paused: string | undefined) {
  const coordinator = {
    start: vi.fn(async () => ({ enabled: true })),
    getStatus: vi.fn(async () => ({
      connected: true, enabled: true, heliusConnected: true,
      candidates: 0, monitoredCandidates: 0, verifiedTransactions: 0,
      blocker: "test"
    })),
    ensureRunning: vi.fn(async () => undefined),
    collectNextRiskEvidence: vi.fn(async () => undefined)
  };
  return {
    coordinator,
    env: {
      ...(paused === undefined ? {} : { PAPER_WORKER_PAUSED: paused }),
      COORDINATOR: {
        idFromName: vi.fn(() => "primary"),
        get: vi.fn(() => coordinator)
      }
    }
  };
}

describe("Worker-wide pause boundary", () => {
  it("keeps every missing or malformed pause binding fail-closed at HTTP entry points", async () => {
    for (const paused of [undefined, "", "true", "TRUE", "True", "0", " false "]) {
      const { env, coordinator } = mockEnvironment(paused);
      const response = await worker.fetch(
        new Request("https://worker.test/start", { method: "POST" }),
        env as never
      );
      expect(response.status, String(paused)).toBe(503);
      expect(await response.json()).toMatchObject({ tradingReady: false });
      expect(coordinator.start, String(paused)).not.toHaveBeenCalled();
    }
  });

  it("reports a paused health state without touching the coordinator when the binding is unknown", async () => {
    const { env, coordinator } = mockEnvironment(undefined);
    const response = await worker.fetch(new Request("https://worker.test/health"), env as never);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ready: false, enabled: false, paused: true });
    expect(coordinator.getStatus).not.toHaveBeenCalled();
  });

  it("does not start scheduled ingestion unless the operator explicitly sets false", async () => {
    for (const paused of [undefined, "", "TRUE", "0"]) {
      const { env, coordinator } = mockEnvironment(paused);
      const waitUntil = vi.fn();
      await worker.scheduled({} as never, env as never, { waitUntil } as never);
      expect(waitUntil, String(paused)).not.toHaveBeenCalled();
      expect(coordinator.ensureRunning, String(paused)).not.toHaveBeenCalled();
      expect(coordinator.collectNextRiskEvidence, String(paused)).not.toHaveBeenCalled();
    }
  });

  it("allows the scheduled path only for the exact explicit unpaused value", async () => {
    const { env, coordinator } = mockEnvironment("false");
    const pending: Promise<unknown>[] = [];
    await worker.scheduled(
      {} as never,
      env as never,
      { waitUntil: (promise: Promise<unknown>) => pending.push(promise) } as never
    );
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect(coordinator.ensureRunning).toHaveBeenCalledOnce();
    expect(coordinator.collectNextRiskEvidence).toHaveBeenCalledOnce();
  });
});

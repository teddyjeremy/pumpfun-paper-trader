import { describe, expect, it } from "vitest";
import {
  assessWalletClusterEvidenceCoverage,
  HOLDER_CENSUS_EVIDENCE_MAX_AGE_MS,
  WALLET_TRANSACTION_HISTORY_EVIDENCE_MAX_AGE_MS
} from "../src/ingestion/wallet-cluster-evidence-coverage.js";

const nowMs = Date.parse("2026-12-02T12:00:00.000Z");
const creator = "11111111111111111111111111111111";
const buyerA = "So11111111111111111111111111111111111111112";
const buyerB = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const wallets = [creator, buyerA, buyerB];

function walletSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    mint: "TokenMint1111111111111111111111111111111111",
    status: "OBSERVED" as const,
    coverage: "FULL_WALLET_HISTORY",
    dataComplete: true,
    walletSetComplete: true,
    requestedWallets: [...wallets],
    walletsCovered: [...wallets],
    walletsRequested: wallets.length,
    walletsChecked: wallets.length,
    observedAt: new Date(nowMs - 1_000).toISOString(),
    ...overrides
  };
}

function holderSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    status: "OBSERVED" as const,
    mint: "TokenMint1111111111111111111111111111111111",
    snapshot: {
      mint: "TokenMint1111111111111111111111111111111111",
      status: "PASS_COMPLETE" as const,
      coverage: "FULL_TOKEN_ACCOUNT_CENSUS_STABLE",
      dataComplete: true,
      observedAt: new Date(nowMs - 1_000).toISOString()
    },
    ...overrides
  };
}

function assess(overrides: Record<string, unknown> = {}) {
  return assessWalletClusterEvidenceCoverage({
    mint: "TokenMint1111111111111111111111111111111111",
    walletSnapshot: walletSnapshot(),
    holderSnapshot: holderSnapshot(),
    currentWallets: wallets,
    nowMs,
    ...overrides
  });
}

describe("wallet-cluster clearance evidence freshness", () => {
  it("clears only fresh complete snapshots for the exact current creator/buyer set", () => {
    const result = assess();
    expect(result.walletHistoryComplete).toBe(true);
    expect(result.holderCensusComplete).toBe(true);
    expect(result.walletSetMatches).toBe(true);
    expect(result.blockers).toEqual([]);
  });

  it("does not reuse stale, future-dated or malformed wallet-history observations", () => {
    for (const observedAt of [
      new Date(nowMs - WALLET_TRANSACTION_HISTORY_EVIDENCE_MAX_AGE_MS).toISOString(),
      new Date(nowMs + 1).toISOString(),
      "not-a-timestamp"
    ]) {
      const result = assess({ walletSnapshot: walletSnapshot({ observedAt }) });
      expect(result.walletHistoryComplete).toBe(false);
      expect(result.blockers).toContain("WALLET_HISTORY_STALE_OR_INVALID");
    }
  });

  it("rejects a present outer holder mint that disagrees with the requested mint", () => {
    const result = assess({ holderSnapshot: holderSnapshot({
      mint: "11111111111111111111111111111111"
    }) });
    expect(result.holderCensusComplete).toBe(false);
    expect(result.blockers).toContain("HOLDER_CENSUS_NOT_COMPLETE");
  });

  it("does not reuse stale, future-dated or malformed holder-census observations", () => {
    for (const observedAt of [
      new Date(nowMs - HOLDER_CENSUS_EVIDENCE_MAX_AGE_MS).toISOString(),
      new Date(nowMs + 1).toISOString(),
      "not-a-timestamp"
    ]) {
      const result = assess({ holderSnapshot: holderSnapshot({
        snapshot: {
          mint: "TokenMint1111111111111111111111111111111111",
          status: "PASS_COMPLETE",
          coverage: "FULL_TOKEN_ACCOUNT_CENSUS_STABLE",
          dataComplete: true,
          observedAt
        }
      }) });
      expect(result.holderCensusComplete).toBe(false);
      expect(result.blockers).toContain("HOLDER_CENSUS_STALE_OR_INVALID");
    }
  });

  it("requires explicit OBSERVED and PASS_COMPLETE statuses, not merely complete-looking flags", () => {
    expect(assess({ walletSnapshot: walletSnapshot({ status: "DATA_INCOMPLETE" }) }).walletHistoryComplete).toBe(false);
    expect(assess({ holderSnapshot: holderSnapshot({ snapshot: {
      mint: "TokenMint1111111111111111111111111111111111",
      status: "REJECT_OBSERVED",
      coverage: "FULL_TOKEN_ACCOUNT_CENSUS_STABLE",
      dataComplete: true,
      observedAt: new Date(nowMs - 1_000).toISOString()
    } }) }).holderCensusComplete).toBe(false);
    expect(assess({ holderSnapshot: holderSnapshot({ snapshot: {
      mint: "TokenMint1111111111111111111111111111111111",
      status: "PASS_COMPLETE",
      coverage: "TOP_20_TOKEN_ACCOUNTS_ONLY",
      dataComplete: true,
      observedAt: new Date(nowMs - 1_000).toISOString()
    } }) }).holderCensusComplete).toBe(false);
  });

  it("rejects wallet snapshots whose requested or covered set no longer matches current buyers", () => {
    const extraBuyer = "Vote111111111111111111111111111111111111111";
    const result = assess({
      currentWallets: [...wallets, extraBuyer]
    });
    expect(result.walletSetMatches).toBe(false);
    expect(result.walletHistoryComplete).toBe(false);
    expect(result.blockers).toContain("WALLET_SET_MISMATCH");
  });

  it("rejects missing, duplicated, malformed and count-mismatched wallet coverage", () => {
    const cases = [
      walletSnapshot({ requestedWallets: [] }),
      walletSnapshot({ walletsCovered: [creator, buyerA] }),
      walletSnapshot({ requestedWallets: [creator, buyerA, buyerA] }),
      walletSnapshot({ walletsChecked: 2 }),
      walletSnapshot({ walletsRequested: 2 })
    ];
    for (const snapshot of cases) {
      const result = assess({ walletSnapshot: snapshot });
      expect(result.walletHistoryComplete).toBe(false);
      expect(result.walletSetMatches).toBe(false);
    }
  });

  it("fails closed when the evaluation clock or current wallet set is invalid", () => {
    expect(assess({ nowMs: Number.NaN }).walletHistoryComplete).toBe(false);
    expect(assess({ currentWallets: [] }).walletHistoryComplete).toBe(false);
    expect(assess({ currentWallets: [creator, creator] }).walletHistoryComplete).toBe(false);
  });
});

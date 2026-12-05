export const HOLDER_CENSUS_EVIDENCE_MAX_AGE_MS = 120_000;
export const WALLET_TRANSACTION_HISTORY_EVIDENCE_MAX_AGE_MS = 600_000;

export interface WalletClusterCoverageSnapshot {
  mint: string;
  status: "OBSERVED" | "DATA_INCOMPLETE";
  coverage: string;
  dataComplete: boolean;
  walletSetComplete: boolean;
  requestedWallets: readonly string[];
  walletsCovered: readonly string[];
  walletsRequested: number;
  walletsChecked: number;
  observedAt: string;
}

export interface HolderCensusCoverageSnapshot {
  status: "OBSERVED" | "DATA_INCOMPLETE";
  mint?: string;
  snapshot?: {
    mint: string;
    status: "PASS_COMPLETE" | "REJECT_OBSERVED" | "UNKNOWN";
    coverage: string;
    dataComplete: boolean;
    observedAt: string;
  };
}

export interface WalletClusterEvidenceCoverageAssessment {
  walletHistoryComplete: boolean;
  holderCensusComplete: boolean;
  walletHistoryFresh: boolean;
  holderCensusFresh: boolean;
  walletSetMatches: boolean;
  blockers: string[];
}

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function isFreshObservation(value: unknown, nowMs: number, maxAgeMs: number): boolean {
  if (typeof value !== "string" || !Number.isFinite(nowMs)) return false;
  const observedAt = Date.parse(value);
  return Number.isFinite(observedAt) && observedAt <= nowMs &&
    nowMs - observedAt < maxAgeMs;
}

function canonicalWalletSet(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const wallets: string[] = [];
  const seen = new Set<string>();
  for (const wallet of value) {
    if (typeof wallet !== "string" || wallet !== wallet.trim() || !SOLANA_ADDRESS.test(wallet) || seen.has(wallet)) {
      return null;
    }
    seen.add(wallet);
    wallets.push(wallet);
  }
  return wallets.sort();
}

function sameWalletSet(left: unknown, right: unknown): boolean {
  const a = canonicalWalletSet(left);
  const b = canonicalWalletSet(right);
  return a !== null && b !== null && a.length === b.length &&
    a.every((wallet, index) => wallet === b[index]);
}

/**
 * A complete wallet/holder result is not a permanent clearance. Both
 * snapshots must still be fresh, explicitly complete and tied to the exact
 * currently observed buyer/creator set before a clean cluster result can pass.
 */
export function assessWalletClusterEvidenceCoverage(input: {
  mint: string;
  walletSnapshot: WalletClusterCoverageSnapshot | null;
  holderSnapshot: HolderCensusCoverageSnapshot | null;
  currentWallets: readonly string[];
  nowMs: number;
}): WalletClusterEvidenceCoverageAssessment {
  const blockers: string[] = [];
  const walletHistoryFresh = isFreshObservation(
    input.walletSnapshot?.observedAt,
    input.nowMs,
    WALLET_TRANSACTION_HISTORY_EVIDENCE_MAX_AGE_MS
  );
  const holderCensusFresh = isFreshObservation(
    input.holderSnapshot?.snapshot?.observedAt,
    input.nowMs,
    HOLDER_CENSUS_EVIDENCE_MAX_AGE_MS
  );
  const walletSetMatches = input.walletSnapshot?.mint === input.mint &&
    sameWalletSet(input.walletSnapshot.requestedWallets, input.currentWallets) &&
    sameWalletSet(input.walletSnapshot.walletsCovered, input.currentWallets) &&
    input.walletSnapshot.walletsRequested === input.currentWallets.length &&
    input.walletSnapshot.walletsChecked === input.currentWallets.length;

  const walletHistoryComplete = input.walletSnapshot?.status === "OBSERVED" &&
    input.walletSnapshot.coverage === "FULL_WALLET_HISTORY" &&
    input.walletSnapshot.dataComplete === true &&
    input.walletSnapshot.walletSetComplete === true &&
    walletHistoryFresh &&
    walletSetMatches;

  const holderCensusComplete = input.holderSnapshot?.status === "OBSERVED" &&
    (input.holderSnapshot.mint === undefined || input.holderSnapshot.mint === input.mint) &&
    input.holderSnapshot.snapshot?.mint === input.mint &&
    input.holderSnapshot.snapshot.status === "PASS_COMPLETE" &&
    input.holderSnapshot.snapshot.dataComplete === true &&
    input.holderSnapshot.snapshot.coverage === "FULL_TOKEN_ACCOUNT_CENSUS_STABLE" &&
    holderCensusFresh;

  if (!walletHistoryComplete) {
    if (!input.walletSnapshot || input.walletSnapshot.status !== "OBSERVED" ||
        input.walletSnapshot.coverage !== "FULL_WALLET_HISTORY" ||
        input.walletSnapshot.dataComplete !== true || input.walletSnapshot.walletSetComplete !== true) {
      blockers.push("WALLET_HISTORY_NOT_COMPLETE");
    }
    if (!walletHistoryFresh) blockers.push("WALLET_HISTORY_STALE_OR_INVALID");
    if (!walletSetMatches) blockers.push("WALLET_SET_MISMATCH");
  }
  if (!holderCensusComplete) {
    if (!input.holderSnapshot || input.holderSnapshot.status !== "OBSERVED" ||
        (input.holderSnapshot.mint !== undefined && input.holderSnapshot.mint !== input.mint) ||
        input.holderSnapshot.snapshot?.status !== "PASS_COMPLETE" ||
        input.holderSnapshot.snapshot.dataComplete !== true ||
        input.holderSnapshot.snapshot.coverage !== "FULL_TOKEN_ACCOUNT_CENSUS_STABLE" ||
        input.holderSnapshot.snapshot.mint !== input.mint) {
      blockers.push("HOLDER_CENSUS_NOT_COMPLETE");
    }
    if (!holderCensusFresh) blockers.push("HOLDER_CENSUS_STALE_OR_INVALID");
  }
  if (!Number.isFinite(input.nowMs)) blockers.push("EVALUATION_TIME_INVALID");

  return {
    walletHistoryComplete,
    holderCensusComplete,
    walletHistoryFresh,
    holderCensusFresh,
    walletSetMatches,
    blockers
  };
}

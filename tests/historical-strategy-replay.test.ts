import { describe, expect, it } from "vitest";
import type { PumpCreateEvent, PumpTradeEvent } from "../src/ingestion/pump-events.js";
import type { VerifiedPumpTransaction } from "../src/ingestion/helius.js";
import { calibrateVolumeThresholds, classifyHistoricalWalletClusterRisk, splitChronologicalCalibrationCoins, hasCompleteHistoricalEntryEvidence, hasCompleteHistoricalExitEvidence, hydrateArchivedVerifiedTransaction, replayHistoricalCoin } from "../src/strategy/historical-replay.js";

const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const quoteMint = "So11111111111111111111111111111111111111112";
const key = "11111111111111111111111111111111";
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function uniqueMint(index: number): string {
  if (!Number.isSafeInteger(index) || index < 0 || index >= BASE58_ALPHABET.length ** 2) {
    throw new Error("Synthetic mint index is outside the supported test range.");
  }
  return key.slice(0, -2) +
    BASE58_ALPHABET[Math.floor(index / BASE58_ALPHABET.length)]! +
    BASE58_ALPHABET[index % BASE58_ALPHABET.length]!;
}

function createEvent(): PumpCreateEvent {
  return {
    name: "Replay coin", symbol: "RPLY", uri: "https://example.invalid/metadata",
    mint, bondingCurve: key, user: key, creator: key, timestamp: 0n,
    virtualTokenReserves: 1_000_000_000_000n, virtualSolReserves: 1_000_000_000_000n,
    realTokenReserves: 1_000_000_000_000n, tokenTotalSupply: 1_000_000_000_000n,
    tokenProgram: key, isMayhemMode: false, isCashbackEnabled: false,
    quoteMint, virtualQuoteReserves: 1_000_000_000_000n, creatorFeeBps: 0n,
    isHolderReward: false, depth: 0
  };
}

function trade(timestamp: number, price: number, user: string, isBuy = true): PumpTradeEvent {
  const quoteReserves = BigInt(Math.round(price * 1_000_000_000_000));
  return {
    mint, solAmount: 1_000_000_000n, tokenAmount: 1_000_000n, isBuy, user,
    timestamp: BigInt(timestamp), virtualSolReserves: quoteReserves,
    virtualTokenReserves: 1_000_000_000_000n, realSolReserves: quoteReserves,
    realTokenReserves: 1_000_000_000_000n, feeRecipient: key,
    feeBasisPoints: 0n, fee: 0n, creator: key, creatorFeeBasisPoints: 0n,
    creatorFee: 0n, trackVolume: true, totalUnclaimedTokens: 0n,
    totalClaimedTokens: 0n, currentSolVolume: 0n, lastUpdateTimestamp: BigInt(timestamp),
    ixName: isBuy ? "buy" : "sell", mayhemMode: false,
    cashbackFeeBasisPoints: 0n, cashback: 0n, buybackFeeBasisPoints: 0n,
    buybackFee: 0n, shareholders: [], quoteMint, quoteAmount: 1_000_000_000n,
    virtualQuoteReserves: quoteReserves, realQuoteReserves: quoteReserves,
    holderRewardsBps: 0n, holderRewards: 0n, creatorFeeUnclaimed: 0n
  };
}

function verifiedTransaction(): VerifiedPumpTransaction {
  const trades: PumpTradeEvent[] = [
    trade(0, 1.0, "launch-buyer"),
    trade(5, 1.3, "impulse-buyer-1"),
    trade(5, 1.3, "impulse-buyer-2"),
    trade(5, 1.3, "impulse-buyer-3"),
    trade(10, 1.1, "pullback-buyer"),
    trade(15, 1.25, "reclaim-buyer-1"),
    trade(15, 1.25, "reclaim-buyer-2"),
    trade(15, 1.25, "reclaim-buyer-3"),
    trade(20, 1.3, "entry-confirmation"),
    ...[22, 23, 24].flatMap(second => [
      trade(second, 1.3, `flow-${second}-a`),
      trade(second, 1.3, `flow-${second}-b`),
      trade(second, 1.3, `flow-${second}-c`)
    ]),
    trade(30, 1.6, "later-buyer"),
    trade(35, 1.25, "later-seller", false),
    trade(40, 1.5, "final-buyer")
  ];
  return {
    provider: "helius", commitment: "confirmed", signature: "5".repeat(64),
    slot: 100, blockTime: 0, mint, createEvents: [createEvent()],
    tradeEvents: trades, receivedAt: "2026-11-12T00:00:00.000Z"
  };
}

describe("historical strategy replay", () => {
  const noObservedClusterRisk = {
    mint, status: "WATCH" as const, attributionStatus: "NO_HIGH_CONFIDENCE_LINKS" as const,
    linkedWalletCount: 0, largestClusterConfidenceBps: null,
    largestIndividualHolderShareBps: null, linkedWalletSellShareBps: null,
    largestLinkedClusterSellShareBps: null, largestClusterBuyVolumeShareBps: null,
    largestClusterHoldingShareBps: null, reasons: [], limitations: []
  };

  it("requires full entry evidence to be timestamped no later than the candidate", () => {
    expect(hasCompleteHistoricalEntryEvidence({ entryAt: 20 })).toBe(false);
    expect(hasCompleteHistoricalEntryEvidence({ entryAt: 20, entryEvidenceCompleteAt: 20 })).toBe(true);
    expect(hasCompleteHistoricalEntryEvidence({ entryAt: 20, entryEvidenceCompleteAt: 19 })).toBe(true);
    expect(hasCompleteHistoricalEntryEvidence({ entryAt: 20, entryEvidenceCompleteAt: 21 })).toBe(false);
    expect(hasCompleteHistoricalEntryEvidence({ entryAt: 20, entryEvidenceCompleteAt: -1 })).toBe(false);
  });

  it("requires a completed, timestamped full-size exit with a net return", () => {
    expect(hasCompleteHistoricalExitEvidence({ entryAt: 20, replayEndAt: 100 })).toBe(false);
    expect(hasCompleteHistoricalExitEvidence({
      entryAt: 20, replayEndAt: 100, simulatedExitAt: 45,
      exitLifecycleCompleteAt: 46, simulatedExitPriceQuotePerToken: 1.4,
      simulatedNetFinalReturnPct: 12
    })).toBe(true);
    expect(hasCompleteHistoricalExitEvidence({
      entryAt: 20, replayEndAt: 100, simulatedExitAt: 45,
      exitLifecycleCompleteAt: 44, simulatedExitPriceQuotePerToken: 1.4,
      simulatedNetFinalReturnPct: 12
    })).toBe(false);
    expect(hasCompleteHistoricalExitEvidence({
      entryAt: 20, replayEndAt: 100, simulatedExitAt: 101,
      exitLifecycleCompleteAt: 102, simulatedExitPriceQuotePerToken: 1.4,
      simulatedNetFinalReturnPct: 12
    })).toBe(false);
    expect(hasCompleteHistoricalExitEvidence({
      entryAt: 20, replayEndAt: 100, simulatedExitAt: -1,
      exitLifecycleCompleteAt: 0, simulatedExitPriceQuotePerToken: 1.4,
      simulatedNetFinalReturnPct: 12
    })).toBe(false);
  });

  it("does not clear a top-20 holder snapshot without a full holder census", () => {
    expect(classifyHistoricalWalletClusterRisk({
      walletRisk: noObservedClusterRisk,
      walletClusterEvidenceCompleteAt: 20,
      evaluatedAt: 30
    })).toBe("UNKNOWN");
  });

  it("clears wallet/holder evidence only after both coverage timestamps are verified", () => {
    expect(classifyHistoricalWalletClusterRisk({
      walletRisk: noObservedClusterRisk,
      walletClusterEvidenceCompleteAt: 20,
      walletClusterEvidenceCoverage: "FULL_WALLET_HISTORY",
      holderCensusCompleteAt: 25,
      evaluatedAt: 30
    })).toBe("PASS_COMPLETE");
  });

  it("does not clear sampled latest-20 wallet history even when top-holder coverage is timestamped", () => {
    expect(classifyHistoricalWalletClusterRisk({
      walletRisk: noObservedClusterRisk,
      walletClusterEvidenceCompleteAt: 20,
      walletClusterEvidenceCoverage: "RECENT_SIGNATURE_SAMPLE_ONLY",
      holderCensusCompleteAt: 25,
      evaluatedAt: 30
    })).toBe("UNKNOWN");
  });

  it("preserves an observed wallet-cluster reject even when coverage is incomplete", () => {
    expect(classifyHistoricalWalletClusterRisk({
      walletRisk: { ...noObservedClusterRisk, status: "REJECT_OBSERVED" },
      evaluatedAt: 30
    })).toBe("REJECT_OBSERVED");
  });

  it("replays impulse, pullback and reclaim volume before measuring the forward path", () => {
    const result = replayHistoricalCoin({
      mint, transactions: [verifiedTransaction()], launchBlockTime: 0,
      horizonSeconds: 600, decodeComplete: true,
      walletClusterEvidenceCompleteAt: 20,
      walletHoldings: [{
        mint, wallet: "sampled-holder", amount: "1000000",
        observedAt: "1970-01-01T00:00:20.000Z"
      }]
    }, {
      solUsdPriceUsd: 100, minimumTradeUsd: 0.01,
      label: { minFavorableExcursionPct: 20, maxAdverseExcursionPct: 15, roundTripCostPct: 4 }
    });

    expect(result.status).toBe("RISK_NOT_CLEARED");
    expect(result.firstSetup).toMatchObject({
      setupEligible: true, riskClearedSetupEligible: false,
      creatorSellRiskStatus: "PENDING", walletClusterRiskStatus: "UNKNOWN",
      reclaimDetected: true, dataComplete: true,
      flowConfirmationPass: true, distinctBuyersAcrossLatestThree: 9
    });
    expect(result.firstSetup!.pullbackVolumeVsImpulsePct).toBeGreaterThan(0);
    expect(result.firstSetup!.pullbackVolumeVsImpulsePct).toBeLessThan(100);
    expect(result.firstSetup!.reclaimVolumeVsPullbackPct).toBeGreaterThan(100);
    expect(result.outcome).toMatchObject({ label: "UNKNOWN", roundTripCostPct: 4 });
    expect(result.outcome!.netFinalReturnPct).toBeCloseTo(11.3846, 1);
    expect(result.outcome!.labelReason).toContain("complete holder/cluster evidence were not cleared");
  });

  it("does not mix non-SOL quote trades into the SOL-denominated forward price path", () => {
    const original = verifiedTransaction();
    const mixed = verifiedTransaction();
    mixed.tradeEvents.push({
      ...trade(50, 100, "non-sol-quote-trader"),
      quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
    });
    const config = { solUsdPriceUsd: 100, minimumTradeUsd: 0.01 };
    const baseline = replayHistoricalCoin({
      mint, transactions: [original], launchBlockTime: 0, decodeComplete: true
    }, config);
    const withOtherQuote = replayHistoricalCoin({
      mint, transactions: [mixed], launchBlockTime: 0, decodeComplete: true
    }, config);
    expect(withOtherQuote.outcome?.grossFinalReturnPct).toBeCloseTo(baseline.outcome!.grossFinalReturnPct, 8);
  });
  it("never promotes partial transaction decoding into an eligible setup or labelled outcome", () => {
    const result = replayHistoricalCoin({
      mint, transactions: [verifiedTransaction()], launchBlockTime: 0,
      horizonSeconds: 600, decodeComplete: false,
      decodeReason: "One historical signature exhausted transient retries."
    }, {
      solUsdPriceUsd: 100, minimumTradeUsd: 0.01,
      label: { minFavorableExcursionPct: 20, maxAdverseExcursionPct: 15, roundTripCostPct: 4 }
    });
    expect(result.status).toBe("INCOMPLETE");
    expect(result.decodeReason).toContain("exhausted");
    expect(result.firstSetup).toBeNull();
    expect(result.outcome).toBeNull();
    expect(result.snapshots.every(snapshot => !snapshot.setupEligible)).toBe(true);
  });

  it("keeps a negative reserve-price result unlabelled when risk evidence is incomplete", () => {
    const result = replayHistoricalCoin({
      mint, transactions: [verifiedTransaction()], launchBlockTime: 0, decodeComplete: true
    }, {
      solUsdPriceUsd: 100, minimumTradeUsd: 0.01,
      label: { minFavorableExcursionPct: 20, maxAdverseExcursionPct: 15, roundTripCostPct: 20 }
    });
    expect(result.outcome?.grossFinalReturnPct).toBeGreaterThan(0);
    expect(result.outcome?.netFinalReturnPct).toBeLessThan(0);
    expect(result.outcome?.label).toBe("UNKNOWN");
    expect(result.outcome?.labelReason).toContain("complete holder/cluster evidence were not cleared");
  });

  it("does not assign a profitability label without an explicit round-trip cost", () => {
    const result = replayHistoricalCoin({
      mint, transactions: [verifiedTransaction()], launchBlockTime: 0, decodeComplete: true
    }, { solUsdPriceUsd: 100, minimumTradeUsd: 0.01 });
    expect(result.outcome?.label).toBe("UNKNOWN");
    expect(result.outcome?.netFinalReturnPct).toBeNull();
  });
  it("reports net expectancy, profit factor and drawdown on chronological holdout candidates", () => {
    const replays = Array.from({ length: 60 }, (_, index) => {
      const positive = index % 2 === 0;
      const launchBlockTime = index;
      return {
        mint: uniqueMint(index), launchBlockTime, horizonSeconds: 600, decodeComplete: true,
        decodeReason: null, verifiedTransactionCount: 10, verifiedTradeCount: 10,
        snapshots: [], firstSetup: {
          pullbackVolumeVsImpulsePct: positive ? 10 : 80,
          reclaimVolumeVsPullbackPct: positive ? 200 : 50
        },
        outcome: {
          entryAt: launchBlockTime + 10, entryPriceQuotePerToken: 1,
          maxFavorableExcursionPct: positive ? 30 : 2,
          maxAdverseExcursionPct: positive ? 5 : 30,
          grossFinalReturnPct: positive ? 20 : -15,
          netFinalReturnPct: positive ? 15 : -10,
          roundTripCostPct: 5, label: positive ? "SUCCESS" : "FAILURE",
          labelReason: "Synthetic calibration fixture"
        },
        status: "COMPLETE"
      } as unknown as import("../src/strategy/historical-replay.js").HistoricalCoinReplay;
    });
    const result = calibrateVolumeThresholds(replays);
    expect(result.status).toBe("CALIBRATION_CANDIDATE");
    expect(result.recommended?.training).toMatchObject({
      winRate: 1, expectancyNetPct: 15, profitFactor: null
    });
    expect(result.recommended?.holdout).toMatchObject({
      winRate: 1, expectancyNetPct: 15, profitFactor: null
    });
    expect(result.recommended?.holdout.maxDrawdownPct).toBe(0);
  });

  it("excludes labelled-looking rows whose full replay lifecycle is incomplete", () => {
    const replays = Array.from({ length: 60 }, (_, index) => ({
      mint: uniqueMint(index + 60), launchBlockTime: index, horizonSeconds: 600, decodeComplete: true,
      decodeReason: null, verifiedTransactionCount: 10, verifiedTradeCount: 10,
      snapshots: [], firstSetup: {
        pullbackVolumeVsImpulsePct: 10,
        reclaimVolumeVsPullbackPct: 200
      },
      outcome: {
        entryAt: index + 10, entryPriceQuotePerToken: 1,
        maxFavorableExcursionPct: 30, maxAdverseExcursionPct: 5,
        grossFinalReturnPct: 20, netFinalReturnPct: 15,
        roundTripCostPct: 5, label: "SUCCESS" as const,
        labelReason: "Intentionally incomplete synthetic fixture"
      },
      status: "EXIT_EVIDENCE_INCOMPLETE" as const
    })) as unknown as import("../src/strategy/historical-replay.js").HistoricalCoinReplay[];
    const result = calibrateVolumeThresholds(replays);
    expect(result.status).toBe("INSUFFICIENT_SAMPLE");
    expect(result.labeledCoins).toBe(0);
    expect(result.recommended).toBeNull();
  });

  it("rejects a volume threshold that does not generalize to positive net holdout returns", () => {
    const replays = Array.from({ length: 60 }, (_, index) => {
      const positive = index % 2 === 0;
      const holdout = index >= 42;
      const launchBlockTime = index;
      return {
        mint: uniqueMint(index), launchBlockTime, horizonSeconds: 600, decodeComplete: true,
        decodeReason: null, verifiedTransactionCount: 10, verifiedTradeCount: 10,
        snapshots: [], firstSetup: {
          pullbackVolumeVsImpulsePct: positive ? 10 : 80,
          reclaimVolumeVsPullbackPct: positive ? 200 : 50
        },
        outcome: {
          entryAt: launchBlockTime + 10, entryPriceQuotePerToken: 1,
          maxFavorableExcursionPct: 30, maxAdverseExcursionPct: 5,
          grossFinalReturnPct: 20,
          netFinalReturnPct: holdout ? -10 : (positive ? 15 : -10),
          roundTripCostPct: 5, label: positive ? "SUCCESS" : "FAILURE",
          labelReason: "Synthetic holdout failure fixture"
        },
        status: "COMPLETE"
      } as unknown as import("../src/strategy/historical-replay.js").HistoricalCoinReplay;
    });
    expect(calibrateVolumeThresholds(replays).status).toBe("NO_GENERALIZATION");
    expect(calibrateVolumeThresholds(replays).recommended).toBeNull();
  });

  it("refuses to recommend volume thresholds from a small sample of unique launches", () => {
    const replays = Array.from({ length: 4 }, (_, index) => replayHistoricalCoin({
      mint: uniqueMint(index + 180), transactions: [verifiedTransaction()], launchBlockTime: index,
      decodeComplete: true
    }, {
      solUsdPriceUsd: 100,
      label: { minFavorableExcursionPct: 20, maxAdverseExcursionPct: 15, roundTripCostPct: 4 }
    }));
    const calibration = calibrateVolumeThresholds(replays);
    expect(calibration.status).toBe("INSUFFICIENT_SAMPLE");
    expect(calibration.recommended).toBeNull();
  });
  it("hydrates JSON-safe archived base units back into bigint Pump event values", () => {
    const raw = JSON.parse(JSON.stringify({
      ...verifiedTransaction(), source: "HISTORICAL_BACKFILL"
    }, (_key, value) => typeof value === "bigint" ? value.toString() : value));
    const hydrated = hydrateArchivedVerifiedTransaction(raw);
    expect(hydrated.tradeEvents[0]!.timestamp).toBe(0n);
    expect(hydrated.tradeEvents[0]!.virtualSolReserves).toBe(1_000_000_000_000n);
    expect(hydrated.createEvents[0]!.virtualTokenReserves).toBe(1_000_000_000_000n);
  });

  it("rejects a transaction whose archived Pump event mint differs from its transaction mint", () => {
    const raw = JSON.parse(JSON.stringify({
      ...verifiedTransaction(), source: "HISTORICAL_BACKFILL"
    }, (_key, value) => typeof value === "bigint" ? value.toString() : value));
    raw.tradeEvents[0].mint = key;
    expect(() => hydrateArchivedVerifiedTransaction(raw)).toThrow(/mint does not match/);
  });

  it("keeps coins launched in the same second together across the chronological holdout boundary", () => {
    const coins = [
      { mint: "a", launchBlockTime: 1 },
      { mint: "b", launchBlockTime: 2 },
      { mint: "c", launchBlockTime: 2 },
      { mint: "d", launchBlockTime: 3 },
      { mint: "e", launchBlockTime: 4 }
    ];
    const { training, holdout } = splitChronologicalCalibrationCoins(coins, 0.6);
    expect(training.map(coin => coin.mint)).toEqual(["a", "b", "c"]);
    expect(holdout.map(coin => coin.mint)).toEqual(["d", "e"]);
    expect(Math.max(...training.map(coin => coin.launchBlockTime)))
      .toBeLessThan(Math.min(...holdout.map(coin => coin.launchBlockTime)));
  });

  it("does not create a false chronological holdout when every coin has the same launch timestamp", () => {
    const coins = Array.from({ length: 4 }, (_, index) => ({
      mint: String(index), launchBlockTime: 100
    }));
    const { training, holdout } = splitChronologicalCalibrationCoins(coins);
    expect(training).toHaveLength(0);
    expect(holdout).toHaveLength(4);
  });

  it("rejects duplicate mints so one launch cannot leak across training and holdout", () => {
    expect(() => splitChronologicalCalibrationCoins([
      { mint: "same-launch", launchBlockTime: 100 },
      { mint: "same-launch", launchBlockTime: 200 }
    ])).toThrow(/Duplicate mint/);
    expect(() => splitChronologicalCalibrationCoins([
      { mint: "same-launch", launchBlockTime: 100 },
      { mint: " same-launch ", launchBlockTime: 200 }
    ])).toThrow(/Duplicate mint/);
  });

  it("rejects invalid launch timestamps before sorting calibration partitions", () => {
    for (const launchBlockTime of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => splitChronologicalCalibrationCoins([
        { mint: "valid", launchBlockTime: 10 },
        { mint: "invalid", launchBlockTime }
      ])).toThrow(/non-negative integer launch timestamp/);
    }
  });

  it("rejects missing mint identities in calibration input", () => {
    expect(() => splitChronologicalCalibrationCoins([
      { mint: "valid", launchBlockTime: 10 },
      { mint: "   ", launchBlockTime: 20 }
    ])).toThrow(/non-empty mint identity/);
  });

  it("rejects invalid chronological training fractions", () => {
    expect(() => splitChronologicalCalibrationCoins([], 0)).toThrow(/Training fraction/);
    expect(() => splitChronologicalCalibrationCoins([], 1)).toThrow(/Training fraction/);
  });

});

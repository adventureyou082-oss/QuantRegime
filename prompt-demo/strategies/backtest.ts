import type { Bar, MacroBar, SectorBar } from './indicators.js';
import { sma, adx } from './indicators.js';
import type { Signals } from './compute.js';
import {
  computeMetrics,
  buildBuyAndHoldEquity,
  computeBuyAndHoldMetrics,
} from './metrics.js';
import type { Metrics } from './metrics.js';
import { generateWarnings } from './warnings.js';
import type { Warning } from './warnings.js';

export interface BacktestConfig {
  initialCapital: number;
  riskPerTrade: number;
  maxConcurrentPositions: number;
  commission: number;
  slippageBps: number;
  allowShorts: boolean;
  compounding: boolean;
}

export const DEFAULT_CONFIG: BacktestConfig = {
  initialCapital: 5000,
  riskPerTrade: 0.015,
  maxConcurrentPositions: 3,
  commission: 0,
  slippageBps: 5,
  allowShorts: false,
  compounding: true,
};

export interface BacktestTrade {
  id: number;
  side: 'long' | 'short';
  entryTime: number;
  exitTime: number;
  entryPrice: number;   // actual fill: next-bar open + slippage
  exitPrice: number;    // actual fill: next-bar open - slippage
  shares: number;
  pnl: number;
  pnlPct: number;
  rMultiple: number;
  outcome: 'win' | 'loss' | 'time-stop';
  reason: string;
  durationBars: number;
  tradeHigh: number;    // highest high during the open trade (for what-if simulation)
  tradeLow: number;     // lowest low during the open trade (for what-if simulation)
  regime: 'bull' | 'bear' | 'chop';
  context: {
    macro: MacroBar | null;
    sectors: SectorBar | null;
  };
}

export interface EquityPoint {
  time: number;
  equity: number;
  drawdownPct: number;
}

export interface ComparisonSide {
  totalReturn: number;
  cagr: number;
  sharpe: number | null;
  maxDD: number;
}

export interface BacktestResult {
  equityCurve: EquityPoint[];
  bhEquityCurve: EquityPoint[];
  trades: BacktestTrade[];
  metrics: Metrics;
  comparison: { strategy: ComparisonSide; buyAndHold: ComparisonSide };
  warnings: Warning[];
  config: BacktestConfig;
}

interface PreparedTrade {
  entryFillIdx: number;  // bar index of actual fill (signal bar + 1)
  exitFillIdx: number;
  entryFill: number;     // bars[entryFillIdx].open * (1 + slip)
  exitFill: number;      // bars[exitFillIdx].open * (1 - slip)
  riskPerShare: number;
  sig: Signals['trades'][0];
  exitReason: string;
}

interface OpenPosition {
  prep: PreparedTrade;
  shares: number;
  costBasis: number;
  riskDollars: number;
  highSoFar: number;
  lowSoFar: number;
}

// No-lookahead guarantee: all entry and exit fills use bars[signalBarIdx + 1].open.
// Signal generation (compute.ts) uses only bars[0..signalBarIdx], so the fill price
// is strictly data that was not available when the signal fired.
export function runBacktest(
  bars: Bar[],
  signals: Signals,
  configOverrides: Partial<BacktestConfig> = {},
): BacktestResult {
  const cfg: BacktestConfig = { ...DEFAULT_CONFIG, ...configOverrides };

  if (bars.length === 0 || signals.trades.length === 0) {
    return buildEmptyResult(bars, cfg);
  }

  const slip = cfg.slippageBps / 10_000;
  const timeToIdx = new Map<number, number>(bars.map((b, i) => [b.time, i]));
  const exitReasonMap = new Map<number, string>(signals.exits.map(e => [e.time, e.reason]));

  // Regime classification arrays (computed once, used to tag each trade)
  const closes  = bars.map(b => b.close);
  const sma200  = sma(closes, 200);
  const adx14   = adx(bars, 14);
  function classifyRegime(idx: number): 'bull' | 'bear' | 'chop' {
    const a = adx14[idx];
    const s = sma200[idx];
    if (!isNaN(a) && a < 20) return 'chop';
    if (!isNaN(s) && closes[idx] > s) return 'bull';
    return 'bear';
  }

  // Convert signal trades → fill events at next-bar open
  const prepared: PreparedTrade[] = [];
  for (const sig of signals.trades) {
    const entryBarIdx = timeToIdx.get(sig.entryTime);
    const exitBarIdx  = timeToIdx.get(sig.exitTime);
    if (entryBarIdx === undefined || exitBarIdx === undefined) continue;

    const entryFillIdx = entryBarIdx + 1;
    const exitFillIdx  = exitBarIdx  + 1;
    if (entryFillIdx >= bars.length || exitFillIdx >= bars.length) continue; // no next bar

    const entryFill = bars[entryFillIdx].open * (1 + slip);
    const exitFill  = bars[exitFillIdx].open  * (1 - slip);

    // Risk per share = entry price - stop loss; floor at 0.5% of entry to prevent division explosion
    const riskPerShare = Math.max(entryFill - sig.sl, entryFill * 0.005);

    prepared.push({
      entryFillIdx, exitFillIdx,
      entryFill, exitFill, riskPerShare,
      sig,
      exitReason: exitReasonMap.get(sig.exitTime) ?? 'Exit',
    });
  }
  prepared.sort((a, b) => a.entryFillIdx - b.entryFillIdx);

  // ── Single pass over bars ──────────────────────────────────────────────────
  let cash = cfg.initialCapital;
  let equity = cfg.initialCapital;
  let activeCount = 0;
  const openPositions: OpenPosition[] = [];
  const btTrades: BacktestTrade[] = [];
  const equityValues: number[] = [];
  const equityCurve: EquityPoint[] = [];
  let peak = cfg.initialCapital;
  let nextPrepIdx = 0;

  for (let i = 0; i < bars.length; i++) {
    // 1. Close positions whose exitFillIdx === i (process exits before entries)
    for (let p = openPositions.length - 1; p >= 0; p--) {
      const pos = openPositions[p];
      if (pos.prep.exitFillIdx !== i) continue;

      openPositions.splice(p, 1);
      activeCount--;

      const proceeds = pos.shares * pos.prep.exitFill - cfg.commission;
      cash += proceeds;
      const pnl = proceeds - pos.costBasis - cfg.commission; // 2× commission total
      const signalBarIdx = pos.prep.entryFillIdx - 1;
      btTrades.push({
        id: btTrades.length + 1,
        side: 'long',
        entryTime: pos.prep.sig.entryTime,
        exitTime:  pos.prep.sig.exitTime,
        entryPrice: pos.prep.entryFill,
        exitPrice:  pos.prep.exitFill,
        shares:     pos.shares,
        pnl,
        pnlPct:     (pos.prep.exitFill - pos.prep.entryFill) / pos.prep.entryFill * 100,
        rMultiple:  pos.riskDollars > 0 ? pnl / pos.riskDollars : 0,
        outcome:    pos.prep.sig.outcome,
        reason:     pos.prep.exitReason,
        durationBars: pos.prep.exitFillIdx - pos.prep.entryFillIdx,
        tradeHigh:  pos.highSoFar,
        tradeLow:   pos.lowSoFar,
        regime:     classifyRegime(signalBarIdx >= 0 ? signalBarIdx : 0),
        context: {
          macro:    bars[signalBarIdx >= 0 ? signalBarIdx : 0].macro    ?? null,
          sectors:  bars[signalBarIdx >= 0 ? signalBarIdx : 0].sectors  ?? null,
        },
      });
    }

    // 2. Open positions whose entryFillIdx === i
    while (nextPrepIdx < prepared.length && prepared[nextPrepIdx].entryFillIdx === i) {
      const prep = prepared[nextPrepIdx++];
      if (activeCount >= cfg.maxConcurrentPositions) continue;

      const capitalBase = cfg.compounding ? equity : cfg.initialCapital;
      const riskDollars = capitalBase * cfg.riskPerTrade;
      const shares = Math.floor(riskDollars / prep.riskPerShare);
      const notional = shares * prep.entryFill;
      const cost = notional + cfg.commission;

      if (shares < 1 || notional < 200 || cash < cost) continue;

      cash -= cost;
      activeCount++;
      openPositions.push({ prep, shares, costBasis: notional, riskDollars, highSoFar: prep.entryFill, lowSoFar: prep.entryFill });
    }

    // 3. Mark to market — also update intra-trade high/low for each open position
    let openValue = 0;
    for (const pos of openPositions) {
      if (bars[i].high > pos.highSoFar) pos.highSoFar = bars[i].high;
      if (bars[i].low  < pos.lowSoFar)  pos.lowSoFar  = bars[i].low;
      openValue += pos.shares * bars[i].close;
    }
    equity = cash + openValue;

    peak = Math.max(peak, equity);
    const drawdownPct = peak > 0 ? (equity - peak) / peak * 100 : 0;
    equityValues.push(equity);
    equityCurve.push({ time: bars[i].time, equity, drawdownPct });
  }

  // Close any still-open positions at last bar's close (end-of-period forced exit)
  const lastBar = bars[bars.length - 1];
  for (const pos of openPositions) {
    const exitFill = lastBar.close * (1 - slip);
    const proceeds = pos.shares * exitFill - cfg.commission;
    cash += proceeds;
    const pnl = proceeds - pos.costBasis - cfg.commission;
    const signalBarIdx = pos.prep.entryFillIdx - 1;
    btTrades.push({
      id: btTrades.length + 1,
      side: 'long',
      entryTime: pos.prep.sig.entryTime,
      exitTime:  lastBar.time,
      entryPrice: pos.prep.entryFill,
      exitPrice:  exitFill,
      shares:     pos.shares,
      pnl,
      pnlPct:     (exitFill - pos.prep.entryFill) / pos.prep.entryFill * 100,
      rMultiple:  pos.riskDollars > 0 ? pnl / pos.riskDollars : 0,
      outcome:    exitFill >= pos.prep.entryFill ? 'win' : 'loss',
      reason:     'End of period',
      durationBars: bars.length - 1 - pos.prep.entryFillIdx,
      tradeHigh:  pos.highSoFar,
      tradeLow:   pos.lowSoFar,
      regime:     classifyRegime(signalBarIdx >= 0 ? signalBarIdx : 0),
      context: {
        macro:    bars[signalBarIdx >= 0 ? signalBarIdx : 0].macro    ?? null,
        sectors:  bars[signalBarIdx >= 0 ? signalBarIdx : 0].sectors  ?? null,
      },
    });
  }

  btTrades.sort((a, b) => a.entryTime - b.entryTime);

  // ── Metrics ────────────────────────────────────────────────────────────────
  const metrics = computeMetrics(
    equityValues,
    cfg.initialCapital,
    bars.length,
    btTrades.map(t => t.pnl),
    btTrades.map(t => t.pnlPct),
    btTrades.map(t => t.rMultiple),
    btTrades.map(t => t.outcome),
    btTrades.map(t => t.durationBars),
  );

  const bhValues  = buildBuyAndHoldEquity(bars, cfg.initialCapital, cfg.slippageBps);
  const bhMetrics = computeBuyAndHoldMetrics(bhValues, cfg.initialCapital, bars.length);

  const bhEquityCurve: EquityPoint[] = [];
  let bhPeak = bhValues[0] ?? cfg.initialCapital;
  for (let i = 0; i < bars.length; i++) {
    bhPeak = Math.max(bhPeak, bhValues[i]);
    const bhDD = bhPeak > 0 ? (bhValues[i] - bhPeak) / bhPeak * 100 : 0;
    bhEquityCurve.push({ time: bars[i].time, equity: bhValues[i], drawdownPct: bhDD });
  }

  const warnings = generateWarnings(metrics, btTrades.length, cfg.commission, cfg.slippageBps);

  return {
    equityCurve,
    bhEquityCurve,
    trades: btTrades,
    metrics,
    comparison: {
      strategy:   { totalReturn: metrics.totalReturn, cagr: metrics.cagr, sharpe: metrics.sharpeRatio, maxDD: metrics.maxDrawdownPct },
      buyAndHold: bhMetrics,
    },
    warnings,
    config: cfg,
  };
}

function buildEmptyResult(bars: Bar[], cfg: BacktestConfig): BacktestResult {
  const flat = bars.map(b => ({ time: b.time, equity: cfg.initialCapital, drawdownPct: 0 }));
  const bhValues = buildBuyAndHoldEquity(bars, cfg.initialCapital, cfg.slippageBps);
  const bhEquityCurve = bhValues.map((equity, i) => ({ time: bars[i].time, equity, drawdownPct: 0 }));
  const emptyMetrics = computeMetrics(
    bars.map(() => cfg.initialCapital), cfg.initialCapital, bars.length, [], [], [], [], [],
  );
  const bhMetrics = bars.length > 0
    ? computeBuyAndHoldMetrics(bhValues, cfg.initialCapital, bars.length)
    : { totalReturn: 0, cagr: 0, sharpe: null, maxDD: 0 };
  return {
    equityCurve: flat, bhEquityCurve, trades: [],
    metrics: emptyMetrics,
    comparison: { strategy: { totalReturn: 0, cagr: 0, sharpe: null, maxDD: 0 }, buyAndHold: bhMetrics },
    warnings: generateWarnings(emptyMetrics, 0, cfg.commission, cfg.slippageBps),
    config: cfg,
  };
}

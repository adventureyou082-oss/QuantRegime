import type { Bar } from './indicators.js';

export interface Metrics {
  totalReturn: number;
  cagr: number;
  sharpeRatio: number | null;
  sortinoRatio: number | null;
  maxDrawdownPct: number;
  maxDrawdownDuration: number;
  winRate: number;
  profitFactor: number | null;
  avgWin: number;
  avgLoss: number;
  avgRMultiple: number;
  expectancy: number;
  totalTrades: number;
  bestTrade: number;
  worstTrade: number;
  avgHoldBars: number;
  exposureTime: number;
  calmarRatio: number | null;
}

function mean(arr: number[]): number {
  return arr.length === 0 ? 0 : arr.reduce((s, v) => s + v, 0) / arr.length;
}

function stdDev(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / (arr.length - 1));
}

export function computeMetrics(
  equityValues: number[],
  initialCapital: number,
  totalBarsInPeriod: number,
  pnls: number[],
  pnlPcts: number[],
  rMultiples: number[],
  outcomes: string[],
  holdBarsArr: number[],
  riskFreeRate = 0.04,
): Metrics {
  const n = equityValues.length;
  const finalEquity = n > 0 ? equityValues[n - 1] : initialCapital;

  const totalReturn = (finalEquity / initialCapital - 1) * 100;
  const cagr = totalBarsInPeriod > 0
    ? ((finalEquity / initialCapital) ** (252 / totalBarsInPeriod) - 1) * 100
    : 0;

  // Daily returns for Sharpe / Sortino
  const dailyReturns: number[] = [];
  for (let i = 1; i < equityValues.length; i++) {
    if (equityValues[i - 1] > 0) dailyReturns.push(equityValues[i] / equityValues[i - 1] - 1);
  }
  const rfDaily = riskFreeRate / 252;
  const excessMean = mean(dailyReturns) - rfDaily;
  const allStd = stdDev(dailyReturns);
  const negStd = stdDev(dailyReturns.filter(r => r < rfDaily));

  const sharpeRatio  = allStd > 0 ? (excessMean / allStd)  * Math.sqrt(252) : null;
  const sortinoRatio = negStd > 0 ? (excessMean / negStd)  * Math.sqrt(252) : null;

  // Max drawdown and duration
  let peak = initialCapital;
  let maxDD = 0;
  let maxDDDuration = 0;
  let ddStartBar = -1;
  for (let i = 0; i < equityValues.length; i++) {
    if (equityValues[i] >= peak) {
      if (ddStartBar >= 0) { maxDDDuration = Math.max(maxDDDuration, i - ddStartBar); ddStartBar = -1; }
      peak = equityValues[i];
    } else {
      if (ddStartBar < 0) ddStartBar = i;
      const dd = peak > 0 ? (peak - equityValues[i]) / peak * 100 : 0;
      if (dd > maxDD) maxDD = dd;
    }
  }
  if (ddStartBar >= 0) maxDDDuration = Math.max(maxDDDuration, equityValues.length - ddStartBar);

  // Trade stats
  const totalTrades = outcomes.length;
  const winRate = totalTrades > 0 ? outcomes.filter(o => o === 'win').length / totalTrades * 100 : 0;

  const winPnls  = pnls.filter((_, i) => outcomes[i] === 'win');
  const lossPnls = pnls.filter((_, i) => outcomes[i] === 'loss');
  const avgWin   = winPnls.length  > 0 ? mean(winPnls)            : 0;
  const avgLoss  = lossPnls.length > 0 ? Math.abs(mean(lossPnls)) : 0;
  const grossWin  = winPnls.reduce((s, v) => s + v, 0);
  const grossLoss = Math.abs(lossPnls.reduce((s, v) => s + v, 0));
  const profitFactor: number | null =
    grossLoss > 0 ? grossWin / grossLoss
    : grossWin > 0 ? Infinity
    : null;

  const avgRMultiple = rMultiples.length > 0 ? mean(rMultiples) : 0;
  const wr = winRate / 100;
  const expectancy = totalTrades > 0 ? wr * avgWin - (1 - wr) * avgLoss : 0;

  const bestTrade  = pnls.length > 0 ? Math.max(...pnls) : 0;
  const worstTrade = pnls.length > 0 ? Math.min(...pnls) : 0;
  const avgHoldBars = holdBarsArr.length > 0 ? mean(holdBarsArr) : 0;

  const totalHoldBars = holdBarsArr.reduce((s, v) => s + v, 0);
  const exposureTime = totalBarsInPeriod > 0 ? totalHoldBars / totalBarsInPeriod * 100 : 0;
  const calmarRatio = maxDD > 0 ? cagr / maxDD : null;

  return {
    totalReturn, cagr, sharpeRatio, sortinoRatio,
    maxDrawdownPct: maxDD, maxDrawdownDuration: maxDDDuration,
    winRate, profitFactor, avgWin, avgLoss, avgRMultiple, expectancy,
    totalTrades, bestTrade, worstTrade, avgHoldBars, exposureTime, calmarRatio,
  };
}

// Simulates buying at display[0].open with slippage and holding to end.
export function buildBuyAndHoldEquity(bars: Bar[], initialCapital: number, slippageBps: number): number[] {
  if (bars.length === 0) return [];
  const slip = slippageBps / 10_000;
  const buyPrice = bars[0].open * (1 + slip);
  const shares = initialCapital / buyPrice;
  return bars.map(b => shares * b.close);
}

export function computeBuyAndHoldMetrics(
  bhValues: number[],
  initialCapital: number,
  totalBars: number,
  riskFreeRate = 0.04,
): { totalReturn: number; cagr: number; sharpe: number | null; maxDD: number } {
  const m = computeMetrics(bhValues, initialCapital, totalBars, [], [], [], [], [], riskFreeRate);
  return { totalReturn: m.totalReturn, cagr: m.cagr, sharpe: m.sharpeRatio, maxDD: m.maxDrawdownPct };
}

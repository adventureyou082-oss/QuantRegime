import { Bar, sma, ema, rsi, atr, highest, roc } from './indicators.js';
import { StrategyType, StrategyParams, mergeParams } from './defaults.js';

export interface Entry { time: number; price: number; reason: string; }
export interface Exit  { time: number; price: number; reason: string; outcome: 'win' | 'loss' | 'time-stop'; }
export interface Trade {
  entryTime: number; exitTime: number;
  entryPrice: number; exitPrice: number;
  tp: number; sl: number;
  pnlPct: number; outcome: 'win' | 'loss' | 'time-stop';
}
export interface Signals {
  entries: Entry[];
  exits:   Exit[];
  trades:  Trade[];
  stats:   { totalTrades: number; winRate: number; avgWin: number; avgLoss: number; profitFactor: number; avgRR: number };
  // Populated by each strategy function for diagnostic output
  conditionCounts?: Record<string, number>;
  indicatorHealth?: Record<string, { valid: number; total: number }>;
  scanBars?: number;
}

type ExitRule = (i: number, ep: number, tp: number, sl: number, held: number) =>
  { exit: boolean; outcome: Trade['outcome']; price: number; reason: string } | null;

function countValid(arr: number[], from: number): number {
  let n = 0;
  for (let i = from; i < arr.length; i++) if (!isNaN(arr[i])) n++;
  return n;
}

// startIdx: first bar index to scan for entries (warm-up bars are [0, startIdx))
function buildTrades(
  bars: Bar[],
  entryCondition: (i: number) => { entry: boolean; reason: string; tp: number; sl: number } | null,
  exitRule: ExitRule,
  startIdx = 0,
): Signals {
  const entries: Entry[] = [];
  const exits:   Exit[]  = [];
  const trades:  Trade[] = [];

  let inTrade = false;
  let entryIdx = 0, entryPrice = 0, tp = 0, sl = 0, barsHeld = 0;

  for (let i = startIdx; i < bars.length; i++) {
    if (inTrade) {
      barsHeld++;
      const result = exitRule(i, entryPrice, tp, sl, barsHeld);
      if (result) {
        exits.push({ time: bars[i].time, price: result.price, reason: result.reason, outcome: result.outcome });
        trades.push({
          entryTime: bars[entryIdx].time, exitTime: bars[i].time,
          entryPrice, exitPrice: result.price, tp, sl,
          pnlPct: ((result.price - entryPrice) / entryPrice) * 100,
          outcome: result.outcome,
        });
        inTrade = false;
      }
    } else {
      const result = entryCondition(i);
      // Fill at next bar's open — signal fires at bar[i] close, execution at bar[i+1] open.
      if (result?.entry && i + 1 < bars.length) {
        inTrade = true;
        entryIdx = i;
        const fillPrice = bars[i + 1].open;
        const shift = fillPrice - bars[i].close;
        entryPrice = fillPrice;
        tp = result.tp + shift;
        sl = result.sl + shift;
        barsHeld = 0;
        entries.push({ time: bars[i].time, price: entryPrice, reason: result.reason });
      }
    }
  }

  const wins    = trades.filter(t => t.outcome === 'win');
  const losses  = trades.filter(t => t.outcome === 'loss');
  const avgWin  = wins.length   ? wins.reduce((s, t)   => s + t.pnlPct, 0) / wins.length   : 0;
  const avgLoss = losses.length ? Math.abs(losses.reduce((s, t) => s + t.pnlPct, 0) / losses.length) : 0;
  const grossWin  = wins.reduce((s, t) => s + t.pnlPct, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnlPct, 0));

  return {
    entries, exits, trades,
    stats: {
      totalTrades: trades.length,
      winRate: trades.length ? wins.length / trades.length : 0,
      avgWin, avgLoss,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
      avgRR: avgLoss > 0 ? avgWin / avgLoss : 0,
    },
  };
}

function trendPullback(bars: Bar[], p: Required<StrategyParams>, startIdx: number): Signals {
  const closes  = bars.map(b => b.close);
  const volumes = bars.map(b => b.volume);
  const sma200  = sma(closes, p.smaFilterPeriod);
  const rsi14   = rsi(closes, p.rsiPeriod);
  const atr14   = atr(bars,   p.atrPeriod);
  const volSma  = sma(volumes, 20);

  const scanBars    = bars.length - startIdx;
  const deepThr     = p.rsiEntryThreshold;       // 35 — at least 1 prior bar must touch this
  const entryWindow = p.rsiEntryThreshold + 5;   // 40 — current RSI must still be below this
  let aboveSma = 0, rsiPullback = 0, aboveFloor = 0, volOk = 0;

  // Count conditions over ALL display bars, independent of trade state.
  for (let i = startIdx; i < bars.length; i++) {
    if (i < 2 || isNaN(sma200[i]) || isNaN(rsi14[i]) || isNaN(rsi14[i-1]) || isNaN(rsi14[i-2]) || isNaN(atr14[i]) || isNaN(volSma[i])) continue;
    const c1 = closes[i] > sma200[i];
    const c2 = rsi14[i] < entryWindow && (rsi14[i-1] < deepThr || rsi14[i-2] < deepThr);
    const c3 = closes[i] > Math.min(bars[i].low, bars[i-1].low, bars[i-2].low) * 1.002;
    const c4 = volumes[i] >= volSma[i] * p.volumeMultiplier;
    if (c1) aboveSma++;
    if (c1 && c2) rsiPullback++;
    if (c1 && c2 && c3) aboveFloor++;
    if (c4) volOk++;
  }

  const result = buildTrades(
    bars,
    (i) => {
      if (i < 2 || isNaN(sma200[i]) || isNaN(rsi14[i]) || isNaN(rsi14[i-1]) || isNaN(rsi14[i-2]) || isNaN(atr14[i]) || isNaN(volSma[i])) return null;
      const c1 = closes[i] > sma200[i];
      const c2 = rsi14[i] < entryWindow && (rsi14[i-1] < deepThr || rsi14[i-2] < deepThr);
      const c3 = closes[i] > Math.min(bars[i].low, bars[i-1].low, bars[i-2].low) * 1.002;
      const c4 = volumes[i] >= volSma[i] * p.volumeMultiplier;
      if (!(c1 && c2 && c3 && c4)) return null;
      const tp    = closes[i] + p.tpAtrMultiplier * atr14[i];
      const sl    = closes[i] - p.slAtrMultiplier  * atr14[i];
      const depth = Math.min(rsi14[i-1], rsi14[i-2]);
      return { entry: true, reason: `RSI pullback (rsi=${rsi14[i].toFixed(1)}, depth=${depth.toFixed(1)})`, tp, sl };
    },
    (i, ep, tp, sl, held) => {
      const c = bars[i].close;
      if (c >= tp)              return { exit: true, outcome: 'win',       price: tp, reason: 'TP hit' };
      if (c <= sl)              return { exit: true, outcome: 'loss',      price: sl, reason: 'SL hit' };
      if (held >= p.timeStopBars) return { exit: true, outcome: 'time-stop', price: c,  reason: `Time stop (${held}d)` };
      return null;
    },
    startIdx,
  );

  result.scanBars = scanBars;
  result.conditionCounts = {
    [`close > SMA(${p.smaFilterPeriod})`]: aboveSma,
    [`RSI(${p.rsiPeriod}) < ${entryWindow} & touched ${deepThr}`]: rsiPullback,
    'Close > 3-bar low + 0.2%': aboveFloor,
    [`Volume >= ${p.volumeMultiplier}x avg`]: volOk,
  };
  result.indicatorHealth = {
    [`SMA(${p.smaFilterPeriod})`]: { valid: countValid(sma200, startIdx), total: scanBars },
    [`RSI(${p.rsiPeriod})`]:       { valid: countValid(rsi14,  startIdx), total: scanBars },
    [`ATR(${p.atrPeriod})`]:       { valid: countValid(atr14,  startIdx), total: scanBars },
    'VolSMA(20)':                  { valid: countValid(volSma, startIdx), total: scanBars },
  };
  return result;
}

function breakout(bars: Bar[], p: Required<StrategyParams>, startIdx: number): Signals {
  const closes  = bars.map(b => b.close);
  const volumes = bars.map(b => b.volume);
  const close_n = highest(closes, p.breakoutPeriod);
  const volSma  = sma(volumes, 20);
  const atr14   = atr(bars, p.atrPeriod);

  const scanBars = bars.length - startIdx;
  let breakoutFired = 0, volOk = 0;
  let trailStop = 0;

  // Count conditions over ALL display bars, independent of trade state.
  for (let i = startIdx; i < bars.length; i++) {
    if (i < 1 || isNaN(close_n[i-1]) || isNaN(volSma[i]) || isNaN(atr14[i])) continue;
    const c1 = closes[i] > close_n[i-1];
    const c2 = volumes[i] >= volSma[i] * p.volumeMultiplier;
    if (c1) breakoutFired++;
    if (c1 && c2) volOk++;
  }

  const result = buildTrades(
    bars,
    (i) => {
      if (i < 1 || isNaN(close_n[i-1]) || isNaN(volSma[i]) || isNaN(atr14[i])) return null;
      const c1 = closes[i] > close_n[i-1];
      const c2 = volumes[i] >= volSma[i] * p.volumeMultiplier;
      if (!(c1 && c2)) return null;
      const sl = closes[i] - p.trailAtrMultiplier * atr14[i];
      trailStop = sl;
      return { entry: true, reason: `Breakout (${p.breakoutPeriod}d high)`, tp: Infinity, sl };
    },
    (i, ep, tp, sl, held) => {
      const c = bars[i].close;
      if (!isNaN(atr14[i])) trailStop = Math.max(trailStop, c - p.trailAtrMultiplier * atr14[i]);
      if (c <= trailStop)           return { exit: true, outcome: c > ep ? 'win' : 'loss',      price: trailStop, reason: 'Trail stop' };
      if (held >= p.timeStopBars)   return { exit: true, outcome: c > ep ? 'win' : 'time-stop', price: c,         reason: `Time stop (${held}d)` };
      return null;
    },
    startIdx,
  );

  result.scanBars = scanBars;
  result.conditionCounts = {
    [`close > ${p.breakoutPeriod}d highest close`]: breakoutFired,
    [`Volume >= ${p.volumeMultiplier}x avg`]: volOk,
  };
  result.indicatorHealth = {
    [`Highest(${p.breakoutPeriod})`]: { valid: countValid(close_n, startIdx), total: scanBars },
    [`ATR(${p.atrPeriod})`]:         { valid: countValid(atr14,   startIdx), total: scanBars },
    'VolSMA(20)':                     { valid: countValid(volSma,  startIdx), total: scanBars },
  };
  return result;
}

function meanReversion(bars: Bar[], p: Required<StrategyParams>, startIdx: number): Signals {
  const closes = bars.map(b => b.close);
  const sma200 = sma(closes, p.smaFilterPeriod);
  const rsi2   = rsi(closes, p.rsiPeriod);
  const atr14  = atr(bars,   p.atrPeriod);

  const scanBars = bars.length - startIdx;
  let aboveSma = 0, rsiOversold = 0;

  // Pre-pass: count conditions independent of trade state (avoids inTrade-skip deflation).
  for (let i = startIdx; i < bars.length; i++) {
    if (isNaN(sma200[i]) || isNaN(rsi2[i]) || isNaN(atr14[i])) continue;
    const c1 = closes[i] > sma200[i];
    const c2 = rsi2[i] < p.rsiEntryThreshold;
    if (c1) aboveSma++;
    if (c1 && c2) rsiOversold++;
  }

  const result = buildTrades(
    bars,
    (i) => {
      if (isNaN(sma200[i]) || isNaN(rsi2[i]) || isNaN(atr14[i])) return null;
      const c1 = closes[i] > sma200[i];
      const c2 = rsi2[i] < p.rsiEntryThreshold;
      if (!(c1 && c2)) return null;
      const sl = closes[i] - p.slAtrMultiplier * atr14[i];
      return { entry: true, reason: `RSI(${p.rsiPeriod}) oversold (${rsi2[i].toFixed(1)})`, tp: Infinity, sl };
    },
    (i, ep, tp, sl, held) => {
      const rsiVal = rsi2[i];
      const c = bars[i].close;
      if (!isNaN(rsiVal) && rsiVal > p.rsiExitThreshold) return { exit: true, outcome: c > ep ? 'win' : 'loss', price: c, reason: `RSI overbought (${rsiVal.toFixed(1)})` };
      if (c <= sl)                return { exit: true, outcome: 'loss',      price: sl, reason: 'SL hit' };
      if (held >= p.timeStopBars) return { exit: true, outcome: c > ep ? 'win' : 'time-stop', price: c, reason: `Time stop (${held}d)` };
      return null;
    },
    startIdx,
  );

  result.scanBars = scanBars;
  result.conditionCounts = {
    [`close > SMA(${p.smaFilterPeriod})`]: aboveSma,
    [`RSI(${p.rsiPeriod}) < ${p.rsiEntryThreshold}`]: rsiOversold,
  };
  return result;
}

function momentum(bars: Bar[], p: Required<StrategyParams>, startIdx: number): Signals {
  const closes = bars.map(b => b.close);
  const smaFast = sma(closes, p.emaFilterPeriod);
  const smaSlow = sma(closes, p.smaFilterPeriod);
  const roc20   = roc(closes, p.rocPeriod);
  const atr14   = atr(bars, p.atrPeriod);

  const scanBars = bars.length - startIdx;
  let rocFired = 0, aboveBoth = 0;

  // Pre-pass: count conditions independent of trade state (avoids inTrade-skip deflation).
  for (let i = startIdx; i < bars.length; i++) {
    if (isNaN(smaFast[i]) || isNaN(smaSlow[i]) || isNaN(roc20[i]) || isNaN(atr14[i])) continue;
    const c1 = roc20[i] > p.rocThreshold;
    const c2 = closes[i] > smaFast[i] && closes[i] > smaSlow[i];
    if (c1) rocFired++;
    if (c1 && c2) aboveBoth++;
  }

  const result = buildTrades(
    bars,
    (i) => {
      if (isNaN(smaFast[i]) || isNaN(smaSlow[i]) || isNaN(roc20[i]) || isNaN(atr14[i])) return null;
      const c1 = roc20[i] > p.rocThreshold;
      const c2 = closes[i] > smaFast[i] && closes[i] > smaSlow[i];
      if (!(c1 && c2)) return null;
      const sl = closes[i] - p.slAtrMultiplier * atr14[i];
      return { entry: true, reason: `Momentum ROC(${p.rocPeriod}) ${roc20[i].toFixed(1)}%`, tp: Infinity, sl };
    },
    (i, ep, tp, sl, held) => {
      const c = bars[i].close;
      if (!isNaN(roc20[i]) && roc20[i] < 0) return { exit: true, outcome: c > ep ? 'win' : 'loss', price: c, reason: 'ROC < 0' };
      if (c <= sl) return { exit: true, outcome: 'loss', price: sl, reason: 'SL hit' };
      return null;
    },
    startIdx,
  );

  result.scanBars = scanBars;
  result.conditionCounts = {
    [`ROC(${p.rocPeriod}) > ${p.rocThreshold}%`]: rocFired,
    [`close > SMA(${p.emaFilterPeriod}) & SMA(${p.smaFilterPeriod})`]: aboveBoth,
  };
  return result;
}

function volatilityBreakout(bars: Bar[], p: Required<StrategyParams>, startIdx: number): Signals {
  const closes = bars.map(b => b.close);
  const opens  = bars.map(b => b.open);
  const atr14  = atr(bars, p.atrPeriod);

  const scanBars = bars.length - startIdx;
  let fired = 0;

  // Pre-pass: count conditions independent of trade state (avoids inTrade-skip deflation).
  for (let i = startIdx; i < bars.length; i++) {
    if (i < 1 || isNaN(atr14[i-1]) || isNaN(atr14[i])) continue;
    const c1 = closes[i] > opens[i] + p.volBreakoutMultiplier * atr14[i-1];
    if (c1) fired++;
  }

  const result = buildTrades(
    bars,
    (i) => {
      if (i < 1 || isNaN(atr14[i-1]) || isNaN(atr14[i])) return null;
      const c1 = closes[i] > opens[i] + p.volBreakoutMultiplier * atr14[i-1];
      if (!c1) return null;
      const tp = closes[i] + p.tpAtrMultiplier * atr14[i];
      const sl = closes[i] - p.slAtrMultiplier  * atr14[i];
      return { entry: true, reason: `Vol breakout (${p.volBreakoutMultiplier} ATR)`, tp, sl };
    },
    (i, ep, tp, sl, held) => {
      const c = bars[i].close;
      if (c >= tp)              return { exit: true, outcome: 'win',       price: tp, reason: 'TP hit' };
      if (c <= sl)              return { exit: true, outcome: 'loss',      price: sl, reason: 'SL hit' };
      if (held >= p.timeStopBars) return { exit: true, outcome: c > ep ? 'win' : 'time-stop', price: c, reason: `Time stop (${held}d)` };
      return null;
    },
    startIdx,
  );

  result.scanBars = scanBars;
  result.conditionCounts = {
    [`close > open + ${p.volBreakoutMultiplier} ATR`]: fired,
  };
  return result;
}

export function printDiagnostic(
  ticker: string,
  userPeriod: string,
  strategy: string,
  bars: Bar[],
  displayStartIdx: number,
  signals: Signals,
): void {
  const scanBars   = bars.length - displayStartIdx;
  const warmupBars = displayStartIdx;
  const startDate  = bars[displayStartIdx] ? new Date(bars[displayStartIdx].time * 1000).toISOString().slice(0, 10) : '?';
  const endDate    = bars.at(-1)           ? new Date(bars.at(-1)!.time * 1000).toISOString().slice(0, 10) : '?';
  const pct = (n: number) => scanBars > 0 ? `(${(n / scanBars * 100).toFixed(0)}%)` : '';

  const wins      = signals.trades.filter(t => t.outcome === 'win').length;
  const losses    = signals.trades.filter(t => t.outcome === 'loss').length;
  const timeStops = signals.trades.filter(t => t.outcome === 'time-stop').length;

  const lines = [
    '━━━ STRATEGY DIAGNOSTIC ━━━',
    `Symbol:        ${ticker}`,
    `Strategy:      ${strategy}`,
    `User period:   ${userPeriod}`,
    '',
    'Data fetch:',
    `  Total bars fetched:  ${bars.length}`,
    `  Warm-up bars:        ${warmupBars}`,
    `  Display/scan bars:   ${scanBars}`,
    `  Date range scanned:  ${startDate} → ${endDate}`,
  ];

  if (signals.indicatorHealth && Object.keys(signals.indicatorHealth).some(k => k.startsWith('VolSMA'))) {
    lines.push(`  Vol SMA(20) basis:     all ${bars.length} fetched bars`);
    lines.push(`  Volume hit rate expected range: 40–50% for liquid ETFs/stocks`);
  }

  if (signals.indicatorHealth) {
    lines.push('', 'Indicator health:');
    for (const [name, { valid, total }] of Object.entries(signals.indicatorHealth)) {
      const ok = valid === total ? '✓' : '✗';
      lines.push(`  ${name.padEnd(20)} ${String(valid).padStart(4)}/${total}  ${ok}`);
    }
  }

  if (signals.conditionCounts) {
    lines.push('', 'Condition hit counts:');
    for (const [label, count] of Object.entries(signals.conditionCounts)) {
      lines.push(`  ${label.padEnd(40)} ${String(count).padStart(4)}/${scanBars}  ${pct(count)}`);
    }
    lines.push(`  ${'All conditions TRUE simultaneously'.padEnd(40)} ${String(signals.entries.length).padStart(4)}/${scanBars}  ${pct(signals.entries.length)}`);
  }

  const avgR = signals.stats.avgRR;
  lines.push(
    '',
    `Result: ${signals.trades.length} trades — ${wins} win, ${losses} loss, ${timeStops} time-stop | avg R ${avgR.toFixed(2)}`,
    '━━━━━━━━━━━━━━━━━━━━━━━━━━━',
  );

  console.log(lines.join('\n'));
}

export function computeSignals(
  bars: Bar[],
  strategy: Exclude<StrategyType, 'none'>,
  overrides: Record<string, unknown>,
  displayStartIdx = 0,
): Signals {
  if (displayStartIdx >= bars.length) {
    return { entries: [], exits: [], trades: [], stats: { totalTrades: 0, winRate: 0, avgWin: 0, avgLoss: 0, profitFactor: 0, avgRR: 0 } };
  }
  const p = mergeParams(strategy, overrides);
  switch (strategy) {
    case 'trend-pullback':     return trendPullback(bars, p, displayStartIdx);
    case 'breakout':           return breakout(bars, p, displayStartIdx);
    case 'mean-reversion':     return meanReversion(bars, p, displayStartIdx);
    case 'momentum':           return momentum(bars, p, displayStartIdx);
    case 'volatility-breakout':return volatilityBreakout(bars, p, displayStartIdx);
  }
}

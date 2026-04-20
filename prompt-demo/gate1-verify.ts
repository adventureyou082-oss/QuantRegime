import YahooFinance from 'yahoo-finance2';
const yf = new YahooFinance();
import { computeSignals } from './strategies/compute.js';
import { runBacktest } from './strategies/backtest.js';
import type { Bar } from './strategies/indicators.js';
import { periodToTradingDays, getMaxLookback, tradingToCalendarDays } from './strategies/period.js';
import { computeDriverAnalysis } from './lib/driver-analysis.js';
import type { BacktestTrade } from './strategies/backtest.js';
import { DEFAULT_VALIDATION_STRATEGY, DEFAULT_VALIDATION_TICKERS } from './strategies/defaults.js';

interface GateResult {
  name: string;
  pass: boolean;
  details: string[];
}

function makeOscillatingBars(count: number): Bar[] {
  return Array.from({ length: count }, (_, i) => {
    const trend = 100 + i * 0.08;
    const wave = Math.sin(i / 4) * 2.4;
    const close = trend + wave;
    return {
      time: 1_700_000_000 + i * 86_400,
      open: close - 0.5,
      high: close + 1.1,
      low: close - 1.1,
      close,
      volume: i % 2 === 0 ? 1_700_000 : 900_000,
    };
  });
}

function makeBarsWithContext(count: number): Bar[] {
  return Array.from({ length: count }, (_, i) => ({
    time: 1_650_000_000 + i * 86_400,
    open: 100 + i * 0.03,
    high: 101 + i * 0.03,
    low: 99 + i * 0.03,
    close: 100 + i * 0.03 + (i % 7 === 0 ? -1.2 : 0.6),
    volume: i % 2 === 0 ? 1_600_000 : 820_000,
    macro: {
      treasury10y: 4.0,
      treasury2y: 4.4,
      yieldCurveSlope: i % 3 === 0 ? 0.6 : -0.1,
      vix: i % 4 === 0 ? 15 : 24,
      fedFunds: 5.25,
      creditSpread: i % 4 === 0 ? 3.8 : 4.6,
      crudeOil: 74,
      unemployment: 3.9,
      cpi: 315,
    },
    sectors: {
      leading: i % 3 === 0 ? 'XLK' : 'XLE',
      laggard: i % 3 === 0 ? 'XLE' : 'XLK',
      breadth: i % 4 === 0 ? 8 : 4,
      relativeStrength: {
        sector: i % 4 === 0 ? 'XLK' : 'XLE',
        rs63d: i % 4 === 0 ? 0.08 : -0.03,
      },
    },
  }));
}

function makeTrade(id: number, bar: Bar, outcome: BacktestTrade['outcome']): BacktestTrade {
  const isWin = outcome === 'win';
  return {
    id,
    side: 'long',
    entryTime: bar.time,
    exitTime: bar.time + 86_400,
    entryPrice: bar.close,
    exitPrice: bar.close * (isWin ? 1.02 : 0.98),
    shares: 10,
    pnl: isWin ? 20 : -20,
    pnlPct: isWin ? 2 : -2,
    rMultiple: isWin ? 1 : -1,
    outcome,
    reason: isWin ? 'TP hit' : 'SL hit',
    durationBars: 1,
    tradeHigh: bar.high,
    tradeLow: bar.low,
    regime: 'bull',
    context: {
      macro: bar.macro ?? null,
      sectors: bar.sectors ?? null,
    },
  };
}

function deterministicChecks(): GateResult[] {
  const out: GateResult[] = [];

  // Test A: period math stays stable.
  const pA = periodToTradingDays('3mo') === 63 && periodToTradingDays('1y') === 252;
  out.push({
    name: 'Deterministic A — Period Mapping',
    pass: pA,
    details: [`3mo=${periodToTradingDays('3mo')}`, `1y=${periodToTradingDays('1y')}`],
  });

  // Test B: breakout should produce entries and react to breakoutPeriod as expected.
  const barsB = makeOscillatingBars(520);
  const startB = 220;
  const base = computeSignals(barsB, 'breakout', {}, startB);
  const faster = computeSignals(barsB, 'breakout', { breakoutPeriod: 10 }, startB);
  const pB = base.entries.length >= 1 && faster.entries.length >= base.entries.length;
  out.push({
    name: 'Deterministic B — Breakout Activity',
    pass: pB,
    details: [
      `default entries=${base.entries.length}`,
      `breakoutPeriod=10 entries=${faster.entries.length}`,
    ],
  });

  // Test C: no-lookahead fill guard — last-bar signal cannot be executed.
  const barsC = makeOscillatingBars(40);
  const forcedSignals = {
    entries: [],
    exits: [],
    trades: [{
      entryTime: barsC.at(-1)!.time,
      exitTime: barsC.at(-1)!.time,
      entryPrice: barsC.at(-1)!.close,
      exitPrice: barsC.at(-1)!.close,
      tp: barsC.at(-1)!.close * 1.01,
      sl: barsC.at(-1)!.close * 0.99,
      pnlPct: 0,
      outcome: 'time-stop' as const,
    }],
    stats: { totalTrades: 1, winRate: 0, avgWin: 0, avgLoss: 0, profitFactor: 0, avgRR: 0 },
  };
  const btC = runBacktest(barsC, forcedSignals, {});
  const pC = btC.trades.length === 0;
  out.push({
    name: 'Deterministic C — No-Lookahead Fill',
    pass: pC,
    details: [`executed trades=${btC.trades.length}`],
  });

  // Test D: driver-analysis guardrail and >30-trades activation.
  const barsD = makeBarsWithContext(420);
  const tooSmallTrades = Array.from({ length: 12 }, (_, i) => makeTrade(i + 1, barsD[250 + i], i % 2 === 0 ? 'win' : 'loss'));
  const tooSmall = computeDriverAnalysis(barsD, tooSmallTrades);

  const largeTrades: BacktestTrade[] = [];
  for (let i = 0; i < 40; i++) {
    largeTrades.push(makeTrade(i + 1, barsD[260 + i], i < 24 ? 'win' : 'loss'));
  }
  const large = computeDriverAnalysis(barsD, largeTrades);

  const pD = tooSmall.insufficientData && !large.insufficientData && large.drivers.filter(d => d.type === 'numeric').length >= 5;
  out.push({
    name: 'Deterministic D — Driver Analysis Guardrails',
    pass: pD,
    details: [
      `small sample blocked=${tooSmall.insufficientData}`,
      `large sample blocked=${large.insufficientData}`,
      `ranked numeric features=${large.drivers.filter(d => d.type === 'numeric').length}`,
    ],
  });

  return out;
}

async function liveMarketInfo(): Promise<void> {
  console.log('\n═══ LIVE INFO (non-gating): 1y sector-ETF breakout baseline ═══');
  try {
    const period = '1y';
    const strategy = DEFAULT_VALIDATION_STRATEGY;
    const displayTradingDays = periodToTradingDays(period);
    const maxLookback = getMaxLookback(strategy);
    const warmup = Math.max(maxLookback, 63) + 20;
    const totalTradingDays = displayTradingDays + warmup;
    const calendarDays = tradingToCalendarDays(totalTradingDays);
    const fetchFrom = new Date(Date.now() - calendarDays * 86_400_000);
    const tickers = ['SPY', ...DEFAULT_VALIDATION_TICKERS];

    for (const ticker of tickers) {
      const r = await yf.chart(ticker, { period1: fetchFrom, period2: new Date(), interval: '1d' }, { validateResult: false });
      const allData = (r.quotes ?? [])
        .filter(q => q.open != null && q.high != null && q.low != null && q.close != null)
        .map(q => ({
          time: Math.floor(q.date.getTime() / 1000),
          open: q.open as number,
          high: q.high as number,
          low: q.low as number,
          close: q.close as number,
          volume: (q.volume ?? 0) as number,
        }));

      const displayStartIdx = Math.max(0, allData.length - displayTradingDays);
      const signals = computeSignals(allData, strategy, {}, displayStartIdx);
      const bt = runBacktest(allData.slice(displayStartIdx), signals, {});
      const rsiVals = signals.entries
        .map(e => {
          const m = e.reason.match(/rsi=([\d.]+)/);
          return m ? parseFloat(m[1]) : null;
        })
        .filter((v): v is number => v !== null);
      const rsiMin = rsiVals.length ? Math.min(...rsiVals) : null;
      const rsiMean = rsiVals.length ? rsiVals.reduce((a, b) => a + b, 0) / rsiVals.length : null;
      const rsiMax = rsiVals.length ? Math.max(...rsiVals) : null;
      const pf = bt.metrics.profitFactor;
      const pfStr = pf === null ? 'null' : Number.isFinite(pf) ? pf.toFixed(2) : 'Infinity';

      console.log(
        `${ticker} | strategy=${strategy} | period=${period} | trades=${bt.trades.length} | winRate=${bt.metrics.winRate.toFixed(1)}% | ` +
        `sharpe=${bt.metrics.sharpeRatio?.toFixed(2) ?? 'null'} | pf=${pfStr} | ` +
        `RSI(min/mean/max)=${rsiMin?.toFixed(1) ?? 'n/a'}/${rsiMean?.toFixed(1) ?? 'n/a'}/${rsiMax?.toFixed(1) ?? 'n/a'}`
      );
    }
    console.log('Note: live-market stats are informational and do not fail the deterministic gate.');
  } catch (err) {
    console.log(`Live info skipped: ${String(err)}`);
  }
}

async function runAllTests(): Promise<void> {
  console.log('═══ Gate 1 Verification (Deterministic + Live Info) ═══');
  const checks = deterministicChecks();
  let passCount = 0;
  for (const chk of checks) {
    if (chk.pass) passCount++;
    console.log(`\n${chk.name}: ${chk.pass ? 'PASS ✓' : 'FAIL ✗'}`);
    for (const d of chk.details) console.log(`  - ${d}`);
  }

  await liveMarketInfo();

  const allPass = passCount === checks.length;
  console.log(`\n${'═'.repeat(48)}`);
  console.log(`DETERMINISTIC GATE OVERALL: ${allPass ? 'PASS ✓ — safe to proceed' : 'FAIL ✗ — investigate before proceeding'}`);
  console.log(`${'═'.repeat(48)}`);
}

runAllTests().catch(console.error);

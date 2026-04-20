import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { runBacktest, DEFAULT_CONFIG } from '../../prompt-demo/strategies/backtest.js';
import { computeMetrics, buildBuyAndHoldEquity } from '../../prompt-demo/strategies/metrics.js';
import { generateWarnings } from '../../prompt-demo/strategies/warnings.js';
import type { Bar } from '../../prompt-demo/strategies/indicators.js';
import type { Signals } from '../../prompt-demo/strategies/compute.js';

// ── Helpers ────────────────────────────────────────────────────────────────

function makeBar(i: number, close: number, open?: number): Bar {
  return { time: 1_700_000_000 + i * 86_400, open: open ?? close, high: close + 1, low: close - 1, close, volume: 1_000_000 };
}

function makeSignals(trades: Signals['trades']): Signals {
  const entries = trades.map(t => ({ time: t.entryTime, price: t.entryPrice, reason: 'test' }));
  const exits   = trades.map(t => ({ time: t.exitTime,  price: t.exitPrice,  reason: 'TP hit', outcome: t.outcome }));
  return {
    entries, exits, trades,
    stats: { totalTrades: trades.length, winRate: 0, avgWin: 0, avgLoss: 0, profitFactor: 0, avgRR: 0 },
  };
}

// ── runBacktest: empty signals ─────────────────────────────────────────────

describe('runBacktest: empty inputs', () => {
  test('empty bars returns empty result without throwing', () => {
    const r = runBacktest([], makeSignals([]), {});
    assert.strictEqual(r.trades.length, 0);
    assert.strictEqual(r.equityCurve.length, 0);
  });

  test('empty signals returns flat equity curve at initialCapital', () => {
    const bars = Array.from({ length: 10 }, (_, i) => makeBar(i, 100));
    const r = runBacktest(bars, makeSignals([]), { initialCapital: 5000 });
    assert.strictEqual(r.trades.length, 0);
    assert.strictEqual(r.equityCurve.length, 10);
    assert.ok(r.equityCurve.every(p => p.equity === 5000), 'equity should stay flat with no trades');
  });
});

// ── runBacktest: fill prices (no-lookahead guarantee) ─────────────────────

describe('runBacktest: next-bar-open fill prices', () => {
  test('entry fills at bar[signalIdx+1].open + slippage, exit at bar[exitIdx+1].open - slippage', () => {
    // 10 bars. Signal fires at bar 2 (entry), exit fires at bar 5.
    // Bar 3 open = 110 (entry fill), bar 6 open = 120 (exit fill).
    const bars: Bar[] = [
      makeBar(0, 100, 100),
      makeBar(1, 100, 100),
      makeBar(2, 100, 100), // signal bar (entry)
      makeBar(3, 110, 110), // fill bar — open = 110
      makeBar(4, 115, 115),
      makeBar(5, 120, 120), // signal bar (exit)
      makeBar(6, 125, 125), // fill bar — open = 125
      makeBar(7, 125, 125),
      makeBar(8, 125, 125),
      makeBar(9, 125, 125),
    ];
    const sig = {
      entryTime: bars[2].time, exitTime: bars[5].time,
      entryPrice: 100, exitPrice: 120,
      tp: 130, sl: 90, pnlPct: 20, outcome: 'win' as const,
    };
    const slipBps = 10; // 10 bps = 0.1%
    const slip = slipBps / 10_000;

    const r = runBacktest(bars, makeSignals([sig]), { initialCapital: 5000, slippageBps: slipBps, commission: 0, riskPerTrade: 0.02 });
    assert.strictEqual(r.trades.length, 1);

    const t = r.trades[0];
    const expectedEntry = 110 * (1 + slip);
    const expectedExit  = 125 * (1 - slip);
    assert.ok(Math.abs(t.entryPrice - expectedEntry) < 0.001, `entry: got ${t.entryPrice}, want ${expectedEntry}`);
    assert.ok(Math.abs(t.exitPrice  - expectedExit)  < 0.001, `exit: got ${t.exitPrice}, want ${expectedExit}`);
  });

  test('no-lookahead: skips trade when no next bar exists for fill', () => {
    // Signal fires at last bar — no bar[last+1] to fill at
    const bars = Array.from({ length: 5 }, (_, i) => makeBar(i, 100));
    const sig = {
      entryTime: bars[4].time, exitTime: bars[4].time,
      entryPrice: 100, exitPrice: 100,
      tp: 110, sl: 90, pnlPct: 0, outcome: 'time-stop' as const,
    };
    const r = runBacktest(bars, makeSignals([sig]), {});
    assert.strictEqual(r.trades.length, 0, 'trade at last bar should be skipped (no next bar)');
  });
});

// ── runBacktest: position sizing ───────────────────────────────────────────

describe('runBacktest: position sizing', () => {
  test('shares = floor(equity * riskPerTrade / riskPerShare)', () => {
    // equity=5000, riskPerTrade=0.02 → riskDollars=100
    // entryFill=100*(1+0), sl=90 → riskPerShare=10
    // shares = floor(100/10) = 10
    const bars = Array.from({ length: 10 }, (_, i) => makeBar(i, 100, 100));
    const sig = {
      entryTime: bars[2].time, exitTime: bars[7].time,
      entryPrice: 100, exitPrice: 110,
      tp: 120, sl: 90, pnlPct: 10, outcome: 'win' as const,
    };
    const r = runBacktest(bars, makeSignals([sig]), {
      initialCapital: 5000, riskPerTrade: 0.02, slippageBps: 0, commission: 0,
    });
    assert.strictEqual(r.trades.length, 1);
    assert.strictEqual(r.trades[0].shares, 10);
  });

  test('skips trade when shares < 1', () => {
    // Very small capital relative to price → 0 shares
    const bars = Array.from({ length: 10 }, (_, i) => makeBar(i, 10_000, 10_000));
    const sig = {
      entryTime: bars[2].time, exitTime: bars[7].time,
      entryPrice: 10_000, exitPrice: 11_000,
      tp: 12_000, sl: 9_900, pnlPct: 10, outcome: 'win' as const,
    };
    // capital=100, risk=1.5% = $1.50; riskPerShare=100 → shares=0
    const r = runBacktest(bars, makeSignals([sig]), { initialCapital: 100, riskPerTrade: 0.015, slippageBps: 0, commission: 0 });
    assert.strictEqual(r.trades.length, 0);
  });

  test('skips trade when notional < $200', () => {
    // 1 share at $10 = $10 notional → skipped
    const bars = Array.from({ length: 10 }, (_, i) => makeBar(i, 10, 10));
    const sig = {
      entryTime: bars[2].time, exitTime: bars[7].time,
      entryPrice: 10, exitPrice: 11,
      tp: 15, sl: 9, pnlPct: 10, outcome: 'win' as const,
    };
    // capital=50, risk=2%=$1; riskPerShare=1 → shares=1, notional=$10 < 200
    const r = runBacktest(bars, makeSignals([sig]), { initialCapital: 50, riskPerTrade: 0.02, slippageBps: 0, commission: 0 });
    assert.strictEqual(r.trades.length, 0);
  });
});

// ── runBacktest: P&L and equity curve ─────────────────────────────────────

describe('runBacktest: P&L and mark-to-market', () => {
  test('P&L = shares * (exitFill - entryFill) - 2*commission', () => {
    // 10 shares, entry fill=100, exit fill=110, commission=5
    // pnl = 10*(110-100) - 2*5 = 100 - 10 = 90
    const bars = [
      makeBar(0, 100, 100), makeBar(1, 100, 100),
      makeBar(2, 100, 100), // signal
      makeBar(3, 100, 100), // entry fill bar (open=100)
      makeBar(4, 105, 105),
      makeBar(5, 110, 110), // exit signal
      makeBar(6, 110, 110), // exit fill bar (open=110)
      makeBar(7, 110, 110),
    ];
    const sig = {
      entryTime: bars[2].time, exitTime: bars[5].time,
      entryPrice: 100, exitPrice: 110,
      tp: 120, sl: 90, pnlPct: 10, outcome: 'win' as const,
    };
    const r = runBacktest(bars, makeSignals([sig]), {
      initialCapital: 10_000, riskPerTrade: 0.01, slippageBps: 0, commission: 5,
    });
    assert.strictEqual(r.trades.length, 1);
    assert.ok(Math.abs(r.trades[0].pnl - 90) < 1, `expected pnl≈90, got ${r.trades[0].pnl}`);
  });

  test('equity curve length equals bars length', () => {
    const bars = Array.from({ length: 20 }, (_, i) => makeBar(i, 100 + i, 100 + i));
    const sig = {
      entryTime: bars[2].time, exitTime: bars[10].time,
      entryPrice: 102, exitPrice: 110,
      tp: 120, sl: 95, pnlPct: 8, outcome: 'win' as const,
    };
    const r = runBacktest(bars, makeSignals([sig]), { initialCapital: 5000, slippageBps: 0, commission: 0 });
    assert.strictEqual(r.equityCurve.length, 20);
  });

  test('equity rises mark-to-market during open trade', () => {
    // Prices rising 100→110→120. Entry fill at bar 3 open=105, exit at bar 5.
    const bars = [
      makeBar(0, 100, 100), makeBar(1, 100, 100),
      makeBar(2, 100, 100), // signal
      makeBar(3, 105, 105), // entry fill
      makeBar(4, 110, 110), // in trade, close=110 → equity higher than entry
      makeBar(5, 115, 115), // exit signal
      makeBar(6, 120, 120), // exit fill
    ];
    const sig = {
      entryTime: bars[2].time, exitTime: bars[5].time,
      entryPrice: 100, exitPrice: 115,
      tp: 200, sl: 50, pnlPct: 15, outcome: 'win' as const,
    };
    const r = runBacktest(bars, makeSignals([sig]), { initialCapital: 5000, riskPerTrade: 0.1, slippageBps: 0, commission: 0 });
    // At bar 4 (close=110), position is in profit vs entry fill (105)
    const eqBar4 = r.equityCurve[4].equity;
    const eqBar3 = r.equityCurve[3].equity;
    assert.ok(eqBar4 > eqBar3, `equity should increase as price rises: bar3=${eqBar3} bar4=${eqBar4}`);
  });
});

// ── runBacktest: drawdown ──────────────────────────────────────────────────

describe('runBacktest: drawdown', () => {
  test('drawdownPct is 0 when equity is at all-time high', () => {
    const bars = Array.from({ length: 5 }, (_, i) => makeBar(i, 100));
    const r = runBacktest(bars, makeSignals([]), { initialCapital: 5000 });
    assert.ok(r.equityCurve.every(p => p.drawdownPct === 0), 'flat equity → drawdown always 0');
  });

  test('maxDrawdownPct > 0 after a losing trade', () => {
    const bars = [
      makeBar(0, 100, 100), makeBar(1, 100, 100),
      makeBar(2, 100, 100), // entry signal
      makeBar(3, 100, 100), // fill
      makeBar(4,  80,  80), // price drops during trade
      makeBar(5,  80,  80), // exit signal
      makeBar(6,  80,  80), // fill
      makeBar(7,  80,  80),
    ];
    const sig = {
      entryTime: bars[2].time, exitTime: bars[5].time,
      entryPrice: 100, exitPrice: 80,
      tp: 200, sl: 50, pnlPct: -20, outcome: 'loss' as const,
    };
    const r = runBacktest(bars, makeSignals([sig]), { initialCapital: 5000, riskPerTrade: 0.5, slippageBps: 0, commission: 0 });
    assert.ok(r.metrics.maxDrawdownPct > 0, `maxDrawdownPct should be > 0, got ${r.metrics.maxDrawdownPct}`);
  });
});

// ── computeMetrics ─────────────────────────────────────────────────────────

describe('computeMetrics', () => {
  test('totalReturn formula: (final/initial - 1) * 100', () => {
    const equity = [5000, 5250, 5500, 6000];
    const m = computeMetrics(equity, 5000, 4, [], [], [], [], []);
    assert.ok(Math.abs(m.totalReturn - 20) < 0.001, `expected 20%, got ${m.totalReturn}`);
  });

  test('winRate: 2 wins out of 3 trades = 66.67%', () => {
    const outcomes = ['win', 'loss', 'win'];
    const m = computeMetrics([5000, 5100, 5000, 5200], 5000, 4, [100, -100, 200], [2, -2, 4], [1, -0.5, 2], outcomes, [5, 3, 7]);
    assert.ok(Math.abs(m.winRate - 200/3) < 0.01, `expected 66.67%, got ${m.winRate}`);
  });

  test('profitFactor: grossWin / abs(grossLoss)', () => {
    const m = computeMetrics(
      [5000, 5100, 5050, 5150], 5000, 4,
      [100, -50, 100], [2, -1, 2], [1, -0.5, 1],
      ['win', 'loss', 'win'], [5, 3, 5],
    );
    // grossWin=200, grossLoss=50 → profitFactor=4
    assert.ok(m.profitFactor !== null && Math.abs(m.profitFactor - 4) < 0.001);
  });

  test('profitFactor is Infinity when no losses', () => {
    const m = computeMetrics(
      [5000, 5100, 5200], 5000, 3,
      [100, 100], [2, 2], [1, 1], ['win', 'win'], [5, 5],
    );
    assert.strictEqual(m.profitFactor, Infinity);
  });

  test('profitFactor is null when no trades', () => {
    const m = computeMetrics([5000, 5000], 5000, 2, [], [], [], [], []);
    assert.strictEqual(m.profitFactor, null);
  });

  test('expectancy = winRate*avgWin - (1-winRate)*avgLoss', () => {
    // winRate=0.5, avgWin=$200, avgLoss=$100 → expectancy=$50
    const m = computeMetrics(
      [5000, 5200, 5100, 5300], 5000, 4,
      [200, -100, 200, -100], [4, -2, 4, -2], [2, -1, 2, -1],
      ['win', 'loss', 'win', 'loss'], [5, 3, 5, 3],
    );
    assert.ok(Math.abs(m.expectancy - 50) < 0.001, `expected 50, got ${m.expectancy}`);
  });

  test('sharpeRatio is null when std of returns is 0 (flat equity)', () => {
    const equity = [5000, 5000, 5000, 5000];
    const m = computeMetrics(equity, 5000, 4, [], [], [], [], []);
    assert.strictEqual(m.sharpeRatio, null);
  });

  test('maxDrawdownPct: peak-to-trough decline', () => {
    // equity: 100 → 150 → 90 → 120 — max DD = (150-90)/150 = 40%
    const equity = [100, 150, 90, 120];
    const m = computeMetrics(equity, 100, 4, [], [], [], [], []);
    assert.ok(Math.abs(m.maxDrawdownPct - 40) < 0.001, `expected 40%, got ${m.maxDrawdownPct}`);
  });

  test('calmarRatio is null when maxDrawdownPct is 0', () => {
    const equity = [5000, 5100, 5200];
    const m = computeMetrics(equity, 5000, 3, [], [], [], [], []);
    assert.strictEqual(m.calmarRatio, null);
  });
});

// ── buildBuyAndHoldEquity ──────────────────────────────────────────────────

describe('buildBuyAndHoldEquity', () => {
  test('starts near initialCapital (off by slippage only)', () => {
    const bars = Array.from({ length: 5 }, (_, i) => makeBar(i, 100, 100));
    const bh = buildBuyAndHoldEquity(bars, 5000, 0);
    assert.ok(Math.abs(bh[0] - 5000) < 1, `first point should ≈ initialCapital, got ${bh[0]}`);
  });

  test('tracks price proportionally', () => {
    const bars = [makeBar(0, 100, 100), makeBar(1, 110, 110), makeBar(2, 120, 120)];
    const bh = buildBuyAndHoldEquity(bars, 1000, 0);
    // 10 shares @ 100 → at bar2 equity = 10*120 = 1200
    assert.ok(Math.abs(bh[2] - 1200) < 1, `expected ~1200, got ${bh[2]}`);
  });

  test('length equals bars length', () => {
    const bars = Array.from({ length: 252 }, (_, i) => makeBar(i, 100));
    const bh = buildBuyAndHoldEquity(bars, 5000, 5);
    assert.strictEqual(bh.length, 252);
  });
});

// ── generateWarnings ───────────────────────────────────────────────────────

describe('generateWarnings', () => {
  const baseMetrics = computeMetrics([5000, 5100], 5000, 2, [100], [2], [1], ['win'], [5]);

  test('LOW_SAMPLE fires when tradeCount < 30', () => {
    const w = generateWarnings(baseMetrics, 5, 0, 5);
    assert.ok(w.some(x => x.code === 'LOW_SAMPLE'), 'should warn on low sample');
  });

  test('LOW_SAMPLE does not fire when tradeCount >= 30', () => {
    const w = generateWarnings(baseMetrics, 30, 0, 5);
    assert.ok(!w.some(x => x.code === 'LOW_SAMPLE'));
  });

  test('HIGH_SHARPE fires when sharpe > 3', () => {
    const highSharpe = computeMetrics(
      Array.from({ length: 252 }, (_, i) => 5000 + i * 10),
      5000, 252, [], [], [], [], [],
    );
    const w = generateWarnings({ ...highSharpe, sharpeRatio: 3.5 }, 50, 0, 5);
    assert.ok(w.some(x => x.code === 'HIGH_SHARPE'));
  });

  test('HIGH_CALMAR fires when calmar > 5', () => {
    const w = generateWarnings({ ...baseMetrics, calmarRatio: 6 }, 50, 0, 5);
    assert.ok(w.some(x => x.code === 'HIGH_CALMAR'));
  });

  test('DISCLOSURE is always present', () => {
    const w = generateWarnings(baseMetrics, 50, 0, 5);
    assert.ok(w.some(x => x.code === 'DISCLOSURE'));
  });

  test('DISCLOSURE message includes commission and slippage values', () => {
    const w = generateWarnings(baseMetrics, 50, 2, 10);
    const d = w.find(x => x.code === 'DISCLOSURE')!;
    assert.ok(d.message.includes('$2'), `disclosure should mention commission $2`);
    assert.ok(d.message.includes('10 bps'), `disclosure should mention 10 bps`);
  });
});

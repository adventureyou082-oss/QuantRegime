import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bar } from '../../prompt-demo/strategies/indicators.js';
import type { BacktestTrade } from '../../prompt-demo/strategies/backtest.js';
import { computeDriverAnalysis } from '../../prompt-demo/lib/driver-analysis.js';

function makeBars(count: number): Bar[] {
  return Array.from({ length: count }, (_, i) => {
    const base = 100 + i * 0.2 + (i % 8 === 0 ? -1.2 : 0.4);
    return {
      time: 1_700_000_000 + i * 86_400,
      open: base - 0.5,
      high: base + 1.0,
      low: base - 1.0,
      close: base,
      volume: i % 2 === 0 ? 1_800_000 : 900_000,
    };
  });
}

function makeTrade(id: number, bar: Bar, outcome: BacktestTrade['outcome'], vix: number, breadth: number, leading = 'XLK'): BacktestTrade {
  return {
    id,
    side: 'long',
    entryTime: bar.time,
    exitTime: bar.time + 86_400,
    entryPrice: bar.close,
    exitPrice: bar.close * (outcome === 'win' ? 1.02 : 0.98),
    shares: 10,
    pnl: outcome === 'win' ? 20 : -20,
    pnlPct: outcome === 'win' ? 2 : -2,
    rMultiple: outcome === 'win' ? 1 : -1,
    outcome,
    reason: outcome === 'win' ? 'TP hit' : 'SL hit',
    durationBars: 1,
    tradeHigh: bar.high,
    tradeLow: bar.low,
    regime: 'bull',
    context: {
      macro: {
        treasury10y: 4.1,
        treasury2y: 4.5,
        yieldCurveSlope: -0.4 + (outcome === 'win' ? 0.8 : 0.1),
        vix,
        fedFunds: 5.25,
        creditSpread: 4.0 + (outcome === 'win' ? -0.3 : 0.6),
        crudeOil: 75,
        unemployment: 3.8,
        cpi: 315,
      },
      sectors: {
        leading,
        laggard: 'XLU',
        breadth,
        relativeStrength: {
          sector: 'XLK',
          rs63d: outcome === 'win' ? 0.08 : -0.03,
        },
      },
    },
  };
}

function makeTrades(bars: Bar[], wins: number, losses: number): BacktestTrade[] {
  const startIdx = 220;
  const trades: BacktestTrade[] = [];
  for (let i = 0; i < wins; i++) {
    trades.push(makeTrade(i + 1, bars[startIdx + i], 'win', 14 + (i % 3), 8, 'XLK'));
  }
  for (let i = 0; i < losses; i++) {
    const idx = startIdx + wins + i;
    trades.push(makeTrade(wins + i + 1, bars[idx], 'loss', 24 + (i % 4), 4, 'XLE'));
  }
  return trades;
}

describe('driver analysis guardrails', () => {
  test('requires at least 30 trades', () => {
    const bars = makeBars(320);
    const trades = makeTrades(bars, 15, 10);
    const res = computeDriverAnalysis(bars, trades);
    assert.equal(res.insufficientData, true);
    assert.match(res.insufficientDataReason, /at least 30 trades/i);
  });

  test('requires at least 10 wins and 10 losses', () => {
    const bars = makeBars(320);
    const trades = makeTrades(bars, 24, 6);
    const res = computeDriverAnalysis(bars, trades);
    assert.equal(res.insufficientData, true);
    assert.match(res.insufficientDataReason, /at least 10 wins and 10 losses/i);
  });
});

describe('driver analysis output', () => {
  test('includes macro and technical numeric drivers with p-values and verdicts', () => {
    const bars = makeBars(360);
    const trades = makeTrades(bars, 18, 15);
    const res = computeDriverAnalysis(bars, trades);
    assert.equal(res.insufficientData, false);

    const numeric = res.drivers.filter(d => d.type === 'numeric');
    assert.ok(numeric.some(d => d.name === 'vixAtEntry'));
    assert.ok(numeric.some(d => d.name === 'rsi14AtEntry'));
    assert.ok(numeric.every(d => Number.isFinite(d.p)));
    assert.ok(numeric.some(d => d.verdict === 'None'));
  });

  test('marks categorical chi-squared as insufficient when expected category count is < 5', () => {
    const bars = makeBars(380);
    const trades = makeTrades(bars, 18, 12).map((t, i) => ({
      ...t,
      context: {
        ...t.context,
        sectors: {
          ...(t.context.sectors ?? { leading: 'UNK', laggard: 'UNK', breadth: 0, relativeStrength: null }),
          leading: `S${i % 8}`,
        },
      },
    }));

    const res = computeDriverAnalysis(bars, trades);
    assert.equal(res.insufficientData, false);
    const leading = res.drivers.find(d => d.type === 'categorical' && d.name === 'leadingSector');
    assert.ok(leading && leading.type === 'categorical');
    assert.equal(leading.chiSquaredP, null);
    assert.match(leading.chiSquaredNote, /insufficient samples per category/i);
  });
});

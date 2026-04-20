import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { periodToTradingDays, getMaxLookback, tradingToCalendarDays, PERIOD_TO_TRADING_DAYS } from '../../prompt-demo/strategies/period.js';
import { computeSignals } from '../../prompt-demo/strategies/compute.js';
import type { Bar } from '../../prompt-demo/strategies/indicators.js';

// ── periodToTradingDays ────────────────────────────────────────────────────

describe('periodToTradingDays', () => {
  const cases: [string, number][] = [
    ['1d',  1],
    ['5d',  5],
    ['1mo', 21],
    ['3mo', 63],
    ['6mo', 126],
    ['1y',  252],
    ['2y',  504],
    ['5y',  1260],
  ];

  for (const [period, expected] of cases) {
    test(`"${period}" → ${expected}`, () => {
      assert.strictEqual(periodToTradingDays(period), expected);
    });
  }

  test('unknown period throws', () => {
    assert.throws(() => periodToTradingDays('99y'), /Unknown period/);
  });
});

// ── Warm-up windowing ──────────────────────────────────────────────────────

describe('warm-up windowing', () => {
  test('3-month SPY fetch: displayTradingDays + maxLookback + buffer = 283', () => {
    const displayDays  = periodToTradingDays('3mo');   // 63
    const maxLookback  = getMaxLookback('trend-pullback'); // 200
    const buffer       = 20;
    const total        = displayDays + maxLookback + buffer;
    assert.strictEqual(displayDays, 63);
    assert.strictEqual(maxLookback, 200);
    assert.strictEqual(total, 283);
  });

  test('tradingToCalendarDays(283) is roughly 400 calendar days', () => {
    const cal = tradingToCalendarDays(283);
    assert.ok(cal >= 395 && cal <= 420, `Expected ~409, got ${cal}`);
  });

  test('signal scan respects displayStartIdx — entries only at or after startIdx', () => {
    // Alternating volume so breakout conditions fire on even bars throughout
    const bars: Bar[] = Array.from({ length: 283 }, (_, i) => ({
      time:   1_700_000_000 + i * 86_400,
      open:   100 + i * 0.3,
      high:   101 + i * 0.3,
      low:     99 + i * 0.3,
      close:  100 + i * 0.3,
      volume: i % 2 === 0 ? 1_500_000 : 500_000,
    }));

    const displayStartIdx = 220;
    const signals = computeSignals(bars, 'breakout', {}, displayStartIdx);

    // Every entry must correspond to a bar at index >= displayStartIdx
    const timeToIdx = new Map(bars.map((b, i) => [b.time, i]));
    for (const entry of signals.entries) {
      const idx = timeToIdx.get(entry.time);
      assert.ok(
        idx !== undefined && idx >= displayStartIdx,
        `Entry at bar index ${idx} is before displayStartIdx ${displayStartIdx}`,
      );
    }
  });

  test('windowed scan produces fewer entries than full scan', () => {
    // Alternating volume so every other bar has above-average volume (satisfies > volSma)
    const bars: Bar[] = Array.from({ length: 283 }, (_, i) => ({
      time:   1_700_000_000 + i * 86_400,
      open:   100 + i * 0.3,
      high:   101 + i * 0.3,
      low:     99 + i * 0.3,
      close:  100 + i * 0.3,
      volume: i % 2 === 0 ? 1_500_000 : 500_000, // avg = 1M; even bars exceed avg
    }));

    const fullSignals     = computeSignals(bars, 'breakout', {}, 0);
    const windowedSignals = computeSignals(bars, 'breakout', {}, 220);

    assert.ok(
      fullSignals.entries.length > windowedSignals.entries.length,
      `Full scan (${fullSignals.entries.length}) should have more entries than windowed (${windowedSignals.entries.length})`,
    );
  });
});

// ── Regression: display window size ───────────────────────────────────────

describe('regression: display window', () => {
  test('3-month period maps to exactly 63 trading days', () => {
    assert.strictEqual(periodToTradingDays('3mo'), 63);
  });

  test('1-year period maps to exactly 252 trading days', () => {
    assert.strictEqual(periodToTradingDays('1y'), 252);
  });

  test('displayStartIdx correctly isolates display bars from warmup bars', () => {
    // Simulate 283 fetched bars, display window = last 63
    const totalFetched = 283;
    const displayTradingDays = periodToTradingDays('3mo');
    const displayStartIdx = totalFetched - displayTradingDays;

    assert.strictEqual(displayStartIdx, 220);
    assert.strictEqual(totalFetched - displayStartIdx, 63);
  });

  test('computeSignals with empty display window returns zero signals', () => {
    const bars: Bar[] = Array.from({ length: 10 }, (_, i) => ({
      time: 1_700_000_000 + i * 86_400,
      open: 100, high: 105, low: 95, close: 102, volume: 1_000_000,
    }));
    // displayStartIdx >= bars.length → should return empty, not throw
    const signals = computeSignals(bars, 'breakout', {}, bars.length);
    assert.strictEqual(signals.entries.length, 0);
    assert.strictEqual(signals.trades.length, 0);
  });
});

// ── Regression: volume condition hit rate ─────────────────────────────────

describe('regression: volume condition', () => {
  test('volume hit rate on alternating-volume bars is ≥ 40%', () => {
    // 284 bars (221 warm-up + 63 display) matching the SPY 3mo warm-up window.
    // Alternating volume: even bars = 1.5M, odd bars = 0.5M → long-run avg ≈ 1M.
    // After SMA(20) converges, ~50% of bars satisfy volume >= 1.0x avg.
    const totalBars = 284;
    const displayStartIdx = 221;
    const bars: Bar[] = Array.from({ length: totalBars }, (_, i) => ({
      time:   1_700_000_000 + i * 86_400,
      open:   500,
      high:   505,
      low:    495,
      close:  500 + i * 0.1,  // gentle uptrend so close > SMA filters fire
      volume: i % 2 === 0 ? 1_500_000 : 500_000,
    }));

    const signals = computeSignals(bars, 'trend-pullback', {}, displayStartIdx);

    const counts = signals.conditionCounts ?? {};
    const volKey = Object.keys(counts).find(k => k.toLowerCase().startsWith('volume'));
    const volCount = volKey ? counts[volKey] : 0;
    const scanBars = totalBars - displayStartIdx; // 63

    assert.ok(
      volCount / scanBars >= 0.40,
      `Expected volume hit rate ≥40%, got ${volCount}/${scanBars} (${(volCount / scanBars * 100).toFixed(0)}%)`,
    );
  });

  test('volume counts are trade-state-independent (pre-pass regression guard)', () => {
    // Guards against the inTrade-skip bug: counters were inside entryCondition,
    // which buildTrades only calls when !inTrade. With timeStopBars=15 and several
    // active trades over 63 display bars, nearly all bars were skipped → volOk ≈ 10%.
    // The fix moves counting to a pre-pass loop over all display bars → volOk ≈ 50%.
    //
    // rsiEntryThreshold=100 ensures c2 always passes, maximising trade entries so
    // the old bug would dramatically suppress the count.
    const totalBars = 284;
    const displayStartIdx = 221;
    const bars: Bar[] = Array.from({ length: totalBars }, (_, i) => ({
      time:   1_700_000_000 + i * 86_400,
      open:   500 + i,
      high:   503 + i,
      low:    497 + i,
      close:  500 + i + (i % 5 === 0 ? -4 : 1),  // periodic dips force RSI to oscillate
      volume: i % 2 === 0 ? 1_500_000 : 500_000,
    }));

    const signals = computeSignals(bars, 'trend-pullback', { rsiEntryThreshold: 100 }, displayStartIdx);

    const counts = signals.conditionCounts ?? {};
    const volKey = Object.keys(counts).find(k => k.toLowerCase().startsWith('volume'));
    const volCount = volKey ? counts[volKey] : 0;
    const scanBars = totalBars - displayStartIdx; // 63

    // Pre-pass gives ~50%. Old inTrade-skip bug gives ~10–15%.
    assert.ok(
      volCount / scanBars >= 0.35,
      `Expected volOk ≥35% (pre-pass), got ${volCount}/${scanBars} (${(volCount / scanBars * 100).toFixed(0)}%). ` +
      `inTrade-skip bug yields ~10–15%.`,
    );
  });
});

// ── No-lookahead ───────────────────────────────────────────────────────────

describe('no-lookahead', () => {
  test('replacing bars after a split point with noise does not change signals before that point', () => {
    // 100 bars, scan the last 40 (displayStartIdx=60).
    // We split at bar 80 — everything after bar 80 is replaced with near-zero noise.
    // Signals in bars[60..79] must be identical in both runs because each indicator
    // (SMA, EMA, RSI, ATR, highest) only looks backward and bar[80+] never affected bar[<80].
    const totalBars = 100;
    const displayStartIdx = 60;
    const splitPoint = 80;

    const bars: Bar[] = Array.from({ length: totalBars }, (_, i) => ({
      time:   1_700_000_000 + i * 86_400,
      open:   100 + i * 0.3,
      high:   102 + i * 0.3,
      low:     98 + i * 0.3,
      close:  100 + i * 0.3 + (i % 7 === 0 ? -2 : 0.5),
      volume: i % 2 === 0 ? 1_500_000 : 500_000,
    }));

    const signals1 = computeSignals(bars, 'breakout', {}, displayStartIdx);

    // Replace bars[splitPoint..] with near-zero noise
    const noiseBars: Bar[] = bars.map((b, i) =>
      i < splitPoint ? b : { ...b, open: 0.01, high: 0.01, low: 0.01, close: 0.01, volume: 0 },
    );
    const signals2 = computeSignals(noiseBars, 'breakout', {}, displayStartIdx);

    const splitTime = bars[splitPoint].time;
    const before1 = signals1.entries.filter(e => e.time < splitTime).map(e => e.time);
    const before2 = signals2.entries.filter(e => e.time < splitTime).map(e => e.time);

    assert.deepStrictEqual(
      before1,
      before2,
      'signals before the split point must not change when future bars are replaced with noise',
    );
  });

  test('no-lookahead holds for all five strategies', () => {
    const totalBars = 100;
    const displayStartIdx = 60;
    const splitPoint = 80;
    const strategies = ['trend-pullback', 'breakout', 'mean-reversion', 'momentum', 'volatility-breakout'] as const;

    const bars: Bar[] = Array.from({ length: totalBars }, (_, i) => ({
      time:   1_700_000_000 + i * 86_400,
      open:   100 + i * 0.3,
      high:   103 + i * 0.3,
      low:     97 + i * 0.3,
      close:  100 + i * 0.3 + (i % 5 === 0 ? -3 : 0.8),
      volume: i % 2 === 0 ? 1_500_000 : 500_000,
    }));

    const noiseBars: Bar[] = bars.map((b, i) =>
      i < splitPoint ? b : { ...b, open: 0.01, high: 0.01, low: 0.01, close: 0.01, volume: 0 },
    );

    const splitTime = bars[splitPoint].time;

    for (const strategy of strategies) {
      const s1 = computeSignals(bars,      strategy, {}, displayStartIdx);
      const s2 = computeSignals(noiseBars, strategy, {}, displayStartIdx);

      const before1 = s1.entries.filter(e => e.time < splitTime).map(e => e.time);
      const before2 = s2.entries.filter(e => e.time < splitTime).map(e => e.time);

      assert.deepStrictEqual(before1, before2, `${strategy}: signals before split must be unchanged`);
    }
  });
});

#!/usr/bin/env node
/**
 * 9-Tier E2E regression harness for the AI Chart strategy pipeline.
 *
 * Requires the server running:
 *   node_modules/.bin/tsx prompt-demo/server.ts
 *
 * Usage:
 *   node_modules/.bin/tsx tests/regression/run-regression.ts          # all tiers
 *   node_modules/.bin/tsx tests/regression/run-regression.ts --tier 2 # single tier
 *   node_modules/.bin/tsx tests/regression/run-regression.ts --tier 1,9  # guard tiers
 *
 * Expected runtime: ~3–5 min for all 45 prompts (each hits Claude + Yahoo Finance).
 */

const SERVER = process.env.SERVER_URL ?? 'http://localhost:3000';
const VALID_STRATS = ['trend-pullback', 'breakout', 'mean-reversion', 'momentum', 'volatility-breakout'];

// ── Types ──────────────────────────────────────────────────────────────────

interface ApiData {
  ticker: string; chartType: string; period: string; strategy: string;
  strategyParams: Record<string, unknown>; data: unknown[]; showTpSlLines: boolean;
  signals: {
    entries: unknown[]; exits: unknown[]; trades: unknown[];
    stats: { totalTrades: number; winRate: number };
    conditionCounts?: Record<string, number>;
    scanBars?: number;
  } | null;
}

interface Res { ok: boolean; data: ApiData | null; error: string | null; elapsed: number; }
type Chk = [label: string, passed: boolean];
type CheckFn = (r: Res) => Chk[];

interface TestCase { prompt: string; checks: CheckFn; }
interface TierDef { number: number; name: string; tests: TestCase[]; }
interface TestResult { prompt: string; checks: Chk[]; elapsed: number; }
interface TierResult { tierNumber: number; results: TestResult[]; passed: boolean; }

// ── API helper ─────────────────────────────────────────────────────────────

async function api(prompt: string): Promise<Res> {
  const t0 = Date.now();
  try {
    const res = await fetch(`${SERVER}/api/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt }),
    });
    const elapsed = Date.now() - t0;
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText })) as { error: string };
      return { ok: false, data: null, error: body.error ?? res.statusText, elapsed };
    }
    return { ok: true, data: await res.json() as ApiData, error: null, elapsed };
  } catch (err) {
    return { ok: false, data: null, error: String(err), elapsed: Date.now() - t0 };
  }
}

// ── Tier definitions ───────────────────────────────────────────────────────

const TIERS: TierDef[] = [
  // ── TIER 1: Sanity — no strategy overlays ────────────────────────────────
  {
    number: 1,
    name: 'Sanity — no strategy overlays',
    tests: [
      { prompt: 'tesla 1 year line chart',
        checks: r => [['ok', r.ok], ['strategy=none', r.ok && r.data?.strategy==='none'], ['no signals', r.ok && !r.data?.signals], ['has data', (r.data?.data?.length ?? 0) > 0]] },
      { prompt: 'AAPL 6 month candlestick',
        checks: r => [['ok', r.ok], ['strategy=none', r.ok && r.data?.strategy==='none'], ['chartType=candlestick', r.ok && r.data?.chartType==='candlestick']] },
      { prompt: 'SPY daily last 3 months',
        checks: r => [['ok', r.ok], ['strategy=none', r.ok && r.data?.strategy==='none'], ['has data', (r.data?.data?.length ?? 0) > 0]] },
      { prompt: 'QQQ 5 year chart',
        checks: r => [['ok', r.ok], ['strategy=none', r.ok && r.data?.strategy==='none'], ['period=5y', r.ok && r.data?.period==='5y']] },
      { prompt: 'bitcoin weekly 2 years',
        checks: r => [['ok', r.ok], ['strategy=none', r.ok && r.data?.strategy==='none']] },
    ],
  },

  // ── TIER 2: Basic strategy overlays ──────────────────────────────────────
  {
    number: 2,
    name: 'Basic strategy overlays',
    tests: [
      { prompt: 'SPY trend-pullback signals 1 year',
        checks: r => [['ok', r.ok], ['strategy=trend-pullback', r.ok && r.data?.strategy==='trend-pullback'], ['signals present', r.ok && !!r.data?.signals]] },
      { prompt: 'QQQ breakout strategy 2 years',
        checks: r => [['ok', r.ok], ['strategy=breakout', r.ok && r.data?.strategy==='breakout'], ['signals present', r.ok && !!r.data?.signals]] },
      { prompt: 'AAPL mean reversion signals 6 months',
        checks: r => [['ok', r.ok], ['strategy=mean-reversion', r.ok && r.data?.strategy==='mean-reversion'], ['signals present', r.ok && !!r.data?.signals]] },
      { prompt: 'NVDA momentum strategy 1 year',
        checks: r => [['ok', r.ok], ['strategy=momentum', r.ok && r.data?.strategy==='momentum'], ['signals present', r.ok && !!r.data?.signals]] },
      { prompt: 'TSLA volatility breakout 6 months',
        checks: r => [['ok', r.ok], ['strategy=volatility-breakout', r.ok && r.data?.strategy==='volatility-breakout'], ['signals present', r.ok && !!r.data?.signals]] },
    ],
  },

  // ── TIER 3: Parameter overrides ──────────────────────────────────────────
  {
    number: 3,
    name: 'Parameter overrides',
    tests: [
      { prompt: 'SPY trend-pullback with RSI threshold 30 instead of 40, 1 year',
        checks: r => [['ok', r.ok], ['strategy=trend-pullback', r.ok && r.data?.strategy==='trend-pullback'], ['rsiEntryThreshold=30', r.ok && r.data?.strategyParams?.rsiEntryThreshold===30]] },
      { prompt: 'QQQ breakout with 10 day lookback 2 years',
        checks: r => [['ok', r.ok], ['strategy=breakout', r.ok && r.data?.strategy==='breakout'], ['breakoutPeriod=10', r.ok && r.data?.strategyParams?.breakoutPeriod===10]] },
      { prompt: 'AAPL mean reversion with RSI(2) below 5, 1 year',
        checks: r => [['ok', r.ok], ['strategy=mean-reversion', r.ok && r.data?.strategy==='mean-reversion'], ['rsiEntryThreshold=5', r.ok && r.data?.strategyParams?.rsiEntryThreshold===5]] },
      { prompt: 'NVDA momentum with 30% ROC threshold 2 years',
        checks: r => [['ok', r.ok], ['strategy=momentum', r.ok && r.data?.strategy==='momentum'], ['rocThreshold=30', r.ok && r.data?.strategyParams?.rocThreshold===30]] },
      { prompt: 'SPY trend-pullback with 3 ATR take profit 1 year',
        checks: r => [['ok', r.ok], ['strategy=trend-pullback', r.ok && r.data?.strategy==='trend-pullback'], ['tpAtrMultiplier=3', r.ok && r.data?.strategyParams?.tpAtrMultiplier===3]] },
    ],
  },

  // ── TIER 4: Format and display variations ────────────────────────────────
  {
    number: 4,
    name: 'Format and display variations',
    tests: [
      { prompt: 'SPY trend-pullback signals candlestick 2 years',
        checks: r => [['ok', r.ok], ['chartType=candlestick', r.ok && r.data?.chartType==='candlestick'], ['strategy=trend-pullback', r.ok && r.data?.strategy==='trend-pullback']] },
      { prompt: 'QQQ breakout line chart 1 year',
        checks: r => [['ok', r.ok], ['chartType=line', r.ok && r.data?.chartType==='line'], ['strategy=breakout', r.ok && r.data?.strategy==='breakout']] },
      { prompt: 'AAPL mean reversion with TP/SL levels 1 year',
        checks: r => [['ok', r.ok], ['strategy=mean-reversion', r.ok && r.data?.strategy==='mean-reversion'], ['showTpSlLines=true', r.ok && r.data?.showTpSlLines===true]] },
      { prompt: 'NVDA momentum candlestick with TP/SL levels 6 months',
        checks: r => [['ok', r.ok], ['chartType=candlestick', r.ok && r.data?.chartType==='candlestick'], ['showTpSlLines=true', r.ok && r.data?.showTpSlLines===true]] },
      { prompt: 'TSLA trend-pullback with TP/SL levels 2 years',
        checks: r => [['ok', r.ok], ['strategy=trend-pullback', r.ok && r.data?.strategy==='trend-pullback'], ['showTpSlLines=true', r.ok && r.data?.showTpSlLines===true]] },
    ],
  },

  // ── TIER 5: Ambiguous / loose phrasing ───────────────────────────────────
  {
    number: 5,
    name: 'Ambiguous / loose phrasing',
    tests: [
      { prompt: 'show me where a trend pullback would have entered SPY last year',
        checks: r => [['ok', r.ok], ['strategy=trend-pullback', r.ok && r.data?.strategy==='trend-pullback']] },
      { prompt: 'QQQ chart with breakouts',
        checks: r => [['ok', r.ok], ['strategy=breakout', r.ok && r.data?.strategy==='breakout']] },
      { prompt: 'can you show AAPL mean reverting entries for 2024',
        checks: r => [['ok', r.ok], ['strategy=mean-reversion', r.ok && r.data?.strategy==='mean-reversion']] },
      { prompt: 'nvda momentum trades past 2 years',
        checks: r => [['ok', r.ok], ['strategy=momentum', r.ok && r.data?.strategy==='momentum']] },
      // "RSI pullback" is ambiguous — both trend-pullback and mean-reversion are valid interpretations
      { prompt: 'SPY with RSI pullback entries and exits, 1 year',
        checks: r => [['ok', r.ok], ['strategy is RSI-based', r.ok && (r.data?.strategy==='trend-pullback'||r.data?.strategy==='mean-reversion')]] },
    ],
  },

  // ── TIER 6: Edge cases and stress tests ──────────────────────────────────
  {
    number: 6,
    name: 'Edge cases and stress tests',
    tests: [
      // 5-day period with strategy: limited warm-up bars, but should not crash
      { prompt: 'SPY trend-pullback 5 days',
        checks: r => [['no crash (ok or graceful err)', r.ok || !!r.error]] },
      // PENNY may or may not be a valid ticker — just no crash
      { prompt: 'PENNY trend-pullback 1 year',
        checks: r => [['graceful response', r.ok || !!r.error]] },
      // Definitely invalid ticker → Yahoo Finance returns error
      { prompt: 'ABCXYZ momentum 1 year',
        checks: r => [['error returned for invalid ticker', !r.ok]] },
      // 20 years not in period enum; Claude should clamp to 5y
      { prompt: 'SPY trend-pullback 20 years',
        checks: r => [['no crash', r.ok], ['has data', (r.data?.data?.length ?? 0) > 0]] },
      // Yahoo Finance requires hyphen format for class-B shares
      { prompt: 'BRK-B breakout 1 year',
        checks: r => [['no crash', r.ok], ['has data', (r.data?.data?.length ?? 0) > 0]] },
    ],
  },

  // ── TIER 7: Zero-signal / low-signal scenarios ───────────────────────────
  {
    number: 7,
    name: 'Zero-signal / low-signal scenarios',
    tests: [
      // "2 weeks" → Claude picks closest period; few bars → likely 0 signals
      { prompt: 'SPY trend-pullback 2 weeks',
        checks: r => [['no crash', r.ok || !!r.error]] },
      { prompt: 'QQQ breakout 1 month during a sideways period',
        checks: r => [['no crash', r.ok], ['signals object present', r.ok && !!r.data?.signals]] },
      // "during 2017" – Claude can't time-travel; maps to recent period
      { prompt: 'mean reversion on SPY during 2017',
        checks: r => [['no crash', r.ok || !!r.error]] },
      { prompt: 'TSLA momentum 1 month',
        checks: r => [['no crash', r.ok], ['signals object present', r.ok && !!r.data?.signals]] },
      { prompt: 'GLD breakout 2 weeks',
        checks: r => [['no crash', r.ok || !!r.error]] },
    ],
  },

  // ── TIER 9: Real-world smoke test (Tier 8 runs separately below) ─────────
  {
    number: 9,
    name: 'Real-world smoke test',
    tests: [
      { prompt: 'SPY trend-pullback signals 3 years with TP/SL levels',
        checks: r => [['ok', r.ok], ['showTpSlLines=true', r.ok && r.data?.showTpSlLines===true], [`elapsed ${r.elapsed}ms < 10s`, r.elapsed < 10_000]] },
      { prompt: 'BTC-USD momentum strategy 2 years',
        checks: r => [['ok', r.ok], ['strategy=momentum', r.ok && r.data?.strategy==='momentum'], [`elapsed ${r.elapsed}ms < 10s`, r.elapsed < 10_000]] },
      { prompt: 'QQQ breakout 5 years candlestick',
        checks: r => [['ok', r.ok], ['chartType=candlestick', r.ok && r.data?.chartType==='candlestick'], [`elapsed ${r.elapsed}ms < 10s`, r.elapsed < 10_000]] },
      { prompt: 'AAPL mean reversion 1 year with TP/SL levels',
        checks: r => [['ok', r.ok], ['showTpSlLines=true', r.ok && r.data?.showTpSlLines===true], [`elapsed ${r.elapsed}ms < 10s`, r.elapsed < 10_000]] },
      { prompt: 'NVDA trend-pullback 2 years',
        checks: r => [['ok', r.ok], ['strategy=trend-pullback', r.ok && r.data?.strategy==='trend-pullback'], [`elapsed ${r.elapsed}ms < 10s`, r.elapsed < 10_000]] },
    ],
  },
];

// ── Tier 8: Cross-strategy consistency (special parallel run) ─────────────

async function runTier8(): Promise<TierResult> {
  console.log('\nTier 8: Cross-strategy consistency — all SPY 2 years (sequential, 400ms gap)');
  const STRAT_TESTS = [
    { prompt: 'SPY trend-pullback 2 years',      strategy: 'trend-pullback'      },
    { prompt: 'SPY breakout 2 years',             strategy: 'breakout'             },
    { prompt: 'SPY mean reversion 2 years',       strategy: 'mean-reversion'       },
    { prompt: 'SPY momentum 2 years',             strategy: 'momentum'             },
    { prompt: 'SPY volatility breakout 2 years',  strategy: 'volatility-breakout'  },
  ];

  const responses: Array<(typeof STRAT_TESTS)[number] & { r: Res }> = [];
  for (const t of STRAT_TESTS) {
    process.stdout.write(`  [${responses.length + 1}/5] "${t.prompt}" … `);
    const r = await api(t.prompt);
    console.log(`${r.ok ? '✓' : '✗'} (${r.elapsed}ms)`);
    responses.push({ ...t, r });
    if (responses.length < STRAT_TESTS.length) await new Promise(res => setTimeout(res, 400));
  }

  const tradeCounts = responses.map(x => x.r.data?.signals?.stats.totalTrades ?? -1);
  const uniqueCounts = new Set(tradeCounts).size;

  const results: TestResult[] = responses.map(x => ({
    prompt: x.prompt,
    elapsed: x.r.elapsed,
    checks: [
      [`ok`, x.r.ok],
      [`strategy=${x.strategy}`, x.r.ok && x.r.data?.strategy === x.strategy],
      [`signals present`, x.r.ok && !!x.r.data?.signals],
    ] as Chk[],
  }));

  // Cross-check: trade counts must not all be identical
  const crossCheck: Chk = [
    `trade counts not all identical — [${tradeCounts.join(', ')}]`,
    uniqueCounts > 1,
  ];

  // Attach cross-check to last result for display
  results.at(-1)!.checks.push(crossCheck);

  const allPassed = results.every(r => r.checks.every(([, p]) => p));
  return { tierNumber: 8, results, passed: allPassed };
}

// ── Runner ─────────────────────────────────────────────────────────────────

async function runTier(tier: TierDef): Promise<TierResult> {
  const results: TestResult[] = [];
  for (const test of tier.tests) {
    process.stdout.write(`  [${results.length + 1}/${tier.tests.length}] "${test.prompt.slice(0, 60)}" … `);
    const r = await api(test.prompt);
    const checks = test.checks(r);
    const pass = checks.every(([, p]) => p);
    console.log(`${pass ? '✓' : '✗'} (${r.elapsed}ms)`);
    if (!pass || process.env.VERBOSE) {
      for (const [label, passed] of checks) {
        console.log(`        ${passed ? '✓' : '✗'} ${label}`);
      }
      if (!r.ok) console.log(`        error: ${r.error}`);
    }
    results.push({ prompt: test.prompt, checks, elapsed: r.elapsed });
  }
  const passed = results.every(r => r.checks.every(([, p]) => p));
  return { tierNumber: tier.number, results, passed };
}

async function main(): Promise<void> {
  // Parse --tier flag
  const tierArg = process.argv.find(a => a.startsWith('--tier'));
  const filter: number[] | null = tierArg
    ? tierArg.split('=')[1]?.split(',').map(Number) ?? null
    : null;

  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('  9-TIER REGRESSION — AI Chart Strategy Pipeline');
  console.log(`  Target: ${SERVER}${filter ? `   Tiers: ${filter.join(', ')}` : ''}`);
  console.log('  Expected: ~3–5 min for all 45 prompts');
  console.log('═══════════════════════════════════════════════════════════════\n');

  const allResults: TierResult[] = [];

  for (const tier of TIERS) {
    if (filter && !filter.includes(tier.number)) continue;
    console.log(`\nTier ${tier.number}: ${tier.name}`);
    allResults.push(await runTier(tier));
  }

  // Tier 8 (special parallel cross-strategy check)
  if (!filter || filter.includes(8)) {
    allResults.push(await runTier8());
  }

  // Sort by tier number for summary
  allResults.sort((a, b) => a.tierNumber - b.tierNumber);

  // Summary table
  console.log('\n───────────────────────────────────────────────────────────────');
  console.log('  Nr  Result  Pass/Total  Name');
  console.log('───────────────────────────────────────────────────────────────');
  for (const tr of allResults) {
    const pass = tr.results.flatMap(r => r.checks).filter(([, p]) => p).length;
    const total = tr.results.flatMap(r => r.checks).length;
    const tier = TIERS.find(t => t.number === tr.tierNumber) ?? { name: 'Cross-strategy consistency' };
    console.log(`   ${String(tr.tierNumber).padStart(2)}  ${tr.passed ? 'PASS ' : 'FAIL '}   ${String(pass).padStart(2)}/${String(total).padEnd(2)}    ${tier.name}`);
  }
  console.log('───────────────────────────────────────────────────────────────');

  const overallPass = allResults.every(t => t.passed);
  console.log(overallPass ? '\n✓  ALL TIERS PASSED\n' : '\n✗  SOME TIERS FAILED\n');

  if (!overallPass) {
    console.log('Failing diagnostics:');
    for (const tr of allResults.filter(t => !t.passed)) {
      for (const r of tr.results) {
        const failedChecks = r.checks.filter(([, p]) => !p);
        if (failedChecks.length) {
          console.log(`  Tier ${tr.tierNumber} | "${r.prompt}"`);
          for (const [label] of failedChecks) console.log(`    ✗ ${label}`);
          console.log(`  Suggested: check server logs for this prompt; re-run with VERBOSE=1`);
        }
      }
    }
  }

  process.exit(overallPass ? 0 : 1);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });

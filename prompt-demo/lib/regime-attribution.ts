import type { Bar } from '../strategies/indicators.js';
import type { BacktestTrade } from '../strategies/backtest.js';
import { sma, adx } from '../strategies/indicators.js';
import { mean, stddev, median } from './stats.js';

export type PrimaryRegime = 'bull' | 'bear' | 'chop';
export type RateRegime    = 'rising' | 'falling' | 'stable';
export type VolRegime     = 'calm' | 'elevated' | 'stressed';
export type CreditRegime  = 'tight' | 'wide';
export type BreadthRegime = 'broad' | 'narrow' | 'concentrated';

interface TradeDims {
  trade:      BacktestTrade;
  primary:    PrimaryRegime;
  rates:      RateRegime;
  volatility: VolRegime;
  credit:     CreditRegime;
  breadth:    BreadthRegime;
}

export interface RegimeBucket {
  regime:  string;
  n:       number;
  winRate: number;
  sharpe:  number | null;
  maxDD:   number;
  avgR:    number;
  label:   'EDGE' | 'no edge' | 'too few' | 'inconclusive';
}

export interface CurrentMarket {
  primary:              PrimaryRegime;
  primaryDetail:        string;
  rates:                RateRegime;
  ratesDetail:          string;
  volatility:           VolRegime;
  volatilityDetail:     string;
  credit:               CreditRegime;
  creditDetail:         string;
  breadth:              BreadthRegime;
  breadthDetail:        string;
  historicalEdge:       string;
  historicalEdgeDetail: string;
}

export interface RegimeAttributionResult {
  byPrimary:        RegimeBucket[];
  byRates:          RegimeBucket[];
  byVolatility:     RegimeBucket[];
  byCredit:         RegimeBucket[];
  byBreadth:        RegimeBucket[];
  currentMarket:    CurrentMarket | null;
  disparityCallout: string;
  chartShading:     Array<{ time: number; regime: PrimaryRegime }>;
}

function bucketLabel(n: number, sharpe: number | null, winRate: number): RegimeBucket['label'] {
  if (n < 10) return 'too few';
  if (sharpe !== null && sharpe >= 0.5 && winRate >= 0.45) return 'EDGE';
  if ((sharpe !== null && sharpe < 0) || winRate < 0.40) return 'no edge';
  return 'inconclusive';
}

function computeBucket(regime: string, trades: BacktestTrade[]): RegimeBucket {
  const n = trades.length;
  if (n === 0) return { regime, n: 0, winRate: 0, sharpe: null, maxDD: 0, avgR: 0, label: 'too few' };

  const wins    = trades.filter(t => t.outcome === 'win').length;
  const winRate = wins / n;
  const pnlPcts = trades.map(t => t.pnlPct);
  const avgR    = trades.reduce((s, t) => s + t.rMultiple, 0) / n;

  let sharpe: number | null = null;
  if (n >= 2) {
    const m = mean(pnlPcts);
    const s = stddev(pnlPcts);
    if (s > 0) sharpe = m / s;
  }

  // Sequential max drawdown over the trade sequence
  let running = 0, peak = 0, maxDD = 0;
  for (const t of trades) {
    running += t.pnlPct;
    if (running > peak) peak = running;
    const dd = peak - running;
    if (dd > maxDD) maxDD = dd;
  }

  return { regime, n, winRate, sharpe, maxDD, avgR, label: bucketLabel(n, sharpe, winRate) };
}

export function computeRegimeAttribution(
  allBars: Bar[],
  trades: BacktestTrade[],
): RegimeAttributionResult {
  const empty: RegimeAttributionResult = {
    byPrimary: [], byRates: [], byVolatility: [], byCredit: [], byBreadth: [],
    currentMarket: null, disparityCallout: '', chartShading: [],
  };
  if (trades.length === 0 || allBars.length === 0) return empty;

  // SMA200 + ADX14 for primary regime tagging
  const closes = allBars.map(b => b.close);
  const sma200 = sma(closes, 200);
  const adx14  = adx(allBars, 14);

  function primaryAtIdx(idx: number): PrimaryRegime {
    const a = adx14[idx], s = sma200[idx];
    if (!isNaN(a) && a < 20) return 'chop';
    if (!isNaN(s) && closes[idx] > s) return 'bull';
    return 'bear';
  }

  const timeToIdx = new Map<number, number>(allBars.map((b, i) => [b.time, i]));

  // 1-year (last 252 bars) median credit spread for tight/wide classification
  const allSpreads = allBars
    .map(b => b.macro?.creditSpread)
    .filter((v): v is number => v != null);
  const creditMedian = allSpreads.length > 0 ? median(allSpreads.slice(-252)) : null;

  // Classify each trade into all 5 dimensions
  const tagged: TradeDims[] = trades.map(t => {
    const entryIdx = timeToIdx.get(t.entryTime) ?? 0;
    const idx90    = Math.max(0, entryIdx - 90);
    const macroNow = allBars[entryIdx].macro;
    const macro90  = allBars[idx90].macro;

    // Rate regime: 90-bar change in 10Y treasury yield (in basis points)
    const t10yNow = macroNow?.treasury10y ?? null;
    const t10y90  = macro90?.treasury10y  ?? null;
    let rates: RateRegime = 'stable';
    if (t10yNow != null && t10y90 != null) {
      const bp = (t10yNow - t10y90) * 100;
      if (bp > 50)  rates = 'rising';
      if (bp < -50) rates = 'falling';
    }

    // Volatility regime: VIX thresholds
    const vix = macroNow?.vix ?? null;
    const volatility: VolRegime = vix == null ? 'elevated'
      : vix < 18 ? 'calm' : vix > 25 ? 'stressed' : 'elevated';

    // Credit regime: spread vs 1-year median
    const spread = macroNow?.creditSpread ?? null;
    const credit: CreditRegime = (spread != null && creditMedian != null)
      ? (spread < creditMedian ? 'tight' : 'wide') : 'tight';

    // Sector breadth regime
    const bn = t.context?.sectors?.breadth ?? null;
    const breadth: BreadthRegime = bn == null ? 'narrow'
      : bn >= 7 ? 'broad' : bn <= 2 ? 'concentrated' : 'narrow';

    return { trade: t, primary: t.regime, rates, volatility, credit, breadth };
  });

  // Build regime buckets for each dimension
  function buckets<K extends string>(keys: K[], fn: (d: TradeDims) => K): RegimeBucket[] {
    const groups = new Map<K, BacktestTrade[]>(keys.map(k => [k, []]));
    for (const d of tagged) { groups.get(fn(d))?.push(d.trade); }
    return keys.map(k => computeBucket(k, groups.get(k) ?? []));
  }

  const byPrimary    = buckets<PrimaryRegime>(['bull','bear','chop'], d => d.primary);
  const byRates      = buckets<RateRegime>(['rising','falling','stable'], d => d.rates);
  const byVolatility = buckets<VolRegime>(['calm','elevated','stressed'], d => d.volatility);
  const byCredit     = buckets<CreditRegime>(['tight','wide'], d => d.credit);
  const byBreadth    = buckets<BreadthRegime>(['broad','narrow','concentrated'], d => d.breadth);

  // Chart shading: primary regime for every bar
  const chartShading = allBars.map((b, i) => ({ time: b.time, regime: primaryAtIdx(i) }));

  // Current market state (based on last bar)
  let currentMarket: CurrentMarket | null = null;
  try {
    const li   = allBars.length - 1;
    const lMac = allBars[li].macro;
    const lSec = allBars[li].sectors;
    const lPri = primaryAtIdx(li);

    const aboveBelow  = closes[li] > (sma200[li] || 0) ? 'above' : 'below';
    const primaryDetail = `${lPri.toUpperCase()} — price ${aboveBelow} 200 SMA` +
      (!isNaN(adx14[li]) ? `, ADX ${adx14[li].toFixed(0)}` : '');

    // Rate regime (last bar)
    const t10y    = lMac?.treasury10y ?? null;
    const t10y90  = allBars[Math.max(0, li - 90)].macro?.treasury10y ?? null;
    let lRates: RateRegime = 'stable';
    let ratesDetail = t10y != null ? `10Y at ${t10y.toFixed(2)}%` : 'Rates unavailable';
    if (t10y != null && t10y90 != null) {
      const bp = (t10y - t10y90) * 100;
      if (bp > 50)  lRates = 'rising';
      if (bp < -50) lRates = 'falling';
      ratesDetail = `10Y at ${t10y.toFixed(2)}%, ${lRates} (${bp > 0 ? '+' : ''}${bp.toFixed(0)}bp over 90d)`;
    }

    // Volatility (last bar)
    const lVIX = lMac?.vix ?? null;
    const lVol: VolRegime = lVIX == null ? 'elevated'
      : lVIX < 18 ? 'calm' : lVIX > 25 ? 'stressed' : 'elevated';
    const volatilityDetail = lVIX != null ? `VIX ${lVIX.toFixed(1)} (${lVol})` : 'VIX unavailable';

    // Credit (last bar)
    const lSpread = lMac?.creditSpread ?? null;
    const lCredit: CreditRegime = (lSpread != null && creditMedian != null)
      ? (lSpread < creditMedian ? 'tight' : 'wide') : 'tight';
    const creditDetail = lSpread != null
      ? `HY spread ${lSpread.toFixed(2)}% — ${lCredit} vs 1Y median ${creditMedian?.toFixed(2) ?? '?'}%`
      : 'Credit spread unavailable';

    // Breadth (last bar)
    const lBN = lSec?.breadth ?? null;
    const lBreadth: BreadthRegime = lBN == null ? 'narrow'
      : lBN >= 7 ? 'broad' : lBN <= 2 ? 'concentrated' : 'narrow';
    const breadthDetail = lBN != null
      ? `${lBN} sectors outperforming SPY (${lBreadth})` : 'Breadth unavailable';

    // Historical edge: match current environment (4-dim first, fall back to 2-dim)
    const match4 = tagged.filter(d =>
      d.primary === lPri && d.volatility === lVol && d.credit === lCredit && d.breadth === lBreadth
    ).map(d => d.trade);
    const match2 = tagged.filter(d =>
      d.primary === lPri && d.volatility === lVol
    ).map(d => d.trade);
    const matchTrades = match4.length >= 5 ? match4 : match2;
    const matchLabel  = match4.length >= 5
      ? `${lPri}+${lVol}+${lCredit}+${lBreadth}` : `${lPri}+${lVol}`;

    let historicalEdge = 'UNKNOWN';
    let historicalEdgeDetail = 'Insufficient historical trades in this environment.';
    if (matchTrades.length >= 3) {
      const mb = computeBucket(matchLabel, matchTrades);
      historicalEdge = mb.label === 'EDGE' ? 'STRONG'
        : mb.label === 'no edge' ? 'WEAK' : 'MODERATE';
      historicalEdgeDetail = `${matchTrades.length} historical trades in comparable environment: ` +
        `${(mb.winRate * 100).toFixed(0)}% WR` +
        (mb.sharpe != null ? `, ${mb.sharpe.toFixed(2)} Sharpe` : '');
    }

    currentMarket = {
      primary: lPri, primaryDetail,
      rates: lRates, ratesDetail,
      volatility: lVol, volatilityDetail,
      credit: lCredit, creditDetail,
      breadth: lBreadth, breadthDetail,
      historicalEdge, historicalEdgeDetail,
    };
  } catch (_) { /* current market is best-effort */ }

  // Biggest disparity: best vs worst 2D combo (primary × volatility) with N ≥ 5
  let disparityCallout = '';
  try {
    const PRIMARIES: PrimaryRegime[] = ['bull', 'bear', 'chop'];
    const VOLS: VolRegime[] = ['calm', 'elevated', 'stressed'];
    const combos: Array<{ key: string; bucket: RegimeBucket }> = [];
    for (const p of PRIMARIES) {
      for (const v of VOLS) {
        const t = tagged.filter(d => d.primary === p && d.volatility === v).map(d => d.trade);
        if (t.length >= 5) {
          combos.push({ key: `${p.toUpperCase()} + ${v.toUpperCase()} VIX`, bucket: computeBucket(`${p}+${v}`, t) });
        }
      }
    }
    if (combos.length >= 2) {
      combos.sort((a, b) => b.bucket.winRate - a.bucket.winRate);
      const best  = combos[0];
      const worst = combos[combos.length - 1];
      const fmt = (b: RegimeBucket) =>
        `N=${b.n}, ${(b.winRate * 100).toFixed(0)}% WR` +
        (b.sharpe != null ? `, Sharpe ${b.sharpe.toFixed(2)}` : '');
      disparityCallout =
        `Strategy edge is concentrated in ${best.key} conditions (${fmt(best.bucket)}). ` +
        `In ${worst.key} conditions, performance is notably different (${fmt(worst.bucket)}). ` +
        `The apparent overall edge may be driven by specific market environments rather than broad applicability.`;
    }
  } catch (_) { /* disparity callout is best-effort */ }

  return { byPrimary, byRates, byVolatility, byCredit, byBreadth, currentMarket, disparityCallout, chartShading };
}

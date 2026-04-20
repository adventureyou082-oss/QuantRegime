import type { Bar } from '../strategies/indicators.js';
import type { BacktestTrade } from '../strategies/backtest.js';
import { sma, ema, rsi, atr, adx } from '../strategies/indicators.js';
import { mean, stddev, median, welchTTest, cohensD, chiSquared } from './stats.js';
import { MACRO_FIELD_MAP, MACRO_FIELD_LABELS, type MacroFieldKey } from './macro-field-map.js';

export interface NumericDriver {
  type: 'numeric';
  name: string;
  label: string;
  winValues: number[];
  lossValues: number[];
  winMean: number;
  lossMean: number;
  winMedian: number;
  lossMedian: number;
  winStd: number;
  lossStd: number;
  d: number;
  absD: number;
  p: number;
  verdict: 'Strong' | 'Moderate' | 'Weak' | 'None';
  unit: string;
}

export interface CategoryStat { label: string; trades: number; wins: number; winRate: number; }
export interface CategoricalDriver {
  type: 'categorical';
  name: string;
  label: string;
  categories: CategoryStat[];
  chiSquaredP: number | null;
  chiSquaredNote: string;
}

export type Driver = NumericDriver | CategoricalDriver;

export interface DriverAnalysisResult {
  drivers: Driver[];
  summary: string[];
  totalTrades: number;
  winCount: number;
  lossCount: number;
  insufficientData: boolean;
  insufficientDataReason: string;
  cautionData: boolean;
  cautionDataReason: string;
}

const MIN_TRADES      = 20;
const CAUTION_TRADES  = 30;
const MIN_WINS        = 10;
const MIN_LOSSES      = 10;

function verdict(d: number, p: number): 'Strong' | 'Moderate' | 'Weak' | 'None' {
  const ad = Math.abs(d);
  if (ad >= 0.8 && p < 0.05) return 'Strong';
  if (ad >= 0.5 && p < 0.05) return 'Moderate';
  if (ad >= 0.2 && p < 0.10) return 'Weak';
  return 'None';
}

function filterNulls(arr: (number | null)[]): number[] {
  return arr.filter((v): v is number => v !== null && !isNaN(v));
}

const FEATURE_META_BASE: Record<string, { label: string; unit: string; interpretation: (wm: number, lm: number) => string }> = {
  rsi14AtEntry:           { label: 'RSI(14) at entry',         unit: '',    interpretation: (w, l) => `RSI averaged ${w.toFixed(1)} on wins vs ${l.toFixed(1)} on losses.` },
  volumeRatioAtEntry:     { label: 'Volume ratio at entry',    unit: 'x',   interpretation: (w, l) => `Winning entries had ${w.toFixed(2)}x avg volume; losers had ${l.toFixed(2)}x. ${w > l ? 'Above-average volume correlated with follow-through.' : 'Volume ratio was not a positive signal here.'}` },
  distanceFromEma50Pct:   { label: 'Distance from EMA(50)',    unit: '%',   interpretation: (w, l) => `At entry, wins were ${w.toFixed(1)}% from EMA(50) vs ${l.toFixed(1)}% for losses.` },
  distanceFromSma200Pct:  { label: 'Distance from SMA(200)',   unit: '%',   interpretation: (w, l) => `Wins entered ${w.toFixed(1)}% from the 200-day SMA vs ${l.toFixed(1)}% for losses.` },
  atrAtEntry:             { label: 'ATR(14) at entry',         unit: '',    interpretation: (w, l) => `ATR averaged ${w.toFixed(2)} on wins vs ${l.toFixed(2)} on losses (${w < l ? 'lower' : 'higher'} volatility on winning entries).` },
  adx14AtEntry:           { label: 'ADX(14) at entry',         unit: '',    interpretation: (w, l) => `ADX was ${w.toFixed(1)} on wins vs ${l.toFixed(1)} on losses. ${w > 25 ? 'Trending conditions favored this strategy.' : 'ADX below 25 suggests weak trend context.'}` },
  priorBarReturnPct:      { label: 'Prior-bar return',         unit: '%',   interpretation: (w, l) => `The bar before entry returned ${w.toFixed(2)}% on wins vs ${l.toFixed(2)}% on losses.` },
  symbolSectorRS63d:      { label: 'Sector RS (63d vs SPY)',   unit: '%',   interpretation: (w, l) => `Symbol's sector outperformed SPY by ${w.toFixed(2)}% on winning entries vs ${l.toFixed(2)}% on losing entries. ${w > l ? 'Entering when the sector has relative momentum improved outcomes.' : ''}` },
  marketBreadth:          { label: 'Market breadth (sectors)',  unit: '',    interpretation: (w, l) => `${w.toFixed(1)} sectors were outperforming SPY on winning entries vs ${l.toFixed(1)} on losers. ${w > 6 ? 'Broad market participation favored this strategy.' : ''}` },
  inLeadingSector:        { label: 'In leading sector',         unit: '%',   interpretation: (w, l) => `Winning entries occurred in the current leading sector ${(w * 100).toFixed(0)}% of the time vs ${(l * 100).toFixed(0)}% for losses.` },
};

// Build macro feature entries from canonical map to avoid naming drift between data and analysis layers.
const MACRO_UNITS: Record<string, string> = {
  treasury10y: '%', treasury2y: '%', yieldCurveSlope: '%', creditSpread: '%', vix: '', cpi: '', fedFunds: '%', crudeOil: '', unemployment: '',
};

const FEATURE_META: Record<string, { label: string; unit: string; interpretation: (wm: number, lm: number) => string }> = { ...FEATURE_META_BASE };
for (const k of Object.keys(MACRO_FIELD_MAP) as MacroFieldKey[]) {
  const keyName = `${k}AtEntry`;
  FEATURE_META[keyName] = {
    label: `${MACRO_FIELD_LABELS[k]}`,
    unit: MACRO_UNITS[k] ?? '',
    interpretation: (w, l) => `${MACRO_FIELD_LABELS[k]} averaged ${w.toFixed(2)} on wins vs ${l.toFixed(2)} on losses.`,
  };
}

export function computeDriverAnalysis(allBars: Bar[], trades: BacktestTrade[]): DriverAnalysisResult {
  const totalTrades = trades.length;
  const wins   = trades.filter(t => t.outcome === 'win');
  const losses = trades.filter(t => t.outcome === 'loss');
  const winCount  = wins.length;
  const lossCount = losses.length;

  if (totalTrades < MIN_TRADES) {
    return {
      drivers: [], summary: [], totalTrades, winCount, lossCount,
      insufficientData: true,
      insufficientDataReason: `Driver analysis requires at least ${MIN_TRADES} trades. Current: ${totalTrades}.`,
      cautionData: false, cautionDataReason: '',
    };
  }
  if (winCount < MIN_WINS || lossCount < MIN_LOSSES) {
    return {
      drivers: [], summary: [], totalTrades, winCount, lossCount,
      insufficientData: true,
      insufficientDataReason: `Requires at least ${MIN_WINS} wins and ${MIN_LOSSES} losses. Current: ${winCount} wins, ${lossCount} losses.`,
      cautionData: false, cautionDataReason: '',
    };
  }

  const cautionData = totalTrades < CAUTION_TRADES;
  const cautionDataReason = cautionData
    ? `Limited sample: ${totalTrades} trades (${CAUTION_TRADES}+ recommended). Results are exploratory — interpret with caution.`
    : '';

  // Build index lookup: timestamp → allBars index
  const timeToIdx = new Map<number, number>(allBars.map((b, i) => [b.time, i]));

  // Compute indicators over all bars once
  const closes    = allBars.map(b => b.close);
  const volumes   = allBars.map(b => b.volume);
  const rsi14     = rsi(closes, 14);
  const ema50     = ema(closes, 50);
  const sma200    = sma(closes, 200);
  const atr14     = atr(allBars, 14);
  const adx14Arr  = adx(allBars, 14);
  const volSma20  = sma(volumes, 20);

  // Extract feature values per trade (wins and losses separately)
  const TECH_FEAT_KEYS = [
    'rsi14AtEntry','volumeRatioAtEntry','distanceFromEma50Pct','distanceFromSma200Pct',
    'atrAtEntry','adx14AtEntry','priorBarReturnPct',
  ];
  const MACRO_FEAT_KEYS = (Object.keys(MACRO_FIELD_MAP) as string[]).map(k => `${k}AtEntry`);
  const FEAT_KEYS = [...TECH_FEAT_KEYS, ...MACRO_FEAT_KEYS, 'symbolSectorRS63d','marketBreadth','inLeadingSector'];
  type FeatKey = string;

  function extractFeatures(t: BacktestTrade): Record<FeatKey, number | null> {
    const idx = timeToIdx.get(t.entryTime);
    const bar = idx !== undefined ? allBars[idx] : null;
    const prevBar = idx !== undefined && idx > 0 ? allBars[idx - 1] : null;

    const rsiVal    = idx !== undefined ? rsi14[idx]    : null;
    const ema50Val  = idx !== undefined ? ema50[idx]    : null;
    const sma200Val = idx !== undefined ? sma200[idx]   : null;
    const atrVal    = idx !== undefined ? atr14[idx]    : null;
    const adxVal    = idx !== undefined ? adx14Arr[idx] : null;
    const vsma      = idx !== undefined ? volSma20[idx] : null;

    const close = bar?.close ?? null;
    const vol   = bar?.volume ?? null;

    const base: Record<string, number | null> = {
      rsi14AtEntry:           isNaN(rsiVal ?? NaN)   ? null : rsiVal,
      volumeRatioAtEntry:     vsma && vol !== null && vsma > 0 ? vol / vsma : null,
      distanceFromEma50Pct:   ema50Val && close !== null ? (close - ema50Val) / ema50Val * 100 : null,
      distanceFromSma200Pct:  sma200Val && close !== null ? (close - sma200Val) / sma200Val * 100 : null,
      atrAtEntry:             isNaN(atrVal ?? NaN)   ? null : atrVal,
      adx14AtEntry:           isNaN(adxVal ?? NaN)   ? null : adxVal,
      priorBarReturnPct:      prevBar && bar ? (bar.close - prevBar.close) / prevBar.close * 100 : null,
      symbolSectorRS63d:      t.context?.sectors?.relativeStrength?.rs63d ?? null,
      marketBreadth:          t.context?.sectors?.breadth       ?? null,
      inLeadingSector:        t.context?.sectors?.leading && t.context?.sectors?.relativeStrength?.sector
        ? Number(t.context.sectors.leading === t.context.sectors.relativeStrength.sector)
        : null,
    };

    // Attach macro-derived features using canonical keys (e.g. treasury10y -> treasury10yAtEntry)
    for (const mk of Object.keys(MACRO_FIELD_MAP) as MacroFieldKey[]) {
      const feat = `${mk}AtEntry`;
      base[feat] = (t.context?.macro as any)?.[mk] ?? null;
    }

    return base as Record<FeatKey, number | null>;
  }

  const winFeats  = wins.map(extractFeatures);
  const lossFeats = losses.map(extractFeatures);

  // Build numeric drivers
  const numericDrivers: NumericDriver[] = [];
  for (const key of FEAT_KEYS) {
    const wArr = filterNulls(winFeats.map(f => f[key]));
    const lArr = filterNulls(lossFeats.map(f => f[key]));
    if (wArr.length < 3 || lArr.length < 3) continue;

    const d = cohensD(wArr, lArr);
    const { p } = welchTTest(wArr, lArr);
    const meta = FEATURE_META[key] ?? { label: key, unit: '', interpretation: (w: number, l: number) => `Win mean: ${w.toFixed(2)}, Loss mean: ${l.toFixed(2)}` };

    numericDrivers.push({
      type: 'numeric',
      name: key,
      label: meta.label,
      winValues: wArr,
      lossValues: lArr,
      winMean:    mean(wArr),
      lossMean:   mean(lArr),
      winMedian:  median(wArr),
      lossMedian: median(lArr),
      winStd:     stddev(wArr),
      lossStd:    stddev(lArr),
      d,
      absD: Math.abs(d),
      p,
      verdict: verdict(d, p),
      unit: meta.unit,
    });
  }
  numericDrivers.sort((a, b) => b.absD - a.absD);

  // Categorical: day of week
  const DOW_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const dowCats: CategoryStat[] = DOW_LABELS.map(label => ({ label, trades: 0, wins: 0, winRate: 0 }));
  for (const t of trades) {
    const d = new Date(t.entryTime * 1000).getDay(); // 0=Sun,1=Mon,...
    const idx = d >= 1 && d <= 5 ? d - 1 : -1;
    if (idx < 0) continue;
    dowCats[idx].trades++;
    if (t.outcome === 'win') dowCats[idx].wins++;
  }
  dowCats.forEach(c => { c.winRate = c.trades > 0 ? c.wins / c.trades * 100 : 0; });

  let dowChi2P: number | null = null;
  let dowChi2Note = '';
  const dowActive = dowCats.filter(c => c.trades > 0);
  const dowObs = dowActive.map(c => c.trades);
  const dowExp = dowActive.map(() => totalTrades / Math.max(dowActive.length, 1));
  const hasSmallExpected = dowExp.some(e => e < 5);
  if (hasSmallExpected) {
    dowChi2Note = 'Insufficient samples per category';
  } else {
    const { p } = chiSquared(dowObs, dowExp);
    dowChi2P = p;
    dowChi2Note = p < 0.05 ? 'Significant pattern (p < 0.05)' : 'No significant pattern';
  }

  // Categorical: leading sector
  const sectorMap = new Map<string, { trades: number; wins: number }>();
  for (const t of trades) {
    const sec = t.context?.sectors?.leading || 'Unknown';
    const e = sectorMap.get(sec) ?? { trades: 0, wins: 0 };
    e.trades++;
    if (t.outcome === 'win') e.wins++;
    sectorMap.set(sec, e);
  }
  const sectorCats: CategoryStat[] = [...sectorMap.entries()]
    .map(([label, e]) => ({ label, trades: e.trades, wins: e.wins, winRate: e.trades > 0 ? e.wins / e.trades * 100 : 0 }))
    .sort((a, b) => b.trades - a.trades);

  const sectorHasSmall = sectorCats.length > 0 && (totalTrades / sectorCats.length) < 5;
  let sectorChi2P: number | null = null;
  let sectorChi2Note = sectorHasSmall ? 'Insufficient samples per category' : '';
  if (!sectorHasSmall && sectorCats.length > 1) {
    const obs = sectorCats.map(c => c.trades);
    const exp = sectorCats.map(() => totalTrades / sectorCats.length);
    const { p } = chiSquared(obs, exp);
    sectorChi2P = p;
    sectorChi2Note = p < 0.05 ? 'Significant pattern (p < 0.05)' : 'No significant pattern';
  }

  const categoricalDrivers: CategoricalDriver[] = [
    { type: 'categorical', name: 'dayOfWeek',      label: 'Day of week',     categories: dowCats,    chiSquaredP: dowChi2P,    chiSquaredNote: dowChi2Note },
    { type: 'categorical', name: 'leadingSector',  label: 'Leading sector',  categories: sectorCats, chiSquaredP: sectorChi2P, chiSquaredNote: sectorChi2Note },
  ];

  // Plain-language summary
  const summary: string[] = [];
  const topDrivers = numericDrivers.filter(d => d.verdict === 'Strong' || d.verdict === 'Moderate').slice(0, 3);
  const notPredictive = numericDrivers.filter(d => d.verdict === 'None').slice(0, 3);
  const categoricalNotPredictive = categoricalDrivers
    .filter(c => c.chiSquaredP === null || c.chiSquaredP >= 0.05)
    .map(c => c.label);

  for (let i = 0; i < topDrivers.length; i++) {
    const dr = topDrivers[i];
    const meta = FEATURE_META[dr.name];
    const prefix = i === 0 ? 'STRONGEST DRIVER' : i === 1 ? 'SECOND STRONGEST' : 'ALSO NOTABLE';
    const interp = meta ? meta.interpretation(dr.winMean, dr.lossMean) : '';
    summary.push(`${prefix}: ${dr.label}\nWinning trades: ${dr.winMean.toFixed(2)}${dr.unit} | Losing trades: ${dr.lossMean.toFixed(2)}${dr.unit}\n${interp}\n(Cohen's d = ${dr.d.toFixed(2)}, p = ${dr.p < 0.001 ? '<0.001' : dr.p.toFixed(3)})`);
  }

  const notPredictiveLabels = [...notPredictive.map(d => d.label), ...categoricalNotPredictive];
  if (notPredictiveLabels.length > 0) {
    summary.push(`NOT PREDICTIVE: ${notPredictiveLabels.join(', ')} — no statistically significant difference between winners and losers. These conditions could likely be removed without meaningful impact.`);
  }

  if (topDrivers.length === 0) {
    summary.push(`No feature shows a statistically strong separation between wins and losses. This may indicate the strategy's edge is not captured by the available features, or the sample size is too small for reliable conclusions.`);
  }

  return {
    drivers: [...numericDrivers, ...categoricalDrivers],
    summary,
    totalTrades,
    winCount,
    lossCount,
    insufficientData: false,
    insufficientDataReason: '',
    cautionData,
    cautionDataReason,
  };
}

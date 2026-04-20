import express from 'express';
import Anthropic from '@anthropic-ai/sdk';
import YahooFinance from 'yahoo-finance2';
const yahooFinance = new YahooFinance();
import path from 'path';
import { fileURLToPath } from 'url';
import { computeSignals, printDiagnostic } from './strategies/compute.js';
import { periodToTradingDays, getMaxLookback, tradingToCalendarDays } from './strategies/period.js';
import type { StrategyType } from './strategies/defaults.js';
import { runBacktest } from './strategies/backtest.js';
import type { BacktestConfig } from './strategies/backtest.js';
import { fetchFredSeries, alignMacroToBars, MACRO_SERIES } from './lib/fred-client.js';
import type { MacroSeriesId } from './lib/fred-client.js';
import { computeSectorBars } from './lib/sector-rotation.js';
import { SECTOR_ETFS } from './lib/ticker-sector-map.js';
import { computeDriverAnalysis } from './lib/driver-analysis.js';
import { computeRegimeAttribution } from './lib/regime-attribution.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/dist', express.static(path.join(__dirname, '..', 'dist')));

const client = new Anthropic();

interface BarData {
  time: number; open: number; high: number; low: number; close: number; volume: number; value: number;
}

interface ChartParams {
  ticker: string;
  period: '1d' | '5d' | '1mo' | '3mo' | '6mo' | '1y' | '2y' | '3y' | '5y';
  chartType: 'candlestick' | 'line' | 'area';
  strategy: StrategyType;
  strategyParams: Record<string, unknown>;
  backtestConfig?: Partial<BacktestConfig>;
  viewMode?: 'full' | 'chart-only';
}

// 15-minute bar cache
interface CacheEntry { data: BarData[]; expiresAt: number; }
const barCache = new Map<string, CacheEntry>();
function getCached(key: string): BarData[] | null {
  const e = barCache.get(key);
  return e && Date.now() < e.expiresAt ? e.data : null;
}
function setCache(key: string, data: BarData[]): void {
  barCache.set(key, { data, expiresAt: Date.now() + 15 * 60_000 });
}

// 24-hour sector price cache: ticker:fetchFrom → Map<timestamp, close>
interface SectorCacheEntry { data: Map<number, number>; expiresAt: number; }
const sectorCache = new Map<string, SectorCacheEntry>();
function getSectorCached(key: string): Map<number, number> | null {
  const e = sectorCache.get(key);
  return e && Date.now() < e.expiresAt ? e.data : null;
}
function setSectorCache(key: string, data: Map<number, number>): void {
  sectorCache.set(key, { data, expiresAt: Date.now() + 24 * 60 * 60_000 });
}

function getInterval(period: string): '1h' | '1d' | '1wk' | '1mo' {
  if (['1d', '5d'].includes(period)) return '1h';
  if (['1mo', '3mo', '6mo'].includes(period)) return '1d';
  if (period === '1y') return '1d';
  if (['2y', '3y'].includes(period)) return '1wk';
  return '1mo';
}

app.post('/api/prompt', async (req, res) => {
  try {
    const { prompt } = req.body as { prompt: string };

    const response = await client.messages.create({
      model: 'claude-opus-4-7',
      max_tokens: 512,
      system: `You extract chart parameters from user prompts. Always include every required field.
- strategy: use "none" if no strategy is mentioned; otherwise pick the closest match.
- strategyParams: extract ANY numeric overrides the user mentions. Use these EXACT canonical field names:
    rsiPeriod, rsiEntryThreshold (RSI entry level / "RSI below X" / "RSI threshold X"),
    rsiExitThreshold, smaFilterPeriod, emaFilterPeriod, atrPeriod,
    tpAtrMultiplier ("X ATR take profit"), slAtrMultiplier ("X ATR stop"),
    trailAtrMultiplier, timeStopBars, volumeMultiplier,
    breakoutPeriod ("X day lookback"), rocPeriod, rocThreshold ("X% ROC"),
    volBreakoutMultiplier, showTpSlLines (boolean, "with TP/SL levels").
  Return {} only if the user mentions no overrides.
- backtestConfig: extract account overrides: initialCapital ("$Xk" → X*1000, "$X" → X),
    riskPerTrade ("X% per trade" → X/100), allowShorts (boolean, "allow shorts" → true).
  Return {} if none mentioned.
- viewMode: "chart-only" if user says "chart only"; otherwise "full" for any strategy prompt.`,
      tools: [{
        name: 'render_chart',
        description: 'Renders a stock chart. ALWAYS set strategy to "none" if no strategy mentioned. ALWAYS include strategyParams as {} if no overrides mentioned.',
        input_schema: {
          type: 'object',
          properties: {
            ticker:    { type: 'string', description: 'Stock ticker symbol' },
            period:    { type: 'string', enum: ['1d', '5d', '1mo', '3mo', '6mo', '1y', '2y', '3y', '5y'] },
            chartType: { type: 'string', enum: ['candlestick', 'line', 'area'] },
            strategy:  { type: 'string', enum: ['none', 'trend-pullback', 'breakout', 'mean-reversion', 'momentum', 'volatility-breakout'] },
            strategyParams: {
              type: 'object',
              description: 'Canonical parameter overrides',
              properties: {
                rsiPeriod:            { type: 'number' },
                rsiEntryThreshold:    { type: 'number' },
                rsiExitThreshold:     { type: 'number' },
                smaFilterPeriod:      { type: 'number' },
                emaFilterPeriod:      { type: 'number' },
                atrPeriod:            { type: 'number' },
                tpAtrMultiplier:      { type: 'number' },
                slAtrMultiplier:      { type: 'number' },
                trailAtrMultiplier:   { type: 'number' },
                timeStopBars:         { type: 'number' },
                volumeMultiplier:     { type: 'number' },
                breakoutPeriod:       { type: 'number' },
                rocPeriod:            { type: 'number' },
                rocThreshold:         { type: 'number' },
                volBreakoutMultiplier:{ type: 'number' },
                showTpSlLines:        { type: 'boolean' },
              },
              additionalProperties: false,
            },
            backtestConfig: {
              type: 'object',
              description: 'Account / simulation overrides',
              properties: {
                initialCapital: { type: 'number' },
                riskPerTrade:   { type: 'number' },
                allowShorts:    { type: 'boolean' },
              },
              additionalProperties: false,
            },
            viewMode: { type: 'string', enum: ['full', 'chart-only'] },
          },
          required: ['ticker', 'period', 'chartType', 'strategy', 'strategyParams', 'backtestConfig', 'viewMode'],
          additionalProperties: false,
        },
      }],
      tool_choice: { type: 'tool', name: 'render_chart' },
      messages: [{ role: 'user', content: prompt }],
    });

    const toolUse = response.content.find(b => b.type === 'tool_use');
    if (!toolUse || toolUse.type !== 'tool_use') {
      res.status(500).json({ error: 'Could not parse prompt' }); return;
    }

    const params = toolUse.input as ChartParams;
    params.strategy      = params.strategy      ?? 'none';
    params.strategyParams = params.strategyParams ?? {};
    console.log('Parsed:', params);

    const strategyActive = params.strategy !== 'none';
    const interval = strategyActive ? '1d' : getInterval(params.period);

    // Warm-up window: enough bars for all indicators to be valid at displayStartIdx
    let fetchFrom: Date;
    let displayTradingDays = 0;

    if (strategyActive) {
      displayTradingDays = periodToTradingDays(params.period);
      const maxLookback  = getMaxLookback(params.strategy);
      const buffer       = 20;
      // Ensure warmup covers sector RS window (63 bars) so early-entry trades get sector context
      const warmup = Math.max(maxLookback, 63) + buffer;
      const totalTradingDays = displayTradingDays + warmup;
      const calendarDays = tradingToCalendarDays(totalTradingDays);
      fetchFrom = new Date(Date.now() - calendarDays * 86_400_000);
    } else {
      const calMap: Record<string, number> = {
        '1d': 1, '5d': 5, '1mo': 30, '3mo': 90,
        '6mo': 180, '1y': 365, '2y': 730, '3y': 1095, '5y': 1825,
      };
      fetchFrom = new Date(Date.now() - (calMap[params.period] ?? 30) * 86_400_000);
    }

    const cacheKey = `${params.ticker}:${interval}:${fetchFrom.toDateString()}`;
    let allData = getCached(cacheKey);

    if (!allData) {
      const result = await yahooFinance.chart(
        params.ticker,
        { period1: fetchFrom, period2: new Date(), interval },
        { validateResult: false },
      );
      const { quotes } = result as { quotes: Array<{ date: Date; open: number | null; high: number | null; low: number | null; close: number | null; volume: number | null }> };
      allData = (quotes ?? [])
        .filter(q => q.open != null && q.high != null && q.low != null && q.close != null)
        .map(q => ({
          time:   Math.floor(q.date.getTime() / 1000),
          open:   q.open   as number,
          high:   q.high   as number,
          low:    q.low    as number,
          close:  q.close  as number,
          volume: (q.volume ?? 0) as number,
          value:  q.close  as number,
        }));
      setCache(cacheKey, allData);
    }

    // Split into warm-up (for indicator computation) and display (for chart + signal scan)
    const displayStartIdx = strategyActive
      ? Math.max(0, allData.length - displayTradingDays)
      : 0;
    const displayData = allData.slice(displayStartIdx);

    console.log(strategyActive
      ? `Fetched ${allData.length} bars (${displayData.length} display + ${displayStartIdx} warm-up). Scanned ${displayData.length} bars.`
      : `Bars fetched: ${allData.length}`);

    // ── [4.0] Enrich bars with macro + sector context (non-blocking) ──────────
    if (strategyActive && allData.length > 0) {
      try {
        const firstDate = new Date(allData[0].time * 1000).toISOString().slice(0, 10);
        const lastDate  = new Date(allData[allData.length - 1].time * 1000).toISOString().slice(0, 10);
        const barDates  = allData.map(b => new Date(b.time * 1000).toISOString().slice(0, 10));

        // Fetch all FRED series in parallel
        const fredResults = await Promise.all(
          MACRO_SERIES.map(id => fetchFredSeries(id, firstDate, lastDate).then(obs => [id, obs] as [MacroSeriesId, typeof obs]))
        );
        const allSeries = new Map(fredResults);
        const macroRows = alignMacroToBars(allSeries, barDates);
        macroRows.forEach((macro, i) => { (allData[i] as unknown as Record<string, unknown>).macro = macro; });

        // Fetch sector ETF prices + SPY sequentially (avoids Yahoo Finance rate limiting)
        const etfsToFetch = [...SECTOR_ETFS, 'SPY'].filter(e => e !== params.ticker.toUpperCase());
        const sectorResults: Array<readonly [string, Map<number, number> | null]> = [];
        for (const etf of etfsToFetch) {
          const cacheKey = `sector:${etf}:${fetchFrom.toDateString()}`;
          const cached = getSectorCached(cacheKey);
          if (cached) {
            console.log(`[sectors] cache hit: ${etf}`);
            sectorResults.push([etf, cached] as const);
            continue;
          }
          try {
            const r = await yahooFinance.chart(etf, { period1: fetchFrom, period2: new Date(), interval: '1d' }, { validateResult: false });
            const quotes = (r as { quotes: Array<{ date: Date; close: number | null }> }).quotes ?? [];
            const priceMap = new Map<number, number>();
            for (const q of quotes) {
              if (q.close != null) priceMap.set(Math.floor(q.date.getTime() / 1000), q.close);
            }
            setSectorCache(cacheKey, priceMap);
            sectorResults.push([etf, priceMap] as const);
          } catch (err) {
            console.warn(`[sectors] fetch failed for ${etf}:`, err);
            sectorResults.push([etf, null] as const);
          }
        }
        const sectorRawData = new Map<string, Map<number, number>>();
        let spyPricesAligned: number[] = allData.map(() => NaN);
        let sectorFetchCount = 0;
        for (const [etf, pmap] of sectorResults) {
          if (!pmap) { console.log(`[sectors] ${etf}: no data`); continue; }
          sectorFetchCount++;
          if (etf === 'SPY') {
            let last = NaN;
            spyPricesAligned = allData.map(b => {
              if (pmap.has(b.time)) last = pmap.get(b.time)!;
              return last;
            });
            console.log(`[sectors] SPY aligned: ${pmap.size} bars`);
          } else {
            sectorRawData.set(etf, pmap);
          }
        }
        console.log(`[sectors] fetched ${sectorFetchCount}/${[...SECTOR_ETFS, 'SPY'].length} ETFs, sectorRawData has ${sectorRawData.size} entries`);
        // If primary symbol is SPY, use its own prices
        if (params.ticker.toUpperCase() === 'SPY') {
          spyPricesAligned = allData.map(b => b.close);
          console.log('[sectors] SPY is primary ticker — using its own close prices');
        }

        const sectorTimeline = computeSectorBars(
          params.ticker.toUpperCase(),
          allData.map(b => b.time),
          sectorRawData,
          spyPricesAligned,
        );
        let sectorAttached = 0;
        for (const bar of allData) {
          const sb = sectorTimeline.get(bar.time);
          if (sb) { (bar as unknown as Record<string, unknown>).sectors = sb; sectorAttached++; }
        }
        // Sample the first non-empty sector bar for verification
        const firstFilled = allData.find(b => (b as unknown as Record<string,unknown>).sectors && ((b as unknown as Record<string,unknown>).sectors as {leading:string}).leading !== '');
        console.log(`[sectors] attached to ${sectorAttached} bars. First filled bar: ${firstFilled ? JSON.stringify((firstFilled as unknown as Record<string,unknown>).sectors) : 'none'}`);
      } catch (e) {
        console.warn('[4.0] Macro/sector enrichment failed (non-blocking):', e);
      }
    }
    // ── end [4.0] ─────────────────────────────────────────────────────────────

    let signals = null;
    let backtest = null;
    if (strategyActive && allData.length > 0) {
      try {
        signals = computeSignals(allData, params.strategy as Exclude<StrategyType, 'none'>, params.strategyParams, displayStartIdx);
        printDiagnostic(params.ticker, params.period, params.strategy, allData, displayStartIdx, signals);
      } catch (e) {
        console.warn('Signal computation failed:', e);
      }

      if (signals && params.viewMode !== 'chart-only') {
        try {
          backtest = runBacktest(displayData, signals, params.backtestConfig ?? {});
          const m = backtest.metrics;
          console.log(
            `Backtest: ${backtest.trades.length} trades | ` +
            `Return ${m.totalReturn.toFixed(1)}% | ` +
            `Sharpe ${m.sharpeRatio?.toFixed(2) ?? '—'} | ` +
            `MaxDD ${m.maxDrawdownPct.toFixed(1)}%`
          );
        } catch (e) {
          console.warn('Backtest failed:', e);
        }
      }
    }

    // ── [4.1] Driver analysis (non-blocking) ──────────────────────────────────
    let driverAnalysis = null;
    if (backtest && backtest.trades.length > 0) {
      try {
        driverAnalysis = computeDriverAnalysis(allData, backtest.trades);
        console.log(`Driver analysis: ${driverAnalysis.insufficientData ? driverAnalysis.insufficientDataReason : `${driverAnalysis.drivers.filter(d => d.type === 'numeric').length} features ranked`}`);
      } catch (e) {
        console.warn('Driver analysis failed (non-blocking):', e);
      }
    }

    // ── [4.2] Regime attribution (non-blocking) ────────────────────────────────
    let regimeAttribution = null;
    if (backtest && backtest.trades.length > 0) {
      try {
        regimeAttribution = computeRegimeAttribution(allData, backtest.trades);
        // Slice chart shading to display bars only
        regimeAttribution = {
          ...regimeAttribution,
          chartShading: regimeAttribution.chartShading.slice(displayStartIdx),
        };
        console.log(`Regime attribution: ${regimeAttribution.byPrimary.map((b: {regime:string;n:number}) => `${b.regime}(${b.n})`).join(',')}`);
      } catch (e) {
        console.warn('Regime attribution failed (non-blocking):', e);
      }
    }

    const showTpSl = !!(params.strategyParams as Record<string, unknown>)?.showTpSlLines;
    res.json({
      ticker: params.ticker,
      chartType: params.chartType,
      period: params.period,
      strategy: params.strategy,
      strategyParams: params.strategyParams,
      viewMode: params.viewMode ?? 'full',
      data: displayData,   // warm-up bars excluded from chart
      signals,
      showTpSlLines: showTpSl,
      backtest,
      driverAnalysis,
      regimeAttribution,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: String(err) });
  }
});

// ── [4.3] Walk-Forward Validation ───────────────────────────────────────────

interface WfvSplitMetrics {
  trades: number;
  winRate: number;
  sharpe: number | null;
  profitFactor: number | null;
  maxDD: number;
}

function runWfvSplit(
  allBarsSlice: ReturnType<typeof getCached> & object[],
  scanStartIdx: number,
  strategy: Exclude<StrategyType, 'none'>,
  params: Record<string, unknown>,
  cfg: Partial<BacktestConfig>,
): WfvSplitMetrics {
  const sigs = computeSignals(allBarsSlice as Parameters<typeof computeSignals>[0], strategy, params, scanStartIdx);
  const displaySlice = (allBarsSlice as Parameters<typeof computeSignals>[0]).slice(scanStartIdx);
  const bt = runBacktest(displaySlice, sigs, cfg);
  const m = bt.metrics;
  return { trades: m.totalTrades, winRate: m.winRate / 100, sharpe: m.sharpeRatio, profitFactor: m.profitFactor, maxDD: m.maxDrawdownPct };
}

app.post('/api/walk-forward', async (req, res) => {
  try {
    const { ticker, period, strategy, strategyParams, backtestConfig, mode } =
      req.body as { ticker: string; period: string; strategy: string; strategyParams: Record<string, unknown>; backtestConfig: Partial<BacktestConfig>; mode: 'A' | 'B' };

    if (!strategy || strategy === 'none') {
      res.status(400).json({ error: 'Walk-forward requires an active strategy.' }); return;
    }

    const LONG_PERIODS = ['1y', '2y', '3y', '5y'];
    if (!LONG_PERIODS.includes(period)) {
      res.json({ error: `Walk-forward requires at least 1 year of data. Current period: ${period}.` }); return;
    }

    // Fetch bars — reuses same cache key as main endpoint
    const displayTradingDays = periodToTradingDays(period as Parameters<typeof periodToTradingDays>[0]);
    const maxLookback = getMaxLookback(strategy as StrategyType);
    const warmup = Math.max(maxLookback, 63) + 20;
    const calendarDays = tradingToCalendarDays(displayTradingDays + warmup);
    const fetchFrom = new Date(Date.now() - calendarDays * 86_400_000);
    const cacheKey = `${ticker}:1d:${fetchFrom.toDateString()}`;

    let allData = getCached(cacheKey);
    if (!allData) {
      const result = await yahooFinance.chart(
        ticker,
        { period1: fetchFrom, period2: new Date(), interval: '1d' },
        { validateResult: false },
      );
      const { quotes } = result as { quotes: Array<{ date: Date; open: number | null; high: number | null; low: number | null; close: number | null; volume: number | null }> };
      allData = (quotes ?? [])
        .filter(q => q.open != null && q.high != null && q.low != null && q.close != null)
        .map(q => ({ time: Math.floor(q.date.getTime() / 1000), open: q.open as number, high: q.high as number, low: q.low as number, close: q.close as number, volume: (q.volume ?? 0) as number, value: q.close as number }));
      setCache(cacheKey, allData);
    }

    const displayStartIdx = Math.max(0, allData.length - displayTradingDays);
    const displayData = allData.slice(displayStartIdx);

    if (displayData.length < 50) {
      res.json({ error: 'Insufficient data for walk-forward analysis.' }); return;
    }

    // 70/30 calendar-date split
    const T0 = displayData[0].time;
    const T1 = displayData[displayData.length - 1].time;
    const Tsplit = Math.floor(T0 + 0.70 * (T1 - T0));
    let splitDispIdx = -1;
    for (let i = 0; i < displayData.length; i++) {
      if (displayData[i].time <= Tsplit) splitDispIdx = i;
    }

    if (splitDispIdx < 10) { res.json({ error: 'In-sample period too short after split.' }); return; }
    if (splitDispIdx >= displayData.length - 5) { res.json({ error: 'Out-of-sample period too short.' }); return; }

    const isBarsAll = allData.slice(0, displayStartIdx + splitDispIdx + 1) as typeof allData;
    const oosStartAllIdx = displayStartIdx + splitDispIdx + 1;

    const fmtDate = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);

    let finalParams = strategyParams;
    let isM  = runWfvSplit(isBarsAll as never, displayStartIdx, strategy as Exclude<StrategyType,'none'>, strategyParams, backtestConfig ?? {});
    let oosM = runWfvSplit(allData   as never, oosStartAllIdx,  strategy as Exclude<StrategyType,'none'>, strategyParams, backtestConfig ?? {});

    // Mode B: grid search over in-sample
    if (mode === 'B') {
      const RSI_VALS = [30, 35, 40, 45];
      const TP_VALS  = [1.5, 2.0, 2.5, 3.0];
      let bestSharpe = isM.sharpe ?? -Infinity;
      finalParams = strategyParams;

      for (const rsiVal of RSI_VALS) {
        for (const tpVal of TP_VALS) {
          const gp = { ...strategyParams, rsiEntryThreshold: rsiVal, tpAtrMultiplier: tpVal };
          const trial = runWfvSplit(isBarsAll as never, displayStartIdx, strategy as Exclude<StrategyType,'none'>, gp, backtestConfig ?? {});
          if ((trial.sharpe ?? -Infinity) > bestSharpe) { bestSharpe = trial.sharpe!; finalParams = gp; isM = trial; }
        }
      }
      oosM = runWfvSplit(allData as never, oosStartAllIdx, strategy as Exclude<StrategyType,'none'>, finalParams, backtestConfig ?? {});
    }

    // Degradation (positive = improvement, negative = degradation; maxDD positive = worse)
    function degradPct(isV: number | null, oosV: number | null): number | null {
      if (isV == null || oosV == null || isV === 0) return null;
      return (oosV - isV) / Math.abs(isV) * 100;
    }

    // Grade based on Sharpe degradation
    function gradeResult(isSh: number | null, oosSh: number | null): { grade: string; note: string } {
      if (oosSh !== null && oosSh < 0) return { grade: 'F', note: 'Negative out-of-sample Sharpe — likely overfit' };
      if (isSh == null || isSh <= 0)   return { grade: 'F', note: 'In-sample Sharpe ≤ 0 — grade cannot be assessed' };
      const d = (isSh - (oosSh ?? 0)) / Math.abs(isSh) * 100;
      if (d <= 10) return { grade: 'A+', note: 'Excellent robustness — performance nearly identical in- and out-of-sample' };
      if (d <= 25) return { grade: 'A',  note: 'Good robustness — performance held up well out-of-sample' };
      if (d <= 40) return { grade: 'B',  note: 'Mild degradation — within normal bounds for strategy testing' };
      if (d <= 60) return { grade: 'C',  note: 'Moderate degradation — some parameter sensitivity present' };
      if (d <= 80) return { grade: 'D',  note: 'Notable degradation — strategy may be partly overfit' };
      return { grade: 'F', note: 'Significant degradation — strategy likely overfit to in-sample conditions' };
    }

    const { grade, note: gradeNote } = gradeResult(isM.sharpe, oosM.sharpe);

    let verdictText = '';
    if (oosM.trades === 0) {
      verdictText = 'No trades occurred in the out-of-sample period — insufficient data to assess robustness.';
    } else if (isM.sharpe != null && oosM.sharpe != null) {
      const dir = oosM.sharpe < isM.sharpe ? 'dropped' : 'improved';
      verdictText = `Sharpe ${dir} from ${isM.sharpe.toFixed(2)} (in-sample) to ${oosM.sharpe.toFixed(2)} (out-of-sample).`;
    } else if (isM.sharpe != null) {
      verdictText = `In-sample Sharpe: ${isM.sharpe.toFixed(2)}. Out-of-sample Sharpe could not be computed.`;
    }

    const isTradesCount  = isM.trades;
    const oosTradesCount = oosM.trades;

    console.log(`[WFV] ${ticker} ${period} mode=${mode||'A'} IS:${isTradesCount}t Sharpe=${isM.sharpe?.toFixed(2)} OOS:${oosTradesCount}t Sharpe=${oosM.sharpe?.toFixed(2)} grade=${grade}`);

    res.json({
      inSampleStart:  fmtDate(displayData[0].time),
      inSampleEnd:    fmtDate(displayData[splitDispIdx].time),
      oosStart:       fmtDate(displayData[splitDispIdx + 1].time),
      oosEnd:         fmtDate(displayData[displayData.length - 1].time),
      mode: mode || 'A',
      bestParams: mode === 'B' ? finalParams : null,
      inSample:    isM,
      outOfSample: oosM,
      degradation: {
        winRate:      degradPct(isM.winRate,      oosM.winRate),
        sharpe:       degradPct(isM.sharpe,       oosM.sharpe),
        profitFactor: degradPct(isM.profitFactor, oosM.profitFactor),
        maxDD:        degradPct(isM.maxDD,        oosM.maxDD),
      },
      grade,
      gradeNote,
      verdictText,
    });
  } catch (err) {
    console.error('[WFV]', err);
    res.status(500).json({ error: String(err) });
  }
});

const PORT = 3000;
app.listen(PORT, () => console.log(`AI Chart server → http://localhost:${PORT}`));

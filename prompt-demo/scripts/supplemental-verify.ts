import YahooFinance from 'yahoo-finance2';
import fs from 'fs/promises';
import path from 'path';

import { computeSignals } from '../strategies/compute.js';
import { runBacktest } from '../strategies/backtest.js';
import { periodToTradingDays, getMaxLookback, tradingToCalendarDays } from '../strategies/period.js';
import { fetchFredSeries, alignMacroToBars, MACRO_SERIES } from '../lib/fred-client.js';
import { computeSectorBars } from '../lib/sector-rotation.js';
import { SECTOR_ETFS } from '../lib/ticker-sector-map.js';
import { computeDriverAnalysis } from '../lib/driver-analysis.js';
import { computeRegimeAttribution } from '../lib/regime-attribution.js';

type Bar = { time: number; open: number; high: number; low: number; close: number; volume: number; value?: number; macro?: any; sectors?: any };

const OUT_DIR = path.resolve(new URL(import.meta.url).pathname, '../../out');

const yf = new (YahooFinance as any)();

async function fetchBars(ticker: string, period: string): Promise<Bar[]> {
  let displayTradingDays: number;
  try { displayTradingDays = periodToTradingDays(period); }
  catch (e) {
    // Support N years like '10y' as fallback (approx. 252 trading days/year)
    const m = String(period).match(/^(\d+)y$/);
    if (m) displayTradingDays = parseInt(m[1], 10) * 252;
    else throw e;
  }
  const maxLookback = getMaxLookback('breakout');
  const warmup = Math.max(maxLookback, 63) + 20;
  const totalTradingDays = displayTradingDays + warmup;
  const calendarDays = tradingToCalendarDays(totalTradingDays);
  const fetchFrom = new Date(Date.now() - calendarDays * 86_400_000);

  const result = await yf.chart(ticker, { period1: fetchFrom, period2: new Date(), interval: '1d' }, { validateResult: false });
  const quotes = (result as any).quotes ?? [];
  const allData: Bar[] = (quotes)
    .filter((q: any) => q.open != null && q.high != null && q.low != null && q.close != null)
    .map((q: any) => ({ time: Math.floor(q.date.getTime() / 1000), open: q.open, high: q.high, low: q.low, close: q.close, volume: q.volume ?? 0, value: q.close }));
  return allData;
}

async function enrichMacro(allData: Bar[]) {
  if (!allData || allData.length === 0) return;
  const firstDate = new Date(allData[0].time * 1000).toISOString().slice(0, 10);
  const lastDate  = new Date(allData[allData.length - 1].time * 1000).toISOString().slice(0, 10);
  const barDates  = allData.map(b => new Date(b.time * 1000).toISOString().slice(0, 10));

  const fredResults = await Promise.all(MACRO_SERIES.map(id => fetchFredSeries(id, firstDate, lastDate).then(obs => [id, obs] as const)));
  const allSeries = new Map(fredResults as any);
  const macroRows = alignMacroToBars(allSeries, barDates);
  macroRows.forEach((m, i) => { allData[i].macro = m; });
}

async function enrichSectors(allData: Bar[], ticker: string) {
  const fetchFrom = new Date(allData[0].time * 1000);
  const etfsToFetch = [...SECTOR_ETFS, 'SPY'].filter(e => e !== ticker.toUpperCase());
  const sectorResults: Array<readonly [string, Map<number, number> | null]> = [];
  for (const etf of etfsToFetch) {
    try {
      const r = await yf.chart(etf, { period1: fetchFrom, period2: new Date(), interval: '1d' }, { validateResult: false });
      const quotes = (r as any).quotes ?? [];
      const priceMap = new Map<number, number>();
      for (const q of quotes) if (q.close != null) priceMap.set(Math.floor(q.date.getTime() / 1000), q.close);
      sectorResults.push([etf, priceMap] as const);
    } catch (err) {
      console.warn(`sector fetch ${etf} failed:`, err);
      sectorResults.push([etf, null] as const);
    }
  }

  const sectorRawData = new Map<string, Map<number, number>>();
  let spyPricesAligned: number[] = allData.map(() => NaN);
  for (const [etf, pmap] of sectorResults) {
    if (!pmap) continue;
    if (etf === 'SPY') {
      let last = NaN;
      spyPricesAligned = allData.map(b => { if (pmap.has(b.time)) last = pmap.get(b.time)!; return last; });
    } else {
      sectorRawData.set(etf, pmap);
    }
  }
  if (ticker.toUpperCase() === 'SPY') spyPricesAligned = allData.map(b => b.close);

  const sectorTimeline = computeSectorBars(ticker.toUpperCase(), allData.map(b => b.time), sectorRawData, spyPricesAligned);
  for (const bar of allData) { const sb = sectorTimeline.get(bar.time); if (sb) bar.sectors = sb; }
}

function fmtName(ticker: string, strategy: string, period: string) { return `${ticker}-${strategy}-${period}`.replace(/\W+/g, '_'); }

async function tryCandidates() {
  await fs.mkdir(OUT_DIR, { recursive: true });

  const candidates = [
    { ticker: 'SPY', strategy: 'breakout', period: '10y' },
    { ticker: 'SPY', strategy: 'mean-reversion', period: '10y' },
    { ticker: 'QQQ', strategy: 'breakout', period: '10y' },
    { ticker: 'NVDA', strategy: 'mean-reversion', period: '10y' },
    { ticker: 'AAPL', strategy: 'breakout', period: '10y' },
    { ticker: 'TSLA', strategy: 'breakout', period: '10y' },
    { ticker: 'MSFT', strategy: 'mean-reversion', period: '10y' },
    { ticker: 'SPY', strategy: 'breakout', period: '5y' },
    { ticker: 'QQQ', strategy: 'mean-reversion', period: '5y' },
    { ticker: 'QQQ', strategy: 'momentum', period: '5y' },
    { ticker: 'QQQ', strategy: 'breakout', period: '5y' },
    { ticker: 'QQQ', strategy: 'mean-reversion', period: '10y' },
    { ticker: 'AAPL', strategy: 'trend-pullback', period: '5y' },
    { ticker: 'AAPL', strategy: 'trend-pullback', period: '3y' },
    { ticker: 'NVDA', strategy: 'breakout', period: '5y' },
    { ticker: 'NVDA', strategy: 'momentum', period: '5y' },
    { ticker: 'TSLA', strategy: 'breakout', period: '5y' },
    { ticker: 'TSLA', strategy: 'momentum', period: '5y' },
    { ticker: 'MSFT', strategy: 'breakout', period: '5y' },
    { ticker: 'AMZN', strategy: 'breakout', period: '5y' },
  ];

  for (const c of candidates) {
    try {
      console.log(`\n=== Trying ${c.ticker} ${c.strategy} ${c.period} ===`);
      const allData = await fetchBars(c.ticker, c.period);
      if (!allData || allData.length === 0) { console.log('No bars fetched'); continue; }

      // Enrich with macro + sectors (best-effort)
      try { await enrichMacro(allData); } catch (e) { console.warn('macro enrich failed', e); }
      try { await enrichSectors(allData, c.ticker); } catch (e) { console.warn('sector enrich failed', e); }

      let displayTradingDays: number;
      try { displayTradingDays = periodToTradingDays(c.period); }
      catch (e) {
        const m = String(c.period).match(/^(\d+)y$/);
        if (m) displayTradingDays = parseInt(m[1], 10) * 252;
        else throw e;
      }
      const displayStartIdx = Math.max(0, allData.length - displayTradingDays);
      const signals = computeSignals(allData as any, c.strategy as any, {}, displayStartIdx);
      const displayData = allData.slice(displayStartIdx);
      const bt = runBacktest(displayData as any, signals as any, {});
      console.log(`Backtest trades=${bt.trades.length} wins=${bt.trades.filter(t=>t.outcome==='win').length} losses=${bt.trades.filter(t=>t.outcome==='loss').length}`);

      const wins = bt.trades.filter(t => t.outcome === 'win').length;
      const losses = bt.trades.filter(t => t.outcome === 'loss').length;
      if (bt.trades.length >= 30 && wins >= 10 && losses >= 10) {
        const name = fmtName(c.ticker, c.strategy, c.period);
        // Driver analysis
        const da = computeDriverAnalysis(allData as any, bt.trades as any);
        await fs.writeFile(path.join(OUT_DIR, `driver-${name}.json`), JSON.stringify(da, null, 2));
        await fs.writeFile(path.join(OUT_DIR, `driver-${name}.html`), `<pre>${JSON.stringify(da, null, 2)}</pre>`);

        // Regime attribution
        const ra = computeRegimeAttribution(allData as any, bt.trades as any);
        await fs.writeFile(path.join(OUT_DIR, `regime-${name}.json`), JSON.stringify(ra, null, 2));
        await fs.writeFile(path.join(OUT_DIR, `regime-${name}.html`), `<pre>${JSON.stringify(ra, null, 2)}</pre>`);

        // Walk-forward (replicate server logic)
        const displayDataFull = allData.slice(displayStartIdx);
        const T0 = displayDataFull[0].time;
        const T1 = displayDataFull[displayDataFull.length - 1].time;
        const Tsplit = Math.floor(T0 + 0.70 * (T1 - T0));
        let splitDispIdx = -1;
        for (let i = 0; i < displayDataFull.length; i++) if (displayDataFull[i].time <= Tsplit) splitDispIdx = i;

        const isBarsAll = allData.slice(0, displayStartIdx + splitDispIdx + 1);
        const oosStartAllIdx = displayStartIdx + splitDispIdx + 1;

        function runWfvSplit(allBarsSlice: Bar[], scanStartIdx: number) {
          const sigs = computeSignals(allBarsSlice as any, c.strategy as any, {}, scanStartIdx);
          const displaySlice = allBarsSlice.slice(scanStartIdx);
          const btr = runBacktest(displaySlice as any, sigs as any, {});
          const m = btr.metrics;
          return { trades: m.totalTrades, winRate: m.winRate, sharpe: m.sharpeRatio, profitFactor: m.profitFactor, maxDD: m.maxDrawdownPct };
        }

        const isM = runWfvSplit(isBarsAll as any, displayStartIdx);
        const oosM = runWfvSplit(allData as any, oosStartAllIdx);

        function degradPct(isV: number | null, oosV: number | null): number | null {
          if (isV == null || oosV == null || isV === 0) return null; return (oosV - isV) / Math.abs(isV) * 100;
        }
        function gradeResult(isSh: number | null, oosSh: number | null) {
          if (oosSh !== null && oosSh < 0) return { grade: 'F', note: 'Negative out-of-sample Sharpe — likely overfit' };
          if (isSh == null || isSh <= 0) return { grade: 'F', note: 'In-sample Sharpe ≤ 0 — grade cannot be assessed' };
          const d = (isSh - (oosSh ?? 0)) / Math.abs(isSh) * 100;
          if (d <= 10) return { grade: 'A+', note: 'Excellent robustness — performance nearly identical in- and out-of-sample' };
          if (d <= 25) return { grade: 'A', note: 'Good robustness — performance held up well out-of-sample' };
          if (d <= 40) return { grade: 'B', note: 'Mild degradation — within normal bounds for strategy testing' };
          if (d <= 60) return { grade: 'C', note: 'Moderate degradation — some parameter sensitivity present' };
          if (d <= 80) return { grade: 'D', note: 'Notable degradation — strategy may be partly overfit' };
          return { grade: 'F', note: 'Significant degradation — strategy likely overfit to in-sample conditions' };
        }

        const { grade, note: gradeNote } = gradeResult(isM.sharpe, oosM.sharpe);

        const wfvOut = { inSample: isM, outOfSample: oosM, grade, gradeNote, degradation: { winRate: degradPct(isM.winRate, oosM.winRate), sharpe: degradPct(isM.sharpe, oosM.sharpe), profitFactor: degradPct(isM.profitFactor, oosM.profitFactor), maxDD: degradPct(isM.maxDD, oosM.maxDD) } };
        await fs.writeFile(path.join(OUT_DIR, `wfv-${name}.json`), JSON.stringify(wfvOut, null, 2));
        await fs.writeFile(path.join(OUT_DIR, `wfv-${name}.html`), `<pre>${JSON.stringify(wfvOut, null, 2)}</pre>`);

        console.log(`Selected configuration → ${c.ticker} ${c.strategy} ${c.period} with ${bt.trades.length} trades`);
        return { candidate: c, allData, backtest: bt, driver: da, regime: ra, wfv: wfvOut };
      }
    } catch (err) {
      console.warn('candidate failed', err);
    }
  }
  return null;
}

(async () => {
  try {
    const res = await tryCandidates();
    if (!res) console.log('\nNo candidate produced >=30 trades.');
    else console.log('\nVerification artifacts written to out/');
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

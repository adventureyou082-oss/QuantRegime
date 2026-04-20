import { SECTOR_ETFS, tickerToSector } from './ticker-sector-map.js';
import type { SectorETF } from './ticker-sector-map.js';

export interface SectorBar {
  leading: string;
  laggard: string;
  breadth: number;         // count of sectors outperforming SPY over 63 days
  relativeStrength: {
    sector: string;
    rs63d: number;         // (sector_price/sector_price[63]) - (SPY_price/SPY_price[63])
  } | null;
}

// Keyed by unix timestamp → SectorBar
export type SectorTimeline = Map<number, SectorBar>;

const RS_WINDOW = 63;

// bars must be sorted by time asc
function computeRS63(prices: number[], spyPrices: number[]): number[] {
  const rs = new Array(prices.length).fill(NaN);
  for (let i = RS_WINDOW; i < prices.length; i++) {
    const sectorRet = prices[i] / prices[i - RS_WINDOW] - 1;
    const spyRet    = spyPrices[i] / spyPrices[i - RS_WINDOW] - 1;
    rs[i] = sectorRet - spyRet;
  }
  return rs;
}

// Align sectorPrices to the main bar timestamps using forward-fill
// sectorMap: { [ticker]: Map<timestamp, close> }
function buildAligned(
  timestamps: number[],
  sectorMap: Map<string, Map<number, number>>,
): Map<string, number[]> {
  const result = new Map<string, number[]>();
  for (const [ticker, priceByTime] of sectorMap) {
    const aligned: number[] = [];
    let last = NaN;
    for (const ts of timestamps) {
      if (priceByTime.has(ts)) last = priceByTime.get(ts)!;
      aligned.push(last);
    }
    result.set(ticker, aligned);
  }
  return result;
}

export function computeSectorBars(
  mainTicker: string,
  timestamps: number[],   // main bar timestamps (unix seconds)
  sectorRawData: Map<string, Map<number, number>>,  // ticker → time→close
  spyPrices: number[],    // already aligned to timestamps
): SectorTimeline {
  const aligned  = buildAligned(timestamps, sectorRawData);
  const timeline = new Map<number, SectorBar>();

  // RS series per sector ETF
  const rsMap = new Map<SectorETF, number[]>();
  for (const etf of SECTOR_ETFS) {
    const prices = aligned.get(etf);
    if (!prices) continue;
    rsMap.set(etf, computeRS63(prices, spyPrices));
  }

  // Symbol's sector
  const symbolSectorEtf = tickerToSector(mainTicker);

  for (let i = 0; i < timestamps.length; i++) {
    if (i < RS_WINDOW) {
      // Not enough history yet — emit nulls
      timeline.set(timestamps[i], {
        leading: '',
        laggard: '',
        breadth: 0,
        relativeStrength: null,
      });
      continue;
    }

    let bestEtf = '', bestRs = -Infinity;
    let worstEtf = '', worstRs = Infinity;
    let breadth = 0;

    for (const [etf, rs] of rsMap) {
      const val = rs[i];
      if (isNaN(val)) continue;
      if (val > bestRs)  { bestRs  = val; bestEtf  = etf; }
      if (val < worstRs) { worstRs = val; worstEtf = etf; }
      if (val > 0) breadth++;
    }

    let relativeStrength: SectorBar['relativeStrength'] = null;
    if (symbolSectorEtf) {
      const rs = rsMap.get(symbolSectorEtf);
      if (rs) {
        const val = rs[i];
        relativeStrength = isNaN(val) ? null : { sector: symbolSectorEtf, rs63d: val };
      }
    } else if (SECTOR_ETFS.includes(mainTicker as SectorETF)) {
      // Symbol is itself a sector ETF
      const rs = rsMap.get(mainTicker as SectorETF);
      if (rs) {
        const val = rs[i];
        relativeStrength = isNaN(val) ? null : { sector: mainTicker, rs63d: val };
      }
    }

    timeline.set(timestamps[i], {
      leading:  bestEtf,
      laggard:  worstEtf,
      breadth,
      relativeStrength,
    });
  }

  return timeline;
}

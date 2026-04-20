const FRED_BASE = 'https://api.stlouisfed.org/fred/series/observations';
import { MACRO_FIELD_MAP, MACRO_SERIES as CANONICAL_MACRO_SERIES, type MacroFieldKey } from './macro-field-map.js';

export interface FredObs { date: string; value: number; }

// In-memory cache: seriesId → { data, expiresAt }
interface CacheEntry { data: FredObs[]; expiresAt: number; }
const cache = new Map<string, CacheEntry>();

export async function fetchFredSeries(
  seriesId: string,
  startDate: string,
  endDate: string,
): Promise<FredObs[]> {
  const key = `${seriesId}:${startDate}:${endDate}`;
  const hit = cache.get(key);
  if (hit && Date.now() < hit.expiresAt) {
    console.log(`[FRED] cache hit: ${seriesId}`);
    return hit.data;
  }

  const apiKey = process.env.FRED_API_KEY;
  if (!apiKey) {
    console.warn(`[FRED] FRED_API_KEY not set — skipping ${seriesId}`);
    return [];
  }

  const url = `${FRED_BASE}?series_id=${seriesId}&observation_start=${startDate}&observation_end=${endDate}&file_type=json&api_key=${apiKey}`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json() as { observations: Array<{ date: string; value: string }> };
    const data: FredObs[] = (json.observations ?? [])
      .filter(o => o.value !== '.' && o.value !== '')
      .map(o => ({ date: o.date, value: parseFloat(o.value) }));
    cache.set(key, { data, expiresAt: Date.now() + 24 * 60 * 60_000 });
    console.log(`[FRED] fetched ${seriesId}: ${data.length} obs`);
    return data;
  } catch (err) {
    console.warn(`[FRED] fetch failed for ${seriesId}:`, err);
    return [];
  }
}

// FRED series to fetch for macro context
export const MACRO_SERIES = CANONICAL_MACRO_SERIES as const;

export type MacroSeriesId = typeof MACRO_SERIES[number];

export interface MacroBar {
  treasury10y: number | null;
  treasury2y: number | null;
  yieldCurveSlope: number | null;
  vix: number | null;
  fedFunds: number | null;
  creditSpread: number | null;
  crudeOil: number | null;
  unemployment: number | null;
  cpi: number | null;
}

// Build a date→value map with forward-fill for a given series observations
function buildDailyMap(obs: FredObs[], dateRange: string[]): Map<string, number | null> {
  const srcMap = new Map<string, number>(obs.map(o => [o.date, o.value]));
  const result = new Map<string, number | null>();
  let last: number | null = null;
  for (const date of dateRange) {
    if (srcMap.has(date)) last = srcMap.get(date)!;
    result.set(date, last);
  }
  return result;
}

// Align all macro series to the bar date range (forward-fill monthly/weekly to daily)
export function alignMacroToBars(
  allSeries: Map<MacroSeriesId, FredObs[]>,
  barDates: string[],  // YYYY-MM-DD strings for each bar
): MacroBar[] {
  const maps: Record<MacroFieldKey, Map<string, number | null>> = Object.create(null);
  for (const k of Object.keys(MACRO_FIELD_MAP) as MacroFieldKey[]) {
    const sid = MACRO_FIELD_MAP[k];
    maps[k] = buildDailyMap(allSeries.get(sid as MacroSeriesId) ?? [], barDates);
  }

  return barDates.map(date => {
    const mb: Partial<MacroBar> = {};
    for (const k of Object.keys(MACRO_FIELD_MAP) as MacroFieldKey[]) {
      mb[k] = maps[k].get(date) ?? null;
    }
    return mb as MacroBar;
  });
}

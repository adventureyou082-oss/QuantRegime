export type StrategyType =
  | 'trend-pullback'
  | 'breakout'
  | 'mean-reversion'
  | 'momentum'
  | 'volatility-breakout'
  | 'none';

/** Canonical parameter names — one key per concept, no duplicates. */
export interface StrategyParams {
  rsiPeriod?: number;
  rsiEntryThreshold?: number;   // entry fires when RSI < this
  rsiExitThreshold?: number;    // exit fires when RSI > this (mean-reversion)
  smaFilterPeriod?: number;     // long-term trend filter
  emaFilterPeriod?: number;     // medium-term trend filter
  atrPeriod?: number;
  tpAtrMultiplier?: number;     // take-profit = entry + multiplier * ATR
  slAtrMultiplier?: number;     // stop-loss   = entry - multiplier * ATR
  trailAtrMultiplier?: number;  // trailing stop distance in ATR
  timeStopBars?: number;        // time-based exit after N bars
  volumeMultiplier?: number;    // volume > SMA(vol,20) * this
  breakoutPeriod?: number;      // breakout strategy: N-day highest close
  rocPeriod?: number;
  rocThreshold?: number;        // momentum: ROC must exceed this %
  volBreakoutMultiplier?: number; // vol-breakout: entry distance in ATR
  showTpSlLines?: boolean;
}

export const STRATEGY_DEFAULTS: Record<Exclude<StrategyType, 'none'>, Required<StrategyParams>> = {
  'trend-pullback': {
    rsiPeriod: 14, rsiEntryThreshold: 35, rsiExitThreshold: 70,
    smaFilterPeriod: 200, emaFilterPeriod: 50, atrPeriod: 14,
    tpAtrMultiplier: 2.5, slAtrMultiplier: 1.0, trailAtrMultiplier: 2.0,
    timeStopBars: 15, volumeMultiplier: 1.0,
    breakoutPeriod: 20, rocPeriod: 20, rocThreshold: 10,
    volBreakoutMultiplier: 0.5, showTpSlLines: false,
  },
  'breakout': {
    rsiPeriod: 14, rsiEntryThreshold: 40, rsiExitThreshold: 70,
    smaFilterPeriod: 200, emaFilterPeriod: 50, atrPeriod: 14,
    tpAtrMultiplier: 2.5, slAtrMultiplier: 1.0, trailAtrMultiplier: 2.0,
    timeStopBars: 30, volumeMultiplier: 1.0,
    breakoutPeriod: 20, rocPeriod: 20, rocThreshold: 10,
    volBreakoutMultiplier: 0.5, showTpSlLines: false,
  },
  'mean-reversion': {
    rsiPeriod: 2, rsiEntryThreshold: 10, rsiExitThreshold: 70,
    smaFilterPeriod: 200, emaFilterPeriod: 50, atrPeriod: 14,
    tpAtrMultiplier: 2.5, slAtrMultiplier: 2.0, trailAtrMultiplier: 2.0,
    timeStopBars: 10, volumeMultiplier: 1.0,
    breakoutPeriod: 20, rocPeriod: 20, rocThreshold: 10,
    volBreakoutMultiplier: 0.5, showTpSlLines: false,
  },
  'momentum': {
    rsiPeriod: 14, rsiEntryThreshold: 40, rsiExitThreshold: 70,
    smaFilterPeriod: 200, emaFilterPeriod: 50, atrPeriod: 14,
    tpAtrMultiplier: 2.5, slAtrMultiplier: 2.0, trailAtrMultiplier: 2.0,
    timeStopBars: 30, volumeMultiplier: 1.0,
    breakoutPeriod: 20, rocPeriod: 20, rocThreshold: 10,
    volBreakoutMultiplier: 0.5, showTpSlLines: false,
  },
  'volatility-breakout': {
    rsiPeriod: 14, rsiEntryThreshold: 40, rsiExitThreshold: 70,
    smaFilterPeriod: 200, emaFilterPeriod: 50, atrPeriod: 14,
    tpAtrMultiplier: 1.5, slAtrMultiplier: 1.0, trailAtrMultiplier: 2.0,
    timeStopBars: 5, volumeMultiplier: 1.0,
    breakoutPeriod: 20, rocPeriod: 20, rocThreshold: 10,
    volBreakoutMultiplier: 0.5, showTpSlLines: false,
  },
};

export const DEFAULT_VALIDATION_STRATEGY: Exclude<StrategyType, 'none'> = 'breakout';
export const DEFAULT_VALIDATION_TICKERS = ['XLK', 'XLF', 'XLE', 'XLV'] as const;

const DEPRECATED_KEYS: Record<string, string> = {
  rsiThreshold:  'rsiEntryThreshold',
  rsiEntry:      'rsiEntryThreshold',
  rsiExit:       'rsiExitThreshold',
  smaPeriod:     'smaFilterPeriod',
  smaPeriod200:  'smaFilterPeriod',
  smaPeriod50:   'emaFilterPeriod',
  emaPeriod:     'emaFilterPeriod',
  tpMultiplier:  'tpAtrMultiplier',
  slMultiplier:  'slAtrMultiplier',
  trailMultiplier: 'trailAtrMultiplier',
  timeStop:      'timeStopBars',
  entryMultiplier: 'volBreakoutMultiplier',
};

export function mergeParams(
  strategy: Exclude<StrategyType, 'none'>,
  overrides: Record<string, unknown>,
): Required<StrategyParams> {
  for (const key of Object.keys(overrides)) {
    if (key in DEPRECATED_KEYS) {
      console.warn(`[strategy] "${key}" is deprecated, use "${DEPRECATED_KEYS[key]}"`);
    }
  }
  return { ...STRATEGY_DEFAULTS[strategy], ...(overrides as StrategyParams) };
}

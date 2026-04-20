export const PERIOD_TO_TRADING_DAYS: Record<string, number> = {
  '1d': 1,
  '5d': 5,
  '1mo': 21,
  '3mo': 63,
  '6mo': 126,
  '1y': 252,
  '2y': 504,
  '3y': 756,
  '5y': 1260,
};

export function periodToTradingDays(period: string): number {
  const n = PERIOD_TO_TRADING_DAYS[period];
  if (n === undefined) throw new Error(`Unknown period: "${period}"`);
  return n;
}

// Largest indicator lookback required by each strategy (determines warm-up bars needed)
const STRATEGY_MAX_LOOKBACK: Record<string, number> = {
  'trend-pullback':     200, // SMA(200)
  'breakout':            20, // highest(close, 20)
  'mean-reversion':     200, // SMA(200)
  'momentum':           200, // SMA(200)
  'volatility-breakout': 14, // ATR(14)
  'none':                 0,
};

export function getMaxLookback(strategy: string): number {
  return STRATEGY_MAX_LOOKBACK[strategy] ?? 0;
}

// Trading days → calendar days (÷ 252 trading days per year × 365)
export function tradingToCalendarDays(n: number): number {
  return Math.ceil(n * 365 / 252);
}

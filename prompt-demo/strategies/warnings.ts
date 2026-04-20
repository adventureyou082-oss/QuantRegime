import type { Metrics } from './metrics.js';

export interface Warning {
  level: 'critical' | 'caution' | 'info';
  code: string;
  message: string;
}

export function generateWarnings(
  metrics: Metrics,
  tradeCount: number,
  commission: number,
  slippageBps: number,
): Warning[] {
  const warnings: Warning[] = [];

  if (tradeCount < 30) {
    warnings.push({
      level: 'critical',
      code: 'LOW_SAMPLE',
      message: `Only ${tradeCount} trade${tradeCount === 1 ? '' : 's'} — metrics are not statistically significant. Run on longer history or a broader universe.`,
    });
  }

  if (metrics.sharpeRatio !== null && metrics.sharpeRatio > 3) {
    warnings.push({
      level: 'caution',
      code: 'HIGH_SHARPE',
      message: `Sharpe ${metrics.sharpeRatio.toFixed(2)} is unusually high — verify on out-of-sample data before trusting.`,
    });
  }

  if (metrics.calmarRatio !== null && metrics.calmarRatio > 5) {
    warnings.push({
      level: 'caution',
      code: 'HIGH_CALMAR',
      message: `Calmar ${metrics.calmarRatio.toFixed(2)} is unusually strong — likely overfit to this sample.`,
    });
  }

  // Always-on disclosure (info level, rendered in footer)
  warnings.push({
    level: 'info',
    code: 'DISCLOSURE',
    message: `Backtest assumes $${commission} commission, ${slippageBps} bps slippage, executed at next-bar open. Real-world fills will differ.`,
  });

  return warnings;
}

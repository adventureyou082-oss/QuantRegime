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

export interface SectorBar {
  leading: string;
  laggard: string;
  breadth: number;
  relativeStrength: { sector: string; rs63d: number } | null;
}

export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  macro?: MacroBar;
  sectors?: SectorBar;
}

export function sma(values: number[], period: number): number[] {
  const result: number[] = new Array(values.length).fill(NaN);
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0;
    for (let j = 0; j < period; j++) sum += values[i - j];
    result[i] = sum / period;
  }
  return result;
}

export function ema(values: number[], period: number): number[] {
  const result: number[] = new Array(values.length).fill(NaN);
  const k = 2 / (period + 1);
  let started = false;
  for (let i = 0; i < values.length; i++) {
    if (!started) {
      if (i < period - 1) continue;
      let sum = 0;
      for (let j = 0; j < period; j++) sum += values[i - j];
      result[i] = sum / period;
      started = true;
    } else {
      result[i] = values[i] * k + result[i - 1] * (1 - k);
    }
  }
  return result;
}

export function rsi(closes: number[], period: number): number[] {
  const result: number[] = new Array(closes.length).fill(NaN);
  if (closes.length <= period) return result;
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff; else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;
  result[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return result;
}

export function atr(bars: Bar[], period: number): number[] {
  const result: number[] = new Array(bars.length).fill(NaN);
  const tr: number[] = bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const prev = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - prev), Math.abs(b.low - prev));
  });
  let sum = 0;
  for (let i = 0; i < period; i++) sum += tr[i];
  result[period - 1] = sum / period;
  for (let i = period; i < bars.length; i++) {
    result[i] = (result[i - 1] * (period - 1) + tr[i]) / period;
  }
  return result;
}

export function highest(values: number[], period: number): number[] {
  const result: number[] = new Array(values.length).fill(NaN);
  for (let i = period - 1; i < values.length; i++) {
    let max = -Infinity;
    for (let j = 0; j < period; j++) if (values[i - j] > max) max = values[i - j];
    result[i] = max;
  }
  return result;
}

export function roc(values: number[], period: number): number[] {
  const result: number[] = new Array(values.length).fill(NaN);
  for (let i = period; i < values.length; i++) {
    result[i] = ((values[i] - values[i - period]) / values[i - period]) * 100;
  }
  return result;
}

export function adx(bars: Bar[], period: number): number[] {
  const result: number[] = new Array(bars.length).fill(NaN);
  if (bars.length < period * 2 + 1) return result;

  const tr: number[]      = new Array(bars.length).fill(0);
  const plusDM: number[]  = new Array(bars.length).fill(0);
  const minusDM: number[] = new Array(bars.length).fill(0);

  for (let i = 1; i < bars.length; i++) {
    tr[i] = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - bars[i - 1].close),
      Math.abs(bars[i].low  - bars[i - 1].close),
    );
    const up   = bars[i].high - bars[i - 1].high;
    const down = bars[i - 1].low - bars[i].low;
    if (up > down && up > 0)     plusDM[i]  = up;
    if (down > up && down > 0)   minusDM[i] = down;
  }

  // Wilder initial sums (bars 1..period)
  let sTR = 0, sPlus = 0, sMinus = 0;
  for (let i = 1; i <= period; i++) { sTR += tr[i]; sPlus += plusDM[i]; sMinus += minusDM[i]; }

  const dx: number[] = new Array(bars.length).fill(NaN);
  function calcDX(t: number, p: number, m: number): number {
    if (t === 0) return 0;
    const pdi = 100 * p / t, mdi = 100 * m / t, s = pdi + mdi;
    return s === 0 ? 0 : 100 * Math.abs(pdi - mdi) / s;
  }
  dx[period] = calcDX(sTR, sPlus, sMinus);
  for (let i = period + 1; i < bars.length; i++) {
    sTR    = sTR    - sTR    / period + tr[i];
    sPlus  = sPlus  - sPlus  / period + plusDM[i];
    sMinus = sMinus - sMinus / period + minusDM[i];
    dx[i]  = calcDX(sTR, sPlus, sMinus);
  }

  // ADX = Wilder smoothed DX over period bars starting at index 2*period-1
  let adxVal = 0;
  for (let i = period; i < 2 * period; i++) adxVal += isNaN(dx[i]) ? 0 : dx[i];
  adxVal /= period;
  result[2 * period - 1] = adxVal;
  for (let i = 2 * period; i < bars.length; i++) {
    adxVal = (adxVal * (period - 1) + (isNaN(dx[i]) ? 0 : dx[i])) / period;
    result[i] = adxVal;
  }
  return result;
}

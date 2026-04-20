// Canonical mapping between normalized macro field keys and FRED series IDs.
export const MACRO_FIELD_MAP = {
  treasury10y: 'DGS10',
  treasury2y: 'DGS2',
  yieldCurveSlope: 'T10Y2Y',
  vix: 'VIXCLS',
  fedFunds: 'FEDFUNDS',
  creditSpread: 'BAMLH0A0HYM2',
  crudeOil: 'DCOILWTICO',
  unemployment: 'UNRATE',
  cpi: 'CPIAUCSL',
} as const;

export type MacroFieldKey = keyof typeof MACRO_FIELD_MAP;

export const MACRO_SERIES = Object.values(MACRO_FIELD_MAP) as string[];

export const MACRO_FIELD_LABELS: Record<MacroFieldKey, string> = {
  treasury10y: '10Y Treasury yield',
  treasury2y: '2Y Treasury yield',
  yieldCurveSlope: 'Yield curve (10Y-2Y)',
  vix: 'VIX',
  fedFunds: 'Fed funds rate',
  creditSpread: 'High-yield credit spread',
  crudeOil: 'WTI crude oil',
  unemployment: 'Unemployment rate',
  cpi: 'CPI (all urban consumers)',
} as const;

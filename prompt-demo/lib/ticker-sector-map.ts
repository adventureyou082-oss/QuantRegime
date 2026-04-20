// Sector ETF tickers
export const SECTOR_ETFS = ['XLK','XLF','XLE','XLV','XLI','XLY','XLP','XLU','XLRE','XLB','XLC'] as const;
export type SectorETF = typeof SECTOR_ETFS[number];

export const SECTOR_NAMES: Record<SectorETF, string> = {
  XLK:  'Technology',
  XLF:  'Financials',
  XLE:  'Energy',
  XLV:  'Healthcare',
  XLI:  'Industrials',
  XLY:  'Consumer Discretionary',
  XLP:  'Consumer Staples',
  XLU:  'Utilities',
  XLRE: 'Real Estate',
  XLB:  'Materials',
  XLC:  'Communications',
};

// Major S&P 500 constituents mapped to their sector ETF
// Update quarterly. Last updated: 2026-Q1
const MAP: Record<string, SectorETF> = {
  // Technology — XLK
  AAPL:'XLK', MSFT:'XLK', NVDA:'XLK', AVGO:'XLK', ORCL:'XLK', CRM:'XLK',
  AMD:'XLK',  INTC:'XLK', QCOM:'XLK', TXN:'XLK',  ACN:'XLK',  IBM:'XLK',
  NOW:'XLK',  AMAT:'XLK', MU:'XLK',   LRCX:'XLK', KLAC:'XLK', ADI:'XLK',
  MRVL:'XLK', CSCO:'XLK', HPQ:'XLK',  DELL:'XLK', PANW:'XLK', SNPS:'XLK',
  CDNS:'XLK', FTNT:'XLK', KEYS:'XLK', MPWR:'XLK', ENPH:'XLK', STX:'XLK',

  // Financials — XLF
  BRK_B:'XLF', JPM:'XLF', V:'XLF',   MA:'XLF',   BAC:'XLF',  WFC:'XLF',
  GS:'XLF',   MS:'XLF',   C:'XLF',   AXP:'XLF',  BLK:'XLF',  SCHW:'XLF',
  SPGI:'XLF', CME:'XLF',  ICE:'XLF', CB:'XLF',   AON:'XLF',  MMC:'XLF',
  PGR:'XLF',  TRV:'XLF',  AFL:'XLF', MET:'XLF',  PRU:'XLF',  USB:'XLF',

  // Energy — XLE
  XOM:'XLE',  CVX:'XLE',  COP:'XLE',  EOG:'XLE',  SLB:'XLE',  MPC:'XLE',
  PSX:'XLE',  VLO:'XLE',  PXD:'XLE',  OXY:'XLE',  HES:'XLE',  DVN:'XLE',
  BKR:'XLE',  HAL:'XLE',  FANG:'XLE', APA:'XLE',  MRO:'XLE',  CTRA:'XLE',

  // Healthcare — XLV
  LLY:'XLV',  UNH:'XLV',  JNJ:'XLV',  ABT:'XLV',  MRK:'XLV',  TMO:'XLV',
  DHR:'XLV',  ABBV:'XLV', PFE:'XLV',  BMY:'XLV',  AMGN:'XLV', GILD:'XLV',
  MDT:'XLV',  SYK:'XLV',  ISRG:'XLV', BSX:'XLV',  VRTX:'XLV', REGN:'XLV',
  CI:'XLV',   HUM:'XLV',  CVS:'XLV',  MCK:'XLV',  CAH:'XLV',  ZTS:'XLV',
  BIIB:'XLV', EW:'XLV',   BAX:'XLV',  BDX:'XLV',  IQV:'XLV',  A:'XLV',

  // Industrials — XLI
  GE:'XLI',   CAT:'XLI',  RTX:'XLI',  HON:'XLI',  UNP:'XLI',  LMT:'XLI',
  NOC:'XLI',  DE:'XLI',   GD:'XLI',   FDX:'XLI',  UPS:'XLI',  MMM:'XLI',
  ETN:'XLI',  EMR:'XLI',  PH:'XLI',   ROK:'XLI',  AME:'XLI',  CTAS:'XLI',
  PCAR:'XLI', ITW:'XLI',  TDG:'XLI',  GWW:'XLI',  XYL:'XLI',  WM:'XLI',

  // Consumer Discretionary — XLY
  AMZN:'XLY', TSLA:'XLY', HD:'XLY',   MCD:'XLY',  NKE:'XLY',  LOW:'XLY',
  SBUX:'XLY', TGT:'XLY',  TJX:'XLY',  BKNG:'XLY', MAR:'XLY',  HLT:'XLY',
  GM:'XLY',   F:'XLY',    ORLY:'XLY', AZO:'XLY',  RCL:'XLY',  CCL:'XLY',
  ROST:'XLY', DHI:'XLY',  LEN:'XLY',  PHM:'XLY',  ULTA:'XLY', YUM:'XLY',

  // Consumer Staples — XLP
  PG:'XLP',   KO:'XLP',   PEP:'XLP',  COST:'XLP', WMT:'XLP',  PM:'XLP',
  MO:'XLP',   MDLZ:'XLP', CL:'XLP',   EL:'XLP',   GIS:'XLP',  KHC:'XLP',
  SYY:'XLP',  KR:'XLP',   HSY:'XLP',  K:'XLP',    CAG:'XLP',  CPB:'XLP',

  // Utilities — XLU
  NEE:'XLU',  DUK:'XLU',  SO:'XLU',   D:'XLU',    AEP:'XLU',  EXC:'XLU',
  SRE:'XLU',  XEL:'XLU',  ED:'XLU',   WEC:'XLU',  ES:'XLU',   ETR:'XLU',
  PEG:'XLU',  FE:'XLU',   PPL:'XLU',  CMS:'XLU',  AES:'XLU',  NI:'XLU',

  // Real Estate — XLRE
  PLD:'XLRE', AMT:'XLRE', EQIX:'XLRE',CCI:'XLRE', PSA:'XLRE', WELL:'XLRE',
  DLR:'XLRE', O:'XLRE',   VICI:'XLRE',SPG:'XLRE', AVB:'XLRE', EQR:'XLRE',
  ARE:'XLRE', MAA:'XLRE', UDR:'XLRE', ESS:'XLRE', KIM:'XLRE', REG:'XLRE',

  // Materials — XLB
  LIN:'XLB',  APD:'XLB',  SHW:'XLB',  ECL:'XLB',  FCX:'XLB',  NEM:'XLB',
  NUE:'XLB',  VMC:'XLB',  MLM:'XLB',  PPG:'XLB',  ALB:'XLB',  CF:'XLB',
  MOS:'XLB',  IP:'XLB',   PKG:'XLB',  CE:'XLB',   RPM:'XLB',  FMC:'XLB',

  // Communications — XLC
  META:'XLC', GOOGL:'XLC',GOOG:'XLC', NFLX:'XLC', DIS:'XLC',  CMCSA:'XLC',
  T:'XLC',    VZ:'XLC',   TMUS:'XLC', CHTR:'XLC', ATVI:'XLC', EA:'XLC',
  TTWO:'XLC', WBD:'XLC',  FOXA:'XLC', FOX:'XLC',  OMC:'XLC',  IPG:'XLC',
  PARA:'XLC', NWS:'XLC',
};

// Sector ETFs map to themselves
for (const etf of SECTOR_ETFS) {
  MAP[etf] = etf;
}
// SPY/QQQ/IWM are not sector-specific; leave unmapped
MAP['SPY'] = undefined as unknown as SectorETF;
MAP['QQQ'] = undefined as unknown as SectorETF;

export function tickerToSector(ticker: string): SectorETF | null {
  const t = ticker.replace('.', '_').replace('-', '_').toUpperCase();
  return MAP[t] ?? null;
}

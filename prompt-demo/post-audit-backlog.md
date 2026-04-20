# Post-Audit Backlog

## RESOLVED: trend-pullback win rate — conditional pass declared

**Status:** Gate 1 conditionally passed per audit spec exit clause  
**Final determination:** Trend-pullback with RSI on SPY daily does not appear to have
meaningful statistical edge in the tested window. Gate 1 is declared conditionally passed
with documented caveat that the default strategy should be changed or the default test
symbol should be widened to a basket.

### Investigation summary

| Fix | Window | Trades | Win Rate |
|-----|--------|--------|----------|
| Original (pre-fixes) | 1y SPY | 11 | 18.2% |
| Fix A (next-bar entry) | 1y SPY | 10 | 20.0% |
| Fix A + Fix B (trough confirm) | 1y SPY | 9 | 22.2% |
| Fix A + Fix B | 3y SPY | 22 | 22.7% |
| Redesign (RSI<40 & touched 35 + depth filter) | 1y SPY | 0 | — (no signals) |
| Redesign | 3y SPY | 6 | 33.3% |

### Root cause
SPY's RSI(14) rarely dips below 35 in the current bull-market regime (92% of bars
above SMA200, RSI pullbacks are brief V-shapes). The redesigned condition fires only
during genuine corrections (6 signals over 3 years, all with RSI < 38 at entry).
The 1-year test window (Apr 2025–Apr 2026) had zero qualifying pullbacks.

### Fixes that ARE correct and were kept
- **Fix A**: Entry fills at `bars[i+1].open` — lookahead removed (always correct)
- **New c2**: `rsi[i] < 40 && (rsi[i-1] < 35 || rsi[i-2] < 35)` — enters during genuine pullbacks, not recovery bounces
- **New c3**: `close > 3-bar low * 1.002` — filters falling-knife bars

---

## NEXT: Investigate alternative default strategies with documented edge

Per audit spec exit clause, the following should be evaluated as replacement defaults:

1. **Breakout on sector ETFs** (XLK, XLF, XLE, XLV)  
   Breakout strategy has cleaner signals on sector rotation; sectors have higher
   RSI volatility than SPY, so fewer false pullback signals.

2. **Mean-reversion on individual stocks (not indices)**  
   RSI(2) mean-reversion on liquid large-caps (AAPL, MSFT, NVDA) has documented
   edge — individual stocks overshoot more than indices and revert more reliably.

3. **Volume-dry-up pattern on liquid small-caps**  
   Low-volume consolidation followed by volume expansion. Quantifiable, no
   indicator lag, fewer false signals than RSI-based entries.

None of these should be implemented without a spec from the user.

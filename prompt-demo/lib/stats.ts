export function mean(arr: number[]): number {
  if (!arr.length) return NaN;
  return arr.reduce((s, v) => s + v, 0) / arr.length;
}

export function stddev(arr: number[]): number {
  if (arr.length < 2) return NaN;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / (arr.length - 1));
}

export function median(arr: number[]): number {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Lanczos approximation for lnGamma (Spouge variant, g=7)
function lnGamma(z: number): number {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  let x = c[0];
  const zz = z - 1;
  for (let i = 1; i <= 8; i++) x += c[i] / (zz + i);
  const t = zz + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(x);
}

// Regularized lower incomplete gamma P(a, x) via series / CF (Numerical Recipes §6.2)
function incGammaLower(a: number, x: number): number {
  if (x <= 0) return 0;
  const lga = lnGamma(a);
  if (x < a + 1) {
    // Series expansion
    let term = 1 / a, sum = term;
    for (let n = 1; n <= 300; n++) {
      term *= x / (a + n);
      sum += term;
      if (Math.abs(term) < 1e-10 * Math.abs(sum)) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - lga);
  }
  // Continued fraction for upper incomplete gamma Q(a, x), return 1 - Q
  const FPMIN = 1e-30;
  let f = FPMIN, c = 1 / FPMIN, d = x - a + 1;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d; f = d;
  for (let i = 1; i <= 300; i++) {
    const an = -i * (i - a);
    const bi = x + 2 * i - a + 1;
    d = bi + an * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = bi + an / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const delta = d * c; f *= delta;
    if (Math.abs(delta - 1) < 1e-10) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - lga) * f;
}

// Abramowitz & Stegun 7.1.26 approximation for erf(x)
function erfApprox(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const p = 0.3275911;
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const t = 1 / (1 + p * ax);
  const poly = (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t;
  return sign * (1 - poly * Math.exp(-ax * ax));
}

function normalCdf(z: number): number {
  return 0.5 * (1 + erfApprox(z / Math.SQRT2));
}

// Abramowitz & Stegun-style transform from Student-t to normal deviate for p-value display.
function studentTPApprox(t: number, df: number): number {
  if (df <= 0 || !Number.isFinite(df)) return 1;
  const tt = Math.abs(t);
  if (tt === 0) return 1;
  const z = Math.sqrt((df - 0.5) * Math.log(1 + (tt * tt) / df));
  const tail = 1 - normalCdf(z);
  return Math.min(1, Math.max(0, 2 * tail));
}

// Welch's two-sample t-test (two-tailed)
export function welchTTest(a: number[], b: number[]): { t: number; p: number; df: number } {
  if (a.length < 2 || b.length < 2) return { t: 0, p: 1, df: 0 };
  const n1 = a.length, n2 = b.length;
  const m1 = mean(a), m2 = mean(b);
  const s1 = stddev(a), s2 = stddev(b);
  const v1 = s1 * s1 / n1, v2 = s2 * s2 / n2;
  const vSum = v1 + v2;
  if (vSum === 0) return { t: 0, p: 1, df: 0 };
  const t = (m1 - m2) / Math.sqrt(vSum);
  const df = vSum ** 2 / (v1 ** 2 / (n1 - 1) + v2 ** 2 / (n2 - 1));
  const p = studentTPApprox(t, df);
  return { t, p, df };
}

// Cohen's d with pooled standard deviation
export function cohensD(a: number[], b: number[]): number {
  if (a.length < 2 || b.length < 2) return 0;
  const n1 = a.length, n2 = b.length;
  const s1 = stddev(a), s2 = stddev(b);
  const pooled = Math.sqrt(((n1 - 1) * s1 * s1 + (n2 - 1) * s2 * s2) / (n1 + n2 - 2));
  return pooled > 0 ? (mean(a) - mean(b)) / pooled : 0;
}

// Chi-squared goodness-of-fit (observed vs expected counts)
export function chiSquared(observed: number[], expected: number[]): { chi2: number; p: number } {
  const chi2 = observed.reduce((s, o, i) => s + (expected[i] > 0 ? (o - expected[i]) ** 2 / expected[i] : 0), 0);
  const df = observed.length - 1;
  if (df <= 0) return { chi2, p: 1 };
  // p = 1 - P(df/2, chi2/2) = upper incomplete gamma Q(df/2, chi2/2)
  const p = Math.max(0, 1 - incGammaLower(df / 2, chi2 / 2));
  return { chi2, p };
}

/** Version-2 binding arithmetic: identical IEEE operations across JS engines.
 * Math.exp/log/log10 are implementation-approximated by ECMAScript. Binding
 * replay instead uses bounded range reductions and fixed convergent series.
 * Multiplication by powers of two is exact in these entirely normal ranges.
 */
const LN2_HIGH = 0.6931471803691238;
const LN2_LOW = 1.9082149292705877e-10;
const INVERSE_LN2 = 1.4426950408889634;
const SQRT_TWO = 1.4142135623730951;
const INVERSE_SQRT_TWO = 0.7071067811865476;
export const BINDING_LN10 = 2.302585092994046;

/** Positive finite domain used by all declared concentrations and Kd bounds. */
export function bindingLog(value: number): number {
  if (!Number.isFinite(value) || value < 1e-12 || value > 1e12) throw new Error('Deterministic binding log requires a value in [1e-12, 1e12].');
  let mantissa = value, exponent = 0;
  while (mantissa > SQRT_TWO) { mantissa *= .5; exponent++; }
  while (mantissa < INVERSE_SQRT_TWO) { mantissa *= 2; exponent--; }
  // log(m)=2*atanh((m-1)/(m+1)); |z| <= .171573. Twenty-five
  // odd terms leave < 1e-40 truncation error, below double rounding.
  const z = (mantissa - 1) / (mantissa + 1), zSquared = z * z;
  let term = z, series = z;
  for (let denominator = 3; denominator <= 49; denominator += 2) { term *= zSquared; series += term / denominator; }
  return exponent * LN2_HIGH + (2 * series + exponent * LN2_LOW);
}

/** The binding search only requests exp(log Kd) for Kd in [1e-12,1e12]. */
export function bindingExp(value: number): number {
  if (!Number.isFinite(value) || value < -28 || value > 28) throw new Error('Deterministic binding exp requires an exponent in [-28, 28].');
  const exponent = Math.round(value * INVERSE_LN2);
  const reduced = (value - exponent * LN2_HIGH) - exponent * LN2_LOW;
  // |reduced| <= log(2)/2. Twenty-four terms leave < 1e-36
  // truncation error. Fixed iteration order prevents optimizer-dependent sums.
  let term = 1, series = 1;
  for (let order = 1; order <= 24; order++) { term = (term * reduced) / order; series += term; }
  let scale = 1;
  if (exponent > 0) for (let i = 0; i < exponent; i++) scale *= 2;
  else for (let i = 0; i > exponent; i--) scale *= .5;
  return series * scale;
}

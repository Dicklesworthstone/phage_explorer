/** Portable binary64 elementary functions for newly versioned scientific methods.
 * ECMAScript leaves native log/exp approximations implementation-dependent. These
 * fixed operation sequences keep exact result identities portable across engines.
 * Existing method arithmetic is deliberately not changed by this module.
 */
const LN2_HIGH = 0.6931471803691238;
const LN2_LOW = 1.9082149292705877e-10;
const INVERSE_LN2 = 1.4426950408889634;
const SQRT_TWO = 1.4142135623730951;
const MIN_NORMAL = 2.2250738585072014e-308;
const bits = new DataView(new ArrayBuffer(8));

/** Every finite positive binary64 value is supported; log(0) is -Infinity. */
export function deterministicLog(value: number): number {
  if (value === 0) return -Infinity;
  if (!Number.isFinite(value) || value < 0) throw new Error('Deterministic logarithm requires a finite nonnegative number.');
  let offset = 0;
  if (value < MIN_NORMAL) { value *= 4503599627370496; offset = -52; }
  bits.setFloat64(0, value, false);
  const high = bits.getUint32(0, false);
  let exponent = ((high >>> 20) & 2047) - 1023 + offset;
  bits.setUint32(0, (high & 1048575) | 1072693248, false);
  let mantissa = bits.getFloat64(0, false);
  if (mantissa > SQRT_TWO) { mantissa *= .5; exponent++; }
  // log(m)=2*atanh((m-1)/(m+1)); |z|<=.171573. The omitted
  // terms after z^49 contribute below 1e-40 before binary64 rounding.
  const z = (mantissa - 1) / (mantissa + 1), square = z * z;
  let term = z, sum = z;
  for (let denominator = 3; denominator <= 49; denominator += 2) {
    term *= square; sum += term / denominator;
  }
  return exponent * LN2_HIGH + (2 * sum + exponent * LN2_LOW);
}

/** Construct a normal power of two exactly, without implementation-approximated pow. */
function powerOfTwo(exponent: number): number {
  bits.setUint32(0, (exponent + 1023) * 1048576, false);
  bits.setUint32(4, 0, false);
  return bits.getFloat64(0, false);
}

/** Finite exponents through 700; exponents below -746 underflow to zero. */
export function deterministicExp(value: number): number {
  if (!Number.isFinite(value) || value > 700) throw new Error('Deterministic exponential requires a finite exponent at most 700.');
  if (value < -746) return 0;
  const exponent = Math.round(value * INVERSE_LN2);
  const reduced = (value - exponent * LN2_HIGH) - exponent * LN2_LOW;
  // |reduced|<=log(2)/2. Twenty-four Taylor terms leave <1e-36
  // truncation error. Scale only after the fixed, ordered sum.
  let term = 1, sum = 1;
  for (let order = 1; order <= 24; order++) { term = (term * reduced) / order; sum += term; }
  return exponent < -1022
    ? (sum * powerOfTwo(exponent + 1022)) * MIN_NORMAL
    : sum * powerOfTwo(exponent);
}

/** exp(x)-1 without loss of a small transition probability or concentration change. */
export function deterministicExpm1(value: number): number {
  if (!Number.isFinite(value) || value > 700) throw new Error('Deterministic expm1 requires a finite exponent at most 700.');
  if (Math.abs(value) > .5) return deterministicExp(value) - 1;
  let term = value, sum = value;
  for (let order = 2; order <= 24; order++) { term = (term * value) / order; sum += term; }
  return sum;
}

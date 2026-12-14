// Python-compatible rounding. Python's round() is round-half-to-even on the
// exact binary value of a float; JavaScript's Math.round/toFixed round exact
// ties upward. These helpers keep the TypeScript engine identical to Python.

/** Python `round(x)` for a float, returning an integer (half to even). */
export function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** Python `round(x, 1)` for a float. */
export function round1(x: number): number {
  // An exact tie at one decimal needs x * 10 to end in exactly .5, which for a
  // binary float only happens when x is a multiple of 0.25 (e.g. 22.25).
  if (Number.isInteger(x * 4)) {
    return roundHalfEven(x * 10) / 10;
  }
  // toFixed rounds using the exact binary value, so non-ties match Python.
  return Number(x.toFixed(1));
}

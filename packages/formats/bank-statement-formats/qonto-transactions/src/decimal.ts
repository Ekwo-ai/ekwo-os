/**
 * Amounts as the API wrote them, added without a float.
 *
 * JSON writes an amount as a number, and JavaScript reads it into a float; the
 * float prints back as the shortest text that reads into the same float,
 * which is the text JSON wrote for every amount a bank books. That text is
 * what is kept. An amount is then held as a `bigint` of millionths: exact, and
 * enough for any currency. Nothing here knows how many decimals a currency has.
 */

const SCALE = 6;
const UNIT = 10n ** BigInt(SCALE);

/**
 * An amount as millionths, or null when it is not one: a finite number, or a
 * string of digits with a full stop at most once and a leading sign. No
 * exponent — `1e-7` is refused rather than read one way or another.
 */
export function parseAmount(value: unknown): bigint | null {
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    text = String(value);
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    return null;
  }
  const match = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/.exec(text);
  if (match === null) return null;
  const fraction = match[3] ?? '';
  if (fraction.replace(/0+$/, '').length > SCALE) return null;
  const units = BigInt(match[2] as string) * UNIT + BigInt(fraction.padEnd(SCALE, '0').slice(0, SCALE) || '0');
  return match[1] === '-' ? -units : units;
}

/** Millionths as a decimal string: signed, two decimals, more when they are written. */
export function formatAmount(value: bigint): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(SCALE + 1, '0');
  const whole = digits.slice(0, -SCALE);
  const fraction = digits.slice(-SCALE).replace(/0+$/, '').padEnd(2, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

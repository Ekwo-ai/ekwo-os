/** The closed lists of PINT AE 1.0.4 this package reads or writes, as its code lists and its Schematron give them. */

/** BTAE-03: why a tax credit note is issued, by the clause of the VAT law. `VD` is a volume discount. */
export const CREDIT_REASONS: ReadonlySet<string> = new Set([
  'DL8.61.1.A', // The supply was cancelled.
  'DL8.61.1.B', // Its tax treatment changed with its nature.
  'DL8.61.1.C', // The agreed consideration was altered.
  'DL8.61.1.D', // Goods or services were returned, and the consideration with them.
  'DL8.61.1.E', // The tax was charged, or its treatment applied, in error.
  'VD',
]);

/** BTAE-09: the goods whose buyer owes the tax, by the clause of the VAT law. */
export const REVERSE_CHARGE_GOODS: ReadonlySet<string> = new Set([
  'DL8.48.8.2', // Electronic devices
  'DL8.48.8.1', // Gold and diamonds
  'DL8.48.3.1', // Crude or refined oil
  'DL8.48.3.2', // Unprocessed or processed natural gas
  'DL8.48.3.3', // Pure hydrocarbons
]);

/** IBT-081: the payment means of UNTDID 4461 PINT keeps. */
export const PAYMENT_MEANS: ReadonlySet<string> = new Set(['1', '10', '20', '21', '30', '49', '54', '55', '68']);

/** IBT-118 and IBT-151: the VAT categories of the format this package writes. */
export const CATEGORIES: ReadonlySet<string> = new Set(['S', 'E', 'O', 'AE', 'Z']);

/** BTAE-15 and BTAE-16: the types of registration. */
export const REGISTRATION_TYPES: readonly string[] = ['TL', 'EID', 'PAS', 'CD'];

/**
 * IBT-039 and IBT-054: the seven emirates, by the code of the format, with the
 * code of ISO 3166-2 and the names an address is written with.
 */
const EMIRATES: Readonly<Record<string, readonly string[]>> = {
  AUH: ['AZ', 'abu dhabi'],
  DXB: ['DU', 'dubai'],
  SHJ: ['SH', 'sharjah'],
  UAQ: ['UQ', 'umm al quwain'],
  FUJ: ['FU', 'fujairah'],
  AJM: ['AJ', 'ajman'],
  RAK: ['RK', 'ras al khaimah'],
};

export const EMIRATE_CODES: ReadonlySet<string> = new Set(Object.keys(EMIRATES));

/** The code of an emirate from its code, its ISO 3166-2 code or its name; anything else as it was given. */
export function emirateOf(region: string): string {
  const plain = region.trim().replace(/^AE-/i, '').replace(/[\s-]+/g, ' ').toLowerCase();
  const found = Object.entries(EMIRATES).find(([code, [iso, name]]) => [code, iso, name].some((each) => each?.toLowerCase() === plain));
  return found?.[0] ?? region;
}

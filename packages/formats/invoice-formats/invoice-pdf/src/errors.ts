/** Why a document could not be rendered. Each code is a refusal, never a guess. */
export type InvoicePdfErrorCode =
  /** Neither a sale nor a purchase, invoice or credit note; or a purchase note asked as a Factur-X invoice. */
  | 'not_a_sale_document'
  /** A purchase that charges tax, and is not self-billed: a purchase note prints none, and its supplier invoices it. */
  | 'taxed_purchase_note'
  /** A field without which nothing honest can be printed: the currency, the date, an amount. */
  | 'missing_field'
  /** An amount or a rate that is not a decimal; a sale said to be self-billed; a colour or a logo position of the theme that is not one. */
  | 'invalid_value'
  /** A language tag `Intl` does not accept. */
  | 'invalid_language'
  /** A character no embedded font and no font of `options.fonts` has. */
  | 'glyph_not_covered'
  /** Hebrew, Arabic and the other scripts written right to left: refused rather than drawn reversed. */
  | 'right_to_left_text'
  /** A logo that is neither PNG nor JPEG, that cannot be read as one, or a CMYK JPEG. */
  | 'unsupported_logo'
  /** A font of `options.fonts` or of the theme that cannot be read. */
  | 'unsupported_font';

export class InvoicePdfError extends Error {
  readonly code: InvoicePdfErrorCode;
  constructor(code: InvoicePdfErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'InvoicePdfError';
    this.code = code;
  }
}

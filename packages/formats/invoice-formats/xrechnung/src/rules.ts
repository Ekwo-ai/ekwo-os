/**
 * The published rules, re-read against what is about to be written.
 *
 * The validator KoSIT publishes plays two Schematrons: that of EN 16931, and
 * that of XRechnung, which holds the `BR-DE-*` rules and the rules of Peppol
 * BIS Billing 3.0 XRechnung took over. The first is
 * `@ekwo-ai/invoice-formats/peppol-ubl`'s `check()`; of what that says of
 * Peppol, only the rules XRechnung took over as fatal are kept
 * ({@link FROM_PEPPOL}). The `BR-DE-*` rules are below.
 *
 * Only fatal rules are named. `test/verdicts.test.ts` holds this file to what
 * the published Schematrons said of every committed file.
 */

import { type DocumentModel, type Violation, check } from '../../peppol-ubl/src/index.js';

/**
 * The Peppol rules `check()` re-reads that are fatal in XRechnung too. Its
 * others are not in the Schematron of XRechnung, or are a warning there
 * (PEPPOL-EN16931-R120).
 */
const FROM_PEPPOL: ReadonlySet<string> = new Set([
  'PEPPOL-EN16931-R010',
  'PEPPOL-EN16931-R020',
  'PEPPOL-EN16931-R053',
  'PEPPOL-EN16931-R054',
]);

/** The VAT categories under which a seller is identified for tax (BR-DE-16). */
const TAXED: ReadonlySet<string> = new Set(['S', 'Z', 'E', 'AE', 'K', 'G', 'L', 'M']);

/** `$XR-SKONTO-REGEX`: one line of a discount for early payment, in the payment terms. */
const SKONTO = /^#SKONTO#TAGE=[0-9]+#PROZENT=[0-9]+\.[0-9]{2}(#BASISBETRAG=-?[0-9]+\.[0-9]{2})?#$/;

/** Every fatal rule the document breaks. */
export function checkXRechnung(model: DocumentModel): Violation[] {
  const out = check(model).filter((each) => !each.code.startsWith('PEPPOL-') || FROM_PEPPOL.has(each.code));
  const missing = (absent: boolean, code: string, message: string): void => {
    if (absent) out.push({ code, message });
  };
  const { seller, buyer, delivery, payment } = model;

  // --- The document ---------------------------------------------------------
  missing(
    model.buyerReference === null,
    'BR-DE-15',
    'The document carries no buyer reference (BT-10): the Leitweg-ID of a public buyer, or the reference a company asked for.',
  );

  // --- The parties ----------------------------------------------------------
  const { contact } = seller;
  missing(contact === null, 'BR-DE-2', 'The seller has no contact (BG-6): neither a telephone number nor an e-mail address.');
  if (contact !== null) {
    missing((contact.name ?? null) === null, 'BR-DE-5', 'The contact of the seller has no name (BT-41).');
    missing(contact.phone === null, 'BR-DE-6', 'The contact of the seller has no telephone number (BT-42).');
    missing(contact.email === null, 'BR-DE-7', 'The contact of the seller has no e-mail address (BT-43).');
  }
  for (const [address, city, postalCode, who] of [
    [seller.address, 'BR-DE-3', 'BR-DE-4', 'address of the seller'],
    [buyer.address, 'BR-DE-8', 'BR-DE-9', 'address of the buyer'],
    [delivery?.address ?? null, 'BR-DE-10', 'BR-DE-11', 'delivery address'],
  ] as const) {
    if (address === null) continue;
    missing(address.city === null, city, `The ${who} has no city.`);
    missing(address.postalCode === null, postalCode, `The ${who} has no postal code.`);
  }
  missing(
    seller.vatId === null && (seller.taxSchemes ?? []).length === 0 && model.lines.some((line) => TAXED.has(line.category ?? '')),
    'BR-DE-16',
    'The seller has neither a VAT identifier (BT-31) nor a tax number (BT-32).',
  );

  // --- Payment --------------------------------------------------------------
  missing(payment === null, 'BR-DE-1', 'The document says nothing of how to pay (BG-16): it carries no payment means code (BT-81).');
  if (payment !== null) {
    const { meansCode } = payment;
    const account = payment.iban !== null;
    if (meansCode === '30' || meansCode === '58') {
      missing(!account, 'BR-DE-23-a', `Payment means ${meansCode} is a credit transfer, and no account to transfer to is given.`);
    }
    if (meansCode === '48' || meansCode === '54' || meansCode === '55') {
      missing(true, 'BR-DE-24-a', `Payment means ${meansCode} is a card, and this file carries no card (BG-18).`);
      missing(account, 'BR-DE-24-b', `Payment means ${meansCode} is a card, and an account to transfer to is given beside it.`);
    }
    if (meansCode === '49' || meansCode === '59') {
      missing(true, 'PEPPOL-EN16931-R061', `Payment means ${meansCode} is a direct debit, and this file carries no mandate (BT-89).`);
    }
    if (meansCode === '59') {
      missing(true, 'BR-DE-25-a', 'Payment means 59 is a SEPA direct debit, and this file carries none (BG-19).');
      missing(account, 'BR-DE-25-b', 'Payment means 59 is a SEPA direct debit, and an account to transfer to is given beside it.');
    }
  }
  const terms = (model.paymentTerms ?? '').split(/\r?\n/);
  const discounts = terms.map((line) => line.replace(/\s+/g, ' ').trim()).filter((line) => line.startsWith('#'));
  const wrong = discounts.find((line) => !SKONTO.test(line));
  missing(
    wrong !== undefined,
    'BR-DE-18',
    `A line of the payment terms that starts with # is a discount for early payment, #SKONTO#TAGE=14#PROZENT=2.00#, and this one is not: ${wrong ?? ''}`,
  );

  // --- The VAT breakdown ----------------------------------------------------
  for (const { category, rate } of model.subtotals) {
    missing(rate === null, 'BR-DE-14', `The VAT group ${category ?? '?'} has no rate (BT-119).`);
  }

  return out;
}

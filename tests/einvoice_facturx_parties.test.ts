import { describe, expect, it } from 'vitest';
import { EINVOICE_FORMATS, type EinvoiceSource } from '@ekwo-ai/core';
import { CASES } from '../packages/formats/invoice-formats/peppol-ubl/test/fixtures/cases.js';

/**
 * What the Factur-X writer reads of the parties and of the delivery, compared
 * with what the Peppol writer reads of the same three views.
 *
 * The books keep the registration number of both parties (BT-30, BT-47) and
 * the address the goods went to (BG-15); the printed invoice shows them and
 * the UBL file carries them. The CII file reads the same columns, and writes
 * the registration number without a scheme, as UBL does: the scheme a party
 * is addressed by on a network is not a scheme its registration number is
 * written in.
 */
const sourceOf = (name: string): EinvoiceSource => {
  const given = CASES.find((each) => each.name === name);
  if (given === undefined) throw new Error(`the case ${name} is gone from the fixtures of @ekwo-ai/invoice-formats/peppol-ubl`);
  return {
    header: given.input.header as unknown as EinvoiceSource['header'],
    lines: given.input.lines as unknown as EinvoiceSource['lines'],
    taxes: given.input.taxes as unknown as EinvoiceSource['taxes'],
    preceding: null,
  };
};

/** The case whose goods went to an address of their own. */
const DELIVERED =
  CASES.find((each) => (each.input.header as unknown as Record<string, unknown>)['delivery_country'] != null)?.name ?? '';

const facturX = (source: EinvoiceSource): string => EINVOICE_FORMATS['factur-x-en16931']?.write(source).content ?? '';

const withHeader = (source: EinvoiceSource, changes: Record<string, unknown>): EinvoiceSource => ({
  ...source,
  header: { ...source.header, ...changes },
});

describe('the parties and the delivery of a Factur-X invoice', () => {
  it('names the seller and the buyer by their registration numbers (BT-30, BT-47)', () => {
    const source = sourceOf('invoice-standard');
    const file = facturX(source);
    const seller = String(source.header['seller_registration_number']).replace(/\s/g, '');
    const buyer = String(source.header['buyer_registration_number']).replace(/\s/g, '');
    expect(file).toMatch(
      new RegExp(`<ram:SellerTradeParty>[\\s\\S]*<ram:SpecifiedLegalOrganization><ram:ID>${seller.replace(/\./g, '\\.')}</ram:ID>[\\s\\S]*</ram:SellerTradeParty>`),
    );
    expect(file).toMatch(
      new RegExp(`<ram:BuyerTradeParty>[\\s\\S]*<ram:SpecifiedLegalOrganization><ram:ID>${buyer}</ram:ID>[\\s\\S]*</ram:BuyerTradeParty>`),
    );
  });

  it('writes no legal organisation for a party the books hold no registration number of', () => {
    const file = facturX(withHeader(sourceOf('invoice-standard'), { seller_registration_number: null, buyer_registration_number: null }));
    expect(file).not.toContain('SpecifiedLegalOrganization');
  });

  it('writes the address the goods went to (BG-15) from the columns the UBL file reads', () => {
    const source = sourceOf(DELIVERED);
    const file = facturX(source);
    expect(EINVOICE_FORMATS['peppol-bis-3']?.write(source).content).toContain('<cac:DeliveryLocation>');
    expect(file).toMatch(
      /<ram:ShipToTradeParty>\s*<ram:PostalTradeAddress>\s*<ram:PostcodeCode>1011 AA<\/ram:PostcodeCode>\s*<ram:LineOne>Verzonnenstraat 2<\/ram:LineOne>\s*<ram:CityName>Amsterdam<\/ram:CityName>\s*<ram:CountryID>NL<\/ram:CountryID>/,
    );
  });

  it('writes no deliver-to party where the books hold no delivery address', () => {
    expect(facturX(sourceOf('invoice-standard'))).not.toContain('ShipToTradeParty');
  });

  it('reports a delivery address without a country (BR-57)', () => {
    const source = withHeader(sourceOf(DELIVERED), { delivery_country: null });
    const codes = (EINVOICE_FORMATS['factur-x-en16931']?.write(source).violations ?? []).map((each) => each.code);
    expect(codes).toContain('BR-57');
  });
});

/**
 * The model, printed as e-SLOG 2.0, in the order of its schema.
 *
 * The qualifier that says what a segment holds (`137` a document date, `SE` a
 * seller) stands beside the business term it makes of it. The paths are those
 * of annex A of the manual, part 2.
 */

import type { Decimal, LineModel, PartyModel, SubtotalModel, Violation } from '../../peppol-ubl/src/index.js';
import type { EslogModel } from './index.js';
import { Elements, type Node, group } from './xml.js';

/** BT-24: e-SLOG 2.0 declares the European standard itself. */
export const SPECIFICATION_ID = 'urn:cen.eu:en16931:2017';

/** A creditor reference a bank matches: ISO 11649, or the Slovenian model SI. */
const STRUCTURED_REFERENCE = /^(RF|SI)\d{2}/;

/** Text in pieces of 512 characters at most, cut at a space: a free text segment repeats its element five times. */
function pieces(text: string): string[] {
  const out: string[] = [];
  let rest = [...text];
  while (rest.length > 512 && out.length < 4) {
    const space = rest.lastIndexOf(' ', 512);
    const at = space > 0 ? space : 512;
    out.push(rest.slice(0, at).join(''));
    rest = rest.slice(space > 0 ? at + 1 : at);
  }
  return [...out, rest.join('')];
}

export function writeEslog(model: EslogModel): { file: string; violations: Violation[] } {
  const el = new Elements();

  const date = (qualifier: string, value: string | null): Node =>
    value === null ? null : group('S_DTM', group('C_C507', el.text('D_2005', qualifier), el.text('D_2380', value)));

  const freeText = (qualifier: string, value: string | null, code: string | null = null): Node =>
    value === null && code === null
      ? null
      : group(
          'S_FTX',
          el.text('D_4451', qualifier),
          group('C_C107', el.text('D_4441', code)),
          group('C_C108', value === null ? null : pieces(value).map((piece, i) => el.text(i === 0 ? 'D_4440' : `D_4440_${i + 1}`, piece))),
        );

  const reference = (tag: string, qualifier: string, value: string | null, ...more: Node[]): Node =>
    value === null ? null : group(tag, group('S_RFF', group('C_C506', el.text('D_1153', qualifier), el.text('D_1154', value))), ...more);

  const amount = (qualifier: string, value: Decimal | null, places = 2): Node =>
    value === null ? null : group('S_MOA', group('C_C516', el.text('D_5025', qualifier), el.number('D_5004', value, places)));

  const tax = (type: string, rate: Decimal | null, category: string | null): Node =>
    group(
      'S_TAX',
      el.text('D_5283', '7'),
      group('C_C241', el.text('D_5153', type)),
      group('C_C243', el.number('D_5278', rate)),
      el.text('D_5305', category),
    );

  /** A line and a group outside the scope of VAT have no rate (BR-O-05). */
  const rateOf = (each: Pick<LineModel | SubtotalModel, 'category' | 'rate'>): Decimal | null => (each.category === 'O' ? null : each.rate);

  const nameAndAddress = (
    qualifier: string,
    names: { registrationName: string | null; tradeName: string | null } | null,
    address: { line1: string | null; line2?: string | null; city: string | null; postalCode: string | null; region?: string | null; country: string | null } | null,
  ): Node => {
    const lines = [address?.line1 ?? null, address?.line2 ?? null].filter((each) => each !== null);
    return group(
      'S_NAD',
      el.text('D_3035', qualifier),
      group('C_C080', el.text('D_3036', names?.registrationName ?? null), el.text('D_3036_2', names?.tradeName ?? null)),
      group('C_C059', lines.map((each, i) => el.text(i === 0 ? 'D_3042' : `D_3042_${i + 1}`, each))),
      el.text('D_3164', address?.city ?? null),
      group('C_C819', el.text('D_3228', address?.region ?? null)),
      el.text('D_3251', address?.postalCode ?? null),
      el.text('D_3207', address?.country ?? null),
    );
  };

  const reachedAt = (value: string | null, scheme: string): Node =>
    value === null ? null : group('S_COM', group('C_C076', el.text('D_3148', value), el.text('D_3155', scheme)));

  const party = (who: PartyModel, qualifier: 'SE' | 'BY', taxNumber: string | null, contact: 'SU' | 'PD', account: Node, buyerReference: string | null): Node =>
    group(
      'G_SG2',
      nameAndAddress(qualifier, who, who.address),
      account,
      reference('G_SG3', 'CR', buyerReference),
      reference('G_SG3', '0199', who.legalId),
      reference('G_SG3', 'VA', who.vatId),
      reference('G_SG3', 'AHP', taxNumber),
      who.endpoint === null ? null : group('G_SG5', group('S_CTA', el.text('D_3139', 'IC')), reachedAt(who.endpoint.id, who.endpoint.scheme)),
      who.contact === null
        ? null
        : group('G_SG5', group('S_CTA', el.text('D_3139', contact)), reachedAt(who.contact.phone, 'TE'), reachedAt(who.contact.email, 'EM')),
    );

  const invoiceLine = (line: LineModel): Node => {
    el.line = line.id;
    const price = (qualifier: string, value: Decimal | null): Node =>
      value === null ? null : group('G_SG29', group('S_PRI', group('C_C509', el.text('D_5125', qualifier), el.number('D_5118', value, 2))));
    const described = (qualifier: string, value: string | null): Node =>
      value === null ? null : group('S_IMD', el.text('D_7077', qualifier), group('C_C273', el.text('D_7008', value)));
    const written = group(
      'G_SG26',
      group('S_LIN', el.text('D_1082', line.id)),
      line.sellerItemId === null
        ? null
        : group('S_PIA', el.text('D_4347', '5'), group('C_C212', el.text('D_7140', line.sellerItemId), el.text('D_7143', 'SA'))),
      described('F', line.name),
      described('A', line.description),
      line.quantity === null
        ? null
        : group('S_QTY', group('C_C186', el.text('D_6063', '47'), el.number('D_6060', line.quantity), el.text('D_6411', line.unitCode))),
      group('G_SG27', amount('203', line.netAmount)),
      price('AAA', line.netPrice),
      price('AAB', line.grossPrice),
      group('G_SG34', tax('VAT', rateOf(line), line.category)),
      line.priceDiscount === null
        ? null
        : group('G_SG39', group('S_ALC', el.text('D_5463', 'A')), group('G_SG42', amount('509', line.priceDiscount))),
    );
    el.line = null;
    return written;
  };

  const { payment, preceding, delivery, accounting } = model;
  const remittance = payment?.reference ?? null;
  const structured = remittance !== null && STRUCTURED_REFERENCE.test(remittance);
  const currency = (qualifier: string, code: string): Node =>
    group('G_SG7', group('S_CUX', group('C_C504', el.text('D_6347', qualifier), el.text('D_6345', code))));
  const total = (qualifier: string, value: Decimal | null): Node => group('G_SG50', amount(qualifier, value));

  const message = group(
    'M_INVOIC',
    // The reference of the message within its exchange, not a term of the
    // invoice: the end of a long number, which is where a series counts.
    group(
      'S_UNH',
      el.text('D_0062', [...model.number].slice(-14).join('')),
      group('C_S009', el.text('D_0065', 'INVOIC'), el.text('D_0052', 'D'), el.text('D_0054', '01B'), el.text('D_0051', 'UN')),
    ),
    group('S_BGM', group('C_C002', el.text('D_1001', model.typeCode)), group('C_C106', el.text('D_1004', model.number))),
    date('137', model.issueDate),
    date('131', model.taxPointDate === model.issueDate ? null : model.taxPointDate),
    date('35', delivery?.date ?? null),
    freeText('AAB', model.paymentTerms),
    freeText('REG', model.seller.legalForm),
    freeText('GEN', model.note),
    freeText('DOC', SPECIFICATION_ID),
    model.subtotals.map((each) => freeText('AGM', each.reason, each.reasonCode)),
    freeText('PMD', structured ? null : remittance),
    reference('G_SG1', 'AEP', model.projectReference),
    reference('G_SG1', 'CT', model.contractReference),
    reference('G_SG1', 'ON', model.orderReference),
    reference('G_SG1', 'OI', preceding?.number ?? null, date('384', preceding?.issueDate ?? null)),
    reference('G_SG1', 'PQ', structured ? remittance : null),
    party(model.buyer, 'BY', model.buyerTaxNumber, 'PD', null, model.buyerReference),
    party(
      model.seller,
      'SE',
      model.sellerTaxNumber,
      'SU',
      payment === null || payment.iban === null
        ? null
        : group('S_FII', el.text('D_3035', 'RB'), group('C_C078', el.text('D_3194', payment.iban)), group('C_C088', el.text('D_3433', payment.bic))),
      null,
    ),
    delivery?.address ? group('G_SG2', nameAndAddress('DP', null, delivery.address)) : null,
    currency('2', model.currency),
    accounting === null ? null : currency('6', accounting.currency),
    model.dueDate === null && payment === null
      ? null
      : group(
          'G_SG8',
          group('S_PAT', el.text('D_4279', '1')),
          date('13', model.dueDate),
          payment === null ? null : group('S_PAI', group('C_C534', el.text('D_4461', payment.meansCode))),
        ),
    model.lines.map(invoiceLine),
    group('S_UNS', el.text('D_0081', 'D')),
    total('79', model.lineTotal),
    total('389', model.taxExclusive),
    total('176', model.taxTotal),
    accounting === null ? null : total('2', accounting.taxTotal),
    total('388', model.taxInclusive),
    total('113', model.prepaid),
    total('9', model.payable),
    model.subtotals.map((each) => group('G_SG52', tax('VAT', rateOf(each), each.category), amount('125', each.base), amount('124', each.tax))),
    model.reverseCharge.map((each) => group('G_SG52', tax('OTH', each.rate, null), amount('125', each.base), amount('124', each.tax))),
  );

  const body = (message ?? '').replace('<M_INVOIC>', '<M_INVOIC Id="data">').replace(/^/gm, '  ');
  return {
    file: `<?xml version="1.0" encoding="UTF-8"?>\n<Invoice xmlns="urn:eslog:2.00">\n${body}\n</Invoice>\n`,
    violations: el.violations,
  };
}

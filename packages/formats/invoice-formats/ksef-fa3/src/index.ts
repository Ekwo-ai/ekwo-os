/**
 * The structured invoice of the Polish national e-invoicing system (KSeF), in
 * the logical structure FA(3): the XML file the system receives, checks and
 * numbers before an invoice is issued.
 *
 * Give it a posted document as the books hold it — the header, the lines and
 * the taxes, each tax with its treatment — and the moment the file is
 * generated. It writes the file and every rule of the structure the file
 * breaks, by the element it is about.
 *
 * It signs nothing, opens no session and transmits nothing: authenticating
 * with the system, sending the file and keeping the number the system returns
 * belong to the host. Sources are in the README. It depends on nothing.
 */

import { writeFa3 } from './fa3.js';
import type { KsefFa3Format, KsefFa3Input, WrittenFa3 } from './types.js';

export { KsefFa3Error, NAMESPACE } from './fa3.js';
export { CATEGORY_CODES, FORMA_PLATNOSCI, GROUPS, KODY_KRAJOW_UE, PAYMENT_MEANS, STAWKA_PODATKU, TREATMENT_CODES } from './codes.js';
export type {
  DocumentHeaderRow,
  DocumentLineRow,
  DocumentTaxRow,
  KsefFa3Format,
  KsefFa3Input,
  Row,
  Violation,
  WrittenFa3,
} from './types.js';

/** What the file declares it follows. */
export const SPECIFICATION =
  'FA (3), schema version 1-0E (CRWDE pattern 2025/06/25/13775, schemat.xsd), in force from 1 February 2026';

/**
 * The FA(3) format.
 *
 * `write` throws a {@link KsefFa3Error} for what would make the file absurd
 * — a purchase, a document never numbered or dated, no line. Everything else
 * comes back as a violation, beside a file that says what it was given.
 */
export const KSEF_FA3: KsefFa3Format = {
  format: 'ksef-fa3',
  brick: '@ekwo-ai/invoice-formats/ksef-fa3',
  syntax: 'FA (3) XML',
  specification: SPECIFICATION,
  write(input: KsefFa3Input): WrittenFa3 {
    return writeFa3(input);
  },
};

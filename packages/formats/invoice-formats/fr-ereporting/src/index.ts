/**
 * France's e-reporting: the transaction data and the payment data a taxable
 * person transmits to the administration through its accredited platform
 * (plateforme agréée) for what is not a domestic electronic invoice between
 * two taxable persons — sales to persons who are not taxable, sales to and
 * purchases from taxable persons of other countries, and the payments
 * received on services whose VAT falls due on receipt (CGI, art. 290 and
 * 290 A).
 *
 * Give it the posted documents or the payments of one period as the books
 * hold them, the transmission and the platform that sends it, and it writes
 * the XML of flow 10 of the DGFiP's external specifications — one file per
 * declarant role, transactions and payments apart — with every business rule
 * of the specification the file breaks, by the rule's own code.
 *
 * It reads no database, keeps nothing and sends nothing: which documents
 * belong to the period, and the sending to the platform, are the host's.
 * Sources are in the README. It depends on nothing.
 */

import { SPECIFICATION } from './codes.js';
import { buildReports } from './report.js';
import type { ReportingFormat, WrittenReport } from './types.js';
import { writeReport } from './xml.js';

export {
  CATEGORY_CODES,
  EREPORTING_PROFILE,
  EUROPEAN_UNION_MEMBERS,
  INVOICE_TYPES,
  PARTY_SCHEMES,
  RATES,
  SPECIFICATION,
  TRANSACTION_CATEGORIES,
  VAT_CATEGORIES,
} from './codes.js';
export { EreportingError, spread } from './report.js';
export type {
  DocumentHeaderRow,
  DocumentLineRow,
  DocumentTaxRow,
  IsoDate,
  Numeric,
  Platform,
  ReportData,
  ReportedDocument,
  ReportedPayment,
  ReportInput,
  ReportingFormat,
  Row,
  Skipped,
  Violation,
  WrittenReport,
  WrittenReports,
} from './types.js';

/**
 * The `fr-ereporting` format.
 *
 * `report` throws an {@link EreportingError} for what would make a file
 * absurd — a kind of data that is neither transactions nor payments, an
 * amount that is not a number. Everything else comes back as violations,
 * beside a file that says what it was given. A period with nothing to report
 * gives no file: the specification asks for no empty transmission.
 */
export const FR_EREPORTING: ReportingFormat = {
  format: 'fr-ereporting',
  brick: '@ekwo-ai/invoice-formats/fr-ereporting',
  specification: SPECIFICATION,

  report(input) {
    const { models, skipped } = buildReports(input);
    const files: WrittenReport[] = models.map((model) => ({
      content: writeReport(model),
      filename: `ereporting-${model.data}-${model.role}-${model.period.start}-${model.period.end}.xml`,
      mediaType: 'application/xml',
      data: model.data,
      role: model.role,
      invoices: model.invoices.length + model.paymentInvoices.length,
      totals: model.daily.length + model.dailyPayments.length,
      violations: model.violations,
    }));
    return { files, skipped };
  },
};

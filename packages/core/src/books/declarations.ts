/**
 * The declarations read back: the VAT return of a period and the
 * recapitulative statement of European Union supplies.
 *
 * Each is one function of the schema — `vat_return()` and `ec_sales_list()`
 * — and both answer from what was posted. The form, its boxes and the cadence
 * a company files it on are country pack data the database reads; nothing of
 * a country is here. They lived in the MCP server until the command line
 * printed the same declarations, as `ekwo tax-return` and `ekwo ecsl`. Both prepare
 * figures; neither files anything.
 */

import { type Backend, type Row } from './backend.js';
import { money, moneyFields } from './format.js';
import { type PeriodArgs } from './reports.js';

export interface DeclarationArgs extends PeriodArgs {
  /**
   * The declaration form, where the installation carries several. For the
   * VAT return, left out means the form the company files; for the
   * statement, naming it has the period checked against the cadence the
   * company files it on.
   */
  report_code?: string | undefined;
}

/**
 * The boxes of the periodic tax return for a period — a VAT, GST or sales tax
 * return, whichever the country files — with their names, their order of
 * calculation and of printing, and the form they belong to.
 */
export async function taxReturn(backend: Backend, args: DeclarationArgs): Promise<unknown> {
  const rows = await backend.rpc<Row>('vat_return', {
    p_company_id: args.company_id,
    p_from: args.from,
    p_to: args.to,
    p_report_code: args.report_code ?? null,
  });
  const form = rows.find((row) => row['report_code'] !== null)?.['report_code'] ?? null;
  const code = args.report_code ?? (typeof form === 'string' ? form : null);
  const filing = code === null ? undefined : await filingOf(backend, { company_id: args.company_id, report_code: code, from: args.from, to: args.to });
  return {
    period: { from: args.from, to: args.to },
    report_code: form,
    boxes: moneyFields(rows, ['amount']),
    ...(filing === undefined ? {} : { filing }),
    note:
      'A box flagged computed is a total the form derives from the others, following the plus and minus lists of the country pack, or the rate of one other box where the form states a line as a multiplication; hidden means the form does not print it. Everything else is summed from what the tax postings wrote on the ledger lines. Order by print_sequence to print the form the way its administration does, which is not always the order the boxes are worked out in.',
  };
}

/** @deprecated The former name of `taxReturn()`, removed in 0.38.0. */
export const vatReturn = taxReturn;

export interface FilingArgs {
  company_id: string;
  report_code: string;
  from: string;
  to: string;
}

/** One box of a declaration: what was filed, what the ledger says now, and the difference. */
export interface FilingBox {
  box: string;
  kind: string;
  filed: string | null;
  ledger: string | null;
  difference: string | null;
}

/** The declaration of a period as it was prepared or filed, against the ledger of today. */
export interface Filing {
  id: string;
  state: string;
  due_date: string | null;
  prepared_at: string | null;
  filed_at: string | null;
  reference: string | null;
  /** True when at least one box of the ledger no longer says what the declaration holds. */
  drifted: boolean;
  boxes: FilingBox[];
}

/** `0.00` at the scale of `amount`, the difference of a box that has not moved. */
function zeroLike(amount: string | null): string | null {
  if (amount === null) return null;
  const scale = (amount.split('.')[1] ?? '').length;
  return scale === 0 ? '0' : `0.${'0'.repeat(scale)}`;
}

/**
 * The declaration of a company for a form and a period — the one that is not
 * superseded — with its state, its dates, its reference and its boxes.
 *
 * `vat_return()` recomputes from the ledger at every call; a declaration
 * prepared or filed keeps its figures in `tax_filing_boxes`, and those are the
 * ones the administration holds. Each box says what was filed, what the
 * ledger says now and the difference. The comparison is `filing_drift()`'s,
 * read at the unit the form is filed in, so the answer is the one the
 * screens of the application show; nothing is recomputed here. A box
 * `filing_drift()` does not name has not moved.
 *
 * `undefined` when there is no declaration for the period, when the caller
 * may not read it, and when the installation has no such objects. The tables
 * and the function are older than `SCHEMA_MIN`, so `SCHEMA_FEATURES` does not
 * list them; a read that fails all the same — a right withdrawn, an
 * installation below the floor — leaves the declaration out of the answer
 * rather than putting an error in the place of the live boxes.
 */
export async function filingOf(backend: Backend, args: FilingArgs): Promise<Filing | undefined> {
  try {
    const [row] = await backend.select<Row>({
      table: 'tax_filings',
      columns: ['id', 'state', 'due_date::text', 'prepared_at::text', 'filed_at::text', 'reference'],
      where: [
        { column: 'company_id', op: 'eq', value: args.company_id },
        { column: 'report_code', op: 'eq', value: args.report_code },
        { column: 'period_start', op: 'eq', value: args.from },
        { column: 'period_end', op: 'eq', value: args.to },
        { column: 'state', op: 'neq', value: 'superseded' },
      ],
      order: [{ column: 'created_at', ascending: false }],
      limit: 1,
    });
    if (row === undefined) return undefined;
    const id = String(row['id']);
    const [kept, drift] = await Promise.all([
      backend.select<Row>({
        table: 'tax_filing_boxes',
        columns: ['box', 'kind', 'amount::text'],
        where: [{ column: 'filing_id', op: 'eq', value: id }],
      }),
      backend.rpc<Row>('filing_drift', { p_filing_id: id }),
    ]);
    const key = (one: Row): string => `${String(one['box'])}\u0000${String(one['kind'])}`;
    const moved = new Map(drift.map((one) => [key(one), one]));
    const boxes: FilingBox[] = kept.map((one) => {
      const filed = money(one['amount']);
      const drifted = moved.get(key(one));
      moved.delete(key(one));
      return drifted === undefined
        ? { box: String(one['box']), kind: String(one['kind']), filed, ledger: filed, difference: zeroLike(filed) }
        : {
            box: String(one['box']),
            kind: String(one['kind']),
            filed,
            ledger: money(drifted['ledger']),
            difference: money(drifted['difference']),
          };
    });
    // A box the ledger fills now and the declaration did not hold at all.
    for (const one of moved.values()) {
      boxes.push({
        box: String(one['box']),
        kind: String(one['kind']),
        filed: money(one['filed']),
        ledger: money(one['ledger']),
        difference: money(one['difference']),
      });
    }
    boxes.sort((a, b) => (a.box === b.box ? a.kind.localeCompare(b.kind) : a.box.localeCompare(b.box)));
    const text = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
    return {
      id,
      state: String(row['state']),
      due_date: text(row['due_date']),
      prepared_at: text(row['prepared_at']),
      filed_at: text(row['filed_at']),
      reference: text(row['reference']),
      drifted: drift.length > 0,
      boxes,
    };
  } catch {
    return undefined;
  }
}

/**
 * Who, in another Member State, was supplied without VAT over a period: one
 * line per customer VAT number and per nature, credit notes deducted, and how
 * many of those lines cannot be filed as they stand.
 */
export async function ecSalesList(backend: Backend, args: DeclarationArgs): Promise<unknown> {
  const rows = await backend.rpc<Row>('ec_sales_list', {
    p_company_id: args.company_id,
    p_from: args.from,
    p_to: args.to,
    p_report_code: args.report_code ?? null,
  });
  const undeclarable = rows.filter((row) => row['issue'] !== null);
  return {
    period: { from: args.from, to: args.to },
    lines: moneyFields(rows, ['amount']),
    undeclarable_lines: undeclarable.length,
    note:
      'One line per customer VAT number and per nature of supply — goods, services — summed from the posted ledger in the company currency, credit notes deducted. A line carrying an issue cannot be filed as it stands: no_vat_number means the customer has none recorded, vat_country_is_the_company_country means the number is not in another Member State. Report those separately instead of adding them into the total, and do not remove them from the figures. It prepares a statement; it files nothing.',
  };
}

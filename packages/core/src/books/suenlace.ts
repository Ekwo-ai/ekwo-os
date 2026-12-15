/**
 * SUENLACE.DAT of a period — the input link file an accounting application
 * imports through its *enlace contable* — so that a firm keeps its own
 * production software while the books are kept here. The lines are the ones
 * `fec_lines()` returns, every entry of the period on the accounts of the
 * books, and `@ekwo-ai/suenlace` writes them.
 *
 * Two values belong to the receiving application, never to these books: the
 * number of the company there, and how many digits its accounts have. Both
 * are asked for; neither is guessed.
 */

import { type FecQueryRow } from '@ekwo-ai/fec';
import { SUENLACE_CURRENCY, SuenlaceError, writeSuenlace, type SuenlaceLine, type SuenlaceViolation } from '@ekwo-ai/suenlace';
import { BooksError, type Backend, type Row } from './backend.js';
import { type PeriodArgs } from './reports.js';
import { onlyVisible as only } from './shared.js';

export interface GenerateSuenlaceArgs extends PeriodArgs {
  /** The number of the company in the receiving application, 1 to 99999. */
  company_code: number;
  /** How many digits an account has there, 6 to 12; a shorter code is completed with zeros on the right. */
  account_digits?: number | undefined;
}

export interface SuenlaceExport {
  period: { from: string; to: string };
  /** How many lines of entries the file holds. */
  lines: number;
  /** What the receiving application would refuse or misread; empty when the file is clean. */
  violations: SuenlaceViolation[];
  /** The name the receiving application looks for. */
  filename: string;
  file: string;
}

/** A `fec_lines()` row as a line of the file: the account, its name, the entry. */
function toLine(row: FecQueryRow): SuenlaceLine {
  return {
    entry: row.ecriture_num,
    date: row.ecriture_date,
    account: row.compte_num,
    accountName: row.compte_lib,
    document: row.piece_ref,
    description: row.ecriture_lib,
    debit: row.debit,
    credit: row.credit,
  };
}

/**
 * The file, how many lines it holds and what the receiving application would
 * refuse. A company that keeps its books in another currency than the one the
 * file carries is refused by name, as is a company code or a number of digits
 * the file cannot hold.
 */
export async function generateSuenlace(backend: Backend, args: GenerateSuenlaceArgs): Promise<SuenlaceExport> {
  const company = only(
    await backend.select<Row>({
      table: 'companies',
      columns: ['id', 'currency_code'],
      where: [{ column: 'id', op: 'eq', value: args.company_id }],
    }),
    `company ${args.company_id}`,
  );
  const currency = String(company['currency_code']);
  if (currency !== SUENLACE_CURRENCY) {
    throw new BooksError(
      `suenlace_currency: the file carries amounts in ${SUENLACE_CURRENCY}, and this company keeps its books in ${currency}`,
    );
  }

  const rows = await backend.rpc<FecQueryRow>('fec_lines', {
    p_company_id: args.company_id,
    p_from: args.from,
    p_to: args.to,
  });
  try {
    const written = writeSuenlace(rows.map(toLine), {
      companyCode: args.company_code,
      currency,
      ...(args.account_digits === undefined ? {} : { accountDigits: args.account_digits }),
    });
    return {
      period: { from: args.from, to: args.to },
      lines: rows.length,
      violations: written.violations,
      filename: written.fileName,
      file: written.content,
    };
  } catch (error) {
    if (error instanceof SuenlaceError) throw new BooksError(`suenlace_refused: ${error.message}`);
    throw error;
  }
}

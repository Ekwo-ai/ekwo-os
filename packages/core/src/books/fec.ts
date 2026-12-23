/**
 * The French FEC — the *Fichier des Écritures Comptables* — of a period: the
 * lines `fec_lines()` returns, checked against the rules of the format
 * (`checkFec()`) and written by `@ekwo-ai/ledger-formats/fec`, with the name the file takes
 * where the company has a nine-digit SIREN. It lived in the MCP server, and a
 * second copy without the check in `EkwoClient`, until both called it here.
 */

import { checkFec, fecFileName, fromQueryRow, generateFec as renderFec, type FecOptions, type FecQueryRow } from '@ekwo-ai/ledger-formats/fec';
import { type Backend, type Row } from './backend.js';
import { type PeriodArgs } from './reports.js';
import { onlyVisible as only } from './shared.js';

export interface GenerateFecArgs extends PeriodArgs {
  /** How the file is written: separators, line ending, header. The format's defaults when left out. */
  format?: FecOptions | undefined;
}

/**
 * The file, how many lines it holds, the lines that break a rule of the
 * format (`violations`, empty when the file is clean) and its name.
 */
export async function generateFec(backend: Backend, args: GenerateFecArgs): Promise<unknown> {
  const rows = await backend.rpc<FecQueryRow>('fec_lines', {
    p_company_id: args.company_id,
    p_from: args.from,
    p_to: args.to,
  });
  const lines = rows.map(fromQueryRow);
  const violations = checkFec(lines);
  const file = renderFec(lines, args.format);

  const company = only(
    await backend.select<Row>({
      table: 'companies',
      columns: ['id', 'name', 'registration_number', 'fiscal_country'],
      where: [{ column: 'id', op: 'eq', value: args.company_id }],
    }),
    `company ${args.company_id}`,
  );

  const siren = String(company['registration_number'] ?? '').replace(/\D/g, '');
  let filename: string | null = null;
  let filename_note: string | null = null;
  if (siren.length === 9) {
    filename = fecFileName(siren, args.to);
  } else {
    filename_note =
      'No filename: the FEC name is built from a nine-digit SIREN, and this company has no such registration number.';
  }

  return {
    period: { from: args.from, to: args.to },
    lines: lines.length,
    violations,
    filename,
    filename_note,
    file,
  };
}

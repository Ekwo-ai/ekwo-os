/**
 * `ekwo export fec`, `ekwo export suenlace` and `ekwo export asientos` — the
 * entries of a period, written to a file another piece of software reads:
 * `generateFec()`, `generateSuenlace()` and `generateAsientos()` of the core,
 * which are the MCP server's `generate_fec`, `generate_suenlace` and
 * `generate_asientos`.
 *
 * The file is written all the same when it breaks a rule of its format, so
 * that it can be looked at; the rules it breaks are listed and end on exit
 * code 1, like a check that found something.
 */

import { writeFile } from 'node:fs/promises';
import { generateFec, generateAsientos, generateSuenlace, type InvoiceAsEntry } from '@ekwo-ai/core';
import { UsageError, numberFlag, rejectUnknownFlags, stringFlag, type ParsedArgs } from '../args.js';
import { BOOKS_FLAGS, openBooks, required, type BooksDeps } from '../books.js';
import { EXIT_ERROR, EXIT_OK, setResult } from '../output.js';
import { dim, heading, line, note, pairs, warn } from '../ui.js';

const USAGE =
  'usage: ekwo export fec --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--out <file>]' +
  ' | ekwo export suenlace --from <YYYY-MM-DD> --to <YYYY-MM-DD> --company-code <n> [--account-digits <n>] [--out <file>]' +
  ' | ekwo export asientos --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--account-digits <n>] [--out <file>]';

const FEC_FLAGS = [...BOOKS_FLAGS, 'from', 'to', 'out'] as const;
const SUENLACE_FLAGS = [...FEC_FLAGS, 'company-code', 'account-digits'] as const;
const ASIENTOS_FLAGS = [...FEC_FLAGS, 'account-digits'] as const;

interface Violation {
  line: number | null;
  rule: string;
  message: string;
}

/** Both days of the period are asked for: neither is taken to be today. */
function period(args: ParsedArgs): { from: string; to: string } {
  if (args.positional.length > 1) throw new UsageError(`too_many_arguments: ${args.positional.slice(1).join(' ')}. ${USAGE}`);
  return {
    from: required(stringFlag(args, 'from'), 'the first day of the period', `--from <YYYY-MM-DD>. ${USAGE}`),
    to: required(stringFlag(args, 'to'), 'the last day of the period', `--to <YYYY-MM-DD>. ${USAGE}`),
  };
}

/** What every export prints, then its exit code: 1 when the file breaks a rule of its format. */
function written(
  title: string,
  out: string,
  lines: number,
  violations: Violation[],
  said: string,
  more: { pairs?: Array<[string, string]>; lines?: string[] } = {},
): number {
  heading(title);
  pairs([['file', `${out}  ${dim(`${lines} line(s)`)}`], ...(more.pairs ?? [])]);
  if ((more.lines ?? []).length > 0) {
    line();
    for (const text of more.lines ?? []) line(text);
  }
  if (violations.length > 0) {
    line();
    warn(`The file breaks ${violations.length} rule(s) of its format:`);
    for (const violation of violations) {
      line(`  ${violation.rule}${violation.line === null ? '' : ` (line ${violation.line})`}: ${violation.message}`);
    }
  }
  line();
  note(dim(said));
  return violations.length > 0 ? EXIT_ERROR : EXIT_OK;
}

/** The invoices written with their VAT, and the ones kept as plain entries, each with its reason. */
function invoicesSaid(invoices: number, kept: InvoiceAsEntry[]): { pairs: Array<[string, string]>; lines: string[] } {
  return {
    pairs: [['invoices', `${invoices} with their VAT${kept.length > 0 ? dim(`, ${kept.length} as plain entries`) : ''}`]],
    lines: kept.length === 0 ? [] : [
      `${kept.length} invoice(s) written as plain entries, the file being unable to carry them as invoices beyond doubt:`,
      ...kept.map((k) => `  ${k.document} (${k.entry}): ${k.reason}`),
    ],
  };
}

async function fec(args: ParsedArgs, deps: BooksDeps): Promise<number> {
  rejectUnknownFlags(args, FEC_FLAGS);
  const { from, to } = period(args);
  const { backend, company } = await openBooks(args, deps);
  const { file, ...result } = (await generateFec(backend, { company_id: company.id, from, to })) as {
    lines: number;
    violations: Violation[];
    filename: string | null;
    filename_note: string | null;
    file: string;
  };
  const out = stringFlag(args, 'out') ?? result.filename;
  if (out === null) throw new UsageError(`missing_argument: ${result.filename_note ?? 'the FEC has no name'} Pass --out <file>.`);
  await writeFile(out, file, 'utf8');
  setResult({ ...result, written_to: out });
  return written(
    `FEC of ${company.name}, ${from} to ${to}`,
    out,
    result.lines,
    result.violations,
    'Every entry of the period, from fec_lines(). It is a copy of the books; it files nothing.',
  );
}

async function suenlace(args: ParsedArgs, deps: BooksDeps): Promise<number> {
  rejectUnknownFlags(args, SUENLACE_FLAGS);
  const { from, to } = period(args);
  const companyCode = numberFlag(args, 'company-code');
  if (companyCode === undefined) {
    throw new UsageError(`missing_argument: the number of the company in the receiving application was not given. Pass --company-code <n>. ${USAGE}`);
  }
  const accountDigits = numberFlag(args, 'account-digits');
  const { backend, company } = await openBooks(args, deps);
  const { file, ...result } = await generateSuenlace(backend, {
    company_id: company.id,
    from,
    to,
    company_code: companyCode,
    account_digits: accountDigits,
  });
  const out = stringFlag(args, 'out') ?? result.filename;
  // Records of plain ASCII, each ended by CR LF: one byte a character.
  await writeFile(out, file, 'latin1');
  setResult({ ...result, written_to: out });
  return written(
    `SUENLACE.DAT of ${company.name}, ${from} to ${to}`,
    out,
    result.lines,
    result.violations,
    'Every entry of the period on the accounts of the books, from fec_lines(), for the enlace contable of the receiving application: a posted invoice or credit note with its VAT, so that the application fills its VAT books, and every other entry as it stands.',
    invoicesSaid(result.invoices, result.invoices_as_entries),
  );
}

async function asientos(args: ParsedArgs, deps: BooksDeps): Promise<number> {
  rejectUnknownFlags(args, ASIENTOS_FLAGS);
  const { from, to } = period(args);
  const accountDigits = numberFlag(args, 'account-digits');
  const { backend, company } = await openBooks(args, deps);
  const { file, ...result } = await generateAsientos(backend, { company_id: company.id, from, to, account_digits: accountDigits });
  const out = stringFlag(args, 'out') ?? result.filename;
  await writeFile(out, file, 'latin1');
  setResult({ ...result, written_to: out });
  const said = invoicesSaid(result.invoices, result.invoices_as_entries);
  return written(
    `Asientos of ${company.name}, ${from} to ${to}`,
    out,
    result.lines,
    result.violations,
    'Every entry of the period on the accounts of the books, from fec_lines(), for the Importador de Asientos of the receiving application: the number and the bases of an invoice on its VAT lines, so that the application fills its VAT books.',
    { ...said, pairs: [['currency', result.currency], ...said.pairs] },
  );
}

export async function exportCommand(args: ParsedArgs, deps: BooksDeps = {}): Promise<number> {
  const format = args.positional[0];
  if (format === 'fec') return await fec(args, deps);
  if (format === 'suenlace') return await suenlace(args, deps);
  if (format === 'asientos') return await asientos(args, deps);
  throw new UsageError(`${format === undefined ? 'missing_argument: the format' : `unknown_format: ${format}`}. ${USAGE}`);
}

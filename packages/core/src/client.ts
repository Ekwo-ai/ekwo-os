/**
 * A thin client over the Ekwo schema.
 *
 * It is deliberately small: Supabase already exposes every table as REST with
 * an OpenAPI description, so there is nothing to wrap there. What is worth
 * wrapping is the handful of functions that carry the accounting rules, and
 * the FEC export.
 *
 * Every method answers through the functions of `books/`, which the command
 * line and the MCP server call too, so the three give one answer to one
 * question: the same rows, the amounts as the decimal strings the ledger
 * holds, the period said back. The client finds the socle by its marker
 * (decision 0090) — `ekwo`, or `public` on an installation the socle has not
 * moved out of yet — over the client it is given (`supabaseBackend()`).
 *
 * `@supabase/supabase-js` is an optional peer dependency; any structurally
 * compatible client works, and so does a `Backend` of this package, and this
 * package keeps zero runtime dependency on it.
 */

import type { FecOptions, FecViolation } from '@ekwo-ai/ledger-formats/fec';
import { BooksError, type Backend, type Row } from './books/backend.js';
import { contactStatementAnswer, contactStatementRows } from './books/contacts.js';
import { taxReturn } from './books/declarations.js';
import { generateFec } from './books/fec.js';
import { generateAsientos, type AsientosExport } from './books/asientos.js';
import { generateSuenlace, type SuenlaceExport } from './books/suenlace.js';
import { financialAnalysis } from './books/financial-statements.js';
import { postDocument } from './books/documents.js';
import { reconcile } from './books/payments.js';
import { agedBalance, subledger, trialBalance } from './books/reports.js';
import { only } from './books/shared.js';
import { supabaseBackend, type SupabaseClientLike } from './books/supabase.js';
import type {
  AgedBalanceRow,
  StatementOfAccountRow,
  Decimal,
  Entry,
  EntryLine,
  FinancialAnalysisRow,
  FinancialAnalysisSource,
  Instance,
  InstanceEdition,
  InstanceAdmin,
  IsoDate,
  SubledgerRow,
  TrialBalanceRow,
  Uuid,
  TaxReturnRow,
} from './types.js';

export interface RpcResult<T> {
  data: T | null;
  error: { message: string; code?: string; details?: string } | null;
}

/**
 * The slice of `@supabase/supabase-js` this client needs. A real client also
 * has `from()` and `schema()`, which the client uses to read tables and to
 * name the socle's schema; one that has only `rpc` is taken as bound to the
 * socle's schema already.
 */
export interface SupabaseLike {
  rpc<T = unknown>(fn: string, args?: Record<string, unknown>): PromiseLike<RpcResult<T>>;
}

/**
 * The error of every method. A `BooksError`, so `code` is the socle's refusal
 * code (`period_locked`, `entry_unbalanced`…) and `hint` the sentence that
 * explains it, where there is one.
 */
export class EkwoError extends BooksError {
  override name = 'EkwoError';

  constructor(message: string, code?: string, hint?: string) {
    super(message, { code, ...(hint === undefined ? {} : { hint }) });
  }
}

export interface PeriodRange {
  companyId: Uuid;
  from: IsoDate;
  to: IsoDate;
}

/** The period an answer read, said back. */
export interface Period {
  from: IsoDate;
  to: IsoDate;
}

/**
 * The rows a method always returned, with every field of the answer the
 * command line and the MCP server give beside them: an array as before, and
 * `period`, `totals`… readable on it.
 */
export type RowsWith<R, A> = R[] & A;

export type TrialBalance = RowsWith<TrialBalanceRow, { period: Period; accounts: TrialBalanceRow[]; totals: { debit: Decimal; credit: Decimal } }>;
export type TaxReturn = RowsWith<TaxReturnRow, { period: Period; report_code: string | null; boxes: TaxReturnRow[]; filing?: unknown; note: string }>;
export type AgedBalance = RowsWith<AgedBalanceRow, { at: IsoDate; group: 'receivable' | 'payable'; rows: AgedBalanceRow[] }>;
export type StatementOfAccount = RowsWith<
  StatementOfAccountRow,
  { contact_id: Uuid; period: Period; opening_balance: Decimal | null; closing_balance: Decimal | null; lines: Omit<StatementOfAccountRow, 'row_kind'>[]; count: number }
>;
export type FinancialAnalysis = RowsWith<
  FinancialAnalysisRow,
  { period: Period; source: FinancialAnalysisSource | null; aggregates: FinancialAnalysisRow[]; note: string }
>;
export interface FecExport {
  period: Period;
  /** How many lines the file holds. */
  lines: number;
  /** The lines that break a rule of the format; empty when the file is clean. */
  violations: FecViolation[];
  /** The name the file takes, or null where the company has no nine-digit SIREN. */
  filename: string | null;
  filename_note: string | null;
  file: string;
}
export type Subledger = RowsWith<SubledgerRow, { period: Period; rows: SubledgerRow[]; control: unknown[]; count: number }>;

/** `rows`, with the fields of `answer` on it. */
function rowsWith<R, A extends object>(rows: R[], answer: A): RowsWith<R, A> {
  return Object.assign([...rows], answer);
}

function isBackend(db: SupabaseLike | Backend): db is Backend {
  return typeof (db as Backend).select === 'function' && typeof (db as Backend).rpcVoid === 'function';
}

export class EkwoClient {
  /**
   * The backend every method answers through, with the socle found by its
   * marker. Every function of `books/` takes it, so what this class does not
   * wrap is one call away: `listDocuments(ekwo.backend, { company_id })`.
   */
  readonly backend: Backend;

  constructor(db: SupabaseLike | Backend) {
    this.backend = isBackend(db) ? db : supabaseBackend(db as unknown as SupabaseClientLike);
  }

  /** Runs one call; an error of the books comes out as an `EkwoError` named after the call. */
  private async answer<T>(call: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof EkwoError) throw error;
      if (error instanceof BooksError) throw new EkwoError(`${call} failed: ${error.message}`, error.code, error.hint);
      throw error;
    }
  }

  /** One row of a function of the schema. */
  private async one<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    return this.answer(fn, async () => only(await this.backend.rpc<T>(fn, args), `${fn} returned nothing`));
  }

  /** Books a document and returns the entry it produced, with its lines. */
  async postDocument(documentId: Uuid): Promise<Entry & { entry_lines: EntryLine[] }> {
    return this.answer('post_document', async () => {
      const posted = (await postDocument(this.backend, { document_id: documentId })) as { entry: Entry; entry_lines: EntryLine[] };
      return { ...posted.entry, entry_lines: posted.entry_lines };
    });
  }

  /** Numbers and posts an entry that was built by hand. */
  async postEntry(entryId: Uuid): Promise<Entry> {
    return this.one<Entry>('post_entry', { p_entry_id: entryId });
  }

  /**
   * Matches a debit line against a credit line. With no amount, the smaller
   * of the two open amounts is used. Returns the matching.
   */
  async reconcile(debitLineId: Uuid, creditLineId: Uuid, amount?: number | Decimal): Promise<Row | null> {
    return this.answer('reconcile', async () => {
      const done = (await reconcile(this.backend, { line_a: debitLineId, line_b: creditLineId, amount })) as {
        reconciliation: Row | null;
      };
      return done.reconciliation;
    });
  }

  /**
   * Opening balance, movements and closing balance of every account over the
   * period, from posted entries only — the rows — and `totals`, the debit
   * and the credit added exactly.
   */
  async trialBalance(range: PeriodRange): Promise<TrialBalance> {
    return this.answer('trial_balance', async () => {
      const read = (await trialBalance(this.backend, { company_id: range.companyId, from: range.from, to: range.to })) as TrialBalance;
      return rowsWith(read.accounts, read);
    });
  }

  /**
   * The aggregates an analysis of the books is computed from — revenue, net
   * result, equity, total and current assets, cash, receivables, payables… —
   * as the company's pack defines them, each with the accounts that make it.
   * Empty for a company whose pack says nothing about an analysis. `source`
   * and `note` say whose reading it is and how each amount is signed.
   */
  async financialAnalysis(range: PeriodRange): Promise<FinancialAnalysis> {
    return this.answer('financial_analysis', async () => {
      const read = (await financialAnalysis(this.backend, { company_id: range.companyId, from: range.from, to: range.to })) as FinancialAnalysis;
      return rowsWith(read.aggregates, read);
    });
  }

  /** The boxes of the periodic tax return of the period, and the declaration filed for it, if any. */
  async taxReturn(range: PeriodRange & { reportCode?: string | undefined }): Promise<TaxReturn> {
    return this.answer('tax_return', async () => {
      const read = (await taxReturn(this.backend, {
        company_id: range.companyId,
        from: range.from,
        to: range.to,
        report_code: range.reportCode,
      })) as TaxReturn;
      return rowsWith(read.boxes, read);
    });
  }


  /** What is still open on the receivable (or payable) accounts at `at`, by contact and by how overdue. */
  async agedBalance(companyId: Uuid, at: IsoDate, group: 'receivable' | 'payable' = 'receivable'): Promise<AgedBalance> {
    return this.answer('aged_balance', async () => {
      const read = (await agedBalance(this.backend, { company_id: companyId, at, group })) as AgedBalance;
      return rowsWith(read.rows, read);
    });
  }

  /**
   * The statement of account of a contact: the balance carried forward to
   * `from`, then every posted line of its receivable and payable accounts over
   * the period, with the running balance and how far each line is matched.
   * The rows keep the opening row first; `lines`, `opening_balance` and
   * `closing_balance` are the answer the other surfaces give.
   */
  async statementOfAccount(range: PeriodRange & { contactId: Uuid }): Promise<StatementOfAccount> {
    return this.answer('statement_of_account', async () => {
      const args = { company_id: range.companyId, contact_id: range.contactId, from: range.from, to: range.to };
      const rows = await contactStatementRows(this.backend, args);
      return rowsWith(rows as unknown as StatementOfAccountRow[], contactStatementAnswer(args, rows) as unknown as StatementOfAccount);
    });
  }


  /**
   * The subsidiary ledger: per control account and contact, the balance
   * brought forward to `from`, the debits, the credits and the closing
   * balance, the lines naming nobody in a row of their own. Every receivable
   * and payable account unless `accountIds` names some. `control` ties each
   * account back to the trial balance.
   */
  async subledger(range: PeriodRange & { accountIds?: Uuid[] }): Promise<Subledger> {
    return this.answer('subledger', async () => {
      const read = (await subledger(this.backend, {
        company_id: range.companyId,
        from: range.from,
        to: range.to,
        account_ids: range.accountIds,
      })) as Subledger;
      return rowsWith(read.rows, read);
    });
  }

  /** The French FEC for a period, ready to be written to disk. `fec()` adds the lines that break a rule of the format. */
  async generateFec(range: PeriodRange, options?: FecOptions): Promise<string> {
    return (await this.fec(range, options)).file;
  }

  /**
   * The French FEC for a period, as the command line and the MCP server give
   * it: the file, its count of lines, the lines that break a rule of the
   * format (`violations`, empty when the file is clean) and its name, where
   * the company has a nine-digit SIREN.
   */
  async fec(range: PeriodRange, options?: FecOptions): Promise<FecExport> {
    return this.answer('fec_lines', async () =>
      (await generateFec(this.backend, { company_id: range.companyId, from: range.from, to: range.to, format: options })) as FecExport,
    );
  }

  /**
   * SUENLACE.DAT for a period, the input link file of an accounting
   * application: every entry on the accounts of the books, and what the
   * receiving application would refuse (`violations`). `companyCode` is the
   * number of the company there; `accountDigits`, how many digits its
   * accounts have.
   */
  async suenlace(range: PeriodRange, target: { companyCode: number; accountDigits?: number }): Promise<SuenlaceExport> {
    return this.answer('fec_lines', async () =>
      generateSuenlace(this.backend, {
        company_id: range.companyId,
        from: range.from,
        to: range.to,
        company_code: target.companyCode,
        account_digits: target.accountDigits,
      }),
    );
  }

  /**
   * The text file of the *Importador de Asientos* for a period: every entry on the
   * accounts of the books, and what the receiving application would refuse
   * (`violations`). `accountDigits` is how many digits its accounts have.
   */
  async asientos(range: PeriodRange, target: { accountDigits?: number } = {}): Promise<AsientosExport> {
    return this.answer('fec_lines', async () =>
      generateAsientos(this.backend, {
        company_id: range.companyId,
        from: range.from,
        to: range.to,
        account_digits: target.accountDigits,
      }),
    );
  }

  /**
   * Records the installation. Called once, by the installer; raises if this
   * database has already been set up.
   */
  async initInstance(
    organizationName: string,
    country: string,
    edition: InstanceEdition = 'community',
  ): Promise<Instance> {
    return this.one<Instance>('init_instance', {
      p_organization_name: organizationName,
      p_country: country,
      p_edition: edition,
    });
  }

  /**
   * Makes a user an instance administrator. The first claim is open; after
   * that only an administrator may appoint another.
   */
  async claimInstanceAdmin(userId?: Uuid): Promise<InstanceAdmin> {
    return this.one<InstanceAdmin>('claim_instance_admin', { p_user_id: userId ?? null });
  }

  /**
   * Opt-in: records an address so Ekwo can reach the operator. Never
   * required, and `unregisterInstance()` undoes it.
   */
  async registerInstance(contactEmail: string): Promise<Instance> {
    return this.one<Instance>('register_instance', { p_contact_email: contactEmail });
  }

  async unregisterInstance(): Promise<Instance> {
    return this.one<Instance>('unregister_instance', {});
  }

  /** Installs a country chart of accounts, journals and taxes into a company. */
  async installCountryTemplate(companyId: Uuid, country: string): Promise<void> {
    await this.answer('install_country_template', () =>
      this.backend.rpcVoid('install_country_template', { p_company_id: companyId, p_country: country }),
    );
  }
}

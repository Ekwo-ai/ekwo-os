/**
 * Contacts: the people and the companies the books name.
 */

import { BooksError, backendSupports, readWhole, schemaTooOldFor, type Backend, type Filter, type Row, type SocleBackend } from './backend.js';
import * as columns from './columns.js';
import { addDecimals, money, moneyFields } from './format.js';
import { today } from './period.js';
import { companyDecimals, createdBefore, cutAt, only } from './shared.js';
import type { ContactType } from '../types.js';
import { SCHEMA_FEATURES } from '../schema.js';

export const CONTACT_TYPES = ['customer', 'supplier', 'both', 'employee', 'other'] as const satisfies readonly ContactType[];

export interface CreateContactArgs {
  company_id: string;
  name: string;
  /** Left out, the database's own default applies. */
  contact_type?: ContactType | undefined;
  /** The party's tax number, whatever tax its country levies. */
  tax_number?: string | undefined;
  /** The number of the commercial register of its country. */
  registration_number?: string | undefined;
  /** Every identifier with no column of its own, by the code of its scheme: `{ "<scheme>": "<identifier>" }`. */
  identifiers?: Record<string, string> | undefined;
  email?: string | undefined;
  phone?: string | undefined;
  country?: string | undefined;
  /**
   * Where the party is below its country, ISO 3166-2 with the country prefix
   * (`US-CA`), where the taxes of the pack name territories. Left out, the
   * country is the answer. One outside `country` is refused
   * (`territory_outside_country`).
   */
  territory_code?: string | undefined;
  payment_terms_days?: number | undefined;
  auxiliary_code?: string | undefined;
  address_line1?: string | undefined;
  postal_code?: string | undefined;
  city?: string | undefined;
  /**
   * The scheme of the account the party pays from or into, a code of
   * `bank_identifier_schemes` (`iban`, `aba-routing-account`, `bsb-account`,
   * `ifsc-account`, …), given together with `account_identifier`.
   */
  account_scheme?: string | undefined;
  /** The account itself, in the scheme `account_scheme` names. */
  account_identifier?: string | undefined;
  /** The scheme of the party's bank (`bic`, `aba`, `bsb`, `ifsc`, …), given together with `bank_identifier`. */
  bank_scheme?: string | undefined;
  /** The bank itself, in the scheme `bank_scheme` names. */
  bank_identifier?: string | undefined;
  /** Your own reference. Creating twice under one reference creates once. */
  client_ref?: string | undefined;
}

export interface SearchContactsArgs {
  company_id: string;
  query?: string | undefined;
  contact_type?: ContactType | undefined;
  /** Exact match on the tax number. */
  tax_number?: string | undefined;
  /**
   * False leaves out the contacts merged into another one, as the contact
   * list of the application does. Left out, they are returned, as they always
   * were: inactive, each naming in `merged_into` the contact that took its
   * history.
   */
  include_merged?: boolean | undefined;
  limit?: number | undefined;
  /** Rows skipped before the first one returned: the `next_offset` of the page before. */
  offset?: number | undefined;
  /**
   * True adds to each contact returned where its account stands at
   * `balance_at`: `balance`, debit minus credit of its posted lines on the
   * receivable and payable accounts — the `closing_balance` of
   * `statementOfAccount()` for a period ending that day — and `open_items`, the
   * lines dated up to that day a matching has not settled today. Left out,
   * the search reads the contacts and nothing else.
   */
  with_balance?: boolean | undefined;
  /** The day the balance is read at, YYYY-MM-DD; today when left out. Given, it asks for the balance. */
  balance_at?: string | undefined;
}

export async function createContact(
  backend: Backend,
  args: CreateContactArgs,
): Promise<unknown> {
  const before = await createdBefore(backend, 'contacts', args.company_id, args.client_ref, columns.CONTACT);
  if (before !== undefined) return { contact: before, replayed: true };

  const { company_id, territory_code, ...rest } = args;
  const row: Row = { company_id, ...rest, ...(territory_code === undefined ? {} : { territory_code: territory_code.toUpperCase() }) };
  const created = only(
    await backend.insert<Row>('contacts', [row], columns.CONTACT),
    'the contact could not be created',
  );
  return { contact: created };
}

export async function searchContacts(
  backend: Backend,
  args: SearchContactsArgs,
): Promise<unknown> {
  const where: Filter[] = [{ column: 'company_id', op: 'eq', value: args.company_id }];
  if (args.query !== undefined) where.push({ column: 'name', op: 'ilike', value: `%${args.query}%` });
  if (args.contact_type !== undefined) where.push({ column: 'contact_type', op: 'eq', value: args.contact_type });
  if (args.tax_number !== undefined) where.push({ column: 'tax_number', op: 'eq', value: args.tax_number });
  // `merged_into` is older than the oldest schema this package reads
  // (`20261019090000`), so it is asked for on every installation.
  if (args.include_merged === false) where.push({ column: 'merged_into', op: 'is', value: null });

  const limit = args.limit ?? 50;
  const offset = args.offset ?? 0;
  const { rows: contacts, truncated, next_offset } = cutAt(
    await backend.select<Row>({
      table: 'contacts',
      columns: [...columns.CONTACT, 'merged_into'],
      where,
      // The id after the name: two contacts of one name keep their order
      // from one page to the next.
      order: [{ column: 'name' }, { column: 'id' }],
      limit: limit + 1,
      offset,
    }),
    limit,
    offset,
  );
  const page = { count: contacts.length, truncated, next_offset };
  if (args.with_balance !== true && args.balance_at === undefined) return { contacts, ...page };
  return { ...(await withBalances(backend, args.company_id, contacts, args.balance_at)), ...page };
}

/**
 * The contacts found, each with where its account stands at a date, read
 * from `subledger()` — the function the subsidiary ledger is — once for the
 * whole search, never once per contact.
 *
 * `subledger()` adds up, per control account and contact, the posted lines
 * of the receivable and payable accounts dated up to `to`, the lines
 * `statement_of_account()` reads: read for the single day `at`, its
 * `closing_balance` summed over a contact's accounts is the closing balance
 * of the contact's statement on a period ending at `at`, and `open_items`
 * counts the lines still open, as `aged_balance()` does. A contact without a
 * row has nothing posted and nothing open: zero, at the decimals of the
 * company's currency, as the statement writes it.
 *
 * Below the schema that has `subledger()` (0.26.0), the contacts come back
 * as they always did, and `balance_note` says why no balance is beside them.
 */
async function withBalances(
  backend: Backend,
  company: string,
  contacts: Row[],
  balanceAt: string | undefined,
): Promise<{ contacts: Row[]; balance_at: string; balance_note?: string }> {
  const at = balanceAt ?? today();
  if (contacts.length === 0) return { contacts, balance_at: at };
  if (!(await backendSupports(backend, 'subledger'))) {
    return {
      contacts,
      balance_at: at,
      balance_note: `No balance: it is read from subledger(), which this database has from schema ${SCHEMA_FEATURES.subledger.since} on. statement_of_account gives one contact's.`,
    };
  }
  const [ledger, decimals] = await Promise.all([
    readWhole<Row>(backend, 'subledger', { p_company_id: company, p_from: at, p_to: at, p_account_ids: null }),
    companyDecimals(backend, company),
  ]);
  const wanted = new Set(contacts.map((contact) => String(contact['id'])));
  const rowsOf = new Map<string, Row[]>();
  for (const row of ledger.rows) {
    const id = String(row['contact_id']);
    if (!wanted.has(id)) continue;
    rowsOf.set(id, [...(rowsOf.get(id) ?? []), row]);
  }
  const zero = decimals === null || decimals === 0 ? '0' : `0.${'0'.repeat(decimals)}`;
  return {
    contacts: contacts.map((contact) => {
      const mine = rowsOf.get(String(contact['id'])) ?? [];
      // A subsidiary ledger cut by the ceiling of readWhole() cannot say a
      // contact it did not reach has nothing: no figure rather than a zero.
      if (mine.length === 0 && ledger.truncated) return { ...contact, balance: null, open_items: null };
      return {
        ...contact,
        balance: addDecimals([zero, ...mine.map((row) => String(money(row['closing_balance']) ?? '0'))]),
        open_items: mine.reduce((sum, row) => sum + Number(row['open_items'] ?? 0), 0),
      };
    }),
    balance_at: at,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The contact a person means by an id, a name or part of one.
 *
 * One match is the answer; several are listed and refused, because an invoice
 * addressed to the wrong one of two namesakes is posted before anybody
 * notices. An exact name wins over names that merely contain it.
 */
export async function resolveContact(
  backend: Backend,
  company: string,
  wanted: string,
): Promise<{ id: string; name: string }> {
  if (UUID.test(wanted)) return { id: wanted.toLowerCase(), name: wanted };
  const found = await backend.select<{ id: string; name: string }>({
    table: 'contacts',
    columns: ['id', 'name'],
    where: [
      { column: 'company_id', op: 'eq', value: company },
      { column: 'name', op: 'ilike', value: `%${wanted}%` },
    ],
    order: [{ column: 'name' }],
    limit: 20,
  });
  const exact = found.filter((contact) => contact.name.toLowerCase() === wanted.toLowerCase());
  const matches = exact.length > 0 ? exact : found;
  if (matches.length === 0) {
    throw new BooksError(`unknown_contact: no contact of this company is called ${wanted}, or has it in its name.`, {
      hint: 'search_contacts (ekwo contact list) finds a contact by part of its name; create_contact (ekwo contact add) adds one.',
    });
  }
  if (matches.length > 1) {
    throw new BooksError(
      `ambiguous_contact: ${wanted} is ${matches.length} contacts: ${matches
        .map((contact) => `${contact.name} (${contact.id})`)
        .join(', ')}. Name one by its id.`,
    );
  }
  return matches[0] as { id: string; name: string };
}

export interface SetContactTerritoryArgs {
  company_id: string;
  contact_id: string;
  /** ISO 3166-2 with the country prefix (`US-NY`); null takes it back, and the country is the answer again. */
  territory_code: string | null;
}

/**
 * Says where a contact is below its country — the state of an American
 * customer, the province of a Canadian supplier — or takes it back with null.
 * A tax that names a territory is judged on it when a document is posted: the
 * contact is the buyer on a sale and the seller on a purchase. A territory
 * outside the contact's country is the database's refusal
 * (`territory_outside_country`). Posted documents keep the territory they
 * were judged on; only what is posted from now on reads the new one.
 */
export async function setContactTerritory(backend: Backend, args: SetContactTerritoryArgs): Promise<unknown> {
  const territory = args.territory_code === null ? null : args.territory_code.trim().toUpperCase();
  const updated = await backend.update<Row>(
    'contacts',
    { territory_code: territory },
    [
      { column: 'company_id', op: 'eq', value: args.company_id },
      { column: 'id', op: 'eq', value: args.contact_id },
    ],
    columns.CONTACT,
  );
  return {
    contact: only(updated, `contact ${args.contact_id} was not changed`),
  };
}

export interface MergeContactsArgs {
  /** The contact that stays, and takes the history of the other. */
  keep_contact_id: string;
  /** The contact that is retired once everything naming it names the kept one. */
  absorb_contact_id: string;
}

/**
 * Merges two contacts of one company through `merge_contacts()` (decision
 * 0074): every row naming the absorbed contact — posted lines and issued
 * documents included — names the kept one, the learned motifs are folded, the
 * kept contact's empty fields are filled, and the absorbed contact is retired.
 * What moved and what was filled are the database's answer; the refusals are
 * its own, by name.
 */
export async function mergeContacts(backend: Backend, args: MergeContactsArgs): Promise<unknown> {
  const merge = only(
    await backend.rpc<Row>('merge_contacts', { p_keep: args.keep_contact_id, p_absorb: args.absorb_contact_id }),
    `contacts ${args.keep_contact_id} and ${args.absorb_contact_id} were not merged`,
  );
  const both = await backend.select<Row>({
    table: 'contacts',
    columns: [...columns.CONTACT, 'merged_into'],
    where: [{ column: 'id', op: 'in', value: [args.keep_contact_id, args.absorb_contact_id] }],
  });
  const byId = new Map(both.map((contact) => [String(contact['id']), contact]));
  return {
    merge: {
      id: merge['id'],
      kept_id: merge['kept_id'],
      absorbed_id: merge['absorbed_id'],
      moved: merge['moved'],
      filled: merge['filled'],
      merged_by: merge['merged_by'],
      merged_at: merge['merged_at'],
    },
    kept: byId.get(args.keep_contact_id) ?? null,
    absorbed: byId.get(args.absorb_contact_id) ?? null,
    note: 'Everything that named the absorbed contact names the kept one now, posted lines and issued documents included; the absorbed contact is retired, kept as the record of what was imported, and is named by no row again. There is no unmerge: the audit trail lists every line and document that moved.',
  };
}

export interface SuggestDuplicateContactsArgs {
  company_id: string;
  /** Only the contacts of these types are proposed among; every contact when absent. */
  contact_types?: string[];
}

/**
 * One contact to absorb, as `suggest_duplicate_contacts()` answers it, with
 * the two names. The rows of one group — the contacts a chain of pairs joins
 * — share their `keep_id` and their `proposed_name`.
 */
export interface DuplicateContactPair {
  keep_id: string;
  keep_name: string;
  absorb_id: string;
  absorb_name: string;
  score: number;
  /** The kinds of evidence, strongest first: `vat_number`, `registration_number`, `account`, `email`, `phone`, `name`. */
  evidence: string[];
  because: string;
  /** The simplest name the group carries: a proposal for the kept contact, written by nobody but a person. */
  proposed_name: string;
}

/**
 * The contacts of a company that are probably one party, through
 * `suggest_duplicate_contacts()` (decision 0075): one row per contact to
 * absorb, strongest first, with the contact to keep, the score, the evidence
 * and the name proposed for the group. The groups, the scores, which one to
 * keep and the name proposed are the database's; this puts the two names
 * beside the ids. It writes nothing: `mergeContacts()` joins a pair once a
 * person has chosen it.
 */
export async function suggestDuplicateContacts(backend: Backend, args: SuggestDuplicateContactsArgs): Promise<unknown> {
  // Named only when asked: a call with the company alone reaches a schema before `20261103175933` too.
  const found = await backend.rpc<Row>('suggest_duplicate_contacts', {
    p_company_id: args.company_id,
    ...(args.contact_types === undefined ? {} : { p_contact_types: args.contact_types }),
  });
  const ids = [...new Set(found.flatMap((row) => [String(row['keep_id']), String(row['absorb_id'])]))];
  const named =
    ids.length === 0
      ? []
      : await backend.select<Row>({ table: 'contacts', columns: ['id', 'name'], where: [{ column: 'id', op: 'in', value: ids }] });
  const nameOf = new Map(named.map((contact) => [String(contact['id']), String(contact['name'])]));
  const pairs: DuplicateContactPair[] = found.map((row) => ({
    keep_id: String(row['keep_id']),
    keep_name: nameOf.get(String(row['keep_id'])) ?? '',
    absorb_id: String(row['absorb_id']),
    absorb_name: nameOf.get(String(row['absorb_id'])) ?? '',
    score: Number(row['score']),
    evidence: String(row['evidence']).split(','),
    because: String(row['because']),
    proposed_name: String(row['proposed_name'] ?? nameOf.get(String(row['keep_id'])) ?? ''),
  }));
  return {
    pairs,
    count: pairs.length,
    note: 'Probable pairs, strongest first; nothing was written. The rows that share a keep_id are one group: the contacts a chain of pairs joins, with the contact to keep — the one more ledger lines and documents name, then the older — and proposed_name, the simplest name the group carries. Show the user the contacts of a group and merge a pair only once they confirm it, with the contact they choose to keep; rename the kept contact to the proposed name only if they want it.',
  };
}

export interface ContactStatementArgs {
  company_id: string;
  contact_id: string;
  /** First day of the period; the balance carried forward is the one before it. */
  from: string;
  to: string;
}

/**
 * The statement of account of a contact, from `statement_of_account()`: the
 * balance carried forward to `from`, every posted line of the contact's
 * receivable and payable accounts over the period with its running balance and
 * how far a matching settles it, and the balance the period ends on. Amounts
 * are decimal strings in the company currency, debit minus credit: positive
 * when the contact owes the company, negative when the company owes them.
 */
export async function statementOfAccount(
  backend: Backend,
  args: ContactStatementArgs,
): Promise<unknown> {
  return contactStatementAnswer(args, await contactStatementRows(backend, args));
}

/** The amounts of a row of `statement_of_account()`. */
const STATEMENT_AMOUNTS = ['debit', 'credit', 'running_balance', 'matched_amount', 'open_amount'];

/**
 * The rows of `statement_of_account()` as the function returns them — the
 * opening row first, `row_kind` on each — with the amounts as decimal strings.
 */
export async function contactStatementRows(backend: Backend, args: ContactStatementArgs): Promise<Row[]> {
  const rows = await backend.rpc<Row>('statement_of_account', {
    p_company_id: args.company_id,
    p_contact_id: args.contact_id,
    p_from: args.from,
    p_to: args.to,
  });
  return moneyFields(rows, STATEMENT_AMOUNTS);
}

/** The statement read from those rows: the balance carried forward, the lines, the balance it ends on. */
export function contactStatementAnswer(args: ContactStatementArgs, rows: Row[]) {
  const opening = rows.find((row) => row['row_kind'] === 'opening');
  const lines = rows.filter((row) => row['row_kind'] === 'line').map(({ row_kind: _kind, ...line }) => line);
  const openingBalance = money(opening?.['running_balance'] ?? 0);
  return {
    contact_id: args.contact_id,
    period: { from: args.from, to: args.to },
    opening_balance: openingBalance,
    closing_balance: lines.length > 0 ? lines[lines.length - 1]!['running_balance'] : openingBalance,
    lines,
    count: lines.length,
  };
}

/** What a paper held on a contact is: a buyer's certificate, or a supplier's agreement to be invoiced by the company. */
export const TAX_CERTIFICATE_KINDS = ['buyer_certificate', 'self_billing_agreement'] as const;
export type TaxCertificateKind = (typeof TAX_CERTIFICATE_KINDS)[number];

/** The columns of a certificate or an agreement of a contact, as every reader answers it. */
export const TAX_CERTIFICATE = [
  'id',
  'client_ref',
  'contact_id',
  'kind',
  'reference',
  'territory_code',
  'valid_from::text',
  'valid_to::text',
  'note',
  'created_at',
];

/** Refuses by name, below the schema that holds certificates, rather than failing on a missing table. */
async function certificatesHeld(backend: Backend, what: string): Promise<void> {
  if (await backendSupports(backend, 'buyer_certificates')) return;
  const installed = (await (backend as SocleBackend).schemaVersion()) ?? 'an older version';
  throw schemaTooOldFor('buyer_certificates', installed, what);
}

export interface RecordTaxCertificateArgs {
  company_id: string;
  /** The buyer who handed it over, or the supplier who agreed. */
  contact_id: string;
  /** What it is; a buyer's certificate when left out. */
  kind?: TaxCertificateKind | undefined;
  /** The number the certificate carries, as written on it. */
  reference: string;
  /** The territory under whose law it was given; left out, it covers every place of supply. */
  territory_code?: string | undefined;
  /** The first day it covers. */
  valid_from: string;
  /** The last day it covers, where it has one. */
  valid_to?: string | undefined;
  note?: string | undefined;
  /** Your own reference. Recording twice under one reference records once. */
  client_ref?: string | undefined;
}

/**
 * Records a certificate a buyer handed over — a resale certificate, an
 * exemption certificate, a declaration of intent — on the contact, in
 * `contact_tax_certificates`. A sale invoice under a tax whose pack says it
 * applies on such a certificate is refused at posting (`no_buyer_certificate`)
 * unless its buyer holds one valid on the document's date and, where the
 * certificate names a territory, for the place of supply. What the certificate
 * must contain is in the article the tax cites; the database holds the fact
 * that it was handed over, and the refusals are its own.
 *
 * With `kind` `self_billing_agreement`, the prior agreement by which a
 * supplier lets the company issue its invoices: the electronic invoice of a
 * purchase is refused (`self_billing_agreement_missing`) without one valid on
 * its date.
 */
export async function recordTaxCertificate(backend: Backend, args: RecordTaxCertificateArgs): Promise<unknown> {
  await certificatesHeld(backend, 'recording a certificate');
  const before = await createdBefore(backend, 'contact_tax_certificates', args.company_id, args.client_ref, TAX_CERTIFICATE);
  if (before !== undefined) return { certificate: before, replayed: true };
  const row: Row = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));
  const created = only(
    await backend.insert<Row>('contact_tax_certificates', [row], TAX_CERTIFICATE),
    'the certificate could not be recorded',
  );
  return { certificate: created };
}

export interface ListTaxCertificatesArgs {
  company_id: string;
  /** Only the certificates of this contact; every contact's when absent. */
  contact_id?: string | undefined;
}

/**
 * The certificates the buyers of a company handed over, the most recent first
 * for each contact, with the contact's name beside its id.
 */
export async function listTaxCertificates(backend: Backend, args: ListTaxCertificatesArgs): Promise<unknown> {
  await certificatesHeld(backend, 'listing the certificates');
  const where: Filter[] = [{ column: 'company_id', op: 'eq', value: args.company_id }];
  if (args.contact_id !== undefined) where.push({ column: 'contact_id', op: 'eq', value: args.contact_id });
  const found = await backend.select<Row>({
    table: 'contact_tax_certificates',
    columns: TAX_CERTIFICATE,
    where,
    order: [{ column: 'contact_id' }, { column: 'valid_from', ascending: false }],
    limit: 500,
  });
  const ids = [...new Set(found.map((row) => String(row['contact_id'])))];
  const named =
    ids.length === 0
      ? []
      : await backend.select<Row>({ table: 'contacts', columns: ['id', 'name'], where: [{ column: 'id', op: 'in', value: ids }] });
  const nameOf = new Map(named.map((contact) => [String(contact['id']), String(contact['name'])]));
  const certificates = found.map((row) => ({ ...row, contact_name: nameOf.get(String(row['contact_id'])) ?? null }));
  return { certificates, count: certificates.length };
}

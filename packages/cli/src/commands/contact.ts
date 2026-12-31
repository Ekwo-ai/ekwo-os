/**
 * `ekwo contact add`, `ekwo contact list`, `ekwo contact duplicates`,
 * `ekwo contact merge`, `ekwo contact statement` and
 * `ekwo contact territory` and `ekwo contact certificate add|list` —
 * `createContact()`, `setContactTerritory()`,
 * `searchContacts()`, `suggestDuplicateContacts()`, `mergeContacts()`,
 * `statementOfAccount()`, `recordTaxCertificate()` and `listTaxCertificates()`
 * of the core, which are the MCP server's `create_contact`,
 * `set_contact_territory`,
 * `search_contacts`, `suggest_duplicate_contacts`, `merge_contacts`,
 * `statement_of_account`, `record_tax_certificate` and `list_tax_certificates`.
 */

import {
  CONTACT_TYPES,
  TAX_CERTIFICATE_KINDS,
  statementOfAccount,
  createContact,
  listTaxCertificates,
  mergeContacts,
  recordTaxCertificate,
  resolveContact,
  searchContacts,
  setContactTerritory,
  suggestDuplicateContacts,
  type ContactType,
  type TaxCertificateKind,
  type DuplicateContactPair,
  type CreateContactArgs,
} from '@ekwo-ai/core';
import { UsageError, boolFlag, numberFlag, rejectUnknownFlags, stringFlag, type ParsedArgs } from '../args.js';
import { BOOKS_FLAGS, CREATE_FLAGS, given, openBooks, readPeriod, stdinDocument, today, type BooksDeps } from '../books.js';
import { setResult } from '../output.js';
import { dim, heading, note, pairs, step, table } from '../ui.js';

const ADD_FLAGS = [...CREATE_FLAGS, 'type', 'tax-number', 'email', 'country', 'territory', 'terms', 'aux', 'address', 'postal-code', 'city', 'account-scheme', 'account', 'bank-scheme', 'bank'] as const;
const LIST_FLAGS = [...BOOKS_FLAGS, 'query', 'type', 'tax-number', 'limit', 'balance', 'at'] as const;
const MERGE_FLAGS = [...BOOKS_FLAGS] as const;
const DUPLICATES_FLAGS = [...BOOKS_FLAGS] as const;
const STATEMENT_FLAGS = [...BOOKS_FLAGS, 'from', 'to'] as const;
const CERTIFICATE_ADD_FLAGS = [...CREATE_FLAGS, 'from', 'to', 'territory', 'kind', 'note'] as const;
const CERTIFICATE_LIST_FLAGS = [...BOOKS_FLAGS] as const;
const TERRITORY_FLAGS = [...BOOKS_FLAGS, 'clear'] as const;

const USAGE =
  'usage: ekwo contact add <name> [--type --tax-number --email --country --territory <code> --terms --account-scheme <scheme> --account <identifier> --bank-scheme <scheme> --bank <identifier> --ref] | ekwo contact list [--query --type --tax-number --balance [--at <date>]] | ekwo contact duplicates | ekwo contact merge <keep> <absorb> | ekwo contact statement <name|id> --from <date> [--to <date>] | ekwo contact territory <name|id> <code>|--clear | ekwo contact certificate add <name|id> <reference> --from <date> [--to <date> --territory <code> --kind buyer_certificate|self_billing_agreement --note --ref] | ekwo contact certificate list [<name|id>]';

const ADD_FIELDS = [
  'name', 'contact_type', 'tax_number', 'registration_number', 'identifiers', 'email', 'phone', 'country', 'territory_code',
  'payment_terms_days', 'auxiliary_code', 'address_line1', 'postal_code', 'city',
  'account_scheme', 'account_identifier', 'bank_scheme', 'bank_identifier', 'client_ref',
] as const;

function contactType(value: string | undefined): ContactType | undefined {
  if (value === undefined) return undefined;
  if (!(CONTACT_TYPES as readonly string[]).includes(value)) {
    throw new UsageError(`bad_type: --type is one of ${CONTACT_TYPES.join(', ')}, got "${value}".`);
  }
  return value as ContactType;
}

export async function contactCommand(args: ParsedArgs, deps: BooksDeps = {}): Promise<number> {
  const action = args.positional[0];
  if (action === 'add') return add(args, deps);
  if (action === 'list') return list(args, deps);
  if (action === 'duplicates') return duplicates(args, deps);
  if (action === 'merge') return merge(args, deps);
  if (action === 'statement') return statement(args, deps);
  if (action === 'territory') return territory(args, deps);
  if (action === 'certificate' && args.positional[1] === 'add') return certificateAdd(args, deps);
  if (action === 'certificate' && args.positional[1] === 'list') return certificateList(args, deps);
  throw new UsageError(USAGE);
}

async function add(args: ParsedArgs, deps: BooksDeps): Promise<number> {
  rejectUnknownFlags(args, ADD_FLAGS);
  const input = await stdinDocument(args, deps, ADD_FIELDS);
  const { backend, company } = await openBooks(args, deps);

  const fields = given({
    ...input,
    name: args.positional[1] ?? input['name'],
    contact_type: contactType(stringFlag(args, 'type')) ?? input['contact_type'],
    tax_number: stringFlag(args, 'tax-number') ?? input['tax_number'],
    email: stringFlag(args, 'email') ?? input['email'],
    country: stringFlag(args, 'country') ?? input['country'],
    // Where the party is below its country (US-CA), where the pack's taxes
    // name territories; one outside the country is the database's refusal.
    territory_code: stringFlag(args, 'territory') ?? input['territory_code'],
    payment_terms_days: numberFlag(args, 'terms') ?? input['payment_terms_days'],
    auxiliary_code: stringFlag(args, 'aux') ?? input['auxiliary_code'],
    address_line1: stringFlag(args, 'address') ?? input['address_line1'],
    postal_code: stringFlag(args, 'postal-code') ?? input['postal_code'],
    city: stringFlag(args, 'city') ?? input['city'],
    // The party's account and bank, each a scheme of bank_identifier_schemes
    // and a value; a scheme is never assumed, an IBAN included.
    account_scheme: stringFlag(args, 'account-scheme') ?? input['account_scheme'],
    account_identifier: stringFlag(args, 'account') ?? input['account_identifier'],
    bank_scheme: stringFlag(args, 'bank-scheme') ?? input['bank_scheme'],
    bank_identifier: stringFlag(args, 'bank') ?? input['bank_identifier'],
    client_ref: stringFlag(args, 'ref') ?? input['client_ref'],
  });
  for (const [scheme, value, flag] of [
    ['account_scheme', 'account_identifier', 'account'],
    ['bank_scheme', 'bank_identifier', 'bank'],
  ] as const) {
    if ((fields[scheme] === undefined) !== (fields[value] === undefined)) {
      throw new UsageError(`missing_argument: --${flag}-scheme and --${flag} go together: a ${flag} identifier is read in the scheme named beside it.`);
    }
  }
  if (typeof fields.name !== 'string' || fields.name.length === 0) {
    throw new UsageError('missing_argument: the name of the contact. `ekwo contact add "<name>"`, or `name` under --stdin.');
  }

  const result = (await createContact(backend, { ...fields, company_id: company.id } as CreateContactArgs)) as {
    contact: Record<string, unknown>;
    replayed?: boolean;
  };
  setResult(result);

  heading('Contact');
  const contact = result.contact;
  if (result.replayed === true) note(dim(`already created under the reference ${String(contact['client_ref'])}; nothing was written`));
  step(`${String(contact['name'])} ${dim(String(contact['id']))}, in ${company.name}`);
  return 0;
}

async function territory(args: ParsedArgs, deps: BooksDeps): Promise<number> {
  rejectUnknownFlags(args, TERRITORY_FLAGS);
  const wanted = args.positional[1];
  const code = args.positional[2];
  const clear = boolFlag(args, 'clear');
  if (wanted === undefined || (code === undefined) === !clear) {
    throw new UsageError(
      'missing_argument: the contact and where it is, or --clear. `ekwo contact territory "<name|id>" <code>` (ISO 3166-2 with the country prefix, US-NY), or `--clear` to take it back.',
    );
  }
  const { backend, company } = await openBooks(args, deps);
  const contact = await resolveContact(backend, company.id, wanted);
  const result = (await setContactTerritory(backend, {
    company_id: company.id,
    contact_id: contact.id,
    territory_code: clear ? null : (code as string),
  })) as { contact: Record<string, unknown> };
  setResult(result);

  heading(`Territory of ${String(result.contact['name'])}`);
  const c = result.contact;
  pairs([
    ['country', c['country'] === null ? dim('none') : String(c['country'])],
    ['territory', c['territory_code'] === null ? dim('the country is the answer') : String(c['territory_code'])],
  ]);
  return 0;
}

async function list(args: ParsedArgs, deps: BooksDeps): Promise<number> {
  rejectUnknownFlags(args, LIST_FLAGS);
  const { backend, company } = await openBooks(args, deps);
  const result = (await searchContacts(backend, given({
    company_id: company.id,
    query: stringFlag(args, 'query'),
    contact_type: contactType(stringFlag(args, 'type')),
    tax_number: stringFlag(args, 'tax-number'),
    limit: numberFlag(args, 'limit'),
    // The balance is asked for, never read on the way: a list of names stays one read.
    with_balance: boolFlag(args, 'balance') || undefined,
    balance_at: stringFlag(args, 'at') ?? (boolFlag(args, 'balance') ? today() : undefined),
  }))) as { contacts: Record<string, unknown>[]; count: number; balance_at?: string; balance_note?: string };
  setResult(result);

  const withBalance = result.balance_at !== undefined && result.balance_note === undefined;
  heading(withBalance ? `Contacts of ${company.name}, balance at ${result.balance_at}` : `Contacts of ${company.name}`);
  if (result.contacts.length === 0) note(dim('None.'));
  else {
    const figure = (value: unknown): string => (value === null || value === undefined ? dim('—') : String(value));
    table(
      [
        { title: 'name' }, { title: 'type' }, { title: 'tax number' },
        ...(withBalance ? [{ title: 'balance', align: 'right' as const }, { title: 'open', align: 'right' as const }] : []),
        { title: 'id' },
      ],
      result.contacts.map((c) => [
        String(c['name']), String(c['contact_type']), String(c['tax_number'] ?? ''),
        ...(withBalance ? [figure(c['balance']), figure(c['open_items'])] : []),
        dim(String(c['id'])),
      ]),
    );
    if (withBalance) {
      note(dim('Debit minus credit of the receivable and payable accounts: positive when the contact owes the company. ekwo contact statement gives the lines.'));
    }
  }
  if (result.balance_note !== undefined) note(dim(result.balance_note));
  return 0;
}

async function duplicates(args: ParsedArgs, deps: BooksDeps): Promise<number> {
  rejectUnknownFlags(args, DUPLICATES_FLAGS);
  const { backend, company } = await openBooks(args, deps);
  const result = (await suggestDuplicateContacts(backend, { company_id: company.id })) as {
    pairs: DuplicateContactPair[];
    count: number;
    note: string;
  };
  setResult(result);

  heading(`Contacts that are probably one party, in ${company.name}`);
  if (result.pairs.length === 0) note(dim('None.'));
  else {
    table(
      [{ title: 'keep' }, { title: 'absorb' }, { title: 'score', align: 'right' }, { title: 'evidence' }, { title: 'name proposed' }],
      result.pairs.map((p) => [
        p.keep_name,
        p.absorb_name,
        String(p.score),
        p.evidence.join(', '),
        p.proposed_name === p.keep_name ? '' : p.proposed_name,
      ]),
    );
    note(
      dim(
        'The rows of one kept contact are one party. ekwo contact merge <keep> <absorb> joins a pair; --json gives the ids and the evidence in sentences.',
      ),
    );
  }
  return 0;
}

async function merge(args: ParsedArgs, deps: BooksDeps): Promise<number> {
  rejectUnknownFlags(args, MERGE_FLAGS);
  const [wantedKeep, wantedAbsorb] = [args.positional[1], args.positional[2]];
  if (wantedKeep === undefined || wantedAbsorb === undefined) {
    throw new UsageError(`missing_argument: the contact to keep and the contact to absorb, by name or id. ${USAGE}`);
  }
  const { backend, company } = await openBooks(args, deps);
  const keep = await resolveContact(backend, company.id, wantedKeep);
  const absorb = await resolveContact(backend, company.id, wantedAbsorb);

  const result = (await mergeContacts(backend, { keep_contact_id: keep.id, absorb_contact_id: absorb.id })) as {
    merge: { moved: Record<string, number>; filled: string[] };
    kept: Record<string, unknown> | null;
    absorbed: Record<string, unknown> | null;
    note: string;
  };
  setResult(result);

  heading(`Contacts merged, in ${company.name}`);
  pairs([
    ['kept', `${String(result.kept?.['name'] ?? keep.name)}  ${dim(keep.id)}`],
    ['absorbed', `${String(result.absorbed?.['name'] ?? absorb.name)}  ${dim(absorb.id)}`],
  ]);
  const moved = Object.entries(result.merge.moved);
  if (moved.length === 0) note(dim('Nothing named the absorbed contact.'));
  else table([{ title: 'moved' }, { title: 'rows' }], moved.map(([what, count]) => [what, String(count)]));
  if (result.merge.filled.length > 0) note(dim(`filled from the absorbed contact: ${result.merge.filled.join(', ')}`));
  note(dim(result.note));
  return 0;
}

async function statement(args: ParsedArgs, deps: BooksDeps): Promise<number> {
  rejectUnknownFlags(args, STATEMENT_FLAGS);
  const wanted = args.positional[1];
  if (wanted === undefined || wanted.length === 0) {
    throw new UsageError('missing_argument: the contact. `ekwo contact statement "<name|id>" [--from <date>] [--to <date>]`.');
  }
  const { backend, company } = await openBooks(args, deps);
  const { from, to, said } = await readPeriod(args, backend, company.id);
  const contact = await resolveContact(backend, company.id, wanted);

  const result = (await statementOfAccount(backend, { company_id: company.id, contact_id: contact.id, from, to })) as {
    opening_balance: string;
    closing_balance: string;
    lines: Record<string, unknown>[];
    count: number;
  };
  setResult(result);

  heading(`Statement of ${contact.name}, ${from} to ${to}`);
  if (said !== undefined) note(dim(said));
  pairs([['carried forward', result.opening_balance]]);
  if (result.lines.length === 0) note(dim('No posted line in the period.'));
  else {
    const cell = (value: unknown): string => (value === null || value === undefined ? '' : String(value));
    table(
      [
        { title: 'date' }, { title: 'entry' }, { title: 'document' }, { title: 'account' },
        { title: 'debit', align: 'right' }, { title: 'credit', align: 'right' }, { title: 'balance', align: 'right' },
        { title: 'matched' },
      ],
      result.lines.map((l) => [
        cell(l['entry_date']), cell(l['entry_number']), cell(l['document_number']), cell(l['account_code']),
        cell(l['debit']), cell(l['credit']), cell(l['running_balance']),
        l['matching_state'] === 'matched' ? dim('matched') : cell(l['matching_state']),
      ]),
    );
  }
  pairs([['balance', result.closing_balance]]);
  note(dim('Debit minus credit, in the currency of the company: positive is what the contact owes.'));
  return 0;
}

async function certificateAdd(args: ParsedArgs, deps: BooksDeps): Promise<number> {
  rejectUnknownFlags(args, CERTIFICATE_ADD_FLAGS);
  const [wanted, reference] = [args.positional[2], args.positional[3]];
  if (wanted === undefined || reference === undefined) {
    throw new UsageError(
      'missing_argument: the contact and the number the certificate carries. `ekwo contact certificate add "<name|id>" <reference> --from <date>`.',
    );
  }
  const from = stringFlag(args, 'from');
  if (from === undefined) {
    throw new UsageError('missing_argument: --from, the first day the certificate covers.');
  }
  const kind = stringFlag(args, 'kind');
  if (kind !== undefined && !(TAX_CERTIFICATE_KINDS as readonly string[]).includes(kind)) {
    throw new UsageError(`bad_kind: --kind is one of ${TAX_CERTIFICATE_KINDS.join(', ')}, got "${kind}".`);
  }
  const { backend, company } = await openBooks(args, deps);
  const contact = await resolveContact(backend, company.id, wanted);
  const result = (await recordTaxCertificate(
    backend,
    given({
      company_id: company.id,
      contact_id: contact.id,
      kind: kind as TaxCertificateKind | undefined,
      reference,
      valid_from: from,
      valid_to: stringFlag(args, 'to'),
      territory_code: stringFlag(args, 'territory'),
      note: stringFlag(args, 'note'),
      client_ref: stringFlag(args, 'ref'),
    }),
  )) as { certificate: Record<string, unknown>; replayed?: boolean };
  setResult(result);

  const c = result.certificate;
  const agreement = c['kind'] === 'self_billing_agreement';
  heading(`${agreement ? 'Self-billing agreement' : 'Certificate'} of ${contact.name}`);
  if (result.replayed === true) note(dim(`already recorded under the reference ${String(c['client_ref'])}; nothing was written`));
  pairs([
    ['reference', String(c['reference'])],
    ...(agreement
      ? []
      : [['territory', c['territory_code'] === null ? dim('every place of supply') : String(c['territory_code'])] as [string, string]]),
    ['covers', `${String(c['valid_from'])} to ${c['valid_to'] === null ? 'no end' : String(c['valid_to'])}`],
  ]);
  return 0;
}

async function certificateList(args: ParsedArgs, deps: BooksDeps): Promise<number> {
  rejectUnknownFlags(args, CERTIFICATE_LIST_FLAGS);
  const wanted = args.positional[2];
  const { backend, company } = await openBooks(args, deps);
  const contact = wanted === undefined ? undefined : await resolveContact(backend, company.id, wanted);
  const result = (await listTaxCertificates(
    backend,
    given({ company_id: company.id, contact_id: contact?.id }),
  )) as { certificates: Record<string, unknown>[]; count: number };
  setResult(result);

  heading(contact === undefined ? `Certificates held, in ${company.name}` : `Certificates of ${contact.name}`);
  if (result.certificates.length === 0) note(dim('None.'));
  else {
    const cell = (value: unknown): string => (value === null || value === undefined ? '' : String(value));
    table(
      [{ title: 'contact' }, { title: 'kind' }, { title: 'reference' }, { title: 'territory' }, { title: 'from' }, { title: 'to' }],
      result.certificates.map((c) => [
        cell(c['contact_name']), cell(c['kind']), cell(c['reference']), cell(c['territory_code']), cell(c['valid_from']), cell(c['valid_to']),
      ]),
    );
  }
  return 0;
}

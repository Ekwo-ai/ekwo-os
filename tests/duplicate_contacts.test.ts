import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDatabase, one, rows } from './helpers/db.js';
import { newCompany, newDocument, type Fixture } from './helpers/factory.js';
import { newMember, plainSale } from './helpers/integrity.js';

// Decision 0075: the contacts of a company that are probably one party are
// proposed, with which one to keep, the score and the evidence. Nothing is
// written; merge_contacts() is the act.

let db: PGlite;
let fx: Fixture;
let other: Fixture;
let accountant: string;
let stranger: string;
let sale: { taxCode: string; accountCode: string };

interface Pair {
  keep_id: string;
  absorb_id: string;
  score: string;
  evidence: string;
  because: string;
  proposed_name: string;
}

interface ContactOptions {
  vat?: string;
  registration?: string;
  iban?: string;
  active?: boolean;
  companyId?: string;
  email?: string;
  phone?: string;
}

async function contact(name: string, options: ContactOptions = {}): Promise<string> {
  return (
    await one<{ id: string }>(
      db,
      `insert into contacts (company_id, name, tax_number, registration_number, iban, active, email, phone)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [
        options.companyId ?? fx.companyId,
        name,
        options.vat ?? null,
        options.registration ?? null,
        options.iban ?? null,
        options.active ?? true,
        options.email ?? null,
        options.phone ?? null,
      ],
    )
  ).id;
}

async function suggestions(companyId = fx.companyId, who = accountant): Promise<Pair[]> {
  return asUser(db, who, () => rows<Pair>(db, `select * from suggest_duplicate_contacts($1)`, [companyId]));
}

/** The pair that joins `a` and `b`, whichever is kept, or undefined. */
async function pairOf(a: string, b: string, companyId = fx.companyId): Promise<Pair | undefined> {
  return (await suggestions(companyId)).find(
    (p) => (p.keep_id === a && p.absorb_id === b) || (p.keep_id === b && p.absorb_id === a),
  );
}

/** Every row that names one of `ids`. */
async function pairsNaming(...ids: string[]): Promise<Pair[]> {
  return (await suggestions()).filter((p) => ids.includes(p.keep_id) || ids.includes(p.absorb_id));
}

/** `ids` proposed as one group: the rows of one kept contact among them, naming all the others. */
async function groupOf(...ids: string[]): Promise<{ keep: string; rows: Pair[] }> {
  const rows = await pairsNaming(...ids);
  const kept = new Set(rows.map((p) => p.keep_id));
  expect(kept.size, 'one contact kept').toBe(1);
  const keep = [...kept][0] ?? '';
  expect(ids).toContain(keep);
  expect([keep, ...rows.map((p) => p.absorb_id)].sort()).toEqual([...ids].sort());
  return { keep, rows };
}

/** Makes a contact older than the others, so that which one is kept is not a toss-up on the same millisecond. */
async function older(id: string, days: number): Promise<void> {
  await db.query(`update contacts set created_at = now() - make_interval(days => $2) where id = $1`, [id, days]);
}

beforeAll(async () => {
  db = await freshDatabase();
  fx = await newCompany(db);
  other = await newCompany(db, { name: 'Another Company' });
  accountant = await newMember(db, fx.companyId, 'accountant');
  stranger = await newMember(db, other.companyId, 'accountant');
  sale = await plainSale(db, fx.companyId);
}, 300_000);

afterAll(async () => {
  await db?.close();
});

// ---------------------------------------------------------------------------
// Each piece of evidence
// ---------------------------------------------------------------------------

describe('suggest_duplicate_contacts() proposes a pair', () => {
  it('on the same VAT number, written two ways', async () => {
    const a = await contact('Alderbrook Widgets', { vat: 'TEST-VAT-0001' });
    const b = await contact('Zenthor Trading', { vat: 'test vat 0001' });
    expect(await pairOf(a, b)).toMatchObject({ score: '1.000', evidence: 'vat_number' });
    expect((await pairOf(a, b))?.because).toMatch(/carry the VAT number TESTVAT0001/);
  });

  it('on the same registration number', async () => {
    const a = await contact('Ostrava Instruments', { registration: 'REG 77.12.34' });
    const b = await contact('Pellucid Optics', { registration: 'reg-771234' });
    expect(await pairOf(a, b)).toMatchObject({ score: '1.000', evidence: 'registration_number' });
  });

  it('on the same bank account, on the contact or in a learned motif', async () => {
    const a = await contact('Quintessa Tools', { iban: 'XX00 1111 2222 3333' });
    const b = await contact('Rhombic Supplies', { iban: 'xx0011112222 3333' });
    expect(await pairOf(a, b)).toMatchObject({ score: '1.000', evidence: 'account' });

    const c = await contact('Sorrelwick Freight');
    await db.query(
      `insert into contact_patterns (company_id, contact_id, kind, value, source)
       values ($1, $2, 'counterparty_account', 'XX00 1111 2222 3333', 'learned')`,
      [fx.companyId, c],
    );
    // Three contacts on one account are one group: two rows into one kept contact.
    const { rows } = await groupOf(a, b, c);
    for (const row of rows) expect(row).toMatchObject({ score: '1.000', evidence: 'account' });
  });

  it('on the same significant words of the name, in any order, scored as a name is scored', async () => {
    const a = await contact('Marlowe Janessa');
    const b = await contact('JANESSA, Marlowe');
    expect(await pairOf(a, b)).toMatchObject({ score: '0.900', evidence: 'name' });
    expect((await pairOf(a, b))?.because).toMatch(/carry the same words: janessa, marlowe/);

    const c = await contact('Thistlecombe Bakery');
    const d = await contact('thistlecombe bakery ');
    expect(await pairOf(c, d)).toMatchObject({ score: '0.950', evidence: 'name' });

    // The score is the one contact_candidates() gives a name, from one function.
    const scored = await one<{ score: string }>(
      db,
      `select name_agreement(a.name, significant_words(a.name, 4), b.name, significant_words(b.name, 4)) as score
         from contacts a, contacts b where a.id = $1 and b.id = $2`,
      [a, b],
    );
    expect(scored.score).toBe('0.900');
  });

  it('when every word of one name is in the other, and doubts it when the words reach several', async () => {
    // `holdings` is carried by three contacts: what the longer name adds is
    // common, and weighs less than the word the two share.
    const short = await contact('Quillfeather');
    const long = await contact('Quillfeather Holdings');
    await contact('Ashgrove Holdings');
    await contact('Bellmoor Holdings');
    expect(await pairOf(short, long)).toMatchObject({ score: '0.900', evidence: 'name' });
    expect((await pairOf(short, long))?.because).toMatch(/every word of Quillfeather is in Quillfeather Holdings/);

    // What the longer names add is below the minimum length: a legal form.
    const crowded = await contact('Brindlewood');
    const limited = await contact('Brindlewood Ltd');
    const anonyme = await contact('Brindlewood SA');
    await older(crowded, 1);
    const { keep, rows } = await groupOf(crowded, limited, anonyme);
    expect(keep).toBe(crowded);
    for (const row of rows) expect(row).toMatchObject({ score: '0.600', evidence: 'name' });
    expect(rows.map((row) => row.because).join(' ')).toMatch(/in the names of 2 contacts/);
    // Two names that merely share a word are two parties: no row joins them
    // directly, only the name they are both in.
    expect(rows.every((row) => row.keep_id === crowded)).toBe(true);
  });

  it('never when the longer name adds a word as rare as the one they share', async () => {
    const short = await contact('Wrenfield');
    const long = await contact('Wrenfield Orchards');
    expect(await pairOf(short, long)).toBeUndefined();
  });

  it('never on a shared word alone, however common', async () => {
    const ids = [];
    for (const word of ['Copperfield', 'Dunmore', 'Everleigh', 'Foxhollow']) ids.push(await contact(`${word} Partnership`));
    expect(await pairsNaming(...ids)).toEqual([]);
  });

  it('says every kind of evidence, strongest first, once each', async () => {
    const a = await contact('Glimmerstone Labs', { vat: 'TEST-VAT-0099', iban: 'XX99 0000' });
    const b = await contact('Labs Glimmerstone', { vat: 'TESTVAT0099', iban: 'XX990000' });
    const pair = await pairOf(a, b);
    expect(pair).toMatchObject({ score: '1.000', evidence: 'vat_number,account,name' });
    expect(pair?.because.split('; ')).toHaveLength(3);
  });

  it('answers the strongest pairs first', async () => {
    const all = await suggestions();
    const scores = all.map((p) => Number(p.score));
    expect(scores).toEqual([...scores].sort((x, y) => y - x));
    expect(all.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// The private persons of a utility
// ---------------------------------------------------------------------------

describe('among private persons, whose given and family names repeat', () => {
  // The customers of a utility: given names and family names carried by
  // several contacts each, as they are in a base of thousands of persons.
  // Every name is invented.
  let persons: string;
  let reader: string;
  const person = (name: string, options: ContactOptions = {}) => contact(name, { ...options, companyId: persons });
  const pairIn = async (a: string, b: string) =>
    (await suggestions(persons, reader)).find(
      (p) => (p.keep_id === a && p.absorb_id === b) || (p.keep_id === b && p.absorb_id === a),
    );

  beforeAll(async () => {
    persons = (await newCompany(db, { name: 'A Utility' })).companyId;
    reader = await newMember(db, persons, 'accountant');
    for (const name of [
      'Tom Ashwhistle', 'Tom Belvarre', 'Tom Corlinde', 'Tom Durmaine',
      'Chris Elmswode', 'Chris Farquell', 'Chris Gostaline', 'Chris Hendlemar',
      'Marcus Ilverdon', 'Marcus Jorrisend', 'Marcus Kelthrope', 'Marcus Lunswade',
      'Pieter Morvenhal', 'Pieter Nusterwick', 'Pieter Oldrabeck', 'Pieter Pellinvar',
    ]) {
      await person(name);
    }
  });

  it('does not propose two given names before one family name, and nothing else', async () => {
    // Before this rule: 0.900, every significant word of "Tom Quellbrook" being in the other.
    const tom = await person('Tom Quellbrook');
    const chris = await person('Chris Quellbrook');
    expect(await pairIn(tom, chris)).toBeUndefined();
    // Before this rule: 0.775, half the words of each.
    const marcus = await person('Marcus Raventhorpe');
    const pieter = await person('Pieter Raventhorpe');
    expect(await pairIn(marcus, pieter)).toBeUndefined();

    // The names still agree: something else that proposes the pair carries their sentence.
    const sam = await person('Tom Strendleby', { vat: 'TEST-VAT-1101' });
    const kit = await person('Chris Strendleby', { vat: 'TEST-VAT-1101' });
    expect(await pairIn(sam, kit)).toMatchObject({ score: '1.000', evidence: 'vat_number,name' });
  });

  it('proposes the same full name', async () => {
    const a = await person('Tom Wexborough');
    const b = await person('tom wexborough ');
    expect(await pairIn(a, b)).toMatchObject({ score: '0.950', evidence: 'name' });
  });

  it('proposes the same e-mail address beside the same words in another order', async () => {
    const a = await person('Dimitri Ravensholt', { email: ' D.Ravensholt@Example.test' });
    const b = await person('Ravensholt, Dimitri', { email: 'd.ravensholt@example.test ' });
    const pair = await pairIn(a, b);
    expect(pair).toMatchObject({ score: '0.900', evidence: 'email,name' });
    expect(pair?.because).toMatch(/carry the e-mail address d\.ravensholt@example\.test, and the same words/);
  });

  it('proposes the same address or phone beside a name that is all in the other, which a name alone does not', async () => {
    // The family name alone, and with a given name as rare as it: alone, the name is no pair.
    const a = await person('Lasthope');
    const b = await person('Corvinia Lasthope');
    expect(await pairIn(a, b)).toBeUndefined();
    await db.query(`update contacts set email = $2 where id = $1`, [a, 'lasthope@example.test']);
    await db.query(`update contacts set email = $2 where id = $1`, [b, 'LASTHOPE@example.test']);
    expect(await pairIn(a, b)).toMatchObject({ score: '0.900', evidence: 'email' });
    expect((await pairIn(a, b))?.because).toMatch(/every word of Lasthope is in Corvinia Lasthope/);
    await db.query(`update contacts set email = null where id = any ($1::uuid[])`, [[a, b]]);
    await db.query(`update contacts set phone = $2 where id = $1`, [a, '0472 10 20 30']);
    await db.query(`update contacts set phone = $2 where id = $1`, [b, '+99 472 10 20 30']);
    expect(await pairIn(a, b)).toMatchObject({ score: '0.900', evidence: 'phone' });
  });

  it('does not propose two persons who share an address or a phone', async () => {
    // A couple: one address, one phone, two names.
    const a = await person('Nicole Brauwerts', { email: 'home@example.test', phone: '0471 11 22 33' });
    const b = await person('Dirk Coelmanns', { email: 'home@example.test', phone: '0471 11 22 33' });
    expect(await pairIn(a, b)).toBeUndefined();
    // And one that shares a family name too: each name carries a word the other lacks.
    const c = await person('Marcus Yselbrandt', { email: 'yselbrandt@example.test' });
    const d = await person('Pieter Yselbrandt', { email: 'yselbrandt@example.test' });
    expect(await pairIn(c, d)).toBeUndefined();
  });

  it('proposes the same phone written two ways beside the same name, whatever the country writes', async () => {
    const a = await person('Eline Vosmaer', { phone: '+99 471 23 45 67' });
    const b = await person('ELINE VOSMAER', { phone: '0471/23.45.67' });
    const pair = await pairIn(a, b);
    expect(pair).toMatchObject({ score: '0.950', evidence: 'phone,name' });
    // The two writings, in the order of the pair.
    expect(pair?.because).toMatch(/carry one phone number, written (\+99 471 23 45 67|0471\/23\.45\.67) and (\+99 471 23 45 67|0471\/23\.45\.67), and the same name/);
    expect(pair?.because).toContain('+99 471 23 45 67');
    expect(pair?.because).toContain('0471/23.45.67');

    // An international prefix of zeros, and a zero kept after the country code.
    const c = await person('Ottilie Brannagh', { phone: '00 99 06 1234 5678' });
    const d = await person('Brannagh Ottilie', { phone: '06-1234-5678' });
    expect(await pairIn(c, d)).toMatchObject({ evidence: 'phone,name' });

    // Two different numbers are no evidence.
    const e = await person('Haltmoor', { phone: '0471 99 88 77' });
    const f = await person('Quirina Haltmoor', { phone: '0471 99 88 76' });
    expect(await pairIn(e, f)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// The names of real books
// ---------------------------------------------------------------------------

describe('a pair by name, on the names of books of about two hundred contacts', () => {
  // The pairs the first rule proposed at 0.900 or 0.600 on real books, the
  // name of the company that kept them replaced: one word in common — a
  // trade, a place, a legal form — and a mark only one of the two carries.
  const twoParties: [string, string][] = [
    ['LG SERVICES', 'ASBL UCM SERVICES'],
    ['P & V Verzekeringen', 'KBC Verzekeringen'],
    ['T-Il Sprl', 'Brayfield SPRL'],
    ['CE Greenbizz', 'Brussels Greenbizz'],
    ['ATELIER GROOT EILAND VZW', "L'Atelier CR"],
    ['Parking', 'Parking Cathédrale SA'],
    ['DKV Belgium', 'APPLE RETAIL BELGIUM BV'],
  ];
  // The pairs that are one party: the shorter name whole in the longer, which
  // adds a legal form or a word that weighs less than the ones they share.
  // Au Savoy and Savoy SRL are joined through the name that carries both.
  const oneParty: [string, string][] = [
    ['Anthropic', 'Anthropic, PBC'],
    ['Supabase Pte Ltd', 'Supabase'],
    ['ISABEL NV', 'Isabel'],
    ['Au Savoy', 'Au Savoy (Savoy SRL)'],
    ['Au Savoy (Savoy SRL)', 'Savoy SRL'],
    ['Garage Annez', 'Garage Annez et fils'],
  ];
  // Doubtful, and left out: `ai` and `inc` are carried by one of the two only.
  const doubtful = ['Read Meeting Manager', 'Read AI, Inc.'];

  let books: string;
  let reader: string;
  const ids = new Map<string, string>();

  beforeAll(async () => {
    books = (await newCompany(db, { name: 'Two Hundred Contacts' })).companyId;
    reader = await newMember(db, books, 'accountant');
    for (const name of new Set([...twoParties.flat(), ...oneParty.flat(), ...doubtful])) {
      ids.set(name, await contact(name, { companyId: books }));
    }
  });

  const named = (pairs: Pair[], a: string, b: string) =>
    pairs.find((p) => [p.keep_id, p.absorb_id].sort().join() === [ids.get(a), ids.get(b)].sort().join());
  /** The kept contact of the group `name` is in, or undefined. */
  const keptFor = (pairs: Pair[], name: string) =>
    pairs.find((p) => p.keep_id === ids.get(name) || p.absorb_id === ids.get(name))?.keep_id;

  it('proposes none of the pairs a shared generic word made', async () => {
    const pairs = await suggestions(books, reader);
    for (const [a, b] of twoParties) expect(named(pairs, a, b), `${a} and ${b}`).toBeUndefined();
  });

  it('proposes every pair that is one party, by name, in one group each, and nothing else', async () => {
    const pairs = await suggestions(books, reader);
    for (const [a, b] of oneParty) {
      expect(keptFor(pairs, a), `${a} and ${b}`).toBeDefined();
      expect(keptFor(pairs, a), `${a} and ${b}`).toBe(keptFor(pairs, b));
    }
    for (const p of pairs) expect(p).toMatchObject({ score: '0.900', evidence: 'name' });
    // Six pairs join eleven names into five groups: one row per contact absorbed.
    expect(pairs).toHaveLength(6);
    // Three contacts in the Savoy group, every other group of two.
    expect(new Set(pairs.map((p) => p.keep_id)).size).toBe(5);
  });

  it('proposes the simplest name of each group', async () => {
    const pairs = await suggestions(books, reader);
    const proposed = (name: string) => pairs.find((p) => p.keep_id === keptFor(pairs, name))?.proposed_name;
    expect(proposed('Anthropic, PBC')).toBe('Anthropic');
    expect(proposed('Supabase Pte Ltd')).toBe('Supabase');
    expect(proposed('ISABEL NV')).toBe('Isabel');
    expect(proposed('Savoy SRL')).toBe('Au Savoy');
    expect(proposed('Garage Annez et fils')).toBe('Garage Annez');
  });
});

// ---------------------------------------------------------------------------
// Which one to keep
// ---------------------------------------------------------------------------

describe('the contact to keep', () => {
  it('is the one more ledger lines and documents name', async () => {
    const quiet = await contact('Harrowgate Mills');
    const busy = await contact('Mills Harrowgate');
    // The busy one is the newer: what the books name it by weighs first.
    await db.query(`update contacts set created_at = now() - interval '1 day' where id = $1`, [quiet]);
    await newDocument(db, fx.companyId, {
      docType: 'sale_invoice',
      contactId: busy,
      lines: [{ unitPrice: 40, taxCode: sale.taxCode, accountCode: sale.accountCode }],
    });
    expect(await pairOf(quiet, busy)).toMatchObject({ keep_id: busy, absorb_id: quiet });
  });

  it('is the older when the books name both alike', async () => {
    const newer = await contact('Inglenook Ceramics');
    const older = await contact('Ceramics Inglenook');
    await db.query(`update contacts set created_at = now() - interval '2 days' where id = $1`, [older]);
    expect(await pairOf(newer, older)).toMatchObject({ keep_id: older, absorb_id: newer });
  });
});

// ---------------------------------------------------------------------------
// What is never proposed
// ---------------------------------------------------------------------------

describe('what is never proposed', () => {
  it('an inactive contact', async () => {
    const a = await contact('Juniperhall Events');
    const b = await contact('Events Juniperhall', { active: false });
    expect(await pairsNaming(a, b)).toEqual([]);
  });

  it('two contacts with different VAT or registration numbers, which merge_contacts() would refuse', async () => {
    const a = await contact('Kestrelmoor Logistics', { vat: 'TEST-VAT-0201' });
    const b = await contact('Kestrelmoor Logistics', { vat: 'TEST-VAT-0202' });
    const c = await contact('Larkspur Interiors', { registration: 'R-1' });
    const d = await contact('Interiors Larkspur', { registration: 'R-2' });
    expect(await pairsNaming(a, b, c, d)).toEqual([]);
  });

  it('a contact and its own parent', async () => {
    const parent = await contact('Mirabelle Optics');
    const branch = await contact('Mirabelle Optics');
    await db.query(`update contacts set parent_id = $1 where id = $2`, [parent, branch]);
    expect(await pairsNaming(parent, branch)).toEqual([]);
  });

  it('a pair across two companies, and a company the caller is not in', async () => {
    const mine = await contact('Nettlebank Studio', { vat: 'TEST-VAT-0301' });
    const theirs = await contact('Nettlebank Studio', { vat: 'TEST-VAT-0301', companyId: other.companyId });
    const theirTwin = await contact('Studio Nettlebank', { companyId: other.companyId });
    expect(await pairsNaming(mine, theirs)).toEqual([]);

    // The other company sees its own pair, and nothing of this one.
    const theirPairs = await suggestions(other.companyId, stranger);
    expect(theirPairs.map((p) => [p.keep_id, p.absorb_id].sort())).toEqual([[theirs, theirTwin].sort()]);
    expect(await suggestions(fx.companyId, stranger)).toEqual([]);
    expect(await asUser(db, accountant, () => rows(db, `select * from suggest_duplicate_contacts($1)`, [other.companyId]))).toEqual([]);
  });

  it('a pair once it is merged, while the kept contact still pairs with a third', async () => {
    const a = await contact('Oakhurst Joinery');
    const b = await contact('Joinery Oakhurst');
    const c = await contact('Oakhurst Joinery Ltd', { vat: 'TEST-VAT-0401' });
    // The group keeps its oldest contact, and three created in one
    // millisecond fall back to the order of their ids: when that keeps `c`,
    // `a` and `b` are two rows of it and no pair of each other. One of the
    // pair is the oldest.
    await older(a, 1);
    expect(await pairOf(a, b)).toBeDefined();
    const pair = await pairOf(a, b);
    await asUser(db, accountant, () => db.query(`select merge_contacts($1, $2)`, [pair?.keep_id, pair?.absorb_id]));

    expect(await pairOf(a, b)).toBeUndefined();
    expect(await pairsNaming(pair?.absorb_id ?? '')).toEqual([]);
    expect(await pairOf(pair?.keep_id ?? '', c)).toMatchObject({ evidence: 'name' });
  });
});

// ---------------------------------------------------------------------------
// The contacts of one party, together
// ---------------------------------------------------------------------------

describe('the contacts a chain of pairs joins are proposed together', () => {
  it('as the rows of one kept contact, each with its strongest pair and one name proposed', async () => {
    // Outside the group, a contact carries the legal form: `srl` says nothing
    // about which party a name is.
    await contact('Boulangerie Pellerin SRL');
    const legal = await contact('Savoy SRL', { vat: 'TEST-VAT-0501' });
    const simple = await contact('Au Savoy', { vat: 'TEST-VAT-0501' });
    const both = await contact('Au Savoy (Savoy SRL)');
    await older(legal, 1);

    const rows = await pairsNaming(legal, simple, both);
    expect(rows.map((p) => [p.keep_id, p.absorb_id, p.evidence, p.proposed_name])).toEqual([
      [legal, simple, 'vat_number,name', 'Au Savoy'],
      [legal, both, 'name', 'Au Savoy'],
    ]);
    // Three contacts, two rows: a screen shows one line.
    expect(rows).toHaveLength(2);
  });

  it('keeps the contact of the whole group the books name most', async () => {
    const a = await contact('Pemberton Wax');
    const b = await contact('Wax Pemberton');
    const c = await contact('Pemberton Wax Ltd');
    await newDocument(db, fx.companyId, {
      docType: 'sale_invoice',
      contactId: c,
      lines: [{ unitPrice: 40, taxCode: sale.taxCode, accountCode: sale.accountCode }],
    });
    const rows = await pairsNaming(a, b, c);
    expect(rows.map((p) => p.keep_id)).toEqual([c, c]);
    expect(rows.map((p) => p.absorb_id).sort()).toEqual([a, b].sort());
  });

  it('proposes the simplest name of a pair too, and the kept one when none is simpler', async () => {
    await contact('Harbourside Marine NV');
    const full = await contact('ISABEL NV');
    const short = await contact('Isabel');
    await older(full, 1);
    expect(await pairOf(full, short)).toMatchObject({ keep_id: full, proposed_name: 'Isabel' });

    const kept = await contact('Rowan Vale');
    const other = await contact('Vale Rowan');
    await older(kept, 1);
    expect(await pairOf(kept, other)).toMatchObject({ keep_id: kept, proposed_name: 'Rowan Vale' });
  });

  it('leaves out a contact joined through a third that merge_contacts() would refuse', async () => {
    const a = await contact('Thornbury Glass', { vat: 'TEST-VAT-0601' });
    const b = await contact('Glass Thornbury');
    const c = await contact('Thornbury Glass Ltd', { vat: 'TEST-VAT-0602' });
    await older(a, 1);
    expect(await pairOf(a, b)).toMatchObject({ keep_id: a, absorb_id: b });
    expect(await pairsNaming(c)).toEqual([]);
  });

  it('ends on a ring of pairs', async () => {
    const names = ['Ashcombe Tiles', 'Tiles Ashcombe', 'Ashcombe Tiles Ltd', 'Ashcombe Tiles SA', 'Ashcombe Tiles BV'];
    const ids = [];
    for (const name of names) ids.push(await contact(name));
    const rows = await pairsNaming(...ids);
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((p) => p.keep_id)).size).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Bounded
// ---------------------------------------------------------------------------

describe('the contacts of a kind', () => {
  it('are proposed among themselves when their types are named, and every contact is read when none is', async () => {
    const customer = await contact('Vellacott Pumps', { vat: 'TEST-VAT-0910' });
    const supplier = await contact('Vellacott Pumps Works', { vat: 'TEST-VAT-0910' });
    const relation = await contact('Oberwald Kestrel', { vat: 'TEST-VAT-0911' });
    const twin = await contact('Kestrel Oberwald', { vat: 'TEST-VAT-0911' });
    await db.query(`update contacts set contact_type = 'supplier' where id = $1`, [supplier]);
    await db.query(`update contacts set contact_type = 'other' where id = any ($1::uuid[])`, [[relation, twin]]);

    const asked = (types: string[] | null) =>
      asUser(db, accountant, () =>
        rows<Pair>(db, `select * from suggest_duplicate_contacts($1, $2::contact_type[])`, [fx.companyId, types]),
      );
    const joins = (found: Pair[], a: string, b: string) =>
      found.some((p) => (p.keep_id === a && p.absorb_id === b) || (p.keep_id === b && p.absorb_id === a));

    const parties = await asked(['customer', 'supplier', 'both']);
    expect(joins(parties, customer, supplier)).toBe(true);
    expect(joins(parties, relation, twin)).toBe(false);

    const others = await asked(['other']);
    expect(joins(others, relation, twin)).toBe(true);
    expect(joins(others, customer, supplier)).toBe(false);

    // Null, or the company alone: every contact, as before the argument existed.
    for (const found of [await asked(null), await suggestions()]) {
      expect(joins(found, customer, supplier)).toBe(true);
      expect(joins(found, relation, twin)).toBe(true);
    }
  });
});

describe('at two thousand contacts', () => {
  it('answers well under eight seconds', async () => {
    const big = await newCompany(db, { name: 'Many Contacts' });
    // Names built the way imported books look: a distinctive word, often a
    // word shared by hundreds (a trade, a legal form), and some twins.
    await db.query(
      `insert into contacts (company_id, name, tax_number, iban)
       select $1::uuid,
              format('%s %s %s', 'party' || g, (array['trading', 'services', 'holdings', 'group'])[1 + g % 4],
                     case when g % 3 = 0 then 'limited' else '' end),
              case when g % 50 = 0 then 'TEST-VAT-' || g end,
              case when g % 70 = 0 then 'XX00' || g end
         from generate_series(1, 1900) g
       union all
       select $1::uuid, format('%s %s', (array['trading', 'services', 'holdings', 'group'])[1 + g % 4], 'party' || g), null, null
         from generate_series(1, 100) g`,
      [big.companyId],
    );
    expect(await one(db, `select count(*)::int as n from contacts where company_id = $1`, [big.companyId])).toEqual({ n: 2000 });

    const started = performance.now();
    const found = await rows<Pair>(db, `select * from suggest_duplicate_contacts($1)`, [big.companyId]);
    const elapsed = performance.now() - started;
    console.info(`suggest_duplicate_contacts: 2 000 contacts, ${found.length} pairs, ${Math.round(elapsed)} ms`);

    // Each of the hundred reversed names is the twin of one of the first.
    expect(found.filter((p) => p.evidence === 'name').length).toBeGreaterThanOrEqual(100);
    expect(elapsed).toBeLessThan(8000);
  }, 120_000);
});

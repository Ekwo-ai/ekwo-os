import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readPontoTransactions, type PontoAccount, type PontoTransaction } from '@ekwo-ai/bank-statement-formats/ponto-transactions';
import { readQontoTransactions, type QontoTransaction } from '@ekwo-ai/bank-statement-formats/qonto-transactions';
import { expectError, freshDatabase, one, rows } from './helpers/db.js';
import { newCompany, type Fixture } from './helpers/factory.js';

/**
 * What a bank API answered, read by its brick, into `import_bank_statement()`
 * — the one way a bank line enters, whatever brought it.
 *
 * The nights below are what a nightly feed does: the first statement of an
 * account opens at the balance its lines imply, each later one at the closing
 * balance of the one before, with only the transactions not imported yet. A
 * night replayed creates nothing; a night that lacks a transaction is
 * refused whole. The answers are invented.
 */

const PONTO_IBAN = 'BE68539007547034';
const QONTO_IBAN = 'FR7630006000011234567890189';

interface Report {
  statement_id: string;
  already_imported: boolean;
  lines_read: number;
  lines_imported: number;
  lines_known: number;
  lines_not_booked: number;
}

let db: PGlite;
let fx: Fixture;

async function bankAccount(identifier: string): Promise<string> {
  const row = await one<{ id: string }>(
    db,
    `insert into bank_accounts (company_id, name, currency_code, iban, journal_id)
     values ($1, 'Account ' || $2, 'EUR', $2,
             (select id from journals where company_id = $1 and journal_type = 'bank' order by code limit 1))
     returning id`,
    [fx.companyId, identifier],
  );
  return row.id;
}

async function importFile(file: unknown): Promise<Report> {
  const [report] = await rows<Report>(db, `select * from import_bank_statement($1, $2::jsonb)`, [fx.companyId, JSON.stringify(file)]);
  return report as Report;
}

async function lines(): Promise<number> {
  return (await one<{ n: number }>(db, `select count(*)::int as n from bank_transactions where company_id = $1`, [fx.companyId])).n;
}

function pontoAccount(balance: number, day: string): PontoAccount {
  return {
    id: 'acc-1',
    attributes: { reference: PONTO_IBAN, referenceType: 'IBAN', currency: 'EUR', currentBalance: balance, currentBalanceReferenceDate: `${day}T04:00:00.000Z` },
  };
}

function ponto(id: string, amount: number, day: string): PontoTransaction {
  return { id, attributes: { amount, currency: 'EUR', executionDate: `${day}T00:00:00.000Z`, counterpartName: `Party ${id}`, remittanceInformation: `Text ${id}` } };
}

beforeAll(async () => {
  db = await freshDatabase();
  fx = await newCompany(db);
  await bankAccount(PONTO_IBAN);
  await bankAccount(QONTO_IBAN);
}, 300_000);

afterAll(async () => {
  await db?.close();
});

describe('a nightly feed of one account, night after night', () => {
  const night1 = [ponto('t-2', -300, '2026-11-28'), ponto('t-1', 1000, '2026-11-27')];
  let first: Report;

  it('imports the first night, opening at the balance its lines imply', async () => {
    const file = readPontoTransactions({ account: pontoAccount(1700, '2026-11-29'), transactions: night1 }, { openingBalance: 'implied' });
    first = await importFile(file);
    expect(first).toMatchObject({ already_imported: false, lines_read: 2, lines_imported: 2, lines_known: 0 });
    const stored = await one<{ source_format: string; balance_start: string; balance_end_declared: string; is_consistent: boolean }>(
      db,
      `select source_format, balance_start::text, balance_end_declared::text, is_consistent from bank_statements where id = $1`,
      [first.statement_id],
    );
    expect(stored).toEqual({ source_format: 'ponto-transactions', balance_start: '1000.00', balance_end_declared: '1700.00', is_consistent: true });
    const line = await one<{ reference: string; state: string }>(db, `select reference, state from bank_transactions where reference = 't-1'`);
    expect(line).toEqual({ reference: 't-1', state: 'pending' });
  });

  it('replays the same night and creates nothing', async () => {
    const before = await lines();
    const file = readPontoTransactions({ account: pontoAccount(1700, '2026-11-29'), transactions: night1 }, { openingBalance: 'implied' });
    const again = await importFile(file);
    expect(again).toMatchObject({ statement_id: first.statement_id, already_imported: true, lines_imported: 0, lines_known: 2 });
    expect(await lines()).toBe(before);
  });

  it('chains the next night on the closing balance of the one before, with only the new transactions', async () => {
    const before = await lines();
    // The answer of the second night still lists the first night's transactions;
    // those already imported are left out by their id, as the feed does.
    const answer = [ponto('t-3', -50.5, '2026-11-29'), ...night1];
    const known = new Set(['t-1', 't-2']);
    const file = readPontoTransactions(
      { account: pontoAccount(1649.5, '2026-11-30'), transactions: answer.filter((one) => !known.has(one.id)) },
      { openingBalance: '1700.00' },
    );
    expect(file.statements[0]!.balanced).toBe(true);
    const second = await importFile(file);
    expect(second).toMatchObject({ already_imported: false, lines_imported: 1, lines_known: 0 });
    expect(await lines()).toBe(before + 1);
    const chain = await one<{ is_broken: boolean }>(db, `select is_broken from bank_statement_continuity where statement_id = $1`, [second.statement_id]);
    expect(chain.is_broken).toBe(false);
  });

  it('refuses a night that lacks a transaction, and writes nothing', async () => {
    const before = await lines();
    const file = readPontoTransactions(
      { account: pontoAccount(1749.5, '2026-12-01'), transactions: [ponto('t-5', 40, '2026-11-30')] },
      { openingBalance: '1649.50' },
    );
    expect(file.violations.map((one) => one.code)).toEqual(['balance_mismatch']);
    const error = await expectError(db, `select * from import_bank_statement($1, $2::jsonb)`, [fx.companyId, JSON.stringify(file)]);
    expect(error).toContain('unbalanced_statement');
    expect(await lines()).toBe(before);
  });
});

describe('a Qonto account with a pending transaction', () => {
  it('imports the settled lines and leaves the pending one out of the books', async () => {
    const qonto = (id: string, amount: number, side: string, settled: string | null): QontoTransaction => ({
      id,
      amount,
      side,
      currency: 'EUR',
      status: settled === null ? 'pending' : 'completed',
      settled_at: settled,
      emitted_at: settled ?? '2026-11-29T18:00:00.000Z',
      label: `Party ${id}`,
    });
    const file = readQontoTransactions(
      {
        account: { iban: QONTO_IBAN, currency: 'EUR', balance: 450 },
        transactions: [qonto('q-1', 500, 'credit', '2026-11-28T10:00:00.000Z'), qonto('q-2', 50, 'debit', '2026-11-29T10:00:00.000Z'), qonto('q-3', 9, 'debit', null)],
      },
      { openingBalance: '0', balanceDate: '2026-11-30' },
    );
    const report = await importFile(file);
    expect(report).toMatchObject({ already_imported: false, lines_imported: 2, lines_not_booked: 1 });
    const stored = await one<{ source_format: string }>(db, `select source_format from bank_statements where id = $1`, [report.statement_id]);
    expect(stored.source_format).toBe('qonto-transactions');
  });
});

function pontoAccountOf(reference: string, balance: number, day: string): PontoAccount {
  const base = pontoAccount(balance, day);
  return { ...base, attributes: { ...base.attributes, reference } };
}

describe('a transaction listed twice by two pages that overlap', () => {
  it('is imported once, and the statement opens where its lines imply', async () => {
    const iban = 'BE41539007547035';
    const accountId = await bankAccount(iban);
    const once = ponto('dup-1', 100, '2026-11-29');
    const file = readPontoTransactions({ account: pontoAccountOf(iban, 100, '2026-11-30'), transactions: [once, once] }, { openingBalance: 'implied' });
    expect(file.violations.map((one) => one.code)).toEqual(['duplicate_transaction']);
    const report = await importFile(file);
    expect(report).toMatchObject({ already_imported: false, lines_read: 1, lines_imported: 1, lines_not_booked: 1 });
    const stored = await one<{ balance_start: string; n: number }>(
      db,
      `select s.balance_start::text, (select count(*)::int from bank_transactions t where t.bank_account_id = $1) as n
         from bank_statements s where s.id = $2`,
      [accountId, report.statement_id],
    );
    expect(stored).toEqual({ balance_start: '0.00', n: 1 });
    const again = await importFile(file);
    expect(again).toMatchObject({ statement_id: report.statement_id, already_imported: true, lines_imported: 0 });
  });
});

describe('a night whose oldest new line is dated before the previous balance day', () => {
  // Night 1 closes on 11-20, night 2 on 11-25. Night 3 brings a line the bank
  // booked late, executed on 11-24, and opens — rightly — at night 2's
  // closing balance. Where its period starts decides which statement
  // bank_statement_continuity takes for the one before.
  const nights = async (iban: string, from?: (previousDay: string) => string) => {
    await bankAccount(iban);
    let previousDay: string | undefined;
    const night = async (balance: number, day: string, transactions: PontoTransaction[], opening: string): Promise<string> => {
      const file = readPontoTransactions({ account: pontoAccountOf(iban, balance, day), transactions }, { openingBalance: opening });
      expect(file.violations).toEqual([]);
      // What the nightly job does for a chained night: the statement covers
      // the window it read, from the day the statement before closed.
      const statement = file.statements[0]!;
      if (from !== undefined && previousDay !== undefined) statement.period = { from: from(previousDay), to: statement.period?.to ?? null };
      previousDay = day;
      return (await importFile(file)).statement_id;
    };
    const first = await night(100, '2026-11-20', [ponto(`${iban}-1`, 100, '2026-11-20')], 'implied');
    const second = await night(150, '2026-11-25', [ponto(`${iban}-2`, 50, '2026-11-25')], '100.00');
    return { first, second, night };
  };
  const chainOf = (statementId: string) =>
    one<{ previous_statement_id: string; balance_gap: string; is_broken: boolean; period_start: string }>(
      db,
      `select c.previous_statement_id, c.balance_gap::text, c.is_broken, s.period_start::text
         from bank_statement_continuity c join bank_statements s on s.id = c.statement_id
        where c.statement_id = $1`,
      [statementId],
    );

  it('follows the night before when its period starts on that night\'s balance day', async () => {
    const iban = 'BE14539007547036';
    const { second, night } = await nights(iban, (previousDay) => previousDay);
    const third = await night(165, '2026-11-26', [ponto(`${iban}-4`, 5, '2026-11-26'), ponto(`${iban}-3`, 10, '2026-11-24')], '150.00');
    expect(await chainOf(third)).toEqual({ previous_statement_id: second, balance_gap: '0.00', is_broken: false, period_start: '2026-11-25' });
    // The back-dated line is in the books, on the day the bank dated it.
    const late = await one<{ transaction_date: string }>(
      db,
      `select transaction_date::text from bank_transactions where reference = $1`,
      [`${iban}-3`],
    );
    expect(late.transaction_date).toBe('2026-11-24');
  });

  it('still shows the gap of a night that truly misses a line', async () => {
    const iban = 'BE84539007547037';
    const { second, night } = await nights(iban, (previousDay) => previousDay);
    // The bank holds 175: a line of 10 the feed never got lies between night 2
    // and these two, and the opening they imply is 160, not 150.
    const third = await night(175, '2026-11-26', [ponto(`${iban}-4`, 5, '2026-11-26'), ponto(`${iban}-3`, 10, '2026-11-24')], 'implied');
    expect(await chainOf(third)).toEqual({ previous_statement_id: second, balance_gap: '10.00', is_broken: true, period_start: '2026-11-25' });
  });

  it('is chained to a statement before the one it follows when its period starts at its oldest line', async () => {
    const iban = 'BE57539007547038';
    const { first, second, night } = await nights(iban);
    const third = await night(165, '2026-11-26', [ponto(`${iban}-4`, 5, '2026-11-26'), ponto(`${iban}-3`, 10, '2026-11-24')], '150.00');
    // The view takes the statement closed on or before the period start,
    // 11-24 — night 1, not night 2 — and shows the chain broken by the amount
    // night 2 brought, though nothing is missing. The nightly job therefore
    // starts a chained night's period on the previous balance day.
    expect(await chainOf(third)).toEqual({ previous_statement_id: first, balance_gap: '50.00', is_broken: true, period_start: '2026-11-24' });
    expect(second).not.toBe(first);
  });
});

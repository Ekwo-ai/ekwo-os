import { describe, expect, it } from 'vitest';
import { FORMAT, StatementFileError, readQontoTransactions, type QontoBankAccount, type QontoTransaction } from '../src/index.js';

// Every answer below is invented: a bank account and transactions shaped as
// the API documents them, with figures nobody owes anybody.

const account: QontoBankAccount = {
  id: 'ba-1',
  slug: 'example-bank-account-1',
  iban: 'FR76 3000 6000 0112 3456 7890 189',
  bic: 'QNTOFRP1XXX',
  currency: 'EUR',
  balance: 2149.9,
  name: 'Main account',
  updated_at: '2026-11-30T03:00:00.000Z',
};

function tx(id: string, amount: number | string, side: string, settledAt: string | null, more: Partial<QontoTransaction> = {}): QontoTransaction {
  return {
    id,
    transaction_id: `example-1-transaction-${id}`,
    amount,
    side,
    currency: 'EUR',
    status: settledAt === null ? 'pending' : 'completed',
    settled_at: settledAt,
    emitted_at: settledAt ?? '2026-11-29T18:00:00.000Z',
    ...more,
  };
}

const transactions = [
  tx('q-2', 800, 'debit', '2026-11-28T09:30:00.000Z', { label: 'Office Rent Ltd', reference: 'Rent November', operation_type: 'transfer' }),
  tx('q-1', 1250, 'credit', '2026-11-27T10:00:00.000Z', {
    label: 'Studio North',
    reference: 'Invoice 2026-014',
    operation_type: 'income',
    income: { counterparty_account_number: 'BE68 5390 0754 7034', counterparty_bank_identifier: 'GKCCBEBB' },
  }),
  tx('q-3', 0.1, 'debit', '2026-11-29T23:59:00.000Z', { label: 'Card fee', operation_type: 'qonto_fee' }),
  tx('q-4', 42, 'debit', null, { label: 'Pending card payment', operation_type: 'card' }),
];

describe('a bank account and its transactions', () => {
  const read = readQontoTransactions({ account, transactions }, { openingBalance: '1700.00', balanceDate: '2026-11-30' });
  const statement = read.statements[0]!;

  it('returns one statement, the shape every statement reader returns', () => {
    expect(read.format).toBe(FORMAT);
    expect(read.namespace).toBe(FORMAT);
    expect(read.version).toBeNull();
    expect(statement.account).toEqual({
      identifier: { kind: 'iban', value: 'FR7630006000011234567890189' },
      currency: 'EUR',
      name: 'Main account',
      ownerName: null,
      servicerBic: 'QNTOFRP1XXX',
    });
  });

  it('closes at the balance on the day it was read, opens at the balance declared, and checks the settled lines', () => {
    expect(statement.closingBalance).toEqual({ type: 'CLBD', amount: '2149.90', currency: 'EUR', date: '2026-11-30' });
    expect(statement.openingBalance).toEqual({ type: 'OPBD', amount: '1700.00', currency: 'EUR', date: null });
    expect(statement.period).toEqual({ from: '2026-11-27', to: '2026-11-30' });
    expect(statement.balanced).toBe(true);
    expect(read.violations).toEqual([]);
  });

  it('signs each amount by its side, settled lines oldest first, the pending one last and not booked', () => {
    expect(statement.lines.map((line) => [line.bankReference, line.amount, line.bookingDate, line.status, line.booked])).toEqual([
      ['q-1', '1250.00', '2026-11-27', 'BOOK', true],
      ['q-2', '-800.00', '2026-11-28', 'BOOK', true],
      ['q-3', '-0.10', '2026-11-29', 'BOOK', true],
      ['q-4', '-42.00', null, 'PDNG', false],
    ]);
  });

  it('keeps the day as written, never moved to another time zone', () => {
    expect(statement.lines[2]?.bookingDate).toBe('2026-11-29');
    expect(statement.lines[2]?.emittedOn).toBe('2026-11-29');
  });

  it('keeps who, what for, and the references Qonto gives', () => {
    const [first, second] = statement.lines;
    expect(first?.counterparty).toEqual({
      name: 'Studio North',
      account: { kind: 'iban', value: 'BE68539007547034' },
      agentBic: null,
      ultimateName: null,
    });
    expect(first?.remittance).toEqual({ unstructured: ['Invoice 2026-014'], structured: [] });
    expect(first?.entryReference).toBe('example-1-transaction-q-1');
    expect(second?.bankTransactionCode?.proprietary).toBe('transfer');
  });

  it('names the statement after the day of the balance and the newest settled transaction', () => {
    expect(statement.id).toBe('2026-11-30/q-3');
  });

  it('dates the balance on the newest settled line when the caller gives no day', () => {
    expect(readQontoTransactions({ account, transactions }).statements[0]!.closingBalance?.date).toBe('2026-11-29');
  });

  it('keeps the amount of the operation in its own currency', () => {
    const abroad = tx('q-9', 10, 'debit', '2026-11-29T10:00:00.000Z', { local_amount: 11.5, local_currency: 'USD' });
    expect(readQontoTransactions({ account, transactions: [abroad] }).statements[0]!.lines[0]?.instructedAmount).toEqual({
      amount: '11.50',
      currency: 'USD',
    });
  });
});

describe('what does not add up is reported, never corrected', () => {
  it('says the difference when a settled transaction is missing', () => {
    const read = readQontoTransactions({ account, transactions: transactions.slice(1) }, { openingBalance: '1700.00' });
    expect(read.statements[0]!.balanced).toBe(false);
    expect(read.statements[0]!.closingBalance?.amount).toBe('2149.90');
    expect(read.violations).toEqual([expect.objectContaining({ code: 'balance_mismatch', message: expect.stringContaining('a difference of -800.00 EUR') })]);
  });

  it('works out the opening only when asked, and says so', () => {
    const statement = readQontoTransactions({ account, transactions }, { openingBalance: 'implied' }).statements[0]!;
    expect(statement.openingBalance?.amount).toBe('1700.00');
    expect(statement.openingImplied).toBe(true);
    expect(statement.balanced).toBeNull();
  });

  it('returns an amount without a side as null, and checks nothing', () => {
    const read = readQontoTransactions({ account, transactions: [tx('s', 5, 'sideways', '2026-11-29T10:00:00Z')] }, { openingBalance: '0' });
    expect(read.statements[0]!.lines[0]?.amount).toBeNull();
    expect(read.statements[0]!.balanced).toBeNull();
    expect(read.violations.map((one) => one.code)).toEqual(['unknown_side']);
  });

  it('reports a settled line without a moment, a line in another currency and one listed twice', () => {
    const read = readQontoTransactions({
      account,
      transactions: [
        tx('a', 1, 'credit', '2026-11-29T10:00:00Z', { currency: 'GBP' }),
        tx('a', 1, 'credit', '2026-11-29T10:00:00Z', { currency: 'GBP' }),
        tx('b', 1, 'credit', 'yesterday'),
      ],
    });
    expect(read.violations.map((one) => [one.code, one.transaction])).toEqual([
      ['other_currency', 'a'],
      ['duplicate_transaction', 'a'],
      ['other_currency', 'a'],
      ['invalid_date', 'b'],
      ['invalid_date', 'b'],
    ]);
  });
});

describe('what a second look found', () => {
  const holding = (balance: number): QontoBankAccount => ({ ...account, balance });

  it('returns a transaction listed twice once booked, the second time not booked nor counted', () => {
    const once = tx('t1', 100, 'credit', '2026-11-29T10:00:00.000Z');
    const read = readQontoTransactions({ account: holding(100), transactions: [once, once] }, { openingBalance: 'implied' });
    const statement = read.statements[0]!;
    expect(statement.lines.map((line) => [line.bankReference, line.booked, line.status])).toEqual([
      ['t1', true, 'BOOK'],
      ['t1', false, 'INFO'],
    ]);
    expect(statement.openingBalance?.amount).toBe('0.00');
    expect(read.violations.map((one) => [one.code, one.line])).toEqual([['duplicate_transaction', 2]]);
  });

  it('orders settled lines by the instant, not by how it is written, and the same instant by id', () => {
    const order = (list: QontoTransaction[]): (string | null)[] =>
      readQontoTransactions({ account: holding(4), transactions: list }).statements[0]!.lines.map((line) => line.bankReference);
    const later = tx('a', 1, 'credit', '2026-11-29T10:00:00.500Z');
    const earlier = tx('b', 1, 'credit', '2026-11-29T10:00:00Z');
    const y = tx('y', 1, 'credit', '2026-11-29T11:00:00Z');
    const z = tx('z', 1, 'credit', '2026-11-29T11:00:00.000Z');
    expect(order([later, earlier, z, y])).toEqual(['b', 'a', 'y', 'z']);
    expect(order([y, z, earlier, later])).toEqual(['b', 'a', 'y', 'z']);
    const id = (list: QontoTransaction[]): string => readQontoTransactions({ account: holding(2), transactions: list }).statements[0]!.id;
    expect(id([z, y])).toBe(id([y, z]));
  });

  it('reads a status only from its own list, never from what every object inherits', () => {
    const odd = tx('o', 1, 'credit', '2026-11-29T10:00:00Z', { status: 'constructor' });
    const line = readQontoTransactions({ account: holding(0), transactions: [odd] }).statements[0]!.lines[0]!;
    expect([line.status, line.booked]).toEqual(['PDNG', false]);
  });

  it('never ends a period before it starts, when a line settled after the balance day', () => {
    const read = readQontoTransactions(
      { account: holding(5), transactions: [tx('late', 5, 'credit', '2026-11-30T10:00:00Z')] },
      { balanceDate: '2026-11-28' },
    );
    const statement = read.statements[0]!;
    expect(statement.period).toEqual({ from: '2026-11-28', to: '2026-11-30' });
    expect(statement.closingBalance?.date).toBe('2026-11-28');
  });
});

describe('what is not an answer is refused', () => {
  const refused = (run: () => unknown, code: string): void => {
    expect(run).toThrow(StatementFileError);
    try {
      run();
    } catch (error) {
      expect((error as StatementFileError).code).toBe(code);
    }
  };

  it('refuses an answer without an account, an IBAN, a currency or a balance', () => {
    refused(() => readQontoTransactions({ transactions: [] } as never), 'not_a_response');
    refused(() => readQontoTransactions({ account: { ...account, iban: '' }, transactions: [] }), 'not_a_response');
    refused(() => readQontoTransactions({ account: { ...account, currency: '' }, transactions: [] }), 'not_a_response');
    refused(() => readQontoTransactions({ account: { ...account, balance: 'n/a' }, transactions: [] }), 'not_a_response');
    refused(() => readQontoTransactions({ account, transactions: null } as never), 'not_a_response');
  });

  it('refuses an option that is not what it says, and more transactions than the limit', () => {
    refused(() => readQontoTransactions({ account, transactions }, { openingBalance: 'a lot' }), 'invalid_option');
    refused(() => readQontoTransactions({ account, transactions }, { balanceDate: '2026-13-01' }), 'invalid_option');
    refused(() => readQontoTransactions({ account, transactions }, { maxTransactions: 3 }), 'too_large');
  });
});

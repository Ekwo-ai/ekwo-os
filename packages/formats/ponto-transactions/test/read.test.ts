import { describe, expect, it } from 'vitest';
import { FORMAT, StatementFileError, readPontoTransactions, type PontoAccount, type PontoTransaction } from '../src/index.js';

// Every answer below is invented: an account and transactions shaped as the
// API documents them, with figures nobody owes anybody.

const account: PontoAccount = {
  type: 'account',
  id: 'acc-1',
  attributes: {
    reference: 'BE68 5390 0754 7034',
    referenceType: 'IBAN',
    currency: 'EUR',
    currentBalance: 1149.9,
    currentBalanceReferenceDate: '2026-11-30T04:12:00.000Z',
    description: 'Current account',
    holderName: 'Example Studio',
  },
};

function tx(id: string, amount: number | string, executionDate: string, more: Partial<PontoTransaction['attributes']> = {}): PontoTransaction {
  return { type: 'transaction', id, attributes: { amount, currency: 'EUR', executionDate, valueDate: executionDate, ...more } };
}

// The API lists the newest first.
const transactions = [
  tx('t-3', -0.1, '2026-11-29T00:00:00.000Z', { description: 'Card fee' }),
  tx('t-2', -800, '2026-11-28T00:00:00.000Z', {
    counterpartName: 'Office Rent Ltd',
    counterpartReference: 'BE71 0961 2345 6769',
    remittanceInformation: '+++090/9337/55493+++',
    remittanceInformationType: 'structured',
  }),
  tx('t-1', 1250, '2026-11-27T00:00:00.000Z', {
    counterpartName: 'Studio North',
    remittanceInformation: 'Invoice 2026-014',
    remittanceInformationType: 'unstructured',
    internalReference: 'BANK-REF-1',
    endToEndId: 'E2E-1',
  }),
];

describe('an account and its transactions', () => {
  const read = readPontoTransactions({ account, transactions }, { openingBalance: '700.00' });
  const statement = read.statements[0]!;

  it('returns one statement, the shape every statement reader returns', () => {
    expect(read.format).toBe(FORMAT);
    expect(read.namespace).toBe(FORMAT);
    expect(read.version).toBeNull();
    expect(read.statements).toHaveLength(1);
    expect(statement.account).toEqual({
      identifier: { kind: 'iban', value: 'BE68539007547034' },
      currency: 'EUR',
      name: 'Current account',
      ownerName: 'Example Studio',
      servicerBic: null,
    });
  });

  it('closes at the current balance, on the day it is of, and opens at the balance declared', () => {
    expect(statement.closingBalance).toEqual({ type: 'CLBD', amount: '1149.90', currency: 'EUR', date: '2026-11-30' });
    expect(statement.openingBalance).toEqual({ type: 'OPBD', amount: '700.00', currency: 'EUR', date: null });
    expect(statement.period).toEqual({ from: '2026-11-27', to: '2026-11-30' });
    expect(statement.balanced).toBe(true);
    expect(statement.openingImplied).toBe(false);
    expect(read.violations).toEqual([]);
  });

  it('returns the lines oldest first, amounts as the digits JSON wrote, signed', () => {
    expect(statement.lines.map((line) => [line.index, line.bankReference, line.amount, line.bookingDate])).toEqual([
      [1, 't-1', '1250.00', '2026-11-27'],
      [2, 't-2', '-800.00', '2026-11-28'],
      [3, 't-3', '-0.10', '2026-11-29'],
    ]);
    expect(statement.lines.every((line) => line.booked && line.status === 'BOOK')).toBe(true);
  });

  it('keeps who, what for, and the references the bank gave', () => {
    const [first, second, third] = statement.lines;
    expect(first?.counterparty).toEqual({ name: 'Studio North', account: null, agentBic: null, ultimateName: null });
    expect(first?.remittance).toEqual({ unstructured: ['Invoice 2026-014'], structured: [] });
    expect(first?.entryReference).toBe('BANK-REF-1');
    expect(first?.endToEndId).toBe('E2E-1');
    expect(second?.counterparty?.account).toEqual({ kind: 'iban', value: 'BE71096123456769' });
    expect(second?.remittance).toEqual({ unstructured: [], structured: [{ reference: '+++090/9337/55493+++', type: null, issuer: null }] });
    expect(third?.additionalInformation).toBe('Card fee');
  });

  it('names the statement after the day of the balance and the newest transaction', () => {
    expect(statement.id).toBe('2026-11-30/t-3');
    expect(readPontoTransactions({ account, transactions }, { openingBalance: '700.00' }).statements[0]!.id).toBe(statement.id);
    const more = [tx('t-4', 5, '2026-11-30T00:00:00.000Z'), ...transactions];
    expect(readPontoTransactions({ account, transactions: more }).statements[0]!.id).toBe('2026-11-30/t-4');
  });

  it('reads the whole answer of GET /accounts/{id} as well as its data', () => {
    const wrapped = readPontoTransactions({ account: { data: account }, transactions }, { openingBalance: '700.00' });
    expect(wrapped.statements[0]).toEqual(statement);
  });
});

describe('what does not add up is reported, never corrected', () => {
  it('says the difference when a transaction is missing, and keeps both balances as given', () => {
    const read = readPontoTransactions({ account, transactions: transactions.slice(1) }, { openingBalance: '700.00' });
    const statement = read.statements[0]!;
    expect(statement.balanced).toBe(false);
    expect(statement.openingBalance?.amount).toBe('700.00');
    expect(statement.closingBalance?.amount).toBe('1149.90');
    expect(read.violations).toEqual([
      expect.objectContaining({ code: 'balance_mismatch', statement: 1, message: expect.stringContaining('a difference of -0.10 EUR') }),
    ]);
  });

  it('adds amounts without a float: 0.1 and 0.2 make 0.3', () => {
    const small = { ...account, attributes: { ...account.attributes, currentBalance: 0.3 } };
    const read = readPontoTransactions(
      { account: small, transactions: [tx('a', 0.2, '2026-11-02'), tx('b', 0.1, '2026-11-01')] },
      { openingBalance: '0' },
    );
    expect(read.statements[0]!.balanced).toBe(true);
  });

  it('works out the opening only when asked, and says so', () => {
    const read = readPontoTransactions({ account, transactions }, { openingBalance: 'implied' });
    const statement = read.statements[0]!;
    expect(statement.openingBalance?.amount).toBe('700.00');
    expect(statement.openingImplied).toBe(true);
    expect(statement.balanced).toBeNull();
  });

  it('gives no opening balance when none is declared', () => {
    const statement = readPontoTransactions({ account, transactions }).statements[0]!;
    expect(statement.openingBalance).toBeNull();
    expect(statement.balances).toEqual([statement.closingBalance]);
    expect(statement.balanced).toBeNull();
  });

  it('reports a transaction listed twice, returns both, and books it once', () => {
    const read = readPontoTransactions({ account, transactions: [...transactions, transactions[0]!] }, { openingBalance: '700.00' });
    expect(read.statements[0]!.lines).toHaveLength(4);
    expect(read.statements[0]!.balanced).toBe(true);
    expect(read.violations.map((one) => one.code)).toEqual(['duplicate_transaction']);
  });

  it('returns an unreadable amount as null and checks nothing', () => {
    const read = readPontoTransactions(
      { account, transactions: [tx('x', '1e3', '2026-11-29'), tx('y', Number.NaN, '2026-11-29')] },
      { openingBalance: '0' },
    );
    expect(read.statements[0]!.lines.map((line) => line.amount)).toEqual([null, null]);
    expect(read.statements[0]!.balanced).toBeNull();
    expect(read.violations.map((one) => one.code)).toEqual(['invalid_amount', 'invalid_amount']);
  });

  it('reports a date that is not a day and a line in another currency', () => {
    const read = readPontoTransactions({ account, transactions: [tx('d', 1, '2026-02-30'), tx('c', 1, '2026-11-29', { currency: 'USD' })] });
    // A line without a day comes last.
    expect(read.violations.map((one) => [one.code, one.transaction])).toEqual([
      ['other_currency', 'c'],
      ['invalid_date', 'd'],
      ['invalid_date', 'd'],
    ]);
  });
});

describe('what a second look found', () => {
  const at = (balance: number, day: string): PontoAccount => ({
    ...account,
    attributes: { ...account.attributes, currentBalance: balance, currentBalanceReferenceDate: `${day}T04:00:00.000Z` },
  });

  it('returns a transaction listed twice once booked, the second time not booked nor counted', () => {
    const once = tx('t1', 100, '2026-11-29T00:00:00.000Z');
    const read = readPontoTransactions({ account: at(100, '2026-11-30'), transactions: [once, once] }, { openingBalance: 'implied' });
    const statement = read.statements[0]!;
    expect(statement.lines.map((line) => [line.bankReference, line.booked, line.status])).toEqual([
      ['t1', true, 'BOOK'],
      ['t1', false, 'INFO'],
    ]);
    expect(statement.openingBalance?.amount).toBe('0.00');
    expect(read.violations.map((one) => [one.code, one.line])).toEqual([['duplicate_transaction', 2]]);
  });

  it('names the statement the same whatever the order of the transactions of one day', () => {
    const one = tx('t1', 10, '2026-11-29T00:00:00.000Z');
    const two = tx('t2', 20, '2026-11-29T00:00:00.000Z');
    const id = (list: PontoTransaction[]): string => readPontoTransactions({ account: at(30, '2026-11-30'), transactions: list }).statements[0]!.id;
    expect(id([two, one])).toBe(id([one, two]));
  });

  it('never ends a period before it starts, when a line is executed after the balance day', () => {
    const read = readPontoTransactions({ account: at(5, '2026-11-28'), transactions: [tx('late', 5, '2026-11-30T00:00:00.000Z')] });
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

  it('refuses an answer without an account, an identifier, a currency or a balance', () => {
    refused(() => readPontoTransactions({ transactions: [] } as never), 'not_a_response');
    refused(() => readPontoTransactions({ account: { ...account, attributes: { ...account.attributes, reference: ' ' } }, transactions: [] }), 'not_a_response');
    refused(() => readPontoTransactions({ account: { ...account, attributes: { ...account.attributes, currency: '' } }, transactions: [] }), 'not_a_response');
    refused(() => readPontoTransactions({ account: { ...account, attributes: { ...account.attributes, currentBalance: 'lots' } }, transactions: [] }), 'not_a_response');
    refused(() => readPontoTransactions({ account, transactions: {} } as never), 'not_a_response');
  });

  it('refuses an option that is not what it says, and more transactions than the limit', () => {
    refused(() => readPontoTransactions({ account, transactions }, { openingBalance: '1,250.00' }), 'invalid_option');
    refused(() => readPontoTransactions({ account, transactions }, { balanceDate: '30/11/2026' }), 'invalid_option');
    refused(() => readPontoTransactions({ account, transactions }, { maxTransactions: 2 }), 'too_large');
  });

  it('keeps an account that is not an IBAN as written, with the scheme the API named', () => {
    const other = { ...account, attributes: { ...account.attributes, reference: '1234 5678', referenceType: 'BBAN' } };
    expect(readPontoTransactions({ account: other, transactions: [] }).statements[0]!.account.identifier).toEqual({
      kind: 'other',
      value: '12345678',
      scheme: 'BBAN',
      issuer: null,
    });
  });
});

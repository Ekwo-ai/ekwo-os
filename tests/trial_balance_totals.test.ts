/**
 * The totals of `trialBalance()` are the rows added exactly, at the decimals
 * of the company's currency.
 *
 * They used to be added as floats and printed with `toFixed(2)`, which writes
 * a currency without decimals with two, cuts a currency with three to two,
 * and lets a binary float decide the last digit of a long sum. The rows come
 * from `trial_balance()`; the decimals from `companies.currency_code` and
 * `currencies.decimal_places`, the two rows `rounding_of()` reads. The
 * backend here hands back fixed rows, so each currency shape is tested
 * without a country pack carrying it. `XTS` is the ISO 4217 code reserved for
 * testing.
 */

import { describe, expect, it } from 'vitest';
import { trialBalance, type Backend, type SelectQuery } from '../packages/core/src/index.js';

const COMPANY = '11111111-1111-4111-8111-111111111111';

function backendWith(rows: Record<string, unknown>[], decimals: number | null): Backend {
  return {
    mode: 'sql',
    actingAs: undefined,
    async rpc<T>(fn: string): Promise<T[]> {
      return (fn === 'trial_balance' ? rows : []) as T[];
    },
    async rpcVoid(): Promise<void> {},
    async select<T>(query: SelectQuery): Promise<T[]> {
      if (query.table === 'companies') return [{ currency_code: 'XTS' }] as T[];
      if (query.table === 'currencies') return (decimals === null ? [] : [{ decimal_places: decimals }]) as T[];
      return [];
    },
    async insert<T>(): Promise<T[]> {
      return [];
    },
    async update<T>(): Promise<T[]> {
      return [];
    },
    async remove(): Promise<void> {},
    async close(): Promise<void> {},
  };
}

const row = (debit: string, credit: string): Record<string, unknown> => ({
  account_id: crypto.randomUUID(),
  opening_balance: '0',
  debit,
  credit,
  closing_balance: '0',
});

async function totalsOf(rows: Record<string, unknown>[], decimals: number | null): Promise<unknown> {
  const result = (await trialBalance(backendWith(rows, decimals), {
    company_id: COMPANY,
    from: '2026-01-01',
    to: '2026-12-31',
  })) as { totals: unknown };
  return result.totals;
}

describe('trialBalance() totals', () => {
  it('writes a currency without decimals without decimals', async () => {
    expect(await totalsOf([row('1500', '0'), row('0', '1500')], 0)).toEqual({ debit: '1500', credit: '1500' });
  });

  it('keeps the thousandth of a currency with three decimals', async () => {
    expect(await totalsOf([row('1.005', '0'), row('2.110', '0'), row('0', '3.115')], 3)).toEqual({
      debit: '3.115',
      credit: '3.115',
    });
  });

  it('adds exactly where a float would not', async () => {
    // 0.1 + 0.2 is 0.30000000000000004 as a float; ten thousand lines of it
    // drift further. The sum of the decimal texts does not.
    const rows = Array.from({ length: 10_000 }, () => row('0.10', '0.20'));
    expect(await totalsOf(rows, 2)).toEqual({ debit: '1000.00', credit: '2000.00' });
  });

  it('writes the scale of the currency when nothing moved', async () => {
    expect(await totalsOf([], 3)).toEqual({ debit: '0.000', credit: '0.000' });
  });

  it('keeps the scale of the rows when the currency is not visible', async () => {
    expect(await totalsOf([row('12.345', '0'), row('0', '12.345')], null)).toEqual({ debit: '12.345', credit: '12.345' });
  });
});

describe("an installation that cannot say the decimals of its currency", () => {
  it("still gives the totals, at the scale of the rows, when the reading of the currency is refused", async () => {
    const backend = backendWith([row("10.50", "0.00"), row("0.00", "10.50")], 2);
    const refusing: Backend = {
      ...backend,
      async select<T>(query: SelectQuery): Promise<T[]> {
        if (query.table === "currencies") throw new Error("relation \"currencies\" does not exist");
        return backend.select<T>(query);
      },
    };
    const read = (await trialBalance(refusing, { company_id: COMPANY, from: "2026-01-01", to: "2026-12-31" })) as { totals: unknown };
    expect(read.totals).toEqual({ debit: "10.50", credit: "10.50" });
  });
});

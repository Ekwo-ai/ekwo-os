/**
 * Today, and the period a report reads when it is not told one — said once,
 * for every surface.
 *
 * The command line, the MCP server and `EkwoClient` read the same ledger, and
 * a report asked without dates gives the same answer on each: the financial
 * year that holds the day, from its first day to that day. Every answer says
 * back the period it read.
 */

import { BooksError, type Backend } from './backend.js';

/**
 * Today's date, `YYYY-MM-DD`, in UTC.
 *
 * UTC because that is the day the database calls `current_date` on Supabase,
 * whose time zone is UTC: a default the database fills in itself —
 * `aged_balance(p_at default current_date)` — and one a surface fills in here
 * fall on the same day, wherever the machine that asks is. The schema has no
 * function that answers its own date over PostgREST.
 */
export function today(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export interface GivenPeriod {
  from?: string | undefined;
  to?: string | undefined;
}

export interface DefaultedPeriod {
  from: string;
  to: string;
  /** Which bounds were not given and were filled in here, for a surface to say so. */
  defaulted: Array<'from' | 'to'>;
}

/**
 * The period a report reads: what was given, and for what was not, `to` is
 * today and `from` the first day of the company's financial year that holds
 * `to`.
 *
 * The year is the company's own, from `fiscal_years`. Where no year of the
 * company holds the day — the next one is not opened yet — its bounds are
 * those the country pack declares, from `fiscal_year_bounds()`, which raises
 * by name for a pack that declares none: nothing is assumed.
 */
export async function defaultPeriod(backend: Backend, companyId: string, given: GivenPeriod = {}): Promise<DefaultedPeriod> {
  const to = given.to ?? today();
  const from = given.from ?? (await firstDayOfYearHolding(backend, companyId, to));
  const defaulted: Array<'from' | 'to'> = [];
  if (given.from === undefined) defaulted.push('from');
  if (given.to === undefined) defaulted.push('to');
  return { from, to, defaulted };
}

async function firstDayOfYearHolding(backend: Backend, companyId: string, day: string): Promise<string> {
  const [year] = await backend.select<{ start_date: string }>({
    table: 'fiscal_years',
    columns: ['start_date::text'],
    where: [
      { column: 'company_id', op: 'eq', value: companyId },
      { column: 'start_date', op: 'lte', value: day },
      { column: 'end_date', op: 'gte', value: day },
    ],
    limit: 1,
  });
  if (year !== undefined) return String(year.start_date).slice(0, 10);

  const [company] = await backend.select<{ fiscal_country: string }>({
    table: 'companies',
    columns: ['fiscal_country'],
    where: [{ column: 'id', op: 'eq', value: companyId }],
  });
  if (company === undefined) {
    throw new BooksError(`not_found: company ${companyId}. Either it does not exist or you are not a member of it.`);
  }
  const bounds = async (calendarYear: number): Promise<string> => {
    const [row] = await backend.rpc<{ start_date: string }>('fiscal_year_bounds', {
      p_country: company.fiscal_country,
      p_year: calendarYear,
    });
    if (row === undefined) throw new BooksError(`fiscal_year_bounds: nothing came back for ${company.fiscal_country}`);
    return String(row.start_date).slice(0, 10);
  };
  const calendarYear = Number(day.slice(0, 4));
  const opening = await bounds(calendarYear);
  return opening <= day ? opening : bounds(calendarYear - 1);
}

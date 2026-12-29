# The figures of a subscription business

A company that sells by subscription — software, maintenance, energy, rental —
reads its recurring revenue, its churn and its retention from its contracts.
The [`contracts`](../modules/contracts/README.md) module works them out; this
page says what each figure means, on which day it is read, and what it leaves
out.

Three functions answer, and everything reads them: a screen through the REST
API, an agent through the MCP server. No figure is stored and none is worked
out a second time elsewhere.

| Function | MCP tool | What it answers |
|---|---|---|
| `contracts.recurring_revenue(company, on)` | `contracts_recurring_revenue` | The annual and monthly recurring revenue on a day, and at the end of the last thirteen months |
| `contracts.churn_by_month(company, from, to)` | `contracts_churn` | Who left each month, and the revenue lost with the contracts that ended |
| `contracts.revenue_movements_by_month(company, from, to)` | `contracts_revenue_movements` | Where the monthly recurring revenue went, customer by customer, and its net retention |

They are **a projection of the contracts, before tax, not revenue in the
books**. The revenue of a period is in the ledger: `financial_analysis()`.

## What counts

- **A contract** counts on the days it is in force: from its start, or its
  signature where it names no start, to its end. A running contract with no
  end, or renewed tacitly, runs on. A draft, a contract still being agreed, a
  cancelled one and a purchase contract count nowhere.
- **A schedule** of such a contract brings `quantity × unit_price`, taken to
  twelve months: a week × 52, a month × 12, a quarter × 4, a year × 1. The
  monthly figure is the twelfth of it. A line that is invoiced once — a set-up,
  a deposit — is not recurring and is left out.
- **A customer** is the contact of the contract. Two contacts that are one
  party are two customers until they are merged.
- **A currency** is read on its own rows, never converted and never added to
  another.

## Six months, worked out

Tidewater Software sells to five customers. All pay by the month from January
2025, except where it is said:

- **Alder** has 10 seats at 40, and takes 2 more on 15 March 2026;
- **Birch** pays 300, leaves on 28 February, and comes back on 10 May at 200;
- **Cedar** pays 100, and goes to 1 080 a year on 15 April;
- **Dogwood** signs on 10 June at 600 a quarter, with a set-up of 5 000;
- **Elm** pays 50 in another currency, and so is counted as a customer below
  while its revenue is on rows of its own.

What the monthly recurring revenue did, in the currency of the company:

| 2026 | January | February | March | April | May | June |
|---|---|---|---|---|---|---|
| Start | 800 | 800 | 500 | 580 | 570 | 770 |
| New | 0 | 0 | 0 | 0 | 0 | 200 |
| Reactivated | 0 | 0 | 0 | 0 | 200 | 0 |
| Expansion | 0 | 0 | 80 | 0 | 0 | 0 |
| Contraction | 0 | 0 | 0 | 10 | 0 | 0 |
| Churned | 0 | 300 | 0 | 0 | 0 | 0 |
| End | 800 | 500 | 580 | 570 | 770 | 970 |
| Net revenue retention | 100 % | 62.5 % | 72.5 % | 71.25 % | 96.25 % | 96.25 % |

And who left:

| 2026 | January | February | March | April | May | June |
|---|---|---|---|---|---|---|
| Customers at the start | 4 | 4 | 3 | 3 | 3 | 4 |
| Customers lost | 0 | 1 | 0 | 0 | 0 | 0 |
| Customer churn | 0 % | 25 % | 0 % | 0 % | 0 % | 0 % |
| Revenue churn | 0 % | 37.5 % | 0 % | 0 % | 0 % | 0 % |
| Average revenue per customer | 266.67 | 266.67 | 290 | 285 | 256.67 | 242.5 |

On 30 June the annual recurring revenue is 11 640: 970 × 12. The set-up of
Dogwood is in its invoices and not in this figure.

`tests/mcp/subscription_figures.test.ts` writes these contracts through the
tools, invoices and amends them month after month, and holds this page to what
the functions answer.

## The movements of a month

Each customer is read twice, at the start of the month and at its end, and
falls in one line at most:

| Movement | At the start | At the end |
|---|---|---|
| New | nothing | something, and none of its sale contracts had ended before |
| Reactivated | nothing | something, and one of its sale contracts had ended before |
| Expansion | something | more: the difference |
| Contraction | something | less: the difference, as a positive amount |
| Churned | something | nothing: what it was at the start |

The end is the start plus new, reactivated and expansion, less contraction and
churned; the end of a month is the start of the next.

**Net revenue retention** takes the customers that brought a revenue twelve
months before the end of the month, and divides what they bring at the end by
what they brought then. Expansion counts; new customers do not. Above 100 %,
the customers of a year ago bring more than they did. It is empty where nobody
brought anything twelve months before.

## Churn

**Customer churn** is the share of the customers under contract on the first
day of the month who are under none once it is over. A customer who signs
another contract in the month is not lost.

**Revenue churn** is the monthly recurring revenue of the contracts that
ended in the month, over the whole on its first day. It is read by contract,
where the movements are read by customer: a customer who ends one of two
contracts is revenue lost here and a contraction there.

**Average revenue per customer** is the monthly recurring revenue on the last
day of the month over the customers who bring it in that currency.

Shares are answered to four decimals: `0.2500` is 25 %.

## The day each figure is read on

- **The end of a month, in the churn and the movements, is the day after its
  last day.** A contract that ends on 28 February has left in February.
- By the same rule, **a contract that starts on 1 March, or an amendment
  effective that day, is in the movements of February**, and in the start of
  March. One that starts on 2 March is in the movements of March.
- **The end of a month, in `recurring_revenue()`, is its last day.** A contract
  that ends on 28 February is still in the figure of February there: 800 above,
  where the movements end the month at 500.
- A customer who arrives and leaves between two of these days is in neither the
  movements nor the churn. The invoices are in the books all the same.

## Prices that change

Record a change with `contracts.amend()` (`contracts_amend`), which says from
when it holds. A quantity, a price or a rhythm is then read, on a day before
the change, as the latest amendment effective by that day wrote it, else as it
was invoiced by that day. So a customer who goes from 100 a month to 1 080 a
year is at 100 a month until the day it does, and at 90 from then on.

Two cases read the new value for the past as well:

- a schedule edited in place, by `contracts.upsert_schedule()`: that is the
  correction of a mistake, and leaves no date;
- a first amendment on a schedule that had invoiced nothing yet through
  `contracts.issue_due()`, as after contracts brought in from elsewhere: nothing
  in the installation says what it was before.

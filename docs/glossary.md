# Glossary — one word per thing

A few words of Ekwo OS name more than one thing, or one thing under several
names. This page says which word means what, so that a person, an agent and
the code read the same thing into it. Where a name of the schema, the MCP
server or the command line still says it otherwise, the rename is announced
in [the names that change before 1.0](releasing.md#words-with-one-meaning),
and the old name keeps working until then.

## Statement

Three different things carry the word. Always say which one.

| Say | What it is | Where |
|---|---|---|
| **bank statement** | The file a bank sends for one account and one period — CAMT.053, CODA, CFONB 120, CSV — and its lines, before and after they are booked. | `bank_statements`, `bank_statement_lines`; MCP `import_bank_statement`, `settle_from_bank_statement`; `ekwo import camt.053 …`, `ekwo match` |
| **financial statement** | A balance sheet or an income statement of a period, on a scheme of the country pack or of the generic framework. | `financial_statement()`, `statement_templates`; MCP `list_financial_statements`, `financial_statement`; `ekwo financial-statement` |
| **statement of account** | Every posted line of one customer or supplier over a period, the balance carried forward and the balance it runs to. | `statement_of_account()`; MCP `statement_of_account`; `ekwo contact statement` |

## The periodic tax declaration

One thing, the declaration a company makes every period of the tax it
collected and paid, is called a **tax return** — a VAT return, a GST return
or a sales tax return depending on the country. Three other words name the
parts around it, never the return itself.

| Say | What it is | Where |
|---|---|---|
| **tax return** | The boxes of a period, computed from what was posted. Recomputed at every call. | `tax_return()`; MCP `tax_return`, prompt `prepare_tax_return`; `ekwo tax-return` |
| **form** | The layout of a return a pack declares: its boxes, its cadence, the territory it is filed in. | `tax_return_forms`, `tax_return_form_boxes`; `tax_report.json` in a pack |
| **filing** | One return of one period as it was prepared and then filed: its frozen boxes, its state, its reference, its deposits. | `tax_filings`, `tax_filing_boxes`, `prepare_filing()` |

"Declaration" is the plain-language word for a tax return in prose addressed
to a person; it names no object of its own.

## Others

| Say | What it is |
|---|---|
| **company** | One set of books, with its own chart, journals, taxes and financial years. An installation holds several. |
| **financial year** | The twelve months (or the period the company chose) its accounts are closed on: `fiscal_years`. A report asked without dates reads the year that holds today, from its first day to today. |
| **pack** | The rules of one country as data — chart of accounts, taxes, forms, financial statements — under `packs/<cc>/`. |
| **socle** | The core of the schema — companies, ledger, documents, taxes, reports — in the schema `ekwo` ([decision 0090](decisions/0090-the-socle-has-its-own-schema.md)), as opposed to a module in its own schema. |
| **today** | The UTC date, the day the database calls `current_date` on Supabase: `today()` of `@ekwo-ai/core`. |

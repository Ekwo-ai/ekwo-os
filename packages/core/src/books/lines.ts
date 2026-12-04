/**
 * Lines that name nobody, or nothing: who they could be, and naming one.
 *
 * Books brought in line by line arrive with open items on the receivable and
 * payable accounts that name no contact. `suggest_line_contacts()` scores
 * them the way a statement line is scored and `set_line_contact()` names one,
 * once, and learns from it (decision 0070). The candidates, the scores and the
 * refusals are the schema's; this file asks for them and puts each line's
 * candidates under it.
 *
 * Invoices brought in by a connector arrive issued, their lines naming no
 * product. `set_line_product()` names the product of one, once, and
 * `set_line_products()` does it pair by pair in one call (decision 0101).
 */

import type { Backend, Row } from './backend.js';
import { money, moneyFields } from './format.js';
import { only } from './shared.js';

export interface SuggestLineContactsArgs {
  company_id: string;
  /** The lines to ask about. Left out: every open third-party line of the company that names nobody. */
  line_ids?: string[] | undefined;
}

export interface SetLineContactArgs {
  line_id: string;
  contact_id: string;
}

export interface SetLineProductArgs {
  line_id: string;
  product_id: string;
}

export interface SetLineProductsArgs {
  pairs: SetLineProductArgs[];
}

/** One pair of `set_line_products()`, as it was answered. */
export interface LineProductAnswer {
  line_id: string;
  product_id: string;
  named: boolean;
  /** The sentence the database refused the pair with; null when it was named. */
  refusal: string | null;
}

/**
 * The pairs `setLineProducts()` sends in one call. Each pair is a short
 * subtransaction; a thousand stays well inside the time a request is given,
 * and eighteen thousand are eighteen calls rather than eighteen thousand.
 */
export const LINE_PRODUCTS_PER_CALL = 1000;

/** One candidate for one line, as `suggest_line_contacts()` answers it. */
export interface LineContactCandidate {
  contact_id: string;
  name: string;
  score: number;
  method: string;
  because: string;
  alternatives: number;
}

/**
 * The candidates of each line, best first, with the label, the amount and the
 * account of the line beside them so a person can judge. A line nothing points
 * at is not listed.
 */
export async function suggestLineContacts(backend: Backend, args: SuggestLineContactsArgs): Promise<unknown> {
  const found = await backend.rpc<Row>('suggest_line_contacts', {
    p_company_id: args.company_id,
    ...(args.line_ids === undefined ? {} : { p_line_ids: args.line_ids }),
  });

  const byLine = new Map<string, LineContactCandidate[]>();
  for (const row of found) {
    const id = String(row['line_id']);
    const candidates = byLine.get(id) ?? [];
    candidates.push({
      contact_id: String(row['contact_id']),
      name: String(row['name']),
      score: Number(row['score']),
      method: String(row['method']),
      because: String(row['because']),
      alternatives: Number(row['alternatives']),
    });
    byLine.set(id, candidates);
  }

  const ids = [...byLine.keys()];
  const facts =
    ids.length === 0
      ? []
      : await backend.select<Row>({
          table: 'entry_lines',
          columns: ['id', 'name', 'debit', 'credit', 'account_id', 'entry_id'],
          where: [{ column: 'id', op: 'in', value: ids }],
        });
  const factOf = new Map(facts.map((fact) => [String(fact['id']), fact]));

  const lines = ids.map((id) => {
    const fact = factOf.get(id) ?? {};
    const side = Number(fact['debit'] ?? 0) > 0 ? 'debit' : 'credit';
    return {
      line_id: id,
      label: fact['name'] ?? null,
      side,
      amount: money(fact[side]),
      account_id: fact['account_id'] ?? null,
      entry_id: fact['entry_id'] ?? null,
      candidates: byLine.get(id) ?? [],
    };
  });
  return {
    lines,
    count: lines.length,
    note: 'Nothing is named by a suggestion. A candidate whose alternatives is more than 1 shares its evidence with other contacts and is a question, not an answer. set_line_contact names a line once, after the user has chosen.',
  };
}

/** Names the line through `set_line_contact()`, which refuses by name and learns from it. */
export async function setLineContact(backend: Backend, args: SetLineContactArgs): Promise<unknown> {
  const line = only(
    moneyFields(
      await backend.rpc<Row>('set_line_contact', { p_line_id: args.line_id, p_contact_id: args.contact_id }),
      ['debit', 'credit', 'balance', 'matched_amount', 'amount_currency', 'box_amount'],
    ),
    `line ${args.line_id} was not named`,
  );
  return {
    entry_line: line,
    note: 'The line names its contact now, and keeps it: a posted counterparty is corrected by reversing the entry. The label was learned as a motif of the contact, and the act is in the audit trail.',
  };
}

/** The columns of a document line the naming answers with: which line, and what it names now. */
function namedLine(row: Row): Row {
  return {
    id: row['id'],
    document_id: row['document_id'],
    sequence: row['sequence'],
    name: row['name'],
    product_id: row['product_id'],
  };
}

/** Names the product of an issued line through `set_line_product()`, which refuses by name. */
export async function setLineProduct(backend: Backend, args: SetLineProductArgs): Promise<unknown> {
  const line = only(
    await backend.rpc<Row>('set_line_product', { p_line_id: args.line_id, p_product_id: args.product_id }),
    `line ${args.line_id} was not named`,
  );
  return {
    document_line: namedLine(line),
    note: 'The line names its product now, and keeps it: product_report() counts it. Nothing else of the line, the document or its entry moved, and the act is in the audit trail.',
  };
}

/**
 * Names the product of many issued lines, each pair answered on its own: named,
 * or refused with the sentence `set_line_product()` gave. A refusal undoes its
 * own pair and nothing else. The pairs go `LINE_PRODUCTS_PER_CALL` at a time.
 */
export async function setLineProducts(backend: Backend, args: SetLineProductsArgs): Promise<unknown> {
  const answers: LineProductAnswer[] = [];
  for (let start = 0; start < args.pairs.length; start += LINE_PRODUCTS_PER_CALL) {
    const pairs = args.pairs.slice(start, start + LINE_PRODUCTS_PER_CALL);
    const rows = await backend.rpc<Row>('set_line_products', {
      p_line_ids: pairs.map((pair) => pair.line_id),
      p_product_ids: pairs.map((pair) => pair.product_id),
    });
    for (const row of rows) {
      answers.push({
        line_id: String(row['line_id']),
        product_id: String(row['product_id']),
        named: row['named'] === true,
        refusal: row['refusal'] === null || row['refusal'] === undefined ? null : String(row['refusal']),
      });
    }
  }
  const named = answers.filter((answer) => answer.named).length;
  return {
    pairs: answers,
    named,
    refused: answers.length - named,
    note: 'Each pair is answered on its own: a refused pair names nothing and leaves the others named. A line already named is refused with line_has_product, so running the same pairs again names only what was left.',
  };
}

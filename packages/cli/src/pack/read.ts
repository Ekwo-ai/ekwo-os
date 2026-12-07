/**
 * Reading a pack: the files, the CSV, and what the schema says about them.
 *
 * A pack is `packs/<cc>/`: a manifest, a chart of accounts as CSV, taxes as
 * JSON, and — accepted here, compiled later — the declaration boxes, the
 * financial statements and the translations. Nothing in it executes.
 */

import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCOUNT_TYPES, INVOICE_LABEL_KEYS, internalGroup, today, type AccountType } from '@ekwo-ai/core';
import { validate, type Issue } from './schema.js';
import { ruleCatches, ruleTakes } from './rules.js';
import { resolveInheritedStatements, type InheritableFramework } from './inherit.js';
import { analysisReferences, analysisSources, normaliseAnalysis, type PackAnalysis } from './analysis.js';
import {
  applyCorporateTaxLabels,
  corporateTaxLabelKeys,
  corporateTaxReferences,
  corporateTaxSources,
  normaliseCorporateTax,
  type PackCorporateTax,
} from './corporate-tax.js';
import { normaliseTurnoverTax, turnoverTaxReferences, turnoverTaxSources, type PackTurnoverTax } from './turnover-tax.js';
import { normaliseVatSchemes, vatSchemeReferences, vatSchemeSources, type PackVatSchemes } from './vat-schemes.js';
import { taxCodes, TREATMENT_CODES, type TaxCodes, type VatRegime } from './vat-codes.js';
import {
  euVatScopeOf,
  readTerritories,
  territoryOf,
  territoryWithin,
  type PackReference,
  type Territory,
} from './territories.js';

/**
 * The chart a pack has when it declares none, and the name of the framework
 * pack. Both are mechanism words: `default` is not a country and `generic` is
 * not a language — a pack says its chart is called PCMN, in its own data.
 */
export const DEFAULT_CHART = 'default';
export const GENERIC_PACK = 'generic';

/**
 * One text of a pack's source register.
 *
 * The register is where a link lives, and the only place: a tax, a box of the
 * declaration or a sentence of an invoice writes the article it claims in its
 * own `legal_reference` and names the key of the text that article is in. So a
 * publisher that reorganises its site is one line of the pack to change, and a
 * reviewer opening a pack has the reading list before they have read a rule.
 *
 * Nothing here is a copy of the text. A pack says where the law is, never what
 * it says: a quotation ages without anybody noticing, and a country pack that
 * carried one would be a second, unversioned edition of a statute.
 */
export interface PackSource {
  /** How the rest of the pack names this text. Unique inside one register. */
  key: string;
  title: string;
  /** Who publishes it officially — the half of a source a link cannot carry. */
  publisher: string;
  /** Absolute, https, and a permanent identifier wherever the publisher has one. */
  url: string;
  /** The day somebody opened it. What says how old the reading is. */
  consulted_on: string;
  /** law | regulation | form | standard | portal | guidance. */
  kind: string;
  /**
   * True on the one entry that publishes the list an exemption reason code of
   * this country comes from — BT-121, outside the common system of VAT, where
   * the VATEX list of EN 16931 does not reach.
   *
   * At most one entry of a register carries it, and it has to be a `standard`,
   * because a code list is one. It exists because the opposite is not true: a
   * `standard` is "a technical norm or code list", so FRS 102 and the FASB
   * Accounting Standards Codification are `standard` entries too, and reading
   * the first of them as this list authorised a reason code on any tax of the
   * pack in declaration order.
   */
  reason_codes?: boolean;
}

/**
 * What a manifest says about who stands behind a pack.
 *
 * `sources` holds the register above and — for a pack written before it —
 * bare strings, which are titles with nowhere to read them. Both are accepted
 * so that a community pack goes on compiling; `ekwo pack check` warns on the
 * string, and a pack that is not `community` has to carry at least one entry
 * of the register.
 */
export interface PackCertification {
  status: string;
  by?: string | null;
  on?: string;
  sources?: (string | PackSource)[];
  /** What a `proven` pack was proven on. See `PackEvidence`. */
  evidence?: PackEvidence[];
}

/**
 * One comparison between what Ekwo OS computed from a real company's imported
 * books and what that company filed and the administration accepted.
 *
 * It names the kind of filing and never the company: no name, no registration
 * number, no amount that would identify it. A scope that could not be compared
 * is written down as `not_tested` rather than left out, because what a proof
 * did not cover is half of what it says.
 */
export interface PackEvidence {
  /** What was compared, in snake_case: `financial_statements`, `vat_return`… */
  scope: string;
  result: 'reproduced' | 'partly_reproduced' | 'not_tested';
  /** The financial year, by the calendar year it ends in. */
  fiscal_year: number;
  /** The kind of filing, as the country names it. */
  filing: string;
  /** One plain sentence: what matched, what did not and why. */
  summary: string;
  checked_on: string;
}

/** The register of a pack: the entries, with the deprecated bare titles dropped. */
export function sourcesOf(certification: PackCertification | null | undefined): PackSource[] {
  return (certification?.sources ?? []).filter(
    (source): source is PackSource => typeof source !== 'string',
  );
}

/**
 * Which VAT the country of a pack levies, as the three code lists see it.
 *
 * Two of those lists are the European Union's — EN 16931 is a European standard and the
 * VATEX list is published by the European Commission — so whether a pack may
 * carry a code from them is a question about its country. The answer is a row
 * of `territories`, read from the seed the database reads, and never a country
 * written into this repository's code.
 *
 * **The day is the pack's `released_at`, not today.** A pack is a transcription
 * of a country's law, and `released_at` is the day it says that transcription
 * is true; it is in the manifest, it is inside the pack's checksum, and asking
 * it makes `ekwo pack check` answer the same thing about the same commit for
 * ever. Today would not: a pack that passes in the morning and fails in the
 * evening with nothing committed in between is the one thing a check must
 * never be, and the day a State acceded or left is exactly when it would
 * happen. A tax's own `valid_from` would be worse still — the taxes of a pack
 * span decades, so one pack would speak two regimes at once and a British rate
 * of 1994 would be asked for a VATEX code from a list that did not exist. A
 * pack whose manifest names no day falls back on today, because a pack that
 * does not say when it speaks of is speaking of now.
 *
 * **A table that says nothing is not a table saying no.** `eu_vat_scope_of()`
 * answers `none` for a code it does not carry, which is right for its own
 * question — a supply to a place the European Union has never heard of is not an
 * European Union one. It is not right for this one. Every refusal below
 * *narrows* what a pack may say, and narrowing on the strength of a missing
 * row would refuse a valid pack for a country somebody has not added to the
 * reference data yet. So a country the table carries no row for is held to the
 * table as published — the European Union's — and the gap is closed where it belongs:
 * `tests/territories.test.ts` refuses a pack of this repository whose country
 * is not in `territories`, and the test beside it says the same of the seed the
 * CLI reads.
 *
 * `full` and nothing else counts as being in the system **for a pack**. The
 * third value, `goods`, is Northern Ireland, and it is not a fact about a pack
 * at all: the European Union's rules reach goods there and not services, so half the
 * table applies and which half depends on the tax. A pack whose country is
 * such a territory is therefore still held to the rules of a country outside
 * the system, which refuses a code rather than accepting a wrong one — and a
 * *tax* that names the territory it applies in is judged on that territory
 * instead, by `regimeOfTerritory` below.
 *
 * **Whether BT-151 is read is a second question, and the manifest answers the
 * other half of it.** The category codes are UNCL5305, a UN/CEFACT list, and
 * they hold wherever a pack is; being *asked* for one is about whether an
 * invoice governed by the standard exists. Inside the common system it does.
 * Outside it, it does where the pack declares an e-invoicing profile —
 * `peppol-bis-3`, `factur-x-en16931`, `xrechnung`, a PINT — every one of which
 * is built on the semantic model of EN 16931 and carries the field. Where the
 * pack declares neither, as the first pack of a country with no value added
 * tax did, nothing reads BT-151 and nothing demands it.
 *
 * **Which list a reason code may come from is named by the entry itself.**
 * `reasonList` was the title of the first entry of the register whose `kind`
 * was `standard`, and `standard` covers a code list *and* an accounting
 * standard, so a pack naming FRS 102 or the FASB Codification was silently
 * declaring a list of exemption reason codes. An entry now says so with
 * `reason_codes`, at most one per pack, and `sourceRegister` refuses the rest.
 */
export async function vatRegime(manifest: Manifest, root?: string): Promise<VatRegime> {
  const territories = await readTerritories(root ?? repoRootDir());
  const released = manifest.released_at ?? '';
  const on = /^\d{4}-\d{2}-\d{2}$/.test(released)
    ? released
    : today();
  // The entry that says it is the reason code list, and not whichever
  // `standard` was written down first: an accounting standard is a `standard`
  // too, and reading it as this one authorised a code nobody published.
  const list = sourcesOf(manifest.certification).find((source) => source.reason_codes === true);
  const reasonList = list?.title ?? null;
  const day = manifest.released_at === on ? `${on}, the day this pack speaks of` : on;
  // Every e-invoicing profile the format names is built on the semantic model
  // of EN 16931 and carries BT-151, so a pack that declares one is a pack
  // whose sellers put a category on an invoice somebody reads. A pack that
  // declares none, in a country the common system does not reach, issues no
  // invoice the standard governs and is not asked for one.
  const profile = ((manifest['einvoicing'] as { profile?: unknown } | undefined)?.profile ?? null) as
    | string
    | null;
  const hasProfile = typeof profile === 'string' && profile.trim() !== '';

  if (territoryOf(manifest.country, territories) === null) {
    return {
      commonSystem: true,
      because: `territories carries no row for ${manifest.country}, so where its VAT stands is unknown`,
      readsCategories: true,
      reasonList,
    };
  }

  const scope = euVatScopeOf(manifest.country, on, territories);
  return {
    commonSystem: scope === 'full',
    because:
      `${manifest.country} is ${scope === 'full' ? 'in' : 'outside'} the common system of VAT on ` +
      `${day} (territories gives it eu_vat_scope ${scope})`,
    readsCategories: scope === 'full' || hasProfile,
    reasonList,
  };
}

/**
 * The day a pack speaks of: its `released_at`, or today where it names none.
 *
 * Lifted out of `vatRegime` so that a tax's own territory can be asked the
 * same question on the same day. The argument for the day being the manifest's
 * and not today's is above, and it holds identically here.
 */
function packDay(manifest: Manifest): string {
  const released = manifest.released_at ?? '';
  return /^\d{4}-\d{2}-\d{2}$/.test(released)
    ? released
    : today();
}

/**
 * Which VAT reaches **one tax**, when the tax names the territory it applies
 * in.
 *
 * This is the half of Northern Ireland a pack could not have. `packs/gb/` is
 * keyed on a country the common system left on 31 December 2020, so every tax
 * in it is outside the system — and a tax that says `seller_in: "XI"` is not:
 * `eu_vat_scope` of `XI` is `goods`, which means the European Union's rules reach a
 * supply or an acquisition of goods there and nothing else. So the answer is
 * the territory's scope, narrowed by what the treatment is about:
 *
 *   `full`   in, whatever the treatment is
 *   `goods`  in exactly where `TREATMENT_CODES` marks the treatment as goods
 *   `none`   out
 *
 * The **seller's** territory decides it, because the regime asked about here
 * is the one governing the invoice the seller issues. A tax that conditions
 * only the buyer or only the place of supply is left to its pack's country,
 * which is where it was before this existed.
 */
function regimeOfTerritory(
  territory: string,
  treatment: string,
  on: string,
  territories: Territory[],
  reasonList: string | null,
  packReadsCategories: boolean,
): VatRegime {
  const scope = euVatScopeOf(territory, on, territories);
  const goods = TREATMENT_CODES[treatment]?.goods === true;
  const inside = scope === 'full' || (scope === 'goods' && goods);
  const detail =
    scope === 'goods' && !goods
      ? ', which reaches supplies of goods and not this treatment'
      : '';
  return {
    commonSystem: inside,
    because:
      `this tax applies in ${territory}, which is ${inside ? 'in' : 'outside'} the common system ` +
      `of VAT on ${on} (territories gives it eu_vat_scope ${scope}${detail})`,
    // Whether BT-151 is read is the pack's question and not the territory's:
    // a category is asked for on an invoice governed by EN 16931, which is
    // every invoice inside the system and, outside it, every invoice of a pack
    // that declares an e-invoicing profile. A tax whose territory is inside
    // the system is asked for one either way.
    readsCategories: inside || packReadsCategories,
    reasonList,
  };
}

export interface PackAccount {
  code: string;
  parent: string | null;
  type: string;
  reconcilable: boolean;
  name: string;
  sequence: number;
}

export interface PackPosting {
  /**
   * `base` is the line itself and `tax_on_base` is the share of the tax that
   * is not recoverable; neither carries an account, because both land on the
   * account the document line names.
   */
  type: 'base' | 'tax' | 'tax_on_base';
  factor: number;
  account: string | null;
  /**
   * The box the posting is known by: the first of `boxes`, and null when it
   * reports to none. It is what the natural key of a posting is read on, and
   * what a reader that knows nothing of several boxes still sees.
   */
  box: string | null;
  /**
   * Every box this one amount is printed in. One box is the ordinary case;
   * several is a form that prints the same figure in boxes no total can
   * derive from one another — box 6.1 inside box 6 inside box 1 on the
   * Estonian KMD, box 6 beside box 7 on the British VAT Return. `box` is
   * `boxes[0]`, and an empty list means the posting reports nowhere.
   */
  boxes: string[];
  box_factor: number;
  /** Declaration form the box belongs to. Defaults to the pack's periodic return. */
  report: string | null;
  sequence: number;
}

export interface PackTax {
  code: string;
  name: string;
  description: string | null;
  /** vat | gst | sales_tax | withholding | other. A label for the reports. */
  kind: string;
  amount_type: string;
  rate: number;
  scope: string;
  treatment: string;
  valid_from: string;
  valid_to: string | null;
  legal_reference: string | null;
  /** Key of the register entry where that reference can be read. Null where the pack names none. */
  source: string | null;
  vat_category: string | null;
  exemption_code: string | null;
  /** False when the buyer never gets the tax back. */
  recoverable: boolean;
  /** The unit price already holds the tax. */
  price_include: boolean;
  /**
   * The taxable base of this tax contains the tax itself: on a net amount N
   * at rate r the tax is N x r / (100 - r), on a price that holds it the
   * price x r / 100. The rate stays the rate of the law (decision 0077).
   * Null where the tax does not say, which is false — kept apart so that the
   * compiler knows whether the pack spoke of it at all.
   */
  base_includes_tax: boolean | null;
  /**
   * What this tax turns on that the ledger cannot see, from a closed
   * vocabulary. What the question is, never how to answer it: no value, no
   * operator, no expression — the article that sets a threshold or prescribes
   * a certificate is the one in `legal_reference`.
   */
  conditions: string[];
  /** ISO 3166-2 with the country prefix, for a tax levied by a state. */
  jurisdiction: string | null;
  /**
   * Where the parties have to be for this tax to apply: `applies_when` of the
   * pack, flattened. Each is a code of `territories`, or null where the tax
   * says nothing about that party.
   */
  applies_seller_territory: string | null;
  applies_buyer_territory: string | null;
  applies_supply_territory: string | null;
  /**
   * Where the supply has to lie against the seller's territory:
   * `applies_when.supply_vs_seller`, `same` or `other`, or null where the tax
   * says nothing about it.
   */
  applies_supply_vs_seller: 'same' | 'other' | null;
  /** Due on collection. Compiled to a column the cash-basis engine reads. */
  cash_basis: boolean;
  /** Account the tax waits on until the invoice is paid. */
  cash_basis_transition_account: string | null;
  sequence: number;
  postings: { invoice: PackPosting[]; credit_note: PackPosting[] };
  /** Reserved for phase 1: several taxes on one line. Refused until the core carries it. */
  group?: string[];
}

/** One chart of accounts of a country, and the accounts it holds. */
export interface PackChart {
  code: string;
  name: string;
  name_i18n: Record<string, string>;
  /** File the accounts were read from, relative to the pack directory. */
  file: string;
  accounts: PackAccount[];
  is_default: boolean;
  audience: string | null;
  /** Codes of the statements this chart reports on. */
  statements: string[];
  certification: PackCertification | null;
  legal_reference: string | null;
  /** Key of the register entry where that reference can be read. */
  source: string | null;
}

/** One rule bringing accounts of a chart to a line of a statement. */
export interface PackStatementRule {
  kind: 'code_range' | 'code_prefix' | 'account_type' | 'account_code';
  code_from: string | null;
  code_to: string | null;
  account_type: string | null;
  side: 'debit' | 'credit' | 'any';
  sequence: number;
}

/** One line of a financial statement. */
export interface PackStatementLine {
  code: string;
  parent: string | null;
  name: string;
  sequence: number;
  sign: 1 | -1;
  /**
   * Whether the line wrote `sign` itself, as opposed to taking the 1 every
   * line reads with. The checker needs the difference: a total that declares
   * `"sign": 1` is saying something about a total that a total cannot say,
   * and it is worth telling its author so while they are writing the pack.
   */
  declares_sign: boolean;
  is_total: boolean;
  plus: string[];
  minus: string[];
  xbrl: string | null;
  legal_reference: string | null;
  /** Key of the register entry where that reference can be read. */
  source: string | null;
  rules: PackStatementRule[];
}

/** `statements.json`: the financial statements of a pack. */
export interface PackStatement {
  code: string;
  kind: string;
  framework: string | null;
  /**
   * Taxonomy the `xbrl` fact keys of this statement are written against, as
   * `name:version` — `nbb-cbso:26.0`. The format library that reads the keys
   * carries the table of one version; against another, a key resolves onto a
   * different line and nothing says so.
   */
  taxonomy: string | null;
  name: string;
  valid_from: string;
  valid_to: string | null;
  legal_reference: string | null;
  /** Key of the register entry where that reference can be read. */
  source: string | null;
  /** Chart this statement belongs to, or null for every chart of the country. */
  chart_code: string | null;
  /**
   * A balance sheet's answer to where the result of the year in progress
   * stands before the close: on a line that also takes other balances
   * (`combined`), which then shows it as a sub-line of its own, or on a line
   * that is the result alone. Null on any other statement, and on a balance
   * sheet that has not decided — which `ekwo pack check` refuses.
   */
  result_in_progress: 'combined' | 'alone' | null;
  /** The label of that sub-line, in the language of the pack. Null unless combined. */
  result_in_progress_name: string | null;
  lines: PackStatementLine[];
}

/** One box of a declaration form. A total carries the lists it is added from. */
export interface PackReportBox {
  box: string;
  kind: 'base' | 'tax' | 'total';
  name: string;
  sequence: number;
  /**
   * Where the administration prints this box, when that is not where the pack
   * declares it. Null means the same as `sequence`.
   *
   * The two were one field until a third pack paid for it: an eCDF subtotal
   * prints above the boxes it adds up, and CDTFA-401-A prints line 11 on page
   * one and computes it from the sections on page three. A pack had to spend
   * its one ordering field on the evaluator, and the form's own order was
   * lost. The evaluation order is the dependencies and is neither of these.
   */
  print_sequence: number | null;
  plus: string[];
  minus: string[];
  /**
   * Percentage of `rate_of` this box comes to. The other way a box is
   * computed, for a form that states a line as a multiplication in words.
   * Null on every box that is a list, which is most of them.
   */
  rate: number | null;
  /** The box `rate` is applied to, bare or qualified with its kind. */
  rate_of: string | null;
  floor_zero: boolean;
  hidden: boolean;
  xml_element: string | null;
  legal_reference: string | null;
  /** Key of the register entry where that reference can be read. */
  source: string | null;
  /**
   * The boxes of the form named by `reads_postings_of` this box adds up, on a
   * form that reads the postings of another one: line 5A of an annual return
   * is what the monthly return printed in its line 08 over the year. Empty on
   * every box of a form that reads its own postings, which is nearly all.
   */
  from: string[];
  /**
   * What the box holds when it is read from somewhere other than the ledger,
   * from a closed vocabulary: `instalments_paid`, what the company paid on
   * account of this declaration; `instalments_due`, what it owed on account,
   * paid or not. Null on every box summed from the ledger or computed.
   */
  reads: 'instalments_paid' | 'instalments_due' | null;
}

/** One sentence a country requires on an invoice, and when it applies. */
export interface PackMention {
  code: string;
  /** One of the nine conditions of the closed vocabulary. */
  applies_when: string;
  text: string;
  text_i18n: Record<string, string>;
  sequence: number;
  valid_from: string;
  valid_to: string | null;
  legal_reference: string | null;
  /** Key of the register entry where that reference can be read. */
  source: string | null;
}

/**
 * One word of an invoice as the law of the country names it — the title of
 * the document, what an identifier is called — over the word of the layout
 * `@ekwo-ai/invoice-pdf` carries for every country of a language. `key` is a
 * key of its `InvoiceLabels`; the schema lists the ones a pack may name.
 */
export interface PackInvoiceLabel {
  key: string;
  /** In the pack's own language. */
  text: string;
  /** The same word in the other languages of the pack, from `i18n/`. */
  text_i18n: Record<string, string>;
  legal_reference: string;
  /** Key of the register entry where that reference can be read. */
  source: string | null;
}

/**
 * Where one rule of a country comes from.
 *
 * A tax and a box of a declaration form are rows, and each carries its own
 * `legal_reference` and `source`. A document rule is a word — `gapless_per_year`,
 * `30`, `invoice_date` — with nowhere to write either, so the citation lives
 * beside it under `documents.references` and comes back here in the same shape.
 */
export interface PackRuleReference {
  /** The article that imposes the rule. Null where the pack cites none. */
  legal_reference: string | null;
  /** Key of the register entry where that reference can be read. */
  source: string | null;
}

/** A rule of a country that cites nothing: both halves null, never absent. */
const NO_REFERENCE: PackRuleReference = { legal_reference: null, source: null };

/**
 * The `documents`, `einvoicing` and `bank` sections of the manifest, read as
 * one thing because they compile to one row: what a country requires on a
 * document, how it is exchanged, and the formats its banks speak.
 *
 * Every field is null where the pack said nothing, and null is what reaches
 * the column. There is no fallback here and there is none in the schema: a
 * legal payment term or an e-invoicing profile invented for a country that
 * has not spoken would be one country's law printed on another's invoice.
 */
/**
 * The shape a country's law gives a document number: how long it may be,
 * which characters it may be written with, and whether its series runs on
 * from one year to the next. Each field is absent where the law says nothing
 * about it. Cited by `references.numbering`, like the rest of the numbering.
 */
export interface PackNumberShape {
  max_length?: number;
  /** `letters`, `digits`, or one other character allowed, named alone. */
  characters?: string[];
  never_restarts?: boolean;
}

export interface PackDocumentRules {
  /** True where the law forbids a hole in the sequence. Null if unsaid. */
  numbering_gapless: boolean | null;
  number_format: string | null;
  /**
   * What the law prescribes about the shape of a document number, where it
   * prescribes something; null where it leaves the shape to the seller.
   */
  number_shape: PackNumberShape | null;
  legal_payment_days: number | null;
  late_payment_reference: string | null;
  /** invoice_date | delivery_date | payment_date. */
  tax_point_rule: string | null;
  /**
   * Where the three rules above come from, one citation per rule.
   *
   * Three and not one, because they are three articles of two or three
   * different texts in every country the packs cover: Belgium numbers an
   * invoice under a royal decree and counts a payment term under a law of
   * 2002, France numbers under an annex to the tax code and counts under the
   * commercial code. A single reference on the section would have had to name
   * them all in one string, and then no rule would have had one.
   */
  numbering_reference: PackRuleReference;
  payment_terms_reference: PackRuleReference;
  tax_point_reference: PackRuleReference;
  /**
   * reversal_only | unpost_if_untouched: whether a posted document may go
   * back to draft while nothing about it has left. Null if unsaid, which the
   * database reads as reversal_only — the stricter answer, not a borrowed one.
   */
  posted_edit_policy: string | null;
  /** The article that decides it, and where it is read. */
  posted_edit_policy_reference: PackRuleReference;
  einvoice_profile: string | null;
  einvoice_mandatory_from: string | null;
  /**
   * mandatory | on_request | none: whether a statute obliges companies to
   * exchange electronic invoices between themselves — from a day, when a buyer
   * entitled to ask does, or not at all. Null where the pack says nothing,
   * which is not the same as `none`: a null date then means nobody looked.
   */
  einvoice_obligation: EinvoiceObligation | null;
  /** The text that makes the profile obligatory, and where it is read. */
  einvoice_reference: PackRuleReference;
  /**
   * The fiscalisation regime of the country — the chained record the
   * invoicing software leaves for every invoice it issues, or the data it
   * reports — as the pack declares it, or null where the country has none.
   */
  einvoice_fiscalisation: PackFiscalisation | null;
  /** ISO 6523 ICD, four digits. */
  party_scheme: string | null;
  vat_scheme: string | null;
  /** How a bank of this country identifies an account. Null where the pack says nothing. */
  bank_account_scheme: string | null;
  bank_statement_formats: string[];
  payment_formats: string[];
  fiscal_year_default: string | null;
  mentions: PackMention[];
  /** The words of an invoice the law names, in the order the manifest gives them. */
  invoice_labels: PackInvoiceLabel[];
}

/** How the records of an invoicing system reach the tax authority. */
export type FiscalSubmissionMode = 'realtime' | 'batch' | 'none';

/** The kinds of record a fiscalisation chain holds. */
export type FiscalRecordKind = 'alta' | 'anulacion';

/**
 * A chained-record regime chains every record by a hash; a clearance regime
 * has every invoice validated by the authority before it is issued; a
 * reporting regime reports the documents' data. The last two chain nothing.
 */
export type FiscalRegimeKind = 'chained' | 'clearance' | 'reporting';

/** An annual turnover or revenue, as the law states it. */
export interface PackTurnover {
  amount: number;
  currency: string;
}

/** What a clearance regime says of the authority's answer, as the pack declares it. */
export interface PackClearance {
  /** Where the verification link the invoice carries comes from: given by the authority, built by the issuer, or none. */
  verification: 'returned' | 'computed' | 'none';
  /**
   * Where `verification` is `computed`: the link by environment of the
   * authority, `{identifier}` and the `{name}` of what its answer gives
   * filled in. Present only where the pack declares it.
   */
  verification_url?: {
    production: string;
    test?: string;
    legal_reference: string | null;
    source: string | null;
  };
  /** What the invoice prints of its validation, by keys of the invoice labels. Present only where the pack declares it. */
  printed?: {
    heading?: string;
    fields: { field: 'identifier' | 'validated_at' | 'reference' | 'submitted_at'; label: string }[];
  };
  /** How long after validation the issuer may cancel, as an ISO 8601 duration; null where it never may. */
  cancellation_window: string | null;
  /** How long after validation the buyer may reject, as an ISO 8601 duration; null where the buyer cannot. */
  rejection_window: string | null;
  legal_reference: string | null;
  source: string | null;
}

/** One threshold of exemption, from the day it holds until the next one's. */
export interface PackExemption {
  turnover_below: PackTurnover;
  valid_from: string;
  legal_reference: string;
  source: string | null;
}

/** One category of taxpayer and the day the obligation binds it. */
export interface PackObligationStart {
  /** Null where the law sets one date for all. */
  who: string | null;
  from: string;
  /** Present only where the pack sets the category by size. */
  turnover_above?: PackTurnover;
  legal_reference?: string;
  source?: string | null;
}

/**
 * `einvoicing.fiscalisation`, normalised: the record a country requires for
 * the invoices issued — chained by a hash, shown on the invoice and sent to
 * the authority, or only reported to it. The shape of the pack file, with
 * three conveniences a reader needs every time: `kind` says which of the two
 * regimes it is, `mandatory_from` is always a list (empty where the
 * obligation is only announced), and `hash.fields` always says which kind of
 * record it covers. Compiled as it is into
 * `country_defaults.einvoice_fiscalisation`.
 */
export interface PackFiscalisation {
  /** `chained` where the pack gives a hash, `clearance` where it gives `clearance`, `reporting` where it gives neither. */
  kind: FiscalRegimeKind;
  /** One entry per category of taxpayer; `who` is null where the law sets one date for all. Empty while the obligation is only announced. */
  mandatory_from: PackObligationStart[];
  /**
   * The thresholds of exemption, oldest first. Present only where the pack
   * declares one, as is `clearance`: a block compiled before either existed
   * reads the same.
   */
  exemption?: PackExemption[];
  /** What a clearance regime says of the authority's answer. Present only for `kind` clearance. */
  clearance?: PackClearance;
  /** The day an obligation is announced to start while no text in force sets it, by whom and when; null where a text is in force or nothing is announced. */
  announced_from: string | null;
  announced_by: string | null;
  announced_on: string | null;
  /** The brick that writes the record, by the key of the core's registry. */
  format: string;
  /** Null for a reporting regime: nothing is chained. */
  hash: {
    algorithm: string;
    code: string | null;
    encoding: string | null;
    separator: string | null;
    /** The ordered fields the hash covers, by kind of record; `*` where one list covers every kind. */
    fields: Partial<Record<FiscalRecordKind | '*', string[]>>;
    legal_reference: string | null;
    source: string | null;
  } | null;
  qr: {
    url: string | null;
    services: { modes: FiscalSubmissionMode[]; environment: 'production' | 'test'; url: string }[];
    parameters: string[];
    standard: string | null;
    error_correction: string;
    size_mm: { min: number; max: number };
    quiet_zone_mm: { min: number; recommended: number | null } | null;
    label: string | null;
    legal_reference: string | null;
    source: string | null;
  } | null;
  mention: {
    text: string;
    alternatives: string[];
    /** Empty: every mode. */
    modes: FiscalSubmissionMode[];
    legal_reference: string | null;
    source: string | null;
  }[];
  submission: {
    mode: FiscalSubmissionMode;
    modes: FiscalSubmissionMode[];
    batch_max: number | null;
    interval_seconds: number | null;
    retry_seconds: number | null;
    /** Who carries the records to the authority, where the law names it. */
    channel: string | null;
    /** The periods a batch is sent for, by category of taxpayer and kind of data; empty where the law sets none. */
    cadence: FiscalCadence[];
    legal_reference: string | null;
    source: string | null;
  };
  events: {
    summary_every_hours: number;
    modes: FiscalSubmissionMode[];
    legal_reference: string | null;
    source: string | null;
  } | null;
  /** What a reporting regime reports and who reports it; empty where the pack does not say. */
  reported: { what: string; by: ('supplier' | 'customer')[]; legal_reference: string | null; source: string | null }[];
  /** By code of a tax of this pack, the attributes handed to the brick on that tax's row. */
  tax_attributes: Record<string, Record<string, string>>;
  /**
   * The attributes handed to the brick on every line, where the books record
   * nothing the brick can read them from and the format's own list has an
   * entry for whatever is not one of its named cases. Present only where the
   * pack declares it, so a block that declares none compiles as before.
   */
  line_attributes?: Record<string, string>;
  legal_reference: string;
  source: string;
}

/** One period of a batch regime: who sends what, for which period, due when. */
export interface FiscalCadence {
  who: string;
  data: string;
  period: 'day' | 'week' | 'ten_days' | 'month' | 'two_months' | 'quarter' | 'half_year' | 'year';
  due: { rule: 'days_after_period' | 'month_after_period_from_day'; days: number | null; day: number | null };
  legal_reference: string | null;
  source: string | null;
}

/** Whether a statute makes a country's e-invoicing profile obligatory between companies. */
export type EinvoiceObligation = 'mandatory' | 'on_request' | 'none';

/**
 * When a form is due, as a rule rather than a date.
 *
 * Two shapes that produce a date, and one that says why there is none.
 * `day_of_month_after_period` is Belgium's twentieth and Estonia's;
 * `last_day_of_month_after_period` is California's quarterly return and, with
 * `plus_days`, the United Kingdom's month and seven days. `depends_on_taxpayer`
 * is a schedule that depends on *who* is filing rather than on *what period* —
 * France assigns the day from the taxpayer's place of filing, legal form and
 * registration number — and it carries the text that assigns the day and no
 * day at all, which is better than a date that is wrong for most filers and
 * better than a silence that reads like a text nobody opened.
 */
export interface PackDeadline {
  rule: 'day_of_month_after_period' | 'last_day_of_month_after_period' | 'depends_on_taxpayer';
  day: number | null;
  plus_days: number | null;
  /**
   * Months added to the end of the period before the rule is read, for a day
   * several months after it: the last day of the seventh month after the
   * close of a financial year is `last_day_of_month_after_period` with 6.
   * Null for none, the month that follows the period.
   */
  months: number | null;
  legal_reference: string;
  source: string | null;
  /**
   * The day the tax of the period is paid, where it is not the day the form
   * is filed — Zimbabwe's 15th beside a return due on the 10th. The same two
   * rules that produce a date; the text that sets it is `legal_reference`,
   * which cites both. Null where the pack names one day for both.
   */
  payment: PackPaymentDeadline | null;
}

/** The day the tax of a period is paid, as a rule rather than a date. */
export interface PackPaymentDeadline {
  rule: 'day_of_month_after_period' | 'last_day_of_month_after_period';
  day: number | null;
  plus_days: number | null;
}

/**
 * The unit a form is filed in, where it is coarser than the currency.
 *
 * California's CDTFA-401 prints "please round cents to the nearest whole
 * dollar" over a ledger kept in cents: `unit` 1. A power of ten, always with
 * the text that sets it. The ledger and `vat_return()` keep the cents; the unit
 * applies to the figures frozen by `prepare_filing()`.
 */
export interface PackRounding {
  unit: number;
  legal_reference: string;
  source: string | null;
}

/**
 * What a declaration form is to the companies that file it, from a closed
 * vocabulary. `periodic` is the return filed every month, quarter or year that
 * the ledger's tax lines are posted for, and the one `companies.vat_period`
 * mirrors; a pack carries at most one. `annual` is a return filed once a year
 * beside it or instead of it, under a scheme that says so. `obligation` is a
 * form the companies of the country file without a cadence of its own — every
 * one, or those `filed_by` names; the deposit of the annual accounts, a yearly
 * listing — often without boxes; its
 * periods start in the month it names or, where it names none, in the month
 * the company's financial year starts.
 */
export const REPORT_ROLES = ['periodic', 'annual', 'obligation'] as const;
export type PackReportRole = (typeof REPORT_ROLES)[number];

/**
 * Who among the companies of the country files an obligation, from a closed
 * vocabulary of what a company records: `vat_identified` is a company that
 * records a VAT number. Absent, every company files it.
 */
export const REPORT_FILERS = ['vat_identified'] as const;
export type PackReportFiler = (typeof REPORT_FILERS)[number];

/** One declaration form of `tax_report.json` and its boxes. */
export interface PackReport {
  code: string;
  name: string;
  /** `periodic` unless the pack says otherwise, which a single-form pack never has to. */
  role: PackReportRole;
  /**
   * The form whose postings this one reads, or null where it reads its own.
   * The taxes of a pack post for one form; an annual return that restates
   * the year does not get a second set of postings, it names the form whose
   * boxes it adds up and, box by box, which ones (`from`).
   */
  reads_postings_of: string | null;
  /**
   * The cadences this form is filed on, from the shortest to the longest:
   * month, bimonth, quarter, four_month, half_year, year.
   *
   * A list because a country may file one set of boxes on more than one
   * cadence, and because the single value it replaced had no honest answer
   * for the country that files three: the word `month_or_quarter` was two
   * cadences pretending to be one, and there was no `month_or_quarter_or_year`
   * to invent next. A pack written before the list still says
   * `"period": "month_or_quarter"`, and that is read as the two it names.
   */
  periods: string[];
  /**
   * The cadence this form is filed on unless the company has asked for
   * another, or null where the law gives no single answer.
   *
   * It sits on the form and not on the country because the proposal is about a
   * declaration: a country proposing one cadence can only ever be speaking
   * about one of the several declarations a company files, and the moment a
   * company records a cadence per form the proposal has to be per form too. A
   * pack written before the move says it in `defaults.vat_period`, which is
   * still read and no longer written.
   */
  period_default: string | null;
  valid_from: string;
  valid_to: string | null;
  legal_reference: string | null;
  /** Key of the register entry where that reference can be read. */
  source: string | null;
  /** When the form is due, or null where the pack says nothing about it. */
  deadline: PackDeadline | null;
  /** The unit its figures are filed in, or null for the currency's own decimals. */
  rounding: PackRounding | null;
  /**
   * The file this form is deposited as, by the name of the brick that writes
   * it — `vat-consignment` for the Belgian XML Intervat takes. Null where no
   * brick writes it yet, which is most of them: a form nobody can write is
   * still a form a company files by hand on a portal.
   */
  file_format: string | null;
  /**
   * How the accountants of the country name the form in a few words, in its
   * language — "TVA CA3" beside "Déclaration de TVA 3310-CA3". Read on the
   * portal or the notice of the administration, never made up; null where
   * the pack does not say, and a screen then shows `name`.
   */
  short_name: string | null;
  /**
   * The territory inside the country this form is filed in, where the form
   * is not the whole country's — California's return beside New York's in a
   * country with no national one. Null on a form of the whole country.
   */
  territory: string | null;
  /**
   * The month one of the form's periods starts in for every filer, 1 to 12,
   * where it is not January — New York's sales tax quarters run from March.
   * Null on a form whose periods start on 1 January, as most do.
   */
  period_anchor_month: number | null;
  /**
   * Who among the companies of the country files the form, on an
   * obligation only: `vat_identified` for a yearly listing of customers.
   * Null for every company.
   */
  filed_by: PackReportFiler | null;
  boxes: PackReportBox[];
}

/**
 * `packs/<cc>/golden/scenario.json` — one year of books, declared.
 *
 * A country pack says what its taxes are and where they post. Nothing in the
 * pack says what comes *out* of all that on a real year, so nothing in the
 * pack could be wrong in a way anyone would notice: a box that sums the wrong
 * postings and a posting that writes the wrong box agree with each other and
 * the pack still compiles. The golden scenario is the second opinion — a set
 * of documents and payments, and beside them, in their own files, the
 * declaration, the statements and the trial balance the engine makes of them,
 * to the cent.
 *
 * It proves internal coherence and nothing else, which is why every tax and
 * every box also cites its source and why the manifest carries a
 * certification status. A golden test is not a reviewer.
 */
export interface PackGolden {
  name: string;
  /** Chart the scenario installs. Null takes the pack's default. */
  chart: string | null;
  /**
   * Territory the company of the scenario is established in, where its country
   * is not precise enough. Null everywhere a country is the answer.
   */
  territory: string | null;
  language: string | null;
  fiscalYear: { name: string; start: string; end: string };
  /** The periods the declaration is filed for, in the order they are filed. */
  periods: { code: string; from: string; to: string }[];
  /** Statement codes to evaluate. Empty takes the statements of the chart. */
  statements: string[];
  contacts: PackGoldenContact[];
  documents: PackGoldenDocument[];
  payments: PackGoldenPayment[];
}

export interface PackGoldenContact {
  ref: string;
  name: string;
  type: 'customer' | 'supplier';
  country: string;
  /** Territory of the party, where the country is not precise enough. */
  territory: string | null;
  vat_number: string | null;
  auxiliary_code: string | null;
  /** Certificates the party handed over, recorded before the first document. */
  certificates: PackGoldenCertificate[];
}

/** A certificate a party of the scenario handed over: a row of `contact_tax_certificates`. */
export interface PackGoldenCertificate {
  reference: string;
  /** Territory under whose law it was given; null where it names none. */
  territory: string | null;
  valid_from: string;
  valid_to: string | null;
}

export interface PackGoldenDocument {
  ref: string;
  type: 'sale_invoice' | 'sale_credit_note' | 'purchase_invoice' | 'purchase_credit_note';
  contact: string;
  date: string;
  due_date: string | null;
  /** Territory the supply takes place in, where the buyer's is not the answer. */
  supply_territory: string | null;
  /** What this document is in the scenario for. */
  why: string;
  lines: {
    name: string;
    quantity: number;
    unit_price: number;
    discount_percent: number;
    tax: string | null;
    account: string;
  }[];
}

export interface PackGoldenPayment {
  ref: string;
  direction: 'inbound' | 'outbound';
  date: string;
  amount: number;
  contact: string;
  journal: string;
  /** `ref` of the document this settles, or null for a payment on account. */
  match: string | null;
  why: string;
}

/** One line of `fixed_assets.json`: what a kind of asset is usually depreciated over. */
export interface PackAssetCategory {
  code: string;
  name: string;
  name_i18n: Record<string, string>;
  method: string;
  duration_months: number;
  coefficient: number | null;
  prorata: string | null;
  account_type: string | null;
  sequence: number;
  legal_reference: string | null;
  /** Key of the register entry where that reference can be read. */
  source: string | null;
}

/**
 * `packs/<cc>/fixed_assets.json` — the country data of the fixed assets
 * module.
 *
 * It is read here, with the rest of the pack, rather than by the module: a
 * pack is one object with one checksum and one `ekwo pack check`, and a module
 * that read its own section would be a second reader of the same folder with
 * its own idea of what a valid pack is. What is module-specific is where the
 * compiler writes it — `supabase/seed/modules/fixed_assets/` and not the pack
 * seed.
 */
export interface PackFixedAssets {
  prorata_straight_line: string;
  prorata_declining: string;
  day_count: string;
  declining_cap_percent: number | null;
  declining_switch_to_linear: boolean;
  disposal_style: string | null;
  legal_reference: string | null;
  /** Key of the register entry where that reference can be read. */
  source: string | null;
  categories: PackAssetCategory[];
}

export type { PackCorporateTax } from './corporate-tax.js';
export type { PackVatSchemes, PackVatScheme } from './vat-schemes.js';
export type { PackAnalysis, PackAnalysisAggregate } from './analysis.js';

export interface Pack {
  /** Lower-case directory name, e.g. `be`. */
  slug: string;
  dir: string;
  manifest: Manifest;
  /** `classifications` of the manifest: the attributes of a line that hold a classification code, with their patterns. Empty where the pack declares none. */
  classifications: PackClassificationScheme[];
  /** Zones the country declares, e.g. `european-union`. Empty where it declares none. */
  zones: string[];
  /** Charts of this country, the default one first. Never empty. */
  charts: PackChart[];
  /** Accounts of the default chart. The chart a pack has when it declares only one. */
  accounts: PackAccount[];
  taxes: PackTax[];
  /** `statements.json`, with every line and rule normalised. */
  statements: PackStatement[];
  /** `analysis.json`, or null where this pack does not say what its accounts mean to an analysis. */
  analysis: PackAnalysis | null;
  /**
   * Languages this pack publishes, the language of its own files first. A
   * language the manifest declares covers every label; one that is only a
   * file under `i18n/` may be partial.
   */
  languages: string[];
  /** Every translated label of the pack, by section, by key, by language. */
  labels: PackLabels;
  /** What this country requires on a document, how it is exchanged, and its bank formats. */
  documents: PackDocumentRules;
  /** The periodic return of this pack, from `tax_report.json`. */
  report: PackReport | null;
  /**
   * Every form of `tax_report.json`, the periodic one first. One element for
   * a pack whose file holds one object, which is what every pack held before
   * a file could hold a list.
   */
  reports: PackReport[];
  /** Code of the periodic return. The default of every box. */
  reportCode: string | null;
  /** `fixed_assets.json`, or null where this country says nothing about fixed assets. */
  fixedAssets: PackFixedAssets | null;
  /** `corporate_tax.json`, or null where this country says nothing about the tax on a company's profit. */
  corporateTax: PackCorporateTax | null;
  /** `turnover_tax.json`, or null where this country has no regime where a tax on turnover replaces VAT. */
  turnoverTax: PackTurnoverTax | null;
  /** `vat_schemes.json`, or null where the pack declares no scheme and every company files as before. */
  vatSchemes: PackVatSchemes | null;
  /** `golden/scenario.json`, or null where the manifest says why there is none. */
  golden: PackGolden | null;
  /** The reason the manifest gives for carrying no golden. Null where it carries one. */
  goldenExemption: string | null;
  /** sha256 of every file of the pack, so a change is visible without a diff. */
  checksum: string;
  /** Sections the schema accepts and this release does not compile. */
  deferred: string[];
  /**
   * The source register: every text this pack was built from, with the
   * publisher that serves it and the day somebody opened it.
   *
   * Only the entries. A bare title the manifest still carries is the
   * deprecated form and reaches `warnings` instead, because a title nobody can
   * open is not a source — it is the memory of having read one.
   */
  sources: PackSource[];
  /**
   * What a reader should know and what nothing refuses over.
   *
   * A pack that keeps a bare title in its register, or one this release
   * compiles less of than the schema accepts, still builds. The difference
   * between this and an issue is whether a figure could come out wrong.
   */
  warnings: string[];
}

export interface Manifest {
  country: string;
  name: string;
  version: string;
  schema_min: string;
  seed_sequence: number;
  released_at?: string;
  certification?: PackCertification;
  defaults: {
    currency: string;
    language?: string;
    roles: Record<string, string | null | undefined>;
    journal_roles?: Record<string, string | undefined>;
    [key: string]: unknown;
  };
  /** What the country leaves untaxed in a buyer's hands, with the article; see `foreignServices`. */
  not_taxed?: { treatment: string; legal_reference: string; source: string }[];
  /** The classifications a line holds in its attributes; see `PackClassificationScheme`. */
  classifications?: { attribute: string; name: string; pattern: string; legal_reference: string; source?: string }[];
  /** Zones the country belongs to, e.g. `european-union`; each has a page under docs/zones/. */
  zones?: string[];
  /** The currency and the territories its own seed writes, where no seed file of the framework does. */
  reference?: PackReference;
  languages?: string[];
  journals: { code: string; type: string; name: string; sequence?: number }[];
  charts?: {
    code: string;
    name: string;
    accounts: string;
    default?: boolean;
    audience?: string;
    statements?: string[];
    certification?: PackCertification;
    legal_reference?: string | null;
    source?: string | null;
  }[];
  [key: string]: unknown;
}

/**
 * One classification of goods or services the country uses on its documents
 * (decision 0078): the attribute of a line or a product that holds its code
 * (`document_lines.attributes`, `products.attributes`), the anchored pattern
 * every code matches, and the article that prescribes it.
 */
export interface PackClassificationScheme {
  /** The name of the attribute, as the brick of the format reads it. Snake case. */
  attribute: string;
  name: string;
  /** Anchored, in the subset Postgres and JavaScript read alike. */
  pattern: string;
  legal_reference: string;
  source: string | null;
  sequence: number;
}

/** `packs/generic/pack.json`: a framework of statements, with no country. */
export interface FrameworkManifest {
  code: string;
  name: string;
  version: string;
  schema_min: string;
  released_at?: string;
  language?: string;
  certification?: PackCertification;
  golden?: { exempt: string };
}

/**
 * Every label of a pack in every language but its own, read from `i18n/`.
 *
 * One shape throughout: section, then the key the label belongs to, then the
 * language. It is the only place a translation lives — the rest of the pack
 * is written in `defaults.language` and carries no second wording, so a
 * contributor adding a language edits one file and a reviewer reads one file.
 */
export interface PackLabels {
  /** The country itself, by language. The one section keyed by language alone. */
  pack_name: Record<string, string>;
  /**
   * The administration of `defaults.tax_payee`, by language, with the register
   * key its name is read in. Keyed by language alone, like `pack_name`, and
   * optional in every language: the pack's own name is the fallback.
   */
  tax_payee: Record<string, { name: string; source: string }>;
  /** By chart code. */
  charts: Record<string, Record<string, string>>;
  /** By account code, across every chart. */
  accounts: Record<string, Record<string, string>>;
  /** By journal code. */
  journals: Record<string, Record<string, string>>;
  /** By tax code. */
  taxes: Record<string, Record<string, string>>;
  /** By `box|kind`, because a form may carry a base and a tax on one line. */
  tax_report_boxes: Record<string, Record<string, string>>;
  /** By `statement:line`, because two statements may both carry a line `20`. */
  statement_lines: Record<string, Record<string, string>>;
  /** By statement code: the label of the sub-line of the result of the year in progress. */
  result_in_progress: Record<string, Record<string, string>>;
  /** By legal mention code. */
  legal_mentions: Record<string, Record<string, string>>;
  /** By key of `documents.invoice_labels`. */
  invoice_labels: Record<string, Record<string, string>>;
  /** By fixed-asset category code. */
  asset_categories: Record<string, Record<string, string>>;
  /** The labels of `corporate_tax.json`: `tax`, then `parameter:`, `rule:`, `rate:` and `credit:` with a code. */
  corporate_tax: Record<string, Record<string, string>>;
}

/** A pack with no country: statements by account type, and nothing else. */
export interface FrameworkPack {
  slug: string;
  dir: string;
  manifest: FrameworkManifest;
  statements: PackStatement[];
  /**
   * `analysis.json`: the aggregates the framework reads by account type for a
   * company whose country pack defines none, or null where it carries none.
   */
  analysis: PackAnalysis | null;
  /** Why this pack carries no golden scenario. Never null: it can carry none. */
  goldenExemption: string | null;
  checksum: string;
}

export class PackError extends Error {}

/** Repository root: the folder that holds both `packs/` and `supabase/seed/`. */
export function repoRootDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(dir, 'packs')) && existsSync(join(dir, 'supabase', 'seed'))) return dir;
    dir = dirname(dir);
  }
  throw new PackError(
    'packs_not_found: `ekwo pack` builds the country packs of a checkout of the repository, ' +
      'and neither packs/ nor supabase/seed/ was found above this file. ' +
      'A published installation does not need it: the compiled seeds ship with the package.',
  );
}

export function packsDir(root = repoRootDir()): string {
  return join(root, 'packs');
}

export function seedOutputDir(root = repoRootDir()): string {
  return join(root, 'supabase', 'seed');
}

/**
 * The seed number each pack of a checkout declares, by slug.
 *
 * Read on its own, one field out of each manifest, rather than through
 * `readPack`: naming the seed file of a pack must not depend on every other
 * pack in the checkout being valid, or `ekwo pack build be` would fail because
 * somebody's work in progress next door does not compile yet.
 */
export async function declaredSeedSequences(dir = packsDir()): Promise<Map<string, number>> {
  const declared = new Map<string, number>();
  for (const slug of await listPacks(dir)) {
    const path = join(dir, slug, 'pack.json');
    if (!existsSync(path)) continue;
    const manifest = (await readJson(path)) as { seed_sequence?: unknown };
    if (typeof manifest.seed_sequence === 'number') declared.set(slug, manifest.seed_sequence);
  }
  return declared;
}

/** The packs of this repository, by directory name, alphabetically. */
export async function listPacks(dir = packsDir()): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory() && /^[a-z]{2}$/.test(e.name))
    .map((e) => e.name)
    .sort();
}

/** The published schema, read from `packs/schema/pack.1.json`. */
export async function readSchema(dir = packsDir()): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(dir, 'schema', 'pack.1.json'), 'utf8')) as Record<string, unknown>;
}

/**
 * Reads, validates and normalises one pack.
 *
 * Validation is the published schema for every document, then the three
 * things a schema cannot say: a role, a posting and a journal role must name
 * something the pack itself carries.
 */
export async function readPack(slug: string, dir = packsDir()): Promise<Pack> {
  const root = join(dir, slug);
  const schema = await readSchema(dir);
  const defs = (schema['$defs'] ?? {}) as Record<string, Record<string, unknown>>;
  const issues: Issue[] = [];
  const warnings: string[] = [];
  const deferred: string[] = [];

  const manifest = (await readJson(join(root, 'pack.json'))) as unknown as Manifest;
  issues.push(...validate(manifest, schema, schema));

  // The charts. A pack that declares none has exactly one, `default`, whose
  // accounts are in accounts.csv — which is what every pack written before
  // charts existed says, without changing a line of it.
  const declared = manifest.charts ?? [
    { code: DEFAULT_CHART, name: DEFAULT_CHART, accounts: 'accounts.csv', default: true },
  ];
  const charts: PackChart[] = [];
  for (const entry of declared) {
    const file = entry.accounts;
    if (!existsSync(join(root, file))) {
      issues.push({ path: `pack.json charts.${entry.code}`, message: `${file} does not exist` });
      continue;
    }
    const rows = parseCsv(await readFile(join(root, file), 'utf8'), `${slug}/${file}`);
    const accounts = rows.map((row, index) => {
      const account = {
        code: row['code'] ?? '',
        parent: emptyToNull(row['parent']),
        type: row['type'] ?? '',
        reconcilable: parseBoolean(row['reconcilable'], `${slug}/${file} line ${index + 2}`),
        name: row['name'] ?? '',
        sequence: parseInteger(row['sequence'], `${slug}/${file} line ${index + 2}`, (index + 1) * 10),
      } satisfies PackAccount;
      issues.push(...validate(account, defs['accounts_csv'] ?? {}, schema, `${file}[${index + 2}]`));
      return account;
    });
    charts.push({
      code: entry.code,
      name: entry.name,
      name_i18n: {},
      file,
      accounts,
      is_default: entry.default === true,
      audience: entry.audience ?? null,
      statements: entry.statements ?? [],
      certification: entry.certification ?? null,
      legal_reference: entry.legal_reference ?? null,
      source: entry.source ?? null,
    });
  }
  charts.sort((a, b) => (a.is_default === b.is_default ? a.code.localeCompare(b.code) : a.is_default ? -1 : 1));
  const accounts = charts.find((c) => c.is_default)?.accounts ?? charts[0]?.accounts ?? [];

  const rawTaxes = (await readJson(join(root, 'taxes.json'))) as unknown[];
  issues.push(...validate(rawTaxes, defs['taxes'] ?? {}, schema, 'taxes.json'));
  const taxes = rawTaxes.map((raw, index) => normaliseTax(raw as Record<string, unknown>, index));

  // One form is an object, several are a list of the same objects. The list is
  // the only new thing: each element is validated and read exactly as the
  // single object always was, so a pack with one form reads as it did.
  let reports: PackReport[] = [];
  if (existsSync(join(root, 'tax_report.json'))) {
    const raw = await readJson(join(root, 'tax_report.json'));
    const forms = Array.isArray(raw) ? (raw as unknown[]) : [raw];
    if (Array.isArray(raw) && raw.length === 0) {
      issues.push({ path: 'tax_report.json', message: 'the list of forms is empty; leave the file out instead' });
    }
    forms.forEach((form, index) => {
      issues.push(
        ...validate(form, defs['tax_report'] ?? {}, schema, Array.isArray(raw) ? `tax_report.json[${index}]` : 'tax_report.json'),
      );
    });
    reports = forms.map((form) => normaliseReport(form as Record<string, unknown>));
    issues.push(...reportForms(reports));
    // The periodic form first: it is the one every posting is for unless it
    // names another, and the one the rest of the reader calls `report`.
    reports.sort((a, b) => (a.role === b.role ? 0 : a.role === 'periodic' ? -1 : b.role === 'periodic' ? 1 : 0));
  }
  const report: PackReport | null = reports[0] ?? null;
  if (report !== null) {
    // A pack written before the proposal moved onto the form still carries it
    // in `defaults.vat_period`. It is read from there and never written back:
    // one fact, one place, and the older spelling keeps working.
    report.period_default ??= (manifest.defaults['vat_period'] as string | undefined) ?? null;
  }
  const reportCode = report?.code ?? null;

  let statements: PackStatement[] = [];
  if (existsSync(join(root, 'statements.json'))) {
    const raw = await readJson(join(root, 'statements.json'));
    issues.push(...validate(raw, defs['statements'] ?? {}, schema, 'statements.json'));
    // A pack of a country with no format of its own inherits a framework's
    // statements; what is checked and compiled from here on is the result.
    const family = (raw as Record<string, unknown>)['inherit'];
    const inherited = resolveInheritedStatements(
      raw as Record<string, unknown>,
      typeof family === 'string' ? await frameworkToInherit(family, dir) : null,
    );
    issues.push(...inherited.issues);
    statements = normaliseStatements(inherited.raw, charts);
  }

  // What the accounts mean to an analysis of the books. Optional, like a
  // module section, but compiled into the pack seed: the tables it fills are
  // the core's, and `financial_analysis()` reads them.
  let analysis: PackAnalysis | null = null;
  if (existsSync(join(root, 'analysis.json'))) {
    const raw = await readJson(join(root, 'analysis.json'));
    issues.push(...validate(raw, defs['analysis'] ?? {}, schema, 'analysis.json'));
    analysis = normaliseAnalysis(raw as Record<string, unknown>, charts);
    issues.push(...analysisReferences(analysis, charts));
  }

  const documents = normaliseDocumentRules(manifest);

  // The section of a module. A pack that carries none simply has no country
  // rule for that module, and the module refuses by name where it needs one.
  let fixedAssets: PackFixedAssets | null = null;
  // The section was called `assets.json` until 0.10.0. A pack that still
  // carries it is told so, rather than having its depreciation rules ignored.
  if (existsSync(join(root, 'assets.json'))) {
    issues.push({
      path: 'assets.json',
      message: 'the fixed assets section is called fixed_assets.json since 0.10.0 — rename the file, its content is unchanged',
    });
  }
  if (existsSync(join(root, 'fixed_assets.json'))) {
    const raw = await readJson(join(root, 'fixed_assets.json'));
    issues.push(...validate(raw, defs['module_fixed_assets'] ?? {}, schema, 'fixed_assets.json'));
    fixedAssets = normaliseFixedAssets(raw as Record<string, unknown>);
    issues.push(...assetReferences(fixedAssets, manifest));
  }

  // The section of the corporate income tax module, read the same way. Its
  // worked examples sit beside the other golden files and are validated here
  // so that a malformed one is a pack problem and not a test failure.
  let corporateTax: PackCorporateTax | null = null;
  if (existsSync(join(root, 'corporate_tax.json'))) {
    const raw = await readJson(join(root, 'corporate_tax.json'));
    issues.push(...validate(raw, defs['module_corporate_tax'] ?? {}, schema, 'corporate_tax.json'));
    corporateTax = normaliseCorporateTax(raw as Record<string, unknown>);
    issues.push(...corporateTaxReferences(corporateTax, charts, statements));
    const worked = join(root, 'golden', 'corporate_tax.json');
    if (existsSync(worked)) {
      issues.push(
        ...validate(await readJson(worked), defs['golden_corporate_tax'] ?? {}, schema, 'golden/corporate_tax.json'),
      );
    } else {
      issues.push({
        path: 'golden/corporate_tax.json',
        message:
          'is missing. A corporate_tax section comes with companies whose tax was worked out by hand: ' +
          'a profit, a loss, and, where a rate has conditions, a profit outside them',
      });
    }
  }

  // The regimes where a tax on turnover replaces VAT (decision 0080).
  let turnoverTax: PackTurnoverTax | null = null;
  if (existsSync(join(root, 'turnover_tax.json'))) {
    const raw = await readJson(join(root, 'turnover_tax.json'));
    issues.push(...validate(raw, defs['turnover_tax'] ?? {}, schema, 'turnover_tax.json'));
    turnoverTax = normaliseTurnoverTax(raw as Record<string, unknown>);
    issues.push(...turnoverTaxReferences(turnoverTax, charts, reportCode));
  }

  // The VAT schemes of the country: which forms a company files under each,
  // on which cadences, whether it charges VAT at all, up to which ceilings,
  // and what it pays on account. Optional: a pack without the file has no
  // scheme, and a company of that country files exactly as before.
  let vatSchemes: PackVatSchemes | null = null;
  if (existsSync(join(root, 'vat_schemes.json'))) {
    const raw = await readJson(join(root, 'vat_schemes.json'));
    issues.push(...validate(raw, defs['vat_schemes'] ?? {}, schema, 'vat_schemes.json'));
    vatSchemes = normaliseVatSchemes(raw as unknown[]);
    issues.push(...vatSchemeReferences(vatSchemes, reports, manifest.defaults.currency));
  }

  // The golden scenario. Read after the taxes, the charts and the form,
  // because every reference it makes is checked against them.
  const goldenExemption =
    ((manifest['golden'] as { exempt?: string } | undefined)?.exempt ?? null) || null;
  let golden: PackGolden | null = null;
  const goldenPath = join(root, 'golden', 'scenario.json');
  if (existsSync(goldenPath)) {
    const raw = await readJson(goldenPath);
    issues.push(...validate(raw, defs['golden'] ?? {}, schema, 'golden/scenario.json'));
    golden = normaliseGolden(raw as Record<string, unknown>);
    if (goldenExemption !== null) {
      issues.push({
        path: 'pack.json golden',
        message: 'claims an exemption and the pack carries golden/scenario.json. Drop one of the two.',
      });
    }
    issues.push(...goldenReferences(golden, charts, manifest, taxes, statements, accounts));
  } else if (goldenExemption === null) {
    issues.push({
      path: `packs/${slug}`,
      message:
        'carries no golden/scenario.json. A country pack is replayed against one year of books ' +
        'before anyone trusts its figures; see docs/packs.md, "Golden scenario". A pack that ' +
        'cannot have one says why in pack.json, under "golden": { "exempt": "…" }.',
    });
  }

  // The languages. Read last, because a label is checked against the section
  // it belongs to, and every section has to exist first.
  const labels: PackLabels = {
    pack_name: {},
    tax_payee: {},
    charts: {},
    accounts: {},
    journals: {},
    taxes: {},
    tax_report_boxes: {},
    statement_lines: {},
    result_in_progress: {},
    legal_mentions: {},
    invoice_labels: {},
    asset_categories: {},
    corporate_tax: {},
  };
  const languages: string[] = [];
  const i18nDir = join(root, 'i18n');
  if (existsSync(i18nDir)) {
    for (const file of (await readdir(i18nDir)).filter((f) => f.endsWith('.json')).sort()) {
      const translations = (await readJson(join(i18nDir, file))) as Record<string, unknown>;
      issues.push(...validate(translations, defs['i18n'] ?? {}, schema, `i18n/${file}`));
      const language = (translations['language'] as string | undefined) ?? file.replace(/\.json$/, '');
      languages.push(language);
      const section = (name: string): Record<string, string> =>
        (translations[name] ?? {}) as Record<string, string>;

      if (typeof translations['pack_name'] === 'string') {
        labels.pack_name[language] = translations['pack_name'];
      }

      // The administration in this language translates the one the manifest
      // names; a pack that names none has nothing to translate.
      const payee = translations['tax_payee'] as { name: string; source: string } | undefined;
      if (payee !== undefined) {
        if (taxPayeeOf(manifest) === null) {
          issues.push({
            path: `i18n/${file} tax_payee`,
            message: 'translates defaults.tax_payee, and the manifest names no administration; name it there first',
          });
        } else {
          labels.tax_payee[language] = { name: payee.name, source: payee.source };
        }
      }

      // A key names something the pack carries, or it is a typo nobody would
      // ever see: a label under a code that does not exist reaches no reader.
      const byCode = (
        name: keyof PackLabels &
          ('charts' | 'accounts' | 'journals' | 'taxes' | 'legal_mentions' | 'invoice_labels' | 'asset_categories'),
        known: Set<string>,
        what: string,
      ): void => {
        for (const [code, label] of Object.entries(section(name))) {
          if (!known.has(code)) {
            issues.push({ path: `i18n/${file} ${name}`, message: `${code} is not ${what} of this pack` });
            continue;
          }
          ((labels[name][code] ??= {}) as Record<string, string>)[language] = label;
        }
      };

      byCode('charts', new Set(charts.map((c) => c.code)), 'a chart');
      byCode('accounts', codesOfCharts(charts), 'an account');
      byCode('journals', new Set(manifest.journals.map((j) => j.code)), 'a journal');
      byCode('taxes', new Set(taxes.map((t) => t.code)), 'a tax');
      byCode('legal_mentions', new Set(documents.mentions.map((m) => m.code)), 'a legal mention');
      byCode('invoice_labels', new Set(documents.invoice_labels.map((l) => l.key)), 'a word of documents.invoice_labels');
      byCode('asset_categories', new Set((fixedAssets?.categories ?? []).map((c) => c.code)), 'a fixed-asset category');

      // The labels of the corporate tax section are keyed by what they label
      // and its code — `rule:restaurant` — because a rule and a rate may share one.
      const taxKeys = new Set(corporateTaxLabelKeys(corporateTax));
      for (const [key, label] of Object.entries(section('corporate_tax'))) {
        if (!taxKeys.has(key)) {
          issues.push({
            path: `i18n/${file} corporate_tax`,
            message: `${key} is not a label of corporate_tax.json; write tax, parameter:<code>, rule:<code>, rate:<code> or credit:<code>`,
          });
          continue;
        }
        (labels.corporate_tax[key] ??= {})[language] = label;
      }

      // A box is translated by the same reference the formulas use: `54`, or
      // `08:tax` where the form carries a base and a tax on one line.
      for (const [ref, label] of Object.entries(section('tax_report_boxes'))) {
        const resolved = resolveBoxRef(ref, report?.boxes ?? []);
        if (typeof resolved === 'string') {
          issues.push({ path: `i18n/${file} ${ref}`, message: resolved });
          continue;
        }
        (labels.tax_report_boxes[`${resolved.box}|${resolved.kind}`] ??= {})[language] = label;
      }

      // A statement line is translated by `<statement>:<line>`, which is how a
      // line is named everywhere else once two statements carry a line `20`.
      for (const [ref, label] of Object.entries(section('statement_lines'))) {
        const [statementCode, lineCode] = ref.includes(':') ? ref.split(':') : [undefined, undefined];
        const line = statements
          .find((st) => st.code === statementCode)
          ?.lines.find((l) => l.code === lineCode);
        if (line === undefined) {
          issues.push({
            path: `i18n/${file} ${ref}`,
            message: 'is not a line of any statement of this pack; write <statement>:<line>',
          });
          continue;
        }
        (labels.statement_lines[`${statementCode as string}:${lineCode as string}`] ??= {})[language] = label;
      }

      // The sub-line of the result in progress exists only on a balance sheet
      // that combines it, so that is the only statement it is translated for.
      for (const [code, label] of Object.entries(section('result_in_progress'))) {
        if (statements.find((st) => st.code === code)?.result_in_progress !== 'combined') {
          issues.push({
            path: `i18n/${file} result_in_progress`,
            message: `${code} is not a balance sheet of this pack whose result_in_progress is combined`,
          });
          continue;
        }
        (labels.result_in_progress[code] ??= {})[language] = label;
      }
    }
  }

  // A language the manifest declares is a promise that every label exists in
  // it. A language that is only a file may be partial, and falls back.
  issues.push(...languageCoverage(manifest, languages, labels, charts, taxes, statements, report, documents, fixedAssets, corporateTax));
  issues.push(...zonePages(manifest, root));

  // The rows that carry a translation get theirs from the language files, so
  // that one file is the whole of one language.
  for (const chart of charts) chart.name_i18n = labels.charts[chart.code] ?? {};
  for (const mention of documents.mentions) mention.text_i18n = labels.legal_mentions[mention.code] ?? {};
  for (const label of documents.invoice_labels) label.text_i18n = labels.invoice_labels[label.key] ?? {};
  if (documents.invoice_labels.length > 0 && manifest.defaults.language === undefined) {
    issues.push({
      path: 'pack.json documents.invoice_labels',
      message: 'names words in the pack\'s own language, and defaults.language does not say which; set it',
    });
  }
  for (const category of fixedAssets?.categories ?? []) {
    category.name_i18n = labels.asset_categories[category.code] ?? {};
  }
  applyCorporateTaxLabels(corporateTax, labels.corporate_tax);

  // A posting with a box belongs to a form. The pack names one in
  // `tax_report.json`; a posting may override it the day a country files two.
  for (const tax of taxes) {
    for (const [kind, postings] of Object.entries(tax.postings)) {
      for (const posting of postings) {
        if (posting.report === null && posting.boxes.length > 0) posting.report = reportCode;
        if (posting.report !== null && !reports.some((form) => form.code === posting.report)) {
          issues.push({
            path: `taxes.json ${tax.code}.${kind}`,
            message: `report names ${posting.report}, which is not a form of tax_report.json`,
          });
        }
        // A box of another form, `<form>/<box>`: the same amount printed on a
        // second form, which a sale reported to two states needs. Only the
        // base travels — a tax is owed to one administration and settled on
        // one form — and the box the posting is known by stays its own.
        for (const [position, box] of posting.boxes.entries()) {
          const other = otherFormOf(box);
          if (other === null) continue;
          const where = `taxes.json ${tax.code}.${kind}`;
          if (posting.type !== 'base') {
            issues.push({ path: where, message: `box ${box} names another form; only a base posting prints on a second form` });
          } else if (position === 0) {
            issues.push({ path: where, message: `box ${box} names another form, and the first box is the one the posting is known by, on its own form` });
          } else if (other.form === posting.report) {
            issues.push({ path: where, message: `box ${box} names the posting's own form; write it ${other.box}` });
          } else if (!reports.some((form) => form.code === other.form)) {
            issues.push({ path: where, message: `box ${box} names ${other.form}, which is not a form of tax_report.json` });
          }
        }
      }
    }
  }

  issues.push(...crossReferences(manifest, charts, taxes));
  issues.push(...ownReference(manifest));
  // The three code lists a tax tells the same fact in: its treatment, its
  // EN 16931 category and its VATEX reason. Nothing in the ledger reads the
  // last two, so nothing else would ever notice them disagreeing. Two of the
  // three lists are the European Union's, so which of them reach this pack at all is
  // read from `territories` first — and, where a tax names the territory it
  // applies in, from that territory rather than from the pack's country, which
  // is what makes a territory of limited scope expressible at all.
  // A row another pack carries is written by that pack's seed, which may be
  // applied after this one: only the seed file's rows and this pack's own count.
  const territories = (await readTerritories(repoRootDir())).filter(
    (territory) => territory.pack === undefined || territory.pack === manifest.country,
  );
  const packRegime = await vatRegime(manifest);
  issues.push(...territoryReferences(taxes, territories));
  issues.push(...formTerritories(manifest, reports, territories));
  issues.push(...sellerTerritory(manifest, taxes, territories));
  issues.push(...supplyVsSeller(manifest, taxes, territories));
  issues.push(...territoryRequired(manifest, territories));
  issues.push(...numberShape(manifest, documents));
  const regimes = new Map<string, VatRegime>();
  for (const tax of taxes) {
    if (tax.applies_seller_territory === null) continue;
    if (territoryOf(tax.applies_seller_territory, territories) === null) continue;
    regimes.set(
      tax.code,
      regimeOfTerritory(
        tax.applies_seller_territory,
        tax.treatment,
        packDay(manifest),
        territories,
        packRegime.reasonList,
        packRegime.readsCategories,
      ),
    );
  }
  issues.push(...taxCodes(taxes, (tax: TaxCodes) => regimes.get(tax.code) ?? packRegime));
  issues.push(...foreignServices(manifest, taxes, packRegime));
  for (const form of reports) issues.push(...reportReferences(form, taxes));
  issues.push(...proposedPeriod(manifest, report));
  issues.push(...statementReferences(statements, charts));
  issues.push(...resultInProgress(statements, charts, manifest));
  issues.push(...documentReferences(documents));
  issues.push(...fiscalisationReferences(documents.einvoice_fiscalisation, new Set(taxes.map((tax) => tax.code))));

  // The register, and every rule that points into it. Last of the cross-checks,
  // because a source is named by a tax, a box, a statement line and a mention,
  // and all four have to have been read before the references can be resolved.
  const classifications = classificationSchemes(manifest);
  issues.push(...classifications.issues);

  const register = sourceRegister(manifest, charts, taxes, reports, statements, analysis, documents, fixedAssets, corporateTax, turnoverTax, vatSchemes, labels);
  issues.push(...register.issues);
  warnings.push(...register.warnings);
  issues.push(...certificationEvidence(manifest, charts));

  if (issues.length > 0) {
    // The cause before the consequence. A label problem is almost always
    // downstream of a structural one — take a box out of the declaration and
    // every language stops resolving it — so the structure is listed first and
    // the reader is not made to scroll past forty translations to reach the one
    // line that explains them.
    const ordered = [
      ...issues.filter((i) => !i.path.startsWith('i18n/')),
      ...issues.filter((i) => i.path.startsWith('i18n/')),
    ];
    const shown = ordered.slice(0, 20).map((i) => `  ${i.path}: ${i.message}`);
    const more = issues.length > shown.length ? `\n  … and ${issues.length - shown.length} more` : '';
    throw new PackError(`pack_invalid: packs/${slug} — ${issues.length} problem(s)\n${shown.join('\n')}${more}`);
  }

  return {
    slug,
    dir: root,
    manifest,
    classifications: classifications.schemes,
    zones: manifest.zones ?? [],
    charts,
    accounts,
    taxes,
    statements,
    analysis,
    // The pack's own language first, then the ones the manifest declares, in
    // the order it declares them — not the order `readdir` happens to return.
    // This list is what an installer shows a human being.
    languages: [
      ...(manifest.defaults.language === undefined ? [] : [manifest.defaults.language]),
      ...(manifest.languages ?? []),
      ...languages.filter((l) => !(manifest.languages ?? []).includes(l)),
    ],
    labels,
    documents,
    report,
    reports,
    reportCode,
    fixedAssets,
    corporateTax,
    turnoverTax,
    vatSchemes,
    golden,
    goldenExemption,
    checksum: await checksum(root),
    deferred,
    sources: register.sources,
    warnings,
  };
}

/**
 * The source register, and every reference the pack makes to it.
 *
 * `legal_reference` says which article a rule comes from and has been required
 * on a tax and on a box since the format existed. What it never said is where
 * that article can be read, so a reviewer opening a pack had a citation and a
 * search engine. The register answers that once — a key, a title, the official
 * publisher, an absolute link and the day somebody opened it — and every rule
 * names a key instead of repeating a URL.
 *
 * Four things are refused here, and one is only warned about.
 *
 * A **duplicate key** is refused, because a reference would resolve to
 * whichever entry happened to come first. A **key nothing declares** is
 * refused: it reads as a source and is a typo. A pack that is not `community`
 * and carries **no entry at all** is refused, because `maintained`, `proven`
 * and `reviewed` are claims that somebody keeps this current, and none is
 * sayable about a list of titles. And on a **reviewed** pack every tax and
 * every box has to name a key — the reviewer read something, and this is where
 * they say what.
 *
 * On a `maintained` or a `proven` pack that last one is a warning. The register arrived
 * after four packs did; failing them the day it landed would have made the
 * feature the reason the repository was red, and the gap it names is a link
 * that is missing, never a figure that is wrong.
 *
 * The shape of an entry — the fields, the key, the https URL, the closed
 * vocabulary of `kind` — is the published schema's job and is checked there,
 * so an editor validating against `pack.1.json` refuses the same things.
 */
function sourceRegister(
  manifest: Manifest,
  charts: PackChart[],
  taxes: PackTax[],
  reports: PackReport[],
  statements: PackStatement[],
  analysis: PackAnalysis | null,
  documents: PackDocumentRules,
  fixedAssets: PackFixedAssets | null,
  corporateTax: PackCorporateTax | null,
  turnoverTax: PackTurnoverTax | null,
  vatSchemes: PackVatSchemes | null,
  labels: PackLabels,
): { sources: PackSource[]; issues: Issue[]; warnings: string[] } {
  const issues: Issue[] = [];
  const warnings: string[] = [];
  const status = manifest.certification?.status ?? 'community';

  // A chart may say how much it in particular has been read, and name the
  // texts that reading went through. Those texts are in the same register: a
  // key is unique in a pack, not in a section of one.
  const declared: { where: string; entry: string | PackSource }[] = [
    ...(manifest.certification?.sources ?? []).map((entry) => ({ where: 'certification.sources', entry })),
    ...charts.flatMap((chart) =>
      (chart.certification?.sources ?? []).map((entry) => ({
        where: `charts.${chart.code}.certification.sources`,
        entry,
      })),
    ),
  ];

  const sources: PackSource[] = [];
  const byKey = new Map<string, PackSource>();
  for (const { where, entry } of declared) {
    if (typeof entry === 'string') {
      warnings.push(
        `pack.json ${where}: "${entry}" is a title with nowhere to read it. ` +
          'The register takes an object — key, title, publisher, url, consulted_on, kind — ' +
          'and the bare string is deprecated; see docs/packs.md, "The register of sources".',
      );
      continue;
    }
    if (byKey.has(entry.key)) {
      issues.push({
        path: `pack.json ${where}`,
        message: `two sources claim the key ${entry.key}; a reference would resolve to whichever came first`,
      });
      continue;
    }
    byKey.set(entry.key, entry);
    sources.push(entry);
  }

  // The list an exemption reason code of this country comes from, where the
  // VATEX list of EN 16931 does not reach it. One entry says so of itself:
  // reading the first `standard` instead made every pack that cites an
  // accounting standard declare a list of reason codes without knowing it.
  const reasonLists = sources.filter((source) => source.reason_codes === true);
  if (reasonLists.length > 1) {
    issues.push({
      path: 'pack.json certification.sources',
      message:
        `${reasonLists.map((source) => source.key).join(' and ')} each claim to publish this ` +
        "country's exemption reason codes; BT-121 comes from one list, and a pack that names two " +
        'has not said which',
    });
  }
  for (const entry of reasonLists) {
    if (entry.kind !== 'standard') {
      issues.push({
        path: 'pack.json certification.sources',
        message:
          `${entry.key} carries reason_codes and its kind is ${entry.kind}; a published list of ` +
          'codes is a standard, which is what that kind is for',
      });
    }
  }

  if (status !== 'community' && sources.length === 0) {
    issues.push({
      path: 'pack.json certification.sources',
      message:
        `a ${status} pack carries a register of sources: a key, a title, the publisher and an ` +
        'absolute https link per text. Nobody can maintain or review what they cannot open.',
    });
  }

  // Every place the format lets a legal reference name where it is read.
  const references: { path: string; source: string | null; kind: 'tax' | 'box' | 'rule' | 'other' }[] = [
    // Only a rule that is declared and cites an article: a country that says
    // nothing owes no source, and a rule that cites nothing has nowhere for a
    // source to point — the check below is the one that catches that.
    ...documentRules(documents)
      .filter((rule) => rule.declared && rule.reference.legal_reference !== null)
      .map((rule) => ({
        path: rule.path,
        source: rule.reference.source,
        // A rule of a country is held to what a tax and a box are held to: a
        // reviewed pack says which text it read, a maintained one is told it
        // did not. What an invoice must carry is as reviewable as a rate.
        kind: 'rule' as const,
      })),
    ...fiscalisationSources(documents.einvoice_fiscalisation).map((reference) => ({ ...reference, kind: 'rule' as const })),
    ...finalCloseSources(manifest),
    ...otherComprehensiveIncomeSources(manifest),
    ...taxPayeeSources(manifest),
    ...Object.entries(labels.tax_payee).map(([language, payee]) => ({
      path: `i18n/${language}.json tax_payee`,
      source: payee.source,
      kind: 'rule' as const,
    })),
    ...charts.map((chart) => ({ path: `pack.json charts.${chart.code}`, source: chart.source, kind: 'other' as const })),
    ...(manifest.not_taxed ?? []).map((entry) => ({
      path: `pack.json not_taxed.${entry.treatment}`,
      source: entry.source,
      kind: 'rule' as const,
    })),
    ...(manifest.reference?.currency
      ? [{ path: 'pack.json reference.currency', source: manifest.reference.currency.source, kind: 'other' as const }]
      : []),
    ...(manifest.reference?.territories ?? []).map((row) => ({
      path: `pack.json reference.territories.${row.code}`,
      source: row.source ?? null,
      kind: 'other' as const,
    })),
    ...(manifest.classifications ?? []).map((entry) => ({
      path: `pack.json classifications.${entry.attribute}`,
      source: entry.source ?? null,
      kind: 'rule' as const,
    })),
    ...taxes.map((tax) => ({ path: `taxes.json ${tax.code}`, source: tax.source, kind: 'tax' as const })),
    ...reports.flatMap((report, index) => [
      { path: `tax_report.json ${report.code}`, source: report.source, kind: 'other' as const },
      ...(report.rounding ? [{ path: `tax_report.json ${report.code} rounding`, source: report.rounding.source, kind: 'other' as const }] : []),
      ...report.boxes.map((box) => ({
        // The periodic form keeps the path it always had; another form says
        // which one the box is on, because box numbers repeat across forms.
        path: `tax_report.json ${index === 0 ? '' : `${report.code} `}${box.box}:${box.kind}`,
        source: box.source,
        kind: 'box' as const,
      })),
    ]),
    ...statements.flatMap((statement) => [
      { path: `statements.json ${statement.code}`, source: statement.source, kind: 'other' as const },
      ...statement.lines.map((line) => ({
        path: `statements.json ${statement.code}.${line.code}`,
        source: line.source,
        kind: 'other' as const,
      })),
    ]),
    ...analysisSources(analysis).map((reference) => ({ ...reference, kind: 'other' as const })),
    ...documents.mentions.map((mention) => ({
      path: `pack.json documents.mentions.${mention.code}`,
      source: mention.source,
      kind: 'other' as const,
    })),
    ...documents.invoice_labels.map((label) => ({
      path: `pack.json documents.invoice_labels.${label.key}`,
      source: label.source,
      kind: 'rule' as const,
    })),
    ...(fixedAssets === null ? [] : [{ path: 'fixed_assets.json', source: fixedAssets.source, kind: 'other' as const }]),
    ...(fixedAssets?.categories ?? []).map((category) => ({
      path: `fixed_assets.json ${category.code}`,
      source: category.source,
      kind: 'other' as const,
    })),
    ...corporateTaxSources(corporateTax).map((reference) => ({ ...reference, kind: 'other' as const })),
    ...turnoverTaxSources(turnoverTax).map((reference) => ({ ...reference, kind: 'other' as const })),
    ...vatSchemeSources(vatSchemes).map((reference) => ({ ...reference, kind: 'other' as const })),
  ];

  for (const reference of references) {
    if (reference.source === null) continue;
    if (byKey.has(reference.source)) continue;
    issues.push({
      path: reference.path,
      message:
        `names the source ${reference.source}, which this pack's register does not carry. ` +
        (sources.length === 0
          ? 'The register is empty.'
          : `It holds: ${sources.map((s) => s.key).join(', ')}.`),
    });
  }

  // A rule that cites no article at all. One step before the check above: that
  // one asks where a reference is read, this one asks whether there is a
  // reference. A word — `gapless_per_year`, `30`, `invoice_date` — looks the
  // same whether somebody read a decree or guessed, which is exactly why the
  // citation has to be written down.
  const uncited = documentRules(documents).filter(
    (rule) => rule.declared && rule.reference.legal_reference === null,
  );
  if (status === 'reviewed') {
    for (const rule of uncited) {
      issues.push({
        path: rule.path,
        message:
          `${rule.what} and cites no article; a reviewed pack says which text imposes it: ` +
          `add "legal_reference" under ${rule.under}`,
      });
    }
  } else if (uncited.length > 0) {
    warnings.push(
      `${uncited.length} document rule(s) declare a country's law and cite no article: ` +
        `${uncited.map((rule) => rule.path).join(', ')}. ` +
        'A reviewed pack is refused for this; any other is told.',
    );
  }

  // A reviewer read something before they put their name on a rate or a grid.
  // Saying which text is the difference between a review and a signature.
  const unsourced = references.filter(
    (reference) =>
      reference.source === null &&
      (reference.kind === 'tax' || reference.kind === 'box' || reference.kind === 'rule'),
  );
  if (status === 'reviewed') {
    for (const reference of unsourced) {
      issues.push({
        path: reference.path,
        message: 'a reviewed pack says which text its legal reference is in: add "source": "<key>"',
      });
    }
  } else if (status !== 'community' && unsourced.length > 0) {
    warnings.push(
      `${unsourced.length} tax(es), box(es) and document rule(s) carry a legal reference and name no source: ` +
        `${unsourced
          .slice(0, 3)
          .map((reference) => reference.path)
          .join(', ')}${unsourced.length > 3 ? ', …' : ''}. ` +
        `A reviewed pack is refused for this; a ${status} one is told.`,
    );
  }

  return { sources, issues, warnings };
}

/**
 * What a `proven` status rests on.
 *
 * `proven` says the pack reproduced the statements a real company filed and
 * the administration accepted. The claim is only worth the comparison behind
 * it, so a pack, or a chart, that makes it carries at least one evidence entry
 * whose result is `reproduced`. A pack that says only `partly_reproduced` or
 * `not_tested` is honest about a proof that did not land, and stays
 * `maintained`.
 *
 * The shape of an entry — the six fields, the closed vocabulary of `result`,
 * the date — is the published schema's job. Evidence on a status that is not
 * `proven` is accepted: a reviewed pack may keep the proof it had before.
 */
function certificationEvidence(manifest: Manifest, charts: PackChart[]): Issue[] {
  const claims = [
    { path: 'pack.json certification', certification: manifest.certification },
    ...charts.map((chart) => ({
      path: `pack.json charts.${chart.code}.certification`,
      certification: chart.certification,
    })),
  ];
  const issues: Issue[] = [];
  for (const { path, certification } of claims) {
    if (certification?.status !== 'proven') continue;
    const evidence = certification.evidence ?? [];
    if (evidence.some((entry) => entry.result === 'reproduced')) continue;
    issues.push({
      path,
      message:
        evidence.length === 0
          ? 'a proven pack says what it was proven on: add "evidence", with at least one entry whose result is "reproduced"'
          : `a proven pack reproduced at least one filing, and its evidence holds only ${[
              ...new Set(evidence.map((entry) => entry.result)),
            ].join(' and ')}; until one scope is reproduced, the pack is maintained`,
    });
  }
  return issues;
}

/**
 * The five rules of a country that are a word rather than a row, each with the
 * citation the pack wrote beside it and whether the pack declared the rule at
 * all.
 *
 * `declared` is the whole difficulty. A country that says nothing about the
 * numbering of its invoices owes nobody an article, and a pack that leaves the
 * section out is not an incomplete pack — it is a pack about a country whose
 * law has not been read yet, which `country_defaults` holds as null and a
 * reader raises on by name. So the demand for a citation attaches to the rule
 * being *declared*, never to the section existing.
 */
/** Every register key a fiscalisation block cites, where it cites it. */
function fiscalisationSources(block: PackFiscalisation | null): { path: string; source: string | null }[] {
  if (block === null) return [];
  const where = 'pack.json einvoicing.fiscalisation';
  return [
    { path: where, source: block.source },
    ...block.mandatory_from.flatMap((entry, index) =>
      entry.source === undefined ? [] : [{ path: `${where}.mandatory_from[${index}]`, source: entry.source }],
    ),
    ...(block.exemption ?? []).map((entry, index) => ({ path: `${where}.exemption[${index}]`, source: entry.source })),
    ...(block.clearance === undefined ? [] : [{ path: `${where}.clearance`, source: block.clearance.source }]),
    ...(block.clearance?.verification_url === undefined
      ? []
      : [{ path: `${where}.clearance.verification_url`, source: block.clearance.verification_url.source }]),
    ...(block.hash === null ? [] : [{ path: `${where}.hash`, source: block.hash.source }]),
    ...(block.qr === null ? [] : [{ path: `${where}.qr`, source: block.qr.source }]),
    ...block.mention.map((entry, index) => ({ path: `${where}.mention[${index}]`, source: entry.source })),
    { path: `${where}.submission`, source: block.submission.source },
    ...block.submission.cadence.map((entry, index) => ({ path: `${where}.submission.cadence[${index}]`, source: entry.source })),
    ...(block.events === null ? [] : [{ path: `${where}.events`, source: block.events.source }]),
    ...block.reported.map((entry, index) => ({ path: `${where}.reported[${index}]`, source: entry.source })),
  ];
}

/**
 * The register key of `defaults.final_close`, where a pack declares one. The
 * schema already requires its `legal_reference`, so only where it is read is
 * left to check.
 */
function finalCloseSources(manifest: Manifest): { path: string; source: string | null; kind: 'rule' }[] {
  const finalClose = finalCloseOf(manifest);
  if (finalClose === null) return [];
  return [{ path: 'pack.json defaults.final_close', source: finalClose.source ?? null, kind: 'rule' }];
}

/**
 * The register key of `defaults.tax_payee`, where a pack names the
 * administration: its name is a fact read somewhere, like a rate.
 */
function taxPayeeSources(manifest: Manifest): { path: string; source: string | null; kind: 'rule' }[] {
  const payee = taxPayeeOf(manifest);
  if (payee === null) return [];
  return [{ path: 'pack.json defaults.tax_payee', source: payee.source, kind: 'rule' }];
}

/** `defaults.tax_payee` of a manifest, or null where the pack names no administration. */
export function taxPayeeOf(manifest: Manifest): { name: string; source: string } | null {
  const raw = manifest.defaults['tax_payee'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return null;
  return raw as { name: string; source: string };
}

/** `defaults.other_comprehensive_income` of a manifest, or null where the pack declares none. */
export function otherComprehensiveIncomeOf(
  manifest: Manifest,
): { accounts: string[]; closes_to: string; legal_reference: string; source?: string | null } | null {
  const raw = manifest.defaults['other_comprehensive_income'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return null;
  return raw as { accounts: string[]; closes_to: string; legal_reference: string; source?: string | null };
}

/**
 * The register key of `defaults.other_comprehensive_income`, where a pack
 * declares it: what stays out of the result is a rule read somewhere.
 */
function otherComprehensiveIncomeSources(manifest: Manifest): { path: string; source: string | null; kind: 'rule' }[] {
  const rule = otherComprehensiveIncomeOf(manifest);
  if (rule === null) return [];
  return [{ path: 'pack.json defaults.other_comprehensive_income', source: rule.source ?? null, kind: 'rule' }];
}

/** `defaults.final_close` of a manifest, or null where the country says nothing. */
export function finalCloseOf(
  manifest: Manifest,
): { due: string; legal_reference: string; source?: string | null } | null {
  const raw = manifest.defaults['final_close'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return null;
  return raw as { due: string; legal_reference: string; source?: string | null };
}

function documentRules(
  documents: PackDocumentRules,
): { path: string; what: string; under: string; declared: boolean; reference: PackRuleReference }[] {
  return [
    {
      path: 'pack.json documents.numbering',
      what: 'says how an invoice of this country is numbered',
      under: 'documents.references.numbering',
      declared: documents.numbering_gapless !== null || documents.number_format !== null,
      reference: documents.numbering_reference,
    },
    {
      path: 'pack.json documents.legal_payment_days',
      what: 'sets the payment term the law imposes in the absence of an agreement',
      under: 'documents.references.payment_terms',
      declared: documents.legal_payment_days !== null,
      reference: documents.payment_terms_reference,
    },
    {
      path: 'pack.json documents.tax_point',
      what: 'fixes when the tax becomes chargeable',
      under: 'documents.references.tax_point',
      declared: documents.tax_point_rule !== null,
      reference: documents.tax_point_reference,
    },
    {
      path: 'pack.json documents.posted_edit_policy',
      what: 'says whether a posted document may go back to draft',
      under: 'documents.references.posted_edit_policy',
      declared: documents.posted_edit_policy !== null,
      reference: documents.posted_edit_policy_reference,
    },
    {
      path: 'pack.json einvoicing.profile',
      what: 'names the structured invoice this country expects',
      under: 'einvoicing',
      declared: documents.einvoice_profile !== null,
      reference: documents.einvoice_reference,
    },
  ];
}

function normaliseFixedAssets(raw: Record<string, unknown>): PackFixedAssets {
  const depreciation = (raw['depreciation'] ?? {}) as Record<string, unknown>;
  const disposal = (raw['disposal'] ?? null) as Record<string, unknown> | null;
  const categories = (raw['categories'] ?? []) as Record<string, unknown>[];
  return {
    prorata_straight_line: String(depreciation['prorata_straight_line'] ?? ''),
    prorata_declining: String(depreciation['prorata_declining'] ?? ''),
    // `actual` is the calendar and not a country's answer: a pack that says
    // nothing counts the days that exist. A commercial year of twelve
    // thirty-day months is a convention, so it is declared.
    day_count: String(depreciation['day_count'] ?? 'actual'),
    declining_cap_percent:
      depreciation['declining_cap_percent'] === undefined || depreciation['declining_cap_percent'] === null
        ? null
        : Number(depreciation['declining_cap_percent']),
    declining_switch_to_linear: depreciation['declining_switch_to_linear'] !== false,
    disposal_style: disposal === null ? null : String(disposal['style']),
    legal_reference:
      (depreciation['legal_reference'] as string | null | undefined) ??
      (disposal?.['legal_reference'] as string | null | undefined) ??
      null,
    source:
      (depreciation['source'] as string | null | undefined) ??
      (disposal?.['source'] as string | null | undefined) ??
      null,
    categories: categories.map((category, index) => ({
      code: String(category['code']),
      name: String(category['name']),
      name_i18n: (category['name_i18n'] ?? {}) as Record<string, string>,
      method: String(category['method']),
      duration_months: Number(category['duration_months']),
      coefficient:
        category['coefficient'] === undefined || category['coefficient'] === null
          ? null
          : Number(category['coefficient']),
      prorata: (category['prorata'] as string | null | undefined) ?? null,
      account_type: (category['account_type'] as string | null | undefined) ?? null,
      sequence: Number(category['sequence'] ?? (index + 1) * 10),
      legal_reference: (category['legal_reference'] as string | null | undefined) ?? null,
      source: (category['source'] as string | null | undefined) ?? null,
    })),
  };
}

/**
 * What an `fixed_assets.json` obliges the rest of the pack to say.
 *
 * The same shape as `closingRules`, and for the same reason: a disposal style
 * is a promise about which accounts exist, and a pack that makes it without
 * naming them is a company finding out on the day it sells a van. The role
 * codes themselves are checked against every chart by `crossReferences`, so
 * what is left here is which roles a style needs.
 */
function assetReferences(fixedAssets: PackFixedAssets, manifest: Manifest): Issue[] {
  const issues: Issue[] = [];
  const roles = manifest.defaults.roles;
  const named = (role: string): boolean => roles[role] !== undefined && roles[role] !== null;

  if (fixedAssets.disposal_style === 'net_result' && !named('asset_disposal_gain')) {
    issues.push({
      path: 'defaults.roles.asset_disposal_gain',
      message: 'a pack that disposes on the net result has to name the account the gain lands on',
    });
  }
  if (fixedAssets.disposal_style === 'gross') {
    for (const role of ['asset_disposal_proceeds', 'asset_disposal_value']) {
      if (!named(role)) {
        issues.push({
          path: `defaults.roles.${role}`,
          message: 'a pack that disposes gross has to name it: the value sold and the proceeds are two lines',
        });
      }
    }
  }

  const seen = new Set<string>();
  for (const category of fixedAssets.categories) {
    if (seen.has(category.code)) {
      issues.push({ path: `fixed_assets.json ${category.code}`, message: 'duplicate category code' });
    }
    seen.add(category.code);
    if (category.method === 'declining_balance' && category.coefficient === null) {
      issues.push({
        path: `fixed_assets.json ${category.code}`,
        message: 'a declining balance with no coefficient is a straight line nobody asked for',
      });
    }
    if (category.method !== 'declining_balance' && category.coefficient !== null) {
      issues.push({
        path: `fixed_assets.json ${category.code}`,
        message: `a ${category.method} category takes no coefficient`,
      });
    }
    if (category.legal_reference === null) {
      issues.push({
        path: `fixed_assets.json ${category.code}`,
        message: 'a usual duration comes from somewhere; name the source',
      });
    }
  }
  return issues;
}

/**
 * The framework pack a `statements.json` names in `inherit`, found by the
 * `code` of its manifest among the packs of this checkout that are not a
 * country, or null where none declares it. Its statements are returned as
 * written: the inheriting pack resolves them, then checks the result as its
 * own.
 */
async function frameworkToInherit(code: string, dir: string): Promise<InheritableFramework | null> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || /^[a-z]{2}$/.test(entry.name)) continue;
    const manifestPath = join(dir, entry.name, 'pack.json');
    const statementsPath = join(dir, entry.name, 'statements.json');
    if (!existsSync(manifestPath) || !existsSync(statementsPath)) continue;
    const manifest = (await readJson(manifestPath)) as { $schema?: unknown; code?: unknown };
    if (!String(manifest.$schema ?? '').endsWith('#/$defs/framework') || manifest.code !== code) continue;
    const raw = (await readJson(statementsPath)) as { statements?: Record<string, unknown>[] };
    return { code, statements: raw.statements ?? [] };
  }
  return null;
}

/**
 * The framework pack: statements by account type, no country, no chart — and,
 * in `analysis.json`, the aggregates of an analysis by account type, which
 * `financial_analysis()` reads for a company whose country pack defines none.
 *
 * It is read and compiled beside the country packs because it is the same
 * kind of thing — declarative lines an accountant can read — and because the
 * fallback that gives any chart a readable balance sheet should not be the one
 * object of the system that lives in a migration.
 */
export async function readFrameworkPack(slug = GENERIC_PACK, dir = packsDir()): Promise<FrameworkPack> {
  const root = join(dir, slug);
  const schema = await readSchema(dir);
  const defs = (schema['$defs'] ?? {}) as Record<string, Record<string, unknown>>;
  const issues: Issue[] = [];

  const manifest = (await readJson(join(root, 'pack.json'))) as unknown as FrameworkManifest;
  issues.push(...validate(manifest, defs['framework'] ?? {}, schema));

  const raw = await readJson(join(root, 'statements.json'));
  issues.push(...validate(raw, defs['statements'] ?? {}, schema, 'statements.json'));
  const statements = normaliseStatements(raw as Record<string, unknown>, []);

  for (const statement of statements) {
    for (const line of statement.lines) {
      for (const rule of line.rules) {
        if (rule.kind !== 'account_type') {
          issues.push({
            path: `statements.json ${statement.code}.${line.code}`,
            message:
              `a ${rule.kind} rule names a chart, and this framework has none. ` +
              'The generic statements are what the eighteen account types buy: account_type rules only.',
          });
        }
      }
    }
  }
  issues.push(...statementReferences(statements, []));
  issues.push(...resultInProgress(statements, [], null));

  // The analysis a company is read on when its country pack defines none.
  // Held to the statements' rule: account types, because there is no chart.
  let analysis: PackAnalysis | null = null;
  if (existsSync(join(root, 'analysis.json'))) {
    const raw = await readJson(join(root, 'analysis.json'));
    issues.push(...validate(raw, defs['framework_analysis'] ?? {}, schema, 'analysis.json'));
    analysis = normaliseAnalysis(raw as Record<string, unknown>, []);
    issues.push(...analysisReferences(analysis, []));
    for (const aggregate of analysis.aggregates) {
      for (const rule of aggregate.rules) {
        if (rule.kind !== 'account_type') {
          issues.push({
            path: `analysis.json ${aggregate.code}`,
            message:
              `a ${rule.kind} rule names a chart, and this framework has none. ` +
              'The generic analysis is what the eighteen account types buy: account_type rules only.',
          });
        } else if (!(ACCOUNT_TYPES as readonly string[]).includes(rule.account_type ?? '')) {
          issues.push({
            path: `analysis.json ${aggregate.code}`,
            message: `${rule.account_type ?? '(none)'} is not one of the eighteen account types`,
          });
        }
      }
    }
  }

  // A framework has no chart, no tax and no journal, so no company can be
  // installed on it and no scenario replayed through it. That is a reason and
  // it is written down: the rule is that a pack without a golden says why.
  if ((manifest.golden?.exempt ?? '') === '') {
    issues.push({
      path: `packs/${slug}`,
      message:
        'carries no golden scenario and gives no reason. Add "golden": { "exempt": "…" } to pack.json.',
    });
  }

  if (issues.length > 0) {
    const shown = issues.slice(0, 20).map((i) => `  ${i.path}: ${i.message}`);
    const more = issues.length > shown.length ? `\n  … and ${issues.length - shown.length} more` : '';
    throw new PackError(`pack_invalid: packs/${slug} — ${issues.length} problem(s)\n${shown.join('\n')}${more}`);
  }

  return {
    slug,
    dir: root,
    manifest,
    statements,
    analysis,
    goldenExemption: manifest.golden?.exempt ?? null,
    checksum: await checksum(root),
  };
}

function codesOfCharts(charts: PackChart[]): Set<string> {
  const codes = new Set<string>();
  for (const chart of charts) for (const account of chart.accounts) codes.add(account.code);
  return codes;
}

/**
 * What a declared language owes the reader.
 *
 * `languages` in the manifest is a promise: somebody who sets their books to
 * Dutch sees Dutch everywhere, not a chart of accounts in Dutch and a
 * declaration form in French. So a declared language must have its file, and
 * that file must carry every label the pack shows a user — the charts, the
 * accounts of every chart, the journals, the taxes, the boxes of the
 * declaration, the lines of every statement, the legal mentions of an
 * invoice, and the fixed-asset categories where the pack has them.
 *
 * A language that is only a file under `i18n/` and is not declared is not
 * held to this: it may be partial, and a key it does not carry falls back to
 * the pack's own label. That is the way to contribute a language one section
 * at a time without promising a reader something the pack cannot keep.
 */
/**
 * A zone a pack declares has a page that says what belongs to it.
 *
 * `zones` in the manifest is how a country says it belongs to a zone; the rules
 * that exist only inside one live on `docs/zones/<zone>.md`, and a zone with no
 * page would be a label nothing explains. The page is looked for in the
 * repository the pack sits in (`<root>/../../docs/zones`); a pack read outside
 * a checkout, where there is no `docs/` beside `packs/`, has nothing to be
 * compared with and is not refused for it.
 */
function zonePages(manifest: Manifest, root: string): Issue[] {
  const zones = manifest.zones ?? [];
  if (zones.length === 0) return [];
  const docs = join(root, '..', '..', 'docs');
  if (!existsSync(docs)) return [];
  const issues: Issue[] = [];
  for (const zone of zones) {
    if (existsSync(join(docs, 'zones', `${zone}.md`))) continue;
    issues.push({
      path: 'pack.json zones',
      message: `${zone} is declared and docs/zones/${zone}.md does not exist; a zone is a page before it is a label`,
    });
  }
  return issues;
}

function languageCoverage(
  manifest: Manifest,
  found: string[],
  labels: PackLabels,
  charts: PackChart[],
  taxes: PackTax[],
  statements: PackStatement[],
  report: PackReport | null,
  documents: PackDocumentRules,
  fixedAssets: PackFixedAssets | null,
  corporateTax: PackCorporateTax | null,
): Issue[] {
  const issues: Issue[] = [];
  const own = manifest.defaults.language;

  const sections: [keyof PackLabels & string, string[]][] = [
    ['charts', charts.map((c) => c.code)],
    ['accounts', [...codesOfCharts(charts)].sort()],
    ['journals', manifest.journals.map((j) => j.code)],
    ['taxes', taxes.map((t) => t.code)],
    ['tax_report_boxes', (report?.boxes ?? []).map((b) => `${b.box}|${b.kind}`)],
    [
      'statement_lines',
      statements.flatMap((st) => st.lines.map((line) => `${st.code}:${line.code}`)),
    ],
    ['result_in_progress', statements.filter((st) => st.result_in_progress === 'combined').map((st) => st.code)],
    ['legal_mentions', documents.mentions.map((m) => m.code)],
    ['invoice_labels', documents.invoice_labels.map((l) => l.key)],
    ['asset_categories', (fixedAssets?.categories ?? []).map((c) => c.code)],
    ['corporate_tax', corporateTaxLabelKeys(corporateTax)],
  ];

  for (const language of manifest.languages ?? []) {
    if (language === own) {
      issues.push({
        path: 'pack.json languages',
        message: `${language} is the language the pack itself is written in (defaults.language); do not list it again`,
      });
      continue;
    }
    if (!found.includes(language)) {
      issues.push({
        path: 'pack.json languages',
        message: `${language} is declared and packs/${manifest.country.toLowerCase()}/i18n/${language}.json does not exist`,
      });
      continue;
    }
    if (labels.pack_name[language] === undefined) {
      issues.push({ path: `i18n/${language}.json`, message: 'pack_name is missing' });
    }
    for (const [name, keys] of sections) {
      const held = labels[name] as Record<string, Record<string, string>>;
      const missing = keys.filter((key) => held[key]?.[language] === undefined);
      if (missing.length === 0) continue;
      const shown = missing.slice(0, 8).join(', ');
      const more = missing.length > 8 ? `, and ${missing.length - 8} more` : '';
      issues.push({
        path: `i18n/${language}.json ${name}`,
        message: `${missing.length} of ${keys.length} missing: ${shown}${more}`,
      });
    }
  }
  return issues;
}

/**
 * sha256 of the whole pack: every file, by relative path, path and bytes both.
 * It lands in `country_packs.checksum`, so an instance can be compared to a
 * pack without shipping the pack.
 */
/**
 * A fingerprint of the pack as somebody wrote it.
 *
 * `golden/scenario.json` is in it — a scenario is a decision about what a
 * country's books look like, and moving it moves the pack. The expectation
 * files beside it are not: they are what the engine made of that scenario,
 * regenerated by `UPDATE_GOLDEN=1`, and a build artefact does not belong in
 * the fingerprint of its own source. A hash that moved because the statements
 * function gained a line would tell every operator that Belgium had changed.
 */
const GOLDEN_EXPECTATIONS = /^golden\/(?!scenario\.json$)/;

async function checksum(dir: string): Promise<string> {
  const hash = createHash('sha256');
  for (const file of await filesUnder(dir)) {
    if (GOLDEN_EXPECTATIONS.test(file)) continue;
    hash.update(file);
    hash.update('\0');
    hash.update(await readFile(join(dir, file)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function filesUnder(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(join(dir, prefix), { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await filesUnder(dir, relative)));
    else out.push(relative);
  }
  return out.sort();
}

/**
 * The boxes a posting names, from either shape of the field: one string, a
 * list of them, or nothing. The order is the pack's own, because the first is
 * the box the posting is known by and a pack that reorders its list is saying
 * something.
 */
/**
 * The form and the box a posting names with `<form>/<box>`, or null for a box
 * of the posting's own form. A box identifier has no `/`, so the first one
 * splits the two.
 */
export function otherFormOf(box: string): { form: string; box: string } | null {
  const at = box.indexOf('/');
  return at < 0 ? null : { form: box.slice(0, at), box: box.slice(at + 1) };
}

function postingBoxes(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((b) => String(b));
  if (typeof raw === 'string') return [raw];
  return [];
}

/**
 * One key of a tax's `applies_when`, or null where the tax names none.
 *
 * The schema has already refused a key that is not one of the four, a
 * territory that is not a territory code and a relation that is not `same` or
 * `other`; this only has to say which of the four is being asked for.
 */
function appliesWhen(
  raw: Record<string, unknown>,
  key: 'seller_in' | 'buyer_in' | 'supply_in' | 'supply_vs_seller',
): string | null {
  const when = raw['applies_when'];
  if (typeof when !== 'object' || when === null) return null;
  const value = (when as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}

function normaliseTax(raw: Record<string, unknown>, index: number): PackTax {
  const postings = (raw['postings'] ?? {}) as Record<string, Record<string, unknown>[] | undefined>;
  const kind = (name: 'invoice' | 'credit_note'): PackPosting[] =>
    (postings[name] ?? []).map((p, position) => ({
      type: p['type'] as 'base' | 'tax' | 'tax_on_base',
      factor: typeof p['factor'] === 'number' ? p['factor'] : 100,
      account: (p['account'] as string | undefined) ?? null,
      box: postingBoxes(p['box'])[0] ?? null,
      boxes: postingBoxes(p['box']),
      box_factor: typeof p['box_factor'] === 'number' ? p['box_factor'] : 100,
      report: (p['report'] as string | undefined) ?? null,
      sequence: typeof p['sequence'] === 'number' ? p['sequence'] : (position + 1) * 10,
    }));

  return {
    code: String(raw['code']),
    name: String(raw['name']),
    description: (raw['description'] as string | undefined) ?? null,
    kind: (raw['kind'] as string | undefined) ?? 'vat',
    amount_type: (raw['amount_type'] as string | undefined) ?? 'percent',
    rate: Number(raw['rate']),
    scope: String(raw['scope']),
    treatment: String(raw['treatment']),
    valid_from: String(raw['valid_from']),
    valid_to: (raw['valid_to'] as string | undefined) ?? null,
    legal_reference: (raw['legal_reference'] as string | undefined) ?? null,
    source: (raw['source'] as string | undefined) ?? null,
    vat_category: (raw['vat_category'] as string | undefined) ?? null,
    exemption_code: (raw['exemption_code'] as string | undefined) ?? null,
    conditions: Array.isArray(raw['conditions']) ? (raw['conditions'] as unknown[]).map(String) : [],
    recoverable: typeof raw['recoverable'] === 'boolean' ? raw['recoverable'] : true,
    price_include: typeof raw['price_include'] === 'boolean' ? raw['price_include'] : false,
    base_includes_tax: typeof raw['base_includes_tax'] === 'boolean' ? raw['base_includes_tax'] : null,
    jurisdiction: (raw['jurisdiction'] as string | undefined) ?? null,
    applies_seller_territory: appliesWhen(raw, 'seller_in'),
    applies_buyer_territory: appliesWhen(raw, 'buyer_in'),
    applies_supply_territory: appliesWhen(raw, 'supply_in'),
    applies_supply_vs_seller: appliesWhen(raw, 'supply_vs_seller') as 'same' | 'other' | null,
    cash_basis: typeof raw['cash_basis'] === 'boolean' ? raw['cash_basis'] : false,
    cash_basis_transition_account: (raw['cash_basis_transition_account'] as string | undefined) ?? null,
    sequence: typeof raw['sequence'] === 'number' ? raw['sequence'] : (index + 1) * 10,
    postings: { invoice: kind('invoice'), credit_note: kind('credit_note') },
    ...(Array.isArray(raw['group']) ? { group: raw['group'] as string[] } : {}),
  };
}

/**
 * The cadences a form declares, from either shape of the field.
 *
 * An empty list is what a pack that says nothing gets — not a cadence guessed
 * for it. `month_or_quarter` used to be the column's default, so every country
 * that had not spoken filed Belgium's and France's return without anybody
 * deciding that. `ekwo pack check` names the omission instead.
 */
const PERIOD_ORDER = ['month', 'bimonth', 'quarter', 'four_month', 'half_year', 'year'];

function normalisePeriods(raw: unknown): string[] {
  const listed =
    raw === undefined || raw === null
      ? []
      : Array.isArray(raw)
        ? raw.map(String)
        : String(raw) === 'month_or_quarter'
          ? ['month', 'quarter']
          : [String(raw)];
  const unique = [...new Set(listed)];
  return unique.sort(
    (a, b) =>
      (PERIOD_ORDER.indexOf(a) === -1 ? PERIOD_ORDER.length : PERIOD_ORDER.indexOf(a)) -
      (PERIOD_ORDER.indexOf(b) === -1 ? PERIOD_ORDER.length : PERIOD_ORDER.indexOf(b)),
  );
}

function normaliseReport(raw: Record<string, unknown>): PackReport {
  const boxes = ((raw['boxes'] ?? []) as Record<string, unknown>[]).map((box, index) => ({
    box: String(box['box']),
    kind: box['kind'] as 'base' | 'tax' | 'total',
    name: String(box['name']),
    sequence: typeof box['sequence'] === 'number' ? box['sequence'] : (index + 1) * 10,
    print_sequence: typeof box['print_sequence'] === 'number' ? box['print_sequence'] : null,
    plus: (box['plus'] as string[] | undefined) ?? [],
    minus: (box['minus'] as string[] | undefined) ?? [],
    rate: typeof box['rate'] === 'number' ? box['rate'] : null,
    rate_of: (box['rate_of'] as string | undefined) ?? null,
    floor_zero: box['floor_zero'] === true,
    hidden: box['hidden'] === true,
    xml_element: (box['xml_element'] as string | undefined) ?? null,
    legal_reference: (box['legal_reference'] as string | undefined) ?? null,
    source: (box['source'] as string | undefined) ?? null,
    from: (box['from'] as string[] | undefined) ?? [],
    reads: (box['reads'] as PackReportBox['reads'] | undefined) ?? null,
  })) satisfies PackReportBox[];

  return {
    code: String(raw['code']),
    name: String(raw['name'] ?? raw['code']),
    role: (raw['role'] as PackReportRole | undefined) ?? 'periodic',
    reads_postings_of: (raw['reads_postings_of'] as string | undefined) ?? null,
    periods: normalisePeriods(raw['period']),
    period_default: (raw['period_default'] as string | undefined) ?? null,
    valid_from: String(raw['valid_from'] ?? '1970-01-01'),
    valid_to: (raw['valid_to'] as string | undefined) ?? null,
    legal_reference: (raw['legal_reference'] as string | undefined) ?? null,
    source: (raw['source'] as string | undefined) ?? null,
    deadline: normaliseDeadline(raw['deadline']),
    rounding: normaliseRounding(raw['rounding']),
    file_format: (raw['file_format'] as string | undefined) ?? null,
    short_name: (raw['short_name'] as string | undefined) ?? null,
    territory: (raw['territory'] as string | undefined) ?? null,
    period_anchor_month: (raw['period_anchor_month'] as number | undefined) ?? null,
    filed_by: (raw['filed_by'] as PackReportFiler | undefined) ?? null,
    boxes,
  };
}

function normaliseRounding(raw: unknown): PackRounding | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  return {
    unit: Number(r['unit']),
    legal_reference: String(r['legal_reference'] ?? ''),
    source: (r['source'] as string | undefined) ?? null,
  };
}

function normaliseDeadline(raw: unknown): PackDeadline | null {
  if (raw === null || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  return {
    rule: d['rule'] as PackDeadline['rule'],
    day: (d['day'] as number | undefined) ?? null,
    plus_days: (d['plus_days'] as number | undefined) ?? null,
    months: (d['months'] as number | undefined) ?? null,
    legal_reference: String(d['legal_reference'] ?? ''),
    source: (d['source'] as string | undefined) ?? null,
    payment: normalisePayment(d['payment']),
  };
}

function normalisePayment(raw: unknown): PackPaymentDeadline | null {
  if (raw === null || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  return {
    rule: p['rule'] as PackPaymentDeadline['rule'],
    day: (p['day'] as number | undefined) ?? null,
    plus_days: (p['plus_days'] as number | undefined) ?? null,
  };
}

function normaliseGolden(raw: Record<string, unknown>): PackGolden {
  const year = (raw['fiscal_year'] ?? {}) as Record<string, string>;
  return {
    name: String(raw['name'] ?? ''),
    chart: (raw['chart'] as string | undefined) ?? null,
    territory: (raw['territory'] as string | undefined) ?? null,
    language: (raw['language'] as string | undefined) ?? null,
    fiscalYear: {
      name: String(year['name'] ?? ''),
      start: String(year['start'] ?? ''),
      end: String(year['end'] ?? ''),
    },
    periods: ((raw['periods'] ?? []) as Record<string, string>[]).map((p) => ({
      code: String(p['code']),
      from: String(p['from']),
      to: String(p['to']),
    })),
    statements: (raw['statements'] as string[] | undefined) ?? [],
    contacts: ((raw['contacts'] ?? []) as Record<string, unknown>[]).map((c) => ({
      ref: String(c['ref']),
      name: String(c['name']),
      type: c['type'] as 'customer' | 'supplier',
      country: String(c['country']),
      territory: (c['territory'] as string | undefined) ?? null,
      vat_number: (c['vat_number'] as string | undefined) ?? null,
      auxiliary_code: (c['auxiliary_code'] as string | undefined) ?? null,
      certificates: ((c['certificates'] ?? []) as Record<string, unknown>[]).map((k) => ({
        reference: String(k['reference']),
        territory: (k['territory'] as string | undefined) ?? null,
        valid_from: String(k['valid_from']),
        valid_to: (k['valid_to'] as string | undefined) ?? null,
      })),
    })),
    documents: ((raw['documents'] ?? []) as Record<string, unknown>[]).map((d) => ({
      ref: String(d['ref']),
      type: d['type'] as PackGoldenDocument['type'],
      contact: String(d['contact']),
      date: String(d['date']),
      due_date: (d['due_date'] as string | undefined) ?? null,
      supply_territory: (d['supply_territory'] as string | undefined) ?? null,
      why: String(d['why'] ?? ''),
      lines: ((d['lines'] ?? []) as Record<string, unknown>[]).map((l) => ({
        name: String(l['name']),
        quantity: typeof l['quantity'] === 'number' ? l['quantity'] : 1,
        unit_price: Number(l['unit_price']),
        discount_percent: typeof l['discount_percent'] === 'number' ? l['discount_percent'] : 0,
        tax: (l['tax'] as string | undefined) ?? null,
        account: String(l['account']),
      })),
    })),
    payments: ((raw['payments'] ?? []) as Record<string, unknown>[]).map((p) => ({
      ref: String(p['ref']),
      direction: p['direction'] as 'inbound' | 'outbound',
      date: String(p['date']),
      amount: Number(p['amount']),
      contact: String(p['contact']),
      journal: String(p['journal']),
      match: (p['match'] as string | undefined) ?? null,
      why: String(p['why'] ?? ''),
    })),
  };
}

/**
 * What the scenario names has to exist, and when it happened has to be inside
 * the year it is filed for.
 *
 * A golden whose references are loose fails later, in a test, with a message
 * from Postgres about a null account. Here it fails with the name of the tax
 * nobody declared, which is the same defect found a minute earlier by the
 * person who can still fix it.
 */
function goldenReferences(
  golden: PackGolden,
  charts: PackChart[],
  manifest: Manifest,
  taxes: PackTax[],
  statements: PackStatement[],
  accounts: PackAccount[],
): Issue[] {
  const issues: Issue[] = [];
  const where = 'golden/scenario.json';

  const chart =
    golden.chart === null
      ? charts.find((c) => c.is_default)
      : charts.find((c) => c.code === golden.chart);
  if (chart === undefined) {
    issues.push({
      path: `${where} chart`,
      message: `${String(golden.chart)} is not a chart of this pack (${charts.map((c) => c.code).join(', ')})`,
    });
  }
  const codes = new Set((chart?.accounts ?? accounts).map((a) => a.code));
  const taxCodes = new Map(taxes.map((t) => [t.code, t]));
  const journals = new Set(manifest.journals.map((j) => j.code));

  const { start, end } = golden.fiscalYear;
  if (start >= end) {
    issues.push({ path: `${where} fiscal_year`, message: `${start} is not before ${end}` });
  }

  const inYear = (path: string, date: string): void => {
    if (date < start || date > end) {
      issues.push({ path, message: `${date} falls outside the financial year ${start}..${end}` });
    }
  };

  for (const period of golden.periods) {
    if (period.from > period.to) {
      issues.push({ path: `${where} periods.${period.code}`, message: `${period.from} is after ${period.to}` });
    }
    inYear(`${where} periods.${period.code}.from`, period.from);
    inYear(`${where} periods.${period.code}.to`, period.to);
  }

  const known = new Set(statements.map((st) => st.code));
  for (const code of golden.statements) {
    if (!known.has(code)) {
      issues.push({ path: `${where} statements`, message: `${code} is not a statement of this pack` });
    }
  }

  const contacts = new Set<string>();
  for (const contact of golden.contacts) {
    if (contacts.has(contact.ref)) {
      issues.push({ path: `${where} contacts.${contact.ref}`, message: 'duplicate ref' });
    }
    contacts.add(contact.ref);
  }

  const documents = new Map<string, PackGoldenDocument>();
  for (const document of golden.documents) {
    const at = `${where} documents.${document.ref}`;
    if (documents.has(document.ref)) issues.push({ path: at, message: 'duplicate ref' });
    documents.set(document.ref, document);
    if (!contacts.has(document.contact)) {
      issues.push({ path: at, message: `contact ${document.contact} is not declared by this scenario` });
    }
    inYear(`${at}.date`, document.date);
    const sale = document.type.startsWith('sale');
    for (const [index, line] of document.lines.entries()) {
      if (!codes.has(line.account)) {
        issues.push({
          path: `${at}.lines[${index}]`,
          message: `account ${line.account} is not in chart ${chart?.code ?? '?'}`,
        });
      }
      if (line.tax === null) continue;
      const tax = taxCodes.get(line.tax);
      if (tax === undefined) {
        issues.push({ path: `${at}.lines[${index}]`, message: `tax ${line.tax} is not a tax of this pack` });
        continue;
      }
      // A purchase tax on a sale posts nothing and reports nothing: the
      // scenario would run and its return would be quietly short.
      if (tax.scope !== 'both' && tax.scope !== (sale ? 'sale' : 'purchase')) {
        issues.push({
          path: `${at}.lines[${index}]`,
          message: `tax ${line.tax} is scoped ${tax.scope} and this document is a ${sale ? 'sale' : 'purchase'}`,
        });
      }
      if (document.date < tax.valid_from || (tax.valid_to !== null && document.date > tax.valid_to)) {
        issues.push({
          path: `${at}.lines[${index}]`,
          message: `tax ${line.tax} is not in force on ${document.date}`,
        });
      }
    }
  }

  const seenPayments = new Set<string>();
  for (const payment of golden.payments) {
    const at = `${where} payments.${payment.ref}`;
    if (seenPayments.has(payment.ref)) issues.push({ path: at, message: 'duplicate ref' });
    seenPayments.add(payment.ref);
    if (!contacts.has(payment.contact)) {
      issues.push({ path: at, message: `contact ${payment.contact} is not declared by this scenario` });
    }
    if (!journals.has(payment.journal)) {
      issues.push({ path: at, message: `journal ${payment.journal} is not a journal of this pack` });
    }
    inYear(`${at}.date`, payment.date);
    if (payment.match === null) continue;
    const settled = documents.get(payment.match);
    if (settled === undefined) {
      issues.push({ path: at, message: `matches ${payment.match}, which is not a document of this scenario` });
      continue;
    }
    // A matching is between two sides of the same third-party account, so a
    // customer receipt cannot settle a supplier bill however the amounts add up.
    const expected = settled.type.startsWith('sale') ? 'inbound' : 'outbound';
    if (payment.direction !== expected) {
      issues.push({
        path: at,
        message: `is ${payment.direction} and settles ${settled.type} ${settled.ref}, which needs an ${expected} payment`,
      });
    }
    if (payment.date < settled.date) {
      issues.push({ path: at, message: `is dated before the document it settles (${settled.date})` });
    }
  }

  return issues;
}

/**
 * The tokens a document number may be built from, and the one that counts.
 *
 * `{CODE}` is the series, `{YYYY}` or `{YY}` the year, `{MM}` the month, and
 * a run of `N` is the counter, zero-padded to its own length. Nothing reads
 * the pattern yet — `next_entry_number()` produces `CODE/YYYY/NNNN` — so the
 * check here is that the pattern is *readable*: no token nobody defined, and
 * a counter somewhere, because a number without one is not a number.
 */
const NUMBER_FORMAT_TOKEN = /\{([^{}]*)\}/g;
const KNOWN_NUMBER_TOKEN = /^(CODE|YYYY|YY|MM|N+)$/;

/** The two numbering styles that forbid a hole. The other two allow one. */
const GAPLESS_NUMBERING = new Set(['gapless_per_year', 'gapless']);

/**
 * One `{ legal_reference, source }` of the manifest, or the pair of nulls that
 * stands for a rule citing nothing. The shape is the schema's business — a
 * `legal_reference` that is present is a non-empty string there — so this only
 * has to survive the section being absent altogether.
 */
function ruleReference(raw: unknown): PackRuleReference {
  if (raw === null || typeof raw !== 'object') return { ...NO_REFERENCE };
  const entry = raw as Record<string, unknown>;
  return {
    legal_reference: (entry['legal_reference'] as string | null | undefined) ?? null,
    source: (entry['source'] as string | null | undefined) ?? null,
  };
}

/**
 * `documents`, `einvoicing` and `bank`, normalised into the row they compile
 * to. A section left out is not an error and not a default: every field comes
 * out null, and `country_defaults` holds null, and a reader that needs the
 * value raises rather than borrowing another country's answer.
 */
function normaliseDocumentRules(manifest: Manifest): PackDocumentRules {
  const documents = (manifest['documents'] ?? {}) as Record<string, unknown>;
  const einvoicing = (manifest['einvoicing'] ?? {}) as Record<string, unknown>;
  const bank = (manifest['bank'] ?? {}) as Record<string, unknown>;
  const numbering = documents['numbering'] as string | undefined;

  const mentions = ((documents['mentions'] ?? []) as Record<string, unknown>[]).map(
    (mention, index) =>
      ({
        code: String(mention['code']),
        applies_when: String(mention['applies_when']),
        text: String(mention['text']),
        text_i18n: (mention['text_i18n'] as Record<string, string> | undefined) ?? {},
        sequence: typeof mention['sequence'] === 'number' ? mention['sequence'] : (index + 1) * 10,
        valid_from: String(mention['valid_from'] ?? '1970-01-01'),
        valid_to: (mention['valid_to'] as string | undefined) ?? null,
        legal_reference: (mention['legal_reference'] as string | undefined) ?? null,
        source: (mention['source'] as string | undefined) ?? null,
      }) satisfies PackMention,
  );

  const invoiceLabels = Object.entries((documents['invoice_labels'] ?? {}) as Record<string, Record<string, unknown>>).map(
    ([key, label]) =>
      ({
        key,
        text: String(label['text']),
        text_i18n: {},
        legal_reference: String(label['legal_reference']),
        source: (label['source'] as string | undefined) ?? null,
      }) satisfies PackInvoiceLabel,
  );

  const references = (documents['references'] ?? {}) as Record<string, unknown>;

  return {
    numbering_gapless: numbering === undefined ? null : GAPLESS_NUMBERING.has(numbering),
    number_format: (documents['number_format'] as string | undefined) ?? null,
    number_shape: (documents['number_shape'] as PackNumberShape | undefined) ?? null,
    legal_payment_days: (documents['legal_payment_days'] as number | null | undefined) ?? null,
    late_payment_reference: (documents['late_payment_reference'] as string | null | undefined) ?? null,
    tax_point_rule: (documents['tax_point'] as string | undefined) ?? null,
    numbering_reference: ruleReference(references['numbering']),
    payment_terms_reference: ruleReference(references['payment_terms']),
    tax_point_reference: ruleReference(references['tax_point']),
    posted_edit_policy: (documents['posted_edit_policy'] as string | undefined) ?? null,
    posted_edit_policy_reference: ruleReference(references['posted_edit_policy']),
    einvoice_profile: (einvoicing['profile'] as string | null | undefined) ?? null,
    einvoice_mandatory_from: (einvoicing['mandatory_from'] as string | null | undefined) ?? null,
    einvoice_obligation: (einvoicing['obligation'] as EinvoiceObligation | undefined) ?? null,
    // `einvoicing` carries its citation flat, beside the profile, because the
    // section is one rule: there is nothing else in it to tell apart.
    einvoice_reference: ruleReference(einvoicing),
    einvoice_fiscalisation: normaliseFiscalisation(einvoicing['fiscalisation']),
    party_scheme: (einvoicing['party_scheme'] as string | null | undefined) ?? null,
    vat_scheme: (einvoicing['vat_scheme'] as string | null | undefined) ?? null,
    bank_account_scheme: (bank['account_scheme'] as string | undefined) ?? null,
    bank_statement_formats: (bank['statement_formats'] as string[] | undefined) ?? [],
    payment_formats: (bank['payment_formats'] as string[] | undefined) ?? [],
    fiscal_year_default: (manifest.defaults['fiscal_year_default'] as string | undefined) ?? null,
    mentions,
    invoice_labels: invoiceLabels,
  };
}

const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const numberOrNull = (value: unknown): number | null => (typeof value === 'number' ? value : null);
const modesOf = (value: unknown): FiscalSubmissionMode[] =>
  Array.isArray(value) ? (value as FiscalSubmissionMode[]) : [];
const turnoverOf = (value: unknown): PackTurnover => {
  const turnover = (value ?? {}) as Record<string, unknown>;
  return { amount: Number(turnover['amount']), currency: String(turnover['currency'] ?? '') };
};

/**
 * `einvoicing.fiscalisation`, read into the shape the core and the seed use.
 * Absent is null — the country has no such regime — and never an empty block.
 */
function normaliseFiscalisation(raw: unknown): PackFiscalisation | null {
  if (raw === null || typeof raw !== 'object') return null;
  const block = raw as Record<string, unknown>;
  const hash = (block['hash'] ?? null) as Record<string, unknown> | null;
  const qr = (block['qr'] ?? null) as Record<string, unknown> | null;
  const submission = (block['submission'] ?? {}) as Record<string, unknown>;
  const events = (block['events'] ?? null) as Record<string, unknown> | null;
  const dates = block['mandatory_from'];
  const fields = hash?.['fields'];
  const size = (qr?.['size_mm'] ?? {}) as Record<string, unknown>;
  const quiet = (qr?.['quiet_zone_mm'] ?? null) as Record<string, unknown> | null;
  const mode = String(submission['mode'] ?? '') as FiscalSubmissionMode;
  const modes = modesOf(submission['modes']);
  const clearance = (block['clearance'] ?? null) as Record<string, unknown> | null;
  const exemption = block['exemption'];
  return {
    kind: clearance !== null ? 'clearance' : hash === null ? 'reporting' : 'chained',
    mandatory_from:
      typeof dates === 'string'
        ? [{ who: null, from: dates }]
        : Array.isArray(dates)
          ? (dates as Record<string, unknown>[]).map((entry) => ({
              who: String(entry['who']),
              from: String(entry['from']),
              ...(entry['turnover_above'] === undefined ? {} : { turnover_above: turnoverOf(entry['turnover_above']) }),
              ...(entry['legal_reference'] === undefined ? {} : { legal_reference: String(entry['legal_reference']) }),
              ...(entry['source'] === undefined ? {} : { source: textOrNull(entry['source']) }),
            }))
          : [],
    ...(Array.isArray(exemption)
      ? {
          exemption: (exemption as Record<string, unknown>[]).map((entry) => ({
            turnover_below: turnoverOf(entry['turnover_below']),
            valid_from: String(entry['valid_from']),
            legal_reference: String(entry['legal_reference'] ?? ''),
            source: textOrNull(entry['source']),
          })),
        }
      : {}),
    ...(clearance === null
      ? {}
      : {
          clearance: {
            verification: clearance['verification'] as PackClearance['verification'],
            ...(clearance['verification_url'] === undefined
              ? {}
              : (() => {
                  const link = clearance['verification_url'] as Record<string, unknown>;
                  return {
                    verification_url: {
                      production: String(link['production']),
                      ...(link['test'] === undefined ? {} : { test: String(link['test']) }),
                      legal_reference: textOrNull(link['legal_reference']),
                      source: textOrNull(link['source']),
                    },
                  };
                })()),
            ...(clearance['printed'] === undefined
              ? {}
              : (() => {
                  const printed = clearance['printed'] as Record<string, unknown>;
                  return {
                    printed: {
                      ...(printed['heading'] === undefined ? {} : { heading: String(printed['heading']) }),
                      fields: ((printed['fields'] ?? []) as Record<string, unknown>[]).map((entry) => ({
                        field: entry['field'] as NonNullable<PackClearance['printed']>['fields'][number]['field'],
                        label: String(entry['label']),
                      })),
                    },
                  };
                })()),
            cancellation_window: textOrNull(clearance['cancellation_window']),
            rejection_window: textOrNull(clearance['rejection_window']),
            legal_reference: textOrNull(clearance['legal_reference']),
            source: textOrNull(clearance['source']),
          },
        }),
    announced_from: textOrNull(block['announced_from']),
    announced_by: textOrNull(block['announced_by']),
    announced_on: textOrNull(block['announced_on']),
    format: String(block['format'] ?? ''),
    hash:
      hash === null
        ? null
        : {
            algorithm: String(hash['algorithm'] ?? ''),
            code: textOrNull(hash['code']),
            encoding: textOrNull(hash['encoding']),
            separator: textOrNull(hash['separator']),
            fields: Array.isArray(fields)
              ? { '*': fields.map(String) }
              : Object.fromEntries(
                  Object.entries((fields ?? {}) as Record<string, unknown>).map(([kind, list]) => [kind, (list as unknown[]).map(String)]),
                ),
            legal_reference: textOrNull(hash['legal_reference']),
            source: textOrNull(hash['source']),
          },
    qr:
      qr === null
        ? null
        : {
            url: textOrNull(qr['url']),
            services: ((qr['services'] ?? []) as Record<string, unknown>[]).map((service) => ({
              modes: modesOf(service['modes']),
              environment: service['environment'] as 'production' | 'test',
              url: String(service['url']),
            })),
            parameters: ((qr['parameters'] ?? []) as unknown[]).map(String),
            standard: textOrNull(qr['standard']),
            error_correction: String(qr['error_correction'] ?? ''),
            size_mm: { min: Number(size['min']), max: Number(size['max']) },
            quiet_zone_mm:
              quiet === null ? null : { min: Number(quiet['min']), recommended: numberOrNull(quiet['recommended']) },
            label: textOrNull(qr['label']),
            legal_reference: textOrNull(qr['legal_reference']),
            source: textOrNull(qr['source']),
          },
    mention: ((block['mention'] ?? []) as Record<string, unknown>[]).map((entry) => ({
      text: String(entry['text']),
      alternatives: ((entry['alternatives'] ?? []) as unknown[]).map(String),
      modes: modesOf(entry['modes']),
      legal_reference: textOrNull(entry['legal_reference']),
      source: textOrNull(entry['source']),
    })),
    submission: {
      mode,
      modes: modes.length === 0 ? [mode] : modes,
      batch_max: numberOrNull(submission['batch_max']),
      interval_seconds: numberOrNull(submission['interval_seconds']),
      retry_seconds: numberOrNull(submission['retry_seconds']),
      channel: textOrNull(submission['channel']),
      cadence: ((submission['cadence'] ?? []) as Record<string, unknown>[]).map((entry) => {
        const due = (entry['due'] ?? {}) as Record<string, unknown>;
        return {
          who: String(entry['who']),
          data: String(entry['data']),
          period: entry['period'] as FiscalCadence['period'],
          due: { rule: due['rule'] as FiscalCadence['due']['rule'], days: numberOrNull(due['days']), day: numberOrNull(due['day']) },
          legal_reference: textOrNull(entry['legal_reference']),
          source: textOrNull(entry['source']),
        };
      }),
      legal_reference: textOrNull(submission['legal_reference']),
      source: textOrNull(submission['source']),
    },
    events:
      events === null
        ? null
        : {
            summary_every_hours: Number(events['summary_every_hours']),
            modes: modesOf(events['modes']),
            legal_reference: textOrNull(events['legal_reference']),
            source: textOrNull(events['source']),
          },
    reported: ((block['reported'] ?? []) as Record<string, unknown>[]).map((entry) => ({
      what: String(entry['what']),
      by: Array.isArray(entry['by']) ? (entry['by'] as ('supplier' | 'customer')[]) : ['supplier'],
      legal_reference: textOrNull(entry['legal_reference']),
      source: textOrNull(entry['source']),
    })),
    tax_attributes: Object.fromEntries(
      Object.entries((block['tax_attributes'] ?? {}) as Record<string, Record<string, unknown>>).map(([code, attributes]) => [
        code,
        Object.fromEntries(Object.entries(attributes).map(([name, value]) => [name, String(value)])),
      ]),
    ),
    ...(block['line_attributes'] === undefined
      ? {}
      : {
          line_attributes: Object.fromEntries(
            Object.entries(block['line_attributes'] as Record<string, unknown>).map(([name, value]) => [name, String(value)]),
          ),
        }),
    legal_reference: String(block['legal_reference'] ?? ''),
    source: String(block['source'] ?? ''),
  };
}

/** A calendar day that exists: `2027-02-30` matches the pattern and is no day. */
function isCalendarDay(day: string): boolean {
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

/**
 * What the schema cannot say about a fiscalisation block: days that exist,
 * an obligation either in force or announced and never both, an announcement
 * that says who made it and when, a size whose minimum is not above its
 * maximum, a mode named that the law does not allow, a list that names a
 * field twice, a cadence for a regime that sends no batch, a tax the pack
 * does not carry, an obligation phased by size whose thresholds do not fall
 * as the days move on or are stated in two currencies, thresholds of
 * exemption out of order, a clearance regime that keeps invoices from the
 * authority. The register keys it cites are checked with every other
 * reference.
 */
function fiscalisationReferences(block: PackFiscalisation | null, taxCodes: Set<string>): Issue[] {
  if (block === null) return [];
  const issues: Issue[] = [];
  const where = 'pack.json einvoicing.fiscalisation';

  const categories = new Set<string>();
  for (const entry of block.mandatory_from) {
    if (!isCalendarDay(entry.from)) {
      issues.push({ path: `${where}.mandatory_from`, message: `${entry.from} is not a day of the calendar` });
    }
    const key = entry.who ?? '';
    if (categories.has(key)) {
      issues.push({ path: `${where}.mandatory_from`, message: `names the category ${entry.who ?? '(all)'} twice` });
    }
    categories.add(key);
  }

  // An announced day is not an obligation: one or the other, and the announcement says who and when.
  if (block.announced_from !== null && block.mandatory_from.length > 0) {
    issues.push({
      path: `${where}.announced_from`,
      message: 'is given beside mandatory_from: an obligation is either in force, from mandatory_from, or only announced, from announced_from',
    });
  }
  const announcement = [block.announced_from, block.announced_by, block.announced_on];
  if (announcement.some((value) => value !== null) && announcement.some((value) => value === null)) {
    issues.push({
      path: `${where}.announced_from`,
      message: 'an announced obligation gives announced_from, announced_by and announced_on together: the day it would start, who announced it, and when',
    });
  }
  for (const [name, day] of [['announced_from', block.announced_from], ['announced_on', block.announced_on]] as const) {
    if (day !== null && !isCalendarDay(day)) issues.push({ path: `${where}.${name}`, message: `${day} is not a day of the calendar` });
  }
  if (block.announced_from !== null && block.announced_on !== null && block.announced_on > block.announced_from) {
    issues.push({ path: `${where}.announced_on`, message: `${block.announced_on} is after the day announced, ${block.announced_from}` });
  }

  // A phased obligation by size: thresholds that fall as the dates move on, in one currency.
  const sized = block.mandatory_from.filter((entry) => entry.turnover_above !== undefined);
  if (sized.length > 0 && sized.length < block.mandatory_from.length) {
    issues.push({ path: `${where}.mandatory_from`, message: 'sets some categories by turnover_above and not others: a phased obligation by size sizes every step' });
  }
  const ordered = [...sized].sort((a, b) => a.from.localeCompare(b.from));
  for (const [index, entry] of ordered.entries()) {
    const before = ordered[index - 1];
    if (before !== undefined && before.turnover_above!.amount <= entry.turnover_above!.amount) {
      issues.push({
        path: `${where}.mandatory_from`,
        message: `${entry.who ?? '(all)'} from ${entry.from} is bound above ${entry.turnover_above!.amount}, not below the ${before.turnover_above!.amount} of the step before it: a phased obligation reaches smaller taxpayers later`,
      });
    }
  }
  const exemptions = block.exemption ?? [];
  const currencies = new Set([...sized.map((entry) => entry.turnover_above!.currency), ...exemptions.map((entry) => entry.turnover_below.currency)]);
  if (currencies.size > 1) {
    issues.push({ path: where, message: `states its thresholds in ${[...currencies].join(' and ')}: one currency, the one the law states them in` });
  }
  for (const [index, entry] of exemptions.entries()) {
    const path = `${where}.exemption[${index}]`;
    if (!isCalendarDay(entry.valid_from)) issues.push({ path: `${path}.valid_from`, message: `${entry.valid_from} is not a day of the calendar` });
    const before = exemptions[index - 1];
    if (before !== undefined && before.valid_from >= entry.valid_from) {
      issues.push({ path: `${path}.valid_from`, message: `${entry.valid_from} is not after ${before.valid_from}: the thresholds are listed oldest first, one per day` });
    }
  }
  if (block.clearance !== undefined && block.hash !== null) {
    issues.push({ path: `${where}.clearance`, message: 'is given beside hash: a regime either chains its records, with hash, or has its invoices cleared by the authority, with clearance' });
  }
  if (block.clearance !== undefined) {
    const path = `${where}.clearance`;
    const { verification, verification_url: link, printed } = block.clearance;
    if (verification === 'computed' && link === undefined) {
      issues.push({ path: `${path}.verification_url`, message: 'is missing: a link the issuer computes is computed from a template the pack gives' });
    }
    if (verification !== 'computed' && link !== undefined) {
      issues.push({ path: `${path}.verification_url`, message: `is given while verification is ${verification}: the issuer builds the link only where it is computed` });
    }
    const words = new Set<string>(INVOICE_LABEL_KEYS);
    for (const [index, key] of [printed?.heading, ...(printed?.fields ?? []).map((entry) => entry.label)].entries()) {
      if (key !== undefined && !words.has(key)) {
        issues.push({ path: `${path}.printed`, message: `names the label ${key}${index === 0 ? ' as its heading' : ''}, which the invoice layout does not have (${[...words].filter((w) => w.startsWith('clearance')).join(', ')} are its words for a validation)` });
      }
    }
    const fields = (printed?.fields ?? []).map((entry) => entry.field);
    if (new Set(fields).size !== fields.length) issues.push({ path: `${path}.printed.fields`, message: 'names a column twice' });
  }
  if (block.clearance !== undefined && block.submission.modes.includes('none')) {
    issues.push({ path: `${where}.submission.modes`, message: 'names none under a clearance regime: an invoice the authority never receives is never validated' });
  }

  for (const [kind, fields] of Object.entries(block.hash?.fields ?? {})) {
    const seen = new Set<string>();
    for (const field of fields ?? []) {
      if (seen.has(field)) issues.push({ path: `${where}.hash.fields`, message: `${kind === '*' ? 'the list' : kind} names ${field} twice` });
      seen.add(field);
    }
  }

  const allowed = new Set(block.submission.modes);
  if (!allowed.has(block.submission.mode)) {
    issues.push({
      path: `${where}.submission.mode`,
      message: `is ${block.submission.mode}, which submission.modes does not list (${block.submission.modes.join(', ')})`,
    });
  }
  if (new Set(block.submission.modes).size !== block.submission.modes.length) {
    issues.push({ path: `${where}.submission.modes`, message: 'names a mode twice' });
  }
  if (block.submission.batch_max !== null && !allowed.has('batch')) {
    issues.push({ path: `${where}.submission.batch_max`, message: 'sizes a batch, and batch is not a mode this regime allows' });
  }
  if (block.submission.cadence.length > 0 && !allowed.has('batch')) {
    issues.push({ path: `${where}.submission.cadence`, message: 'sets the periods of a batch, and batch is not a mode this regime allows' });
  }
  const periods = new Set<string>();
  for (const [index, entry] of block.submission.cadence.entries()) {
    const path = `${where}.submission.cadence[${index}]`;
    const key = `${entry.who}/${entry.data}`;
    if (periods.has(key)) issues.push({ path, message: `names ${entry.data} of ${entry.who} twice` });
    periods.add(key);
    if (entry.due.rule === 'days_after_period' && (entry.due.days === null || entry.due.day !== null)) {
      issues.push({ path: `${path}.due`, message: 'days_after_period gives days, the number of days after the end of the period, and no day' });
    }
    if (entry.due.rule === 'month_after_period_from_day' && (entry.due.day === null || entry.due.days !== null)) {
      issues.push({ path: `${path}.due`, message: 'month_after_period_from_day gives day, the first day of the month after the period it may be sent, and no days' });
    }
  }
  const scopes = new Set<string>();
  for (const [index, entry] of block.reported.entries()) {
    if (scopes.has(entry.what)) issues.push({ path: `${where}.reported[${index}]`, message: `names ${entry.what} twice` });
    scopes.add(entry.what);
    if (new Set(entry.by).size !== entry.by.length) issues.push({ path: `${where}.reported[${index}].by`, message: 'names a party twice' });
  }
  const modesNamed: { path: string; modes: FiscalSubmissionMode[] }[] = [
    ...block.mention.map((entry, index) => ({ path: `${where}.mention[${index}].modes`, modes: entry.modes })),
    ...(block.events === null ? [] : [{ path: `${where}.events.modes`, modes: block.events.modes }]),
    ...(block.qr?.services ?? []).map((service, index) => ({ path: `${where}.qr.services[${index}].modes`, modes: service.modes })),
  ];
  for (const named of modesNamed) {
    for (const mode of named.modes) {
      if (!allowed.has(mode)) issues.push({ path: named.path, message: `names ${mode}, which submission.modes does not list` });
    }
  }

  const qr = block.qr;
  if (qr !== null) {
    if (qr.size_mm.min > qr.size_mm.max) {
      issues.push({ path: `${where}.qr.size_mm`, message: `min ${qr.size_mm.min} is above max ${qr.size_mm.max}` });
    }
    if (qr.url === null && qr.services.length === 0) {
      issues.push({ path: `${where}.qr`, message: 'names no verification service: give url, or services' });
    }
    // Every mode the law allows has a production service to point at.
    if (qr.url === null) {
      for (const mode of allowed) {
        if (!qr.services.some((service) => service.environment === 'production' && service.modes.includes(mode))) {
          issues.push({ path: `${where}.qr.services`, message: `no production service for the mode ${mode}` });
        }
      }
    }
    for (const url of [qr.url, ...qr.services.map((service) => service.url)]) {
      if (url !== null && !URL.canParse(url)) issues.push({ path: `${where}.qr`, message: `${url} is not a URL` });
    }
  }

  for (const code of Object.keys(block.tax_attributes)) {
    if (!taxCodes.has(code)) {
      issues.push({ path: `${where}.tax_attributes.${code}`, message: `${code} is not a tax of this pack` });
    }
    if (Object.keys(block.tax_attributes[code] ?? {}).length === 0) {
      issues.push({ path: `${where}.tax_attributes.${code}`, message: 'carries no attribute' });
    }
  }
  if (block.line_attributes !== undefined && Object.keys(block.line_attributes).length === 0) {
    issues.push({ path: `${where}.line_attributes`, message: 'carries no attribute: leave it out' });
  }
  return issues;
}

/**
 * What the schema cannot say about the document rules.
 *
 * The closed vocabularies — the condition of a mention, the tax point, the
 * bank formats, the four digits of an ISO 6523 scheme, the shape of a date —
 * are all in `packs/schema/pack.1.json`, so they are checked before this runs
 * and an editor sees them too. What is left is the handful of things one
 * field cannot know about another.
 */
function documentReferences(rules: PackDocumentRules): Issue[] {
  const issues: Issue[] = [];
  const where = 'pack.json documents';

  const seen = new Set<string>();
  for (const mention of rules.mentions) {
    if (seen.has(mention.code)) {
      issues.push({ path: `${where}.mentions.${mention.code}`, message: 'duplicate mention code' });
    }
    seen.add(mention.code);
    if (mention.valid_to !== null && mention.valid_to < mention.valid_from) {
      issues.push({
        path: `${where}.mentions.${mention.code}`,
        message: `valid_to ${mention.valid_to} is before valid_from ${mention.valid_from}`,
      });
    }
    if (mention.legal_reference === null) {
      issues.push({
        path: `${where}.mentions.${mention.code}`,
        message: 'names no legal_reference; a sentence the law requires cites the article that requires it',
      });
    }
  }

  const format = rules.number_format;
  if (format !== null) {
    let counters = 0;
    for (const [, token] of format.matchAll(NUMBER_FORMAT_TOKEN)) {
      const name = token ?? '';
      if (!KNOWN_NUMBER_TOKEN.test(name)) {
        issues.push({
          path: `${where}.number_format`,
          message: `{${name}} is not a token; write {CODE}, {YYYY}, {YY}, {MM} or a run of N for the counter`,
        });
        continue;
      }
      if (name.startsWith('N')) counters += 1;
    }
    if (counters !== 1) {
      issues.push({
        path: `${where}.number_format`,
        message:
          counters === 0
            ? 'carries no counter; write {NNNN} where the sequence goes'
            : `carries ${counters} counters, and a number is drawn from one`,
      });
    }
  }

  // A date for an obligation nobody named, or the other way round: both are a
  // half-declared pack, and both come out as a column that cannot be read.
  if (rules.einvoice_mandatory_from !== null && rules.einvoice_profile === null) {
    issues.push({
      path: 'pack.json einvoicing',
      message: 'mandatory_from names a day an obligation starts, and no profile says what becomes obligatory',
    });
  }
  // The word and the date say the same thing twice, so they have to agree: an
  // obligation starts on a day, and the absence of one starts on none.
  if (rules.einvoice_obligation === 'mandatory' && rules.einvoice_mandatory_from === null) {
    issues.push({
      path: 'pack.json einvoicing',
      message: 'obligation is mandatory and mandatory_from names no day it starts',
    });
  }
  const dated = rules.einvoice_mandatory_from !== null;
  if (rules.einvoice_obligation !== null && rules.einvoice_obligation !== 'mandatory' && dated) {
    issues.push({
      path: 'pack.json einvoicing',
      message:
        `obligation is ${rules.einvoice_obligation} and mandatory_from names ${rules.einvoice_mandatory_from}, ` +
        'a day from which it binds everybody; write that day in the legal reference instead',
    });
  }
  if (rules.einvoice_obligation !== null && rules.einvoice_reference.legal_reference === null) {
    issues.push({
      path: 'pack.json einvoicing',
      message: `obligation is ${rules.einvoice_obligation} and no legal_reference says which text decides it`,
    });
  }

  // The one document rule that loosens rather than binds. A pack left silent
  // is read as `reversal_only`, and a pack that says otherwise lets a posted
  // entry be taken away — so it says which text allows that, on every status,
  // and a community pack is not excused the way it is for a rule that binds.
  if (rules.posted_edit_policy === 'unpost_if_untouched' && rules.posted_edit_policy_reference.legal_reference === null) {
    issues.push({
      path: `${where}.posted_edit_policy`,
      message:
        'lets a posted document go back to draft and cites no article that allows it; ' +
        'add "legal_reference" under documents.references.posted_edit_policy, or leave the rule out',
    });
  }

  return issues;
}

/**
 * Which kind of box a posting feeds. A form knows `base`, `tax` and `total`;
 * a posting knows `base`, `tax` and `tax_on_base`. The share of a tax that
 * nobody recovers reports on the **base** side — it is a cost sitting on a
 * base account, which is exactly why the Belgian grids 82 and 83 carry it
 * together with the base. `vat_return()` says the same thing the other way
 * round, deriving the kind of a ledger line from `tax_line`, which a
 * `tax_on_base` line does not set.
 */
function declarationKind(type: PackPosting['type']): 'base' | 'tax' {
  return type === 'tax' ? 'tax' : 'base';
}

/**
 * `statements.json`, normalised.
 *
 * A statement belongs to the chart that names it: listed by exactly one chart
 * it is that chart's, listed by several or by none it fits every chart of the
 * country. One list, in `pack.json`, decides both what a chart reports on and
 * what a statement applies to — there is no second place to keep in step.
 */
function normaliseStatements(raw: Record<string, unknown>, charts: PackChart[]): PackStatement[] {
  const owners = (code: string): string[] =>
    charts.filter((c) => c.statements.includes(code)).map((c) => c.code);

  return ((raw['statements'] ?? []) as Record<string, unknown>[]).map((statement) => {
    const code = String(statement['code']);
    const named = owners(code);
    const lines = ((statement['lines'] ?? []) as Record<string, unknown>[]).map((line, index) => ({
      code: String(line['code']),
      parent: (line['parent'] as string | undefined) ?? null,
      name: String(line['name']),
      sequence: typeof line['sequence'] === 'number' ? line['sequence'] : (index + 1) * 10,
      sign: (line['sign'] === -1 ? -1 : 1) as 1 | -1,
      declares_sign: line['sign'] !== undefined,
      is_total: line['is_total'] === true,
      plus: (line['plus'] as string[] | undefined) ?? [],
      minus: (line['minus'] as string[] | undefined) ?? [],
      xbrl: (line['xbrl'] as string | undefined) ?? null,
      legal_reference: (line['legal_reference'] as string | undefined) ?? null,
      source: (line['source'] as string | undefined) ?? null,
      rules: ((line['rules'] ?? []) as Record<string, unknown>[]).map((rule, position) => ({
        kind: rule['kind'] as PackStatementRule['kind'],
        code_from: (rule['code_from'] as string | undefined) ?? null,
        code_to: (rule['code_to'] as string | undefined) ?? null,
        account_type: (rule['account_type'] as string | undefined) ?? null,
        side: ((rule['side'] as string | undefined) ?? 'any') as PackStatementRule['side'],
        sequence: typeof rule['sequence'] === 'number' ? rule['sequence'] : (position + 1) * 10,
      })),
    })) satisfies PackStatementLine[];

    return {
      code,
      kind: String(statement['kind']),
      framework: (statement['framework'] as string | undefined) ?? null,
      taxonomy: (statement['taxonomy'] as string | undefined) ?? null,
      name: String(statement['name'] ?? code),
      valid_from: String(statement['valid_from'] ?? '1970-01-01'),
      valid_to: (statement['valid_to'] as string | undefined) ?? null,
      legal_reference: (statement['legal_reference'] as string | undefined) ?? null,
      source: (statement['source'] as string | undefined) ?? null,
      chart_code: named.length === 1 ? (named[0] as string) : null,
      result_in_progress: (statement['result_in_progress'] as PackStatement['result_in_progress'] | undefined) ?? null,
      result_in_progress_name: (statement['result_in_progress_name'] as string | undefined) ?? null,
      lines,
    } satisfies PackStatement;
  });
}

/**
 * What the schema cannot say about a statement.
 *
 * The first four are the rules a declaration form already lives by: a line
 * code is unique, a parent exists, a formula names lines of the same
 * statement, and it never names a total computed after it.
 *
 * The fifth is the one that makes a statement tie out: **every leaf account of
 * every chart it applies to reaches exactly one line**. Two lines may share an
 * account only when their sides exclude each other — a suspense account is a
 * receivable in debit and a payable in credit, and that is one account on one
 * line at a time. A heading account, one with children in the chart, is
 * allowed to reach none: it straddles the lines its children are split over,
 * and nothing is ever posted to it.
 */
/**
 * Shape of a fact key, without knowing any taxonomy: parts separated by `|`,
 * each one a `prefix:member`, the metric first and then the domain members, no
 * prefix twice. `met:am1|bas:m9|rst:m2` is a key; a lone `met:am1` names every
 * amount of the model, and a prefix given twice is two members of one
 * dimension, which no fact has.
 *
 * What a key means is the taxonomy's business, not this file's: the checker
 * refuses what cannot be a key, and the uniqueness rule above catches the key
 * that means two things at once.
 */
function xbrlKeyProblem(key: string): string | null {
  const parts = key.split('|');
  if (parts.some((part) => part !== part.trim() || part === '')) {
    return 'a fact key is parts separated by "|", with nothing empty or padded';
  }
  if (parts.length < 2) {
    return 'a fact key is a metric and at least one domain member, e.g. "met:am1|bas:m9"';
  }
  const seen = new Set<string>();
  for (const part of parts) {
    if (!/^[a-z]+:[a-z0-9]+$/.test(part)) {
      return `"${part}" is not a qualified name such as "bas:m9"`;
    }
    const prefix = part.slice(0, part.indexOf(':'));
    if (seen.has(prefix)) {
      return `two parts in the domain "${prefix}"; a fact has one member per dimension`;
    }
    seen.add(prefix);
  }
  return null;
}

function statementReferences(statements: PackStatement[], charts: PackChart[]): Issue[] {
  const issues: Issue[] = [];
  const seenStatements = new Set<string>();

  for (const statement of statements) {
    const where = `statements.json ${statement.code}`;
    if (seenStatements.has(statement.code)) {
      issues.push({ path: where, message: 'duplicate statement code' });
    }
    seenStatements.add(statement.code);

    const byCode = new Map<string, PackStatementLine>();
    // A fact key names one fact of the taxonomy, so it names one line. Two
    // lines carrying the same key means the key is missing the member that
    // separates them — the two sides of a balance sheet share every member but
    // one, and `met:am1|bas:m25` alone is both totals at once.
    const byXbrl = new Map<string, string>();

    // A fact key is written against one version of one taxonomy. The library
    // that reads the keys carries the table of that version; against another,
    // a key resolves onto a different line and nothing says so. So a statement
    // that carries keys has to name what they were written against. Which
    // library implements that taxonomy is no business of this file: the
    // end-to-end test is where the two are put in the same room.
    if (statement.lines.some((line) => line.xbrl !== null) && statement.taxonomy === null) {
      issues.push({
        path: where,
        message:
          'lines carry fact keys but the statement names no taxonomy; add "taxonomy": "<name>:<version>"',
      });
    }

    for (const line of statement.lines) {
      if (byCode.has(line.code)) {
        issues.push({ path: `${where} ${line.code}`, message: 'duplicate line code' });
      }
      byCode.set(line.code, line);
      if (line.xbrl !== null) {
        const malformed = xbrlKeyProblem(line.xbrl);
        if (malformed !== null) {
          issues.push({ path: `${where} ${line.code}.xbrl`, message: malformed });
        }
        const other = byXbrl.get(line.xbrl);
        if (other !== undefined) {
          issues.push({
            path: `${where} ${line.code}.xbrl`,
            message:
              `${line.xbrl} already names line ${other}. A fact key names one fact: ` +
              'add the member that separates the two lines.',
          });
        }
        byXbrl.set(line.xbrl, line.code);
      }
      if (line.is_total && line.rules.length > 0) {
        issues.push({
          path: `${where} ${line.code}`,
          message: 'a total is computed from other lines; it takes no rule of its own',
        });
      }
      if (!line.is_total && line.plus.length + line.minus.length > 0) {
        issues.push({
          path: `${where} ${line.code}`,
          message: 'only a total is computed from other lines; mark it is_total or drop the formula',
        });
      }
      // A sign on a computed line is applied a second time. Every line a
      // formula names already carries the sign the scheme reads it with —
      // `financial_statement()` applies it when it sums the line from the
      // ledger — and the evaluator then multiplies the total by the total's
      // own sign, so a scheme that flips a credit line and flips the subtotal
      // above it gets the figure back the way it started. It cost the
      // Luxembourg pack a wrong set of golden figures, caught by reading them
      // rather than by any check. `minus` is how a total subtracts.
      if (line.declares_sign && line.plus.length + line.minus.length > 0) {
        issues.push({
          path: `${where} ${line.code}`,
          message:
            'a computed line takes no sign of its own: the lines it names already carry theirs, ' +
            'and a sign here is applied to them a second time. Use minus to subtract.',
        });
      }
    }

    for (const line of statement.lines) {
      if (line.parent !== null && !byCode.has(line.parent)) {
        issues.push({ path: `${where} ${line.code}`, message: `parent ${line.parent} is not a line of this statement` });
      }
      for (const [list, refs] of [
        ['plus', line.plus],
        ['minus', line.minus],
      ] as const) {
        for (const ref of refs) {
          const target = byCode.get(ref);
          if (target === undefined) {
            issues.push({ path: `${where} ${line.code}.${list}`, message: `${ref} is not a line of this statement` });
            continue;
          }
          if (ref === line.code) {
            issues.push({ path: `${where} ${line.code}.${list}`, message: `${ref} is the line itself` });
          }
        }
      }
    }

    // Totals are evaluated in the order they depend on each other, not the
    // order they are printed in — a balance sheet prints a subtotal above the
    // lines it adds up. What that cannot survive is a cycle.
    const resolved = new Set(statement.lines.filter((l) => !l.is_total).map((l) => l.code));
    let pending = statement.lines.filter((l) => l.is_total);
    for (;;) {
      const ready = pending.filter((l) => [...l.plus, ...l.minus].every((ref) => resolved.has(ref)));
      if (ready.length === 0) break;
      for (const line of ready) resolved.add(line.code);
      pending = pending.filter((l) => !resolved.has(l.code));
    }
    if (pending.length > 0 && pending.every((l) => [...l.plus, ...l.minus].every((ref) => byCode.has(ref)))) {
      issues.push({
        path: where,
        message:
          `the totals ${pending.map((l) => l.code).join(', ')} depend on each other and on nothing else. ` +
          'A total is computed from lines that can be computed without it.',
      });
    }

    // No account on two lines of the same statement. Two lines may share one
    // only when their sides exclude each other: a suspense account is a
    // receivable while it is in debit and a payable while it is in credit, and
    // that is still one line at a time.
    const applicable = charts.filter(
      (c) => statement.chart_code === null || statement.chart_code === c.code,
    );
    //
    // A rule by code outranks a rule by account type, as it does in
    // `statement_account_matches()`: an inherited statement takes accounts by
    // type, and the line a pack adds over it takes some of them back by code.
    // So the lines that compete for an account are those reaching it by code,
    // and only where there is none, those reaching it by type.
    for (const chart of applicable) {
      for (const account of chart.accounts) {
        const byCode = statement.lines.filter((line) => line.rules.some((rule) => ruleCatches(rule, account.code)));
        const catches = byCode.length > 0
          ? (rule: PackStatementRule) => ruleCatches(rule, account.code)
          : (rule: PackStatementRule) => rule.kind === 'account_type' && ruleTakes(rule, account);
        const hits = statement.lines.filter((line) => line.rules.some(catches));
        if (hits.length < 2) continue;
        const sides = hits.flatMap((line) => line.rules.filter(catches).map((rule) => rule.side));
        const exclusive = sides.length === 2 && sides.includes('debit') && sides.includes('credit');
        if (!exclusive) {
          issues.push({
            path: `${where} ${chart.code}`,
            message:
              `account ${account.code} reaches ${hits.length} lines (${hits.map((l) => l.code).join(', ')}). ` +
              'Two lines may share an account only when one takes it in debit and the other in credit.',
          });
        }
      }
    }
  }

  // And nothing falls off the edge: every account a chart can be posted to
  // reaches a line of *some* statement of that chart. A heading — an account
  // with children — may reach none, because it straddles the lines its
  // children are split over and nothing is posted to it. This is the check
  // that makes a balance sheet tie out, and the reason `unmapped_accounts()`
  // answers empty on a company that never left the pack.
  for (const chart of charts) {
    const covering = statements.filter(
      (st) => st.chart_code === null || st.chart_code === chart.code,
    );
    if (covering.length === 0) continue;
    const parents = new Set(chart.accounts.map((a) => a.parent).filter((c): c is string => c !== null));
    for (const account of chart.accounts) {
      if (account.type === 'off_balance') continue;
      if (parents.has(account.code)) continue;
      const found = covering.some((st) =>
        st.lines.some((line) => line.rules.some((rule) => ruleTakes(rule, account))),
      );
      if (!found) {
        issues.push({
          path: `statements.json ${chart.code}`,
          message: `account ${account.code} (${account.name}) reaches no line of any statement of this chart`,
        });
      }
    }
  }

  // A chart may only name statements the pack carries.
  const known = new Set(statements.map((s) => s.code));
  for (const chart of charts) {
    for (const code of chart.statements) {
      if (!known.has(code)) {
        issues.push({ path: `pack.json charts.${chart.code}`, message: `${code} is not a statement of this pack` });
      }
    }
  }

  return issues;
}

/**
 * The line of a statement one account lands on, on one side: the rule the
 * SQL ranks first in `statement_account_matches()` — one code, then a range
 * or a head of codes, the longest first, then an account type. Null where no
 * line takes it.
 */
function lineTaking(
  statement: PackStatement,
  account: { code: string; type: string },
  side: 'debit' | 'credit',
): string | null {
  let best: { line: string; rank: number; length: number; sequence: number } | null = null;
  for (const line of statement.lines) {
    for (const rule of line.rules) {
      if (rule.side !== 'any' && rule.side !== side) continue;
      const takes = ruleTakes(rule, account);
      if (!takes) continue;
      const candidate = {
        line: line.code,
        rank: rule.kind === 'account_code' ? 1 : rule.kind === 'account_type' ? 3 : 2,
        length: (rule.code_from ?? '').length,
        sequence: rule.sequence,
      };
      if (
        best === null ||
        candidate.rank < best.rank ||
        (candidate.rank === best.rank &&
          (candidate.length > best.length ||
            (candidate.length === best.length &&
              (candidate.sequence < best.sequence ||
                (candidate.sequence === best.sequence && candidate.line < best.line)))))
      ) {
        best = candidate;
      }
    }
  }
  return best?.line ?? null;
}

/**
 * Where a balance sheet carries the result of the year in progress, and what
 * else those lines take.
 *
 * The SQL decides it in `statement_account_matches()`, and this is the same
 * decision read from the pack: an income or expense account a line catches
 * stays on that line; the rest is moved onto the account the close would
 * leave the result on — the current-year result accounts of a pack that
 * closes into them, retained earnings otherwise — and lands where the rules
 * put that account. A receiving line *combines* the result with something
 * else when it also takes an account that is neither income nor expense nor
 * one of those current-year result accounts: retained earnings, which hold
 * every earlier year, the result brought forward, a reserve, the result
 * awaiting appropriation.
 *
 * `accounts` is a whole chart: what is posted to is its leaves, and the
 * account the result is moved onto may be a heading, as a close may book on
 * one. A framework has no chart, so its accounts are the account types its
 * own rules name.
 */
export function resultInProgressLines(
  statement: PackStatement,
  accounts: { code: string; type: string; parent: string | null }[],
  defaults: Manifest['defaults'] | null,
): { lines: string[]; others: string[] } {
  const parents = new Set(accounts.map((a) => a.parent));
  const leaves = accounts.filter((a) => !parents.has(a.code));
  const isResult = (type: string): boolean => {
    const group = internalGroup(type as AccountType);
    return group === 'income' || group === 'expense';
  };
  const sides = ['credit', 'debit'] as const;
  const lines = new Set<string>();
  let moved = false;
  for (const account of leaves.filter((a) => isResult(a.type))) {
    for (const side of sides) {
      const line = lineTaking(statement, account, side);
      if (line === null) moved = true;
      else lines.add(line);
    }
  }

  const style = defaults?.['closing_style'] as string | undefined;
  const roles = defaults?.roles ?? {};
  const resultAccounts =
    style === 'result_accounts'
      ? [roles['current_year_result_profit'], roles['current_year_result_loss']]
      : [];
  if (moved && style !== undefined) {
    const onto =
      style === 'result_accounts'
        ? { credit: roles['current_year_result_profit'], debit: roles['current_year_result_loss'] }
        : { credit: roles['retained_earnings'], debit: roles['retained_earnings_loss'] ?? roles['retained_earnings'] };
    for (const side of sides) {
      const code = onto[side];
      const account = accounts.find((a) => a.code === code);
      if (code === undefined || code === null || account === undefined) continue;
      const line = lineTaking(statement, account, side);
      if (line !== null) lines.add(line);
    }
  }

  const others = leaves
    .filter((a) => !isResult(a.type) && !resultAccounts.includes(a.code) && a.type !== 'off_balance')
    .filter((a) => sides.some((side) => {
      const line = lineTaking(statement, a, side);
      return line !== null && lines.has(line);
    }))
    .map((a) => a.code);
  return { lines: [...lines].sort(), others: [...new Set(others)].sort() };
}

/**
 * Every balance sheet says how it shows the result of the year in progress,
 * and says what its own model says.
 *
 * `combined` makes `financial_statement_of_kind()` print the result as a
 * sub-line under the line that carries it; `alone` prints the line as it is.
 * Left undecided, a pack would leave a reader unable to tell the year in
 * progress from the result brought forward — so it is refused, and so is a
 * value the scheme and the chart contradict, with the accounts that decide it.
 */
function resultInProgress(statements: PackStatement[], charts: PackChart[], manifest: Manifest | null): Issue[] {
  const issues: Issue[] = [];
  for (const statement of statements) {
    const where = `statements.json ${statement.code}`;
    if (statement.kind !== 'balance_sheet') {
      if (statement.result_in_progress !== null || statement.result_in_progress_name !== null) {
        issues.push({ path: where, message: 'result_in_progress belongs to a balance sheet; drop it here' });
      }
      continue;
    }

    const applicable = charts.filter((c) => statement.chart_code === null || statement.chart_code === c.code);
    const sets =
      applicable.length > 0
        ? applicable.map((chart) => chart.accounts)
        : [
            [...new Set(statement.lines.flatMap((l) => l.rules.map((r) => r.account_type)))]
              .filter((type): type is string => type !== null)
              .map((type) => ({ code: '', type, parent: null })),
          ];
    const found = sets.map((accounts) => resultInProgressLines(statement, accounts, manifest?.defaults ?? null));
    const lines = [...new Set(found.flatMap((f) => f.lines))].sort();
    const others = [...new Set(found.flatMap((f) => f.others))].sort();
    const model: 'combined' | 'alone' = others.length > 0 ? 'combined' : 'alone';
    const receiving = lines.length === 1 ? `line ${lines[0]} receives` : `lines ${lines.join(', ')} receive`;
    const reason =
      model === 'combined'
        ? `${receiving} the result and also take${lines.length === 1 ? 's' : ''} ${others.slice(0, 8).join(', ')}` +
          `${others.length > 8 ? ` and ${others.length - 8} more` : ''}`
        : lines.length > 0
          ? `${receiving} the result and take${lines.length === 1 ? 's' : ''} nothing else`
          : 'no line receives the result';

    if (statement.result_in_progress === null) {
      issues.push({
        path: where,
        message:
          `says nothing of the result of the year in progress. Add "result_in_progress": "${model}" ` +
          `— ${reason}${model === 'combined' ? ', with "result_in_progress_name", the label of its sub-line' : ''}.`,
      });
      continue;
    }
    if (statement.result_in_progress !== model) {
      issues.push({
        path: `${where} result_in_progress`,
        message: `is ${statement.result_in_progress}, and the scheme says ${model}: ${reason}.`,
      });
    }
    if (statement.result_in_progress === 'combined' && statement.result_in_progress_name === null) {
      issues.push({
        path: `${where} result_in_progress_name`,
        message: 'is missing: a combined line shows the result in progress as a sub-line, and the sub-line needs its label',
      });
    }
    if (statement.result_in_progress === 'alone' && statement.result_in_progress_name !== null) {
      issues.push({
        path: `${where} result_in_progress_name`,
        message: 'labels a sub-line that a line holding the result alone never shows; drop it',
      });
    }
  }
  return issues;
}

/**
 * A reference in a plus/minus list, or in an i18n key, to the one box it
 * names. Bare, it has to match exactly one box of the form; qualified
 * (`08:tax`), it names the kind itself — the French CA3 carries a base and a
 * tax on line 08 and the Belgian form never does. Returns the box, or the
 * sentence that says why it does not resolve.
 */
export function resolveBoxRef(ref: string, boxes: PackReportBox[]): PackReportBox | string {
  const [code, kind] = ref.includes(':') ? ref.split(':') : [ref, undefined];
  const matches = boxes.filter((b) => b.box === code && (kind === undefined || b.kind === kind));
  if (matches.length === 0) {
    return kind === undefined
      ? `${ref} is not a box of this form`
      : `${ref} is not a ${kind} box of this form`;
  }
  if (matches.length > 1) {
    return `${ref} is ambiguous: this form carries it as ${matches
      .map((b) => b.kind)
      .join(' and ')}. Write ${matches.map((b) => `${code}:${b.kind}`).join(' or ')}.`;
  }
  return matches[0] as PackReportBox;
}

/**
 * What the schema cannot say about a declaration form: a formula only names
 * boxes of the same form, it names them without ambiguity, it never names
 * itself, and it never names a total that is computed after it — the totals
 * are evaluated once, in the order the form declares them.
 */
/**
 * The cadence the pack proposes, against the cadences its form accepts.
 *
 * `defaults.vat_period` is what a company of this country files on unless it
 * says otherwise, and it is wired onto `companies.vat_period` at install. A
 * pack may leave it out, and three of the four here do: Belgium, France and
 * Luxembourg all make the cadence follow turnover, so proposing one of two
 * lawful answers would be choosing a filing deadline for a company the pack
 * knows nothing about. What a pack may not do is propose a cadence its own
 * form does not accept.
 */
function proposedPeriod(manifest: Manifest, report: PackReport | null): Issue[] {
  const proposed = manifest.defaults['vat_period'] as string | undefined;
  if (proposed === undefined) return [];
  if (report !== null && report.period_default !== null && report.period_default !== proposed) {
    return [
      {
        path: 'defaults.vat_period',
        message:
          `${proposed}, where ${report.code} says it is filed every ${report.period_default}. ` +
          'The form is where a proposal belongs now; say it once, in tax_report.json.',
      },
    ];
  }
  if (report === null) {
    return [
      {
        path: 'defaults.vat_period',
        message: `${proposed}, but this pack carries no declaration form to file on that cadence`,
      },
    ];
  }
  if (!report.periods.includes(proposed)) {
    return [
      {
        path: 'defaults.vat_period',
        message:
          `${proposed} is not a cadence ${report.code} is filed on ` +
          `(${report.periods.join(', ') || 'none declared'})`,
      },
    ];
  }
  return [];
}

/**
 * What holds between the forms of a pack that files more than one: each code
 * once, at most one periodic return for each territory it is filed in — the
 * one `companies.vat_period` mirrors for a company of that territory, which
 * `periodic_return_code()` can only name when there is exactly one — and a form
 * that reads the postings of another names a form of the pack that reads its
 * own, through boxes that form has.
 */
function reportForms(reports: PackReport[]): Issue[] {
  const issues: Issue[] = [];
  const codes = new Set<string>();
  for (const report of reports) {
    if (codes.has(report.code)) issues.push({ path: `tax_report.json ${report.code}`, message: 'the form is declared twice' });
    codes.add(report.code);
  }
  // Two periodic returns are two territories' returns, or one return too many:
  // a company has one periodic return where it is, and the one form of the
  // whole country leaves no room for a second.
  const periodic = reports.filter((report) => report.role === 'periodic');
  const wholeCountry = periodic.filter((report) => report.territory === null);
  const clash =
    periodic.length > 1 && wholeCountry.length > 0
      ? periodic
      : periodic.filter((report) => periodic.some((other) => other !== report && other.territory === report.territory));
  if (clash.length > 1) {
    issues.push({
      path: 'tax_report.json',
      message:
        `${clash.map((report) => report.code).join(', ')} are each declared periodic` +
        (wholeCountry.length > 0 ? '' : ` in ${clash[0]!.territory}`) +
        '; a pack carries one periodic return for the whole country, or one for each territory a form names ' +
        'with territory, and every other form says what it is with role',
    });
  }
  for (const report of reports) {
    if (report.reads_postings_of === null) continue;
    const where = `tax_report.json ${report.code} reads_postings_of`;
    const source = reports.find((other) => other.code === report.reads_postings_of);
    if (source === undefined || source === report) {
      issues.push({ path: where, message: `${report.reads_postings_of} is not another form of this pack` });
      continue;
    }
    if (source.reads_postings_of !== null) {
      issues.push({
        path: where,
        message: `${source.code} reads the postings of ${source.reads_postings_of} itself; name the form the postings are for`,
      });
      continue;
    }
    for (const box of report.boxes) {
      for (const ref of box.from) {
        const target = resolveBoxRef(ref, source.boxes);
        if (typeof target === 'string') {
          issues.push({ path: `tax_report.json ${report.code} ${box.box}.from`, message: `${source.code}: ${target}` });
        } else if (target.kind === 'total') {
          issues.push({
            path: `tax_report.json ${report.code} ${box.box}.from`,
            message: `${ref} is a total of ${source.code}; a box adds up what the ledger wrote, a base or a tax`,
          });
        }
      }
    }
  }
  return issues;
}

function reportReferences(report: PackReport | null, taxes: PackTax[]): Issue[] {
  if (report === null) return [];
  const issues: Issue[] = [];
  const where = report.role === 'periodic' ? 'tax_report.json' : `tax_report.json ${report.code}`;

  // The shape of a deadline, which the database also refuses — said here
  // first, by field, because a seed that fails its constraint names neither.
  const deadline = report.deadline;
  if (deadline !== null) {
    if (deadline.rule === 'day_of_month_after_period' && deadline.day === null) {
      issues.push({ path: `${where} deadline`, message: 'day_of_month_after_period names no day' });
    }
    if (deadline.rule !== 'day_of_month_after_period' && deadline.day !== null) {
      issues.push({ path: `${where} deadline`, message: `${deadline.rule} takes no day` });
    }
    if (deadline.rule === 'depends_on_taxpayer' && deadline.months !== null) {
      issues.push({
        path: `${where} deadline`,
        message: 'depends_on_taxpayer produces no date, so there are no months to read it after',
      });
    }
    if (deadline.rule === 'depends_on_taxpayer' && deadline.plus_days !== null) {
      issues.push({
        path: `${where} deadline`,
        message: 'depends_on_taxpayer produces no date, so there is nothing to add days to',
      });
    }
    // A payment day says what differs from a filing day the pack knows; on a
    // form whose day is assigned per filer there is no such day to differ from.
    const payment = deadline.payment;
    if (payment !== null) {
      if (deadline.rule === 'depends_on_taxpayer') {
        issues.push({
          path: `${where} deadline.payment`,
          message: 'depends_on_taxpayer names no filing day, so there is no other day the tax is paid on',
        });
      }
      if (payment.rule === 'day_of_month_after_period' && payment.day === null) {
        issues.push({ path: `${where} deadline.payment`, message: 'day_of_month_after_period names no day' });
      }
      if (payment.rule !== 'day_of_month_after_period' && payment.day !== null) {
        issues.push({ path: `${where} deadline.payment`, message: `${payment.rule} takes no day` });
      }
    }
  }

  // The unit the form is filed in: a power of ten, which the database also
  // refuses otherwise, and a text that says so. A unit of 0.05 is a coin, not a
  // unit a figure is written in, and belongs to `cash_rounding_unit`.
  const rounding = report.rounding;
  if (rounding !== null) {
    const exponent = Math.log10(rounding.unit);
    if (!(rounding.unit > 0) || !Number.isInteger(Math.round(exponent * 1e9) / 1e9)) {
      issues.push({
        path: `${where} rounding.unit`,
        message: `${rounding.unit} is not a power of ten; a form is filed in units of 1, 10, 0.1…`,
      });
    }
    if (rounding.legal_reference.trim() === '') {
      issues.push({
        path: `${where} rounding`,
        message: 'the unit names no text; say where the form or the law sets it',
      });
    }
  }

  // How often the form is filed. There is no default for this and there must
  // not be one: `tax_report_templates.period` carried `month_or_quarter` as a
  // column default, so a pack that had never thought about its cadence filed
  // on Belgium's, and nothing anywhere said so.
  if (report.periods.length === 0) {
    issues.push({
      path: where,
      message:
        'the form names no cadence; add "period": ["month", "quarter"] — how often it is filed, ' +
        'which nothing can work out on its behalf',
    });
  }
  for (const period of report.periods) {
    if (!PERIOD_ORDER.includes(period)) {
      issues.push({
        path: `${where} period`,
        message: `${period} is not a cadence; use ${PERIOD_ORDER.join(', ')}`,
      });
    }
  }

  // What the form is filed on unless the company has asked for something else.
  // Optional, and refused only when it is a cadence the form is not filed on:
  // whether the law gives a default is a reading of the law, which a legal
  // reference states and a list length cannot.
  if (report.period_default !== null && !report.periods.includes(report.period_default)) {
    issues.push({
      path: `${where} period_default`,
      message:
        `${report.period_default} is not a cadence ${report.code} is filed on ` +
        `(${report.periods.join(', ') || 'none declared'})`,
    });
  }

  // Who files is said of an obligation; every other form already says it
  // through company_filing_periods and the schemes.
  if (report.filed_by !== null && report.role !== 'obligation') {
    issues.push({
      path: `${where} filed_by`,
      message: `${report.code} says who files it, which only a form whose role is obligation does`,
    });
  }

  // A return over the postings has boxes; only an obligation — a deposit, a
  // listing filed elsewhere — may have none.
  if (report.boxes.length === 0 && report.role !== 'obligation') {
    issues.push({
      path: where,
      message: `${report.code} has no boxes; only a form whose role is obligation is filed without any`,
    });
  }

  const seen = new Set<string>();
  for (const box of report.boxes) {
    const key = `${box.box}|${box.kind}`;
    if (seen.has(key)) {
      issues.push({ path: `${where} ${box.box}`, message: `duplicate ${box.kind} box` });
    }
    seen.add(key);
    if (box.from.length > 0 && report.reads_postings_of === null) {
      issues.push({
        path: `${where} ${box.box}`,
        message: `from names boxes of another form, and ${report.code} reads its own postings; say whose with reads_postings_of`,
      });
    }
    if ((box.from.length > 0 || box.reads !== null) && box.kind === 'total') {
      issues.push({
        path: `${where} ${box.box}`,
        message: 'a total is computed from the boxes of its own form; from and reads belong on a base or a tax box',
      });
    }
    if (box.from.length > 0 && box.reads !== null) {
      issues.push({
        path: `${where} ${box.box}`,
        message: `a box holds one figure: the boxes it adds up (from) or ${box.reads}, not both`,
      });
    }
    if (box.kind !== 'total' && (box.plus.length > 0 || box.minus.length > 0)) {
      issues.push({
        path: `${where} ${box.box}`,
        message: 'only a total is computed from other boxes; a base or a tax box is summed from the ledger',
      });
    }
    // A rate is the other way a box is computed, so it is held to the same
    // three things: only a computed box carries one, it carries one way of
    // computing and not two, and the percentage and the box it applies to are
    // declared together.
    if (box.kind !== 'total' && box.rate !== null) {
      issues.push({
        path: `${where} ${box.box}`,
        message: 'only a total is a rate of another box; a base or a tax box is summed from the ledger',
      });
    }
    if (box.rate !== null && (box.plus.length > 0 || box.minus.length > 0)) {
      issues.push({
        path: `${where} ${box.box}`,
        message:
          'a box is a list of boxes or a rate of one box, never both: two ways of computing one ' +
          'figure is the expression language this format does without',
      });
    }
    if ((box.rate === null) !== (box.rate_of === null)) {
      issues.push({
        path: `${where} ${box.box}`,
        message:
          box.rate === null
            ? 'rate_of names a box and no rate is applied to it; declare the two together'
            : 'rate is a percentage of nothing; name the box it applies to with rate_of',
      });
    }
  }

  for (const box of report.boxes) {
    for (const [list, refs] of [
      ['plus', box.plus],
      ['minus', box.minus],
      ['rate_of', box.rate_of === null ? [] : [box.rate_of]],
    ] as const) {
      for (const ref of refs) {
        const target = resolveBoxRef(ref, report.boxes);
        if (typeof target === 'string') {
          issues.push({ path: `${where} ${box.box}.${list}`, message: target });
          continue;
        }
        if (target.box === box.box && target.kind === box.kind) {
          issues.push({ path: `${where} ${box.box}.${list}`, message: `${ref} is the box itself` });
        }
      }
    }
  }

  // A computed box is worked out when the boxes it names have been, not when
  // the form prints it — `evaluate_totals()` has resolved by dependency since
  // it became the one evaluator, and a form prints a subtotal above what it
  // adds up. What that cannot survive is a cycle, and a cycle found here names
  // the boxes while the person who can fix them is still reading the pack.
  // At runtime it is `formula_cycle`, which is a message and never a loop.
  const computed = report.boxes.filter(
    (b) => b.kind === 'total' && (b.plus.length + b.minus.length > 0 || b.rate !== null),
  );
  const sources = (b: PackReportBox): string[] => [
    ...b.plus,
    ...b.minus,
    ...(b.rate_of === null ? [] : [b.rate_of]),
  ];
  const resolved = new Set(
    report.boxes.filter((b) => !computed.includes(b)).map((b) => `${b.box}|${b.kind}`),
  );
  /** Whether a reference names a box already worked out, whatever its kind. */
  const ready = (ref: string): boolean => {
    const target = resolveBoxRef(ref, report.boxes);
    return typeof target === 'string' || resolved.has(`${target.box}|${target.kind}`);
  };
  let pending = [...computed];
  for (;;) {
    const settled = pending.filter((b) => sources(b).every(ready));
    if (settled.length === 0) break;
    for (const b of settled) resolved.add(`${b.box}|${b.kind}`);
    pending = pending.filter((b) => !resolved.has(`${b.box}|${b.kind}`));
  }
  if (pending.length > 0) {
    issues.push({
      path: where,
      message:
        `the boxes ${pending.map((b) => b.box).join(', ')} depend on each other and on nothing else. ` +
        'A computed box is worked out from boxes that can be worked out without it.',
    });
  }

  // Every box a tax posts to has to exist on the form the posting names, or
  // the amount lands nowhere and the return is short without saying so. A
  // posting may name several — the form prints one figure in boxes that are
  // not sums of one another — and each of them is held to the same three
  // things: it is a box of this form, it is of the kind the posting writes,
  // and it is named once.
  for (const tax of taxes) {
    for (const [kind, postings] of Object.entries(tax.postings)) {
      for (const posting of postings) {
        const own = posting.report === report.code;
        const seen = new Set<string>();
        for (const named of posting.boxes) {
          // On its own form a posting names a box bare; on another, with the
          // form in front (`US-NY-ST-100/8081C`). Each is held here to the
          // form it is on, and to nothing else.
          const other = otherFormOf(named);
          if (other === null ? !own : other.form !== report.code || own) continue;
          const box = other === null ? named : other.box;
          if (seen.has(box)) {
            issues.push({
              path: `taxes.json ${tax.code}.${kind}`,
              message: `box ${box} is named twice by one posting; a posting reports an amount to a box once`,
            });
            continue;
          }
          seen.add(box);
          // A total is added up from the boxes below it, so a posting that
          // wrote into one would be counted twice: once by itself and once
          // by the sum.
          const target = resolveBoxRef(`${box}:${declarationKind(posting.type)}`, report.boxes);
          if (typeof target === 'string') {
            issues.push({ path: `taxes.json ${tax.code}.${kind}`, message: `box ${target}` });
          }
        }
      }
    }
  }

  return issues;
}

/**
 * The rows `reference` writes, held to the country of the pack.
 *
 * Its currency is the one its companies keep their books in, and its
 * territories are the country and what lies inside it, each parent listed
 * before its children: the seed writes them in this order, and `parent_code`
 * is a foreign key. Whether a code is also written elsewhere is a question
 * about every pack at once, which `referenceIssues` answers.
 */
function ownReference(manifest: Manifest): Issue[] {
  const issues: Issue[] = [];
  const currency = manifest.reference?.currency;
  if (currency !== undefined && currency.code !== manifest.defaults.currency) {
    issues.push({
      path: 'pack.json reference.currency',
      message: `writes ${currency.code}, and the pack keeps its books in ${manifest.defaults.currency}: it carries its own currency or none`,
    });
  }
  const listed = new Set<string>();
  for (const row of manifest.reference?.territories ?? []) {
    const parent = row.parent_code ?? null;
    const fits =
      row.code === manifest.country ? parent === null : parent !== null && (parent === manifest.country || listed.has(parent));
    if (!fits) {
      issues.push({
        path: `pack.json reference.territories ${row.code}`,
        message:
          `is not ${manifest.country} itself, with no parent, nor inside it, with ${manifest.country} or a ` +
          'territory listed before it as its parent. A pack writes its own territories; one several packs ' +
          'name is a row of supabase/seed/00_territories.sql',
      });
    }
    listed.add(row.code);
  }
  return issues;
}

/** What no schema can check: a code has to name something this pack carries. */
/**
 * Every territory a tax names, held against the reference table.
 *
 * Three refusals, and the first is the reason the columns are foreign keys in
 * the schema: a territory code nobody can look up is a string, and a string is
 * what `jurisdiction` has been since the day it was added — four packs could
 * have spelled California four ways and nothing would have said so.
 *
 * The second is `jurisdiction` itself, now that there is a table to check it
 * against. It stays a different field from `applies_when`: it says who levies
 * the tax, which is a term of the invoice and of a report, where `applies_when`
 * says when the tax can be reached at all. `US-P-0` is the case that keeps them
 * apart — a purchase not subject to the tax, levied by nobody, recorded against
 * the state whose return it belongs to.
 *
 * The third is about the seller only. A pack is keyed on the country its
 * companies file under, so a tax of that pack is a tax its seller owes: a
 * `seller_in` outside the pack's country is a pack claiming another country's
 * law. The buyer and the place of supply are deliberately unconstrained —
 * a supply is taxed where it lands, and where it lands is the whole point.
 */
function territoryReferences(taxes: PackTax[], territories: Territory[]): Issue[] {
  const issues: Issue[] = [];
  for (const tax of taxes) {
    const named: [string, string | null][] = [
      ['applies_when.seller_in', tax.applies_seller_territory],
      ['applies_when.buyer_in', tax.applies_buyer_territory],
      ['applies_when.supply_in', tax.applies_supply_territory],
      ['jurisdiction', tax.jurisdiction],
    ];
    for (const [field, code] of named) {
      if (code === null) continue;
      if (territoryOf(code, territories) !== null) continue;
      issues.push({
        path: `taxes.json ${tax.code}`,
        message:
          `${field} names ${code}, which territories carries no row for. A territory a tax names ` +
          'is a row of supabase/seed/00_territories.sql or of reference.territories of this pack, so ' +
          'that a reader can look it up and a second pack cannot spell it differently',
      });
    }
  }
  return issues;
}

/**
 * The territory a form is filed in is a row of `territories`, inside the
 * pack's own country: a form of another country is that country's pack's.
 */
function formTerritories(manifest: Manifest, reports: PackReport[], territories: Territory[]): Issue[] {
  const issues: Issue[] = [];
  for (const report of reports) {
    const code = report.territory;
    if (code === null) continue;
    const where = `tax_report.json ${report.code} territory`;
    if (territoryOf(code, territories) === null) {
      issues.push({ path: where, message: `${code} is a territory territories carries no row for` });
    } else if (!territoryWithin(code, manifest.country, territories) || code === manifest.country) {
      issues.push({
        path: where,
        message:
          `${code} is not a territory inside ${manifest.country}; a form of the whole country names none, ` +
          "and a form of another country is that country's pack's",
      });
    }
  }
  return issues;
}

/** The same rule, where the pack's own country is what the seller is held to. */
function sellerTerritory(manifest: Manifest, taxes: PackTax[], territories: Territory[]): Issue[] {
  const issues: Issue[] = [];
  for (const tax of taxes) {
    const code = tax.applies_seller_territory;
    if (code === null) continue;
    if (territoryOf(code, territories) === null) continue; // already reported
    if (territoryWithin(code, manifest.country, territories)) continue;
    issues.push({
      path: `taxes.json ${tax.code}`,
      message:
        `applies_when.seller_in names ${code}, which is not inside ${manifest.country}. A pack is ` +
        "keyed on the country its companies file under, so its taxes are the ones their seller owes",
    });
  }
  return issues;
}

/**
 * A relation to the seller's territory, where the pack's country has one.
 *
 * `supply_vs_seller` is read at the level of the seller — a state, a province,
 * a territory inside the country — and `post_document()` refuses a document
 * whose seller is known only by the country. A pack whose country has no
 * territory inside it in the reference table is therefore declaring a
 * condition no document of its companies can ever meet, and that is a pack
 * error to report here rather than an invoice refused a year from now.
 */
function supplyVsSeller(manifest: Manifest, taxes: PackTax[], territories: Territory[]): Issue[] {
  const country = manifest.country;
  const hasInside = territories.some(
    (territory) => territory.code !== country && territoryWithin(territory.code, country, territories),
  );
  const issues: Issue[] = [];
  for (const tax of taxes) {
    if (tax.applies_supply_vs_seller === null || hasInside) continue;
    issues.push({
      path: `taxes.json ${tax.code}`,
      message:
        `applies_when.supply_vs_seller is read at the level of the seller's territory inside ` +
        `${country}, and territories carries no territory inside ${country}. Add the rows the ` +
        'tax is levied in to reference.territories of pack.json first',
    });
  }
  return issues;
}

/**
 * A pack that requires its companies to name a territory has to offer one.
 *
 * `defaults.territory_required` makes `create_company()` and `ekwo init`
 * refuse a company of the country that names no territory inside it, and the
 * list they offer is the reference table's. A country with no territory
 * inside it there would refuse every company it is asked for.
 */
function territoryRequired(manifest: Manifest, territories: Territory[]): Issue[] {
  if (manifest.defaults['territory_required'] !== true) return [];
  const country = manifest.country;
  const inside = territories.some(
    (territory) => territory.code !== country && territoryWithin(territory.code, country, territories),
  );
  if (inside) return [];
  return [
    {
      path: 'pack.json defaults.territory_required',
      message:
        `a company of ${country} would have to name a territory inside ${country}, and territories ` +
        'carries none. Add them to reference.territories of pack.json first',
    },
  ];
}

/**
 * Why a document number does not fit the shape the law gives it, or null.
 *
 * The one reading of a shape on this side, kept to what the database's
 * `number_shape_refusal()` asks of a company's pattern: the number printed with
 * the series in `{CODE}`, the counter at the width of its padding, has to be
 * short enough and written with the characters allowed, and a series that runs
 * on from one year to the next cannot carry the year.
 */
export function numberShapeRefusal(shape: PackNumberShape, format: string, code: string): string | null {
  if (shape.never_restarts === true && /\{(YYYY|YY)\}/.test(format)) {
    return `${format} carries the year, and the series of a document number runs on from one year to the next`;
  }
  const printed = format
    .replaceAll('{CODE}', code)
    .replaceAll('{YYYY}', '2000')
    .replaceAll('{YY}', '00')
    .replaceAll('{MM}', '01')
    .replace(/\{(N+)\}/g, (_token, run: string) => '0'.repeat(run.length));
  if (shape.max_length !== undefined && printed.length > shape.max_length) {
    return `${printed} is ${printed.length} characters long, and a document number is at most ${shape.max_length}`;
  }
  if (shape.characters !== undefined) {
    const allowed = shape.characters;
    const refused = [...printed].find(
      (character) =>
        !(
          (allowed.includes('letters') && /\p{L}/u.test(character)) ||
          (allowed.includes('digits') && /[0-9]/.test(character)) ||
          allowed.includes(character)
        ),
    );
    if (refused !== undefined) {
      return `${printed} is written with "${refused}", and a document number is written with ${allowed.join(', ')} only`;
    }
  }
  return null;
}

/**
 * A pack that gives a document number a shape gives itself one that fits.
 *
 * `documents.number_shape` makes the database refuse a company's pattern, or
 * a journal's prefix, whose numbers do not fit. The pack's own pattern is what
 * every company of the country numbers with until it says otherwise, so it is
 * judged here, printed with the code of each journal the pack carries — and a
 * shape that names a character twice, or none, is no shape at all.
 */
function numberShape(manifest: Manifest, documents: PackDocumentRules): Issue[] {
  const shape = documents.number_shape;
  if (shape === null) return [];
  const path = 'pack.json documents.number_shape';
  if (Object.keys(shape).length === 0) {
    return [{ path, message: 'says nothing: leave it out where the law leaves the shape of a number to the seller' }];
  }
  const issues: Issue[] = [];
  if (shape.characters !== undefined && new Set(shape.characters).size !== shape.characters.length) {
    issues.push({ path: `${path}.characters`, message: 'names a character twice' });
  }
  if (documents.number_format === null) {
    issues.push({ path, message: 'gives a number a shape, and documents.number_format gives it no pattern to judge' });
    return issues;
  }
  for (const journal of manifest.journals) {
    const refusal = numberShapeRefusal(shape, documents.number_format, journal.code);
    if (refusal !== null) {
      issues.push({ path: 'pack.json documents.number_format', message: `journal ${journal.code}: ${refusal}` });
    }
  }
  return issues;
}

function crossReferences(manifest: Manifest, charts: PackChart[], taxes: PackTax[]): Issue[] {
  const issues: Issue[] = [];
  const journals = new Set(manifest.journals.map((j) => j.code));

  // Exactly one default chart, and no code claimed twice inside one chart.
  const defaults = charts.filter((c) => c.is_default);
  if (defaults.length !== 1) {
    issues.push({
      path: 'pack.json charts',
      message:
        defaults.length === 0
          ? 'no chart is the default; `ekwo init` would have nothing to install when nobody names one'
          : `${defaults.length} charts are the default (${defaults.map((c) => c.code).join(', ')}); exactly one is`,
    });
  }
  const chartCodes = new Set<string>();
  for (const chart of charts) {
    if (chartCodes.has(chart.code)) {
      issues.push({ path: `pack.json charts.${chart.code}`, message: 'duplicate chart code' });
    }
    chartCodes.add(chart.code);

    const codes = new Set<string>();
    for (const account of chart.accounts) {
      if (codes.has(account.code)) {
        issues.push({ path: `${chart.file} ${account.code}`, message: 'duplicate account code' });
      }
      codes.add(account.code);
    }
    for (const account of chart.accounts) {
      if (account.parent !== null && !codes.has(account.parent)) {
        issues.push({
          path: `${chart.file} ${account.code}`,
          message: `parent ${account.parent} is not in this chart`,
        });
      }
    }
  }

  // A role and a tax account have to exist in *every* chart: the taxes, the
  // journals and the roles of a country are common to its charts, so a chart
  // that misses one is a company that installs with no payable account or a
  // VAT posting with nowhere to book.
  for (const chart of charts) {
    const codes = new Set(chart.accounts.map((a) => a.code));
    for (const [role, code] of Object.entries(manifest.defaults.roles)) {
      if (code !== null && code !== undefined && !codes.has(code)) {
        issues.push({ path: `defaults.roles.${role}`, message: `${code} is not in chart ${chart.code}` });
      }
    }
    for (const tax of taxes) {
      if (tax.cash_basis_transition_account !== null && !codes.has(tax.cash_basis_transition_account)) {
        issues.push({
          path: `taxes.json ${tax.code}`,
          message: `cash_basis_transition_account ${tax.cash_basis_transition_account} is not in chart ${chart.code}`,
        });
      }
      for (const [kind, postings] of Object.entries(tax.postings)) {
        for (const posting of postings) {
          if (posting.account !== null && !codes.has(posting.account)) {
            issues.push({
              path: `taxes.json ${tax.code}.${kind}`,
              message: `account ${posting.account} is not in chart ${chart.code}`,
            });
          }
        }
      }
      issues.push(...selfAssessedSides(tax, chart));
    }
  }
  for (const [role, code] of Object.entries(manifest.defaults.journal_roles ?? {})) {
    if (code !== undefined && !journals.has(code)) {
      issues.push({ path: `defaults.journal_roles.${role}`, message: `${code} is not a journal of this pack` });
    }
  }
  issues.push(...closingRules(manifest, journals));
  issues.push(...otherComprehensiveIncomeRules(manifest, charts));
  const seen = new Set<string>();
  for (const tax of taxes) {
    if (seen.has(tax.code)) issues.push({ path: `taxes.json ${tax.code}`, message: 'duplicate code' });
    seen.add(tax.code);
    if (tax.group !== undefined) {
      issues.push({
        path: `taxes.json ${tax.code}`,
        message: 'a tax group is reserved for phase 1 and the core does not carry it yet',
      });
    }
    // A tax that falls due on collection waits somewhere, and the place it
    // waits is a fact about the chart, so the pack says it. `post_document`
    // refuses such a tax at posting; this refuses it where it can be read.
    if (tax.cash_basis && tax.cash_basis_transition_account === null) {
      issues.push({
        path: `taxes.json ${tax.code}`,
        message: 'a tax that falls due on collection has to name the account it waits on',
      });
    }
    // A price that holds its tax is divided by one plus the rate, and a fixed
    // amount has no rate to divide by: "the price includes 0.50" is a discount,
    // not a tax. The schema refuses it too, and this is the reading that says
    // so before a seed is written.
    if (tax.price_include && tax.amount_type !== 'percent') {
      issues.push({
        path: `taxes.json ${tax.code}`,
        message:
          'a price that already holds its tax needs a rate to take it back out, and a fixed amount is not one',
      });
    }
    // A tax computed inside its own base divides by one hundred less the
    // rate: a fixed amount has no rate, and a rate of one hundred or more has
    // no base that could contain it. The schema refuses both as well.
    if (tax.base_includes_tax && (tax.amount_type !== 'percent' || !(tax.rate < 100))) {
      issues.push({
        path: `taxes.json ${tax.code}`,
        message:
          'a tax computed inside its own base needs a percentage below 100: the base is the net divided by one less the rate',
      });
    }
    for (const [kind, postings] of Object.entries(tax.postings)) {
      const bases = postings.filter((p) => p.type === 'base');
      if (bases.length > 1) {
        issues.push({ path: `taxes.json ${tax.code}.${kind}`, message: 'more than one base posting' });
      }
      if (tax.cash_basis) {
        // One posting per side, or the transition lines of a document cannot
        // be told apart when the matching sends each of them on. A tax whose
        // postings net out has nothing waiting to collect anyway.
        if (postings.filter((p) => p.type === 'tax').length > 1) {
          issues.push({
            path: `taxes.json ${tax.code}.${kind}`,
            message: 'a tax that falls due on collection takes one tax posting',
          });
        }
        if (postings.some((p) => p.type === 'tax_on_base')) {
          issues.push({
            path: `taxes.json ${tax.code}.${kind}`,
            message: 'a share nobody gets back is a cost, and a cost is not deferred to a payment',
          });
        }
        // And it needs a box to fall due *into*. `settle_cash_basis_tax()`
        // only ever moves a line that carries a box amount, and a posting
        // with no box produces none — so the tax would sit on the transition
        // account for ever, settled by nothing and declared by nothing, with
        // no error anywhere. Refused here, where the pack can be corrected.
        if (postings.some((p) => p.type === 'tax' && p.box === null)) {
          issues.push({
            path: `taxes.json ${tax.code}.${kind}`,
            message:
              'a tax that falls due on collection has to name the box it falls due into, or the amount waits on the transition account for ever',
          });
        }
      }
      for (const posting of postings) {
        if (posting.type === 'tax' && posting.account === null) {
          issues.push({ path: `taxes.json ${tax.code}.${kind}`, message: 'a tax posting needs an account' });
        }
        if (posting.type !== 'tax' && posting.account !== null) {
          issues.push({
            path: `taxes.json ${tax.code}.${kind}`,
            message: `a ${posting.type} posting takes no account: it lands on the account of the document line`,
          });
        }
      }
    }
  }
  return issues;
}

/**
 * A service bought from a supplier abroad — a software subscription, hosting,
 * an API — is the most common purchase of a young company, and a pack that
 * says nothing about it lets the books carry no tax on it at all. So a pack
 * whose taxes include a rated purchase VAT, GST or sales tax either holds a
 * purchase tax for that case, or names it in `not_taxed` with the article
 * that leaves it untaxed in the buyer's hands.
 *
 * The treatment that counts is `foreign_services_received`; inside the
 * European Union's common system of VAT, `intracom_acquisition_services`
 * counts as well, since a Member State's return may well split the two by the
 * supplier's origin. A
 * `not_taxed` entry that names a treatment one of the pack's own purchase taxes
 * carries is refused — a pack cannot both tax a case and say it is untaxed —
 * and so is an `intracom_*` treatment outside the European Union's common
 * system, where no tax may carry it either.
 */
function foreignServices(manifest: Manifest, taxes: PackTax[], regime: VatRegime): Issue[] {
  const issues: Issue[] = [];
  const covering = regime.commonSystem
    ? ['foreign_services_received', 'intracom_acquisition_services']
    : ['foreign_services_received'];
  const purchases = taxes.filter((tax) => tax.scope === 'purchase');
  const notTaxed = manifest.not_taxed ?? [];
  const seen = new Set<string>();
  for (const entry of notTaxed) {
    const path = `pack.json not_taxed.${entry.treatment}`;
    if (seen.has(entry.treatment)) issues.push({ path, message: 'named twice' });
    seen.add(entry.treatment);
    const carrying = purchases.filter((tax) => tax.treatment === entry.treatment).map((tax) => tax.code);
    if (carrying.length > 0) {
      issues.push({
        path,
        message: `says the country leaves ${entry.treatment} untaxed, and ${carrying.join(', ')} taxes it`,
      });
    }
    if (!covering.includes(entry.treatment)) {
      issues.push({
        path,
        message: `${regime.because}, so ${entry.treatment} is not a treatment this pack can leave untaxed`,
      });
    }
  }
  const rated = purchases.filter(
    (tax) => ['vat', 'gst', 'sales_tax'].includes(tax.kind) && tax.amount_type === 'percent' && tax.rate > 0,
  );
  if (rated.length === 0) return issues;
  const covered =
    purchases.some((tax) => covering.includes(tax.treatment)) ||
    notTaxed.some((entry) => covering.includes(entry.treatment));
  if (!covered) {
    issues.push({
      path: 'taxes.json',
      message:
        `${rated.map((tax) => tax.code).join(', ')} tax purchases, and no purchase tax carries ` +
        `${covering.join(' or ')}: add the tax a buyer owes on a service from a supplier abroad, ` +
        'or name the treatment in pack.json not_taxed with the article that leaves it untaxed',
    });
  }
  return issues;
}

/**
 * A tax the buyer self-assesses books it twice: the tax it may deduct, an
 * asset, and the tax it owes, a liability. On a purchase a positive factor
 * keeps the side of the base, the debit, and a negative one takes the credit
 * (`post_document`), so the positive posting is the asset and the negative one
 * the liability — `+100` on the deductible account, `-100` on the one owed.
 * Written the other way round, the books credit the deductible tax and debit
 * the tax owed, and every return still balances, so nothing else notices.
 *
 * Only that paired shape is read: one tax posting on an asset account, one on
 * a liability account, opposite signs. Some charts hold deductible tax under a
 * liability class, and a single tax posting on one says nothing about sides.
 */
function selfAssessedSides(tax: PackTax, chart: PackChart): Issue[] {
  if (tax.scope !== 'purchase') return [];
  const types = new Map(chart.accounts.map((a) => [a.code, a.type]));
  const issues: Issue[] = [];
  for (const [kind, postings] of Object.entries(tax.postings)) {
    const taxPostings = postings.filter((p) => p.type === 'tax');
    if (taxPostings.length !== 2) continue;
    const typeOf = (p: PackPosting) => (p.account === null ? '' : (types.get(p.account) ?? ''));
    const asset = taxPostings.find((p) => typeOf(p).startsWith('asset_'));
    const liability = taxPostings.find((p) => typeOf(p).startsWith('liability_'));
    if (asset === undefined || liability === undefined) continue;
    if (liability.factor > 0 && asset.factor < 0) {
      issues.push({
        path: `taxes.json ${tax.code}.${kind}`,
        message:
          `the positive posting is on liability ${liability.account} and the negative one on asset ${asset.account} ` +
          `in chart ${chart.code}: a self-assessed purchase tax debits the tax it deducts and credits the tax it owes, ` +
          'so the asset takes the positive factor and the liability the negative one',
      });
    }
  }
  return issues;
}

/**
 * What a `closing_style` obliges the rest of the pack to say.
 *
 * The schema carries no default for any of it — a default closing style is
 * one country's mechanism applied to every country that has not spoken, and
 * `OPN` is the journal code Belgium and France happen to use. So a pack that
 * declares a style has to name the accounts and the journal that style needs,
 * and `ekwo pack check` says which one is missing rather than letting
 * `close_fiscal_year` find out on somebody's year end.
 */
function closingRules(manifest: Manifest, journals: Set<string>): Issue[] {
  const issues: Issue[] = [];
  const style = manifest.defaults['closing_style'] as string | undefined;
  if (style === undefined) return issues;

  const roles = manifest.defaults.roles;
  const needed =
    style === 'retained_earnings'
      ? ['retained_earnings']
      : ['current_year_result_profit', 'current_year_result_loss'];
  for (const role of needed) {
    if (roles[role] === undefined || roles[role] === null) {
      issues.push({
        path: `defaults.roles.${role}`,
        message: `a pack that closes with ${style} has to name it`,
      });
    }
  }

  // The revaluation of what is still open in a foreign currency books a gain
  // and a loss on two accounts a chart chooses together: a pack names both or
  // neither, and a close refuses a difference whose account is missing.
  const unrealised = ['fx_unrealised_gain', 'fx_unrealised_loss'];
  const namedUnrealised = unrealised.filter((role) => roles[role] !== undefined && roles[role] !== null);
  if (namedUnrealised.length === 1) {
    const missing = unrealised.find((role) => !namedUnrealised.includes(role))!;
    issues.push({
      path: `defaults.roles.${missing}`,
      message: `a pack that names defaults.roles.${namedUnrealised[0]} has to name ${missing} too`,
    });
  }

  const opening = manifest.defaults.journal_roles?.['opening'];
  if (opening === undefined) {
    issues.push({
      path: 'defaults.journal_roles.opening',
      message: 'a pack that declares a closing_style has to name the journal its opening and year-end entries go on',
    });
  } else if (journals.has(opening)) {
    const journal = manifest.journals.find((j) => j.code === opening);
    if (journal !== undefined && journal.type !== 'opening') {
      issues.push({
        path: 'defaults.journal_roles.opening',
        message: `${opening} is of type ${journal.type}, and the opening journal has to be of type opening`,
      });
    }
  }
  return issues;
}

/**
 * What `defaults.other_comprehensive_income` has to hold, chart by chart.
 *
 * `close_fiscal_year()` leaves the accounts it names out of the result and
 * books them on the account they close to. A head that catches nothing is a
 * typo the close would never notice; a head that catches a balance-sheet
 * account would name something the close never empties; and an account to
 * close to that is itself emptied at the year end would take the figure out
 * of the balance sheet. All three are said here rather than on somebody's
 * year end.
 */
function otherComprehensiveIncomeRules(manifest: Manifest, charts: PackChart[]): Issue[] {
  const rule = otherComprehensiveIncomeOf(manifest);
  if (rule === null) return [];
  const issues: Issue[] = [];
  const path = 'defaults.other_comprehensive_income';
  for (const chart of charts) {
    for (const head of rule.accounts) {
      const caught = chart.accounts.filter((account) => account.code.startsWith(head));
      if (caught.length === 0) {
        issues.push({ path: `${path}.accounts`, message: `${head} is the head of no account of chart ${chart.code}` });
      }
      for (const account of caught.filter((a) => carriedForward(a.type))) {
        issues.push({
          path: `${path}.accounts`,
          message: `${head} catches ${account.code}, a ${account.type} account of chart ${chart.code}; other comprehensive income is an income or expense account`,
        });
      }
    }
    const target = chart.accounts.find((account) => account.code === rule.closes_to);
    if (target === undefined) {
      issues.push({ path: `${path}.closes_to`, message: `${rule.closes_to} is not in chart ${chart.code}` });
    } else if (!carriedForward(target.type)) {
      issues.push({
        path: `${path}.closes_to`,
        message: `${rule.closes_to} is a ${target.type} account of chart ${chart.code}; other comprehensive income closes to an account on the balance sheet`,
      });
    }
  }
  return issues;
}

/**
 * Whether an account of this type stays on the balance sheet from one year to
 * the next, as the generated column `accounts.carries_forward` says: every
 * group but income and expense.
 */
function carriedForward(type: string): boolean {
  if (!(ACCOUNT_TYPES as readonly string[]).includes(type)) return true;
  const group = internalGroup(type as AccountType);
  return group !== 'income' && group !== 'expense';
}

async function readJson(path: string): Promise<unknown> {
  const text = await readFile(path, 'utf8');
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new PackError(`pack_unreadable: ${path} — ${(error as Error).message}`);
  }
}

/**
 * The CSV subset a chart of accounts is written in: a header line, one row
 * per account, no newline inside a field, a field quoted only when it holds a
 * comma or a quote, a quote doubled inside a quoted field. Forty lines,
 * because anything richer is a format nobody can review in a diff.
 */
export function parseCsv(text: string, file: string): Record<string, string>[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n').filter((line) => line.length > 0);
  if (lines.length === 0) throw new PackError(`pack_invalid: ${file} is empty`);
  const header = splitCsvLine(lines[0] as string, file, 1);
  return lines.slice(1).map((line, index) => {
    const fields = splitCsvLine(line, file, index + 2);
    if (fields.length !== header.length) {
      throw new PackError(
        `pack_invalid: ${file} line ${index + 2} has ${fields.length} field(s), the header has ${header.length}`,
      );
    }
    const row: Record<string, string> = {};
    header.forEach((name, position) => {
      row[name] = fields[position] as string;
    });
    return row;
  });
}

function splitCsvLine(line: string, file: string, number: number): string[] {
  const fields: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      if (field.length > 0) throw new PackError(`pack_invalid: ${file} line ${number}: a quote opens mid-field`);
      quoted = true;
      continue;
    }
    if (char === ',') {
      fields.push(field);
      field = '';
      continue;
    }
    field += char;
  }
  if (quoted) throw new PackError(`pack_invalid: ${file} line ${number}: a quoted field never closes`);
  fields.push(field);
  return fields;
}

function emptyToNull(value: string | undefined): string | null {
  return value === undefined || value === '' ? null : value;
}

function parseBoolean(value: string | undefined, where: string): boolean {
  if (value === 'true') return true;
  if (value === 'false' || value === undefined || value === '') return false;
  throw new PackError(`pack_invalid: ${where}: "${value}" is not true or false`);
}

function parseInteger(value: string | undefined, where: string, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new PackError(`pack_invalid: ${where}: "${value}" is not a whole number`);
  return parsed;
}

/**
 * The classifications a pack declares (decision 0078), read and checked.
 *
 * A classification is declared once per country, under the name of the
 * attribute that holds its code, in the snake case of every attribute name. Its pattern is the one
 * thing the database applies to a code, so it has to mean the same there and
 * here: anchored at both ends, and compiling as a JavaScript expression — the
 * classes, ranges and quantifiers a code needs read alike in both dialects.
 */
function classificationSchemes(manifest: Manifest): { schemes: PackClassificationScheme[]; issues: Issue[] } {
  const issues: Issue[] = [];
  const schemes: PackClassificationScheme[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of (manifest.classifications ?? []).entries()) {
    const path = `pack.json classifications.${raw.attribute ?? index}`;
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(String(raw.attribute))) {
      issues.push({ path, message: 'an attribute is a name in snake case, lower-case letters, digits and _, at most forty' });
    }
    if (seen.has(raw.attribute)) issues.push({ path, message: 'the attribute is declared twice' });
    seen.add(raw.attribute);
    const pattern = String(raw.pattern);
    let compiles = true;
    try {
      new RegExp(pattern);
    } catch {
      compiles = false;
    }
    if (!compiles || !pattern.startsWith('^') || !pattern.endsWith('$')) {
      issues.push({ path, message: `the pattern ${pattern} is not an anchored regular expression (^…$)` });
    }
    schemes.push({
      attribute: String(raw.attribute),
      name: String(raw.name),
      pattern,
      legal_reference: String(raw.legal_reference),
      source: raw.source ?? null,
      sequence: (index + 1) * 10,
    });
  }
  return { schemes, issues };
}

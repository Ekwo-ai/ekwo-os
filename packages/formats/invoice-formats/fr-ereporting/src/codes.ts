/**
 * The lists and values of the specification, each with where it is read.
 *
 * Source: Direction générale des Finances publiques, « Dossier de
 * spécifications externes de la facturation électronique », version 3.2 of
 * 30 April 2026, published on impots.gouv.fr — its Annexe 6, « Format
 * sémantique FE e-reporting », version 1.10 (the terms TT-n and groups TG-n),
 * its Annexe 7, « Règles de gestion », version 1.9 (the rules G-n and S-n),
 * and the XSD of flow 10 (`ereporting.xsd`, `report.xsd`, `transaction.xsd`,
 * `payment.xsd`, `parametre.xsd`) of the same archive.
 */

/** What every file declares it follows, in the order of its sources. */
export const SPECIFICATION = 'DGFiP spécifications externes FE v3.2 (2026-04-30) — flux 10 e-reporting, Annexe 6 v1.10, Annexe 7 v1.9';

/** TT-29, rule S1.12: the profile of an e-reporting invoice. */
export const EREPORTING_PROFILE = 'urn.cpro.gouv.fr:1p0:ereporting';

/** TT-7, rule G6.22: the scheme of an accredited platform's registration number. */
export const PLATFORM_SCHEME = '0238';

/** TT-10, rule G7.51: the role of the sender, an accredited platform. */
export const PLATFORM_ROLE = 'WK';

/** TT-12, rule G6.26: the scheme of the declarant's SIREN, the only one accepted. */
export const SIREN_SCHEME = '0002';

/** The ISO 6523 scheme of a SIRET, whose first nine digits are the SIREN of its company. */
export const SIRET_SCHEME = '0009';

/** TT-33-1 / TT-37, rule G2.19: the schemes of a party's identifier. */
export const PARTY_SCHEMES = {
  siren: '0002',
  /** Another Member State of the European Union: the VAT identification number, 18 characters at most. */
  europeanUnion: '0223',
  /** Outside the European Union: the country code and the first 16 characters of the name. */
  outside: '0227',
  /** New Caledonia (RIDET) and French Polynesia (TAHITI): read from the identifiers of a party, never derived. */
  ridet: '0228',
  tahiti: '0229',
} as const;

/** TT-4, rule G8.01. */
export const TRANSMISSION_TYPES = { initial: 'IN', corrective: 'RE' } as const;

/** TT-21, rule G1.01: the types of invoice the specification accepts. A sale invoice is 380, a credit note 381. */
export const INVOICE_TYPES = ['380', '389', '393', '501', '386', '500', '384', '471', '472', '473', '261', '381', '396', '502', '503'] as const;
export const CREDIT_NOTE_TYPES = ['261', '381', '396', '502', '503'] as const;
export const CORRECTIVE_TYPES = ['384', '471', '472', '473'] as const;

/** TT-28, rule G1.02 (the subset a posted document of Ekwo OS can be): goods, services, both. */
export const BUSINESS_PROCESS = { goods: 'B1', service: 'S1', both: 'M1' } as const;

/** TT-81, rule G1.68. */
export const TRANSACTION_CATEGORIES = {
  /** Supplies of goods subject to VAT. */
  goods: 'TLB1',
  /** Supplies of services subject to VAT. */
  service: 'TPS1',
  /** Supplies not subject to VAT in France, distance sales among them. */
  notTaxedInFrance: 'TNT1',
  /** The margin schemes (CGI, art. 266, 1, e, 268 and 297 A). */
  margin: 'TMA1',
} as const;

export const CATEGORY_CODES: readonly string[] = Object.values(TRANSACTION_CATEGORIES);

/** TT-56, rule G2.31: the VAT categories (UNTDID 5305) accepted. */
export const VAT_CATEGORIES = ['S', 'E', 'AE', 'K', 'G', 'O', 'Z'] as const;

/** TT-57, TT-86, TT-93, TT-97, rule G1.24: the rates accepted, as values. */
export const RATES = ['0', '10', '13', '20', '8.5', '19.6', '2.1', '5.5', '7', '20.6', '1.05', '0.9', '1.75', '9.2', '9.6'] as const;

/** TT-202, rules G6.23 and G6.27: the currency of the tax and of the amounts received. */
export const TAX_CURRENCY = 'EUR';

/** TT-59, rule G6.21: the exemption code of a credit note net of tax, allowed on a credit note only. */
export const CREDIT_NOTE_NET_OF_TAX = 'VATEX-FR-CNWVAT';

/**
 * The Member States of the European Union, by ISO 3166-1 alpha-2 code, for
 * scheme `0223` of rule G2.19 — Treaty on European Union, art. 52. A VAT
 * number of Greece starts with `EL`, its country is `GR`.
 */
export const EUROPEAN_UNION_MEMBERS: ReadonlySet<string> = new Set([
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU',
  'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK',
]);

/** Rules G1.05 and G1.104: an identifier of a document or a transmission. */
export const IDENTIFIER = /^(?! )(?!.* {2})(?!.* $)[A-Za-z0-9 +\-_/]+$/;

/** TT-19, TT-30, TT-91 (rule G1.05): an invoice number is 35 characters at most. TT-1 is 50. */
export const MAX_INVOICE_ID = 35;
export const MAX_TRANSMISSION_ID = 50;

/** Rule G1.14: an amount is 19 digits at most, 2 of them after the point. Rule G7.07: 6 for an amount received. */
export const AMOUNT_DIGITS = 19;
export const AMOUNT_DECIMALS = 2;
export const RECEIVED_DECIMALS = 6;

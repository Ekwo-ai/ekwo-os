/**
 * The code lists of the FA(3) structure this package writes, as the schema
 * publishes them: `schemat.xsd` of the pattern 2025/06/25/13775 in the
 * Central Repository of Electronic Document Patterns (CRWDE),
 * `http://crd.gov.pl/wzor/2025/06/25/13775/schemat.xsd`. The descriptions are
 * the schema's own `xsd:documentation`, in Polish.
 *
 * `test/codes.test.ts` reads the schema kept under `test/xsd/` and compares
 * every list with it, so a list here is never a list somebody remembered.
 */

/** TStawkaPodatku, P_12: the rate code of a line. */
export const STAWKA_PODATKU: Readonly<Record<string, string>> = {
  '23': '',
  '22': '',
  '8': '',
  '7': '',
  '5': '',
  '4': '',
  '3': '',
  '0 KR': 'Stawka 0% w przypadku sprzedaży towarów i świadczenia usług na terytorium kraju (z wyłączeniem WDT i eksportu)',
  '0 WDT': 'Stawka 0% w przypadku wewnątrzwspólnotowej dostawy towarów (WDT)',
  '0 EX': 'Stawka 0% w przypadku eksportu towarów',
  'zw': 'zwolnione od podatku',
  'oo': 'odwrotne obciążenie',
  'np I': 'niepodlegające opodatkowaniu- dostawy towarów oraz świadczenia usług poza terytorium kraju, z wyłączeniem transakcji, o których mowa w art. 100 ust. 1 pkt 4 ustawy oraz OSS',
  'np II': 'niepodlegajace opodatkowaniu na terytorium kraju, świadczenie usług o których mowa w art. 100 ust. 1 pkt 4 ustawy',
};

/** TFormaPlatnosci, Platnosc/FormaPlatnosci: how the invoice is paid. */
export const FORMA_PLATNOSCI: Readonly<Record<string, string>> = {
  '1': 'Gotówka',
  '2': 'Karta',
  '3': 'Bon',
  '4': 'Czek',
  '5': 'Kredyt',
  '6': 'Przelew',
  '7': 'Mobilna',
};

/** TKodyKrajowUE, Podmiot2/DaneIdentyfikacyjne/KodUE: the VAT prefixes of the Member States. */
export const KODY_KRAJOW_UE: readonly string[] = [
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'EL', 'HR', 'HU', 'IE',
  'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'XI',
];

/**
 * UNTDID 4461, the payment means of the books, to FormaPlatnosci where the
 * list has a counterpart; a means it has none for is not written.
 */
export const PAYMENT_MEANS: Readonly<Record<string, string>> = {
  '10': '1', // in cash
  '20': '4', // cheque
  '30': '6', // credit transfer
  '31': '6', // debit transfer
  '42': '6', // payment to bank account
  '48': '2', // bank card
  '54': '2', // credit card
  '55': '2', // debit card
  '58': '6', // SEPA credit transfer
  '68': '7', // online payment service
};

/**
 * The groups of totals of the structure, P_13_x with its P_14_x where the
 * group charges tax, by the rate code of P_12 that falls into each.
 */
export const GROUPS: readonly { group: string; codes: readonly string[]; charged: boolean }[] = [
  { group: '1', codes: ['23', '22'], charged: true },
  { group: '2', codes: ['8', '7'], charged: true },
  { group: '3', codes: ['5'], charged: true },
  { group: '6_1', codes: ['0 KR'], charged: false },
  { group: '6_2', codes: ['0 WDT'], charged: false },
  { group: '6_3', codes: ['0 EX'], charged: false },
  { group: '7', codes: ['zw'], charged: false },
  { group: '8', codes: ['np I'], charged: false },
  { group: '9', codes: ['np II'], charged: false },
  { group: '10', codes: ['oo'], charged: false },
];

/**
 * The rate code of an operation that charges no tax of its own, by the
 * treatment of Ekwo OS. A domestic supply is its rate (`23`, `8`…), or `0 KR`
 * at zero; a treatment absent here has no code in the structure.
 */
export const TREATMENT_CODES: Readonly<Record<string, string>> = {
  intracom_goods: '0 WDT',
  export: '0 EX',
  exempt: 'zw',
  domestic_reverse_charge: 'oo',
  intracom_services: 'np II',
  not_subject: 'np I',
};

/**
 * The rate code by UNCL 5305 category, where the row carries no treatment.
 * `K`, an intra-Community supply of the European Union, is goods (`0 WDT`) or services (`np II`)
 * and the category does not say which: it has no entry, and is reported.
 */
export const CATEGORY_CODES: Readonly<Record<string, string>> = {
  Z: '0 KR',
  G: '0 EX',
  E: 'zw',
  AE: 'oo',
  O: 'np I',
};

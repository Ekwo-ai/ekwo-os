/**
 * The XML of e-SLOG 2.0: segments, composites and data elements of UN/EDIFACT
 * INVOIC D.01B, each named by its tag.
 *
 * The schema bounds every data element, most of them shorter than the books
 * do. What does not fit is written as it was given and reported under the tag
 * of the element: an address cut at 35 characters is another address.
 */

import { type Decimal, type Violation, formatDecimal, significantScale } from '../../peppol-ubl/src/index.js';

/** The characters a data element holds, from `eSLOG20_INVOIC_v200.xsd`, for the elements that carry a value of the books. */
const LENGTHS: Readonly<Record<string, number>> = {
  D_0062: 14,
  D_1004: 70,
  D_1082: 6,
  D_1131: 6,
  D_1154: 70,
  D_3036: 70,
  D_3042: 35,
  D_3148: 512,
  D_3155: 4,
  D_3164: 35,
  D_3194: 35,
  D_3207: 3,
  D_3228: 70,
  D_3251: 17,
  D_3412: 256,
  D_3433: 11,
  D_4440: 512,
  D_4441: 17,
  D_4461: 3,
  D_5305: 3,
  D_6345: 3,
  D_6411: 8,
  D_7008: 256,
  D_7140: 35,
};

/** The digits a number holds, all of them and after the point. */
const DIGITS: Readonly<Record<string, readonly [total: number, fraction: number]>> = {
  D_5004: [18, 6],
  D_5118: [15, 6],
  D_5278: [10, 6],
  D_6060: [18, 6],
};

export type Node = string | null;

/** A line break of the books is written as a reference, which the indentation below does not move. */
const escapeXml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '&#10;');

/** `<tag>children</tag>`, or nothing where there are no children. */
export function group(tag: string, ...children: (Node | Node[])[]): Node {
  const present = children.flat().filter((child): child is string => child !== null);
  if (present.length === 0) return null;
  return `<${tag}>\n${present.map((child) => child.replace(/^/gm, '  ')).join('\n')}\n</${tag}>`;
}

/** Writes data elements, and keeps what the schema refuses of them. */
export class Elements {
  readonly violations: Violation[] = [];
  /** The invoice line being written, which a violation names. */
  line: string | null = null;

  #refuse(code: string, message: string): void {
    this.violations.push({ code, message, ...(this.line === null ? {} : { line: this.line }) });
  }

  /** A text, or nothing. `D_3042_2` is the second `D_3042` of its composite, under the same bound. */
  text(tag: string, value: string | null): Node {
    if (value === null || value === '') return null;
    const element = tag.slice(0, 6);
    const most = LENGTHS[element];
    const length = [...value].length;
    if (most !== undefined && length > most) {
      this.#refuse(element, `${element} holds ${most} characters, and this value has ${length}: ${value}`);
    }
    return `<${tag}>${escapeXml(value)}</${tag}>`;
  }

  /** A number, with at least `places` decimals. */
  number(tag: string, value: Decimal | null, places = 0): Node {
    if (value === null) return null;
    const written = formatDecimal(value, places);
    const [total, fraction] = DIGITS[tag] ?? [18, 6];
    if (significantScale(value) > fraction || written.replace(/^-?0*|\./g, '').length > total) {
      this.#refuse(tag, `${tag} holds ${total} digits, ${fraction} of them after the point, and this value does not fit: ${written}`);
    }
    return `<${tag}>${written}</${tag}>`;
  }
}

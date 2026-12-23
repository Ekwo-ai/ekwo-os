/**
 * The XML of an FA(3) file. The schema qualifies every element
 * (`elementFormDefault="qualified"`), so the root declares the namespace of
 * the structure as the default one and every element is written in it.
 *
 * An empty optional element is left out; an empty mandatory element is
 * written empty, so that the file says what it was given and the violations
 * say what is missing.
 */

export interface Element {
  name: string;
  attributes: Record<string, string>;
  children: Element[] | null;
  text: string;
}

export type Node = Element | null;

export function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

export function el(name: string, content: Node | Node[], attributes: Record<string, string> = {}): Element {
  const children = (Array.isArray(content) ? content : [content]).filter((child): child is Element => child !== null);
  return { name, attributes, children, text: '' };
}

/** A leaf with text, written empty where it has none. */
export const leaf = (name: string, value: string | null | undefined): Element => ({ name, attributes: {}, children: null, text: value ?? '' });

/** A leaf left out where it has no value. */
export const optional = (name: string, value: string | null | undefined): Node => (value === null || value === undefined || value === '' ? null : leaf(name, value));

/** Two spaces a level, one element a line: a file a person can read and a diff can show. */
export function serialise(node: Element, depth = 0): string {
  const pad = '  '.repeat(depth);
  const attributes = Object.entries(node.attributes)
    .map(([name, value]) => ` ${name}="${escapeXml(value)}"`)
    .join('');
  if (node.children === null) return `${pad}<${node.name}${attributes}>${escapeXml(node.text)}</${node.name}>\n`;
  return `${pad}<${node.name}${attributes}>\n${node.children.map((child) => serialise(child, depth + 1)).join('')}${pad}</${node.name}>\n`;
}

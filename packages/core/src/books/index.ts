/**
 * Keeping the books, once, for every surface.
 *
 * The MCP server and the command line call these functions and bring their
 * own `Backend`. No accounting rule is in here — the schema holds them — and
 * what is here is what both surfaces would otherwise each write: codes turned
 * into ids, a product filling in a line, which open items a payment is
 * offered to.
 */

export * from './backend.js';
export * as columns from './columns.js';
export * from './format.js';
export { roundCurrency } from './rounding.js';
export * from './shared.js';
export * from './companies.js';
export * from './keys.js';
export * from './contacts.js';
export * from './documents.js';
export * from './entries.js';
export * from './lines.js';
export * from './matching.js';
export * from './payments.js';
export * from './imports.js';
export * from './bank-accounts.js';
export * from './statements.js';
export * from './analytics.js';
export * from './reports.js';
export * from './declarations.js';
export * from './financial-statements.js';
export * from './closing.js';
export * from './document-pdf.js';
export * from './archive.js';
export * from './attachments.js';
export * from './supabase.js';
export * from './period.js';
export * from './fec.js';
export * from './suenlace.js';
export * from './asientos.js';
export type { InvoiceAsEntry } from './posted-invoices.js';

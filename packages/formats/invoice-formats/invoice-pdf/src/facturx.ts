/**
 * The visual invoice, carrying its Factur-X XML.
 *
 * This package does not import `@ekwo-ai/invoice-formats/factur-x`: a brick depends on no
 * other brick, so that each can be taken alone. The caller hands over the
 * function that does the embedding — `embedFacturX` of
 * `@ekwo-ai/invoice-formats/factur-x/pdf`, or any function of the same shape — and the CII XML
 * it wrote for the same document. The PDF is rendered here, then given to it
 * unchanged.
 *
 * The rendered PDF is already a PDF/A-3b — every font embedded as a subset,
 * nothing transparent, DeviceRGB under an sRGB output intent, an identifier,
 * an XMP packet that agrees with the information dictionary — and
 * `embedFacturX` adds the XML and its own packet, written from the same
 * dictionary. veraPDF finds no failed rule of PDF/A-3b in the result; the
 * README records the run, which `npm run invoice-pdf:verapdf` repeats.
 */

import { InvoicePdfError } from './errors.js';
import { isPurchase, renderInvoicePdf } from './render.js';
import type { InvoicePdfInput, InvoicePdfOptions, RenderedInvoicePdf } from './types.js';

/** The Factur-X profiles, under the names `@ekwo-ai/invoice-formats/factur-x` gives them. */
export type FacturXProfile = 'minimum' | 'basic-wl' | 'basic' | 'en16931' | 'extended';

/** The shape of `embedFacturX` of `@ekwo-ai/invoice-formats/factur-x/pdf`. */
export type EmbedFacturX = (
  pdf: Uint8Array,
  xml: string,
  options: { profile?: FacturXProfile; title?: string; creator?: string; producer?: string; date?: Date },
) => Promise<Uint8Array>;

export interface FacturXPdfOptions extends InvoicePdfOptions {
  /** The CII XML of the same document. */
  xml: string;
  /** The guideline the XML was written to. Defaults to `en16931`. */
  profile?: FacturXProfile;
  /** `embedFacturX` of `@ekwo-ai/invoice-formats/factur-x/pdf`. */
  embed: EmbedFacturX;
}

/** Renders the PDF and hands it, with the XML, to `options.embed`. The result is a PDF/A-3 with its CII inside. */
export async function renderFacturXPdf(input: InvoicePdfInput, options: FacturXPdfOptions): Promise<RenderedInvoicePdf> {
  if (isPurchase(input.header) && input.selfBilled !== true) {
    throw new InvoicePdfError('not_a_sale_document', `a ${input.header.doc_type} that is not self-billed is rendered as a purchase note, which is not an invoice and carries no invoice XML`);
  }
  const { xml, profile, embed, ...rest } = options;
  const rendered = await renderInvoicePdf(input, rest);
  const file = await embed(rendered.file, xml, {
    profile: profile ?? 'en16931',
    title: rendered.title,
    creator: '@ekwo-ai/invoice-formats/invoice-pdf',
    producer: options.producer ?? '@ekwo-ai/invoice-formats/invoice-pdf',
    ...(options.date === undefined ? {} : { date: options.date }),
  });
  return { ...rendered, file };
}

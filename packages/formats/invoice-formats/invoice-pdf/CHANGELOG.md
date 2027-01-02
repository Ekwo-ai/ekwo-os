# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **A credit note names the invoice it corrects.** `preceding: { number,
  issueDate }` is printed under the number of a credit note, and of the
  correction of a purchase note, under the new word `correctedDocument`.
- **The self-billed invoice.** With `selfBilled: true`, a `purchase_invoice` or
  `purchase_credit_note` is rendered as the invoice or credit note the buyer
  issues in the name of its supplier: with its taxes, and `selfBilling` under the
  title, in the words of Directive 2006/112/EC in the five languages. Refused on
  a sale, `invalid_value`. `renderFacturXPdf()` takes it.
- **The purchase note.** A `purchase_invoice` or `purchase_credit_note` without
  tax is rendered as the note a buyer hands a supplier who issues no invoice:
  its own titles, `notAnInvoice` under them, the contact under `supplier`, and no
  tax printed. One that charges tax is refused, `taxed_purchase_note`, and
  `renderFacturXPdf()` refuses it. `InvoiceLabels` has six more
  words, in the five languages.
- **`forLanguage(sets, tag)`**: the rule `labelsFor()` chooses a set of words
  by — the whole tag, then its language — for any sets keyed by language, so
  that a caller choosing among words of its own (a country's, in
  `@ekwo-ai/core`) chooses the same way. Null where none fits.
- **The words of the layout in German, Spanish, French and Dutch.** One set
  per language in `src/labels/<language>.ts`, gathered in `INVOICE_LABELS`;
  `labelsFor(tag)` picks the set of the whole tag, then of its language, then
  English. A document is printed in the words of its language
  (`options.locale`, else its `language`) without the caller passing any;
  `options.labels` goes over them. `labelsLanguage`, in what
  `renderInvoicePdf()` returns, names the set the words came from.
- **A credit under the foot.** `options.credit: { text, url }` prints a small
  link right-aligned under the foot of every page; the address is `https`
  or refused, and nothing is printed without the option. `EKWO_CREDIT` is the one the
  Ekwo surfaces print.

### Changed
- **`elegant` is the default typeface.** A theme that names none prints in
  Inter, with Fraunces for the title, the names and the headings;
  `typeface: 'classic'` keeps Noto Sans everywhere. `DEFAULT_THEME` no
  longer carries `font`, which the typeface now decides.

### Added
- **A second pair of typefaces, `elegant`.** `theme.typeface: 'elegant'`
  draws the text and every figure in Inter 4.1 and the title, the names, the
  headings of the sections and the labels of the totals in Fraunces
  SemiBold, both embedded under the SIL Open Font License; `classic` (the
  default) stays Noto Sans. `theme.headingFont` takes the caller's own
  heading typeface. `TYPEFACES` lists the names.
- **The visual PDF of a sale invoice or credit note.** `renderInvoicePdf()`
  takes the rows of `document_header`, `document_line_items`,
  `document_tax_summary` and `document_legal_mentions`, and the bytes of a
  logo, and returns `{ file, filename, title, pageCount, text }`: one sober
  layout, A4 or Letter, as many pages as the lines need, the column headings
  repeated and every page numbered. Amounts, dates, rates and country names
  are written by `Intl` in the document's language; the words of the layout
  are `ENGLISH_LABELS`, or the caller's.
- Noto Sans and Noto Sans Thai embedded, regular and bold, under the SIL Open
  Font License, as subsets; other scripts through `options.fonts`. A character
  no font has is refused (`glyph_not_covered`), text written right to left too
  (`right_to_left_text`).
- `renderFacturXPdf()` hands the rendered PDF and a CII XML to `embedFacturX`
  of `@ekwo-ai/factur-x/pdf`, passed in by the caller: a Factur-X PDF/A-3.
- **PDF/A-3b, measured with veraPDF.** The rendered PDF carries an XMP
  packet declaring PDF/A-3b and mirroring its information dictionary; a PNG
  logo's alpha channel is flattened on white, and a CMYK JPEG is refused.
  veraPDF 1.30.3 finds no failed rule of PDF/A-3b in the examples, the
  Factur-X one included (146 rules passed); `npm run verapdf` repeats the run
  where veraPDF is installed. The trailer identifier, which a negative number
  could write with a minus sign, is always hexadecimal digits.
- **A theme**, `options.theme`: an accent colour, a typeface (Noto Sans or the
  caller's) and the side of the logo; `DEFAULT_THEME` is sober. The layout
  takes from two earlier renderers the shaded panels of the parties, the band
  of column headings, the framed payment block beside the totals, and the
  logo on either side.
- The figures printed — totals, tax per rate, amount due — are tested equal
  to those of the CII embedded beside them, read back out of the PDF, on an
  invoice under two rates and on a credit note; the business terms of
  EN 16931 the rows hold are tested present on the page.
- `examples/invoice-english-factur-x.pdf`.

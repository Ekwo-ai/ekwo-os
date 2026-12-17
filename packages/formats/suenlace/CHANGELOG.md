# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- An invoice number longer than the ten characters of the file keeps its last
  ten, in the head, the lines and the record `4` of a credit note;
  `suenlaceInvoiceNumber()` is exported, and two invoices of one kind written
  the same are reported as `invoice_number_collision`.
- Invoices with VAT, in `options.invoices`: the head of an invoice as a record
  `1` (a corrective invoice as a record `2`, the invoice it corrects in a
  record `4`), each of its lines as a record `9` with its sub-type, base, VAT,
  surcharge and withholding, so that the receiving application fills its VAT
  books. `formatSuenlaceRate()`, `SUENLACE_INVOICE_KIND` and
  `SUENLACE_SUBTYPES` are exported, and four rules join `violations[]`:
  `invoice_unbalanced`, `invoice_no_lines`, `invoice_subtype`,
  `subject_to_vat`.
- First version: the SUENLACE.DAT input link file, records of 256 bytes as
  « Enlace contable de entrada. Descripción de registros » describes them —
  accounts as records `C`, entries without VAT as records `0`, opened by `I`,
  continued by `M` and closed by `U` — with what the receiving application
  would refuse named in `violations[]`.

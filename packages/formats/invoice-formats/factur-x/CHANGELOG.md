# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **The self-billed credit note.** `type: 'self-billed-credit-note'` is written as
  `261`, beside `self-billed-invoice` (`389`): the document a buyer issues in the
  name of its supplier, who stays the seller of the file.
- **The deliver-to address.** `Invoice.deliveryAddress` (BG-15) is written as
  a `ShipToTradeParty` with its postal address, before the delivery date, as
  the schema orders them, from BASIC WL up. Left out, the file is unchanged.

### Changed
- **The currency of an invoice is stated.** `Invoice.currency` (BT-5) is
  required, and `generateCiiXml` throws a `TypeError` naming the field when it
  is absent or not a three-letter code. It was optional and fell back to the
  euro, which wrote a wrong invoice for every other currency without a word.
  An invoice in euros states `currency: 'EUR'`.

## [0.25.2] — 2026-11-13

### Fixed
- **Each profile is valid against its own schema.** BASIC wrote the seller's
  item identifier (BT-155) and the item description (BT-154), which start at
  EN 16931; BASIC WL and MINIMUM wrote the lines, and MINIMUM the addresses,
  the payment and the VAT breakdown, which their schemas leave out. Each
  profile now writes what its schema admits, and `test/xsd.test.ts` validates
  the five of them against the Factur-X 1.09 XSDs with `xmllint`
  ([#238](https://github.com/Ekwo-ai/ekwo-os/issues/238)).
- `readCii` no longer reports `BR-CO-16` on a MINIMUM file, which has no
  element for the amount already paid.

### Changed
- **A legal identifier may come without a scheme.** `LegalIdentifier.scheme`
  is optional: where the books name no scheme for a registration number, the
  identifier (BT-30) is written without `schemeID`.

### Added
- **`ReceivedInvoice.syntax` may be `'model'`.** A received invoice read off a
  photograph or a plain PDF by a vision model, through
  `@ekwo-ai/document-reading`, has the same shape as one read from a file;
  a text EN 16931 requires that the page did not print is then `''`. The
  readers of this package still return `'ubl'` or `'cii'`.
- **Reading a received invoice.** `readCii()` reads a CII D16B
  `CrossIndustryInvoice` of any profile — MINIMUM, BASIC WL, BASIC, EN 16931,
  EXTENDED, ZUGFeRD 2.x spellings included — and says which profile it
  declares. `readFacturX()` of `@ekwo-ai/factur-x/pdf` reads it out of the
  PDF. The result is the `ReceivedInvoice` that `readUbl()` of
  `@ekwo-ai/peppol-ubl` returns, from byte-for-byte copies of the same files:
  figures as the decimal text the file wrote, the EN 16931 arithmetic reported
  in `violations`, an `InvoiceFileError` with a code for what is not an
  invoice.
- `extractFacturX()` also finds `xrechnung.xml`, the name ZUGFeRD gives the
  XML of its XRECHNUNG profile.
- `buildXmpMetadata()` takes `author`, `subject`, `keywords` and
  `creationDate`, written as `dc:creator`, `dc:description`, `pdf:Keywords`
  and `xmp:CreateDate`. Without them it writes what it wrote before.

### Fixed
- **The XMP of `embedFacturX()` now says what the information dictionary
  says.** It wrote the tool as `dc:creator` beside an `Author` naming the
  seller, the time of embedding as `xmp:CreateDate` beside the PDF's own
  `CreationDate`, and nothing for `Subject` or `Keywords`; PDF/A wants each
  entry of the dictionary and its XMP counterpart to agree. The packet is now
  written from the dictionary of the PDF it is given, after the title, creator,
  producer and dates of the options are set in it.

## [0.2.0] — 2026-09-14

Released with Ekwo OS `v0.2.0`, the first tagged release of the repository this
package lives in.

### Fixed
- **A negative half was rounded the wrong way.** The totals used
  `Math.round((v + EPSILON) * 100) / 100`, which goes towards positive infinity
  and turns `-0.005` into `-0.00` — so a credit note was not its invoice with
  the sign flipped, and the cent was found by whoever filed the return. The new
  `roundCurrency` rounds half up on the absolute value, which is symmetric by
  construction, and is the same file in the three packages that hold a copy.

## [0.1.0] — 2026-09-11

### Added
- `generateCiiXml`: EN 16931 CII XML for the MINIMUM, BASIC WL, BASIC, EN 16931 and
  EXTENDED Factur-X profiles, with VAT breakdown rules, credit notes and prepayments.
- `computeTotals`, VAT category and unit-code helpers.
- `@ekwo-ai/factur-x/pdf`: `embedFacturX` (PDF/A-3 attachment + XMP) and `extractFacturX`.

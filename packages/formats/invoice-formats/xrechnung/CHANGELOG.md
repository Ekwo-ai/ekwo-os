# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **XRechnung 3.0 in UBL.** `generateXRechnung()` writes a posted sales
  invoice (380) or credit note (381) and names every fatal rule the file
  breaks: the `BR-DE-*` rules, those XRechnung took over from Peppol BIS
  Billing 3.0, and the rules of EN 16931. Built on
  `@ekwo-ai/invoice-formats/peppol-ubl`, which carries everything the two
  share.

### Fixed
- **A text of several lines keeps its lines as written.** The indentation of the
  file was added to every line after the first; a line break is now written as
  `&#10;`.

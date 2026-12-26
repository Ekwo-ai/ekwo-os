# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **PINT AE Billing 1.0 in UBL.** `generatePintAe()` writes a posted sales
  invoice (380, 480) or credit note (381, 81) of the United Arab Emirates and
  names every rule the file breaks: the shared rules of Peppol International
  (`ibr-*`) and those of the Emirates (`ibr-*-ae`). Built on
  `@ekwo-ai/invoice-formats/peppol-ubl`, which carries everything the two
  share.

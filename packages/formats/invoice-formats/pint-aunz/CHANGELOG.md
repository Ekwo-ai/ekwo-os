# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **PINT A-NZ Billing 1.1 in UBL.** `generatePintAunz()` writes a posted sales
  invoice (380) or credit note (381) of Australia or New Zealand and names
  every rule the file breaks: the shared rules of Peppol International
  (`ibr-*`) and those of the two countries (`aligned-*`). Built on
  `@ekwo-ai/invoice-formats/peppol-ubl`, which carries everything the two
  share.

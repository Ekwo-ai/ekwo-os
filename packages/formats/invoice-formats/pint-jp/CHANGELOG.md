# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **JP PINT 1.1.3 in UBL.** `generatePintJp()` writes a posted sales invoice of
  Japan, or a credit note as the negative invoice the specification asks for,
  and names every rule the file breaks: the shared rules of Peppol International
  (`ibr-*`) and those of Japan (`aligned-*`). Built on
  `@ekwo-ai/invoice-formats/peppol-ubl`, which carries everything the two share.

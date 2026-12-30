# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Peppol BIS Self-Billing 3.0 in UBL.** `generateSelfBilling()` writes a
  posted purchase as the invoice (389) or credit note (261) its buyer issues in
  the name of the supplier, and names every fatal rule the file breaks. Built
  on `@ekwo-ai/invoice-formats/peppol-ubl`, which carries everything the two
  share.

# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **e-SLOG 2.0.** `generateEslog()` writes a posted sales invoice (380) or
  credit note (381) in the Slovenian standard, and names every rule the file
  breaks: those of EN 16931, the terms the manual makes mandatory and the
  elements the schema refuses. Built on `@ekwo-ai/invoice-formats/peppol-ubl`,
  which carries the model and the rules of the European standard.

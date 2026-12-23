# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- First version: the FA(3) structured invoice of a posted invoice (`VAT`) or
  credit note (`KOR`, by the difference, naming the corrected invoice and its
  KSeF number), under the schema of pattern 2025/06/25/13775 (FA (3), schema
  version 1-0E), with the rate code of each line read from the treatment of
  its tax and every rule of the structure the file breaks named by its
  element. Unsigned, and sent by the host.

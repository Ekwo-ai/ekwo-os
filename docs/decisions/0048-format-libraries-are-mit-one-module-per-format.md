# Format libraries are MIT, one module per format

> Status: accepted

## Context

A country is data; a file format is code, and a format is not a country:
Factur-X spans countries, UBL is universal, camt.053 is European.

Every format of this repository is released at the same version as the core,
on the same day. A package per format therefore buys no freedom of version,
and costs, for each new format, a first publication by hand and a trusted
publisher declared on npmjs.com before the release workflow may publish it.

## Decision

**Organised by format under `packages/formats/`, never by country.** The pack
says which formats a country uses (`einvoice_profile`, bank format lists,
`file_format` on a form).

**One module per format, three packages.** A format is a folder of one of
three families — `@ekwo-ai/invoice-formats`, `@ekwo-ai/bank-statement-formats`,
`@ekwo-ai/ledger-formats` — exported on its own subpath,
`@ekwo-ai/<family>/<format>`, so a consumer loads the format it imports and
nothing else. A new format is a folder, an export line and a test, with
nothing to declare on npm. A family is named after what its formats carry,
never after a country.

**In this repository**, because a taxonomy change is then one pull request and
the golden test that proves a pack and a brick agree can only run where both
are.

**Each family carries the MIT `LICENSE`; each format imports nothing from the
core or another format, and declares the row shapes it reads (or returns) in
its own types.** A format may build on the folder of a format of its family
that its format extends, and on nothing else. A test enforces all of it. A
shared rule (rounding) is therefore a byte-identical copy, compared by a test.

**The truth of a mapping stays in the pack.** A brick carries only the
official taxonomy, generated from the published package, and `ekwo pack check`
resolves every key against it.

**A brick declares no `schema_min`.** The contract is the shape of the rows,
and the end-to-end test breaks when it moves.

**A brick reads the flat rows the views publish and writes the figures as
posted.** It computes no total and defaults no currency, unit or payment
means: a file that recomputes can disagree with the ledger, and a default is a
value nobody chose. No figure is a JavaScript `number`.

**No runtime dependency imposed on a format that does not use it.** A family
declares no runtime dependency. A package only one format imports — `pdf-lib`
to write a PDF — is an optional peer dependency of the family, installed by
whoever imports that format. Validators, schemas and reference files are test
fixtures or development dependencies, never shipped.

**A former package name is kept as a re-export.** A format published under a
name of its own keeps that name, as a package that only re-exports its
subpath, for at least one minor release, listed under *Deprecated* in the
changelog.

**The `formats` topic of the site lists each directory**, so a brick added
there is documented with nothing else edited.

## Consequences

- A format can be used outside Ekwo without the core or its licence.
- Duplicated helpers are pinned by tests instead of shared as code.
- Three trusted publishers on npmjs.com cover every format, present and future.

## See also

- [`packages/formats/README.md`](../../packages/formats/README.md)
- [0061 Licensing and the open-core line](0061-licensing-and-the-open-core-line.md)
- `tests/formats.test.ts`

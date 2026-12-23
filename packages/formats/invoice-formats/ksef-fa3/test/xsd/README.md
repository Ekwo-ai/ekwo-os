# The schemas the Ministry of Finance publishes

Kept unmodified, for `test/schema.test.ts` and `test/codes.test.ts`; the
package ships none of them. Downloaded on 23 December 2026.

| File | From | SHA-256 |
|---|---|---|
| `schemat.xsd` | `http://crd.gov.pl/wzor/2025/06/25/13775/schemat.xsd` — the logical structure FA(3), `kodSystemowy` "FA (3)", `wersjaSchemy` "1-0E", the pattern published on 25 June 2025 in the Central Repository of Electronic Document Patterns (CRWDE) of the ePUAP platform, in force from 1 February 2026. | `b646b6b525f51adf1bb2545f111fc8ca6e7aa6dd2f98948f1667d3695c06d958` |
| `StrukturyDanych_v10-0E.xsd` | `http://crd.gov.pl/xml/schematy/dziedzinowe/mf/2022/01/05/eD/DefinicjeTypy/StrukturyDanych_v10-0E.xsd` — the shared structures `schemat.xsd` imports, from the location it names. | `1137ce6e3c11c2b9ef3f05e4e72d6dcd6b4fa94908ea558f2ba15de0259bb2aa` |
| `ElementarneTypyDanych_v10-0E.xsd` | `http://crd.gov.pl/xml/schematy/dziedzinowe/mf/2022/01/05/eD/DefinicjeTypy/ElementarneTypyDanych_v10-0E.xsd` — the elementary types (NIP, dates, the choice fields), included by the shared structures. | `8a531cb181d3e298d11b28766655ae91fee2d7851440095932ffc82137ed2be1` |
| `KodyKrajow_v10-0E.xsd` | `http://crd.gov.pl/xml/schematy/dziedzinowe/mf/2022/01/05/eD/DefinicjeTypy/KodyKrajow_v10-0E.xsd` — the country codes, included by the elementary types. | `1d41a1b3184188f2d20a51d3afde26204dda182ec5dacf018204dcc9870dc644` |

The page of the structure is
`https://ksef.podatki.gov.pl/informacje-ogolne-ksef-20/struktura-logiczna-fa-3/`,
which links the pattern above.

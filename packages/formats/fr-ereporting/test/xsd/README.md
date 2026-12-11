# Schemas

Kept as they were published, byte for byte, for `test/schema.test.ts` only.
The package ships none of them.

They are the five files of the folder `3- XSD_v3.2/1 - E-reporting/` of the
archive of the DGFiP's « Spécifications externes de la facturation
électronique », version 3.2 of 30 April 2026, linked from
<https://www.impots.gouv.fr/specifications-externes-b2b>:
<https://www.impots.gouv.fr/sites/default/files/media/1_metier/2_professionnel/EV/2_gestion/290_facturation_electronique/specification_externes_b2b/specifications-externes-v3.2.zip>, read on 2026-12-11.

| File | What it declares | SHA-256 |
|---|---|---|
| `ereporting.xsd` | the root `Report` (TB-0) and its three blocks | `b6e355094f08e9d90dd6bfaed42319ef490f4dc1a11b1b6b7473b9c35b27d546` |
| `report.xsd` | `ReportDocument` (TB-1): the transmission, its sender and its declarant | `059cea2615bca67b07df167d3e5b65d8658477f8a12a8723d3fc227f35cb8403` |
| `transaction.xsd` | `TransactionsReport` (TB-2): flows 10.1 and 10.3 | `ab5139608ec5754227c37b471cdec3b7434dcb21340d9b8c8d98bfc60e6ec841` |
| `payment.xsd` | `PaymentsReport` (TB-3): flows 10.2 and 10.4 | `bf41d73aad46efdf8a26699f6dc7777f54051d8795f85faf1272cd2095b9a048` |
| `parametre.xsd` | the simple types of the identifiers | `5971f3f2080e7057a4034121703ebdf403dda0d8f0e41e33987dc432c8671bad` |

The schemas import one another by file name, so they validate offline as
they are.

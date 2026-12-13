-- Ekwo OS — The Gambia: chart of accounts, journals, taxes and defaults.
--
-- Generated from packs/gm at version 0.2.0, do not edit.
-- Change the pack and run `ekwo pack build gm`; `ekwo pack check --all`
-- refuses a seed that is not the exact output of its pack, and the CI runs it.
--
-- Community pack — not reviewed.
-- Written from:
--   Value Added Tax Brochure — what VAT is; the standard rate of 15 % and the zero rate on exports (§ 2); how VAT is calculated on a VAT-inclusive price (§ 4); the exempted supplies (§ 6); compulsory registration from D2,000,000 of taxable supplies in a tax year and voluntary registration from D1,000,000 (§ 7); de-registration (§ 9); monthly filing and payment on the 15th of the following month and import VAT payable before release (§ 10); refunds (§ 12). It states that it is not an exhaustive replacement of the VAT laws. (Gambia Revenue Authority)
--     https://gra.gm/download-file/8d0cfa28-d217-11ed-9b31-029254d29bb1
--   Domestic Taxes FAQs, VAT section — standard rate 15 %, zero rate on exports of goods and services, thresholds of D2,000,000 (compulsory) and D1,000,000 (voluntary) of taxable supplies in a tax year, monthly return due 15 days after the month end, filing at the nearest Domestic Taxes Department office, payment at a DTD office or a partner bank, input VAT credit and refunds (Gambia Revenue Authority)
--     https://www.gra.gm/domestic-faqs
--   GRA Online Services — the Authority's page for its electronic services; it links the tax calculators and the Domestic Taxes Department, and does not itself name a VAT return filing function (Gambia Revenue Authority)
--     https://www.gra.gm/online-services
--   Use of IFRS Standards by jurisdiction — The Gambia: IFRS Standards required for commercial banks and permitted for all other companies; IFRS for SMEs not adopted but SMEs are permitted to use it; the Companies Act 1955 does not specify the accounting standards; the Gambia Institute of Chartered Accountants and the Financial Reporting Oversight Board established by a 2013 Act (profile last updated 16 June 2016) (IFRS Foundation)
--     https://www.ifrs.org/use-around-the-world/use-of-ifrs-standards-by-jurisdiction/view-jurisdiction/gambia/
--
-- Reference data: `install_country_template()` copies it into a company,
-- nothing here belongs to a company.

insert into country_packs
  (country, name, version, released_at, schema_min, certification_status,
   certified_by, certified_at, checksum, sources)
values
  ('GM', 'The Gambia', '0.2.0', date '2026-10-23', '20261023124650', 'community', null, null, 'ff3a6d0836cf52173a7dc13914a394c7a4f1d3948479ba8825d1d24fd079408e', '[{"key":"vat-brochure","title":"Value Added Tax Brochure — what VAT is; the standard rate of 15 % and the zero rate on exports (§ 2); how VAT is calculated on a VAT-inclusive price (§ 4); the exempted supplies (§ 6); compulsory registration from D2,000,000 of taxable supplies in a tax year and voluntary registration from D1,000,000 (§ 7); de-registration (§ 9); monthly filing and payment on the 15th of the following month and import VAT payable before release (§ 10); refunds (§ 12). It states that it is not an exhaustive replacement of the VAT laws.","publisher":"Gambia Revenue Authority","url":"https://gra.gm/download-file/8d0cfa28-d217-11ed-9b31-029254d29bb1","consulted_on":"2026-10-19","kind":"guidance"},{"key":"gra-domestic-faqs","title":"Domestic Taxes FAQs, VAT section — standard rate 15 %, zero rate on exports of goods and services, thresholds of D2,000,000 (compulsory) and D1,000,000 (voluntary) of taxable supplies in a tax year, monthly return due 15 days after the month end, filing at the nearest Domestic Taxes Department office, payment at a DTD office or a partner bank, input VAT credit and refunds","publisher":"Gambia Revenue Authority","url":"https://www.gra.gm/domestic-faqs","consulted_on":"2026-10-19","kind":"guidance"},{"key":"gra-online-services","title":"GRA Online Services — the Authority''s page for its electronic services; it links the tax calculators and the Domestic Taxes Department, and does not itself name a VAT return filing function","publisher":"Gambia Revenue Authority","url":"https://www.gra.gm/online-services","consulted_on":"2026-10-19","kind":"portal"},{"key":"ifrs-gambia","title":"Use of IFRS Standards by jurisdiction — The Gambia: IFRS Standards required for commercial banks and permitted for all other companies; IFRS for SMEs not adopted but SMEs are permitted to use it; the Companies Act 1955 does not specify the accounting standards; the Gambia Institute of Chartered Accountants and the Financial Reporting Oversight Board established by a 2013 Act (profile last updated 16 June 2016)","publisher":"IFRS Foundation","url":"https://www.ifrs.org/use-around-the-world/use-of-ifrs-standards-by-jurisdiction/view-jurisdiction/gambia/","consulted_on":"2026-10-19","kind":"guidance"}]'::jsonb)
on conflict (country) do update set
  name                 = excluded.name,
  version              = excluded.version,
  released_at          = excluded.released_at,
  schema_min           = excluded.schema_min,
  certification_status = excluded.certification_status,
  certified_by         = excluded.certified_by,
  certified_at         = excluded.certified_at,
  checksum             = excluded.checksum,
  sources              = excluded.sources;

insert into chart_templates
  (country, code, name, name_i18n, is_default, audience, statements,
   certification_status, legal_reference, source_key)
values
  ('GM', 'default', 'The Gambia reference chart of accounts', '{}'::jsonb, true, 'companies', array['GM-IFRS-IS', 'GM-IFRS-SFP']::text[], null, 'There is no legal chart of accounts in The Gambia. The IFRS Foundation''s jurisdiction profile says IFRS Standards are required for commercial banks and permitted for all other companies, that SMEs may use the IFRS for SMEs Standard, and that the Companies Act 1955 does not specify the accounting standards to apply; the Gambia Institute of Chartered Accountants (GICA) and the Financial Reporting Oversight Board were created by a 2013 Act, and the profile dates from June 2016, so the current standard-setting position should be confirmed with GICA. This chart is original: four digits, blocked so that each range reaches one line of the IFRS-based statements below, with the accounts a Gambian company actually keeps — VAT input and output tax, import VAT owed to the Gambia Revenue Authority at the border, the net VAT due to or from the Authority after a return, withholding tax, PAYE and social security contributions payable.', 'ifrs-gambia')
on conflict (country, code) do update set
  name                 = excluded.name,
  name_i18n            = excluded.name_i18n,
  is_default           = excluded.is_default,
  audience             = excluded.audience,
  statements           = excluded.statements,
  certification_status = excluded.certification_status,
  legal_reference      = excluded.legal_reference,
  source_key           = excluded.source_key;

insert into account_templates
  (country, chart_code, code, name, name_i18n, account_type, reconcilable,
   parent_code, sequence)
values
  ('GM', 'default', '1000', 'Petty cash', '{}'::jsonb, 'asset_cash', false, null, 10),
  ('GM', 'default', '1010', 'Current account — GMD', '{}'::jsonb, 'asset_cash', false, null, 20),
  ('GM', 'default', '1020', 'Fixed deposits placed for three months or less', '{}'::jsonb, 'asset_cash', false, null, 30),
  ('GM', 'default', '1030', 'Foreign currency account', '{}'::jsonb, 'asset_cash', false, null, 40),
  ('GM', 'default', '1040', 'Cash in transit — mobile money settlements', '{}'::jsonb, 'asset_cash', false, null, 50),
  ('GM', 'default', '1100', 'Trade receivables', '{}'::jsonb, 'asset_receivable', true, null, 60),
  ('GM', 'default', '1110', 'Trade receivables — allowance for impairment', '{}'::jsonb, 'asset_current', false, null, 70),
  ('GM', 'default', '1120', 'Other receivables', '{}'::jsonb, 'asset_current', false, null, 80),
  ('GM', 'default', '1130', 'Amounts due from related companies', '{}'::jsonb, 'asset_current', false, null, 90),
  ('GM', 'default', '1140', 'Deposits paid', '{}'::jsonb, 'asset_current', false, null, 100),
  ('GM', 'default', '1150', 'VAT input tax', '{}'::jsonb, 'asset_current', false, null, 110),
  ('GM', 'default', '1155', 'VAT refundable by GRA — net of a filed return', '{}'::jsonb, 'asset_current', true, null, 120),
  ('GM', 'default', '1160', 'Advances to staff', '{}'::jsonb, 'asset_current', false, null, 130),
  ('GM', 'default', '1200', 'Inventories — goods for resale', '{}'::jsonb, 'asset_current', false, null, 140),
  ('GM', 'default', '1210', 'Inventories — raw materials', '{}'::jsonb, 'asset_current', false, null, 150),
  ('GM', 'default', '1220', 'Inventories — work in progress', '{}'::jsonb, 'asset_current', false, null, 160),
  ('GM', 'default', '1230', 'Inventories — finished goods', '{}'::jsonb, 'asset_current', false, null, 170),
  ('GM', 'default', '1300', 'Short-term investments', '{}'::jsonb, 'asset_current', false, null, 180),
  ('GM', 'default', '1350', 'Current tax recoverable', '{}'::jsonb, 'asset_current', false, null, 190),
  ('GM', 'default', '1400', 'Prepayments', '{}'::jsonb, 'asset_prepayments', false, null, 200),
  ('GM', 'default', '1410', 'Accrued income', '{}'::jsonb, 'asset_prepayments', false, null, 210),
  ('GM', 'default', '1600', 'Land and buildings — cost', '{}'::jsonb, 'asset_fixed', false, null, 220),
  ('GM', 'default', '1601', 'Land and buildings — accumulated depreciation', '{}'::jsonb, 'asset_fixed', false, null, 230),
  ('GM', 'default', '1610', 'Leasehold improvements — cost', '{}'::jsonb, 'asset_fixed', false, null, 240),
  ('GM', 'default', '1611', 'Leasehold improvements — accumulated depreciation', '{}'::jsonb, 'asset_fixed', false, null, 250),
  ('GM', 'default', '1620', 'Plant and machinery — cost', '{}'::jsonb, 'asset_fixed', false, null, 260),
  ('GM', 'default', '1621', 'Plant and machinery — accumulated depreciation', '{}'::jsonb, 'asset_fixed', false, null, 270),
  ('GM', 'default', '1630', 'Office equipment — cost', '{}'::jsonb, 'asset_fixed', false, null, 280),
  ('GM', 'default', '1631', 'Office equipment — accumulated depreciation', '{}'::jsonb, 'asset_fixed', false, null, 290),
  ('GM', 'default', '1640', 'Computers — cost', '{}'::jsonb, 'asset_fixed', false, null, 300),
  ('GM', 'default', '1641', 'Computers — accumulated depreciation', '{}'::jsonb, 'asset_fixed', false, null, 310),
  ('GM', 'default', '1650', 'Furniture and fittings — cost', '{}'::jsonb, 'asset_fixed', false, null, 320),
  ('GM', 'default', '1651', 'Furniture and fittings — accumulated depreciation', '{}'::jsonb, 'asset_fixed', false, null, 330),
  ('GM', 'default', '1660', 'Motor vehicles — cost', '{}'::jsonb, 'asset_fixed', false, null, 340),
  ('GM', 'default', '1661', 'Motor vehicles — accumulated depreciation', '{}'::jsonb, 'asset_fixed', false, null, 350),
  ('GM', 'default', '1670', 'Right-of-use assets — cost', '{}'::jsonb, 'asset_fixed', false, null, 360),
  ('GM', 'default', '1671', 'Right-of-use assets — accumulated depreciation', '{}'::jsonb, 'asset_fixed', false, null, 370),
  ('GM', 'default', '1700', 'Investment property', '{}'::jsonb, 'asset_non_current', false, null, 380),
  ('GM', 'default', '1750', 'Intangible assets — cost', '{}'::jsonb, 'asset_fixed', false, null, 390),
  ('GM', 'default', '1751', 'Intangible assets — accumulated amortisation', '{}'::jsonb, 'asset_fixed', false, null, 400),
  ('GM', 'default', '1760', 'Goodwill', '{}'::jsonb, 'asset_fixed', false, null, 410),
  ('GM', 'default', '1800', 'Investments in associates', '{}'::jsonb, 'asset_non_current', false, null, 420),
  ('GM', 'default', '1810', 'Investments in joint ventures', '{}'::jsonb, 'asset_non_current', false, null, 430),
  ('GM', 'default', '1830', 'Long-term financial assets', '{}'::jsonb, 'asset_non_current', false, null, 440),
  ('GM', 'default', '1840', 'Long-term deposits', '{}'::jsonb, 'asset_non_current', false, null, 450),
  ('GM', 'default', '1900', 'Deferred tax assets', '{}'::jsonb, 'asset_non_current', false, null, 460),
  ('GM', 'default', '2000', 'Trade payables', '{}'::jsonb, 'liability_payable', true, null, 470),
  ('GM', 'default', '2010', 'Accrued expenses', '{}'::jsonb, 'liability_current', false, null, 480),
  ('GM', 'default', '2020', 'Other payables', '{}'::jsonb, 'liability_current', false, null, 490),
  ('GM', 'default', '2030', 'Amounts due to related companies', '{}'::jsonb, 'liability_current', false, null, 500),
  ('GM', 'default', '2040', 'Deposits received from customers', '{}'::jsonb, 'liability_current', false, null, 510),
  ('GM', 'default', '2100', 'VAT output tax', '{}'::jsonb, 'liability_current', false, null, 520),
  ('GM', 'default', '2110', 'VAT payable to GRA — net of a filed return', '{}'::jsonb, 'liability_current', true, null, 530),
  ('GM', 'default', '2125', 'Import VAT payable to GRA at the border', '{}'::jsonb, 'liability_current', false, null, 540),
  ('GM', 'default', '2140', 'Withholding tax payable to GRA', '{}'::jsonb, 'liability_current', false, null, 550),
  ('GM', 'default', '2150', 'Social security contributions payable', '{}'::jsonb, 'liability_current', false, null, 560),
  ('GM', 'default', '2160', 'PAYE payable to GRA', '{}'::jsonb, 'liability_current', false, null, 570),
  ('GM', 'default', '2170', 'Other taxes and duties payable to GRA', '{}'::jsonb, 'liability_current', false, null, 580),
  ('GM', 'default', '2180', 'Salaries payable', '{}'::jsonb, 'liability_current', false, null, 590),
  ('GM', 'default', '2190', 'Directors'' fees payable', '{}'::jsonb, 'liability_current', false, null, 600),
  ('GM', 'default', '2200', 'Bank overdraft', '{}'::jsonb, 'liability_current', false, null, 610),
  ('GM', 'default', '2210', 'Bank loans — current portion', '{}'::jsonb, 'liability_current', false, null, 620),
  ('GM', 'default', '2220', 'Lease liabilities — current portion', '{}'::jsonb, 'liability_current', false, null, 630),
  ('GM', 'default', '2230', 'Hire purchase — current portion', '{}'::jsonb, 'liability_current', false, null, 640),
  ('GM', 'default', '2240', 'Corporate credit card', '{}'::jsonb, 'liability_credit_card', false, null, 650),
  ('GM', 'default', '2250', 'Amounts due to directors', '{}'::jsonb, 'liability_current', false, null, 660),
  ('GM', 'default', '2300', 'Current tax payable', '{}'::jsonb, 'liability_current', false, null, 670),
  ('GM', 'default', '2350', 'Provision for unutilised leave', '{}'::jsonb, 'liability_current', false, null, 680),
  ('GM', 'default', '2360', 'Other provisions — current', '{}'::jsonb, 'liability_current', false, null, 690),
  ('GM', 'default', '2400', 'Bank loans — non-current portion', '{}'::jsonb, 'liability_non_current', false, null, 700),
  ('GM', 'default', '2410', 'Lease liabilities — non-current portion', '{}'::jsonb, 'liability_non_current', false, null, 710),
  ('GM', 'default', '2420', 'Hire purchase — non-current portion', '{}'::jsonb, 'liability_non_current', false, null, 720),
  ('GM', 'default', '2430', 'Loans from shareholders and directors — non-current', '{}'::jsonb, 'liability_non_current', false, null, 730),
  ('GM', 'default', '2500', 'Deferred tax liabilities', '{}'::jsonb, 'liability_non_current', false, null, 740),
  ('GM', 'default', '2550', 'Provision for reinstatement costs', '{}'::jsonb, 'liability_non_current', false, null, 750),
  ('GM', 'default', '2990', 'Suspense account', '{}'::jsonb, 'liability_current', false, null, 760),
  ('GM', 'default', '3000', 'Share capital', '{}'::jsonb, 'equity', false, null, 770),
  ('GM', 'default', '3010', 'Treasury shares', '{}'::jsonb, 'equity', false, null, 780),
  ('GM', 'default', '3100', 'Other reserves', '{}'::jsonb, 'equity', false, null, 790),
  ('GM', 'default', '3110', 'Foreign currency translation reserve', '{}'::jsonb, 'equity', false, null, 800),
  ('GM', 'default', '3200', 'Retained earnings', '{}'::jsonb, 'equity_retained', false, null, 810),
  ('GM', 'default', '3210', 'Dividends paid', '{}'::jsonb, 'equity_retained', false, null, 820),
  ('GM', 'default', '4000', 'Sales of goods', '{}'::jsonb, 'income', false, null, 830),
  ('GM', 'default', '4010', 'Services rendered', '{}'::jsonb, 'income', false, null, 840),
  ('GM', 'default', '4020', 'Export sales of goods', '{}'::jsonb, 'income', false, null, 850),
  ('GM', 'default', '4030', 'Export of services', '{}'::jsonb, 'income', false, null, 860),
  ('GM', 'default', '4500', 'Interest income', '{}'::jsonb, 'income_other', false, null, 870),
  ('GM', 'default', '4510', 'Dividend income', '{}'::jsonb, 'income_other', false, null, 880),
  ('GM', 'default', '4520', 'Rental income — residential lease', '{}'::jsonb, 'income_other', false, null, 890),
  ('GM', 'default', '4530', 'Government grants', '{}'::jsonb, 'income_other', false, null, 900),
  ('GM', 'default', '4700', 'Foreign exchange gains', '{}'::jsonb, 'income_other', false, null, 910),
  ('GM', 'default', '4750', 'Gain on disposal of property plant and equipment', '{}'::jsonb, 'income_other', false, null, 920),
  ('GM', 'default', '4790', 'Other income', '{}'::jsonb, 'income_other', false, null, 930),
  ('GM', 'default', '5000', 'Purchases of goods for resale', '{}'::jsonb, 'expense_direct_cost', false, null, 940),
  ('GM', 'default', '5010', 'Freight inwards and import duties', '{}'::jsonb, 'expense_direct_cost', false, null, 950),
  ('GM', 'default', '5020', 'Subcontract costs', '{}'::jsonb, 'expense_direct_cost', false, null, 960),
  ('GM', 'default', '5100', 'Changes in inventories', '{}'::jsonb, 'expense_direct_cost', false, null, 970),
  ('GM', 'default', '6000', 'Salaries and wages', '{}'::jsonb, 'expense', false, null, 980),
  ('GM', 'default', '6010', 'Directors'' remuneration', '{}'::jsonb, 'expense', false, null, 990),
  ('GM', 'default', '6020', 'Directors'' fees', '{}'::jsonb, 'expense', false, null, 1000),
  ('GM', 'default', '6030', 'Social security contributions — employer', '{}'::jsonb, 'expense', false, null, 1010),
  ('GM', 'default', '6050', 'Workers'' compensation contributions', '{}'::jsonb, 'expense', false, null, 1020),
  ('GM', 'default', '6060', 'Staff welfare', '{}'::jsonb, 'expense', false, null, 1030),
  ('GM', 'default', '6070', 'Staff medical expenses and insurance', '{}'::jsonb, 'expense', false, null, 1040),
  ('GM', 'default', '6080', 'Staff training', '{}'::jsonb, 'expense', false, null, 1050),
  ('GM', 'default', '6200', 'Depreciation of property plant and equipment', '{}'::jsonb, 'expense_depreciation', false, null, 1060),
  ('GM', 'default', '6210', 'Depreciation of right-of-use assets', '{}'::jsonb, 'expense_depreciation', false, null, 1070),
  ('GM', 'default', '6220', 'Amortisation of intangible assets', '{}'::jsonb, 'expense_depreciation', false, null, 1080),
  ('GM', 'default', '6300', 'Rent — short-term leases', '{}'::jsonb, 'expense', false, null, 1090),
  ('GM', 'default', '6310', 'Utilities', '{}'::jsonb, 'expense', false, null, 1100),
  ('GM', 'default', '6320', 'Repairs and maintenance', '{}'::jsonb, 'expense', false, null, 1110),
  ('GM', 'default', '6330', 'Cleaning and security services', '{}'::jsonb, 'expense', false, null, 1120),
  ('GM', 'default', '6340', 'Telephone and internet', '{}'::jsonb, 'expense', false, null, 1130),
  ('GM', 'default', '6350', 'Software subscriptions', '{}'::jsonb, 'expense', false, null, 1140),
  ('GM', 'default', '6360', 'Advertising and marketing', '{}'::jsonb, 'expense', false, null, 1150),
  ('GM', 'default', '6370', 'Travelling', '{}'::jsonb, 'expense', false, null, 1160),
  ('GM', 'default', '6380', 'Motor vehicle expenses', '{}'::jsonb, 'expense', false, null, 1170),
  ('GM', 'default', '6390', 'Entertainment', '{}'::jsonb, 'expense', false, null, 1180),
  ('GM', 'default', '6400', 'Subscriptions and memberships', '{}'::jsonb, 'expense', false, null, 1190),
  ('GM', 'default', '6410', 'Insurance', '{}'::jsonb, 'expense', false, null, 1200),
  ('GM', 'default', '6420', 'Professional fees', '{}'::jsonb, 'expense', false, null, 1210),
  ('GM', 'default', '6430', 'Audit fees', '{}'::jsonb, 'expense', false, null, 1220),
  ('GM', 'default', '6440', 'Company secretarial and registration fees', '{}'::jsonb, 'expense', false, null, 1230),
  ('GM', 'default', '6450', 'Bank charges', '{}'::jsonb, 'expense', false, null, 1240),
  ('GM', 'default', '6460', 'Printing and stationery', '{}'::jsonb, 'expense', false, null, 1250),
  ('GM', 'default', '6470', 'Postage and courier', '{}'::jsonb, 'expense', false, null, 1260),
  ('GM', 'default', '6480', 'Licences permits and local government fees', '{}'::jsonb, 'expense', false, null, 1270),
  ('GM', 'default', '6490', 'Royalties', '{}'::jsonb, 'expense', false, null, 1280),
  ('GM', 'default', '6500', 'Bad debts written off', '{}'::jsonb, 'expense', false, null, 1290),
  ('GM', 'default', '6510', 'Impairment loss on trade receivables', '{}'::jsonb, 'expense', false, null, 1300),
  ('GM', 'default', '6900', 'Donations', '{}'::jsonb, 'expense', false, null, 1310),
  ('GM', 'default', '6950', 'Foreign exchange losses', '{}'::jsonb, 'expense', false, null, 1320),
  ('GM', 'default', '6960', 'Loss on disposal of property plant and equipment', '{}'::jsonb, 'expense', false, null, 1330),
  ('GM', 'default', '6990', 'Rounding differences', '{}'::jsonb, 'expense', false, null, 1340),
  ('GM', 'default', '7000', 'Interest on bank loans', '{}'::jsonb, 'expense', false, null, 1350),
  ('GM', 'default', '7010', 'Interest on lease liabilities', '{}'::jsonb, 'expense', false, null, 1360),
  ('GM', 'default', '7020', 'Hire purchase interest', '{}'::jsonb, 'expense', false, null, 1370),
  ('GM', 'default', '7030', 'Interest on loans from related parties and others', '{}'::jsonb, 'expense', false, null, 1380),
  ('GM', 'default', '8000', 'Current income tax expense', '{}'::jsonb, 'expense', false, null, 1390),
  ('GM', 'default', '8010', 'Deferred tax expense', '{}'::jsonb, 'expense', false, null, 1400),
  ('GM', 'default', '8020', 'Under or over provision of income tax in prior years', '{}'::jsonb, 'expense', false, null, 1410)
on conflict (country, chart_code, code) do update set
  name         = excluded.name,
  name_i18n    = excluded.name_i18n,
  account_type = excluded.account_type,
  reconcilable = excluded.reconcilable,
  parent_code  = excluded.parent_code,
  sequence     = excluded.sequence;

insert into journal_templates (country, code, name, name_i18n, journal_type, sequence) values
  ('GM', 'BNK', 'Bank', '{}'::jsonb, 'bank', 30),
  ('GM', 'CSH', 'Petty cash', '{}'::jsonb, 'cash', 40),
  ('GM', 'GEN', 'General journal', '{}'::jsonb, 'general', 50),
  ('GM', 'OPN', 'Opening balances', '{}'::jsonb, 'opening', 60),
  ('GM', 'PUR', 'Purchases journal', '{}'::jsonb, 'purchase', 20),
  ('GM', 'SAL', 'Sales journal', '{}'::jsonb, 'sales', 10)
on conflict (country, code) do update set
  name         = excluded.name,
  name_i18n    = excluded.name_i18n,
  journal_type = excluded.journal_type,
  sequence     = excluded.sequence;

insert into tax_templates
  (country, code, name, name_i18n, description, amount_type, amount, applies_to, treatment,
   valid_from, valid_to, legal_reference, tax_category, exemption_code, sequence,
   tax_kind, recoverable, conditions, jurisdiction, price_include, cash_basis,
   cash_basis_transition_account_code, source_key,
   applies_seller_territory, applies_buyer_territory, applies_supply_territory,
   applies_supply_vs_seller)
values
  ('GM', 'GM-P-15', 'Purchase, standard rate 15 %, deductible', '{}'::jsonb, 'A local purchase at the general rate, used in the business of a VAT registrant', 'percent', 15, 'purchase', 'domestic', date '2013-01-01', null, 'The GRA brochure, § 8: VAT registrants are able to claim input VAT credits, the VAT paid on any expenditure being recoverable from GRA. Which purchases are blocked (entertainment, passenger vehicles…) is not stated in the sources this pack could open and no blocked-input code is offered; see the README.', null, null, 40, 'vat', true, '{}'::tax_condition[], null, false, false, null, 'vat-brochure', null, null, null, null),
  ('GM', 'GM-P-EX', 'Purchase, exempt', '{}'::jsonb, 'An exempt supply bought for the business, such as a life or health insurance premium', 'percent', 0, 'purchase', 'exempt', date '2013-01-01', null, 'The GRA brochure, § 6: exempt supplies carry no VAT, so there is no input tax to claim.', null, null, 50, 'vat', true, '{}'::tax_condition[], null, false, false, null, 'vat-brochure', null, null, null, null),
  ('GM', 'GM-P-IMP', 'Import of goods, VAT paid at the border', '{}'::jsonb, 'VAT charged on the importation of taxable goods, paid to the Authority before release and claimed as input tax', 'percent', 15, 'purchase', 'import', date '2013-01-01', null, 'The GRA brochure, § 5: VAT is collected at the point of imports; § 10: import VAT is payable before the goods are released. The Authority''s customs clearance is not modelled; the VAT is posted against a payable account (2125) the user settles when the border payment is made.', null, null, 60, 'vat', true, '{}'::tax_condition[], null, false, false, null, 'vat-brochure', null, null, null, null),
  ('GM', 'GM-S-15', 'Sale, standard rate 15 %', '{}'::jsonb, 'The general rate on a taxable supply made in The Gambia', 'percent', 15, 'sale', 'domestic', date '2013-01-01', null, 'The GRA brochure, § 2: the standard VAT rate is 15 percent and applies to all goods and services unless they are specifically exempted; § 4: all taxable supplies by a registered supplier are VAT inclusive, the VAT element being the selling price divided by 115 and multiplied by 15. Ekwo computes the tax on a price excluding VAT; the invoice shows the VAT-inclusive total. Box numbers are this pack''s own (see the README).', 'S', null, 10, 'vat', true, '{}'::tax_condition[], null, false, false, null, 'vat-brochure', null, null, null, null),
  ('GM', 'GM-S-EX', 'Sale, exempt', '{}'::jsonb, 'An exempt supply: basic foods, unprocessed agricultural products, education, prescription drugs, medical, dental, veterinary and optical services, life and health insurance, residential rent, domestic transport (not tourism), small electricity and water consumption', 'percent', 0, 'sale', 'exempt', date '2013-01-01', null, 'The GRA brochure, § 6: exempt supplies are goods and services on which no VAT is charged — basic foods such as rice, sugar, flour, cooking oil, onions and potatoes; educational services; prescription drugs; medical, dental, veterinary and optical services; agriculture and aquaculture products, inputs and equipment, and unprocessed agricultural and aquacultural products; life and health insurance; financial services not rendered for a fee or commission; domestic transportation and ferry services excluding tourism-related transport; rental or supply of residential properties; monthly domestic electricity consumption below 1,000 kWh and water below 250 cubic metres. The list is the brochure''s summary and not the Schedule of the Act; one code carries all of them and the user picks it per line. Input tax attributable to an exempt supply is not deductible.', 'E', null, 30, 'vat', true, '{}'::tax_condition[], null, false, false, null, 'vat-brochure', null, null, null, null),
  ('GM', 'GM-S-Z-EXP', 'Sale, zero-rated (export)', '{}'::jsonb, 'A supply of goods or services exported from The Gambia', 'percent', 0, 'sale', 'export', date '2013-01-01', null, 'The GRA brochure, § 2, and the Domestic Taxes FAQs: zero percent is applied to exports of goods and services. The brochure (§ 12) lets a registrant with at least 50 % of its supplies in the preceding twelve months zero-rated, such as an exporter, apply for a refund of its input tax. The conditions of export (evidence, customs entry) are not stated in the sources this pack could open and are not modelled.', 'G', null, 20, 'vat', true, '{}'::tax_condition[], null, false, false, null, 'vat-brochure', null, null, null, null)
on conflict (country, code) do update set
  name            = excluded.name,
  name_i18n       = excluded.name_i18n,
  description     = excluded.description,
  amount_type     = excluded.amount_type,
  amount          = excluded.amount,
  applies_to      = excluded.applies_to,
  treatment       = excluded.treatment,
  valid_from      = excluded.valid_from,
  valid_to        = excluded.valid_to,
  legal_reference = excluded.legal_reference,
  tax_category    = excluded.tax_category,
  exemption_code  = excluded.exemption_code,
  sequence        = excluded.sequence,
  tax_kind        = excluded.tax_kind,
  recoverable     = excluded.recoverable,
  conditions      = excluded.conditions,
  jurisdiction    = excluded.jurisdiction,
  price_include   = excluded.price_include,
  cash_basis      = excluded.cash_basis,
  cash_basis_transition_account_code = excluded.cash_basis_transition_account_code,
  source_key      = excluded.source_key,
  applies_seller_territory = excluded.applies_seller_territory,
  applies_buyer_territory  = excluded.applies_buyer_territory,
  applies_supply_territory = excluded.applies_supply_territory,
  applies_supply_vs_seller = excluded.applies_supply_vs_seller;

insert into tax_posting_templates
  (tax_template_id, document_kind, posting_type, factor_percent, account_code,
   declaration_box, declaration_boxes, box_factor_percent, report_code, sequence)
select t.id,
       v.document_kind::tax_document_kind,
       v.posting_type::tax_posting_type,
       v.factor_percent::numeric,
       v.account_code::text,
       v.declaration_box::text,
       v.declaration_boxes::text[],
       v.box_factor_percent::numeric,
       v.report_code::text,
       v.sequence::integer
  from (values
    ('GM-P-15', 'invoice', 'base', 100, null, '2', array['2']::text[], 100, 'GM-VAT-RETURN', 10),
    ('GM-P-15', 'invoice', 'tax', 100, '1150', '2', array['2']::text[], 100, 'GM-VAT-RETURN', 20),
    ('GM-P-15', 'credit_note', 'base', 100, null, '2', array['2']::text[], -100, 'GM-VAT-RETURN', 10),
    ('GM-P-15', 'credit_note', 'tax', 100, '1150', '2', array['2']::text[], -100, 'GM-VAT-RETURN', 20),
    ('GM-P-EX', 'invoice', 'base', 100, null, null, null, 100, null, 10),
    ('GM-P-EX', 'credit_note', 'base', 100, null, null, null, 100, null, 10),
    ('GM-P-IMP', 'invoice', 'base', 100, null, '3', array['3']::text[], 100, 'GM-VAT-RETURN', 10),
    ('GM-P-IMP', 'invoice', 'tax', 100, '1150', '3', array['3']::text[], 100, 'GM-VAT-RETURN', 20),
    ('GM-P-IMP', 'invoice', 'tax', -100, '2125', null, null, 100, null, 30),
    ('GM-P-IMP', 'credit_note', 'base', 100, null, '3', array['3']::text[], -100, 'GM-VAT-RETURN', 10),
    ('GM-P-IMP', 'credit_note', 'tax', 100, '1150', '3', array['3']::text[], -100, 'GM-VAT-RETURN', 20),
    ('GM-P-IMP', 'credit_note', 'tax', -100, '2125', null, null, 100, null, 30),
    ('GM-S-15', 'invoice', 'base', 100, null, '1S', array['1S']::text[], 100, 'GM-VAT-RETURN', 10),
    ('GM-S-15', 'invoice', 'tax', 100, '2100', '1S', array['1S']::text[], 100, 'GM-VAT-RETURN', 20),
    ('GM-S-15', 'credit_note', 'base', 100, null, '1S', array['1S']::text[], -100, 'GM-VAT-RETURN', 10),
    ('GM-S-15', 'credit_note', 'tax', 100, '2100', '1S', array['1S']::text[], -100, 'GM-VAT-RETURN', 20),
    ('GM-S-EX', 'invoice', 'base', 100, null, 'EX', array['EX']::text[], 100, 'GM-VAT-RETURN', 10),
    ('GM-S-EX', 'credit_note', 'base', 100, null, 'EX', array['EX']::text[], -100, 'GM-VAT-RETURN', 10),
    ('GM-S-Z-EXP', 'invoice', 'base', 100, null, 'ZE', array['ZE']::text[], 100, 'GM-VAT-RETURN', 10),
    ('GM-S-Z-EXP', 'credit_note', 'base', 100, null, 'ZE', array['ZE']::text[], -100, 'GM-VAT-RETURN', 10)
  ) as v (tax_code, document_kind, posting_type, factor_percent, account_code,
          declaration_box, declaration_boxes, box_factor_percent, report_code, sequence)
  join tax_templates t on t.country = 'GM' and t.code = v.tax_code
on conflict (tax_template_id, document_kind, posting_type, sequence) do update set
  factor_percent     = excluded.factor_percent,
  account_code       = excluded.account_code,
  declaration_box    = excluded.declaration_box,
  declaration_boxes  = excluded.declaration_boxes,
  box_factor_percent = excluded.box_factor_percent,
  report_code        = excluded.report_code;

insert into tax_return_forms
  (country, code, name, periods, period_default, valid_from, valid_to, legal_reference,
   is_periodic_return, deadline_rule, deadline_day, deadline_plus_days,
   deadline_reference, deadline_source_key, file_format)
values
  ('GM', 'GM-VAT-RETURN', 'Monthly Value Added Tax return', array['month']::declaration_period[], 'month'::declaration_period, date '2013-01-01', null, 'The GRA brochure, § 10: VAT registrants file the prescribed VAT return form and pay all amounts due monthly, even where there were no transactions (§ 13); § 11: returns are submitted at any Domestic Taxes Department office. The prescribed return form itself could not be opened from the machine this pack was written on, so the box numbers below are this pack''s own presentation of output tax, input tax and the balance, and not the numbering of a GRA form. The gap is recorded in this pack''s README.', true,'day_of_month_after_period'::filing_deadline_rule, 15, null, 'The GRA brochure, § 10: the due date for each month''s filing and payment is the 15th of the following month; the Domestic Taxes FAQs word the same rule as 15 days after the month end. Import VAT is payable before the goods are released. Penalties and the treatment of a 15th that falls on a non-working day are not modelled.', 'vat-brochure', null)
on conflict (country, code) do update set
  name                = excluded.name,
  periods             = excluded.periods,
  period_default      = excluded.period_default,
  valid_from          = excluded.valid_from,
  valid_to            = excluded.valid_to,
  legal_reference     = excluded.legal_reference,
  is_periodic_return  = excluded.is_periodic_return,
  deadline_rule       = excluded.deadline_rule,
  deadline_day        = excluded.deadline_day,
  deadline_plus_days  = excluded.deadline_plus_days,
  deadline_reference  = excluded.deadline_reference,
  deadline_source_key = excluded.deadline_source_key,
  file_format         = excluded.file_format;

insert into tax_return_form_boxes
  (country, report_code, box, kind, name, name_i18n, sequence, print_sequence,
   plus_boxes, minus_boxes, rate, rate_of_box, floor_zero, hidden, xml_element,
   legal_reference, source_key)
values
  ('GM', 'GM-VAT-RETURN', 'ZE', 'base', 'Zero-rated supplies — exports', '{}'::jsonb, 10, null, '{}'::text[], '{}'::text[], null, null, false, false, null, 'The value of exports of goods and services, taxed at zero percent (brochure § 2). A reporting row of this pack.', 'vat-brochure'),
  ('GM', 'GM-VAT-RETURN', 'EX', 'base', 'Exempt supplies', '{}'::jsonb, 20, null, '{}'::text[], '{}'::text[], null, null, false, false, null, 'The value of the exempt supplies of the brochure''s § 6. A reporting row of this pack.', 'vat-brochure'),
  ('GM', 'GM-VAT-RETURN', '1S', 'base', 'Standard-rated supplies — value', '{}'::jsonb, 30, null, '{}'::text[], '{}'::text[], null, null, false, false, null, 'The sales on which the output VAT is charged at 15 % (brochure § 2). A reporting row of this pack.', 'vat-brochure'),
  ('GM', 'GM-VAT-RETURN', '1S', 'tax', 'Output VAT on standard-rated supplies', '{}'::jsonb, 40, null, '{}'::text[], '{}'::text[], null, null, false, false, null, 'Output VAT on sales, net of credit notes given (brochure §§ 2, 4, 5).', 'vat-brochure'),
  ('GM', 'GM-VAT-RETURN', '1', 'total', 'Box 1 — Output VAT', '{}'::jsonb, 50, null, array['1S:tax']::text[], '{}'::text[], null, null, false, false, null, 'Total output VAT of the period. This pack''s own total.', 'vat-brochure'),
  ('GM', 'GM-VAT-RETURN', '2', 'base', 'Standard-rated local purchases — value', '{}'::jsonb, 60, null, '{}'::text[], '{}'::text[], null, null, false, false, null, 'The purchases on which input VAT is incurred. A reporting row of this pack.', 'vat-brochure'),
  ('GM', 'GM-VAT-RETURN', '2', 'tax', 'Box 2 — Input VAT on domestic purchases', '{}'::jsonb, 70, null, '{}'::text[], '{}'::text[], null, null, false, false, null, 'Input VAT credit on local expenditure (brochure § 8).', 'vat-brochure'),
  ('GM', 'GM-VAT-RETURN', '3', 'base', 'Imports of goods — value', '{}'::jsonb, 80, null, '{}'::text[], '{}'::text[], null, null, false, false, null, 'The customs value of imports on which import VAT is paid at the border (brochure §§ 5, 10). A reporting row of this pack.', 'vat-brochure'),
  ('GM', 'GM-VAT-RETURN', '3', 'tax', 'Box 3 — Input VAT on imports', '{}'::jsonb, 90, null, '{}'::text[], '{}'::text[], null, null, false, false, null, 'Import VAT claimed as input tax (brochure §§ 5, 8).', 'vat-brochure'),
  ('GM', 'GM-VAT-RETURN', '4', 'total', 'Box 4 — Total input VAT', '{}'::jsonb, 100, null, array['2:tax', '3:tax']::text[], '{}'::text[], null, null, false, false, null, 'Box 2 plus box 3. This pack''s own total.', 'vat-brochure'),
  ('GM', 'GM-VAT-RETURN', '5', 'total', 'Box 5 — VAT payable or repayable', '{}'::jsonb, 110, null, array['1']::text[], array['4']::text[], null, null, false, false, null, 'Box 1 minus box 4. A positive figure is payable on the 15th of the following month; a negative figure is input VAT in excess, which the registrant may claim as a refund when it has been in credit for three consecutive months or exports at least half of its supplies (brochure §§ 8, 12).', 'vat-brochure')
on conflict (country, report_code, box, kind) do update set
  name            = excluded.name,
  name_i18n       = excluded.name_i18n,
  sequence        = excluded.sequence,
  print_sequence  = excluded.print_sequence,
  plus_boxes      = excluded.plus_boxes,
  minus_boxes     = excluded.minus_boxes,
  rate            = excluded.rate,
  rate_of_box     = excluded.rate_of_box,
  floor_zero      = excluded.floor_zero,
  hidden          = excluded.hidden,
  xml_element     = excluded.xml_element,
  legal_reference = excluded.legal_reference,
  source_key      = excluded.source_key;

insert into statement_templates
  (code, country, chart_code, name, kind, framework, valid_from, valid_to, legal_reference,
   source_key, result_in_progress, result_in_progress_name, result_in_progress_name_i18n)
values
  ('GM-IFRS-IS', 'GM', 'default', 'Statement of profit or loss', 'income_statement', 'IFRS-SME', date '2013-01-01', null, 'Statement of profit or loss — an original presentation by nature of expense that follows IAS 1 / section 4 of the IFRS for SMEs. The Gambia has no statutory format: the IFRS Foundation''s jurisdiction profile (June 2016) says IFRS Standards are required for commercial banks and permitted for other companies, and that SMEs may use the IFRS for SMEs Standard. The lines are the pack''s own and should be confirmed with GICA.', 'ifrs-gambia', null, null, '{}'::jsonb),
  ('GM-IFRS-SFP', 'GM', 'default', 'Statement of financial position', 'balance_sheet', 'IFRS-SME', date '2013-01-01', null, 'Statement of financial position — an original presentation by nature of expense that follows IAS 1 / section 4 of the IFRS for SMEs. The Gambia has no statutory format: the IFRS Foundation''s jurisdiction profile (June 2016) says IFRS Standards are required for commercial banks and permitted for other companies, and that SMEs may use the IFRS for SMEs Standard. The lines are the pack''s own and should be confirmed with GICA.', 'ifrs-gambia', 'combined', 'Result of the current financial year', '{}'::jsonb)
on conflict (code) do update set
  country         = excluded.country,
  chart_code      = excluded.chart_code,
  name            = excluded.name,
  kind            = excluded.kind,
  framework       = excluded.framework,
  valid_from      = excluded.valid_from,
  valid_to        = excluded.valid_to,
  legal_reference = excluded.legal_reference,
  source_key      = excluded.source_key,
  result_in_progress           = excluded.result_in_progress,
  result_in_progress_name      = excluded.result_in_progress_name,
  result_in_progress_name_i18n = excluded.result_in_progress_name_i18n;

insert into statement_line_templates
  (statement_code, code, parent_code, name, name_i18n, sequence, sign, is_total,
   plus_lines, minus_lines, xbrl_element, legal_reference, source_key)
values
  ('GM-IFRS-IS', '1', null, 'Revenue', '{}'::jsonb, 10, -1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-IS', '2', null, 'Other income', '{}'::jsonb, 20, -1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-IS', '3', null, 'Purchases and changes in inventories', '{}'::jsonb, 30, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-IS', '4', null, 'Employee benefits expense', '{}'::jsonb, 40, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-IS', '5', null, 'Depreciation and amortisation', '{}'::jsonb, 50, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-IS', '6', null, 'Other operating expenses', '{}'::jsonb, 60, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-IS', '7', null, 'Finance costs', '{}'::jsonb, 70, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-IS', '8', null, 'Profit before tax', '{}'::jsonb, 80, 1, true, array['1', '2']::text[], array['3', '4', '5', '6', '7']::text[], null, null, null),
  ('GM-IFRS-IS', '9', null, 'Income tax expense', '{}'::jsonb, 90, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-IS', '10', null, 'Profit for the year', '{}'::jsonb, 100, 1, true, array['8']::text[], array['9']::text[], null, null, null),
  ('GM-IFRS-SFP', 'CA', null, 'Current assets', '{}'::jsonb, 10, 1, true, array['CA.1', 'CA.2', 'CA.3', 'CA.4', 'CA.5', 'CA.6']::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'CA.1', null, 'Cash and cash equivalents', '{}'::jsonb, 11, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'CA.2', null, 'Trade and other receivables', '{}'::jsonb, 12, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'CA.3', null, 'Inventories', '{}'::jsonb, 13, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'CA.4', null, 'Financial assets', '{}'::jsonb, 14, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'CA.5', null, 'Current tax recoverable', '{}'::jsonb, 15, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'CA.6', null, 'Prepayments and accrued income', '{}'::jsonb, 16, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NCA', null, 'Non-current assets', '{}'::jsonb, 20, 1, true, array['NCA.1', 'NCA.2', 'NCA.3', 'NCA.4', 'NCA.5', 'NCA.6', 'NCA.7']::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NCA.1', null, 'Property, plant and equipment', '{}'::jsonb, 21, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NCA.2', null, 'Investment property', '{}'::jsonb, 22, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NCA.3', null, 'Intangible assets', '{}'::jsonb, 23, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NCA.4', null, 'Investments in associates', '{}'::jsonb, 24, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NCA.5', null, 'Investments in joint ventures', '{}'::jsonb, 25, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NCA.6', null, 'Financial assets', '{}'::jsonb, 26, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NCA.7', null, 'Deferred tax assets', '{}'::jsonb, 27, 1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'TA', null, 'Total assets', '{}'::jsonb, 30, 1, true, array['CA', 'NCA']::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'CL', null, 'Current liabilities', '{}'::jsonb, 40, 1, true, array['CL.1', 'CL.2', 'CL.3', 'CL.4', 'CL.5']::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'CL.1', null, 'Trade and other payables', '{}'::jsonb, 41, -1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'CL.2', null, 'Borrowings and other financial liabilities', '{}'::jsonb, 42, -1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'CL.3', null, 'Amounts due to directors', '{}'::jsonb, 43, -1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'CL.4', null, 'Current tax payable', '{}'::jsonb, 44, -1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'CL.5', null, 'Provisions', '{}'::jsonb, 45, -1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NCL', null, 'Non-current liabilities', '{}'::jsonb, 50, 1, true, array['NCL.1', 'NCL.2', 'NCL.3']::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NCL.1', null, 'Borrowings and other financial liabilities', '{}'::jsonb, 51, -1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NCL.2', null, 'Deferred tax liabilities', '{}'::jsonb, 52, -1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NCL.3', null, 'Provisions', '{}'::jsonb, 53, -1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'TL', null, 'Total liabilities', '{}'::jsonb, 60, 1, true, array['CL', 'NCL']::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'NA', null, 'Net assets', '{}'::jsonb, 70, 1, true, array['TA']::text[], array['TL']::text[], null, null, null),
  ('GM-IFRS-SFP', 'EQ', null, 'Equity', '{}'::jsonb, 80, 1, true, array['EQ.1', 'EQ.2', 'EQ.3']::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'EQ.1', null, 'Share capital', '{}'::jsonb, 81, -1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'EQ.2', null, 'Other reserves', '{}'::jsonb, 82, -1, false, '{}'::text[], '{}'::text[], null, null, null),
  ('GM-IFRS-SFP', 'EQ.3', null, 'Retained earnings', '{}'::jsonb, 83, -1, false, '{}'::text[], '{}'::text[], null, null, null)
on conflict (statement_code, code) do update set
  parent_code     = excluded.parent_code,
  name            = excluded.name,
  name_i18n       = excluded.name_i18n,
  sequence        = excluded.sequence,
  sign            = excluded.sign,
  is_total        = excluded.is_total,
  plus_lines      = excluded.plus_lines,
  minus_lines     = excluded.minus_lines,
  xbrl_element    = excluded.xbrl_element,
  legal_reference = excluded.legal_reference,
  source_key      = excluded.source_key;

delete from statement_line_rules r
 where r.statement_code in ('GM-IFRS-IS', 'GM-IFRS-SFP')
   and (r.statement_code, r.line_code, r.sequence) not in (
     values ('GM-IFRS-IS', '1', 10),
            ('GM-IFRS-IS', '2', 10),
            ('GM-IFRS-IS', '3', 10),
            ('GM-IFRS-IS', '4', 10),
            ('GM-IFRS-IS', '5', 10),
            ('GM-IFRS-IS', '6', 10),
            ('GM-IFRS-IS', '7', 10),
            ('GM-IFRS-IS', '9', 10),
            ('GM-IFRS-SFP', 'CA.1', 10),
            ('GM-IFRS-SFP', 'CA.2', 10),
            ('GM-IFRS-SFP', 'CA.3', 10),
            ('GM-IFRS-SFP', 'CA.4', 10),
            ('GM-IFRS-SFP', 'CA.5', 10),
            ('GM-IFRS-SFP', 'CA.6', 10),
            ('GM-IFRS-SFP', 'NCA.1', 10),
            ('GM-IFRS-SFP', 'NCA.2', 10),
            ('GM-IFRS-SFP', 'NCA.3', 10),
            ('GM-IFRS-SFP', 'NCA.4', 10),
            ('GM-IFRS-SFP', 'NCA.5', 10),
            ('GM-IFRS-SFP', 'NCA.6', 10),
            ('GM-IFRS-SFP', 'NCA.7', 10),
            ('GM-IFRS-SFP', 'CL.1', 10),
            ('GM-IFRS-SFP', 'CL.1', 20),
            ('GM-IFRS-SFP', 'CL.2', 10),
            ('GM-IFRS-SFP', 'CL.3', 10),
            ('GM-IFRS-SFP', 'CL.4', 10),
            ('GM-IFRS-SFP', 'CL.5', 10),
            ('GM-IFRS-SFP', 'NCL.1', 10),
            ('GM-IFRS-SFP', 'NCL.2', 10),
            ('GM-IFRS-SFP', 'NCL.3', 10),
            ('GM-IFRS-SFP', 'EQ.1', 10),
            ('GM-IFRS-SFP', 'EQ.2', 10),
            ('GM-IFRS-SFP', 'EQ.3', 10)
   );

insert into statement_line_rules
  (statement_code, line_code, sequence, rule_kind, code_from, code_to,
   account_type, balance_side)
select v.statement_code, v.line_code, v.sequence, v.rule_kind, v.code_from,
       v.code_to, v.account_type::account_type, v.balance_side
  from (values
    ('GM-IFRS-IS', '1', 10, 'code_range', '4000', '4030', null, 'any'),
    ('GM-IFRS-IS', '2', 10, 'code_range', '4500', '4790', null, 'any'),
    ('GM-IFRS-IS', '3', 10, 'code_range', '5000', '5100', null, 'any'),
    ('GM-IFRS-IS', '4', 10, 'code_range', '6000', '6080', null, 'any'),
    ('GM-IFRS-IS', '5', 10, 'code_range', '6200', '6220', null, 'any'),
    ('GM-IFRS-IS', '6', 10, 'code_range', '6300', '6990', null, 'any'),
    ('GM-IFRS-IS', '7', 10, 'code_range', '7000', '7030', null, 'any'),
    ('GM-IFRS-IS', '9', 10, 'code_range', '8000', '8020', null, 'any'),
    ('GM-IFRS-SFP', 'CA.1', 10, 'code_range', '1000', '1040', null, 'any'),
    ('GM-IFRS-SFP', 'CA.2', 10, 'code_range', '1100', '1160', null, 'any'),
    ('GM-IFRS-SFP', 'CA.3', 10, 'code_range', '1200', '1230', null, 'any'),
    ('GM-IFRS-SFP', 'CA.4', 10, 'account_code', '1300', null, null, 'any'),
    ('GM-IFRS-SFP', 'CA.5', 10, 'account_code', '1350', null, null, 'any'),
    ('GM-IFRS-SFP', 'CA.6', 10, 'code_range', '1400', '1410', null, 'any'),
    ('GM-IFRS-SFP', 'NCA.1', 10, 'code_range', '1600', '1671', null, 'any'),
    ('GM-IFRS-SFP', 'NCA.2', 10, 'account_code', '1700', null, null, 'any'),
    ('GM-IFRS-SFP', 'NCA.3', 10, 'code_range', '1750', '1760', null, 'any'),
    ('GM-IFRS-SFP', 'NCA.4', 10, 'account_code', '1800', null, null, 'any'),
    ('GM-IFRS-SFP', 'NCA.5', 10, 'account_code', '1810', null, null, 'any'),
    ('GM-IFRS-SFP', 'NCA.6', 10, 'code_range', '1830', '1840', null, 'any'),
    ('GM-IFRS-SFP', 'NCA.7', 10, 'account_code', '1900', null, null, 'any'),
    ('GM-IFRS-SFP', 'CL.1', 10, 'code_range', '2000', '2190', null, 'any'),
    ('GM-IFRS-SFP', 'CL.1', 20, 'account_code', '2990', null, null, 'credit'),
    ('GM-IFRS-SFP', 'CL.2', 10, 'code_range', '2200', '2240', null, 'any'),
    ('GM-IFRS-SFP', 'CL.3', 10, 'account_code', '2250', null, null, 'any'),
    ('GM-IFRS-SFP', 'CL.4', 10, 'account_code', '2300', null, null, 'any'),
    ('GM-IFRS-SFP', 'CL.5', 10, 'code_range', '2350', '2360', null, 'any'),
    ('GM-IFRS-SFP', 'NCL.1', 10, 'code_range', '2400', '2430', null, 'any'),
    ('GM-IFRS-SFP', 'NCL.2', 10, 'account_code', '2500', null, null, 'any'),
    ('GM-IFRS-SFP', 'NCL.3', 10, 'account_code', '2550', null, null, 'any'),
    ('GM-IFRS-SFP', 'EQ.1', 10, 'code_range', '3000', '3010', null, 'any'),
    ('GM-IFRS-SFP', 'EQ.2', 10, 'code_range', '3100', '3110', null, 'any'),
    ('GM-IFRS-SFP', 'EQ.3', 10, 'code_range', '3200', '3210', null, 'any')
  ) as v (statement_code, line_code, sequence, rule_kind, code_from, code_to,
          account_type, balance_side)
on conflict (statement_code, line_code, sequence) do update set
  rule_kind    = excluded.rule_kind,
  code_from    = excluded.code_from,
  code_to      = excluded.code_to,
  account_type = excluded.account_type,
  balance_side = excluded.balance_side;

insert into country_defaults
  (country, name, name_i18n, languages, currency_code, receivable_code, payable_code, suspense_code,
   rounding_code, retained_earnings_code, sales_account_code, purchase_account_code,
   bank_account_code, cash_account_code, sales_journal_code, purchase_journal_code,
   misc_journal_code, language_default, closing_style, current_year_result_profit_code,
   current_year_result_loss_code, retained_earnings_loss_code, opening_journal_code,
   rounding_method, cash_rounding_unit, fx_gain_code, fx_loss_code,
   asset_disposal_gain_code, asset_disposal_loss_code,
   asset_disposal_proceeds_code, asset_disposal_value_code,
   tax_payable_code, tax_receivable_code, opening_entry_label)
values
  ('GM', 'The Gambia', '{}'::jsonb, array['en']::text[], 'GMD', '1100', '2000', '2990', '6990', '3200', '4000', '5000', '1010', '1000', 'SAL', 'PUR', 'GEN', 'en', 'retained_earnings', null, null, null, 'OPN', 'half_up', default, '4700', '6950', '4750', '6960', null, null, '2110', '1155', null)
on conflict (country) do update set
  name                   = excluded.name,
  name_i18n              = excluded.name_i18n,
  languages              = excluded.languages,
  currency_code          = excluded.currency_code,
  receivable_code        = excluded.receivable_code,
  payable_code           = excluded.payable_code,
  suspense_code          = excluded.suspense_code,
  rounding_code          = excluded.rounding_code,
  retained_earnings_code = excluded.retained_earnings_code,
  sales_account_code     = excluded.sales_account_code,
  purchase_account_code  = excluded.purchase_account_code,
  bank_account_code      = excluded.bank_account_code,
  cash_account_code      = excluded.cash_account_code,
  sales_journal_code     = excluded.sales_journal_code,
  purchase_journal_code  = excluded.purchase_journal_code,
  misc_journal_code      = excluded.misc_journal_code,
  language_default       = excluded.language_default,
  closing_style          = excluded.closing_style,
  current_year_result_profit_code = excluded.current_year_result_profit_code,
  current_year_result_loss_code   = excluded.current_year_result_loss_code,
  retained_earnings_loss_code     = excluded.retained_earnings_loss_code,
  opening_journal_code            = excluded.opening_journal_code,
  rounding_method        = excluded.rounding_method,
  cash_rounding_unit     = excluded.cash_rounding_unit,
  fx_gain_code           = excluded.fx_gain_code,
  fx_loss_code           = excluded.fx_loss_code,
  asset_disposal_gain_code        = excluded.asset_disposal_gain_code,
  asset_disposal_loss_code        = excluded.asset_disposal_loss_code,
  asset_disposal_proceeds_code    = excluded.asset_disposal_proceeds_code,
  asset_disposal_value_code       = excluded.asset_disposal_value_code,
  tax_payable_code                = excluded.tax_payable_code,
  tax_receivable_code             = excluded.tax_receivable_code,
  opening_entry_label             = excluded.opening_entry_label;

update country_defaults set
  numbering_gapless             = false,
  number_format                 = '{CODE}-{YYYY}-{NNNN}',
  legal_payment_days            = null,
  late_payment_reference        = null,
  numbering_legal_reference     = 'The GRA brochure (§ 7) obliges a VAT registrant to issue VAT-inclusive invoices and receipts, and lists failure to provide VAT invoices, credit notes and debit notes among the offences (§ 15). It prescribes no numbering rule that the pack could read, so `sequential` is the conservative style: a serial number, not a series with no gap.',
  numbering_source_key          = 'vat-brochure',
  payment_terms_legal_reference = null,
  payment_terms_source_key      = null,
  tax_point_rule                = 'earliest_of_delivery_or_payment',
  tax_point_legal_reference     = 'The GRA brochure states no time-of-supply rule, and the Income and Value Added Tax Act, 2012 could not be opened from the machine this pack was written on. `earliest_of_delivery_or_payment` is the pack family''s default and is not sourced to the Gambian text; it should be checked against the Act by a local accountant (see the README).',
  tax_point_source_key          = 'vat-brochure',
  posted_edit_policy            = null,
  posted_edit_policy_legal_reference = null,
  posted_edit_policy_source_key = null,
  einvoice_profile              = null,
  einvoice_mandatory_from       = null,
  einvoice_obligation           = 'none',
  einvoice_legal_reference      = 'No Gambian text this pack could open obliges a business to exchange a structured electronic invoice: the GRA brochure speaks only of VAT-inclusive invoices and receipts (§ 7), and the Authority''s online-services page names no e-invoicing or clearance system. `profile`, `party_scheme` and `vat_scheme` are null and `obligation` is `none`. The absence of a source is not proof that none exists; it is recorded in this pack''s README.',
  einvoice_source_key           = 'vat-brochure',
  party_scheme                  = null,
  tax_number_scheme             = null,
  bank_statement_formats        = null,
  payment_formats               = null,
  fiscal_year_default           = 'calendar'
 where country = 'GM';

update country_defaults set
  tax_payee_name       = 'Gambia Revenue Authority',
  tax_payee_source_key = 'gra-online-services'
 where country = 'GM';

-- ---------------------------------------------------------------------------
-- An archive sorts in memory
-- ---------------------------------------------------------------------------
-- An archive reads a whole company: every row of every table it carries, put
-- in a fixed order (`row_number() over (order by …)`), turned into JSON and
-- aggregated. Each of those sorts and aggregates is given `work_mem`, and a
-- project often runs with a small one — 2 MB on the installation where this
-- was found, the size Postgres gives a sort before it spills to temporary
-- files on disk. There, `export_company()` wrote about a thousand temporary
-- blocks on every call.
--
-- Measured on the test database, a company of 3 009 documents over three
-- financial years (9 912 ledger lines, a database of 87 MB), as its owner,
-- with `work_mem` set to 2 MB for the session:
--
--     function                                     2 MB      8 MB     32 MB
--     export_company()                         4 437 blk 2 254 blk     0 blk
--     export_company_table('…entry_lines')     1 979 blk   979 blk     0 blk
--     export_company_page(…, 50 000 rows)      1 061 blk 1 058 blk     0 blk
--     export_company_page(…, 5 000 rows)         536 blk     0 blk     0 blk
--     export_company_outline()                     0 blk     0 blk     0 blk
--
-- So the functions that sort a whole company, or a page of up to 50 000 rows,
-- say the memory they need themselves, as a setting of the function, the way
-- `20261027073538` made them say their clock. A setting of a function holds
-- for that call and its callees only, and is given back when it returns:
-- nothing changes for the rest of the database, for a role, or for any other
-- statement of the same session. 32 MB is the first size at which the company
-- above writes nothing to disk; it is about four times the company whose
-- exports were measured on the installation.
--
-- `export_company_tables()` and `export_company_manifest()` read the same
-- archive as `export_company()` and are given the same. `export_company_outline()`
-- counts and sorts nothing whole, and `import_company()` writes rather than
-- sorts: both are left as they are.
--
-- `alter function … set` keeps every body, signature, grant and the other
-- settings (`search_path`, `TimeZone`, `statement_timeout`) as they are.
-- ---------------------------------------------------------------------------

alter function ekwo.export_company(uuid) set work_mem = '32MB';
alter function ekwo.export_company_manifest(uuid) set work_mem = '32MB';
alter function ekwo.export_company_tables(uuid) set work_mem = '32MB';
alter function ekwo.export_company_table(uuid, text) set work_mem = '32MB';
alter function ekwo.export_company_page(uuid, text, jsonb, integer) set work_mem = '32MB';

-- Foreign keys over more than one column. Every problem below is deliberate.
--
--   1. regions is keyed by (country, code) and holds 20 rows: 'AT' with codes 1 to 10, 'DE' with
--      codes 11 to 20. No country holds every code, which is what makes a broken pair possible.
--   2. visits.(country, region_code) points at regions.(country, code) and is NOT declared, so
--      the server does not enforce it. 110 rows: 75 hold a pair regions has; 25 hold ('AT', 11)
--      to ('AT', 20), where the country exists and the code exists but never together; 10 hold a
--      null region_code. Measured whole over the 100 rows with neither column null: 75 of 100
--      match (75.0%), 25 orphans, 10 nulls. Measured one column at a time, as dbtruth did up to
--      0.4.5, each column matches every row: visits.country is always 'AT' or 'DE' and
--      visits.region_code is always 1 to 20, so both read 100% and the broken reference passed
--      as two confirmed joins. That is the whole point of this fixture.
--   3. offices.(country, region_code) points at the same key and IS declared, so every one of its
--      40 rows holds a pair regions has: measured whole it is 40 of 40 (100%). A declared
--      composite key cannot be broken while the server enforces it; this is the control.
--   4. The null region_code rows are not orphans. Postgres's default MATCH SIMPLE treats a key
--      with a null in any column as satisfied, as a null single column is today: they leave
--      total and are counted as nulls.
--   5. regions.name holds canary-pii and is longer than categoricalMaxValueLength, so it is
--      hidden. No value of a key column is a value worth hiding: 'AT', 'DE' and 1 to 20.
--
-- Autovacuum is off on every table here, so nothing changes the catalog's row estimates behind a
-- test's back.
CREATE DATABASE composite;
\connect composite

CREATE TABLE regions (
  country text NOT NULL,
  code    integer NOT NULL,
  name    text NOT NULL,
  PRIMARY KEY (country, code)
) WITH (autovacuum_enabled = false);

-- 'AT' takes codes 1 to 10, 'DE' takes 11 to 20: the code alone never says which country.
INSERT INTO regions (country, code, name)
SELECT CASE WHEN i <= 10 THEN 'AT' ELSE 'DE' END,
       i,
       'canary-pii Region ' || i || ' of the composite fixture'
  FROM generate_series(1, 20) AS i;

-- The control: the server enforces this one, so every pair exists.
CREATE TABLE offices (
  id          integer PRIMARY KEY,
  country     text NOT NULL,
  region_code integer NOT NULL,
  FOREIGN KEY (country, region_code) REFERENCES regions (country, code)
) WITH (autovacuum_enabled = false);

INSERT INTO offices (id, country, region_code)
SELECT i,
       CASE WHEN 1 + (i - 1) % 20 <= 10 THEN 'AT' ELSE 'DE' END,
       1 + (i - 1) % 20
  FROM generate_series(1, 40) AS i;

-- The broken one: nothing is declared, so nothing was enforced.
CREATE TABLE visits (
  id          integer PRIMARY KEY,
  country     text,
  region_code integer
) WITH (autovacuum_enabled = false);

-- 75 rows whose pair regions holds.
INSERT INTO visits (id, country, region_code)
SELECT i,
       CASE WHEN 1 + (i - 1) % 20 <= 10 THEN 'AT' ELSE 'DE' END,
       1 + (i - 1) % 20
  FROM generate_series(1, 75) AS i;

-- 25 rows whose country and code both exist, and whose pair does not.
INSERT INTO visits (id, country, region_code)
SELECT 75 + i, 'AT', 11 + (i - 1) % 10
  FROM generate_series(1, 25) AS i;

-- 10 rows with a null in one key column: satisfied under MATCH SIMPLE, so never orphans.
INSERT INTO visits (id, country, region_code)
SELECT 100 + i, 'AT', NULL
  FROM generate_series(1, 10) AS i;

-- Without ANALYZE, pg_class.reltuples is -1 on fresh tables.
ANALYZE;

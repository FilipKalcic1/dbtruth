-- A join that matches every row and still multiplies them. Every problem below is deliberate.
--
--   1. orders holds 500 rows over 100 customer_ids, 5 orders each, every total_cents 1000, so the
--      true SUM(total_cents) is 500,000.
--   2. customer_emails holds one row per customer for 100 customers, and a SECOND row for the
--      first 10: 110 rows, no unique constraint, nothing in the schema forbidding it.
--   3. orders.customer_id -> customer_emails.customer_id therefore matches all 500 rows: hit rate
--      100%, 0 orphans, which up to 0.4.5 was reported as confirmed and nothing else. The inner
--      join returns 550 rows, not 500, and SUM(total_cents) through it reads 550,000: a tenth too
--      much, with no orphan and no broken join to show for it. maxRowsPerKey is 2 and fanOut is
--      1.1 (550 output rows over 500 matched left rows).
--   4. orders.customer_id -> customers.id points at a PRIMARY KEY, so one row per key is a fact of
--      the schema: that join must send no fan-out statement at all and report no fan-out numbers.
--      It is the control for the cost of this measurement on the common declared-key join.
--   5. late_emails is empty and shares customer_emails' shape, for a join whose target holds no
--      row: fanOut has no denominator there and must be left out rather than read 0.
--   6. No column here holds canary-pii: this fixture is about how many rows a key holds, not about
--      which values are shown.
--
-- Autovacuum is off on every table here, so nothing changes the catalog's row estimates behind a
-- test's back.
CREATE DATABASE fanout;
\connect fanout

CREATE TABLE customers (
  id   integer PRIMARY KEY,
  name text NOT NULL
) WITH (autovacuum_enabled = false);

INSERT INTO customers (id, name)
SELECT i, 'customer ' || i FROM generate_series(1, 100) AS i;

-- One row per customer, and a second for the first ten. No unique constraint: that is the point.
CREATE TABLE customer_emails (
  customer_id integer NOT NULL,
  email       text NOT NULL
) WITH (autovacuum_enabled = false);

INSERT INTO customer_emails (customer_id, email)
SELECT i, 'primary-' || i || '@example.test' FROM generate_series(1, 100) AS i;

INSERT INTO customer_emails (customer_id, email)
SELECT i, 'second-' || i || '@example.test' FROM generate_series(1, 10) AS i;

CREATE TABLE late_emails (
  customer_id integer NOT NULL,
  email       text NOT NULL
) WITH (autovacuum_enabled = false);

CREATE TABLE orders (
  id          integer PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES customers (id),
  total_cents integer NOT NULL
) WITH (autovacuum_enabled = false);

INSERT INTO orders (id, customer_id, total_cents)
SELECT i, 1 + (i % 100), 1000
  FROM generate_series(1, 500) AS i;

ANALYZE;

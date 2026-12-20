-- A partition tree whose leaves are of wildly different sizes, and an anomaly that lives only in
-- the small one. Every problem below is deliberate.
--
--   1. events is partitioned by range on day. events_2025 holds 200,000 rows whose status always
--      reads 'shipped'. events_2026 holds 50 rows, one page, and is the ONLY place the uppercase
--      'SHIPPED' lives. The whole tree therefore has 2 distinct statuses, which is the
--      inconsistent_values finding dbtruth exists to make.
--   2. Both leaves are analyzed, so the parent sizes itself from its partitions: 200,050 rows,
--      over sampleRows, so the tree is sampled rather than read with a plain LIMIT.
--   3. At that size the sampled percentage is 50000 / 200050 * 100 = 24.99. TABLESAMPLE SYSTEM
--      picks whole pages, so over the one page of events_2026 it returns all 50 rows or none,
--      never a share. Measured over the seeds 1 to 10 before T8.8, seven of them returned none and
--      status read as a single value: the finding was lost, the same way on every rerun, because
--      the seed is fixed. Seeds 1, 5 and 9 happened to catch it.
--   4. day is deliberately not the anomaly: it spans both leaves, so a test can tell a sample that
--      reached the small leaf from one that merely saw many distinct days.
--   5. No column here holds canary-pii: this fixture is about which rows are sampled, not about
--      which values are shown. status is short and repeating, so it is categorical and its values
--      are listed, which is what makes the miss visible.
--
-- Autovacuum is off on both leaves, so nothing changes the catalog's row estimates behind a
-- test's back.
CREATE DATABASE skew;
\connect skew

CREATE TABLE events (
  id     bigint NOT NULL,
  day    date NOT NULL,
  status text NOT NULL
) PARTITION BY RANGE (day);

CREATE TABLE events_2025 PARTITION OF events
  FOR VALUES FROM ('2025-01-01') TO ('2026-01-01') WITH (autovacuum_enabled = false);

CREATE TABLE events_2026 PARTITION OF events
  FOR VALUES FROM ('2026-01-01') TO ('2027-01-01') WITH (autovacuum_enabled = false);

-- The big leaf: 200,000 rows over 364 days, every status lowercase.
INSERT INTO events (id, day, status)
SELECT i, DATE '2025-01-01' + (i % 364), 'shipped'
  FROM generate_series(1, 200000) AS i;

-- The small leaf: 50 rows on one day, one page, the only uppercase spelling in the database.
INSERT INTO events (id, day, status)
SELECT 1000000 + i, DATE '2026-02-01', 'SHIPPED'
  FROM generate_series(1, 50) AS i;

-- Both leaves analyzed, the parent never: that is what autovacuum does, and the parent's size then
-- comes from its partitions.
ANALYZE events_2025;
ANALYZE events_2026;

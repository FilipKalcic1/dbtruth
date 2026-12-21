# ALGORITHM 04 · Suspicions: dead tables, inconsistent values, duplicates, missing keys

> Every claim carries a `[VERIFY: path:line]` tag, relative to the repository root. A range `a-b` cites lines a to b.
> The worked examples were run in this session on the project's own fixture database (Postgres 16).

## Table of contents

1. [Purpose](#1-purpose)
2. [Overview](#2-overview)
3. [The formulas](#3-the-formulas)
4. [Step by step, per kind](#4-step-by-step-per-kind)
5. [Worked examples from the fixture](#5-worked-examples-from-the-fixture)
6. [How a suspicion is written](#6-how-a-suspicion-is-written)
7. [Performance](#7-performance)
8. [Design rationale](#8-design-rationale)
9. [Findings that touch this algorithm](#9-findings-that-touch-this-algorithm)

---

## 1. Purpose

A model reading a schema notices things that look wrong: a table nobody writes to, a status column with two
spellings, two tables holding the same rows, a table without a key. Each of these is a claim, and each kind has its
own measurement. The model's words are kept as the detail; only the numbers decide. [VERIFY: src/schemas.ts:137-144]
[VERIFY: src/prompts/contextualize.md:72-81]

## 2. Overview

```
measureSuspicion(s)
  ├─ dead_table ─────────── count (exact when small) and age in days of the newest date ─▶ dead if count = 0 or age > 90
  ├─ inconsistent_values ── distinct values vs distinct lower(btrim(value)) on the sample ─▶ inconsistent if they differ
  ├─ duplicate_entity ───── two views: same definition? else shared-column overlap, both ways ─▶ duplicate if ≥ 0.7
  ├─ missing_key ────────── from the schema: a primary key? (a view cannot have one) ───────▶ missing if none
  └─ other ──────────────── no measurement ─────────────────────────────────────────────────▶ unverifiable
```
[VERIFY: src/verify.ts:267-280] [VERIFY: src/verdict.ts:24-47]

A suspicion is measured over the first table it names; one that names more says which beside its numbers (`over`).
[VERIFY: src/verify.ts:51-56]

## 3. The formulas

| Kind | Numbers | Verdict | Tag |
|---|---|---|---|
| dead_table | `count`: `count(*)` when `0 ≤ rowEstimate ≤ sampleRows`, else the estimate written into the statement as a constant, or null without one; `ageDays = ⌈(now − newest)/86400⌉`, newest = the greatest of `max(c) FILTER (WHERE c ≤ now())` over every date or timestamp column | `populated = 0` or `count = 0` or `ageDays > staleAfterDays` (90) | [VERIFY: src/verify.ts:286-311] [VERIFY: src/verdict.ts:24-31] |
| inconsistent_values | `distinctValues = count(DISTINCT v::text)`, `canonicalForms = count(DISTINCT lower(btrim(v::text)))`, `collisions` = the difference | `collisions > 0` | [VERIFY: src/verify.ts:357-364] [VERIFY: src/verdict.ts:32-34] |
| duplicate_entity | `total` = distinct sampled tuples of A on the shared columns; `matched` = those also in B; `overlap = matched/total`; the same the other way | `max(overlap, overlapReverse) ≥ duplicateOverlap` (0.7) | [VERIFY: src/verify.ts:395-415] [VERIFY: src/verdict.ts:35-40] |
| duplicate_entity, both views or materialized views | `sameDefinition`: 1 when `pg_get_viewdef` prints both alike | `sameDefinition = 1` | [VERIFY: src/verify.ts:382-389] [VERIFY: src/verdict.ts:37] |
| missing_key | `hasPrimaryKey` from the catalog; `canHavePrimaryKey: 0` for a view | `hasPrimaryKey = 0`; a view is rejected | [VERIFY: src/verify.ts:418-431] [VERIFY: src/verdict.ts:41-45] |

Defaults: [VERIFY: src/config.ts:100-106].

## 4. Step by step, per kind

### 4.1 dead_table

```
table filtered by row level security? ──▶ skipped: "row level security filters …"          (unverifiable)
materialized view never refreshed? ─────▶ numbers { populated: 0 }, from the schema        (confirmed)
deadTableQuery(table):
   time columns = date/timestamp columns not named by --hide
   exact = 0 ≤ rowEstimate ≤ sampleRows
   not exact and no time column ──▶ numbers from the catalog { count: estimate, exact: 0 }, no statement
   otherwise ──▶ SELECT <count(*) | estimate | NULL> AS count, <age | NULL> AS age_days FROM <table>
an infinite age (Postgres 17+, an 'infinity' timestamp) ──▶ ageDays left out
```
[VERIFY: src/verify.ts:317-345] [VERIFY: src/verify.ts:286-311]

- Only values up to now count, so an expiry date in the future cannot keep a table alive. [VERIFY: src/verify.ts:290-293]
- Whole days, rounded up, so a snapshot of an unchanged database keeps its bytes until the data is a day older.
  [VERIFY: src/verify.ts:290-292]
- With no statement to rerun, the query field says where the number comes from (`pg_class.reltuples`, the leaf
  partitions, or a pilot sample). [VERIFY: src/verify.ts:295-304]
- A dead table is never reported "empty": an empty table is the evidence. `measureDeadTable` does not call
  `nothingToMeasure`, which the other kinds use. [VERIFY: src/verify.ts:317-345] [VERIFY: src/verify.ts:354] [VERIFY: src/verify.ts:392]

### 4.2 inconsistent_values

```
no column named, unknown column ─▶ skipped
RLS-filtered, never refreshed, no rows ─▶ skipped / empty
SELECT count(DISTINCT "c"::text), count(DISTINCT lower(btrim("c"::text)))
  FROM <the sample: a small table whole, else TABLESAMPLE SYSTEM> s
distinct = 0 ─▶ empty
distinct > categoricalMaxDistinct ─▶ skipped: "not categorical: N distinct values" (numbers kept)
```
[VERIFY: src/verify.ts:347-368]

`collisions` cannot tell case from spacing, and prompt B is told so. [VERIFY: src/prompts/write.md:27-30]

### 4.3 duplicate_entity

```
A, B = the first two tables named; either unknown ─▶ skipped
both are views or materialized views ─▶ compare pg_get_viewdef($1::regclass) with ($2::regclass), outside the budget
shared = A's column names that B also has; none ─▶ skipped
WITH a AS MATERIALIZED (SELECT DISTINCT <shared> FROM <sample of A> a)
SELECT (SELECT count(*) FROM a) AS total,
       (SELECT count(*) FROM (SELECT * FROM a INTERSECT SELECT <shared> FROM B b) i) AS matched
... and the same with B sampled against all of A, from the cast the first way needed
```
[VERIFY: src/verify.ts:370-416]

- The view comparison binds the two names, and asks the catalog, so it works even for a materialized view never
  refreshed, which cannot be read. [VERIFY: src/verify.ts:379-388]
- `INTERSECT` treats nulls as equal and hashes each side once. [VERIFY: src/verify.ts:395]
- A failed second way keeps the first way's numbers and statement. [VERIFY: src/verify.ts:407-411]

### 4.4 missing_key

No statement: the catalog already read the primary key. A view or materialized view cannot have one, so a
missing-key suspicion on it is measured and disproved. [VERIFY: src/verify.ts:418-434]

## 5. Worked examples from the fixture

The fixture's comment lists its deliberate problems. [VERIFY: test/fixtures/seed.sql:1-9] Each was claimed in a
`--claims` file and measured in this session; the run printed `suspicions: 4 confirmed, 0 rejected, 0 unverifiable,
0 empty` and exited 2.

| Claim | Numbers | Verdict |
|---|---|---|
| `dead_table: cars` | `count 0, exact 1` | confirmed |
| `inconsistent_values: orders.status` | `distinctValues 5, canonicalForms 3, collisions 2` | confirmed |
| `missing_key: audit_log` | `hasPrimaryKey 0` | confirmed |
| `duplicate_entity: products + products_legacy` | `total 80, matched 70, sharedColumns 5, overlap 0.875, totalReverse 70, matchedReverse 70, overlapReverse 1`, over `products` | confirmed |

The statements stored with them:

```sql
-- dead_table: cars (its estimate is at most sampleRows, so it is counted; empty, so the age comes back null)
SELECT count(*)::float8 AS count, ceil(EXTRACT(EPOCH FROM (now() - greatest(max("registered_at") FILTER (WHERE "registered_at" <= now())))) / 86400) AS age_days FROM "public"."cars"

-- inconsistent_values: orders.status
SELECT count(DISTINCT "status"::text) AS distinct_values, count(DISTINCT lower(btrim("status"::text))) AS canonical_forms FROM (SELECT * FROM "public"."orders" LIMIT 50000) s

-- missing_key: audit_log
-- from the schema: pg_constraint with contype = 'p' on audit_log
```

The duplicate pair shows why both ways are measured: 87.5% of `products` is in `products_legacy`, and all of
`products_legacy` is in `products`. Either way alone passes 0.7 here; when the first table named holds all of a much
smaller second one, only the reverse way passes. [VERIFY: src/verify.ts:407-409]

## 6. How a suspicion is written

`problemLines()` gives one line per suspicion that names the table. [VERIFY: src/write.ts:110-125]

| Verdict | Line | Tag |
|---|---|---|
| confirmed | `- **kind subject**: numbers (over).hint detail (inferred)`, where the subject is the other tables named and the column | [VERIFY: src/write.ts:117-123] |
| rejected | left out | [VERIFY: src/write.ts:116] |
| anything else | `- kind subject (inferred, not measured: reason): detail` | [VERIFY: src/write.ts:119] |

`(over)` appears only when the measurement names a table: `(measured over T)`, or, when the other way was measured too,
which numbers belong to which table. [VERIFY: src/write.ts:131-136] The hints say what the numbers alone would overstate:
compare with `lower(btrim(column))` for inconsistent values, and for a table confirmed dead by its age with rows in it,
that it is unchanged, as a reference table is too, not unused. [VERIFY: src/write.ts:138-145]

The fixture run wrote these lines, one per file:

```
cars.md             - **dead_table**: exact 1, count 0. empty beside a populated vehicles (inferred)
orders.md           - **inconsistent_values status**: distinctValues 5, canonicalForms 3, collisions 2. Compare with lower(btrim(status)). case differs (inferred)
audit_log.md        - **missing_key**: hasPrimaryKey 0. no primary key (inferred)
products.md         - **duplicate_entity products_legacy**: total 80, matched 70, sharedColumns 5, overlap 0.875, totalReverse 70, matchedReverse 70, overlapReverse 1 (total, matched and overlap over products; the Reverse ones over products_legacy). same rows (inferred)
```

The words after the numbers ("empty beside a populated vehicles", "case differs") are the claim's `detail`, which this
run took from the hand-written claims file; in a full run the model writes them.

## 7. Performance

| Kind | Reads | Tag |
|---|---|---|
| dead_table | the whole table for the age, not the sample; a count only when the table is small | [VERIFY: src/verify.ts:306-310] |
| inconsistent_values | the sample (`SYSTEM`) | [VERIFY: src/verify.ts:359] |
| duplicate_entity | a sample of each side, and all of the other side, hashed once | [VERIFY: src/verify.ts:395-401] |
| missing_key | nothing | [VERIFY: src/verify.ts:422-431] |

Measured in this session (`FINDINGS.md`, P1): on a 2,000,000-row table with an index on its timestamp column, the age
statement in the form dbtruth sends ran a parallel sequential scan of every row (72 to 123 ms over three runs). The
same number taken as `(SELECT max(c) FROM t WHERE c <= now())` used the index backwards and ran in 0.045 to 0.604 ms. The `FILTER` form keeps
Postgres from using an index for `max()`, so on a large table the statement grows with the table until it meets the
statement timeout, and the claim is then unverifiable.

## 8. Design rationale

| Decision | Why | Tag |
|---|---|---|
| A suspicion confirms its numbers, not its words | the model's detail is a guess, and is labelled "(inferred)" in every line | [VERIFY: src/write.ts:120-123] [VERIFY: src/prompts/write.md:86-88] |
| Two views are compared by definition | two views are one relation when they are one query, whatever rows either holds, and the catalog answers even for a materialized view that cannot be read | [VERIFY: src/verify.ts:379-382] [VERIFY: src/verdict.ts:36-37] |
| Future dates do not count toward the age | an expiry column would otherwise keep any table alive | [VERIFY: src/verify.ts:292] |
| `inconsistent_values` only on categorical columns | over many distinct values, two forms that collide are not a finding | [VERIFY: src/verify.ts:366] |
| "Dead by age" is not "unused" | a list of countries is unchanged for years and still read | [VERIFY: src/prompts/contextualize.md:74-77] [VERIFY: src/write.ts:141-143] |

## 9. Findings that touch this algorithm

| Finding | Summary |
|---|---|
| F4 | a role that owns a table through membership in its owner role has the table's suspicions skipped as "filtered by row level security", though it reads every row |
| P1 | the dead-table age reads the whole table even where an index could answer it |

---

### Verification checklist

- [x] Every formula is tagged at the statement that computes it and the rule that decides it.
- [x] The worked examples are from a run in this session, on the fixture whose comment names these problems.
- [x] The plan comparison in section 7 was run with `EXPLAIN (ANALYZE)` in this session.

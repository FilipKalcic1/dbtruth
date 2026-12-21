# ALGORITHM 02 · Sampling and profiling: from the catalog to an Extract

> Every claim carries a `[VERIFY: path:line]` tag, relative to the repository root. A range `a-b` cites lines a to b.

## Table of contents

1. [Purpose](#1-purpose)
2. [Overview](#2-overview)
3. [The formulas](#3-the-formulas)
4. [Step by step](#4-step-by-step)
5. [Implementation details](#5-implementation-details)
6. [A generated statement](#6-a-generated-statement)
7. [Performance](#7-performance)
8. [Design rationale](#8-design-rationale)
9. [Findings that touch this algorithm](#9-findings-that-touch-this-algorithm)

---

## 1. Purpose

Describe every relation well enough for a model to reason about it, within a time budget, without letting a value
that identifies a person leave the database. Statistics are computed inside the database over a bounded sample, so the
sample itself never leaves it; values are shown only for columns that look like enumerations.
[VERIFY: src/extract.ts:3-13]

## 2. Overview

```
readCatalog (3 statements, outside the budget)
   listRelations ─ listColumns ─ listKeys ─▶ partitions folded into their parents ─▶ Catalog
                                                                                      │
extract (inside its share of the budget)                                              ▼
   for each relation, most joined first, until extractBudgetShare of the budget is spent:
      estimateRows ── catalog │ leaf partitions │ pilot sample │ unknown (-1)
      profile
         statistics ── one aggregate over sampleSource(...): n, non-null, distinct, longest, years
         sizeAfterScan ── keep the estimate, or replace it by what a plain read counted
         visibility ── hidden? categorical? declared non-text key? --reveal?
         valuesAndRows ── only with --with-samples: value lists and up to 15 rows, "[hidden]" cells
   tables back in catalog order; the rest listed in `skipped`
                                                                                      │
fitToContext (only when a model is sent the extract)                                  ▼
   drop sample rows ─▶ drop value lists ─▶ drop whole tables, least joined first ─▶ Extract
```

- The three catalog reads are outside the budget, so even a tiny budget yields a complete schema.
  [VERIFY: src/extract.ts:25-28] [VERIFY: src/extract.ts:65-71]
- Most joined first, then catalog order. [VERIFY: src/extract.ts:105] [VERIFY: src/extract.ts:133-149]
- Back in catalog order at the end. [VERIFY: src/extract.ts:118-126]

## 3. The formulas

| Quantity | Formula | Tag |
|---|---|---|
| Sample percentage | `percent = round₄(sampleRows / rowEstimate × 100)` (four significant digits) | [VERIFY: src/safety.ts:582] |
| Rows a sample may return | `LIMIT sampleRows × sampleOversample` (150,000 by default) | [VERIFY: src/safety.ts:585] |
| Pilot percentage | `min(100, 100 × pilotPages / pages)` | [VERIFY: src/extract.ts:299] |
| Rows from a pilot | `round(n × 100 / percent)` | [VERIFY: src/extract.ts:300-302] |
| Partitioned table, some leaves unsized | `known rows + (all pages − known pages) × known rows / known pages` | [VERIFY: src/extract.ts:294] |
| Null rate | `1 − nonNull / n` (0 on an empty sample) | [VERIFY: src/extract.ts:533] |
| Categorical | `1 ≤ distinct ≤ categoricalMaxDistinct` ∧ `maxLength ≤ categoricalMaxValueLength` ∧ `distinct < nonNull` ∧ `nonNull ≥ distinct × categoricalMinRowsPerValue` | [VERIFY: src/extract.ts:487-495] |
| Schema size in tokens | `ceil(len(JSON(schemaOnly(tables))) / charsPerToken)` | [VERIFY: src/extract.ts:127] |

With the defaults, a column is categorical when it has 1 to 50 distinct values on the sample, none longer than 30
characters, at least one value repeats, and there are at least two sampled rows per distinct value.
[VERIFY: src/config.ts:70-83]

## 4. Step by step

### 4.1 Reading the catalog

**Relations.** One statement lists tables, partitioned tables, views and materialized views outside the system and
temporary schemas, with their size, comment, view definition, whether row level security filters them, and, for a
partitioned table, the size of every leaf. [VERIFY: src/extract.ts:214-247] [VERIFY: src/safety.ts:531-533]

- Pages are `relpages`, from the same `ANALYZE` as the row estimate; only when there is no estimate is the file's size
  read, since `pg_relation_size` waits on a lock another session holds. [VERIFY: src/extract.ts:215-217] [VERIFY: src/extract.ts:226-227]
- A tree that contains a foreign table gets no leaf list, since `TABLESAMPLE` reads a foreign partition whole.
  [VERIFY: src/extract.ts:218-220] [VERIFY: src/extract.ts:230-231]
- A plain view has no rows of its own: its estimate is -1 and the sample decides. [VERIFY: src/extract.ts:263-264]

**Columns.** Name, formatted type, nullability, comment, and whether the column's collation is nondeterministic.
[VERIFY: src/extract.ts:350-375]

**Keys.** Primary and foreign key constraints, ordered by constraint name so that a key dropped and added again does
not change the fingerprint. One foreign key entry per constraint, its columns together. [VERIFY: src/extract.ts:383-423]
`FINDINGS.md` F1 shows that this loop also keeps the constraints Postgres clones for each partition of a referenced
partitioned table. [VERIFY: src/extract.ts:412]

### 4.2 Estimating the rows

The first rule that applies wins: [VERIFY: src/extract.ts:271-305]

```
1. table or materialized view with a known estimate ─────────────────────────▶ the catalog's
2. partitioned table, every leaf sized ──────────────────────────────────────▶ sum of the leaves
3. partitioned table, some leaves sized ─────────────────────────────────────▶ scaled by rows per page
4. unknown estimate, pages on disk ──────────────────────────────────────────▶ pilot: count(*) over TABLESAMPLE SYSTEM
5. no pages, or the pilot failed ────────────────────────────────────────────▶ -1 (unknown)
```

"Unknown" means `reltuples < 0` (Postgres 14+ before the first `ANALYZE`), or 0 while the file has pages (Postgres 12
and 13, or a table analyzed while empty and loaded since). [VERIFY: src/extract.ts:307-313]

### 4.3 Choosing the sample source

`sampleSource` returns a parenthesized source of rows; every statement over a relation's rows is built over it.
[VERIFY: src/safety.ts:556-594]

```
rowEstimate ≤ sampleRows (or random = false):
    (SELECT * FROM "s"."t" LIMIT 50000)
otherwise, not partitioned (or more than sampleMaxLeafBranches leaves):
    (SELECT * FROM "s"."t" TABLESAMPLE SYSTEM|BERNOULLI (p) REPEATABLE (seed) LIMIT 150000)
otherwise, partitioned:
    (SELECT * FROM (SELECT * FROM "s"."small_leaf"                       ── leaves ≤ 32 pages, whole
                    UNION ALL SELECT * FROM "s"."big_leaf" TABLESAMPLE …) s LIMIT 150000)
```

- The plain form, and the sampled one. [VERIFY: src/safety.ts:581-587]
- Whole small leaves first, then the sampled ones, so a cut takes from the sampled share. [VERIFY: src/safety.ts:589-593]
- If the sampled form is rejected (a relation that does not support `TABLESAMPLE`), the plain form is tried once.
  Timeouts and the budget are not retried. [VERIFY: src/safety.ts:596-619]
- `REPEATABLE (seed)` makes two statements over one table read the same pages, so the statistics and the value lists
  agree. [VERIFY: src/config.ts:145-147]

### 4.4 Statistics in one statement

For every column, `count(col)`, `count(DISTINCT col::text COLLATE "C")`, and `max(length(col::text))`; for a date or
timestamp column not named by `--hide`, also the years of its oldest and newest value. [VERIFY: src/extract.ts:577-587]

- `COLLATE "C"` sorts by bytes, a third faster on a large table, with the same count under any deterministic
  collation; a column with a nondeterministic collation keeps its own. [VERIFY: src/extract.ts:572-576] [VERIFY: src/extract.ts:580]
- The statistics use `SYSTEM` (whole pages); a random sample that came back empty on a stale estimate is taken again
  in the plain form. [VERIFY: src/extract.ts:588-594]
- A column named by `--hide` is not even read for its oldest and newest values. [VERIFY: src/extract.ts:583-584]

### 4.5 The size after the scan

A random sample keeps the estimate. A plain read that came back short counted the whole relation, so the count
replaces the estimate; one that filled up proves at least `sampleRows` rows. [VERIFY: src/extract.ts:598-610]

### 4.6 Visibility

```
visible(c) = not c.hidden
             and ( isCategorical(stats(c))
                   or (c is a declared primary/foreign key column and typeFamily(c.type) ≠ "text")
                   or c is named by --reveal )
```
[VERIFY: src/extract.ts:529] [VERIFY: src/extract.ts:546-550]

`c.hidden` marks a column named by `--hide`. [VERIFY: src/extract.ts:506-507] A column can also be not visible without
it, when the rule withholds its values: its cells then read `"[hidden]"` too.

`typeFamily` reads the declared type name: `text`, `character varying`, `character`, `varchar`, `char`, `citext`,
`name`, `json`, `jsonb`, `xml` and `bytea` are "text"; dates and timestamps are "time"; anything else, arrays included,
is "other". [VERIFY: src/safety.ts:475-488] A date or timestamp column the rule withholds, but not named by `--hide`,
still tells the model the years of its oldest and newest value. [VERIFY: src/extract.ts:530-533]

### 4.7 Values and rows

Only with `--with-samples`, one statement over the same sample, materialized once:
[VERIFY: src/extract.ts:612-633]

```sql
WITH s AS MATERIALIZED (SELECT * FROM <source> src)
SELECT (SELECT array_agg(DISTINCT "status"::text) FROM s) AS v0,                  -- each categorical column
       (SELECT json_agg(r) FROM (SELECT "id", "status" FROM s LIMIT 15) r) AS shown -- visible columns only
```

A hidden column is not selected at all, and its cells read `"[hidden]"`. [VERIFY: src/extract.ts:621-622] [VERIFY: src/extract.ts:632]
A key or revealed column is shown in the rows, but its values are listed only when they repeat as the rule asks.
[VERIFY: src/extract.ts:613-615] [VERIFY: src/extract.ts:619]

### 4.8 Fitting the model's input

When the extract is over `modelMaxInputTokens`, it is reduced in three stages, and the run says which:
[VERIFY: src/extract.ts:151-189]

1. sample rows dropped; [VERIFY: src/extract.ts:161-162]
2. value lists dropped; [VERIFY: src/extract.ts:164-165]
3. whole tables dropped into `skipped`, least joined first, until it fits or one table is left.
   [VERIFY: src/extract.ts:177-183]

## 5. Implementation details

- **`--hide` and `--reveal` entries** match `table.column` or `schema.table.column`; each entry that matches is
  recorded, so an entry that names nothing is reported (a `--hide` miss with a loud warning). [VERIFY: src/extract.ts:552-565] [VERIFY: src/cli.ts:100-101] [VERIFY: src/cli.ts:162-165]
- **Unreadable relation.** When the statistics fail (no privilege, for one), the schema stays, only declared keys are
  shown, nothing is sampled, and `unmeasured` says why. [VERIFY: src/extract.ts:515-521]
- **Never-refreshed materialized view.** Schema only, `rowEstimate` 0, and the reason. [VERIFY: src/extract.ts:512-513]
- **Integer keys for weighing joins** are listed from the catalog, sized as extract sizes them, so a run and a check
  size them alike. [VERIFY: src/extract.ts:323-338]

## 6. A generated statement

The statistics statement for the scratch table `payments(id int, account_id int, amount int)` (5,000 rows, at or
under `sampleRows`, so the plain form), as `statistics()` builds it, on one line (line breaks added):

```sql
SELECT count(*) AS n,
       count("id") AS nn0, count(DISTINCT "id"::text COLLATE "C") AS d0, max(length("id"::text)) AS l0,
       count("account_id") AS nn1, count(DISTINCT "account_id"::text COLLATE "C") AS d1, max(length("account_id"::text)) AS l1,
       count("amount") AS nn2, count(DISTINCT "amount"::text COLLATE "C") AS d2, max(length("amount"::text)) AS l2
  FROM (SELECT * FROM "public"."payments" LIMIT 50000) s
```
Derived from [VERIFY: src/extract.ts:578-587] and [VERIFY: src/safety.ts:581].

## 7. Performance

| Choice | Cost it avoids | Tag |
|---|---|---|
| Statistics computed in the database | shipping up to 50,000 rows per table to the client | [VERIFY: src/extract.ts:3-6] |
| `SYSTEM` for statistics | `BERNOULLI` reads every page, as a full scan does | [VERIFY: src/safety.ts:546-551] [VERIFY: src/extract.ts:588-590] |
| Small leaves read whole | a leaf of 32 pages is 256 kB, read once to end the page lottery | [VERIFY: src/config.ts:149-154] |
| At most 200 leaf branches | a statement that costs more to plan than to run | [VERIFY: src/config.ts:156-159] |
| `fitToContext` sizes each table once | re-serializing for each table dropped took 21.9 s on 3,001 relations | [VERIFY: src/extract.ts:167-176] |
| `COLLATE "C"` | locale-aware sorting, a third slower | [VERIFY: src/extract.ts:572-574] |

## 8. Design rationale

- **One visibility rule for every type.** A column's values are shown because of its counts, not its name or type;
  a small table's per-row identifiers stay hidden because their values do not repeat. [VERIFY: src/extract.ts:8-13]
- **Why oversample and cut at all.** `TABLESAMPLE SYSTEM` returns whole pages in file order, so a `LIMIT` that cuts a
  sample keeps its oldest pages; the sample is sized from the estimate and cut only when the estimate was low by more
  than `sampleOversample`. [VERIFY: src/config.ts:139-143]
- **Why the leaves of a partitioned table are sampled one by one.** One percentage pushed down from the parent turns
  each small leaf into all-or-nothing under `SYSTEM`; an anomaly that lives in one leaf would be lost on a lottery the
  fixed seed reproduces on every run. [VERIFY: src/safety.ts:563-572]
- **Why joins sample with `BERNOULLI`.** Orphans that sit together on disk, such as one bad import's, would otherwise
  all be in a sample or none would, and the hit rate would swing with the seed. [VERIFY: src/config.ts:161-165]

## 9. Findings that touch this algorithm

| Finding | Where | Summary |
|---|---|---|
| F1 | `extract.ts:412` | foreign keys to a partitioned table are listed once per partition as well |
| F3 | `safety.ts:481-488`, `extract.ts:549` | a key whose type is a domain over text, or `inet`, is shown with `--with-samples` whatever its cardinality |
| F5 | `extract.ts:519` | an `unmeasured` reason can be a server message that quotes a value |
| O1 | `prompts/contextualize.md:18-19` | prompt A says declared keys are always shown; text keys are not |

Details and reproductions are in `FINDINGS.md`.

---

### Verification checklist

- [x] Every formula in section 3 is tagged at the line that computes it.
- [x] The source forms in 4.3 were read from `sampleSource`, branch by branch.
- [x] The statement in section 6 follows `statistics()` and `sampleSource()` exactly for a three-column table.
- [x] The visibility rule in 4.6 matches `profile()` and `shownWhateverTheValues()`.

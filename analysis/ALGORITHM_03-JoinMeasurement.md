# ALGORITHM 03 · Join measurement: hit rate, orphans, fan-out and weak evidence

> Every claim carries a `[VERIFY: path:line]` tag, relative to the repository root. A range `a-b` cites lines a to b.
> The worked example was run in this session on the project's own fixture database (Postgres 16).

## Table of contents

1. [Purpose](#1-purpose)
2. [Overview](#2-overview)
3. [The numbers, defined](#3-the-numbers-defined)
4. [Step by step](#4-step-by-step)
5. [Worked example: the fixture's broken join](#5-worked-example-the-fixtures-broken-join)
6. [How a verdict is written](#6-how-a-verdict-is-written)
7. [Performance](#7-performance)
8. [Design rationale](#8-design-rationale)
9. [Findings that touch this algorithm](#9-findings-that-touch-this-algorithm)

---

## 1. Purpose

A relationship claim says that every non-null value of `from.column` names a row of `to.column`. dbtruth tests that
on the rows: it samples the source, looks every sampled value up in the whole target, and reports the share that
matched. Nothing about the claim is believed until that number exists. [VERIFY: src/verify.ts:1-8] [VERIFY: src/verify.ts:97-102]

## 2. Overview

```
verify(claims)
 ├─ relationships, highest confidence first ─────────────────────────────────────────────────┐
 │    measureRelationship(r)                                                                  │
 │      ├─ look up both tables and every column in the extract ── unknown? skip (unverifiable)│
 │      ├─ sides of different arity ─────────────────────────── skip                          │
 │      ├─ `when` column unknown, or not categorical ─────────── skip                          │
 │      ├─ RLS-filtered, never refreshed, or no rows ─────────── skip (empty or unverifiable)  │
 │      ├─ hit-rate statement over sampleSource(from, BERNOULLI) ── 42804/42883/42846? retry as ::text
 │      └─ target columns not its whole primary key? ── fan-out statement                     │
 ├─ suspicions (ALGORITHM_04)                                                                 │
 └─ for each join confirmed on inference from one integer column, not declared:  ◀───────────┘
        weigh(r) against the dense integer keys of the database (fetched once, lazily)
decide(): hit ≥ 0.95 confirmed · hit ≥ 0.5 broken · else rejected
```

- Strongest first, so the budget's end leaves the weakest unmeasured. [VERIFY: src/verify.ts:49-50]
- Every column is looked up before any is written into SQL. [VERIFY: src/verify.ts:75-84]
- The condition guard. [VERIFY: src/verify.ts:85-95]
- Weighing comes after every claim, so it never costs a claim its own measurement. [VERIFY: src/verify.ts:13-16] [VERIFY: src/verify.ts:57-63]
- The bands. [VERIFY: src/verdict.ts:17-23] [VERIFY: src/config.ts:85-88]

## 3. The numbers, defined

Let S be the sampled rows of the source (all of them when the source has at most `sampleRows` rows), k(s) the key
tuple of row s, and T the set of key tuples the whole target holds.

| Number | Definition | Tag |
|---|---|---|
| `total` | rows of S with every key column non-null | [VERIFY: src/verify.ts:112-115] |
| `nulls` | rows of S with a null in any key column (MATCH SIMPLE: such a key is not an orphan) | [VERIFY: src/verify.ts:104-107] |
| `orphans` | rows of S, no key column null, with k(s) ∉ T | [VERIFY: src/verify.ts:128] |
| `hits` | `total − orphans` | [VERIFY: src/verify.ts:136] |
| `hit` | `hits / total` | [VERIFY: src/verify.ts:155] |
| `exact` | 1 when S is every row of the source (estimate ≤ `sampleRows`), else 0 | [VERIFY: src/verify.ts:141-144] |
| `orphansAbove`, `orphansBelow` | orphans past the target key's highest or lowest value; only when the target column leads its primary key and both sides are integers | [VERIFY: src/verify.ts:116-125] |
| `maxRowsPerKey` | the most target rows any sampled key matches | [VERIFY: src/verify.ts:187] [VERIFY: src/verify.ts:195-197] |
| `fanOut` | target rows an inner join returns per matched source row, to 4 significant digits | [VERIFY: src/verify.ts:166-170] [VERIFY: src/verify.ts:199] |
| `candidates` | dense integer keys compared with, besides the target and the column's own key | [VERIFY: src/verify.ts:237-243] [VERIFY: src/verify.ts:249] |
| `alsoFits` | of those, how many have a range that holds the sampled column's lowest and highest value | [VERIFY: src/verify.ts:254-256] |

A key is **dense** when its rows fill at least `denseKeyShare` (0.9) of its range:
`rowEstimate ≥ 0.9 × (max − min + 1)`. [VERIFY: src/verify.ts:221-235] [VERIFY: src/config.ts:90-93]

Fan-out in symbols, over the distinct sampled keys k with lc(k) source rows and rc(k) target rows:

```
matched_left = Σ lc(k) over keys with rc(k) > 0
output_rows  = Σ lc(k) · rc(k)
fanOut       = output_rows / matched_left          (1 keeps the row count; 1.1 adds a tenth)
```
[VERIFY: src/verify.ts:186-189]

**How much sampling moves the hit rate** (this analysis, not the code): under `BERNOULLI` each row is kept
independently, so for a source large enough to be sampled, `hit` estimates the true share p with standard error about
√(p(1−p)/n). At the default sample of 50,000 rows and p = 0.95, that is about 0.001, small beside the gap between the
bands; a hit rate within a few thousandths of 0.95 or 0.5 can still land on either side from one seed to another.
The sample size and the bands: [VERIFY: src/config.ts:46] [VERIFY: src/config.ts:88].

## 4. Step by step

### 4.1 The hit-rate statement

One statement over the sample, which is materialized once and read twice:

```sql
WITH f AS MATERIALIZED (SELECT s."<from col>" AS v FROM <sampled source> s)
SELECT count(f.v) AS total, count(*) - count(f.v) AS nulls,
       (SELECT count(*) FROM f o WHERE o.v IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM "<schema>"."<target>" t WHERE t."<to col>" = o.v)) AS orphans
       [, count(*) FILTER (WHERE f.v > (SELECT max(t."<to col>") FROM <target> t)) AS orphans_above,
          count(*) FILTER (WHERE f.v < (SELECT min(t."<to col>") FROM <target> t)) AS orphans_below]
  FROM f
```
[VERIFY: src/verify.ts:126-129]

- The `NOT EXISTS` in a `WHERE` lets the planner use an anti join: one hash of the target or one index probe per
  value, never a scan of the target per row. [VERIFY: src/verify.ts:98-100]
- The sample is drawn with `joinSampleMethod`, `BERNOULLI` by default, so orphans that sit together on disk are not
  all in or all out. [VERIFY: src/verify.ts:100-102] [VERIFY: src/verify.ts:130]
- For a composite key the counts use `FILTER` over all key columns, and the `NOT EXISTS` matches the whole tuple.
  [VERIFY: src/verify.ts:108-115] [VERIFY: src/verify.ts:128]

### 4.2 A datatype mismatch

When the native comparison fails with 42804, 42883 or 42846 (for example, `integer = text`), both sides are compared
as text, once. The cast found is passed on to the fan-out statement. [VERIFY: src/safety.ts:80-81] [VERIFY: src/verify.ts:438-459] [VERIFY: src/verify.ts:150]

### 4.3 One branch of a polymorphic column

With `when: { column, equals }`, the sampled rows are narrowed to those whose column reads as the value, as text; the
value travels as `$1`, never in the SQL, and a comment line `-- $1 = '…'` at the end lets a person rerun it.
[VERIFY: src/verify.ts:493-501] The condition is measured only on a categorical column: a count under a guessed value
of a hidden column would tell whether that value exists. [VERIFY: src/verify.ts:90-95]

### 4.4 Fan-out

A hit rate says whether every value finds a match, never how many. Where the target columns are not its whole primary
key, a second statement counts the target rows per distinct sampled key, with one lookup per key:
[VERIFY: src/verify.ts:146-150] [VERIFY: src/verify.ts:165-201]

```sql
SELECT sum(l.lc) FILTER (WHERE r.rc > 0) AS matched_left, sum(l.lc * r.rc) AS output_rows, max(r.rc) AS max_rows_per_key
  FROM (SELECT "<from col>" AS k0, count(*) AS lc FROM <sampled source> f WHERE "<from col>" IS NOT NULL GROUP BY 1) l
  CROSS JOIN LATERAL (SELECT count(*) AS rc FROM <target> t WHERE t."<to col>" = l.k0) r
```

### 4.5 Weak evidence

A small integer, such as a quantity, matches any dense integer key whose range covers it, so a join confirmed on
inference from an integer column is weighed: [VERIFY: src/verify.ts:10-16]

```
worth weighing ⇔ measured, hit ≥ join.confirmed, basis "inferred", one integer column, and not a declared key
dense keys     ⇔ the first weakEvidenceMaxCandidates single-integer-column keys with rows, filling ≥ 90% of their range
others         = dense keys − the target − the from-column's own key
alsoFits       = |{ k ∈ others : min_k ≤ min(sampled column) and max_k ≥ max(sampled column) }|
```
[VERIFY: src/verify.ts:205-219] [VERIFY: src/extract.ts:323-338] [VERIFY: src/verify.ts:244-263]

A join with `alsoFits > 0` keeps the status confirmed, but it is written as "confirmed on weak evidence", counted
apart in the summary, and prompt B is told not to state it as fact. [VERIFY: src/write.ts:166-170] [VERIFY: src/cli.ts:445-447] [VERIFY: src/prompts/write.md:58-62]

## 5. Worked example: the fixture's broken join

The fixture declares no foreign key from `orders.customer_id`, and 3 of every 25 orders point at a customer that does
not exist. [VERIFY: test/fixtures/seed.sql:3] [VERIFY: test/fixtures/seed.sql:35] Measured in this session with
`--claims` and the claim `orders.customer_id -> customers.id` (basis inferred):

```
numbers: total 500, hits 440, orphans 60, hit 0.88, nulls 0, exact 1, orphansAbove 60, orphansBelow 0
verdict: broken            (0.5 ≤ 0.88 < 0.95)
exit code: 2
```

The statement stored with it, as the run wrote it:

```sql
WITH f AS MATERIALIZED (SELECT s."customer_id" AS v FROM (SELECT * FROM "public"."orders" LIMIT 50000) s)
SELECT count(f.v) AS total, count(*) - count(f.v) AS nulls,
       (SELECT count(*) FROM f o WHERE o.v IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "public"."customers" t WHERE t."id" = o.v)) AS orphans, count(*) FILTER (WHERE f.v > (SELECT max(t."id") FROM "public"."customers" t)) AS orphans_above, count(*) FILTER (WHERE f.v < (SELECT min(t."id") FROM "public"."customers" t)) AS orphans_below
  FROM f
```

`orders` has 500 rows, at most `sampleRows`, so the source is the plain `LIMIT` form and `exact` is 1: every row was
tested. `customers.id` is an integer primary key, so the orphans' place was counted too; no fan-out statement was
sent, since `id` is the whole primary key.

## 6. How a verdict is written

`joinLine()` renders one sentence per join, for the per-table files and for `measure_join`. [VERIFY: src/write.ts:147-177]
The line the fixture run wrote in `context/tables/orders.md`:

```
- **BROKEN** orders.customer_id -> customers.id: 88.0% match (440 of 500 sampled), 60 orphans, all above the highest
  customers.id (inferred). An inner join drops the orphans: use LEFT JOIN, or filter them on purpose.
```

| Verdict | Sentence | Tag |
|---|---|---|
| confirmed | `…: confirmed, 99.0% of N sampled rows match` | [VERIFY: src/write.ts:171] |
| confirmed, `alsoFits > 0` | `…: confirmed on weak evidence, … would also match K other keys` | [VERIFY: src/write.ts:168-170] |
| broken | `**BROKEN** …: X% match (h of t sampled), o orphans, <where>` + LEFT JOIN advice | [VERIFY: src/write.ts:173] |
| rejected | left out of the table files; `measure_join` says "these columns do not relate" | [VERIFY: src/write.ts:106] [VERIFY: src/write.ts:174] |
| any, with nulls | "N sampled rows (x%) have no <col>; an inner join drops them too" | [VERIFY: src/write.ts:161-163] |
| any, fanning out | "**Fans out Nx** … any sum, count or average taken through it double-counts" | [VERIFY: src/write.ts:179-191] |

Where the orphans fall is stated as a place, never a cause. [VERIFY: src/write.ts:193-203]

## 7. Performance

| Cost | Bound | Tag |
|---|---|---|
| Hit rate | one statement; anti join on the target | [VERIFY: src/verify.ts:97-100] |
| Fan-out | skipped when the target columns are its whole primary key; otherwise one lookup per distinct key | [VERIFY: src/verify.ts:146-150] [VERIFY: src/verify.ts:159-163] |
| Weighing | the dense keys are listed and probed once per run, only when a join needs weighing; two index lookups per key | [VERIFY: src/verify.ts:58-62] [VERIFY: src/config.ts:95-98] |
| `BERNOULLI` | reads every page of the source, as a full scan does | [VERIFY: src/config.ts:161-165] |

## 8. Design rationale

| Decision | Why | Tag |
|---|---|---|
| Sample only the source; look up in the whole target | an orphan is then a value no target row holds, never one that fell outside a sample of the target | [VERIFY: src/verify.ts:97-99] |
| Match a composite key as a whole | two single-column checks can each match every row while the pair is broken | [VERIFY: src/verify.ts:104-106] [VERIFY: src/schemas.ts:188-192] |
| Nulls apart from orphans | Postgres's MATCH SIMPLE accepts a key with a null; an inner join still drops those rows | [VERIFY: src/verify.ts:105-107] |
| Measure fan-out | a non-unique target matches every row and still multiplies it, with no orphan to show | [VERIFY: src/verify.ts:146-149] |
| Weigh integer joins | a confirmed match between small integers proves little | [VERIFY: src/verify.ts:10-13] |
| Verdict thresholds in config | changing what counts as broken is a config change, never a code change | [VERIFY: src/verdict.ts:3-4] |

## 9. Findings that touch this algorithm

**F2: the stored query of a conditional join that fans out is corrupted** (`FINDINGS.md`). With a `when` condition,
the note `-- $1 = '…'` is appended to the hit-rate statement (`query = statement + note`), and the fan-out statement
is then appended after the note. [VERIFY: src/verify.ts:131] [VERIFY: src/verify.ts:154] `weigh` assumes the note is
last and cuts its length off the end, which then cuts the fan-out statement instead. [VERIFY: src/verify.ts:260-262]
The numbers are right; the text the docs present as "the query to rerun it" cannot be rerun.

---

### Verification checklist

- [x] Each number in section 3 is tagged where it is computed.
- [x] The statement in 4.1 matches the template at `verify.ts:126-129` and the stored query in section 5.
- [x] Section 5 is output from a run in this session; its numbers match the fixture's own comment (440 of 500).
- [x] The standard-error remark in section 3 is marked as this analysis, not the code's.

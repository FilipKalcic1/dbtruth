# Key questions and answers

> Every claim carries a `[VERIFY: path:line]` tag, relative to the repository root. A range `a-b` cites lines a to b.
> Where an answer goes beyond what the code or the project's notes state, it says "(this analysis)".

## Table of contents

1. [Algorithm design](#1-algorithm-design)
   - Q1.1 Why measure every claim instead of trusting the model or the schema?
   - Q1.2 Why sample the source but read the whole target?
   - Q1.3 Why `TABLESAMPLE … REPEATABLE` and not `LIMIT` or `ORDER BY random()`?
   - Q1.4 Why can a 100% join still be weak evidence?
2. [Implementation](#2-implementation)
   - Q2.1 How does dbtruth make sure it never writes?
   - Q2.2 How do names from a model, a file or an agent become SQL safely?
   - Q2.3 How are column values kept from the model?
   - Q2.4 How is the output reproducible byte for byte?
3. [Performance](#3-performance)
   - Q3.1 What bounds the cost of a run on a large database?
   - Q3.2 Why one connection and one statement at a time?
4. [Robustness](#4-robustness)
   - Q4.1 What happens when a statement fails or times out?
   - Q4.2 What happens when the model's reply is malformed?
   - Q4.3 What happens under row level security?
5. [Configuration](#5-configuration)
   - Q5.1 Which settings matter, and what breaks when they are wrong?
   - Q5.2 How should a team set dbtruth up?
   - Q5.3 Pitfalls

---

## 1. Algorithm design

### Q1.1 Why measure every claim instead of trusting the model or the schema?

**Background.** An agent writing SQL needs to know which joins hold. A model reading names can guess them; a schema can
declare them; neither says whether the data agrees.

**Answer.** Every claim, the model's or the schema's, becomes a statement, numbers and a verdict, and only the numbers
decide. [VERIFY: src/verdict.ts:9-49] Without a model, the claims are the declared foreign keys, measured the same way.
[VERIFY: src/contextualize.ts:11-35] The project makes this a rule: every verdict carries a query a human can rerun, and
its numbers. [VERIFY: BUILD_PLAN.md:150]

| Aspect | Measure (chosen) | Trust names or declarations |
|---|---|---|
| A join the model invents | rejected or unverifiable, with numbers | written as fact |
| A declared key the data breaks (`NOT VALID`, a partition, an import) | measured | assumed |
| An undeclared join that holds | confirmed, with its hit rate | missed, or guessed |
| Cost | one bounded statement per claim | none |

**Example.** The fixture's `orders.customer_id -> customers.id` has no foreign key. Three orders in every 25 point at
customer `9000 + i`, past the 250 customers, so 440 of 500 match, and the join is measured broken at 88.0% with all
60 orphans above the highest key. [VERIFY: test/fixtures/seed.sql:26] [VERIFY: test/fixtures/seed.sql:35-38]
(ALGORITHM_03, section 5.)

**When to consider the alternative.** For the verdict, never. The model's reading is still written, labelled
"(inferred)" beside the numbers on every line that shows it. [VERIFY: src/write.ts:160] [VERIFY: src/write.ts:120-123]

### Q1.2 Why sample the source but read the whole target?

**Answer.** An orphan is a source value with no match anywhere in the target. Sampling the target would turn real
matches into false orphans; sampling the source only narrows how many values are tested. The source sample is
materialized once and anti-joined (`NOT EXISTS`) against the whole target, which an index on the target key answers per
value. [VERIFY: src/verify.ts:126-129]

| Aspect | Sampled source, whole target (chosen) | Both sampled | Full join count |
|---|---|---|---|
| False orphans | none | many | none |
| Cost on a large source | bounded by the sample | bounded | the whole source |
| Fan-out | measured separately where the target key is not unique | – | implicit |

**When to consider the alternative.** A full read of a small source is already what happens: a source whose row
estimate is at or under `sampleRows` is read with a plain `LIMIT`, which takes all of it, and the measurement says
`exact: 1`. [VERIFY: src/safety.ts:581] [VERIFY: src/verify.ts:141-144]

### Q1.3 Why `TABLESAMPLE … REPEATABLE` and not `LIMIT` or `ORDER BY random()`?

**Answer.** `LIMIT` reads the first pages: on the plan's reproduction it covered only the first partition of a table
partitioned by year, and only ids 1 to 50,000 of a never-analyzed 300,000-row table. [VERIFY: BUILD_PLAN.md:70-81]
`ORDER BY random()` reads everything and gives a different sample each run. `TABLESAMPLE` with `REPEATABLE(seed)` reads a
share of the pages, the same share each run, so the snapshot keeps its bytes. [VERIFY: src/config.ts:145-147]
[VERIFY: src/safety.ts:556-594]

| Aspect | `TABLESAMPLE … REPEATABLE` (chosen) | `LIMIT n` | `ORDER BY random() LIMIT n` |
|---|---|---|---|
| Bias | pages spread over the file (SYSTEM), rows independent (BERNOULLI) | first pages only | none |
| Cost | the sampled pages (SYSTEM), every page (BERNOULLI) | n rows | the whole table plus a sort |
| Same rows each run | yes | yes | no |

Joins use BERNOULLI by default, because orphans that sit together on disk, such as one bad import's, would be all in or
all out of a page sample. [VERIFY: src/config.ts:161-165]

### Q1.4 Why can a 100% join still be weak evidence?

**Answer.** A column of small integers fits inside any dense integer key. On the fixture, `order_items.quantity` (1 to 5)
"joins" `products.id` at 100%, and five other keys would score the same. [VERIFY: BUILD_PLAN.md:82-85] So a join
confirmed on inference is weighed: its values' lowest and highest are compared with the range of every other dense
integer key, and `candidates` / `alsoFits` say how many would fit as well. [VERIFY: src/verify.ts:237-263]
The per-table line then leads with the weak evidence instead of calling the join a fact. [VERIFY: src/write.ts:166-169]
(ALGORITHM_03, section 6.)

**When to consider the alternative.** A declared foreign key is not weighed, since Postgres enforces it, and neither
is a stated join or one over several columns. [VERIFY: src/verify.ts:205-219]

---

## 2. Implementation

### Q2.1 How does dbtruth make sure it never writes?

**Answer.** By layers, each enough on its own for ordinary statements (ALGORITHM_01):

```
statement guard   only SELECT or WITH, and no ";" anywhere            [isReadStatement, run]
transaction       BEGIN READ ONLY; SET LOCAL statement_timeout; …; ROLLBACK, for every statement
proof at connect  transaction_read_only read, and a CREATE TABLE that must fail
module boundary   only safety.ts imports pg (R1), pinned by a structure test
```
[VERIFY: src/safety.ts:458-460] [VERIFY: src/safety.ts:282-316] [VERIFY: src/safety.ts:222]
[VERIFY: src/safety.ts:260-280] [VERIFY: src/safety.ts:359-384] [VERIFY: BUILD_PLAN.md:130-131]
[VERIFY: test/structure.test.ts:10-17]

Probes in this session confirmed it: a `DELETE` and `SELECT 1; COMMIT` were refused before reaching the server, and a
data-modifying CTE, `SELECT INTO` and `nextval` failed with SQLSTATE 25006. The limit is effects that leave through
another connection a function opens (`FINDINGS.md`, O6).

### Q2.2 How do names from a model, a file or an agent become SQL safely?

**Answer.** They never do directly (R8). A name is first looked up in the catalog that was just read; only the
catalog's own spelling is written into SQL, always through `q()` or `qualified()`; values are bind parameters.
[VERIFY: BUILD_PLAN.md:151-155] [VERIFY: src/safety.ts:497-510] [VERIFY: src/mcp.ts:218] SQL text a file holds, such as
the snapshot's stored queries, is never run. [VERIFY: src/check.ts:3-5] A snapshot whose claim names
`cars"; DROP TABLE orders; --` was looked up, not found, and ran nothing (ALGORITHM_05, section 9).

### Q2.3 How are column values kept from the model?

**Answer.** By default no row and no value is sent: schema and statistics only. [VERIFY: README.md:23-27] With
`--with-samples`, a column's values are shown only if it looks categorical on the sample, is a declared key that is not
text, or is named by `--reveal`; never if named by `--hide`. [VERIFY: src/extract.ts:483-495] [VERIFY: src/extract.ts:541-550]

| Rule | Default | Tag |
|---|---|---|
| categorical: distinct ≤ 50, longest ≤ 30 characters, at least 2 rows per value on average, some value repeats | yes | [VERIFY: src/config.ts:70-83] |
| a column named by `--hide` is never visible, and its oldest and newest values are not even read; a date column the rule withholds still gives the model the years of both | – | [VERIFY: src/extract.ts:583-584] [VERIFY: src/extract.ts:530-533] |
| `describe_table` copies fields one by one, never a spread | – | [VERIFY: src/mcp.ts:277-302] |

Two gaps were found: a key typed as a domain over text counts as not text (F3), and a failed statement's server message
can quote a value even in the default mode (F5).

### Q2.4 How is the output reproducible byte for byte?

**Answer.** The sample's seed is fixed, the snapshot's keys and lists are sorted in code-unit order, there is no
timestamp, a dead table's age is in whole days, and view definitions are printed as Postgres 16 prints them.
[VERIFY: src/config.ts:145-147] [VERIFY: src/snapshot.ts:1-8] [VERIFY: src/verify.ts:290-292] [VERIFY: src/snapshot.ts:133-142]
Two runs on the fixture eleven minutes apart wrote snapshots with the same sha256 (ALGORITHM_05, section 3).

---

## 3. Performance

### Q3.1 What bounds the cost of a run on a large database?

| Bound | Default | What it limits | Tag |
|---|---|---|---|
| `budgetSeconds` | 90 | sampling and verifying together; the catalog is outside it | [VERIFY: src/config.ts:52-54] |
| `extractBudgetShare` | 0.6 | the share sampling may use, so claims keep the rest | [VERIFY: src/config.ts:61-63] |
| `statementTimeoutSeconds` | 10 | any one statement | [VERIFY: src/config.ts:65-68] |
| `sampleRows` | 50,000 | rows per sample | [VERIFY: src/config.ts:44-46] |
| `modelMaxInputTokens` | 200,000 | what is sent: sample rows, then value lists, then whole tables are dropped to fit | [VERIFY: src/config.ts:120-123] |

A relation skipped over budget is listed as not examined; a claim not measured is `unverifiable`, never a verdict.
[VERIFY: src/snapshot.ts:36-39] [VERIFY: src/cli.ts:434-438] Within a statement, distinct values are counted by bytes
(`COLLATE "C"`), which the code's comment puts at a third faster on a large table, with the same count under a
deterministic collation; a column with a nondeterministic collation keeps its own, since there the collation decides
what one value is. [VERIFY: src/extract.ts:571-580] One statement does not respect these bounds as well as it could:
the dead-table age reads every row (`FINDINGS.md`, P1).

### Q3.2 Why one connection and one statement at a time?

**Answer.** A pool would cut latency on remote databases but would need the read-only proof per connection and a
different budget model: "One connection, one session, one proof." [VERIFY: NOTES.md:292-294] An `inTurn` queue
serializes statements, so a statement's transaction never interleaves with another's. [VERIFY: src/safety.ts:241-253]

---

## 4. Robustness

### Q4.1 What happens when a statement fails or times out?

**Answer.** The measurement is skipped with the reason, and the verdict is `unverifiable` (or `empty` when there was
nothing to measure), never confirmed or rejected. [VERIFY: src/verdict.ts:14] A type mismatch between the two sides of
a join is retried once, comparing as text. [VERIFY: src/verify.ts:438-459] A lost connection is not a measurement:
it is an error that stops the run, never reported as "nothing found", and every statement after it throws too.
[VERIFY: src/safety.ts:17-18] [VERIFY: src/safety.ts:292] [VERIFY: src/safety.ts:301-306]
In `check`, a claim either side of which
could not be measured is `not measured`, which fails no build. [VERIFY: src/check.ts:153-158]

### Q4.2 What happens when the model's reply is malformed?

**Answer.** The reply's outermost JSON object is validated against the schema; on failure the model is told the error
and asked once more; a second failure saves both replies and both errors to `context/.raw-<prompt>.json` and stops the
run. [VERIFY: src/model.ts:143-160] [VERIFY: src/model.ts:90-118] [VERIFY: src/cli.ts:81] A refusal or a reply cut off
at the token ceiling is an error with its own sentence, never a partial result. [VERIFY: src/model.ts:204-209]
A name in a valid reply that matches no relation is not an error: names are spelled as the catalog spells them where
they match, and a claim whose table is still unknown comes back not measured, `unknown table …`.
[VERIFY: src/schemas.ts:206-211] [VERIFY: src/verify.ts:73-74]

### Q4.3 What happens under row level security?

**Answer.** A relation the role's policies filter gives counts of what the role sees, not of the table, so every
measurement over it is `unverifiable` with the reason, `doctor` counts such relations, and the summary repeats the
count. [VERIFY: NOTES.md:4178-4188] [VERIFY: src/doctor.ts:135-144] The detection misses one bypass: membership in the
owning role (`FINDINGS.md`, F4).

---

## 5. Configuration

### Q5.1 Which settings matter, and what breaks when they are wrong?

Every number lives in `config.ts` with the failure on each side, and each can be set by a `DBTRUTH_*` variable or a
flag; a flag wins over the environment, which wins over the default, and a value outside its range stops the run.
[VERIFY: src/config.ts:181-206] [VERIFY: src/config.ts:214-239] [VERIFY: BUILD_PLAN.md:146-147]

| Setting | Default | Too low | Too high | Tag |
|---|---|---|---|---|
| `sampleRows` | 50,000 | a personal-data column can look categorical and be shown | slow on wide tables | [VERIFY: src/config.ts:44-46] |
| `categoricalMaxDistinct` | 50 | real enums are hidden | personal data passes as categorical | [VERIFY: src/config.ts:70-73] |
| `categoricalMaxValueLength` | 30 | long enum labels are hidden | a constant secret passes (an MD5 is 32 characters) | [VERIFY: src/config.ts:75-77] |
| `join.broken` (with `join.confirmed` at 0.95) | 0.5 | coincidental matches are reported | real problems vanish | [VERIFY: src/config.ts:85-88] |
| `staleAfterDays` | 90 | seasonal tables look dead | dead tables look alive | [VERIFY: src/config.ts:100-102] |
| `duplicateOverlap` | 0.7 | parent/child lookalikes are called duplicates | partial copies are missed | [VERIFY: src/config.ts:104-106] |
| `checkHitRateTolerance` | 0.01 | normal growth flags drift on every pull request | a slow decay goes unnoticed | [VERIFY: src/config.ts:108-110] |
| `budgetSeconds` | 90 | most tables skipped, most claims unverifiable | a big database keeps you waiting | [VERIFY: src/config.ts:52-54] |
| `statementTimeoutSeconds` | 10 | measurements on large tables time out | one bad query eats the budget | [VERIFY: src/config.ts:65-68] |
| `modelEffort`, when fixed | auto | weaker claims | slow small runs | [VERIFY: src/config.ts:125-128] |
| `effortBands` (low, medium) | 4,000 / 12,000 tokens | small schemas wait for nothing | a mid-sized schema gets shallow claims | [VERIFY: src/config.ts:130-133] |

`check` measures with the snapshot's settings, not this run's, so changing a default does not read as a change in the
data; the budget, timeout and tolerance are the run's own. [VERIFY: src/check.ts:5-7]

### Q5.2 How should a team set dbtruth up?

1. **A role that can only read**, as the README advises, beside the read-only transaction. [VERIFY: README.md:37-39]
2. **`npx dbtruth doctor` first**: without spending a token it checks Node, the settings, the URL, the connection
   (failing on plain text across a network), the Postgres version, the read-only proof, the relations the role cannot
   read, and the key. [VERIFY: src/doctor.ts:1-8] [VERIFY: src/doctor.ts:91-92]
3. **`--dry-run` before the first real run**, to read the first request exactly as it would be sent; the second is
   written from the model's reply, so it cannot be shown. [VERIFY: src/cli.ts:188-200]
4. **`--hide` personal columns** even without `--with-samples`, so no option added later can show them, and keep
   `--with-samples` off on production data until F3 and F5 are fixed (this analysis).
5. **Commit `context/` and run `check` in CI** on a copy of the data, and review changes to `context/snapshot.json` like
   code, since the pull request decides what is checked. [VERIFY: docs/check-and-ci.md:80-86]
   [VERIFY: docs/check-and-ci.md:133-137]
6. **Under row level security, run on a copy** as a role that bypasses the policies. [VERIFY: src/doctor.ts:139-143]

### Q5.3 Pitfalls

| Pitfall | What happens | Where |
|---|---|---|
| Rerunning without a key after a model run | README and ENTITIES are removed; the snapshot keeps only declared joins, so `check` stops guarding the rest | `FINDINGS.md` F7 |
| A foreign key to a partitioned table | one "not measured" join per partition | F1 |
| Keys typed as domains over text | shown with `--with-samples` | F3 |
| Tables owned by a group role, under RLS | measurements skipped as filtered | F4 |
| Dead-table claims on very large tables | the age scan reaches the timeout: `unverifiable` | P1 |
| A role whose `search_path` differs | other type spellings, another fingerprint for the same schema | [VERIFY: NOTES.md:1455-1460] |
| `check` on small tables | below 100 sampled rows, one row moves the hit rate past the 0.01 tolerance (this analysis) | ALGORITHM_05, section 13 |

---

### Verification checklist

- [x] Each answer cites the code that implements it, or the project's notes where the reason is recorded.
- [x] Numbers quoted from runs (88.0%, the snapshot hashes, the probe results) come from this session's runs.
- [x] Statements marked "(this analysis)" are recommendations, not claims about the code.

# ALGORITHM 05 · Snapshot, check and drift

> Every claim carries a `[VERIFY: path:line]` tag, relative to the repository root. A range `a-b` cites lines a to b.
> The worked example and the tampering results were produced in this session on a copy of the project's fixture
> database (Postgres 16), with the CLI run from source.

## Table of contents

1. [Purpose](#1-purpose)
2. [Overview](#2-overview)
3. [Writing the snapshot](#3-writing-the-snapshot)
4. [Reading it back as untrusted input](#4-reading-it-back-as-untrusted-input)
5. [Measuring again: `remeasure`](#5-measuring-again-remeasure)
6. [Classifying: `diff` and `classify`](#6-classifying-diff-and-classify)
7. [Reports and exit codes](#7-reports-and-exit-codes)
8. [Worked example](#8-worked-example)
9. [Tampered snapshots](#9-tampered-snapshots)
10. [View definitions across Postgres versions](#10-view-definitions-across-postgres-versions)
11. [Performance](#11-performance)
12. [Design rationale](#12-design-rationale)
13. [Limits](#13-limits)

---

## 1. Purpose

A run measures the claims once. `context/snapshot.json` records what was claimed, what was measured and with which
settings, so that `dbtruth check` can measure the same claims again later, with no model and no API key, and say what
moved: in CI on every pull request, or from an agent through the MCP `check` tool. [VERIFY: src/snapshot.ts:1-8]
[VERIFY: src/check.ts:1-11] [VERIFY: src/mcp.ts:126-134]

## 2. Overview

```
 full run / --claims run                                   dbtruth check  (or MCP check)
 ───────────────────────                                   ─────────────────────────────
 Verified + catalog + cfg                                  context/snapshot.json   (from the pull request: untrusted)
        │ toSnapshot                                              │ readInputFile: a file, ≤ 10 MB, stat before read
        ▼                                                         │ parseSnapshot: JSON, format, zod, settings ranges
 Snapshot ── serialize ──▶ context/snapshot.json ─── git ───▶     ▼
  claims, verdicts,         sorted keys, no timestamp        Snapshot
  measuredWith, schema                                            │ remeasure(db, cfg, snapshot)
  (fingerprint)                                                   │   settings  = snapshot.measuredWith
                                                                  │   catalog   = read now, whole
                                                                  │   extract   = only the relations claims name, no samples
                                                                  │   statements= rebuilt by verify; stored queries never run
                                                                  ▼
                                                           verdicts now ── diff ──▶ CheckReport
                                                                                     ├─ stderr lines   (always)
                                                                                     ├─ --json         (stdout)
                                                                                     ├─ --markdown     (PR comment file)
                                                                                     └─ exit 0 / 2 by --fail-on, 1 on failure
```
[VERIFY: src/snapshot.ts:40-72] [VERIFY: src/check.ts:58-76] [VERIFY: src/cli.ts:226-254]

## 3. Writing the snapshot

| Part | What it holds | Tag |
|---|---|---|
| `snapshot`, `tool`, `toolVersion`, `serverVersionNum`, `database` | format 1, `"dbtruth"`, the versions, the database's name | [VERIFY: src/schemas.ts:294-301] [VERIFY: src/snapshot.ts:43-47] |
| `measuredWith` | every setting a measurement depends on: sample size, oversampling, seed, pilot pages, join bands, stale days, duplicate overlap, the categorical bounds, the weak-evidence settings, the join sample method | [VERIFY: src/schemas.ts:305-324] [VERIFY: src/snapshot.ts:48-49] |
| `schema.fingerprint` | `sha256:` of the canonical JSON of `schemaOnly(catalog)`, view definitions as Postgres 16 prints them | [VERIFY: src/snapshot.ts:26-34] |
| `schema.relations` | every catalog relation with its `[name, type]` columns, `examined: false` on one skipped over budget or dropped to fit the model | [VERIFY: src/snapshot.ts:50] [VERIFY: src/schemas.ts:325-336] |
| `hidden` | the `--hide` entries, only when there were any | [VERIFY: src/snapshot.ts:51-52] |
| `claims`, `verdicts` | the claims and each verdict, with its query and numbers | [VERIFY: src/snapshot.ts:53-54] |

Nothing from `Verified.tables` goes in, so no categorical value the model was shown does either.
[VERIFY: src/snapshot.ts:4-5]

**Determinism.** Keys are sorted at every level, claims by id or name and relations by name, in UTF-16 code-unit order
rather than a locale's; there is no timestamp; the file is two-space JSON with a final newline. [VERIFY: src/snapshot.ts:58-72]
[VERIFY: src/snapshot.ts:254-269] A dead table's age is in whole days for the same reason. [VERIFY: src/verify.ts:290-292]
In this session the same claims, run on the unchanged fixture at 16:54 and again at 17:05, wrote files with the same
sha256:

```
46cd32a32ebe212943cc212f24d3a0c5c61503559e05fc5d26c42fc5701cf604  runX/context/snapshot.json
46cd32a32ebe212943cc212f24d3a0c5c61503559e05fc5d26c42fc5701cf604  runDet/context/snapshot.json
```

The fixture's snapshot is 10,261 bytes for 11 relations and 5 claims. Its settings block:

```json
{"categoricalMaxDistinct":50,"categoricalMaxValueLength":30,"categoricalMinRowsPerValue":2,"denseKeyShare":0.9,
 "duplicateOverlap":0.7,"join":{"broken":0.5,"confirmed":0.95},"joinSampleMethod":"bernoulli","pilotPages":100,
 "sampleOversample":3,"sampleRows":50000,"sampleSeed":1,"staleAfterDays":90,"weakEvidenceMaxCandidates":50}
```

## 4. Reading it back as untrusted input

A pull request can edit the file, so it is read like any input dbtruth did not write. [VERIFY: src/snapshot.ts:7-8]
[VERIFY: docs/check-and-ci.md:80-86]

```
readInputFile(cwd, file)
  stat first ─▶ missing: "no context/snapshot.json: run npx dbtruth first"
             ─▶ not a regular file (a directory, a device behind a link): refused
             ─▶ over SNAPSHOT_MAX_MB (10): refused, before a byte is read
parseSnapshot(text)
  JSON.parse fails ─▶ "<file> is not valid JSON: …"        (never the parser's message, which quotes the text)
  snapshot > 1     ─▶ "written by a newer dbtruth (snapshot format N)"
  SnapshotSchema   ─▶ "<file> is not a dbtruth snapshot: <path>: <issue>"   (unknown keys dropped)
  resolveConfig    ─▶ every setting held to its flag's range
```
[VERIFY: src/snapshot.ts:109-131] [VERIFY: src/snapshot.ts:75-98] [VERIFY: src/schemas.ts:290-293]

Both `dbtruth check` and the MCP `check` tool read and check the snapshot before anything connects.
[VERIFY: src/cli.ts:229-234] [VERIFY: src/mcp.ts:127-129]

## 5. Measuring again: `remeasure`

```
measuring  = this run's cfg, overwritten by snapshot.measuredWith          (joinSampleMethod absent ⇒ "system")
catalog    = readCatalog(db)                                               (whole: for relations added or dropped)
named      = the relations the claims name, looked up in that catalog
extracted  = extract(named only, samples: false, hide: snapshot.hidden ∪ --hide)
wider?     = measuring.sampleRows < cfg.sampleRows
             or a categorical bound looser than this run's
             ⇒ every column made invisible
measured   = verdicts(verify(db, measuring, extract, snapshot.claims, integer keys of the whole catalog), measuring)
report     = diff(snapshot, now, cfg)                                      (this run's tolerance)
```
[VERIFY: src/check.ts:58-76]

- **The statements are rebuilt.** Every statement comes from `extract` and `verify` over the catalog read now; a name
  in a claim is only a key to look up. The queries the snapshot stores are never run and never printed.
  [VERIFY: src/check.ts:3-5] [VERIFY: src/schemas.ts:370-371]
- **The snapshot's settings, this run's limits.** Claims are measured with the settings the snapshot was measured with,
  so a default changed since cannot pass for a change in the data; the budget, the timeout and the tolerance are this
  run's. [VERIFY: src/check.ts:5-7]
- **The `wider` guard (R3).** A condition (`when`) is measured only on a column that looks categorical, and the
  snapshot's settings decide that. Settings edited to be looser than this run's would let a condition count a guess at
  a hidden value, so then no column counts as categorical. [VERIFY: src/check.ts:64-73] [VERIFY: test/joins.test.ts:189-193]

## 6. Classifying: `diff` and `classify`

For each claim, `diff` takes the snapshot's status (`unverifiable` when it holds no verdict for the claim), the hit rate
before, the verdict now, and the first name the database no longer has. [VERIFY: src/check.ts:79-92] `classify` applies
the first rule that matches:

```
 a name the claim uses is gone from the database? ──────────────────────▶ stale
 same status as before? ── hit rate moved ≥ tolerance (0.01) ───────────▶ drift
                         └─ otherwise ─────────────────────────────────▶ unchanged
 move in REGRESSIONS? ───────────────────────────────────────────────────▶ regression
 move in IMPROVEMENTS? ──────────────────────────────────────────────────▶ improved
 either side unverifiable? ──────────────────────────────────────────────▶ not measured
 anything else ──────────────────────────────────────────────────────────▶ changed
```
[VERIFY: src/check.ts:153-171] [VERIFY: src/config.ts:108-110]

| Kind | Regression | Improvement | Tag |
|---|---|---|---|
| relationship | confirmed→broken, confirmed→rejected, broken→rejected | broken→confirmed | [VERIFY: src/check.ts:31-34] |
| suspicion | rejected→confirmed (a suspicion is a problem) | confirmed→rejected | [VERIFY: src/check.ts:31-34] |

- **The names a claim uses**: a relationship's columns on both sides and its condition's column; a suspicion's tables,
  the first with its column. [VERIFY: src/check.ts:173-191]
- **Invented names are not stale.** A claim the snapshot could not measure because its own schema lacked a name (a
  table the model invented) had nothing to lose since, so only the other claims go stale. [VERIFY: src/check.ts:86-89]
- **Drift compares with a hair of slack**: each rate is a rounded double, so `0.82 - 0.81` comes out just under 0.01;
  `Number.EPSILON` is added before the comparison. [VERIFY: src/check.ts:162-165] [VERIFY: test/check.test.ts:159]
- **Relations added or dropped** are stale items of their own, by exact name. [VERIFY: src/check.ts:93-99]
  [VERIFY: src/check.ts:203-206]
- **Notes, never failures**: another database, settings that differ from this run's, a changed fingerprint.
  [VERIFY: src/check.ts:100-110] [VERIFY: src/check.ts:231-238]

## 7. Reports and exit codes

| `--fail-on` | Exit 2 on | Tag |
|---|---|---|
| `regression` (default) | regression, stale | [VERIFY: src/check.ts:21-29] [VERIFY: src/cli.ts:547] |
| `change` | regression, stale, drift, improved, changed | [VERIFY: src/check.ts:25-29] |
| `never` | nothing | [VERIFY: src/check.ts:25-29] |

`not measured` fails no build: a side that could not be measured says nothing about the data.
[VERIFY: src/check.ts:153-158] Exit 1 means check could not run: an unreadable snapshot, or a comment it was asked
for and could not write, in which case no JSON is printed either. [VERIFY: src/cli.ts:222-254]

| Output | Content | Tag |
|---|---|---|
| stderr | notes, one line per item that is not unchanged (most serious first, with why it could not be measured), the tally, the fix | [VERIFY: src/check.ts:118-129] [VERIFY: src/check.ts:208-224] |
| `--json` (stdout) | the `CheckReport`, every measurement with its query | [VERIFY: src/cli.ts:249] [VERIFY: src/schemas.ts:356-378] |
| `--markdown <file>` | the marker `<!-- dbtruth-check -->`, the tally, a table of what fails the default build, the rest folded in `<details>`, at most 50 rows, the notes, the fix | [VERIFY: src/check.ts:131-151] |
| MCP `check` | the stderr lines and the JSON | [VERIFY: src/mcp.ts:126-134] |

The comment is built for a page many people are mailed: no query and no reason, since a reason can be the server's own
words; every name is a code span on one line, its fence one backtick longer than the longest run inside; a pipe in a
cell is escaped. [VERIFY: src/check.ts:131-135] [VERIFY: src/check.ts:249-266] Tests pin a name of 200,000 backtick runs
and the longest names Postgres allows under GitHub's 65,536 characters. [VERIFY: test/check.test.ts:382-389]

## 8. Worked example

A scratch copy of the fixture (`fixture_check`), six claims written to a snapshot with `--claims` (one join
confirmed, one broken, four suspicions confirmed), then five changes to the data:

| Change | Claim | Before → after | Class |
|---|---|---|---|
| 10 orders added with customer ids above the highest customer | `orders.customer_id -> customers.id` | broken 88.0% (440 of 500) → broken 86.3% (440 of 510) | drift |
| `UPDATE orders SET status = lower(status)` | `inconsistent_values orders.status` | collisions 2 → 0: confirmed → rejected | improved |
| foreign key dropped, a quarter of `vehicles` pointed at customers that do not exist | `vehicles.customer_id -> customers.id` | confirmed 100% → broken 75.0% (90 of 120) | regression |
| `audit_log` renamed `audit_log_archive` | `missing_key audit_log`, and both names | – | 3 × stale |
| none | `dead_table cars`, `duplicate_entity products+products_legacy` | same numbers | unchanged |

Before the changes, `check` printed `check fixture_check: 6 unchanged` and exited 0. After them:

```
note the schema changed since the snapshot
regression relationship:vehicles.customer_id->customers.id: confirmed 100.0% -> broken 75.0%
stale suspicion:missing_key:audit_log: audit_log is not in the database
stale audit_log: in the context, not in the database
stale audit_log_archive: in the database, not in the context
drift relationship:orders.customer_id->customers.id: broken 88.0% -> broken 86.3%
improved suspicion:inconsistent_values:orders.status: confirmed -> rejected
check fixture_check: 1 regression, 3 stale, 1 drift, 1 improved, 2 unchanged
run npx dbtruth and commit context/
exit 2                                    (with --fail-on never: exit 0)
```

The `--markdown` comment it wrote:

```markdown
<!-- dbtruth-check -->
dbtruth: 1 regression, 3 stale, 1 drift, 1 improved, 2 unchanged

| Class | Claim | Before | After |
|---|---|---|---|
| regression | ` relationship:vehicles.customer_id->customers.id ` | confirmed 100.0% | broken 75.0% |
| stale | ` suspicion:missing_key:audit_log ` | confirmed | ` audit_log ` is not in the database |
| stale | ` audit_log ` |  | in the context, not in the database |
| stale | ` audit_log_archive ` |  | in the database, not in the context |

<details>
<summary>1 drift, 1 improved</summary>

| Class | Claim | Before | After |
|---|---|---|---|
| drift | ` relationship:orders.customer_id->customers.id ` | broken 88.0% | broken 86.3% |
| improved | ` suspicion:inconsistent_values:orders.status ` | confirmed | rejected |

</details>

- note: the schema changed since the snapshot

run npx dbtruth and commit context/
```

The drift shows the tolerance at work: 1.7 points is over 0.01, and the status did not change. The JSON report also kept
the numbers behind each line, for instance `{"total":120,"hits":90,"orphans":30,"hit":0.75,"orphansAbove":30,…}` for
the regression, with the statement that measured it.

## 9. Tampered snapshots

Each file below is the worked example's snapshot with one edit, given to `check --snapshot`:

| Edit | Result | Exit |
|---|---|---|
| `"snapshot": 99` | `tamper/newer.json was written by a newer dbtruth (snapshot format 99); upgrade dbtruth to check it` | 1 |
| `measuredWith.join.confirmed = 2` | `… is not a dbtruth snapshot: measuredWith: DBTRUTH_JOIN_CONFIRMED / --join-confirmed: 2 is above the maximum 1` | 1 |
| `measuredWith.sampleRows = "5000; DROP TABLE orders"` | `… is not a dbtruth snapshot: measuredWith.sampleRows: Invalid input: expected number, received string` | 1 |
| truncated JSON holding `canary-secret` | `tamper/broken.json is not valid JSON: run npx dbtruth and commit context/` (the text is not quoted) | 1 |
| a claim's table renamed `cars"; DROP TABLE orders; --` | looked up, not found, counted unchanged (unverifiable before and after); `orders` still holds its 510 rows | 2 |

The last row is the rule of section 6: a name the snapshot's own schema lacks is treated as invented, not stale. The
project's test suite pins the same property ("a hostile snapshot runs no SQL of its own").
[VERIFY: test/remeasure.test.ts:318]

## 10. View definitions across Postgres versions

The fingerprint includes view definitions, and before Postgres 16 `pg_get_viewdef` qualified every top-level column even
when the view reads one relation (`SELECT orders.id FROM orders`, where 16 prints `SELECT id FROM orders`).
`printedSince16` undoes exactly that, with a small tokenizer, so an upgrade is not a change of schema:

```
only when:  the top level reads one relation, holds no set operation, and the parentheses balance
drop:       "<refname>." before each top-level column, refname = the alias, or the relation's name
keep:       nested queries, names before a function, a type or a collation, literals and quoted names
otherwise:  the definition comes back unchanged
```
[VERIFY: src/snapshot.ts:133-217] [VERIFY: test/snapshot.test.ts:230-249]

## 11. Performance

- `check` reads the whole catalog but profiles only the relations the claims name, with no samples.
  [VERIFY: src/check.ts:61-63] [VERIFY: test/remeasure.test.ts:355]
- Each claim costs what it cost in the run: the same statements, with the same settings.
- On the fixture an unchanged database passes in under 5 seconds, a bound a test holds. [VERIFY: test/remeasure.test.ts:97]
- The comment is cut at 50 rows to stay under GitHub's limit on a comment's size; stderr and `--json` keep every item.
  [VERIFY: src/check.ts:39-41]

## 12. Design rationale

| Decision | Why | Tag |
|---|---|---|
| Statements rebuilt, stored queries never run | the snapshot comes from a pull request (R8) | [VERIFY: src/check.ts:3-5] [VERIFY: BUILD_PLAN.md:151-155] |
| The snapshot's settings, this run's budget and tolerance | a changed default must not read as a change in the data | [VERIFY: src/check.ts:5-7] |
| Not measured fails nothing | a side that could not be measured says nothing about the data | [VERIFY: src/check.ts:153-158] |
| No reasons or queries in the comment | a reason can be the server's words, and a comment is mailed to every watcher | [VERIFY: src/check.ts:131-135] |
| Sorted, timestamp-free JSON | git shows only real changes | [VERIFY: src/snapshot.ts:3-5] |
| The size limit is part of the format | a limit set on one machine would refuse there what another wrote | [VERIFY: src/snapshot.ts:16-19] |
| Fingerprint of the schema only | no size, budget or claim moves it, nor the version of Postgres that printed the views | [VERIFY: src/snapshot.ts:22-25] |

## 13. Limits

- **The pull request decides what is checked.** It can mark a broken join confirmed, drop a claim, or loosen the
  settings; the guide says to review `context/snapshot.json` like code. [VERIFY: docs/check-and-ci.md:80-86] Section 9's
  last row is one more such edit: a claim renamed to a table that never existed stops being guarded and reads as
  unchanged.
- **A rerun without a key rewrites the snapshot** with the declared joins only, so the inferred claims a model run put
  there stop being checked. This is documented as the behaviour of every file a run does not write again.
  [VERIFY: docs/setup.md:196] (See `FINDINGS.md`, F7.)
- **The `search_path` spells types.** A role whose path differs writes other type names, and so another fingerprint,
  for the same schema; the project's notes record this as not done. [VERIFY: NOTES.md:1455-1460]
- **The tolerance is absolute** (this analysis): below 100 sampled rows a single row moves the hit rate by more than
  the 0.01 tolerance (one row of 50 is 2 points), so on small tables `drift` follows single rows. Drift fails the
  build only under `--fail-on change`. [VERIFY: src/check.ts:25-29]
- The GitHub Action that runs `check` on pull requests is a separate repository and was not analysed.
  [VERIFY: docs/check-and-ci.md:88-94]

---

### Verification checklist

- [x] Each rule of `classify` is tagged where it is coded, and the worked example exercised five of the seven classes.
- [x] The tampering results and the determinism check were run in this session; the outputs are quoted as printed.
- [x] Statements quoted from the report are the ones `verify` built, not the snapshot's stored text.

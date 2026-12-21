# dbtruth 0.6.0 · codebase analysis

An analysis of [dbtruth](https://github.com/FilipKalcic1/dbtruth) at commit `c447934`, done with the method of the
[codebase-analysis skill](https://github.com/Ycsyyds/codebase-analysis-skill). It covers an overview, the data
structures, the data flow, five algorithm deep dives, the key functions, questions and answers, the findings, and a
verification pass.

Every claim about the code carries a `[VERIFY: path:line]` tag, relative to the repository root; a range `a-b` cites
lines a to b. Every document ends with a verification checklist.

## dbtruth in one diagram

```
 Postgres, read-only                       a model (prompt A), your agent (--claims), or nothing (declared keys only)
     │ catalog + bounded samples                        ▲ Extract                 │ Claims: joins, suspicions,
     ▼                                                  │                         ▼          what tables mean
  extract ─────────────────────────────────────────────┘                     verify: one read-only statement per claim
                                                                                  │ Measurement: numbers + its query
                                                                                  ▼
                                                                              decide: confirmed / broken / rejected /
                                                                                  │   unverifiable / empty
                                                                                  ▼
  context/   tables/*.md and snapshot.json on every run; README.md and ENTITIES.md from prompt B, with a model
     │
     ▼
  check: the snapshot's claims measured again on today's data → regression, drift, stale, … → exit 0, 1 or 2
```
[VERIFY: src/cli.ts:61-160] [VERIFY: src/verdict.ts:9-49] [VERIFY: src/check.ts:1-11]

## Reading order

| # | Document | What it answers |
|---|---|---|
| 1 | [00-SYSTEM_OVERVIEW](00-SYSTEM_OVERVIEW.md) | the modules, their dependencies, the commands, how to build and test |
| 2 | [01-DATA_STRUCTURES](01-DATA_STRUCTURES.md) | the types that flow through a run: Extract, Claims, Measurement, Verdict, Snapshot |
| 3 | [02-DATA_FLOW](02-DATA_FLOW.md) | a run from start to finish, per mode, and what reaches the model |
| 4 | [ALGORITHM_01 · Read-only safety](ALGORITHM_01-ReadOnlySafety.md) | how no statement can write, commit or leave its transaction |
| 5 | [ALGORITHM_02 · Sampling and profiling](ALGORITHM_02-SamplingAndProfiling.md) | how rows are sampled and which values are shown |
| 6 | [ALGORITHM_03 · Join measurement](ALGORITHM_03-JoinMeasurement.md) | hit rate, orphans, fan-out, and when 100% is weak evidence |
| 7 | [ALGORITHM_04 · Suspicions](ALGORITHM_04-Suspicions.md) | dead tables, inconsistent values, duplicates, missing keys |
| 8 | [ALGORITHM_05 · Check and drift](ALGORITHM_05-CheckAndDrift.md) | the snapshot, `check`, and what fails a build |
| 9 | [03-KEY_FUNCTIONS](03-KEY_FUNCTIONS.md) | the entry points the deep dives do not cover: CLI, settings, model calls, writing, MCP, doctor |
| 10 | [KEY_QUESTIONS](KEY_QUESTIONS.md) | the design decisions as questions, with the alternatives weighed |
| 11 | [FINDINGS](FINDINGS.md) | bugs, observations and strengths, each with its reproduction |
| 12 | [VERIFICATION](VERIFICATION.md) | how the tags and the findings were checked |
| – | [verification/](verification/) | the content checker, the tag viewer, and patches that make the skill's two scripts run |
| – | [PHASE4_PLAN](PHASE4_PLAN.md) | the plan this analysis followed |

In a hurry: read the diagram above, then FINDINGS section 1, then KEY_QUESTIONS.

## Findings at a glance

| ID | Severity | Finding |
|---|---|---|
| F5 | High | a failed statement's server message can quote a data value, and reaches the model with no `--with-samples` |
| F1 | Medium | a foreign key to a partitioned table also yields one "not measured" join per partition |
| F2 | Medium | the stored query of a conditional join to a non-unique key is corrupted and cannot be rerun |
| F3 | Medium | a key column typed as a domain over text, or `citext` from another schema, is shown with `--with-samples` |
| F4 | Medium | a member of a table's owning role is told row level security filters the table, and its measurements are skipped |
| P1 | Medium | the dead-table age reads every row, so it reaches the timeout on large tables |
| F6 | Low | two relations whose file names collide: one file is silently dropped |
| F7 | documented | a rerun without a model removes what a model run wrote |

F1, F2 and F4 each have a one-line fix that was applied to a scratch copy and tested; F3, F5, F6 and P1 have suggested
fixes. FINDINGS.md also lists six observations: three places where the documentation and the code disagree (O1–O3),
a retry broader than it needs to be (O4), the default model (O5), and the limits of a read-only transaction (O6); and
the project's strengths.

## How this analysis was checked

- **Tags.** All 909 tags were checked by script for an existing file and an in-range line, and 491 were read beside
  their cited lines, including every one the scripts could not match to its claim. Method, counts and the corrections
  it led to: [VERIFICATION](VERIFICATION.md).
- **Findings.** Each was reproduced on a local Postgres 16, with the project's fixture databases and a scratch
  database, running dbtruth 0.6.0 from source with Node v22.23.5.
- **Tests.** The project's suite (457 tests) passes on this machine apart from two environmental limits: 4 tests need a
  file their user cannot read, which root always can, and pass as an unprivileged user; 4 are skipped for want of an
  API key or PgBouncer. The test
  files that cover the three tested fixes pass on both the original and the patched copy.
- **No model was called.** No API key was available, so runs used the keyless mode, `--dry-run`, and `--claims` with
  hand-written claims.
- **Nothing in the repository was changed** apart from adding this folder, and nothing was committed.

## Scope and limits

- The GitHub Action is a separate repository (FilipKalcic1/dbtruth-action) and was not analysed.
  [VERIFY: docs/check-and-ci.md:88-94]
- Only Postgres 16 was run; dbtruth supports 12 and newer. [VERIFY: src/doctor.ts:25]
- Docker was not running, so the fixture files were loaded, in the compose file's order, into a local cluster.
- O6 (side effects through a function that opens its own connection) was reasoned from the code, not reproduced.

---

### Verification checklist

- [x] Every document in this folder is listed, with what it answers.
- [x] The findings table matches FINDINGS.md section 1.
- [x] The diagram's steps are tagged to the code that runs them.

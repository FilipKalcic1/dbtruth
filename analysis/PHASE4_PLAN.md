# Phase 1.5: Analysis Plan for dbtruth 0.6.0

> Produced by the codebase-analysis skill's Phase 1.5. It maps every module found in Phase 1 to the document that
> covers it, so no module is left without coverage.

## Scope

- Repository: `FilipKalcic1/dbtruth`, commit `c447934` (version 0.6.0). [VERIFY: package.json:3]
- Source: 16 TypeScript modules and 2 prompt files, 4,925 lines in all (counted with `wc -l src/*.ts src/prompts/*`).
- Tests: 32 test files, 9,520 lines (counted with `wc -l test/*.ts`), split into unit and database suites. [VERIFY: package.json:40] [VERIFY: package.json:41]
- Project context: the repository's `CLAUDE.md` holds only working rules for its author (work from `BUILD_PLAN.md`,
  record iterations in `PROGRESS.md`), so Phase 0 needed no `/init`. [VERIFY: CLAUDE.md:1]

## Length target: scaled down on purpose

The skill asks for at least 10,000 lines of output, a target set for large C++ SLAM systems. dbtruth is about 4,900
lines of TypeScript, so the documents below aim for coverage and checked claims, not volume: a 2:1 ratio of prose to
source would repeat the code rather than explain it.

## Module inventory and coverage

| Module | Lines | Role in one line | Covered in |
|---|---|---|---|
| `src/cli.ts` | 643 | Orchestrates a run, a check and `init`; hands `doctor` and `mcp` off | 02, 03 |
| `src/safety.ts` | 619 | The only module that imports `pg`: read-only transactions, timeouts, budget, sampling SQL | ALG-01, ALG-02 |
| `src/extract.ts` | 639 | Catalog reads, row estimates, profiling, visibility, fitting to the model | ALG-02, 01 |
| `src/verify.ts` | 516 | One bounded statement per claim: joins, fan-out, weighing, suspicions | ALG-03, ALG-04 |
| `src/verdict.ts` | 105 | Pure: measurements to verdicts, exit code | ALG-03, ALG-04 |
| `src/contextualize.ts` | 36 | Prompt A, or the declared foreign keys without a model | 02, 03 |
| `src/model.ts` | 216 | The only module that imports the Anthropic SDK: ask, validate, retry | 03 |
| `src/write.ts` | 266 | Per-table files, prompt B, file naming, persisting `context/` | 03 |
| `src/snapshot.ts` | 269 | Deterministic `snapshot.json`, fingerprint, untrusted parsing | ALG-05 |
| `src/check.ts` | 271 | Re-measuring a snapshot and classifying what moved | ALG-05 |
| `src/mcp.ts` | 318 | The four MCP tools and their serialized connection | 03 |
| `src/doctor.ts` | 149 | Eight setup checks without spending a token | 03 |
| `src/config.ts` | 258 | Every tunable, its range and invariants | 01 |
| `src/schemas.ts` | 381 | The objects that flow through the loop, and their zod schemas | 01 |
| `src/prompts/contextualize.md` | 108 | Prompt A: claims about the schema | 02, KQ |
| `src/prompts/write.md` | 131 | Prompt B: README.md and ENTITIES.md | 02 |
| `skills/dbtruth/SKILL.md` | 79 | The skill the project installs for Claude Code | KQ |

## Documents, in reading order

| # | File | Covers |
|---|---|---|
| 00 | `00-SYSTEM_OVERVIEW.md` | What it is, modules, architecture, dependencies, trust boundaries |
| 01 | `01-DATA_STRUCTURES.md` | Extract, Claims, Measurement, Verdict, Verified, Snapshot, CheckReport, Config |
| 02 | `02-DATA_FLOW.md` | The run, the run without a key, `--dry-run`, `--claims`, `check`, `mcp`, `init`, `doctor` |
| 03 | `03-KEY_FUNCTIONS.md` | `run`, the MCP tools, `model.ask`, `write`/`persist`, settings lookup |
| ALG-01 | `ALGORITHM_01-ReadOnlySafety.md` | How every statement is confined, timed, budgeted and reported |
| ALG-02 | `ALGORITHM_02-SamplingAndProfiling.md` | Row estimates, TABLESAMPLE sources, statistics, the visibility rule |
| ALG-03 | `ALGORITHM_03-JoinMeasurement.md` | Hit rate, orphans, nulls, fan-out, weak evidence, verdict bands |
| ALG-04 | `ALGORITHM_04-Suspicions.md` | dead_table, inconsistent_values, duplicate_entity, missing_key |
| ALG-05 | `ALGORITHM_05-CheckAndDrift.md` | Snapshot determinism, fingerprint, untrusted input, drift classes |
| KQ | `KEY_QUESTIONS.md` | Why and how questions, configuration guidance, pitfalls |
| F | `FINDINGS.md` | Defects found, each reproduced on Postgres 16, with a fix checked against the suite |

## Execution order

1. Read every module in full (done before this plan).
2. Run the test suite against a local copy of the fixture database, as the baseline for every behavioral claim.
3. Reproduce each suspected defect on a scratch database before it is written down as one.
4. Write the documents above; tag every claim with `[VERIFY: path:line]`.
5. Phase 7: check every tag with the skill's `verify_all_refs.sh`, and each cited line's content with a second check.

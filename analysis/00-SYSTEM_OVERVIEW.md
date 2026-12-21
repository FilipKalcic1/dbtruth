# 00 · System Overview: dbtruth 0.6.0

> Every claim carries a `[VERIFY: path:line]` tag, relative to the repository root. A range `a-b` cites lines a to b.
> Behavior stated as "observed" was run in this session on Postgres 16 (see the end of this file).

## Table of contents

1. [What dbtruth is](#1-what-dbtruth-is)
2. [Commands](#2-commands)
3. [Modules](#3-modules)
4. [Architecture](#4-architecture)
5. [Module dependencies](#5-module-dependencies)
6. [Trust boundaries](#6-trust-boundaries)
7. [Technologies and Postgres features](#7-technologies-and-postgres-features)
8. [Tests, and the baseline taken in this session](#8-tests-and-the-baseline-taken-in-this-session)

---

## 1. What dbtruth is

dbtruth is a command-line tool that connects to a Postgres database read-only and writes `context/`, a set of Markdown
files an AI coding agent reads before it writes SQL. Its distinguishing idea: a relationship between tables is not
written down because a schema declares it or a model guesses it, but because a statement measured it on the rows.
[VERIFY: README.md:5-10] [VERIFY: package.json:4]

The loop has four stages, each a pure hand-off of one object to the next:

```
 Postgres catalog + sampled rows          model (optional)            Postgres again                 disk
 ───────────────────────────────▶ Extract ───────────────▶ Claims ───────────────▶ Measurements ──▶ Verified ──▶ context/
        facts (extract.ts)                hypotheses               numbers (verify.ts)   verdicts       files + snapshot
                                          (contextualize.ts)                             (verdict.ts)   (write.ts, snapshot.ts)
```

The four objects are named as such at the top of `schemas.ts`: Extract (facts), Claims (hypotheses), Verified
(claims, verdicts and evidence) and Files. [VERIFY: src/schemas.ts:1-4] [VERIFY: src/schemas.ts:8] [VERIFY: src/schemas.ts:88] [VERIFY: src/schemas.ts:243] [VERIFY: src/schemas.ts:282]

A model is optional. Without an API key, the claims are the joins the schema's foreign keys declare, and the run
measures those. [VERIFY: src/cli.ts:77] [VERIFY: src/cli.ts:134] [VERIFY: src/contextualize.ts:16-35]

## 2. Commands

| Command | What it does | Defined at |
|---|---|---|
| `dbtruth` | The full run: measure, describe, write `context/` and `context/snapshot.json` | [VERIFY: src/cli.ts:509-527] |
| `dbtruth doctor` | Checks the setup, one line per check, without spending a token | [VERIFY: src/cli.ts:528-534] |
| `dbtruth init [--skill]` | Writes a `.env` to fill in; with `--skill`, installs the Claude Code skill | [VERIFY: src/cli.ts:535-542] |
| `dbtruth check` | Measures the snapshot's claims again, with no model, for CI | [VERIFY: src/cli.ts:543-570] |
| `dbtruth mcp` | Serves four tools to an agent over MCP on stdio | [VERIFY: src/cli.ts:571-584] |

Exit codes: 0 when nothing is found, 1 when the tool could not run, 2 when there is something an agent must know
(a broken join, a confirmed suspicion; for `check`, a regression or stale item). [VERIFY: src/verdict.ts:95-105] [VERIFY: src/cli.ts:250]

The CLI runs only when invoked as the entry point, so tests import `run()` without side effects, and it exits only
after stdout drains. [VERIFY: src/cli.ts:638-643]

## 3. Modules

Each module states its own role in its first lines; the table quotes those roles.

| Module | Lines | Role (from its header) | Header |
|---|---|---|---|
| `cli.ts` | 643 | Orchestrates one run or one check, writes the `.env` and skill for `init`, hands `doctor` and `mcp` off | [VERIFY: src/cli.ts:2-3] |
| `safety.ts` | 619 | "the ONLY module that imports pg, and the only way to reach the database" | [VERIFY: src/safety.ts:1] |
| `extract.ts` | 639 | "Postgres -> Extract. Facts only, through safety.query." | [VERIFY: src/extract.ts:1] |
| `contextualize.ts` | 36 | "Extract -> Claims. One call, prompt A ... without a model, the claims the schema states itself." | [VERIFY: src/contextualize.ts:1-2] |
| `verify.ts` | 516 | "Claims -> Measurements. One bounded query per claim, numbers only." | [VERIFY: src/verify.ts:1] |
| `verdict.ts` | 105 | "Measurements + config -> Verdicts. Pure. No database, no model." | [VERIFY: src/verdict.ts:1] |
| `write.ts` | 266 | "Verified -> Files, and Files -> disk" | [VERIFY: src/write.ts:1] |
| `snapshot.ts` | 269 | "Verified -> context/snapshot.json, and back" | [VERIFY: src/snapshot.ts:1] |
| `check.ts` | 271 | "a snapshot and the database now -> CheckReport" | [VERIFY: src/check.ts:1] |
| `model.ts` | 216 | "the ONLY module that imports the Anthropic SDK" | [VERIFY: src/model.ts:1] |
| `mcp.ts` | 318 | "the four tools dbtruth serves an agent over MCP ... The ONLY module that imports the MCP SDK" | [VERIFY: src/mcp.ts:1-2] |
| `doctor.ts` | 149 | "what stands between this setup and a full run, found without spending a token" | [VERIFY: src/doctor.ts:1] |
| `config.ts` | 258 | "the only place a number lives" | [VERIFY: src/config.ts:1] |
| `schemas.ts` | 381 | The objects that flow through the loop and their zod schemas | [VERIFY: src/schemas.ts:1-4] |
| `prompts/contextualize.md` | 108 | Prompt A: claims about the database | [VERIFY: src/prompts/contextualize.md:1-3] |
| `prompts/write.md` | 131 | Prompt B: `README.md` and `ENTITIES.md` | [VERIFY: src/prompts/write.md:1-3] |

## 4. Architecture

Three gateway modules each own one external system, and nothing else imports that system's library:

```
┌──────────────────────────────────────────── interfaces ────────────────────────────────────────────┐
│  cli.ts  (run · check · init · doctor · mcp)                        mcp.ts  (context · describe_table │
│                                                                              · measure_join · check) │
└───────────┬──────────────────────────────────────────────────────────────────────┬─────────────────┘
            │                                                                      │
┌───────────▼──────────────────────────── pipeline ────────────────────────────────▼─────────────────┐
│ extract.ts ──▶ contextualize.ts ──▶ verify.ts ──▶ verdict.ts ──▶ write.ts / snapshot.ts             │
│      ▲                                   ▲            ▲                │                            │
│      └────────────── check.ts (re-measures a snapshot) ┘◀──────────────┘ snapshot.json              │
└──────┬──────────────────────┬──────────────────────────────────────────────────────────────────────┘
       │                      │
┌──────▼──────┐        ┌──────▼──────┐        shared by all:  schemas.ts (types, zod)
│ safety.ts   │        │ model.ts    │                        config.ts  (every number)
│ only `pg`   │        │ only SDK    │
└──────┬──────┘        └──────┬──────┘
       ▼                      ▼
   Postgres            Anthropic Messages API
```

- `safety.ts` imports `pg` and exports `connect`, which every database user goes through. [VERIFY: src/safety.ts:27] [VERIFY: src/safety.ts:200]
- `model.ts` imports `@anthropic-ai/sdk` and exports `createModel`. [VERIFY: src/model.ts:14] [VERIFY: src/model.ts:61]
- `mcp.ts` imports the MCP server SDK and its stdio transport. [VERIFY: src/mcp.ts:16-17]

## 5. Module dependencies

From the import statements (type-only imports included):

```
cli ──▶ check, config, contextualize, doctor, extract, mcp, model, safety, schemas, snapshot, verdict, verify, write
mcp ──▶ check, config, extract, safety, schemas, snapshot, verdict, verify, write
check ──▶ config, extract, safety, schemas, snapshot, verdict, verify
extract ──▶ config, safety, schemas          verify ──▶ config, safety, schemas
doctor ──▶ config, model, safety             snapshot ──▶ config, schemas
contextualize ──▶ model, schemas             write ──▶ model, schemas
verdict ──▶ config, schemas                  model ──▶ config
```

| Edge | Evidence |
|---|---|
| cli imports thirteen modules | [VERIFY: src/cli.ts:12-24] |
| mcp imports nine | [VERIFY: src/mcp.ts:21-29] |
| check imports seven | [VERIFY: src/check.ts:13-19] |
| extract imports config, safety, schemas | [VERIFY: src/extract.ts:30-32] |
| verify imports config, safety, schemas | [VERIFY: src/verify.ts:18-35] |
| doctor imports config, model, safety | [VERIFY: src/doctor.ts:10-21] |
| snapshot imports config, schemas | [VERIFY: src/snapshot.ts:13-14] |
| contextualize, write import model, schemas | [VERIFY: src/contextualize.ts:4-5] [VERIFY: src/write.ts:12-13] |
| verdict imports config, schemas | [VERIFY: src/verdict.ts:6-7] |
| model imports config only | [VERIFY: src/model.ts:18] |

There are no import cycles: `schemas` and `config` import no other module of the project, and every arrow above points
down the layers of section 4.

## 6. Trust boundaries

| Boundary | What crosses it | How it is held | Evidence |
|---|---|---|---|
| dbtruth → Postgres | Only `SELECT`/`WITH` texts, one statement each, in a `READ ONLY` transaction that is always rolled back | statement guard, semicolon refusal, transaction per statement | [VERIFY: src/safety.ts:3-14] |
| Postgres → model | The schema and per-column statistics; sample rows and value lists only with `--with-samples` | visibility rule; `[hidden]` cells | [VERIFY: src/cli.ts:113-115] [VERIFY: src/extract.ts:536] |
| agent → dbtruth (MCP) | Table and column names, looked up in the catalog; a condition's value only as `$1` | lookup before SQL | [VERIFY: src/mcp.ts:9-13] |
| pull request → `check` | `context/snapshot.json`, which a pull request can edit | stored queries never run; size, kind and schema checked; settings held to flag ranges | [VERIFY: src/check.ts:3-8] [VERIFY: src/snapshot.ts:7-8] |
| dbtruth → disk | Files under `context/` only | `confine()` refuses `..` and unsafe names | [VERIFY: src/write.ts:216-225] |
| dbtruth → logs | Never the connection URL, never a driver message that can quote it | own sentences for connection failures | [VERIFY: src/safety.ts:19-22] |

`FINDINGS.md` reports one place where the second boundary lets more through than the README promises (finding C).

## 7. Technologies and Postgres features

| Component | Version | Evidence |
|---|---|---|
| Node.js | 20 or newer | [VERIFY: package.json:36] |
| `@anthropic-ai/sdk` | ^0.123.0 | [VERIFY: package.json:52] |
| `@modelcontextprotocol/server` | 2.1.0 | [VERIFY: package.json:53] |
| `commander` | ^15.0.0 | [VERIFY: package.json:54] |
| `pg` | ^8.23.0 | [VERIFY: package.json:55] |
| `zod` | ^4.5.4 | [VERIFY: package.json:56] |
| Postgres | 12 or newer | [VERIFY: src/doctor.ts:23-25] |

Postgres features the measurements depend on:

| Feature | Used for | Evidence |
|---|---|---|
| `TABLESAMPLE SYSTEM/BERNOULLI ... REPEATABLE (seed)` | bounded, repeatable samples | [VERIFY: src/safety.ts:583-584] |
| `WITH ... AS MATERIALIZED` (12+) | read a sample once, use it several times | [VERIFY: src/verify.ts:126] [VERIFY: src/extract.ts:624] |
| `pg_partition_tree()` (12+) | the leaves of a partitioned table | [VERIFY: src/extract.ts:230-241] |
| `pg_collation.collisdeterministic` (12+) | counting distinct values under `COLLATE "C"` only where that changes no count | [VERIFY: src/extract.ts:355] |
| `transaction_read_only`, SQLSTATE 25006 | proving the session cannot write | [VERIFY: src/safety.ts:365-384] |
| `relrowsecurity`, `rolbypassrls`, `relforcerowsecurity` | telling which relations row level security filters | [VERIFY: src/safety.ts:525-529] |

The default model is `claude-sonnet-5`, sent with `output_config.effort`, streamed. [VERIFY: src/model.ts:20] [VERIFY: src/model.ts:128-130] [VERIFY: src/model.ts:187]
Checked against the Claude API reference in this session: `claude-sonnet-5` is a valid model ID (Claude Sonnet 5;
the current Sonnet is `claude-sonnet-5-5`), and `output_config: { effort }` is the documented place for effort.

## 8. Tests, and the baseline taken in this session

The suite is `node --test` over 32 files, split into a unit suite and a database suite that runs against the fixture
database `docker-compose.yml` defines. [VERIFY: package.json:40-41] [VERIFY: docker-compose.yml:1-2]

Observed in this session (Docker's daemon was not running, so the same fixture files were loaded, in the
compose file's order, into a local Postgres 16 cluster on port 54329 with UTF-8 encoding):

| Run | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` as root | 457 tests: 449 pass, 4 skipped, 4 fail |
| the 4 files holding them (cli, init, integration, safety), as user `nobody` | 88 tests: 86 pass, 2 skipped, 0 fail |

The 4 failures need a `.env` that cannot be read, which root can always read; each says so in its own message
("is it running as root?"). [VERIFY: test/unreadable.ts:9-14] The 4 skips: two live tests need an API key, two need
PgBouncer installed. [VERIFY: test/pooler.test.ts:20-24] So the suite is green on this machine once those two
environmental limits are accounted for.

---

### Verification checklist

- [x] Every module listed was read in full.
- [x] Every role is quoted from the module's own header.
- [x] The dependency graph is taken from the import lines cited.
- [x] Test results are from runs in this session, not from the README.

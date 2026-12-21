# 02 · Data Flow

> Every claim carries a `[VERIFY: path:line]` tag, relative to the repository root. A range `a-b` cites lines a to b.

## Table of contents

1. [The full run](#1-the-full-run)
2. [Four variants of the run](#2-four-variants-of-the-run)
3. [What leaves the machine, step by step](#3-what-leaves-the-machine-step-by-step)
4. [The time budget across a run](#4-the-time-budget-across-a-run)
5. [`dbtruth check`](#5-dbtruth-check)
6. [`dbtruth mcp`](#6-dbtruth-mcp)
7. [`dbtruth init` and `dbtruth doctor`](#7-dbtruth-init-and-dbtruth-doctor)

---

## 1. The full run

`run()` is the whole pipeline in one function, with its steps numbered in comments. [VERIFY: src/cli.ts:61-160]

```
 settings ─▶ model check ─▶ connect ─▶ catalog ─▶ extract ─▶ fit ─▶ disclose ─▶ claims ─▶ verify ─▶ assemble
 (setup)     (preflight)    (prove     (outside   (inside    (to the        (stderr)    (prompt A)  (inside   (verdicts)
                             read-only) budget)    budget)    model input)                          budget)
                                                                                                          │
   exit code ◀── summary ◀── persist(context/ + snapshot.json) ◀── serialize(toSnapshot) ◀── write ◀───────┘
                                                                                           (per-table files
                                                                                            + prompt B)
```

| Step | What happens | Tag |
|---|---|---|
| 1 | Settings: the environment over `.env` (or `--dotenv`), then `resolveConfig`, then the URL | [VERIFY: src/cli.ts:62-65] [VERIFY: src/cli.ts:402-416] |
| 2 | The model id: `ANTHROPIC_MODEL`, else `DEFAULT_MODEL` | [VERIFY: src/cli.ts:71] |
| 2 | A `--claims` file is read and size-checked before anything connects | [VERIFY: src/cli.ts:72-76] |
| 2 | A model client exists only without `--dry-run`, without `--claims`, and with a key | [VERIFY: src/cli.ts:77-87] |
| 2 | `preflight()`: one call that sends only the model id, before the database is touched | [VERIFY: src/cli.ts:67-68] [VERIFY: src/cli.ts:88] [VERIFY: src/model.ts:81-88] |
| 3 | `connect()`, which proves the session read-only | [VERIFY: src/cli.ts:90-91] |
| 4 | The catalog and the server version, outside the budget | [VERIFY: src/cli.ts:93-97] |
| 4 | `extract()`, then a warning per `--reveal` or `--hide` entry that named no column | [VERIFY: src/cli.ts:99-101] |
| 4 | `fitToContext()`, only when there is a model to send to | [VERIFY: src/cli.ts:102-103] |
| 4 | The effort: fixed, or by the schema's size | [VERIFY: src/cli.ts:104] |
| 5 | One disclosure line on stderr, before the first call that carries data | [VERIFY: src/cli.ts:106-119] |
| 7 | Claims from prompt A, the `--claims` file, or the declared keys | [VERIFY: src/cli.ts:122-134] |
| 8 | `verify()`, then `assemble()` | [VERIFY: src/cli.ts:137-138] |
| 9 | `write()`: per-table files, and README/ENTITIES from prompt B when there is a model | [VERIFY: src/cli.ts:141] |
| 9 | The snapshot is added to the files, and everything is persisted | [VERIFY: src/cli.ts:146-148] |
| 9 | `--json` prints Verified on stdout; the summary goes to stderr | [VERIFY: src/cli.ts:149-155] |
| exit | 2 on a broken join or a confirmed suspicion, else 0 | [VERIFY: src/cli.ts:156] [VERIFY: src/verdict.ts:100-105] |
| always | The connection is closed, whatever happened | [VERIFY: src/cli.ts:157-159] |

stdout stays machine-readable: every human-facing line goes to stderr, so `--json` output is clean.
[VERIFY: src/cli.ts:106]

## 2. Four variants of the run

```
                         ┌──────────── --dry-run? ───── yes ──▶ write the request body to a file, send nothing, exit 0
                         │                no
 run(opts) ──────────────┼──────────── --claims <file>? ── yes ──▶ claims from the file (validated), no model call
                         │                no
                         ├──────────── ANTHROPIC_API_KEY? ─ no ──▶ keyless: claims = declared foreign keys
                         │                yes
                         └──────────────────────────────────────▶ full: prompt A, then prompt B
```

| | Full | Keyless | `--claims <file>` | `--dry-run` |
|---|---|---|---|---|
| Connects and extracts | yes | yes | yes | yes |
| Extract trimmed to the model's input | yes | no | no | yes |
| Claims from | prompt A | declared foreign keys | the file | (none: stops before) |
| Measures | every claim | every declared join | every claim in the file | nothing |
| README.md, ENTITIES.md | written by prompt B | not written | not written | not written |
| `context/tables/`, snapshot | written | written | written | not written |
| Model calls | preflight, then A and B (each asked once more if its reply fails validation) | none | none | none |

Evidence:

- The keyless condition, and that no model client is made for the other three. [VERIFY: src/cli.ts:77-87]
- Trimming only where a model is sent the extract. [VERIFY: src/cli.ts:102-103]
- The dry run writes `requestBody(...)` and returns before any claim exists. [VERIFY: src/cli.ts:120] [VERIFY: src/cli.ts:189-200]
- The three claim sources. [VERIFY: src/cli.ts:125-134]
- Without a model, `write()` sends nothing and renders the per-table files alone. [VERIFY: src/write.ts:25-28]
- What a keyless run and a `--claims` run say they did not write. [VERIFY: src/cli.ts:168-175] [VERIFY: src/cli.ts:181-186]

**The request body a dry run writes** is exactly what the first API call would carry: the model, `max_tokens`, prompt
A as the system prompt, the extract as the one user message, and `output_config.effort`. [VERIFY: src/model.ts:122-135]
A user's own coding agent can answer that file, and `--claims` measures its answer: the "agent as the model" path the
bundled skill describes. [VERIFY: skills/dbtruth/SKILL.md:47-62]

Note that a dry run still connects and reads the database: it builds the same extract a real run would send, sample
rows included when `--with-samples` is given. Only the network call to the API is skipped. [VERIFY: src/cli.ts:91-120]

## 3. What leaves the machine, step by step

```
 dbtruth ─────── SELECT/WITH only, READ ONLY, rolled back ──────────────────▶ Postgres
    │
    ├── preflight: the model id ───────────────────────────────────────────▶ Anthropic API
    ├── prompt A: schema + statistics [+ values, sample rows with --with-samples] ─▶ Anthropic API
    └── prompt B: Verified (claims, verdicts with queries and numbers,
                  per-table facts [+ value lists]) ──────────────────────────▶ Anthropic API
```

| Call | Carries | Tag |
|---|---|---|
| preflight | the model id only | [VERIFY: src/model.ts:44-48] [VERIFY: src/model.ts:84] |
| prompt A | `JSON.stringify(extract)`: every relation's schema, row estimate, per-column statistics; values only with `--with-samples` | [VERIFY: src/contextualize.ts:7-9] [VERIFY: src/model.ts:133-135] [VERIFY: src/extract.ts:536] |
| prompt B | Verified, with every verdict's query dropped when it is too large, and nothing at all when even that is too large | [VERIFY: src/write.ts:43-55] |

The disclosure line printed before the first call says which of these applies, `--hide` included.
[VERIFY: src/cli.ts:109-118]

## 4. The time budget across a run

One wall-clock budget, `budgetSeconds` (90 by default), covers sampling and measuring. Catalog reads are outside it,
so a tiny budget still yields a complete schema. [VERIFY: src/config.ts:52-54] [VERIFY: src/extract.ts:25-28]

```
 budget = 90 s
 ├── extract: may spend up to extractBudgetShare (0.6) of it; a relation not reached is "skipped"
 │     relations are taken most-joined first, so the budget goes to the declared joins
 └── verify: what is left; a statement past the budget is refused as "time budget exhausted"
       claims are taken strongest first, so the weakest go unverified
```

- Extract stops starting relations at its share. [VERIFY: src/extract.ts:99] [VERIFY: src/extract.ts:105-106]
- Most-joined first. [VERIFY: src/extract.ts:133-149]
- Every budgeted statement is charged its round trip; past the budget it is refused, not run. [VERIFY: src/safety.ts:255-268] [VERIFY: src/safety.ts:293-295]
- Joins by descending confidence. [VERIFY: src/verify.ts:6-8] [VERIFY: src/verify.ts:49-50]

## 5. `dbtruth check`

`check` measures the snapshot's claims again, without a model, for CI. Nothing stored in the snapshot is run: every
statement is built again from the catalog read now. [VERIFY: src/check.ts:1-8]

```
 runCheck
   ├─ setup()                          settings, config, URL
   ├─ readSnapshot()                   kind and size checked, JSON parsed, schema checked, settings range-checked
   ├─ connect()                        read-only proof
   └─ remeasure(db, cfg, snapshot)
        ├─ measuring = cfg + snapshot.measuredWith        (joinSampleMethod: the snapshot's, else "system")
        ├─ readCatalog()                                   the whole catalog, outside the budget
        ├─ extract(only the relations the claims name, samples: false, hide: snapshot's + --hide)
        ├─ wider? ── yes ──▶ no column counts as visible  (a PR cannot widen what a condition may count on)
        ├─ verify() + verdicts()                           as a full run measures and decides
        └─ diff(snapshot, now) ──▶ CheckReport
   ├─ reportLines() on stderr
   ├─ reportMarkdown() to --markdown, before any JSON
   ├─ --json on stdout
   └─ exit 2 if fails(report, --fail-on), else 0
```

| Step | Tag |
|---|---|
| Snapshot read and checked before connecting | [VERIFY: src/cli.ts:229-234] |
| The measuring config | [VERIFY: src/check.ts:59-60] |
| Only the named relations are profiled, without samples | [VERIFY: src/check.ts:61-63] |
| The `wider` guard | [VERIFY: src/check.ts:64-73] |
| Measure and decide | [VERIFY: src/check.ts:74] |
| Diff | [VERIFY: src/check.ts:75] [VERIFY: src/check.ts:79-111] |
| Report, comment, JSON, exit code | [VERIFY: src/cli.ts:237-250] |

The classes and the drift rule are in `ALGORITHM_05-CheckAndDrift.md`.

## 6. `dbtruth mcp`

The MCP server serves four tools on stdio. It calls no model, so it needs no API key.
[VERIFY: src/mcp.ts:1-14]

```
 agent ──tool call──▶ McpServer (stdio)
                         │
           ┌─────────────┼───────────────────────────┬──────────────────────────────┐
           ▼             ▼                           ▼                              ▼
       context      describe_table              measure_join                       check
   (files only)          │                           │                              │
                          └──────── withDatabase(work) ┴──────────────────────────────┘
                                         │
                       wait for the previous call (one at a time)
                       connection lost? drop it · none open? open() (settings + connect)
                       resetBudget(mcpCallBudgetSeconds)
                       run work ── on any error: drop the connection, answer isError
```

- `context` reads `context/README.md` or one table's file from disk, never the database, and refuses a link or a
  directory. [VERIFY: src/mcp.ts:106-120]
- The serialization and reconnection. [VERIFY: src/mcp.ts:63-93]
- The connection is opened lazily, by the first call that needs it, with the settings read then.
  [VERIFY: src/cli.ts:265-270] [VERIFY: src/cli.ts:277-290]
- `describe_table` extracts the one relation with `sampleRowsShown: 0` and answers with a fixed list of fields, never
  a spread of the Table. [VERIFY: src/mcp.ts:201-208] [VERIFY: src/mcp.ts:277-302]
- `measure_join` checks every column name against the catalog before any of them reaches SQL, gives the claim basis
  "stated" only when the database declares exactly that key, then measures and decides as a full run does.
  [VERIFY: src/mcp.ts:216-247]
- `check` runs `remeasure` on the project's snapshot. [VERIFY: src/mcp.ts:126-134]
- The server stops when stdin ends or on SIGINT/SIGTERM, then closes the connection. [VERIFY: src/mcp.ts:188-194]

What the person who starts the server allows, the agent cannot change: values of categorical columns only with
`--with-samples`, and never a value of a `--hide` column. [VERIFY: src/mcp.ts:34-38] [VERIFY: src/cli.ts:582-583]

## 7. `dbtruth init` and `dbtruth doctor`

### init

```
 runInit
   ├─ dir = repository root (first directory up with .git), else cwd
   ├─ .env there? ── yes ──▶ "already exists; left as it is"
   │                 no ───▶ write the template, every line commented out
   ├─ git check-ignore --no-index .env   (warn when .gitignore does not ignore it)
   ├─ --skill ──▶ .claude/skills/dbtruth/SKILL.md, refused if present unless --force
   └─ print the next steps
```

| Step | Tag |
|---|---|
| Where it writes | [VERIFY: src/cli.ts:346-351] |
| The template | [VERIFY: src/cli.ts:295-306] |
| Never overwrites a `.env` | [VERIFY: src/cli.ts:355-356] [VERIFY: src/cli.ts:386-389] |
| The `.gitignore` check | [VERIFY: src/cli.ts:358-366] |
| The skill | [VERIFY: src/cli.ts:367-375] |
| Next steps | [VERIFY: src/cli.ts:308-326] |

### doctor

Eight checks, one line each on stderr: `ok`, `FAIL` with the fix, or `note`. The setup is ready when the checks that
gate a run pass. [VERIFY: src/doctor.ts:3-8]

| # | Check | Tag |
|---|---|---|
| 1 | Node 20 or newer | [VERIFY: src/doctor.ts:47-50] |
| 2 | Settings read and config valid | [VERIFY: src/doctor.ts:52-65] |
| 3 | A database URL is set (never printed) | [VERIFY: src/doctor.ts:67-70] |
| 4 | Connected; plain text across a network fails the check | [VERIFY: src/doctor.ts:91-104] |
| 5 | Postgres 12 or newer, read with `SELECT` since the statement guard refuses `SHOW` | [VERIFY: src/doctor.ts:105-111] |
| 6 | Read-only session proven | [VERIFY: src/doctor.ts:113-115] |
| 7 | How many relations the role can read; row level security noted | [VERIFY: src/doctor.ts:117-144] |
| 8 | The API key, by the preflight call; a missing key is a note | [VERIFY: src/doctor.ts:74-85] |

`FINDINGS.md` (finding D) shows check 7's row level security count is wrong for a role that owns a table through
membership in the owning role.

---

### Verification checklist

- [x] Every step of `run()` is tagged at the line that does it.
- [x] The variants table was checked against the conditions at `cli.ts:77-87` and `cli.ts:103`.
- [x] What each API call carries was read from `model.ts`, `contextualize.ts` and `write.ts`, not from the README.
- [x] The dry run's database access was confirmed by reading the order of `run()`: `connect` comes before the
      `dryRun` return.

# dbtruth build plan: from 0.1.8 to a product people pay for

Audience: the coding agent that implements this (Claude Code or similar) and the
maintainers who review it. Put this file at the repository root next to
`NOTES.md` and add one line to `CLAUDE.md`:

> Work from BUILD_PLAN.md. Before every task, reread section 3 (rules) and
> section 4 (quality loop). Record every iteration in PROGRESS.md.

---

## 0. How to use this document

1. Read sections 1 to 5 completely before changing any code.
2. Work the tasks in section 6 in the order given. Inside a phase, a task starts
   only when every earlier P0 task has scored 100 (section 4) or is marked
   BLOCKED with evidence.
3. Every task has the same parts: **Why**, **Build**, **Edge cases**, **Tests**,
   **Acceptance** (numbered A-items) and **Docs**. The A-items are the only
   definition of done. If an A-item is ambiguous, stop and ask; do not pick the
   easier reading.
4. Items marked **HUMAN** need an account, money, a signature or a product
   decision. The agent prepares everything around them, lists exactly what the
   human must do, and does not mark them done.
5. When this plan and the code disagree about how something works today, the
   code wins. Write the difference into `NOTES.md` and continue.
6. When this plan conflicts with a rule in section 3, the rule wins. Stop the
   task and write the conflict into `PROGRESS.md`.
7. Priorities: **P0** is the target for today, **P1** this week, **P2** after
   the paid tier exists. If the day ends before P0 is finished, stop at a task
   boundary with the suite green; never leave a half-finished task on `main`.

---

## 1. Where the project stands (verified on 2026-09-23)

Measured on a clean clone of `main` at commit `2f0e15b`, Postgres 16, Node 22:

| Check | Result |
|---|---|
| Version on npm (`dist-tags.latest`) | `0.1.8` (the Reddit post calls it "0.8") |
| `npm run typecheck` | clean |
| `npm test` against the fixture databases | 69 tests: 67 pass, 2 skipped (the live tests that need `ANTHROPIC_API_KEY`), 0 fail |
| The six test files that need no database | 35 of 35 pass |

The pipeline, as `src/cli.ts` runs it:

```
.env / env / --url -> model.preflight() -> safety.connect() (read-only proof)
  -> extract (SQL, sampled) -> fitToContext -> contextualize (model, prompt A)
  -> verify (SQL, one bounded query per claim) -> assemble (pure verdicts)
  -> write (README.md + ENTITIES.md by the model, tables/*.md rendered in code)
  -> persist (clears previous outputs, writes context/)
```

`test/structure.test.ts` pins which module may import which. Only `safety.ts`
imports `pg`, only `model.ts` imports `@anthropic-ai/sdk`.

**Already done; do not redo:** stale per-table files are removed on rerun
(0.1.6); empty claims are collapsed into one summary line and relations are
counted once (0.1.8, PR #1 by stepolan); per-table files are rendered from the
measurements without a model call (0.1.8); the sample is sized from the
estimate instead of being cut by `LIMIT` (0.1.8); join numbers separate `nulls`
from `orphans` (0.1.8); the `IN (subquery)` and correlated `EXISTS` measurements
were rewritten to read each side once (0.1.8).

**Defects found while writing this plan.** Each was reproduced on Postgres 16
in a scratch database; the numbers are real.

1. **Partitioned tables are sampled from their first partition.** Autovacuum
   analyzes leaf partitions but never the partitioned parent, so the parent's
   `pg_class.reltuples` stays `-1`. `sampleSource` treats `-1 <= sampleRows` as
   "small" and uses the plain `LIMIT` form. Reproduction: a 300,000-row table
   partitioned by year into 2024, 2025 and 2026, leaves analyzed, parent not.
   `SELECT * FROM ev LIMIT 50000` covered 2024 only; `TABLESAMPLE SYSTEM` on the
   parent covered 2024 to 2026. This is the same bias as the Reddit post, one
   level up. Fixed by T2.1.
2. **Never-analyzed tables are sampled from their oldest pages.** A table
   loaded since the last `ANALYZE` has `reltuples = -1` and `relpages = 0`, while
   `pg_relation_size` reported 1,664 pages. The plain `LIMIT 50000` read ids
   1 to 50,000 of 300,000. Fixed by T2.1.
3. **A small-integer column matches any dense key.** On the fixture,
   `order_items.quantity` (values 1 to 5) against `products.id` has a 100% hit
   rate, and five other dense single-column keys in the fixture would also score
   100%. Any such inferred claim is reported as confirmed. Addressed by T2.2.
4. **`--version` does not exist.** Commander's `.version()` is never called,
   yet external tools (HOL Guard's dbtruth rules) expect it. Fixed by T1.2.
5. **`.env` is read from the current directory only** (`readDotEnv(cwd)`), so
   in a monorepo with `.env` at the root and the command run from a package,
   the tool reports "no database URL". Fixed by T1.1.

---

## 2. Product goal and scope

**Goal.** A developer points dbtruth at a Postgres database and gets context an
agent can trust. A team keeps that context true over time: every pull request
re-measures what the context claims and says what broke. Users bring their own
model access; no customer data ever passes through a server of ours.

| Tier | What | Price |
|---|---|---|
| Free | CLI (`dbtruth`, `check`, `doctor`, `init`), MCP server, skill, the GitHub Action on public repositories | free |
| Team | the GitHub Action on private repositories: PR comment, regression gate | per team per month, HUMAN decides |

**Definition of finished for this plan (release 0.4.0):**

- A new user gets from zero to `context/` with one command from any folder of
  their repository, or gets one sentence that says exactly what to fix
  (`dbtruth doctor`).
- Sampling is unbiased on partitioned and never-analyzed tables.
- Every full run leaves `context/snapshot.json`; `dbtruth check` re-measures it
  with no model and no API key and returns an exit code a CI job can use.
- A GitHub Action runs `check` on pull requests and keeps one comment updated.
- `dbtruth mcp` lets an agent measure a join before writing it, and a skill
  tells the agent when to do so.
- The free and paid split lives in the Action only, and fails open.
- Every task scored 100 under section 4.

**Out of scope:** MySQL and MariaDB, a hosted service that connects to customer
databases, a UI, telemetry of any kind, anything that writes to a database.

---

## 3. Rules that override everything

These come from `README.md` and `NOTES.md` and are what the project is. A task
that cannot be done within them is BLOCKED, not bent.

- **R1 Never write to the user's database.** Only `safety.ts` imports `pg`.
  The only write-shaped statement stays the rolled-back read-only proof.
- **R2 One module per external SDK.** Only `model.ts` imports
  `@anthropic-ai/sdk`. The MCP SDK gets the same treatment (only `mcp.ts`), and
  `structure.test.ts` pins both.
- **R3 Hidden values never leave the database.** New outputs (snapshot, check
  report, PR comment, MCP responses, anything sent to the model) may carry only
  what `Verified` already carries: names, types, counts, rates, categorical
  values that passed the visibility rule, and query text. Minimum and maximum
  values of a column count as values: compare them inside the database and
  return only counts. (Declared non-text key columns are visible by the
  existing rule and may be read, but are still not written into outputs
  without a reason.) Every new output gets a canary test.
- **R4 No column-name matching in code to decide meaning.** The model may read
  names; the code measures. Numeric ranges, counts and types are fine; patterns
  like `_id` or `_type` are not.
- **R5 Every number lives in `config.ts`** with a comment saying what breaks if
  it is set wrong, a range in `overridable`, a `DBTRUTH_*` variable and a flag.
- **R6 stdout is data only**: JSON, or the MCP protocol in `mcp` mode. Every
  human-facing line goes to stderr.
- **R7 Every verdict carries a query a human can rerun, and its numbers.**
- **R8 Untrusted input never becomes SQL text.** Anything that comes from the
  model, a flag, a file or an MCP client is untrusted. Identifiers are used only
  after they are found in the catalog, and only through `q()` or `qualified()`.
  Values are bind parameters (`$1`), never interpolated. SQL text read from a
  file is never executed.
- **R9 No network** from the dbtruth package except the database and, during a
  full run, the Anthropic API. The GitHub Action additionally calls the GitHub
  API (comments) and, from T6.2, the license endpoint; nothing else.
- **R10 Every behavior change gets a `NOTES.md` entry**: what, why, and what was
  deliberately not done.
- **R11 Do not weaken the guard rails to make something pass** (section 4.4).

---

## 4. The quality loop: every task is scored 1 to 100

### 4.1 The score is computed, not felt

`scripts/acceptance.mjs` (built in T0.1) runs every automatable acceptance check
and prints a score per task and overall. The few A-items a script cannot judge
(for example "a newcomer can follow the quick start in five minutes") are
manual items: they count like any other A-item, but only with written evidence
in `acceptance/manual.json` and `PROGRESS.md`. Empty evidence scores zero.

### 4.2 Weights for one task

| Part | Weight | Earned when |
|---|---|---|
| Acceptance items | 50 | every A-item passes; the 50 points are split evenly over the A-items |
| Tests | 20 | a test exists for every A-item and every listed edge case, and the sabotage check (4.5) is recorded |
| Project gates | 15 | `npm run verify` is green: typecheck, full test suite, build, package smoke test |
| Docs | 10 | every file under **Docs** is updated: README, NOTES, `--help` text, CHANGELOG |
| Invariants | 5 | structure test, canary tests and stdout-cleanliness tests are green |

**Gate rule:** if a project gate or an invariant fails, the task scores at most
40, whatever else passes.

**Overall score** = the mean of all non-HUMAN task scores. A release happens only
at 100.

### 4.3 The loop, per task

1. Read the task and the rules again.
2. Write the tests for every A-item and edge case first. Run them; they must
   fail, for the reason the task describes.
3. Implement.
4. Run `npm run verify`, then `npm run acceptance -- --task <id>`.
5. Write the iteration into `PROGRESS.md` (format in 4.7).
6. Below 100: for every lost point, write the failing output, find the cause
   (not the symptom), fix it, and go back to step 4.
7. At 100: do the sabotage check, then commit with the message
   `<task id>: <title> (score 100)`.

### 4.4 Forbidden ways to raise a score

- Deleting, skipping, loosening or rewriting an existing test, unless an A-item
  explicitly changes that behavior; then the change is named in `NOTES.md`.
- Lowering a threshold, widening a range, or adding to the dependency map in
  `structure.test.ts` beyond what the task says.
- Catching an error and ignoring it; `as any`; `@ts-ignore`; `// eslint-disable`.
- Mocking the thing under test in an integration test.
- Hard-coding fixture names or numbers in `src/`.
- Marking a HUMAN item or a BLOCKED item as done.

### 4.5 The sabotage check

For every task, break the core of the implementation on purpose (revert the
fix, invert the key condition, return early), run the new tests, confirm that at
least one fails with a message that explains the problem, then restore. Record
what was broken and which test caught it. A test that stays green under
sabotage is not a test, and the task does not get its 20 test points.

### 4.6 When to stop instead of looping

Stop a task and mark it **BLOCKED** in `PROGRESS.md` when the same A-item has
failed five iterations in a row with no new information, when it needs a
decision this plan does not make, or when it conflicts with a rule. Write the
evidence and the exact question, then continue with the next task that does
not depend on it. Never report 100 for a blocked task.

### 4.7 PROGRESS.md format

```
## T1.1 .env discovery
### Iteration 3: 85/100
- Lost A4 (-10): CLI run from packages/api still says "no database URL"
  (stderr: ...). Cause: findDotEnv stops at cwd because .git is a file in a
  worktree. Next: treat a .git file as a boundary.
- Lost Docs (-5): README has no monorepo section.
### Iteration 4: 100/100
- Sabotage: made findDotEnv read only cwd; "nested package finds the root
  .env" failed with "expected ... got undefined". Restored.
- Commit: T1.1: .env discovery (score 100)
```

---

## 5. Test strategy

### 5.1 Layers

| Layer | What it proves | How |
|---|---|---|
| Unit | pure logic: config ranges, schemas, verdicts, the check diff, snapshot serialization, `.env` discovery, MCP input validation | `node --test`, no database, temp directories for file tests |
| Database integration | the whole loop on real Postgres, offline | the fixture databases plus the injectable model `Transport` (as `test/integration.test.ts` does today) |
| CLI black box | exit codes, stderr lines, stdout JSON, behavior from other working directories | spawn `tsx src/cli.ts` with a controlled `cwd` and `env`, as the existing tests do |
| Package smoke | what a user actually installs | `npm pack`, install the tarball in an empty temp directory, run the installed binary |
| MCP protocol | the server speaks MCP over stdio and nothing else | spawn `dbtruth mcp` and drive it with the SDK's client |
| GitHub Action | the action passes, fails and comments as documented | the action repository's own workflow, with a Postgres service |
| Live (opt-in) | the real model still produces claims the pipeline accepts | the two existing live tests plus one new "full run, then check", run only with `ANTHROPIC_API_KEY` |
| Version matrix | nothing depends on one Postgres or Node version | CI: Postgres 12, 14, 16, 18 and Node 20, 22 |

### 5.2 Fixtures

Existing: `fixture` (seed.sql, every deliberate problem listed at its top),
`clean` (clean.sql, nothing wrong), `scale` (300 tables). New in this plan:

- `sampling` (T2.1): a large never-analyzed table and a partitioned table whose
  parent was never analyzed.
- `polymorph` (T2.3, T2.4): a polymorphic reference with one broken branch, and
  a table whose orphans fall inside the key range.
- `fixture_template` (T3.2): an untouched copy of `fixture`, created once at
  init time by a last init file that first runs `\connect postgres` (each init
  file starts connected to `fixture`, and a database cannot be copied while a
  session is connected to it). No test ever connects to it. Tests that must
  change data create a throwaway copy with
  `CREATE DATABASE <name> TEMPLATE fixture_template` and drop it afterwards.
  Copying from `fixture` itself would fail whenever another test file holds a
  connection to it, and `node --test` runs files in parallel.

Rules for every fixture: deterministic data (`generate_series`, never
`random()`); `WITH (autovacuum_enabled = false)` on every table whose catalog
state a test depends on, so autovacuum cannot change `reltuples` mid-run; a
comment block at the top listing each deliberate problem, like `seed.sql`.
Add each new file to `docker-compose.yml` in init order and to the CI loading
step (T0.2). Do not change `seed.sql`: existing assertions count its relations.

### 5.3 Standing assertions for every new output

Every new command, file or response must be covered by tests that prove:

1. **Canary:** no value containing `canary-pii` appears in it (R3).
2. **Clean stdout:** stdout holds only the documented data (R6).
3. **No model call** where none is expected (`check`, `doctor`, `mcp`): run with
   no `ANTHROPIC_API_KEY` and with an injected transport that throws if called.
4. **Read-only:** runs as the `reader` role (SELECT only, on the `fixture`
   database) succeed with no warning.
5. **Bounded time:** each test states a time limit and asserts it.

### 5.4 Commands (added in T0.1)

```
npm run typecheck        # tsc, no emit
npm run test:unit        # tests that need no database
npm run test:db          # tests that need the fixture databases
npm test                 # everything (unchanged meaning)
npm run build            # tsc + copy prompts (+ skills from T5.2)
npm run test:pack        # scripts/pack-smoke.mjs
npm run verify           # typecheck && test && build && test:pack
npm run acceptance -- --task T1.1   # score one task
npm run acceptance       # score everything
```

Local database: `docker compose up -d --wait` (port 54329), as today.

### 5.5 Manual acceptance before each release

Run the released package against Pagila (used in NOTES.md) and, when available,
a WordPress or Discourse dump (a commenter suggested both: WordPress declares no
foreign keys, Discourse very few). Record the run time, the verdict counts and
anything false in `NOTES.md` under the release heading. Anything false is a
blocker.

---

## 6. Tasks

Overview:

| Id | Task | Priority |
|---|---|---|
| T0.1 | Verification harness and scoring script | P0 |
| T0.2 | CI for this repository | P0 |
| T1.1 | `.env` discovery up to the repository root | P0 |
| T1.2 | `--version` | P0 |
| T1.3 | `dbtruth doctor` | P0 |
| T1.4 | `dbtruth init` | P1 |
| T1.5 | README quick start and troubleshooting | P0 |
| T2.1 | Unbiased sampling without a catalog estimate | P0 |
| T2.2 | Weak-evidence note for small value ranges | P1 |
| T2.3 | Conditional relationships (polymorphic references) | P1 |
| T2.4 | Where the orphans fall | P1 |
| T3.1 | `context/snapshot.json` | P0 |
| T3.2 | `dbtruth check` | P0 |
| T3.3 | `check` reports: JSON and Markdown | P1 |
| T4.1 | GitHub Action | P1 |
| T5.1 | `dbtruth mcp` | P1 |
| T5.2 | Skill | P1 |
| T6.1 | Team section and waitlist in the README | P0 (text), HUMAN (price, form) |
| T6.2 | License check in the Action | P2 |
| T6.3 | Business setup | HUMAN |
| T7.1 | Releases 0.2.0, 0.3.0, 0.4.0 | with each phase |
| T8.1 | Statements that leave the session as they found it | P0 |
| T8.2 | Composite foreign keys measured whole | P0 |
| T8.3 | Row level security detected | P1 |
| T8.4 | What 0.4.3 left behind | P1 |
| T8.5 | The fit to the model's input: sized once, least joined dropped first | P1 |
| T8.6 | Distinct values counted without the database's collation | P1 |
| T9.1 | Accuracy measured against answer keys | P0 |
| T9.2 | The README is the short version; the rest is in docs/ | P1 |
| T9.3 | No key missing where none can be: a view or a materialized view | P0 |
| T9.4 | View definitions fingerprinted as Postgres 16 prints them | P1 |
| T9.5 | A session the server ends mid-statement is reported in the server's words | P1 |
| T9.6 | A connection that crosses the network in plain text is named | P0 |
| T9.7 | The MCP SDK and zod at versions without known advisories | P0 |
| T9.8 | Text read from the database is data, never instructions | P1 |
| T10.1 | No values sent unless asked for | P0 |
| T10.2 | `--dry-run`: the request, written, and nothing sent | P0 |
| T10.3 | A run without an API key | P0 |
| T10.4 | A role that can only read | P1 |
| T10.5 | `SECURITY.md`, the README, and trying it without a database | P1 |
| T10.6 | Release 0.5.0 prepared | P0 |
| T10.7 | What the 0.5.0 live acceptance found | P0 |
| T10.8 | Release 0.5.1 prepared | P0 |
| T11.1 | No API key: the user's coding agent as the model (`--claims`) | P0 |
| T11.2 | The README says how dbtruth differs from Schemap and semlayer | P1 |
| T11.3 | A join's orphans: the source sampled row by row, the target read whole | P0 |
| T11.4 | Release 0.5.2 prepared | P0 |
| T11.5 | `describe_table` sends no values by default; `--hide table.column` | P0 |
| T11.6 | Release 0.6.0 prepared | P0 |
| T8.8 | Small partitions sampled, not gambled on | P0 |
| T8.10 | Fan-out measured on a non-unique key | P0 |
| T12.1 | A foreign key to a partitioned table is one join | P1 |
| T12.2 | A conditional join that fans out keeps a query that reruns | P0 |
| T12.3 | A member of the owning role bypasses row level security as the owner does | P1 |
| T12.4 | A server's message that can quote a value is not passed on | P0 |
| T12.5 | A declared key whose type can hold text is not shown | P0 |
| T12.6 | A foreign key with a PERIOD is measured as the server holds it | P0 |
| T12.7 | A domain is a date by its type, not by its name | P1 |
| T12.8 | Every relation gets a file and a name of its own | P1 |
| T12.9 | The dead-table age is read from an index or a sample before every row | P1 |
| T12.10 | The README: what it shows is real, what it promises can be checked | P0 |
| T12.11 | Release 0.7.0 prepared | P0 |
| T12.12 | The README: what you get without dbtruth, and with it | P1 |
| T13.1 | An install brings the versions that were tested, and no others | P0 |
| T13.2 | A release is built in one job and published in another | P0 |
| T13.3 | Spaces around the database URL are left out | P1 |
| T13.4 | The column of a problem over two tables: a test | P2 |
| T13.5 | Release 0.7.1 prepared | P0 |
| T14.1 | The README links the Action | P2 |
| T14.2 | The README for a reader who writes no SQL | P1 |
| T14.3 | Release 0.7.2 prepared | P0 |
| T15.1 | What was measured and not said | P0 |
| T15.2 | `context/README.md` on every run, from the measurements | P0 |
| T15.3 | Spellings counted on every run, with a model or without | P1 |
| T15.4 | Every declared join is measured, whatever a model had room for or left out | P1 |
| T15.5 | The rows a join multiplies: counted without an index, said when not, watched by `check` | P0 |
| T15.6 | Release 0.7.3 prepared | P0 |
| T15.7 | A sample reaches every part of a table, or says that it does not | P0 |
| T15.8 | A join out of a table too large to read whole is measured on pages of it | P1 |

Order for today: T0.1, T0.2, T1.2, T1.1, T1.3, T1.5, T2.1, T3.1, T3.2, then the
T6.1 text. Everything after that is P1 or later.

---

### Phase 0: foundations

#### T0.1 Verification harness and scoring script (P0)

**Why.** Section 4 needs a score that a script computes.

**Build.**

- `package.json` scripts as listed in 5.4. Split the test files into
  `test:unit` and `test:db` with explicit file lists; keep `npm test` running
  all of them.
- `scripts/pack-smoke.mjs` (expects `npm run build` to have run; `verify`
  orders it that way): run `npm pack`; create an empty temp directory;
  `npm init -y`; install the tarball; run `node_modules/.bin/dbtruth --help`
  (and `--version` once T1.2 exists); list the tarball and assert it contains
  `dist/cli.js`, `dist/prompts/contextualize.md`, `dist/prompts/write.md`,
  `README.md`, `LICENSE`; assert it contains no `test/`, `src/`, `.env` or
  `context/`. When `DATABASE_URL` is set, also run `dbtruth doctor` (after
  T1.3). Exit non-zero on the first failure, naming it.
- `acceptance/checks.json`: one entry per automated check:
  `{ "task": "T1.1", "id": "A1", "part": "acceptance", "cmd": "...",
  "expectExit": 0, "expectStdout": "regex", "expectStderr": "regex",
  "timeoutSeconds": 60 }`. Parts are `acceptance`, `tests`, `gates`, `docs`,
  `invariants`; the script gives each part its weight from 4.2 and splits it
  evenly over that part's checks, so no check carries a hand-picked weight.
- `acceptance/manual.json`: the manual items per task, each with `evidence`
  (empty until filled in; empty evidence scores zero).
- `scripts/acceptance.mjs`: runs the checks for `--task <id>` or all of them,
  applies the weights and the gate rule, prints one line per check (PASS or
  FAIL, with the first 20 lines of output on failure), the task score, and the
  overall score. Exit code 0 only at 100.
- `PROGRESS.md` with the format of 4.7.

**Edge cases.** A check that hangs is killed at its timeout and fails. A task
with no checks scores 0, not 100.

**Tests.** `test/acceptance.test.ts`: a temporary checks file with one passing
and one failing check gives the expected score and names the failing check; a
failing gate caps the score at 40; a timeout fails; an empty task scores 0.

**Acceptance.**
- A1 `npm run verify` exits 0 on `main`.
- A2 `npm run acceptance -- --task T0.1` prints 100.
- A3 The package smoke test proves the prompts are inside the tarball.
- A4 With a deliberately failing check added, the score is below 100 and the
  output names that check.

**Docs.** README "Development" section: the new scripts. `NOTES.md`: why the
score is computed.

#### T0.2 CI for this repository (P0)

**Why.** "Tested" has to mean tested on every Postgres the README promises.

**Build.** `.github/workflows/ci.yml`, on push and pull request:

- matrix: Postgres `12`, `14`, `16`, `18`; Node `20`, `22`;
- a Postgres service container (`postgres:<version>`, user, password and
  database `dbtruth`/`dbtruth`/`fixture`, port `54329:5432`, a `pg_isready`
  health check);
- steps: checkout; setup-node; `npm ci`; load every fixture file with `psql` in
  compose order (service containers cannot mount init scripts); `npm run verify`.

**Edge cases.** A test that fails only on Postgres 12 is a real finding: fix it
or raise the documented minimum version in README and NOTES, never skip it.

**Tests.** The workflow itself. Sabotage: on a branch, break one assertion and
confirm CI goes red; delete the branch.

**Acceptance.**
- A1 All eight matrix cells are green on `main`.
- A2 The sabotage branch is red (link recorded in PROGRESS.md).

**Docs.** README: a CI badge. NOTES: the version matrix and why.

---

### Phase 1: onboarding without friction

#### T1.1 `.env` discovery up to the repository root (P0)

**Why.** In a monorepo `.env` sits at the root while the command runs from a
package. Today `readDotEnv(opts.cwd)` reads only the current directory, and the
user sees "no database URL" with no idea why. A README note helps; the tool
finding the file helps more.

**Build.**

- `safety.ts`: keep `readDotEnv(dir)` exactly as it is (tests use it). Add
  `findDotEnv(start: string): { path?: string; values: Record<string, string>; searched: string[] }`:
  - Walk from `start` upward. Stop at the first directory that contains `.git`
    (a directory, or a file as in worktrees and submodules): that is the
    repository root, and it is still searched.
  - If no `.git` exists anywhere above `start`, search `start` only. This keeps
    the tool from picking up an unrelated `~/.env` or `/tmp/.env`.
  - The nearest `.env` wins. Files are never merged.
  - A `.env` that exists but cannot be read is recorded in `searched` with the
    error, and the search continues.
- `cli.ts`: new option `--env-file <path>`. When given, only that file is read;
  if it does not exist, exit 1 with `--env-file <path>: no such file`.
- Precedence stays: `--url`, then the process environment, then the `.env`
  file that was found.
- When the `.env` used is not in the current directory, print to stderr, before
  the disclosure line: `reading settings from ../../.env` (a path relative to
  the current directory; never a value).
- The "no database URL" error becomes several lines: which directories were
  searched and, one per line, the three ways to fix it (`.env`, `DATABASE_URL`
  in the environment, `--url`), plus `--env-file` for a file elsewhere.
- `model.ts` `KEY_HELP`: say that dbtruth looks for `.env` in this directory and
  its parents up to the repository root.

**Edge cases.** Nested `.env` in the package and another at the root: the
package's wins. `.git` as a file. Symlinked working directories (compare real
paths). Windows drive roots (loop until `dirname(x) === x`). A `.env` with CRLF
line endings, `export` prefixes and quotes (the parser handles them; add a test
anyway). An empty `DATABASE_URL=` in `.env` means unset, as today.

**Tests.**
- Unit, temp directories: root `.git` + root `.env`, start in `root/packages/api`
  → finds the root file; `.env` in both → nearest wins; no `.git` above →
  searches `start` only and ignores a `.env` in the parent; `.git` file is a
  boundary; unreadable `.env` recorded in `searched`; precedence (environment
  beats `.env`, `--url` beats both).
- Integration: `run()` with `cwd` = `root/packages/api` inside a temp repo whose
  root `.env` holds the fixture URL, `env: {}`, fake transport → exit 2, and the
  stderr line names `../../.env`.
- CLI black box: spawned from a nested directory with no `.env` anywhere →
  exit 1, stderr lists the searched directories and the three fixes.
- `--env-file` missing → exit 1 with the message above.

**Acceptance.**
- A1 From a nested package directory, a root `.env` is found and used.
- A2 Outside a git repository, only the current directory is searched.
- A3 The nearest `.env` wins over one further up.
- A4 With no URL anywhere, the error names the searched directories and the
  fixes, and exits 1.
- A5 `--env-file` works and fails clearly on a missing file.
- A6 No value from any `.env` is ever printed (canary value in a test `.env`).

**Docs.** README quick start: a "Monorepos" paragraph ("run it from anywhere
inside the repository; dbtruth looks for `.env` up to the repository root, or
pass `--env-file`"). `--help` text for `--env-file`. NOTES entry.

#### T1.2 `--version` (P0)

**Build.** In `main()`, `.version(<version>, "-v, --version")` with the version
read at runtime from `package.json` next to the installed code
(`new URL("../package.json", import.meta.url)` works from both `src/` under tsx
and `dist/`; verify both).

**Tests.** CLI black box: `--version` prints exactly the `package.json` version
and exits 0. The package smoke test runs the installed binary with `--version`.

**Acceptance.**
- A1 `npx dbtruth --version` from the installed tarball prints the version.
- A2 The same from source under tsx.

**Docs.** README commands list.

#### T1.3 `dbtruth doctor` (P0)

**Why.** Most first-run failures are setup, not the tool. One command should
say what is wrong and how to fix it, without spending a token.

**Build.** New subcommand `doctor [--url <url>] [--env-file <path>]`, logic in a
new module `doctor.ts` (imports `safety`, `model`, `config`; add it to the
structure map, and `cli.ts` may import it). It prints one line per check to
stderr, `ok` or `FAIL` with the fix, in this order:

1. Node version at least 20.
2. Where the settings came from (the `.env` path from T1.1, or "environment").
3. `DATABASE_URL` present. Never print it, not even the host.
4. Connection: on failure, one plain sentence per common cause: connection
   refused, host not found, authentication failed, database does not exist,
   SSL required, timeout. The password must never appear, even inside a driver
   error message.
5. Server version at least 12
   (`SELECT current_setting('server_version_num')::int`; the statement guard in
   `safety.ts` admits only SELECT and WITH, so `SHOW` would be refused).
6. Read-only proof, reported exactly as the full run reports it.
7. Readable relations: how many relations the role can `SELECT`
   (`has_table_privilege`) and how many it cannot, with "measurements on those
   will be skipped".
8. `ANTHROPIC_API_KEY` present, and `model.preflight()` passes (it sends only
   the model id and costs no tokens). A missing key is not a failure; it prints
   "a full run needs ANTHROPIC_API_KEY; check and mcp do not".

Exit 0 when checks 1 to 6 pass, 1 otherwise. Add a test hook so preflight can be
replaced in tests (the injected transport already skips it; tests need both a
passing and a failing preflight).

**Edge cases.** URL with special characters in the password. A server that
accepts the connection but refuses `SET`. The `reader` role (no CREATE): the
proof passes with no warning. Relations the role cannot read.

**Tests.** Integration against the fixture: all ok as `dbtruth` and as
`reader`; wrong password (password `canary-pii-pass`: assert it appears nowhere
in stdout or stderr); non-existent database; nothing listening on the port; no
URL; key absent; preflight failing with each explained API error. Unit: Node
version check with an injected version string. No model call (5.3).

**Acceptance.**
- A1 On the fixture, doctor exits 0 and prints every check as ok.
- A2 Each listed failure produces its specific sentence and exit 1.
- A3 The password never appears in any output.
- A4 No tokens are spent: no `messages` call happens, only the models endpoint.
- A5 It runs from the installed package (package smoke test).

**Docs.** README quick start: step 2 is `npx dbtruth doctor`. Troubleshooting
table (T1.5). NOTES entry.

#### T1.4 `dbtruth init` (P1)

**Build.** New subcommand `init`:

- Finds the repository root (the T1.1 rule); outside a repository, uses the
  current directory.
- If no `.env` exists there, writes one with commented placeholders for
  `DATABASE_URL`, `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`. It never overwrites
  an existing `.env`; it says so and continues.
- If `.gitignore` does not ignore `.env`, it prints a warning with the exact
  line to add. It does not edit `.gitignore`.
- With `--skill` (after T5.2): copies the skill to `.claude/skills/dbtruth/SKILL.md`,
  never overwriting without `--force`.
- Prints the next steps: fill in `.env`, run `npx dbtruth doctor`, run
  `npx dbtruth`, add the one line to `CLAUDE.md`, and the `claude mcp add` line
  (after T5.1).

**Tests.** Temp repositories: fresh (writes `.env`); existing `.env` (untouched,
byte for byte); `.gitignore` without `.env` (warning, file untouched); outside a
repository (writes to the current directory); `--skill` twice (second refuses
without `--force`).

**Acceptance.**
- A1 `init` in a fresh repository creates `.env` and nothing else.
- A2 It never modifies an existing file.
- A3 The printed next steps are exactly the documented ones.

**Docs.** README quick start alternative: `npx dbtruth init`.

#### T1.5 README quick start and troubleshooting (P0)

**Build.** Rewrite the top of `README.md`:

1. Requirements (unchanged).
2. Quick start: put two settings in `.env` at the repository root (or run
   `npx dbtruth init`), run `npx dbtruth doctor`, run `npx dbtruth`.
3. Monorepos (T1.1).
4. Troubleshooting table: one row for every error the CLI can print, with its
   cause and fix: no database URL; could not connect (each doctor sentence);
   read-only warning; no API key; key rejected; model not found; rate limited;
   reply failed validation twice (where the raw reply is); tables skipped over
   budget (`--budget-seconds`); input trimmed to fit the model.
5. Commands: `dbtruth`, `doctor`, `init`, `check`, `mcp`, `--version`, with one
   line each (mark the ones not built yet as "coming in 0.x" until they ship).

**Tests.** A test in `test/readme.test.ts` that collects every string passed to
`opts.err`/`process.stderr` in `src/` that starts an error message and asserts
each appears in the troubleshooting table (so a new error without a row fails
the build). Keep the extraction simple: a list of error ids maintained in one
place is acceptable if the regex approach is brittle.

**Acceptance.**
- A1 Every CLI error message has a troubleshooting row (test).
- A2 Manual: a person who has never seen the tool can follow the quick start on
  the fixture in under five minutes (record the attempt in PROGRESS.md).

**Docs.** This task is docs.

---

### Phase 2: correctness, which is the product

#### T2.1 Unbiased sampling without a catalog estimate (P0)

**Why.** Defects 1 and 2 in section 1. Whenever the catalog has no estimate
(`reltuples` of `-1`, or `0` on Postgres 12 and 13), the tool takes the plain
`LIMIT` path and measures the oldest rows or the first
partition: exactly the bias the Reddit post described, reached through a
different door. Partitioned tables in production almost always have a parent
that autovacuum never analyzes, so this hits real users.

**Build.**

- `extract.ts`, `listRelations`: also read `pg_relation_size(c.oid)` for tables
  and materialized views and `current_setting('block_size')` once. For each
  partitioned parent, one more catalog statement over `pg_partition_tree(oid)`
  (Postgres 12+) returning, over leaf tables only (`isleaf` and relkind `r`):
  each leaf's `reltuples` and pages, so the rules below can tell leaves with a
  known estimate from leaves without one.
- New pure function `estimateRows(...)` (in `extract.ts`, unit-tested). An
  estimate is **unknown** when `reltuples` is `-1` (Postgres 14 and later, never
  analyzed) or when `reltuples` is `0` while the relation has pages on disk
  (Postgres 12 and 13 report `0` before the first `ANALYZE`, and any version
  does for a table analyzed while empty and loaded since). Rules, in order:
  1. A table or materialized view whose estimate is known: that value
     (unchanged behavior).
  2. A partitioned parent (always, whatever its own `reltuples` says) whose
     leaves all have a known estimate: the sum of the leaves' `reltuples`.
     Source `partitions`.
  3. A partitioned parent with some leaves whose estimate is unknown: the known
     leaves' sum, plus the unknown leaves' pages times the rows per page of the
     known leaves. With no known leaf at all, fall through to the pilot on the
     parent, whose pages are the sum of its leaves' pages (a partitioned parent
     has no storage of its own). Source `partitions`.
  4. Unknown estimate and more than zero pages: a **pilot sample**,
     `SELECT count(*) AS n FROM <relation> TABLESAMPLE SYSTEM (p) REPEATABLE (<sampleSeed>)`
     with `p = min(100, 100 * pilotPages / pages)`; rows per page
     `= n / (pages * p / 100)`; estimate `= rows per page * pages`. It goes
     through `db.query` (budgeted). Source `pilot`.
  5. Zero pages, or the pilot failed: `-1`, and the existing plain-path
     handling (including its treatment of a stale `0`) stays as the fallback.
  Views keep `-1` and the plain path.
- `schemas.ts` `Table`: optional `estimateSource: "catalog" | "partitions" | "pilot"`.
  `rowEstimate` keeps its meaning (`-1` unknown). Carry `estimateSource` into
  `TableFacts` (the `Pick` in `schemas.ts`) and set it in `assemble()` in
  `verdict.ts`, so `write.ts` can print
  "~300000 rows (estimated from a sample)" for `pilot`.
- `config.ts`: `pilotPages` (default 100, integer, minimum 1). Comment: too low
  and a table with uneven fill gives a noisy rows-per-page; too high and the
  pilot reads a large share of a mid-sized table. Add it to `overridable`.
- While in `listRelations`: also exclude `pg_temp_%` and `pg_toast_temp_%`
  schemas (temporary tables of other sessions are not the user's schema).

**Edge cases.** A partitioned table with zero partitions. Sub-partitioned tables
(`pg_partition_tree` covers every level; only leaves count). A leaf that is a
foreign table (relkind `f`: not a leaf table here; TABLESAMPLE on the parent may
fail, and the existing fallback to the plain form must still work). A table that
is huge but almost empty after a mass delete (pages high, rows low: the pilot
measures that correctly, which is the point). The pilot returning 0 rows on a
non-empty table (keep the existing "empty sample falls back" behavior). Budget
exhausted before the pilot (estimate stays `-1`, plain path, as today).

**Tests.** New fixture `test/fixtures/sampling.sql` creating database
`sampling`, loaded after the existing files:

- `fresh_big` with `autovacuum_enabled = false`, 300,000 rows inserted after
  the last `ANALYZE`, a `batch` column and a `status` column whose value
  `introduced_late` appears only in the last 5% of rows.
- `ev`, partitioned by year into three leaves (all with
  `autovacuum_enabled = false`), 300,000 rows, a `kind` column whose value
  `only_2026` exists only in the 2026 leaf; `ANALYZE` on the three leaves only.

Assertions:
- `extract()` on `sampling`: `fresh_big.rowEstimate` within 20% of 300,000 with
  source `pilot`; `ev.rowEstimate` within 20% with source `partitions`. These
  must hold on every Postgres in the CI matrix, which covers both the `-1` and
  the `0` form of an unknown estimate.
- The categorical `values` of `fresh_big.status` include `introduced_late`, and
  those of `ev.kind` include `only_2026`. Before the fix both are missing; that
  is the failing test to write first.
- Two runs give the same estimate and the same values (determinism).
- `sampleSource` for both tables is the `TABLESAMPLE` form.
- Unit tests for `estimateRows` covering every rule and edge case above.
- The existing fixture assertions (hit 0.88, 60 orphans, overlap 0.875, ...)
  are unchanged.

**Acceptance.**
- A1 A never-analyzed large table is sampled across its whole file.
- A2 A partitioned table whose parent was never analyzed is sampled across all
  partitions.
- A3 The estimate source is recorded and shown in the per-table file.
- A4 `pilotPages` is a validated tunable with its comment.
- A5 All existing tests pass unchanged.

**Docs.** NOTES section for the release, with the reproduction numbers from
section 1. README "How it works": one sentence on how size is estimated.

#### T2.2 Weak-evidence note for small value ranges (P1)

**Why.** Defect 3. A column with small integer values matches every dense key,
so the hit rate alone cannot tell a real inferred join from a coincidence. The
NOTES rejected two remedies with good reasons (a second sample does not help,
because the coincidence is in the data; a sweep over every compatible target
multiplies statements and reports joins nobody claimed). This task does
neither: it measures how many other keys the same values would fit, and says
so. The verdict does not change; the wording does.

**Build.**

- Applies only to relationships with basis `inferred`, verdict `confirmed`, and
  an integer-typed from-column. Declared foreign keys are enforced by Postgres
  and are skipped. Add `isIntegerType(type)` to `safety.ts`
  (`smallint`, `integer`, `bigint`; do not change `typeFamily`).
- Candidate keys, computed once per run and only when at least one claim
  qualifies: every other relation with a single-column integer primary key and
  a known `rowEstimate > 0`, capped at `weakEvidenceMaxCandidates`. For each:
  `SELECT min(pk) AS lo, max(pk) AS hi FROM <relation>` (an index lookup on the
  primary key; primary key values are visible by the existing rule). A key is
  **dense** when `rowEstimate >= denseKeyShare * (hi - lo + 1)`.
- Per qualifying claim, one statement that compares inside the database and
  returns a count only, never the from-column's own minimum or maximum (R3):
  ```sql
  SELECT count(*) AS also_fits
    FROM (VALUES ($1::numeric, $2::numeric), ($3::numeric, $4::numeric)) k(lo, hi),
         (SELECT min(col) AS lo, max(col) AS hi FROM <same sampled source>) f
   WHERE k.lo <= f.lo AND k.hi >= f.hi
  ```
  with the dense candidates' ranges as parameters (excluding the claimed
  target). The stored query text lists the candidate relation names in a
  comment so a human can rerun it (R7).
- Numbers added to the measurement: `alsoFits`, `candidates`.
- `write.ts` `tableFile`: for such a claim with `alsoFits > 0`:
  `confirmed, 100.0% of 1200 sampled rows match (inferred; the same values would
  also match 5 other keys, so the match alone does not prove this join)`.
- `prompts/write.md`: a relationship with `alsoFits > 0` is not stated as fact;
  it is listed as inferred with that reason.
- CLI summary: `3 confirmed (1 on weak evidence)`. Exit codes unchanged.
- `config.ts`: `denseKeyShare` (default 0.9, range 0 to 1; too low: sparse keys
  count as covering and flag real joins; too high: a key with a few deleted rows
  stops counting) and `weakEvidenceMaxCandidates` (default 50, integer, minimum
  0; 0 disables the check; too high: many small queries on huge schemas).

**Edge cases.** Budget exhausted: no `alsoFits`, and nothing is claimed either
way. A candidate with a null `min` (empty) is skipped. Negative ids. `bigint`
keys beyond 2^53: keep `lo` and `hi` as the strings node-postgres returns, pass
them back as `numeric` parameters, and compute the span for the density test in
SQL (`(max(pk) - min(pk) + 1)::float8`), never by subtracting in JavaScript.

**Tests.** Integration on `fixture` with a canned inferred claim
`order_items.quantity -> products.id`: verdict `confirmed`, `alsoFits = 5`
(customers, orders, order_items, vehicles, products_legacy; `events` has a
composite key and `cars` is empty). The stated `order_items.order_id -> orders.id`
gets no annotation. No number named `lo`, `hi`, `min` or `max` appears in any
measurement (R3). Canary. Unit tests for density and candidate selection.

**Acceptance.**
- A1 The fixture's quantity claim is annotated with `alsoFits = 5`.
- A2 Declared foreign keys are never annotated.
- A3 No minimum or maximum of a claimed column leaves the database.
- A4 The per-table file and the README never state an annotated claim as fact.

**Docs.** NOTES: why this is not a second sample and not a sweep. README "How it
works": one sentence.

#### T2.3 Conditional relationships for polymorphic references (P1)

**Why.** A column such as `commentable_id` points at different tables depending
on `commentable_type`. Measured unconditionally, the match rate splits across
targets and a consistent relationship falls under the 50% bound, or a
coincidence shows 100% (the first live run did the latter). NOTES lists the
conditional join claim as the allowed, name-free fix that was postponed; a
commenter on Reddit hit exactly this with Rails-style schemas.

**Build.**

- `schemas.ts` `RelationshipSchema`: optional
  `when: { column: string, equals: string }`: "from.column refers to to.table
  only where from[when.column] = when.equals". `relationshipId` appends
  `[column=value]` so each branch is its own claim.
- `prompts/contextualize.md`: replace the paragraph that sends polymorphic
  references to a suspicion of kind `other`. New rule: when a column's target
  depends on a categorical sibling column whose values are listed, propose one
  relationship per value with `when`; when the values are not visible, keep the
  old suspicion.
- `safety.ts` `querySampled`: accept bind parameters alongside the statement
  builder.
- `verify.ts` `measureRelationship`: when `when` is set, check that the column
  exists (else unverifiable), then filter the sampled source:
  `(SELECT * FROM <source> w WHERE w.<q(column)>::text = $1)`. The value is a
  bind parameter, never text in the SQL (R8). The stored query ends with a
  comment `-- $1 = '<value>'` so it can be rerun (R7); that comment is display
  only and is never executed.
- `write.ts`: the edge reads `comments.commentable_id -> photos.id when commentable_type = 'photo'`.
- `prompts/write.md`: how to present branches (per branch verdict, never merged).

**Edge cases.** A branch with no rows in the sample (`empty`). A discriminator
value containing quotes or SQL. A discriminator that is not text (compare as
text, as above). The model proposing a `when` on a relationship that is not
polymorphic (it is simply measured).

**Tests.** New fixture `test/fixtures/polymorph.sql`, database `polymorph`:
`posts` (ids 1 to 100), `photos` (ids 1 to 40), and
`comments(id integer primary key, commentable_type text, commentable_id integer)`
with ids 1 to 480: 300 `post` rows with `commentable_id = 1 + i % 100` (all
valid) and 180 `photo` rows with `commentable_id = 1 + i % 60`, so each photo id
from 1 to 60 appears exactly three times and ids 41 to 60 do not exist
(120 of 180 match, 66.7%). Canned claims:

- `comments.commentable_id -> posts.id when commentable_type = 'post'`: confirmed, 100%.
- `comments.commentable_id -> photos.id when commentable_type = 'photo'`: broken, 66.7%.
- The unconditional `comments.commentable_id -> posts.id`: 100% (the photo ids
  1 to 60 happen to exist in `posts`), which documents why the conditional form
  exists. Once T2.2 is in place this claim carries `alsoFits >= 1`, because
  `comments.id` (1 to 480, dense) covers the values 1 to 100.
- A claim whose `equals` is `x'; DROP TABLE posts; --`: `empty`, and `posts`
  still exists afterwards.
- The stored query contains `$1` and not the literal value outside the comment.

**Acceptance.**
- A1 Each branch gets its own verdict with the right numbers.
- A2 The discriminator value is always a bind parameter.
- A3 The per-table file shows each branch with its condition.
- A4 The NOTES "Known limits" entry about unconditional joins is updated.

**Docs.** NOTES, README "How it works", the prompt change recorded in NOTES.

#### T2.4 Where the orphans fall (P1)

**Why.** A commenter asked to separate genuinely optional references from a
real data problem. Nulls are already counted apart from orphans. What is still
missing is the shape of the orphans: values above the highest target key look
like another sequence or parents that were never loaded; values inside the key
range look like deleted parents. The fix for each is different.

**Build.**

- Only when the from-column and the target column are integer-typed and the
  target column leads the target's primary key (so the target's min and max are
  index lookups). In the keyed branch of the join statement add, computed in the
  database and returned as counts only (R3):
  `count(*) FILTER (WHERE <orphan> AND col > (SELECT max(to) FROM <target>)) AS orphans_above`
  and the same with `min` and `<` as `orphans_below`.
- Numbers: `orphansAbove`, `orphansBelow`. In-range orphans are
  `orphans - orphansAbove - orphansBelow`; do not store a third number.
- `write.ts` broken line, factual only: `60 orphans, all above the highest
  customers.id` or `12 orphans, all inside the customers.id range` or the split.
  Advice belongs to prompt B; add a line to `prompts/write.md` explaining what
  each shape usually means and that it is a hint, not a proven cause.

**Tests.** On `fixture`: `orders.customer_id -> customers.id` has
`orphansAbove = 60`, `orphansBelow = 0` (verified by hand for this plan). On
`polymorph`, add `accounts` with ids 1 to 50 except 10 to 19 (never inserted,
as if deleted) and `invoices` with 200 rows, `account_id = 1 + i % 50`: 40
orphans, all inside the range, so `orphansAbove = 0` and `orphansBelow = 0`.
Canary. Existing numbers unchanged.

**Acceptance.**
- A1 Both shapes are measured correctly on the fixtures.
- A2 Only counts leave the database.
- A3 The per-table file states the shape without claiming a cause.

**Docs.** NOTES entry; the README fixture output is regenerated at release.

---

### Phase 3: snapshot and `dbtruth check`, the core of the paid tier

#### T3.1 `context/snapshot.json` (P0)

**Why.** `check` needs to know what the context claimed and what was measured,
in a file that lives in git next to the markdown. Most of it already exists as
`Verified`; it has to be written down, stably.

**Build.**

- `schemas.ts`: `SnapshotSchema` (zod) and its type:

  ```json
  {
    "snapshot": 1,
    "tool": "dbtruth",
    "toolVersion": "0.3.0",
    "database": "fixture",
    "serverVersionNum": 160000,
    "measuredWith": {
      "sampleRows": 50000, "sampleOversample": 3, "sampleSeed": 1, "pilotPages": 100,
      "join": { "confirmed": 0.95, "broken": 0.5 }, "staleAfterDays": 90,
      "duplicateOverlap": 0.7, "categoricalMaxDistinct": 50,
      "categoricalMaxValueLength": 30, "denseKeyShare": 0.9
    },
    "schema": {
      "fingerprint": "sha256:<hex of the canonical schemaOnly() JSON>",
      "relations": [ { "name": "orders", "kind": "table", "columns": [["id", "integer"], ["customer_id", "integer"]] } ]
    },
    "claims": { "...": "exactly Verified.claims" },
    "verdicts": { "...": "exactly Verified.verdicts" }
  }
  ```

  Keys present only once their task has landed (for example `pilotPages` after
  T2.1) are optional in the schema.
- New module `snapshot.ts` (imports `schemas`, `config`; add to the structure
  map): `toSnapshot(verified, extract, cfg, meta)`, `serialize(snapshot)` and
  `parseSnapshot(text)`.
- **Stable output:** keys sorted at every level; relationships and suspicions
  sorted by claim id; relations sorted by name; two spaces of indentation;
  trailing newline. **No timestamp**, so a rerun on an unchanged database
  produces a byte-identical file and git shows only real changes.
- `cli.ts` adds `context/snapshot.json` (the serialized snapshot) to the files
  map it hands to `persist`, so `write.ts` does not need to import
  `snapshot.ts`. In `write.ts`, add `snapshot.json` to `previousOutputs` so it is
  replaced on every run. A failure to write it is reported like any other file.
- `cli.ts`: read `SELECT current_setting('server_version_num')::int` once
  through `db.catalog` (not `SHOW`, which the statement guard refuses).
- `schema.relations` lists every relation the catalog returned, including those
  skipped over budget or dropped to fit the model (marked `"examined": false`),
  and excludes partitions, which their parent stands for. Otherwise `check`
  would report a skipped relation as "not in the context".

**Edge cases.** Claim text containing unicode or newlines (JSON handles it).
A relation whose name needs quoting. A run where contextualize produced no
claims (the snapshot still has the schema, so `check` can detect staleness).

**Tests.** Offline full run on `fixture`: the snapshot exists and validates;
two runs whose canned claims come in different orders produce byte-identical
files; canary absent; `parseSnapshot` rejects wrong versions, missing fields and
files over the size limit (T3.2); the fingerprint changes when a column is
added in a throwaway copy of `fixture_template` and does not change otherwise.

**Acceptance.**
- A1 Every full run writes a valid snapshot.
- A2 The snapshot is byte-stable for the same database and claims.
- A3 It carries nothing that `Verified` does not already carry (canary).

**Docs.** README "Giving it to your agent": commit `context/snapshot.json` too.
NOTES entry.

#### T3.2 `dbtruth check` (P0)

**Why.** This is what a team pays for: every pull request re-measures what the
context says, with no model and no API key, and fails the build when the data
contradicts it.

**Build.**

- Subcommand `check [--snapshot <path>] [--fail-on regression|change|never] [--url] [--env-file]`.
  Default snapshot `context/snapshot.json` relative to the current directory.
- Flow: settings (T1.1) → read and validate the snapshot → `safety.connect` →
  catalog read of every relation (for staleness) → profile only the relations
  the claims name → `verify(db, cfg, extract, snapshot.claims)` → `assemble` →
  `diff(snapshot, fresh)` → report. Add `extractRelations(db, cfg, names, opts)`
  to `extract.ts` for the targeted profile, with `samples: false` (statistics
  and sizes, no value lists, no shown rows); T5.1 reuses it.
- **No model.** `check` never constructs the model and never imports
  `model.ts`; `structure.test.ts` pins that `check.ts` and `snapshot.ts` do not
  import it, and a test runs `check` with no key and a transport that throws.
- **Comparable measurements.** The measurement settings come from
  `snapshot.measuredWith`, not from the current defaults, so a changed default
  in a new release cannot flag a regression. Operational settings (budget,
  statement timeout) still come from config and flags. When `measuredWith`
  differs from the current defaults, print one note.
- **The snapshot is untrusted input** (a pull request can edit it; R8): at most
  10 MB; validated by the zod schema before use; the stored `measurement.query`
  strings are never executed. SQL is always rebuilt from the claims by
  `verify.ts`, where every table and column must exist in the fresh extract.
  A claim naming something that does not exist is reported as stale.
- New module `check.ts` (imports `schemas`, `config`, `extract`, `verify`,
  `verdict`, `snapshot`; never `model`): `remeasure(db, cfg, snapshot)` runs the
  flow above so both `cli.ts` and `mcp.ts` can use it, and `diff()` is a pure
  function that returns a `CheckReport`. Classification per claim id:

  | Old → new | Class | Fails with `regression` | Fails with `change` |
  |---|---|---|---|
  | relationship confirmed → broken | regression | yes | yes |
  | relationship confirmed or broken → rejected | regression | yes | yes |
  | suspicion rejected → confirmed (new problem) | regression | yes | yes |
  | claim names a table or column that no longer exists | stale | yes | yes |
  | relation in the database that the snapshot does not have | stale | yes | yes |
  | relationship broken → confirmed; suspicion confirmed → rejected | improved | no | yes |
  | same status, hit rate moved by at least `checkHitRateTolerance` | drift | no | yes |
  | measured before, unverifiable now (timeout, budget) | not measured | no | no |
  | anything → empty, or empty → anything | changed | no | yes |
  | same status, same band | unchanged | no | no |

  "not measured" never fails a build: a slow database must not block merges.
  It is always reported.
- Exit codes: 0 pass; 2 fails under `--fail-on`; 1 could not run (no snapshot,
  invalid snapshot, snapshot from a newer dbtruth, no database).
- Human report on stderr: one line per regression and stale item, then counts
  per class, then the fix: `run npx dbtruth and commit context/`.
- `config.ts`: `checkHitRateTolerance` (default 0.01, range 0 to 1). Comment: too
  low and normal growth flags drift on every pull request; too high and a slow
  decay goes unnoticed.

**Edge cases.** An empty snapshot (no claims): only staleness is checked. A
database renamed (the name differs from the snapshot: note, not a failure). A
column type change on a claimed column (the fingerprint differs; the claim is
re-measured; the text fallback handles type mismatches). Claims that were
`empty` because a table had no rows and now it has rows (changed).

**Tests.** Unit: `diff()` for every row of the table above, plus unknown
statuses and a snapshot with duplicate ids. Integration (each in its own
throwaway copy of `fixture_template`, dropped afterwards):

1. Unchanged database: full offline run, then `check` → exit 0, every status
   equal, every hit rate identical (`REPEATABLE` sampling).
2. Regression: drop the foreign key `order_items_order_id_fkey` and move every
   fifth `order_id` out of range → `order_items.order_id -> orders.id` goes
   confirmed → broken, exit 2, and the stderr line names the claim and both hit
   rates.
3. Stale: drop `cars` → stale claims, exit 2. Add a table → stale "not in the
   context", exit 2.
4. Improvement: insert the 60 missing customers (the ids the orphan orders
   point at; the orphan orders cannot be deleted because `order_items`
   references every order) → broken → confirmed, exit 0, reported.
5. `--fail-on never` → exit 0 with the regressions still reported;
   `--fail-on change` → drift and improvements fail.
6. No snapshot → exit 1 with `no context/snapshot.json: run npx dbtruth first`.
   Invalid JSON, wrong shape, `snapshot: 99`, 11 MB file → exit 1 with a
   specific message each.
7. Hostile snapshot: a claim whose table is `orders"; DROP TABLE customers; --`
   and a verdict whose query is `SELECT pg_sleep(60)` → the claim is stale, the
   run finishes in seconds, and `customers` still exists.
8. No API key and a throwing transport → still exit 0 on the unchanged copy.
9. Canary absent from every output; stdout clean without `--json`.
10. Runs as the `reader` role.
11. Time: `check` on `fixture` finishes in under 5 seconds.

**Acceptance.**
- A1 Unchanged database: exit 0 with identical numbers.
- A2 Every classification row behaves as the table says (unit and integration).
- A3 No model, no API key, no network (R9).
- A4 A hostile snapshot cannot run SQL or reach anything outside the claims.
- A5 Exit codes as specified.

**Docs.** README section "Keeping context true: dbtruth check" with the exit
codes and the table above in short form. NOTES entry, including why stored
queries are never executed.

#### T3.3 `check` reports: JSON and Markdown (P1)

**Build.**

- `--json`: the `CheckReport` on stdout (zod schema exported, `report: 1`
  version field). Nothing else on stdout.
- `--markdown <path>`: writes a pull request comment body to that path. It
  starts with the marker `<!-- dbtruth-check -->`, then one summary line
  (`dbtruth: 1 regression, 1 stale, 12 unchanged`), then a table of regressions
  and stale items (claim, before, after, hit rates), then a collapsed
  `<details>` block for drift and improvements, then the fix line. At most 50
  rows, then "and N more".
- Both formats contain only names, statuses, counts and rates (R3).

**Tests.** Snapshot tests of the Markdown for a fixed report; the JSON validates
against its schema; canary; row cap; the marker is the first line.

**Acceptance.**
- A1 `--json` output validates and stdout has nothing else.
- A2 The Markdown matches the documented structure and stays under the row cap.

**Docs.** README: both flags with an example comment.

---

### Phase 4: the GitHub Action

#### T4.1 GitHub Action (P1)

**Why.** Teams do not run a CLI by hand on every pull request. The Action is the
thing a team installs, sees in every pull request, and later pays for.

**Build.**

- A separate public repository `dbtruth-action`, because GitHub Marketplace
  expects one action per repository with `action.yml` at its root (confirm the
  current Marketplace requirements when publishing).
- `action.yml`, a composite action, every step `shell: bash`:
  - inputs: `database-url` (required), `working-directory` (default `.`),
    `fail-on` (`regression`), `comment` (`on-change`, or `always`, `never`),
    `dbtruth-version` (pinned to the release that ships `check`), `license-key`
    (empty; used from T6.2).
  - outputs: `result` (`pass`, `fail`, `error`, `skipped`), `regressions`,
    `stale`.
  - steps: set up Node (the current major of `actions/setup-node`, pinned by
    commit SHA like every third-party action); if `database-url` is empty, print
    a notice that the secret is not available (a pull request from a fork) and
    finish with `result=skipped` and exit 0; run
    `npx -y dbtruth@<version> check --fail-on <fail-on> --json --markdown "$RUNNER_TEMP/dbtruth.md" > "$RUNNER_TEMP/dbtruth.json"`
    with `set +e`, keeping the exit code; parse the JSON for the outputs; post
    or update the comment; exit with the kept code (2 becomes a failed job, 1
    becomes `error`).
  - comment script `scripts/comment.sh`: on `pull_request` events only; find an
    existing comment whose body starts with `<!-- dbtruth-check -->` through
    `gh api .../issues/<number>/comments --paginate`; update it with PATCH, or
    create one; `on-change` skips creating a comment when everything is
    unchanged but still updates an existing one to the all-clear text.
- Example workflow in the dbtruth README:

  ```yaml
  name: dbtruth
  on: pull_request
  permissions:
    contents: read
    pull-requests: write
  jobs:
    check:
      runs-on: ubuntu-latest
      steps:
        - uses: actions/checkout@<sha>
        - uses: FilipKalcic1/dbtruth-action@v1
          with:
            database-url: ${{ secrets.DBTRUTH_DATABASE_URL }}
  ```

- Security guidance in both READMEs, stated plainly: the secret should be a
  read-only role on a replica or staging database, never an owner role on
  production; use `pull_request`, never `pull_request_target` with a checkout of
  the pull request's code; forks get no secrets and are skipped by design.
- Main repository: `scripts/make-fixture-snapshot.mjs` runs `run()` on the
  fixture with the canned transport and writes `context/snapshot.json`, so the
  action's tests have a snapshot without a model.

**Edge cases.** `gh` missing on a self-hosted runner (fail with a clear
message, only when commenting). A comment longer than GitHub's limit (T3.3's
row cap keeps it short; assert the byte size). A workflow without
`pull-requests: write` (comment step prints the permission to add and does not
fail the job). `check` exit 1 (`error`: fail the job, comment says the check
could not run and why).

**Tests.** In `dbtruth-action`, `.github/workflows/test.yml` with a Postgres
service loading the fixture SQL vendored at the pinned dbtruth tag, and the
snapshot from `make-fixture-snapshot.mjs` committed under `test/`:

- pass: unchanged database → `result=pass`, exit 0;
- fail: apply `test/regress.sql` (the T3.2 regression) → `result=fail`, job step
  failed (checked with `continue-on-error` and an assertion step);
- skipped: empty `database-url` → `result=skipped`, exit 0;
- error: wrong password → `result=error`, and the password is absent from the
  log;
- `comment.sh` unit test with a fake `gh` on `PATH` that records calls: creates
  once, updates on the second run, never creates two.

Manual (record links in PROGRESS.md): on a real test pull request in the action
repository, push twice and confirm one comment that updates.

**Acceptance.**
- A1 The four automated scenarios pass in the action repository's CI.
- A2 One comment per pull request, updated in place.
- A3 Forks are skipped without failing.
- A4 The database password never appears in logs or comments.

**Docs.** Action README (inputs, outputs, permissions, security, example);
dbtruth README "CI" section; Marketplace listing text (HUMAN publishes).

---

### Phase 5: agent integration without an API key

#### T5.1 `dbtruth mcp` (P1)

**Why.** An agent inside Claude Code or Cursor can ask dbtruth to measure a join
before writing it. No model call happens on our side, so the user needs no
separate API key and pays nothing extra: the agent's own subscription does the
thinking, dbtruth does the measuring.

**Build.**

- Dependency: `@modelcontextprotocol/sdk`, pinned to an exact version (1.30.1
  was current on 2026-09-23; use the then-current stable). New module `mcp.ts`,
  the only importer of that SDK (R2, pinned in `structure.test.ts`).
- Subcommand `mcp [--url] [--env-file] [--project <dir>]`: stdio transport.
  Settings are discovered from `--project` or else the working directory the
  client starts the server in (T1.1). Server name `dbtruth`, version from
  `package.json`.
- stdout carries the MCP protocol and nothing else (R6): every log line goes to
  stderr; a test fails if any other byte reaches stdout.
- One database connection, opened on the first tool call that needs it, reused,
  closed on exit and on SIGINT and SIGTERM. Tool calls that touch the database
  run one at a time. Add `resetBudget(seconds)` to `Db` in `safety.ts` so each
  call gets its own budget (`mcpCallBudgetSeconds` in config, default 20; too low:
  measurements on big tables are skipped; too high: an agent waits on a slow
  call).
- Reuse `extractRelations` from T3.2 so each call profiles only the relations
  it names (a whole-database extract per call would be slow on large schemas).
- Tools (descriptions written for an agent, stating when to use each):
  - `context { table?: string }`: returns `context/README.md`, or
    `context/tables/<table>.md` (path through `confine()`), from disk, no
    database. If `context/` does not exist, says to run `npx dbtruth`.
  - `describe_table { table: string }`: key, foreign keys, size estimate and
    source, and per column: type, null rate, distinct count, and values only
    when the visibility rule allows (R3).
  - `measure_join { from_table, from_column, to_table, to_column, when_column?, when_equals? }`:
    builds a one-claim `Claims` object and runs the same `verify` and `decide`
    as a full run, with the same settings. Returns status, the numbers, the
    query, and one sentence: confirmed (an inner join keeps the sampled rows),
    broken (use LEFT JOIN or filter the orphans on purpose, with counts),
    rejected (not a relationship), empty or unverifiable (the reason).
  - `check {}`: runs T3.2 against `context/snapshot.json` and returns the
    report.
- Every input validated with zod; table and column names must exist in the
  catalog before any SQL is built (R8); unknown names return `isError` with the
  closest existing names (names are schema, not data).

**Edge cases.** Tool call before `.env` exists (clear error, server stays up).
Database unreachable (error per call; the server does not exit). The schema
changing during a session (catalog read on every call). Two tool calls at once
(serialized). Windows (`npx` launched through `cmd /c` by the client; document
it).

**Tests.** Spawn `tsx src/cli.ts mcp` and drive it with the SDK's `Client` and
`StdioClientTransport`:

- `listTools` returns exactly the four tools with their input schemas;
- `measure_join` for `orders.customer_id -> customers.id` on `fixture` returns
  broken with hit 0.88 and 60 orphans, the same numbers as a full run;
- unknown table or column → `isError`; in an in-process test of the exported
  tool handlers, a recording wrapper around the `Db` interface shows that no
  statement was issued (a spawned server cannot be given a test double);
- names containing quotes and semicolons → rejected by the catalog lookup;
- `when_equals` with SQL in it → bound parameter, `empty`;
- `describe_table customers` → `email` hidden, canary absent from every
  response of every tool;
- `context` before and after an offline full run;
- `check` → pass on the unchanged fixture;
- no `ANTHROPIC_API_KEY` in the environment; every stdout line parses as
  JSON-RPC; SIGTERM mid-call leaves no open connection (check
  `pg_stat_activity` for `application_name = 'dbtruth'`);
- the installed package starts `dbtruth mcp` (package smoke test).

**Acceptance.**
- A1 The four tools work against the fixture with the numbers of a full run.
- A2 No hidden value in any response (canary), no model call, no API key needed.
- A3 Untrusted input never becomes SQL text.
- A4 stdout is protocol only.

**Docs.** README "Use it from your agent":
`claude mcp add --transport stdio dbtruth -- npx -y dbtruth mcp` (all options go
before the server name; `--` separates the server's own command), a project
`.mcp.json` example, and a Cursor example. Verify the exact syntax against the
current Claude Code and Cursor documentation when writing it. NOTES entry.

#### T5.2 Skill (P1)

**Why.** The MCP server gives the agent tools; the skill tells it when to use
them. It is also how people discover dbtruth inside their agent.

**Build.**

- `skills/dbtruth/SKILL.md` in the repository, added to `files` in
  `package.json` and copied by the build. Draft text in Appendix D. Keep it under
  5,000 characters.
- `dbtruth init --skill` installs it to `.claude/skills/dbtruth/SKILL.md` (T1.4).
- Verify the current skill format (frontmatter fields, folder layout) against
  the official Claude Code documentation before release.

**Tests.** Frontmatter parses; `name` equals the folder name; description
present and under 1,024 characters; body under 5,000 characters; every tool
name the skill mentions exists in the MCP server's tool list (read from
`mcp.ts` or by listing tools), so the two cannot drift apart; the file is in the
tarball.

**Acceptance.**
- A1 The skill installs with `init --skill` and is in the package.
- A2 It names only tools that exist.
- A3 Manual: in Claude Code with the MCP server added, asking "write a query
  joining orders to customers" leads the agent to read context or call
  `measure_join` before answering (record the transcript excerpt).

**Docs.** README "Use it from your agent": the skill.

#### T5.3 Optional, only if offered: a Claude Code backend for the model calls (P2)

stepolan offered a `DBTRUTH_BACKEND=claude-code` transport that sends the two
model calls through `claude -p`, billed to the user's own Claude subscription.
`Transport` is already injectable, so it fits in `model.ts`. Accept it only as a
pull request, opt-in by environment variable, with a README note that it is for
personal, local use (his own caveat about Claude Code's usage terms), and with
tests using a fake `claude` binary on `PATH`.

---

### Phase 6: the paid tier

#### T6.1 Team section and waitlist in the README (P0 text; HUMAN price and form)

**Build.** A short README section after "CI": what the Team tier is (the Action
on private repositories, pull request comments, the regression gate), what stays
free forever (CLI, `check`, `doctor`, `init`, `mcp`, the skill, the Action on
public repositories), the promise that no database content ever passes through
a server of ours, `PRICE_TBD` as a placeholder, and a link placeholder
`WAITLIST_URL`.

**HUMAN.** Decide the price. Create the waitlist form (email only). Replace both
placeholders.

**Acceptance.**
- A1 The section exists with both placeholders, or with real values once the
  human provides them.
- A2 Nothing in the text promises a feature that is not built or planned here.

#### T6.2 License check in the Action (P2)

**Build.**

- Only when the repository is private (`github.event.repository.private`).
  Public repositories never need a key.
- `scripts/license.sh` in `dbtruth-action`: sends the `license-key` input and the
  repository id (nothing else, and never any database content) to the chosen
  provider's license validation endpoint with a 5-second timeout. HUMAN chooses
  the provider in T6.3; Lemon Squeezy and Polar both document license-key
  validation APIs, so verify the current API when implementing.
- Valid: continue. Invalid or expired: fail the job with one sentence and the
  purchase link. Timeout, network error or a 5xx answer: print a warning and
  continue. **Fail open**: an outage on our side must never block a customer's
  merge.
- The CLI, `check` and `mcp` never check a license (R9).

**Tests.** A small fake license server started inside the action's test
workflow: valid, invalid, expired, timeout, 500, and a public repository (no
call made).

**Acceptance.**
- A1 Every scenario behaves as described.
- A2 Only the key and the repository id are sent.

**Docs.** Action README "Private repositories". NOTES entry for the R9
exception.

#### T6.3 Business setup (HUMAN)

The agent prepares a checklist in `PROGRESS.md`; a person does these:

1. Choose a merchant of record that handles VAT for customers worldwide and
   issues license keys (for example Lemon Squeezy, Paddle or Polar; compare
   fees and license-key support at the time).
2. Register the business and the tax setup with an accountant (Croatia).
3. Create the product and the price; set the waitlist and purchase links.
4. Terms of service and a privacy page that says no data is collected.
5. Publish the Action on GitHub Marketplace; publish npm releases with 2FA.
6. A support email address.

---

### Phase 7: releases

#### T7.1 Releases 0.2.0, 0.3.0 and 0.4.0 (with each phase)

| Release | Contains |
|---|---|
| 0.2.0 | T1.1 to T1.5, T2.1 (and T2.2 to T2.4 if done) |
| 0.3.0 | T3.1 to T3.3; `dbtruth-action` v1 (T4.1) |
| 0.4.0 | T5.1, T5.2; T6.2 when the paid tier opens |

**Checklist for every release** (each step recorded in PROGRESS.md):

1. `npm run verify` green locally and on every CI matrix cell.
2. `npm run acceptance` prints 100 for every task in the release.
3. `npm pack --dry-run` lists `dist/`, `dist/prompts/`, `skills/` (from 0.4.0),
   `README.md`, `LICENSE`, and nothing from `src/`, `test/` or `context/`.
4. `CHANGELOG.md` entry (create the file at 0.2.0) and a `NOTES.md` section.
5. README fixture output regenerated from a live run (NOTES says the pasted
   output predates 0.1.8). Needs `ANTHROPIC_API_KEY`: HUMAN if the agent has
   none.
6. Version bump, tag `v<version>`, GitHub release notes.
7. `npm publish` (HUMAN, 2FA).
8. Smoke test of the published package in an empty directory:
   `npx -y dbtruth@<version> --version`, `doctor` against the fixture, and from
   0.3.0 `check` against the committed fixture snapshot.
9. Manual acceptance (section 5.5) recorded in NOTES.


### Phase 8: releases 0.4.4 and 0.5.0, what the audit after 0.4.2 found

An audit of 0.4.2 on real measurements (`NOTES.md`, "After 0.4.2 was
published") found three things a user can meet today. The README warns of
each "until the next release", and 0.4.3 fixed none of them. They come before
any new feature, T8.1 first: it is the only one that can harm a database whose
use dbtruth does not own. T8.1 and T8.4 are released at once, as 0.4.4, a
piece small enough to review whole; T8.2 and T8.3 follow as 0.5.0. (They did not: 0.5.0 became Phase 10, at
the maintainer's request, and T8.2 and T8.3 wait for a release after it.) `NOTES.md` announced this plan as
`BUILD_PLAN_0.5.md`; it lives here because `scripts/acceptance.mjs` scores the
tasks of this file.

#### T8.1 Statements that leave the session as they found it (P0)

**Why.** `connect()` sets `default_transaction_read_only` and
`statement_timeout` on the session. Behind a pooler in transaction mode
(PgBouncer with `pool_mode = transaction`, Supabase's port 6543, a Neon host
ending in `-pooler`) a client session is not a server connection: the settings
stay on the server connection the `SET` ran on, which the pooler then hands to
the application, whose writes fail with 25006 (the audit: for about 30 s after
one `doctor`), and dbtruth's own later statements can run on another server
connection without them.

**Build.**
- Nothing is set on the session. Each statement runs in a transaction of its
  own, opened as `BEGIN READ ONLY; SET LOCAL statement_timeout = <ms>` and
  always ended with `ROLLBACK`, also when the statement failed. A pooler in
  transaction mode keeps one server connection for a whole transaction, so
  the statement runs with both settings and neither outlives it.
- A transaction must not cost a run on a distant server its speed: a full
  run on 300 relations at a 20 ms round trip took 14.1 s with 0.4.3 and
  39.6 s with a transaction of three round trips. The whole transaction
  travels in one message, `BEGIN READ ONLY; SET LOCAL ...; <statement>;
  ROLLBACK`, where the server times each statement of a message on its own
  (Postgres 13 and later) and the statement has no bind parameters; elsewhere
  it takes three. The server skips what follows a failed statement, so its
  rollback is sent after. The catalog's reads carry no bind parameters, since
  every MCP tool call makes them, and connecting reads the database's name and
  the server's version with the transaction mode.
- A text with a semicolon in it is never sent. No statement dbtruth builds
  holds one; without one a text is a single statement, which cannot end the
  read-only transaction it runs in, so a text built wrongly can read and
  cannot write. Without the check a text of several statements could `COMMIT`
  and write after it, which 0.4.3's session setting made harder. A relation
  whose name holds a semicolon is reported unmeasured.
- The read-only proof runs the same way: `BEGIN READ ONLY`, the
  `transaction_read_only` read, the trivial write expected to be refused,
  `ROLLBACK`.
- A transaction that cannot be opened or ended is a lost connection
  (guarantee 5 of `safety.ts`): the run stops, never "nothing found".
- One transaction at a time on a connection: statements started together, as
  two MCP tool calls can, would otherwise interleave, and one could run after
  another's rollback, outside any transaction, or inside another's aborted
  one.
- The budget counts the statement alone, as before: the two round trips that
  open and end its transaction lengthen a run on a distant server, but never
  leave a measurement out.
- R1 unchanged: the only write-shaped statement is the proof's.

**Tests.**
- Direct connection (`test/safety.test.ts`): through `query()`,
  `current_setting('default_transaction_read_only')` is `off`,
  `transaction_read_only` is `on`, and `statement_timeout` is the configured
  one; after a statement that timed out and one that failed on a value, the
  next statement runs.
- A real PgBouncer in transaction mode with one server connection
  (`test/pooler.test.ts`, which starts `pgbouncer` itself on a free port in
  front of the fixture): after dbtruth connects, runs a statement and closes,
  another client of the same pool reads `default_transaction_read_only` `off`
  and `statement_timeout` `0`; dbtruth's statements through the pool read
  `transaction_read_only` `on` and the configured timeout. Without the
  `pgbouncer` binary the test skips, except when `CI` is set, where it fails;
  CI installs it.
- Statements started together, one of them failing, and a statement started
  while another runs: each runs read-only with the timeout, and only the
  failing one fails.
- Round trips counted by a proxy that reads the protocol's messages
  (`test/wire.ts`): a statement, one with bind parameters, one that fails, the
  catalog, connecting. dbtruth's timeout under a session whose own is longer,
  and shorter. Texts with a semicolon, a write behind a `COMMIT` among them,
  on a copy of the fixture: not sent, nothing written. A relation with a
  semicolon in its name.
- Sabotage: the session `SET`s back; no rollback after a failed statement; no
  rollback after a good one; no turn-taking; three round trips whatever the
  version; one message whatever the version; no rollback after a statement
  that failed in a message; the rollback on the statement's line; the
  semicolon check gone; bind parameters back on a catalog read.

**Acceptance.**
- A1 Through `query()` on a direct connection, the session's default is
  untouched, and the statement's transaction is read-only with the configured
  timeout.
- A2 Through PgBouncer in transaction mode, another client of the pool finds
  the server connection's defaults after dbtruth has run.
- A3 Through PgBouncer in transaction mode, dbtruth's statements run read-only
  with the configured timeout.
- A4 A statement that timed out or failed leaves no transaction open: the next
  statement runs.
- A5 CI installs `pgbouncer` and runs the pooler test.
- A6 Statements started together, or one while another runs, each run in a
  read-only transaction of their own, and one that fails fails alone.
- A7 From Postgres 13 a statement without bind parameters costs one round
  trip, one that failed two, the catalog three and connecting four; before
  13, and with bind parameters, a statement costs three.
- A8 dbtruth's timeout bounds a statement whatever timeout the session came
  with, longer or shorter.
- A9 A text with a semicolon in it is refused before anything is sent, a write
  behind a `COMMIT` included; a relation with a semicolon in its name is
  reported unmeasured, with the reason.
- A10 A full run on `scale` at a 20 ms round trip takes no longer than with
  0.4.3's `safety.ts`, within the spread of repeated runs (manual: the
  measurement in `PROGRESS.md`).

**Docs.** README: the "Use a direct connection" paragraph says a pooler in
either mode is fine. The header of `safety.ts`, guarantee 1. NOTES entry;
CHANGELOG.

#### T8.2 Composite foreign keys measured whole (P0)

**Why.** `listKeys` in `extract.ts` splits a foreign key over two or more
columns into one entry per column, and a relationship is a pair of single
columns throughout (`RelationshipSchema`, `relationshipId`, the measuring
query, the snapshot, `check`, `measure_join`). A pair of values that no row of
the referenced table holds, each value of which some row holds alone, is
counted as matched: a broken two-column key passes `check`.

**Build.**
- A foreign key keeps its columns together, in the catalog's order: columns
  on each side.
- A relationship may name a list of columns on each side, of equal length.
  The measuring query matches the whole tuple. A row with a null in any of
  its key columns is not an orphan (`MATCH SIMPLE`, Postgres's default), as a
  null single column is not today.
- A single-column relationship keeps its id, query and numbers, so a
  snapshot from 0.4.x still checks unchanged. A composite one gets an id that
  lists its columns.
- `measure_join` accepts column lists. Prompt A is given composite keys whole
  and may claim a composite relationship.
- R8: every column of a list is used only after it is found in the catalog.

**Tests.** A fixture table whose two-column pairs are broken while each
column alone matches: the relationship is measured broken, with the tuple's
numbers. `check` on a snapshot made before the pairs broke reports the
regression. A snapshot written by 0.4.3 checks with no change. Canary: no
value of a key column appears in any output.

**Acceptance.**
- A1 A broken two-column relationship is measured broken, with its numbers and
  a query a human can rerun (R7).
- A2 `check` reports a two-column relationship that breaks after the snapshot.
- A3 A single-column relationship's id, query and numbers are unchanged, and a
  snapshot written by 0.4.3 checks.
- A4 `measure_join` measures a column list, and refuses a list of unequal
  lengths or a column not in the catalog.

**Docs.** README "What it does not do": the composite-key line goes. NOTES
entry; CHANGELOG.

#### T8.3 Row level security detected (P1)

**Why.** A role that row level security filters sees only the rows its
policies allow: a full table comes out empty and a good join is rejected, and
both are reported as findings about the data.

**Build.**
- From the catalog, for each relation with `relrowsecurity`: whether the
  connected role bypasses it (a superuser, a role with `rolbypassrls`, or the
  owner of a table without `relforcerowsecurity`).
- `doctor`: one check that names how many relations row level security filters
  for this role, and the fix (run as a role that bypasses it, on a copy).
- A full run, `check` and `measure_join`: a measurement over a filtered
  relation is `unverifiable` with the reason, never `confirmed`, `rejected` or
  `broken`. The summary line says how many relations were filtered.

**Tests.** A fixture table under a policy and a role it filters. As that role:
`doctor` names it, and the measurement is `unverifiable`. As a role that
bypasses it: nothing changes.

**Acceptance.**
- A1 `doctor` names the relations row level security filters for this role.
- A2 A measurement over a filtered relation is `unverifiable`, with the
  reason, in a full run, in `check` and in `measure_join`.
- A3 A role that bypasses row level security gets the same results as before.

**Docs.** README: the "Row level security" paragraph says what dbtruth now
does. NOTES entry; CHANGELOG.

#### T8.4 What 0.4.3 left behind (P1)

**Build.**
- README: no sentence promises for "the next release". One whose fix has
  landed goes; one whose fix is planned names the release it is planned for.
- `.github/workflows/release.yml`: the last step asks the registry afresh on
  every try (`npx --prefer-online`) and tries for ten minutes. Release
  0.4.3's run failed only there: ten tries 15 s apart all answered `ETARGET`,
  from npm's cache, which keeps a package's list of versions for five
  minutes.
- `.github/workflows/ci.yml`: once for a commit. A bare `push` ran every
  commit of a pull request twice; a push now runs CI on `main` only.

**Tests.** `test/readme.test.ts` refuses "next release" in the README.
`test/ci.test.ts` pins `--prefer-online` on every `npx` of the step, tries
that add up to ten minutes, and the two triggers. Sabotage: each undone.

**Acceptance.**
- A1 No "next release" in the README.
- A2 Every try of the release's last step asks the registry afresh, and the
  tries add up to at least ten minutes.
- A3 CI runs once for a commit: on a push to `main`, and on a pull request.

**Docs.** NOTES entry; PROGRESS.

#### T8.5 The fit to the model's input: sized once, least joined dropped first (P1)

**Why.** The efficiency review, measured. `fitToContext` drops tables until the
extract fits the model's input, and serializes the whole extract again for
every table it drops: on 3,001 relations, 21.9 s to keep 442, of a run whose
database time was 2.9 s. And it drops them from the end of the catalog's
order, so a schema too large for the model loses the end of the alphabet
whatever joins it, which 0.4.3 fixed for the time budget and left here.

**Build.**
- Each table is sized once; the size of what is kept is their sum, the commas
  between and the rest of the extract, with no serialization per table
  dropped. What is kept is what the loop kept: it fits, and one table more
  would not.
- Tables go least joined first: by how many foreign keys each declares or is
  pointed at by, among the tables of the extract, and among equals the last
  in catalog order first, as before. What is kept stays in catalog order.

**Tests.** Unit, `test/extract.test.ts`: the order of the drop on tables with
and without keys; that what is kept fits and one table more would not; that
the characters serialized stay within a few times the extract's size however
many tables are dropped. Sabotage: the loop that serializes per drop back;
the drop from the end back; a comma miscounted.

**Acceptance.**
- A1 Dropping tables serializes a bounded multiple of the extract's size,
  however many go.
- A2 What is kept fits the ceiling, and adding back the last table dropped
  would not.
- A3 The least joined tables go first, and what is kept stays in catalog
  order.
- A4 On 3,000 tables the fit takes under a second where it took 7 s (manual:
  the measurement in `PROGRESS.md`).

**Docs.** README: the row for "tables dropped to fit the model's input limit"
says which go first. NOTES entry; CHANGELOG.

#### T8.6 Distinct values counted without the database's collation (P1)

**Why.** The efficiency review, measured. The statistics statement is 85% of
a large table's profile, and most of it is `count(DISTINCT col::text)`, which
sorts each column's sampled values under the database's collation: 840 ms on
a 2-million-row, 30-column table, 541 ms with `COLLATE "C"`, the same numbers
(954 ms and 584 ms under an English ICU collation). The extract's share of
the time budget is 54 s, so the speed of this statement decides how many
large tables a run examines.

**Build.**
- `count(DISTINCT col::text COLLATE "C")`. Under a deterministic collation
  two values are equal when their bytes are, so the count is the same whatever
  the collation sorts by.
- A column whose own collation is nondeterministic (a case-insensitive ICU
  collation, say) counts values equal under it as one, and its list of values
  is drawn the same way: it keeps its collation, so the count and the list
  agree as before. The catalog says which columns those are
  (`pg_collation.collisdeterministic`, Postgres 12 and later). The mark stays
  inside `extract.ts`: it is in no output.
- The list of values (`array_agg(DISTINCT ...)`) keeps the column's
  collation everywhere: it orders the list, and a new order would rewrite
  every `context/tables/` file.

**Tests.** On a copy of the fixture: a column under a nondeterministic
collation counts and lists as before, and a plain column beside it carries
`COLLATE "C"` in the statement and counts the same as without. The fixture's
numbers, which the integration tests pin, do not move. Sabotage: the
collation applied to every column; applied to none; the mark leaked into the
extract.

**Acceptance.**
- A1 The statistics statement counts a column's distinct values under
  `COLLATE "C"`, except a column whose collation is nondeterministic.
- A2 A column under a nondeterministic collation has the count and the list
  it had, and they agree.
- A3 Nothing the extract returns names the mark, and the catalog's schema
  fingerprint does not move.
- A4 On a large table the statement takes about a third less (manual: the
  measurement in `PROGRESS.md`).

**Docs.** NOTES entry; CHANGELOG.

---

### Phase 9: accuracy measured, not asserted

What the tool gets right has never been measured as a number a release can be
compared by. Of the 370 tests, two meet the model; the others need none or
replace it with `test/canned.ts`, the claims "a competent contextualize pass
proposes for the fixture": an answer written by someone who knew the seeded
problems. They test what happens
after the model, well. The two live tests are the only ones that meet the
model, CI never gives them a key, and they check words, not findings: "the
table with no key" passes on `/audit_log/`, while `NOTES.md` records that
prompt A has never claimed `audit_log`'s missing key in any fixture run; the
0.4.0 output in the README names `audit_log` only for its polymorphic join.
They check recall only. The manual audits in `NOTES.md` are real (804
statements for 0.4.0, nine findings) but sporadic, on one outside database,
and that database is fetched from Pagila's master, which has changed under
them: the Pagila of `NOTES.md` had 55 partitions and a materialized view
`rental_by_category`; today's has 8 partitions and `nicer_but_slower_film_list`.

#### T9.1 Accuracy measured against answer keys (P0)

**Why.** Section 5.5 calls anything false a blocker, and nothing can say what
is false, or what was missed, without a list of what is true. This builds the
instrument: answer keys that are themselves proven against their databases,
and a scorer that reads what a run measured, not the prose written about it.
It does not need a model to be built or tested; it needs one to produce the
first numbers.

**Build.**
- `eval/<subject>.json`, one answer key for each of `fixture`, `clean`,
  `polymorph` and Pagila. A key names its database and the schema
  fingerprints it applies to, each with what it was taken on. It lists:
  `problems`, the findings a run should reach (a broken relationship or a
  confirmed suspicion, as `exitCode` counts them), each with the status;
  `facts`, other true claims with the status they measure (every declared
  foreign key, among them); `traps`, claims that are false although the
  data would support them, so stating one is an error; `neutral`, claims the
  key does not judge, each with why; and `premises`, what must hold for the
  key to apply at all (the rows dated from the load are fresh). Every
  problem, fact, trap and premise carries `why` and `proof`: a query written
  without dbtruth's code that returns one row of one boolean column, `holds`.
  A key marked `complete` lists every problem its database has: there, any
  other finding is false.
- `scripts/eval.mjs`, `npm run eval -- --key eval/fixture.json SNAPSHOT...`:
  - First proves the key: every proof runs on the database (`--url`, else
    `DATABASE_URL`) in a read-only transaction, and one that does not hold,
    or returns anything but one boolean, stops the scoring, named.
  - Refuses a snapshot of another database, whose fingerprint the key does
    not list, or taken on another major version of Postgres than the server
    the proofs run on, naming both: a changed subject is not comparable, and
    a proof of one server says nothing of a run on another.
  - Per snapshot: problems found and facts found, each of all, with what
    was missed (not claimed, or measured with another status); every
    verdict stated as fact (confirmed or broken) as correct, false or
    unjudged, and precision over the judged; how many false were stated on
    weak evidence; each item by its claim id. Over several snapshots, the
    mean and the lowest of each rate, since a model's runs differ.
  - A claim matches a key entry by its id, except that the two tables of a
    duplicate pair match in either order.
  - Exit 0 when scored, 1 when refused. No threshold: a gate needs a
    baseline, and the baseline needs runs with a key.
- `scripts/load-pagila.mjs`: Pagila at a pinned commit, both files checked
  against their sha256, loaded into a new database (an existing one is
  refused). Before Postgres 18 it adds `STORED` to the one generated column;
  where the server has no role `postgres`, which the dump assigns owners to,
  it creates one, without login and not a superuser. The failures the dump
  is known to have on such a server are expected (and, where `postgres` is
  not a superuser, the login event trigger left with the loading user), and
  any other fails the load.

**Tests.** `test/eval.test.ts`: every proof of the fixture, clean and
polymorph keys holds; each key's fingerprint list holds the database's, on
every Postgres CI runs; a run whose claims are the key's own measures every
problem and fact at the key's status, and every trap as confirmed or broken
(a trap the data rejects tests nothing); the scorer on hand-made snapshots
(a miss, a wrong status, a stated trap, a trap rejected, an unlisted finding
under a complete key and under an incomplete one, a neutral claim, a
duplicate pair in either order, a reversed relationship, weak evidence, the
mean and lowest over runs); the canned run on the fixture scored to numbers
counted by hand; refusals, of another database, an unknown fingerprint, another major
version of Postgres and a proof that no longer holds (on a copy of the
fixture); a proof returning
something other than one boolean refused; canary: no output carries a value.

**Acceptance.**
- A1 The scorer gives, per run and over runs, problems and facts found and
  precision over what was stated as fact, with each miss, false and unjudged
  claim named by id.
- A2 Every entry of the fixture, clean and polymorph keys is proven on its
  database by its own query, on every Postgres CI runs, and a proof that
  does not hold stops the scoring.
- A3 Each key agrees with the tool's measurement: every problem and fact at
  its status, every trap stated.
- A4 A snapshot of another database, of a schema the key does not list, or
  from another major version of Postgres than the proofs ran on, is
  refused, with both named.
- A5 Pagila loads by script from a pinned commit on Postgres 16 and 18, and
  its key's proofs hold on both (manual: the evidence in `PROGRESS.md`).

**Docs.** README "Development"; NOTES entry, with what is not done: no gate
on a model's numbers before a baseline, the prose of `context/README.md` and
`ENTITIES.md` not scored (where the audits' false statements are), the live
tests unchanged, no key for a database the prompts were not written against.

#### T9.2 The README is the short version; the rest is in docs/ (P1)

**Why.** The README is 900 lines, some 11,500 words: setup in detail, 65
lines of error messages, the agent setup for three editors, CI, the Team
tier, privacy, how it works, a full run's output and the development notes,
all on the page a newcomer meets first and npm shows. What a newcomer needs
(what it is, how to start, whether it is safe for their database) is there,
but under everything else.

**Build.**
- `README.md` keeps the title, badge, what it does and the demo; right after
  them, in bold, that this is the short version and that the rest is in
  `docs/`, linked; then the three steps, a short quick start (requirements,
  the `.env`, `doctor` and the run, what it writes, the exit codes, and that
  the model's summary can misstate the verdicts), what leaves the machine in
  a few lines, a table of the documentation pages and the license. Links
  from the README are absolute GitHub links, since npm shows the README
  without `docs/`.
- `docs/README.md` lists the pages. The sections move whole and in their
  order, their text unchanged but for references to a section now on
  another page: `docs/setup.md` (Quick start, Troubleshooting, Commands),
  `docs/agents.md` (Giving it to your agent), `docs/check-and-ci.md`
  (Keeping context true, CI, Team tier), `docs/privacy.md` (What it sends,
  and what it never does), `docs/how-it-works.md` (How it works, Output on
  the fixture, Tuning, What it does not do), `CONTRIBUTING.md` (Development).
- Every acceptance check and test that read a section of the README reads
  the file that section moved to, with the same pattern. A pattern that
  ended at the heading of a section now on another page ends at the end of
  its file, which holds less than the span it allowed; one that spanned two
  pages becomes one check per page. Each such change is listed in
  `NOTES.md`.

**Tests.** `test/readme.test.ts`: the README is under 200 lines and, before
its first section, says in bold that the rest is in `docs/`, with a link to
it; every link from the README and the pages to a file of the repository,
and to a section of one, resolves; `docs/README.md` links every page; no
page promises anything for a release it does not name, or for 0.3.0 or
0.4.0, or names 0.2.0 or 0.3.0. The existing tests read the moved sections
where they now are, the quick start's `.env` both in the README and in
`docs/setup.md`.

**Acceptance.**
- A1 The README is under 200 lines and says, before its first section and
  in bold, that the rest is in `docs/`, linked.
- A2 No section is lost: every section of the 0.4.4 README but In three
  steps and Quick start is, word for word, in exactly one page, but for the
  references named in `NOTES.md` (manual: the comparison in
  `PROGRESS.md`).
- A3 Every link from the README and the pages to the repository resolves,
  to the section it names.
- A4 Every earlier task still scores what it scored, its checks reading the
  moved text.

**Docs.** The README itself; NOTES entry, with the checks and tests whose
file or pattern changed, and what was deliberately not done.
#### T9.3 No key missing where none can be: a view or a materialized view (P0)

**Why.** The first thing T9.1's keys measured about the tool. A
`missing_key` suspicion on a view (`shipped_orders`) or a materialized view
(`order_totals`) is measured `confirmed`: `measureMissingKey` reads only
whether the relation has a primary key, and neither kind ever does, because
Postgres refuses one ("ALTER action ADD CONSTRAINT cannot be performed on
relation"). A confirmed suspicion is a finding, so the run exits 2
(`exitCode`) for a key that cannot exist. `eval/fixture.json` is complete,
so `npm run eval` scores each as false: the canned run with both claims
added states 9 as fact, 2 of them false, precision 77.8%. Section 5.5 calls
anything false a blocker. Prompt A defines the kind as "a table with no
primary key", and nothing stops a model from proposing it of a view.

**Build.**
- `measureMissingKey` (`verify.ts`): a relation the extract calls a view or a
  materialized view (`pg_class.relkind` `v` or `m`) is measured from the
  catalog as `{ canHavePrimaryKey: 0 }`, its query the comment that names its
  relkind and says why. No statement runs, whether or not a materialized
  view was ever refreshed: the catalog answers of one no one can read. A
  table, partitioned or not (`r`, `p`), is measured as before.
- `decide` (`verdict.ts`): `canHavePrimaryKey: 0` is `rejected`. Rejected,
  not `unverifiable`: the measurement was taken, and it disproves the
  suspicion (the NOTES entry says why, and what each would print).
- Unchanged: prompt A, the other kinds of suspicion on views, the answer
  keys, `exitCode`.

**Edge cases.** A materialized view never refreshed, which cannot be read; a
populated one; a suspicion that names a view first and a table second
(measured over the first, as every suspicion is, and saying so in `over`); a
table with no key, still `confirmed`; a partitioned table, which can have a
key, measured as a table; the relation's file under `context/tables/`, which
leaves a rejected suspicion out.

**Tests.** Unit, `test/verify.test.ts`: a view and two materialized views,
never refreshed and refreshed, measured with no statement as
`canHavePrimaryKey: 0`, the query naming each relkind; a table with no key
and a partitioned table measured by `hasPrimaryKey` as before; a view named
first and a table second, over the view. `test/verdict.test.ts`:
`canHavePrimaryKey: 0` decides rejected. Database, `test/integration.test.ts`:
on the fixture, a run that claims a missing key of `shipped_orders` and
`order_totals` rejects both and exits 0, and neither relation's file carries
the claim. `test/eval.test.ts`: the canned run with both claims added scores
no false against `eval/fixture.json`. Sabotage: the kind test removed from
`measureMissingKey`; the rejection removed from `decide`; the relkind letters
swapped.

**Acceptance.**
- A1 A `missing_key` suspicion on a view or a materialized view, refreshed or
  not, is rejected from the catalog with no statement run, its measurement
  naming the relkind.
- A2 A `missing_key` suspicion on a table, partitioned or not, is measured as
  before: confirmed without a primary key, rejected with one.
- A3 On the fixture, a run that claims a missing key of `shipped_orders` and
  `order_totals` rejects both and exits 0, and neither relation's file
  carries the claim.
- A4 Scored against `eval/fixture.json`, the canned run with both claims
  added states no false finding.

**Docs.** `docs/how-it-works.md` (moved from the README by T9.2), "How it works": which missing keys are measured. NOTES
entry: why rejected and not unverifiable, what `check` reports on a snapshot
from before (the move from confirmed to rejected reads as improved, which
fails only `--fail-on change`), what is not done; the T9.1 finding marked
fixed. CHANGELOG.
#### T9.4 View definitions fingerprinted as Postgres 16 prints them (P1)

**Why.** T9.1 found it writing the keys. The fixture's schema fingerprint is
`sha256:1048d047...` on Postgres 12 and 14 and `sha256:743c7029...` on 16 and
18, so `eval/fixture.json` lists one per version, and `check` of a snapshot
taken before a major upgrade notes "the schema changed since the snapshot"
when nothing did. The fingerprint is taken over each view's and materialized
view's definition as `pg_get_viewdef` prints it. Before Postgres 16 a view's
stored query held two placeholder entries, for OLD and NEW, beside the
relations it reads, and the printer qualified every column at its top level,
even where it reads one relation (`SELECT orders.id ... FROM orders`); 16
prints `SELECT id ... FROM orders`. Measured on 49 view shapes on 12.22,
14.25, 16.16 and 18.7: 40 print differently on 14 and on 16, every one whose
top level reads one relation (a table, a view, a subquery, a function, a
VALUES list, a common table expression); joins, set operations and a view
with no FROM print the same on all four. Of Pagila's 11 views, the 3 that
read one relation differ. A view restored from a dump of 12 or 14 into 16,
as `pg_upgrade` carries it over, prints as 16 prints its own but for an
alias the dump keeps; 16 and 18 print every shape alike.

The three ways out, measured on a copy of the fixture on 14 and on 16, then
with `shipped_orders` redefined (`'shipped'` to `'pending'`, the same
columns): definitions rewritten to the later form give one fingerprint on
both versions, and another once the view is redefined; definitions left out
give one fingerprint on both, and the same one for the redefined view, whose
new meaning `check` would then never note; `check` naming the version change
keeps two fingerprints, the keys' two entries, and a note on every check
where the snapshot and the database are on different majors (a snapshot
written against a developer's 16, checked in CI against 14), not once after
an upgrade.

**Build.**
- `schemaOf` takes each definition as Postgres 16 and later print it. Where
  the top level of a view reads one relation and is no set operation, that
  relation's name, or its alias, is dropped before each column at the top
  level: not inside a nested query, where every version qualifies; not
  before a function, a type or a collation; never inside a literal or a
  quoted name. A definition printed by 16 or later comes back as it is, so a
  fingerprint taken there does not move.
- What the model reads, and the size of the extract, stay as the server
  prints them: only the fingerprint's copy is rewritten.
- `check` is unchanged: after an upgrade its note is now right.
- `eval/fixture.json` lists one fingerprint, taken on 12, 14, 16 and 18;
  `eval/pagila.json`'s first is named for 12 and 14 too, where its proofs
  hold.
- Two differences stay, named in `NOTES.md`, and neither comes from an
  upgrade: databases built apart from the same SQL on 12 and on 14 or later,
  where 14 keeps the SQL-standard syntax of `TRIM`, `SUBSTRING`, `EXTRACT`
  and others (and `EXTRACT` returns another type); and a table named `old`
  or `new`, which a view made before 16 reads under the alias `old_1` or
  `new_1`.

**Tests.**
- `test/fixtures/viewdefs.json`: what 12, 14, 16 and 18 printed for the 49
  shapes and the fixture's two views, fresh and restored from 12 and from 14
  into 16. `test/snapshot.test.ts`: every text 16 or 18 printed comes back
  unchanged; every text printed before 16 becomes what 16 printed for the
  view restored from it, and what 16 printed fresh but for the two
  differences above, each named; the fixture's views as 14 prints them give
  the fingerprint they give as 16 prints them, and a filter changed gives
  another.
- `test/check.test.ts`: a snapshot of a catalog as 14 prints its views,
  checked against the same catalog as 16 prints them: no note.
- `test/integration.test.ts`: on a copy of the fixture, `shipped_orders`
  redefined with the same columns changes the fingerprint.
- `test/eval.test.ts`: the fixture, clean and polymorph keys each list one
  fingerprint, the database's own on whichever Postgres this is; CI runs it
  on 12, 14, 16 and 18.
- Sabotage: no rewriting; the definitions left out; qualifiers dropped
  inside nested queries too; a set operation rewritten; a view of two
  relations rewritten; literals not skipped.

**Acceptance.**
- A1 A definition printed before Postgres 16 gives the fingerprint the same
  view gives on 16 and later: always after an upgrade, and, built apart, but
  for the two differences named.
- A2 A definition printed by Postgres 16 or later is not rewritten: a
  snapshot taken there keeps its fingerprint.
- A3 A view redefined with the same columns changes the fingerprint.
- A4 `check` of a snapshot taken on Postgres 14 notes no schema change
  against the same schema on 16.
- A5 The fixture's key lists one fingerprint, the database's own on 12, 14,
  16 and 18.
- A6 Measured on Postgres 12, 14, 16 and 18: the fingerprints of the fixture
  databases, of Pagila and of the corpus after an upgrade from 12 and 14,
  and `check` across a major version (manual: the measurement in
  `PROGRESS.md`).

**Docs.** `docs/check-and-ci.md` (moved from the README by T9.2), "Keeping context true": the schema note after an upgrade.
NOTES entry, with the two differences left and the rewrite under "Where
string matching does appear"; CHANGELOG, with the fingerprints that change
once.

#### T9.5 A session the server ends mid-statement is reported in the server's words (P1)

**Why.** Found integrating T9.3 and T9.4: the acceptance run failed on
T5.1's "a connection the server closes while the model answers stops the
run with database connection lost", which expects the server's reason,
`terminating connection due to administrator command`, and got the driver's,
`Connection terminated unexpectedly`. It is the unexplained failure of every
T5.1 check recorded under T9.2, and it failed the gate of a second full run.
The cause is not timing in the test but a rollback. `pg_terminate_backend`
returns before the server has ended the session. When the server ends it
while the client is idle, `connect()`'s listener keeps the server's reason
and the next statement throws it, as T5.1 built. When the next statement is
already running, the server's reason goes to that statement, and the
statement's `catch` sends `ROLLBACK` over the connection the server has just
closed. That `ROLLBACK` fails in the driver's words, and those words are the
ones thrown. Any session the server ends while a statement runs does the
same: a restart, an administrator, a database dropped with `FORCE`.

**Build.**
- A statement the server answered with a connection exception (SQLSTATE
  class `08`) or an operator intervention (class `57`, but not `57014`, a
  cancelled statement) has no transaction left to roll back: the server ended
  the session with it. No `ROLLBACK` is sent after it, for a statement in a
  transaction of its own and for one with bind parameters alike, and the
  statement's own error is thrown. A rollback that fails is still thrown, as
  before: no error is caught and dropped.
- A session the server ended with its reason keeps that reason: `lost()`
  gives the server's words, not the driver's for the closed socket.
- A driver error with no SQLSTATE is handled as before.

**Tests.**
- `test/safety.test.ts`: on the fixture, a statement running `pg_sleep` is
  ended by `pg_terminate_backend` from a second session, without and with a
  bind parameter: each rejects with `database connection lost: terminating
  connection due to administrator command`, and `lost()` gives the same
  words. Run on Postgres 12, 14, 16 and 18.
- `test/integration.test.ts`'s T5.1 test is unchanged.
- Sabotage: the rollback sent after a session the server ended; `lost()` left
  as the driver set it.

**Acceptance.**
- A1 A session the server ends while a statement runs fails that statement
  with `database connection lost:` and the server's reason, with or without
  a bind parameter.
- A2 `lost()` then gives the server's reason.
- A3 The full suite as a non-root user passes three times in a row, the T5.1
  test included (manual: the three runs in `PROGRESS.md`).

**Docs.** `docs/setup.md`, the troubleshooting row of `database connection
lost`: the reason is the server's when it gave one. NOTES entry; CHANGELOG.

#### T9.6 A connection that crosses the network in plain text is named (P0)

**Why.** The security review of 2026-12-13. `pg` encrypts a connection only
when the URL or `PGSSLMODE` asks for it; `psql` tries TLS first. The URL the
README and `docs/setup.md` show has no `sslmode`, and nothing says so: to a
server that admits a plain connection (self-hosted, a VM, a container with a
published port) the password and every sampled row cross the network as
plain text, and `doctor` reports every check ok. Hosted Postgres usually
refuses a plain connection, and the `could not connect` row already says to
add `sslmode=verify-full`.

**Build.**
- After connecting, `connect()` asks whether the connection is plain text
  across a network: the client asked for no TLS (a connection that asked for
  it and could not have it fails before this, `pg` falls back to nothing),
  the server's host is not this machine (not `localhost`, not an address in
  `127.0.0.0/8`, not `::1`, not a Unix socket's directory), and neither the
  URL's `sslmode` nor `PGSSLMODE` is `disable`, which says a plain connection
  is meant. Then it warns, once per connection.
- The warning: `the connection is not encrypted, and the server is not on
  this machine: the password and the rows dbtruth reads cross the network as
  plain text. End the URL with ?sslmode=verify-full, or with
  ?sslmode=disable if a plain connection is meant`. It names no host, user
  or database.
- `dbtruth`, `check` and `mcp` print it on stderr as `WARNING: ...` and go
  on: nothing is refused that ran before. `doctor` prints it as a `FAIL`
  line after `connected to` and exits 1: it is the check that says what to
  fix.

**Tests.**
- `test/safety.test.ts`: the decision, as a function: a remote host without
  TLS warns; `localhost`, `127.0.0.1`, another address in `127.0.0.0/8`,
  `::1` and a socket directory do not; TLS does not; `sslmode=disable` in the
  URL and `PGSSLMODE=disable` do not; `sslmode=disable` in another
  parameter's value does.
- `test/wire.ts`: the proxy listens on an address it is given. Through one
  on this machine's own outward IPv4 address: `connect()` warns once with the
  message; with `sslmode=disable` it does not; `doctor` prints the `FAIL`
  line and returns false; `check` prints the `WARNING` line on stderr, its
  stdout and exit code those of a check on `localhost`. Every existing test,
  on `localhost`, sees no warning.
- Canary: through the outward address, with the canary in the user and the
  database name, no line printed holds it.
- Sabotage: the host test inverted; the warning never sent; `doctor` ignoring
  it.

**Acceptance.**
- A1 A plain connection to a server not on this machine warns, once, with the
  message; `doctor` prints it as `FAIL` and fails.
- A2 `sslmode=disable` in the URL or `PGSSLMODE=disable` silences it; a
  server on this machine and an encrypted connection never warn.
- A3 The warning names no part of the URL.
- A4 `check` prints it on stderr and changes neither its stdout nor its exit
  code.

**Docs.** `docs/setup.md`: the quick start says when to add `sslmode`, and
the troubleshooting table has the warning's row. NOTES, CHANGELOG.

#### T9.7 The MCP SDK and zod at versions without known advisories (P0)

**Why.** The security review of 2026-12-13: `npm audit --omit=dev` reports
2 high. `@modelcontextprotocol/server` is pinned at exactly 2.1.0, inside
three advisories for 2.0.0 to 2.2.x (GHSA-jm63-cq47-j5jp, one HTTP client's
messages delivered to another; GHSA-46jr-4wx8-v453, one HTTP request
exhausting memory during validation; GHSA-rvq5-wwqv-78pq, bearer tokens for
another service accepted). All three are in the HTTP transport and its
authentication; dbtruth serves only on stdio, so none is reachable the way
it runs. But the exact pin gives every user 2.1.0, and `npm audit` in their
project reports it as high, for a tool whose case is trust. `zod` below
4.6.6 can exhaust memory validating an oversized constrained collection
(GHSA-mrhx-c7xc-m3w5); `^4.5.4` already resolves to a fixed release on a
fresh install, but not in this repository's lock, and not where a user's
tree holds an older 4.x to share.

**Build.**
- `@modelcontextprotocol/server` and, for the tests, `@modelcontextprotocol/
  client` at exactly 2.5.0, still exact, as T5.1 set; `zod` at `^4.6.6`;
  the lock refreshed for them. (Built with 2.4.0: from 2.5.0 the server
  installs `@opentelemetry/api`, and dbtruth promises no telemetry. NOTES has
  the decision.)
- Nothing in `src/` changes unless the new SDK needs it.

**Tests.**
- `test/structure.test.ts`: the server SDK is at 2.3.0 or later, the client
  at the server's version, and `zod`'s range starts at 4.6.6 or later, in
  `package.json` and in the lock.
- The MCP tests and the package smoke test, unchanged, pass on the new one.
- Sabotage: the server back at 2.1.0 in `package.json`; `zod`'s floor back
  at 4.5.4.

**Acceptance.**
- A1 The pins are outside the advisories, in `package.json` and the lock.
- A2 `npm audit --omit=dev` reports no vulnerability (manual: its output in
  `PROGRESS.md`; the advisory database changes, so it is not a scored
  command).
- A3 Every MCP test and the package smoke test pass.

**Docs.** NOTES, with the three advisories and why none was reachable;
CHANGELOG.

### Phase 10: easier to trust and to try (0.5.0)

The maintainer's request of 2026-12-18. Adoption is low, and the objection is
"I won't connect my database to an unknown tool that sends data to a
third-party API and needs a paid API key". This phase answers it without
removing a command, a flag or a feature, and without a new runtime
dependency: send less by default, show exactly what is sent before it is,
run without a key, and say all of it where a newcomer looks first.

What cannot be done, said here so that no task pretends otherwise: the
joins a run measures are the ones prompt A proposes. Without a model the
only claims that exist are those the schema states itself, its declared
foreign keys; a join the schema does not declare, a suspicion, and what a
table is for all need the model. And a run sends two requests, the second
written from the model's reply to the first, so only the first can be shown
before anything is sent.

#### T10.1 No values sent unless asked for (P0)

**Why.** Until now a full run sent sample rows and the value lists of
categorical columns unless `--no-samples` was given. The safe choice should
be the one a person gets without reading anything.

**Build.**
- The full run reads no sample rows and no value lists by default: what
  `--no-samples` did. `--with-samples` sends them, as the default did.
- `--no-samples` is still accepted. It changes nothing, and says so on
  stderr: `note: --no-samples is the default since 0.5.0 and changes
  nothing; --with-samples sends sample rows and value lists`. Given with
  `--with-samples`, the run is refused as a contradiction.
- `--reveal` shows a column only in what `--with-samples` sends; without it
  the disclosure line says `--reveal ignored`, as `--no-samples` did.
- The disclosure line says whether any value is sent: `schema and
  per-column statistics; no sample rows and no lists of values
  (--with-samples off, --reveal ignored)`, or `schema, per-column
  statistics, the values of categorical columns and <n> sample rows per
  table with high-cardinality columns hidden (--with-samples on, --reveal:
  ...)`.
- `run()` keeps `samples` as a required option: only the command line has a
  default.

**Tests.** `test/sent.test.ts`, the CLI run as a user runs it against a
stand-in for the Anthropic API on a local port that records every request:
the default's request carries no `values` and no sample rows; with
`--with-samples` it carries both; with `--no-samples` the request is the
default's and the note is printed; both flags together exit 1 with no
request. The canary never appears in any request. Sabotage: the default
back to sending samples; the note dropped.

**Acceptance.**
- A1 By default no sample row and no value list is sent, and the line
  before the first request says so.
- A2 `--with-samples` sends what the default sent before 0.5.0.
- A3 `--no-samples` is accepted, sends what the default sends, and prints
  the note.

**Docs.** `docs/privacy.md`, `docs/setup.md` (troubleshooting rows),
`docs/how-it-works.md` (the line), `--help`, NOTES, CHANGELOG as a behavior
change.

#### T10.2 `--dry-run`: the request, written, and nothing sent (P0)

**Why.** "What does it send?" is answered best by the thing itself.

**Build.**
- `--dry-run[=<file>]`: everything a run does up to its first request
  (settings, connect, catalog, extract, the fit to the model's input), then
  the body of that request written as JSON to `<file>`, relative to the
  working directory, else `context/dry-run-payload.json`. No request of any
  kind is made to the API, the key check included, and no key is needed.
- The body is built by the one function the real call builds it with, so
  the file is what the SDK is handed (the SDK adds `"stream": true`).
- It respects `--with-samples` and `--reveal`, prints the disclosure line
  with `Would send to` in place of `Sending to`, then one line naming the
  file and saying that the second request, written from the model's reply,
  cannot be shown without the model. It writes nothing else; exit 0, or 1
  when the file cannot be written.

**Tests.** `test/sent.test.ts`: with a key and the stand-in API, `--dry-run`
makes no request at all and writes the file, whose body equals the one a
real run then sends, less `stream`; `--dry-run=<file>` writes there;
`--dry-run --with-samples` writes values the default's file has none of;
with no key it works the same. Canary in neither file. Sabotage: the
request sent anyway; the body built apart from the real one.

**Acceptance.**
- A1 `--dry-run` writes the first request's body and makes no request to
  the API, with or without a key.
- A2 The body is exactly what a real run sends.
- A3 `--dry-run=<file>` and `--with-samples` are respected.

**Docs.** `docs/privacy.md`, `docs/setup.md` (commands, troubleshooting),
`--help`, NOTES, CHANGELOG.

#### T10.3 A run without an API key (P0)

**Why.** A paid key was the price of seeing anything at all.

**Build.**
- No `ANTHROPIC_API_KEY` in the settings (as `doctor` judges it) and no
  injected transport: the run does not stop. It makes no request to the
  API, and in place of the disclosure line says that nothing is sent to a
  model.
- Its claims are the ones the schema states: every declared foreign key,
  basis `stated`, as prompt A is told to propose them. Verify, the
  verdicts, `context/tables/` and `context/snapshot.json` are as in any run;
  `context/README.md` and `context/ENTITIES.md` are not written. The
  extract is not trimmed to the model's input, since nothing is sent.
- After the summary, three lines: what was written, what was not and why,
  and how to get it.
- The exit code means what it always did: 2 when a measured join is broken,
  0 otherwise, 1 only when the run could not run. A missing key is never 1.
- `doctor`'s note for a missing key says what a run does without one.

**Tests.** `test/sent.test.ts`: with no key and the stand-in API, no request
is made, exit 0 on `clean`, the files and the snapshot are written, the
snapshot holds every declared foreign key confirmed, and the three lines are
printed; on a copy of `fixture_template` where a declared foreign key is
left with orphans (`NOT VALID`), exit 2. The two existing tests that
expected exit 1 for a missing key change with this behavior (named in
NOTES). Sabotage: the keyless run sends nothing to measure; it exits 1.

**Acceptance.**
- A1 Without a key the run writes `context/tables/` and the snapshot with
  every declared foreign key measured, and no request is made.
- A2 It prints what was written, what was skipped, and how to get the rest.
- A3 Exit 0 when nothing is found, 2 on a broken join: never 1 for a
  missing key.

**Docs.** `docs/setup.md`, `docs/privacy.md`, NOTES, CHANGELOG.

#### T10.4 A role that can only read (P1)

**Why.** The write test at startup warns when a server takes a write; it
should say how to stop that.

**Build.** `docs/setup.md` gains "A role that can only read": SQL to paste
that creates `dbtruth_ro` with `CONNECT`, `USAGE` and `SELECT`, and the
default privileges for tables made later, with the advice to point dbtruth
at a replica or a staging copy. The read-only warning ends with a link to
that section.

**Tests.** `test/doctor.test.ts`: the SQL block of the section, run on a
copy of `fixture_template` under a role name of its own, gives a role that
`doctor` calls ready; the warning's link names a heading that page has.
Sabotage: the `SELECT` grant left out of the block.

**Acceptance.**
- A1 The section's SQL, pasted as it is, makes a role dbtruth runs as with
  no warning.
- A2 The read-only warning points to the section.

**Docs.** `docs/setup.md`, NOTES, CHANGELOG.

#### T10.5 `SECURITY.md`, the README, and trying it without a database (P1)

**Why.** The answers above, where a newcomer reads first.

**Build.**
- `SECURITY.md`: what is sent by default, with `--with-samples`, and never,
  as the code does it; no telemetry and no other network; no install
  scripts, provenance, the runtime dependencies; the read-only guarantees;
  how to report a vulnerability (a contact the maintainer fills in).
- `README.md`: under the demo, "What leaves your machine": the default,
  `--dry-run`, running with no key, and that `check`, the Action and the
  MCP server call no model. A section that goes from a clone to output on
  the test database in three commands. Details stay in `docs/`.

**Tests.** `test/readme.test.ts` as it stands (links, the short version).
The three commands run once by hand on the packed package (manual, the
output in `PROGRESS.md`).

**Acceptance.**
- A1 `SECURITY.md` says what each mode sends, and every statement in it
  matches the code.
- A2 The README's box is under the demo, and links `SECURITY.md`.
- A3 The three commands give `context/` on the test database (manual).

**Docs.** `SECURITY.md`, `README.md`, NOTES, CHANGELOG.

#### T10.6 Release 0.5.0 prepared (P0)

**Build.** Version 0.5.0; `CHANGELOG.md` with the default in T10.1 named a
behavior change; `docs/release-0.5.0.md`, the draft of the GitHub release's
notes. The license is checked for consistency (`LICENSE`, `package.json`,
the lock, the README). Publishing, tags and the release are the
maintainer's. Section 5.5's manual acceptance still needs a key.

**Acceptance.** A1 `npm run verify` and the whole acceptance run at 100.

#### T10.7 What the 0.5.0 live acceptance found (P0)

**Why.** The packed 0.5.0 run on Pagila without a key measured 19 of the 22
joins its foreign keys declare: `payment`'s three are declared on its
partitions, not on it. And prompt A still told the model it receives sample
rows and value lists, which only `--with-samples` sends.

**Build.** A partitioned table carries `partitionForeignKeys`, the keys its
partitions declare and it does not, each with how many partitions declare
it, outside the fingerprint. The run without a key claims each as a stated
join of the table; prompt A is told to. Prompt A says values come only when
allowed.

**Tests.** `test/sent.test.ts`: on a copy of `fixture_template`, a table
partitioned three ways with the key on two partitions gives a stated,
confirmed join without a key, and orphans in the third break it (exit 2).
`test/write.test.ts`: prompt A's wording. Sabotage: the partitions' keys
not claimed; each counted once.

**Acceptance.**
- A1 Without a key, a foreign key declared on partitions only is measured
  as a join of the partitioned table, over every partition.
- A2 Prompt A does not say that sample rows and value lists are always sent.

**Docs.** NOTES, CHANGELOG.

#### T10.8 Release 0.5.1 prepared (P0)

**Why.** 0.5.0 was published before T10.7 merged; its fixes ship in 0.5.1.

**Build.** Version 0.5.1; T10.7's CHANGELOG lines and NOTES entry under
0.5.1. T10.6's checks that pinned 0.5.0 as the version and as the first
CHANGELOG section take a later release. Publishing, tags and the release
are the maintainer's.

**Acceptance.** A1 `npm run verify` and the whole acceptance run at 100.

### Phase 11: the first step without a paid key (after 0.5.0)

The maintainer's request of 2026-12-19: no visible users; Schemap and
semlayer pitch something close; and the first step asks for an Anthropic API
key, which a Claude Pro or Max plan does not include, so many quit there.
T10.3 made a run without a key measure the declared joins; the joins no key
declares, the suspicions and what a table is for still needed the API. Most
people who would try dbtruth already run a capable model: their coding
agent. This phase lets that agent answer prompt A, without a new runtime
dependency, without dbtruth sending anything, and without trusting the
answer more than the API's.

What cannot be done, said here: dbtruth cannot call the agent's model
itself (no SDK and no network for it; R9), so the agent runs the steps, and
the second request (prompt B, `README.md` and `ENTITIES.md`) stays the
API's. A Claude subscription cannot be used as an API key.

#### T11.1 No API key: the user's coding agent as the model (P0)

**Why.** A paid key was still the price of most of `context/`.

**Build.**
- `--claims <file>` on the full run: the file, relative to cwd, holds the
  answer to the request `--dry-run` writes. It is read as untrusted input
  (kind and size checked before a byte is read, as the snapshot is) before
  anything connects, and validated as the API's reply is: the outermost JSON
  object, against the claims schema of the tables the run read. Unlike the
  API it is not asked twice: a file that does not validate stops the run
  with exit 1 and the schema's errors, before anything is measured or
  written. Claims about tables the database does not have are measured as
  unverifiable, as the API's are.
- With `--claims` no request is made to the API, with a key or without; the
  extract is not trimmed. The disclosure line says the claims come from the
  file and nothing is sent. Verify, the verdicts, `context/tables/` and the
  snapshot are as in any run; `README.md` and `ENTITIES.md` are not written.
  After the summary, two lines: what was written, and what was not and why.
- `--claims` with `--dry-run` is refused as a contradiction.
- The keyless run's closing lines gain a fourth: how to do this, with a link
  to the docs. `doctor`'s missing-key note names `--claims`.
- The skill gains "When the user has no API key": the four steps, run only
  when the user asks, and the agent's claims never presented as fact before
  they are measured.

**Tests.** `test/sent.test.ts`: an answer with prose and a code fence around
its JSON proposing the fixture's undeclared join, given with a key and the
stand-in API: no request, exit 2, the join broken at 88%, the table's
purpose in its file, no `README.md`; a file that does not validate exits 1
naming the field, writing nothing; a missing file exits 1 before connecting;
`--dry-run` with it is refused; the round trip: what `--dry-run` writes,
answered with its declared keys, measured by `--claims`. The two keyless
tests expect the fourth line; `doctor`'s note test its new words (named in
NOTES). Sabotage: the answer not read (the run keyless); validation
skipped.

**Acceptance.**
- A1 With `--claims` and a key, no request is made and every claim in the
  file is measured and written.
- A2 A file that is missing or does not validate exits 1, writes nothing,
  and says what is wrong.
- A3 The round trip from `--dry-run` to `--claims` measures what the answer
  proposes.
- A4 The skill holds the steps and stays within its tests.

**Docs.** `docs/agents.md` ("No API key: your agent as the model"),
`docs/setup.md` (quick start, commands, troubleshooting rows),
`docs/privacy.md`, `SECURITY.md`, the README, `--help`, NOTES, CHANGELOG.

#### T11.2 The README says how dbtruth differs from Schemap and semlayer (P1)

**Why.** A reader who knows either asks why this one; the README did not say.

**Build.** A short "How it compares" section, from those projects' own
READMEs and dated: they infer undeclared joins from names or from a
confidence; dbtruth measures each on the rows and keeps measuring in CI.
Where another tool fits better (warehouses, semantic layers, SQL gating,
other databases) is said plainly. The opening says it in one sentence and
links there, and that no API key is needed to start. The README stays under
200 lines.

**Tests.** `test/readme.test.ts` as it stands (links resolve, the short
version).

**Acceptance.**
- A1 The section is there, linked from the opening, and every link resolves.

**Docs.** `README.md`, NOTES, CHANGELOG.

#### T11.3 A join's orphans: the source sampled row by row, the target read whole (P0)

**Why.** A join's rows were sampled with `TABLESAMPLE SYSTEM`, which keeps
whole pages. Orphans that sit together on disk, all from one bad import for
example, come into such a sample all together or not at all, so the hit rate
jumps between seeds: on 200,000 rows with 10% orphans in one block, ten seeds
gave 0.857 to 1.000. Only the source may be sampled: sampling the target too
would call most values orphans.

**Build.** A join's source rows are sampled with `TABLESAMPLE BERNOULLI`
(`joinSampleMethod`), which keeps each row on its own; it reads every page,
as a full scan does. The orphans are counted by a plain `NOT EXISTS` against
the whole target, in the `WHERE` of a statement over the materialized sample,
so the planner makes it an anti join whether or not the target column has an
index (inside `count(*) FILTER` it scans the target once per row). The
snapshot records the method; one written before samples by whole pages in
`check`, as it was written.

**Tests.** `test/orphans.test.ts` on a copy of the fixture; the statement's
shape in `test/verify.test.ts`; the old snapshot in
`test/remeasure.test.ts`; the snapshot's field in `test/snapshot.test.ts`.

**Acceptance.**
- A1 Orphans clustered on disk give a hit rate within 0.05 of the truth under
  each of ten seeds, keyed target or not.
- A2 A target larger than the sample still holds every value its rows point
  at: hit rate 1, the target never sampled, a plain `NOT EXISTS`.
- A3 A snapshot without the method is measured again on whole pages.

**Docs.** `docs/how-it-works.md`, NOTES, CHANGELOG.

#### T11.4 Release 0.5.2 prepared (P0)

**Why.** 0.5.1 is on npm; T11.3 ships in 0.5.2. The release workflow
publishes only the version `package.json` names, and refused 0.5.2 and
0.5.3 while main said 0.5.1.

**Build.** Version 0.5.2; the "Unreleased" sections of CHANGELOG and NOTES
become 0.5.2. The version checks of earlier releases take any 0.5.x.
Publishing, tags and the release are the maintainer's.

**Acceptance.** A1 `npm run verify` and the whole acceptance run at 100.

#### T11.5 `describe_table` sends no values by default; `--hide table.column` (P0)

**Why.** `describe_table` listed the values of categorical columns on every
call, so an agent learned through MCP what the CLI sends only with
`--with-samples`. And a column with few values can still be nobody's
business; `--reveal` could only add columns.

**Build.** `describe_table` extracts with the server's `--with-samples`,
off by default; the tool's description says which. `--hide table.column`
on the full run, `check` and `mcp`: never visible, no year range read, no
dead-table age from it; the run's disclosure names the hidden columns, a
name that matches nothing is a warning, and the snapshot records the list
so that `check` hides it again.

**Tests.** `test/mcp.test.ts`, `test/sent.test.ts`, `test/verify.test.ts`.

**Acceptance.**
- A1 By default `describe_table` reads and answers no value; with the
  server's `--with-samples` it lists them.
- A2 A column `--hide` names gives no value, cell or year range in the
  request, whatever would show it, and a name that matches nothing warns.
- A3 No tool reads a hidden column's values, a condition on it is not
  counted, and `check` hides what the snapshot hid.
- A4 A hidden date dates no table.

**Docs.** `docs/agents.md`, `docs/privacy.md`, `docs/setup.md`, SECURITY,
README, the skill, NOTES, CHANGELOG.
#### T11.6 Release 0.6.0 prepared (P0)

**Why.** 0.5.2 is on npm; T8.2, T8.3, T8.8, T8.10 and T11.5 ship in 0.6.0.
The release workflow publishes only the version `package.json` names, and
refused 0.6.0 while main said 0.5.2. A minor, not a patch: `dbtruth mcp` no
longer sends values by default, a relation that row level security filters
stops being reported as a confirmed dead table, and a database with a
composite key sees its schema fingerprint move once.

**Build.** Version 0.6.0; the "Unreleased" sections of CHANGELOG and NOTES
become 0.6.0. The version checks of earlier releases take any 0.x.
Publishing, tags and the release are the maintainer's.

**Acceptance.** A1 `npm run verify`, and the acceptance run no lower than it
stands, with no task of this release below 100.

#### T8.7 `--dry-run`: the request, printed instead of sent (SUPERSEDED by T11.x)

Built on this branch as a flag that printed the contextualize request to
stdout and exited. While the branch was open, `main` redefined the same flag
as `--dry-run [file]`, which writes that request to a file and pairs with
`--claims <file>` so a user's own coding agent can answer it. The file form is
a superset of this one and `--claims` needs a file, so the stdout form was
retired when the two met: the implementation, its four integration tests and
its 16 acceptance checks are gone, and `test/sent.test.ts` covers every
purpose they had. The row is out of the overview table in section 6, so the
task is no longer scored; `NOTES.md` has what was removed and why. Kept here
because the reason the flag exists at all, that a user must be able to read
what would be sent before any key exists, is still the reason it exists.

#### T8.8 Small partitions sampled, not gambled on (P0)

**Why.** One sampled percentage is derived from a partitioned parent's total
estimate and then applied to every leaf of the tree, because the statement
names the parent and Postgres pushes `TABLESAMPLE` down. `SYSTEM` picks whole
pages, so a leaf of a few pages is in or out on a page lottery: at 25% a
one-page leaf contributes all of its rows or none of them, never a share.
Reported from a reader of the Reddit thread and reproduced: a tree of 200,000
rows whose `status` reads `shipped`, beside a 50-row leaf that is the only
place `SHIPPED` lives, over the ten sample seeds 1 to 10.

```
seed  1 2 3 4 5 6 7 8 9 10
seen  2 1 1 1 2 1 1 1 2 1     distinct values of status
```

Seven of ten seeds see one value and the column is reported clean, so the
`inconsistent_values` finding the tool exists for is lost. The default seed is
one of the three that catch it, which is why no test ever failed. The rows
from the small leaf are 50 or 0 and never between, which is the page lottery
stated in data.

This is the worst class of defect for this tool: not a crash, not an
unverifiable claim, but a confident wrong answer that a rerun reproduces
exactly, because the seed is fixed.

A plain relation is not affected and its statement does not change. Sampling
only begins above `sampleRows`, and a relation that big has pages in
proportion: at 50,000 rows of sample over 200,000 rows, a 1,274-page table
samples some 318 pages. It is the parent's percentage over a leaf's few pages
that is unsafe, not the percentage itself.

**Build.**
- The catalog's per-leaf sizes gain the leaf's schema and name, so a leaf can
  be named in SQL. They stay in the catalog layer: nothing about a leaf is
  added to `Table`, so the model's input and the snapshot do not change, and
  neither does the schema fingerprint.
- For a partitioned parent being sampled, the source is a `UNION ALL` over its
  leaves instead of one statement over the parent: a leaf of more than
  `sampleWholeLeafMaxPages` pages gets `TABLESAMPLE SYSTEM` at the same
  percentage, as today; a leaf at or under it is read whole, which is a few
  pages and has no lottery to lose.
- The leaves read whole come first in the `UNION ALL`. The source keeps the
  `LIMIT` it has, and at the oversample it does not normally cut; where it
  does, it must cut the sampled share of the big leaves, which is robust, and
  not the small leaves, which are the point.
- A tree of more than `sampleMaxLeafBranches` leaves is sampled over the
  parent as before, rather than sending a statement of a thousand branches.
  Named as a known limit.
- `verify` is given the catalog, as `extract` already is, so a join measured
  over a partitioned parent samples it the same way its statistics were.
- R5: both numbers in `config.ts` with a comment, a range, a `DBTRUTH_*`
  variable and a flag. R8: a leaf is named in SQL only from the catalog,
  through `qualified()`.

**Edge cases.**
- A tree whose every leaf is small: the parent's estimate is then at or under
  `sampleRows` and the plain `LIMIT` form is used, as before, with no
  sampling at all.
- A tree with a foreign table in it has no leaves in the catalog (it already
  carries none) and is sampled over the parent as before.
- A leaf with no estimate and no pages counts as small and is read whole.
- Sub-partitioning: the leaves are the ordinary tables at any depth, which is
  what the catalog already collects.
- `REPEATABLE` stays on every sampled branch, so a rerun still reproduces.
- The fallback to the plain form when a sampled source is rejected stays.

**Tests.** A new `skew` fixture: a tree of 200,000 rows beside a 50-row leaf
holding the only `SHIPPED`. The anomaly is seen at every one of the seeds 1 to
10, where seven of them missed it before. Unit tests over synthetic leaf lists
pin the chosen SQL: which leaves are read whole, that they come first, that
the cap falls back to the parent, and that a plain relation's statement is
unchanged byte for byte. Sabotage: the whole-read branch dropped; the page
threshold inverted; the small leaves put last; the cap applied always.

**Acceptance.**
- A1 On the `skew` fixture the anomaly in the small leaf is seen at every seed
  from 1 to 10, and `status` reports two distinct values.
- A2 A plain relation's sampled statement is byte for byte what it was.
- A3 A leaf at or under the page threshold is read whole and comes before the
  sampled leaves; one above it is sampled at the parent's percentage.
- A4 A tree over the branch cap falls back to one statement over the parent.
- A5 No leaf is described as a relation: not in `Table`, not in the model's
  input, and not among the snapshot's relations, and the schema fingerprint
  does not move. The statement a verdict carries does name the leaves it
  sampled, because that is the query a human reruns (R7).

**Docs.** README "How it works": how a partitioned table is sampled. NOTES
entry; CHANGELOG; `--help` through the two new tunables.

---

#### T8.10 Fan-out measured on a non-unique key (P0)

**Why.** The join measurement asks whether every non-null value of the
from-column is a key of the to-table. It answers with `EXISTS`, which says
"at least one match": it never counts how many. A join to a key that is not
unique therefore reads 100% hit rate, zero orphans and `confirmed`, while an
inner join over it multiplies rows and inflates every sum taken through it.

Reproduced on a scratch database: `orders` of 500 rows joined to
`customer_emails`, where 10 of 100 customers hold a second row.

```
left rows                        500
rows with a match                500      hit rate 100%, 0 orphans, confirmed
OUTPUT rows of the inner join    550
max rows per key on the right      2
SUM(total_cents) truth       500,000
SUM after the join           550,000
```

Asked for by two readers of the Reddit thread independently, which is some
evidence it is the first thing a person misses. It is the same class as T8.8
and T8.3 and the worst of the three: an orphan drops a row, which someone
eventually notices, and a duplicate key inflates a total, which nobody does.

**Build.**
- Alongside the hit rate, for a relationship whose target is not proved
  unique: `maxRowsPerKey`, the most rows any one matched key holds in the
  target, and `fanOut`, the rows an inner join would return per matched
  left row. `fanOut` of 1 is a join that keeps its row count; 1.1 multiplies
  by a tenth.
- One statement more, over the sampled left rows grouped by their key, with
  one lookup per *distinct* key rather than per row, so an indexed target
  costs one index probe per key.
- Measured only where fan-out is possible. Where the target columns are the
  target's primary key, one row per key is a fact of the schema and no
  statement is sent: the common declared-key join pays nothing.
- The verdict does not change. A join that matches every row is a true
  relationship, and fanning out is a fact about using it, not about whether
  it holds, so the status stays `confirmed` and the written line says what an
  agent must do: that an aggregate through this join double-counts, and to
  deduplicate or aggregate before joining.
- `measure_join` and the per-table files carry the numbers. `check` compares
  them like any other, so a key that becomes non-unique after the snapshot is
  a change the report shows.
- Each measurement also says whether it was `exact` or sampled, so a caller
  can tell a clean check over a whole small table from one over a sample of a
  large one.
- R7: the statement is in the verdict, so a human reruns it. R5: no new
  threshold — "more than one row per key" is the definition of not unique,
  not a judgement to tune.

**Edge cases.**
- Target is the primary key: no statement, and no `maxRowsPerKey` in the
  numbers, so nothing in the output implies a measurement that was not taken.
- A composite relationship (T8.2): the whole tuple is the key, grouped whole.
- A conditional branch (T8.3's `when`): measured over the branch's rows only.
- No matched row at all: `fanOut` has no denominator and is left out.
- A filtered relation (T8.3) or an unreadable one: no statement, as now.
- The budget: the statement is a measurement like any other and is skipped
  when the budget is gone, leaving the hit rate it already has.

**Tests.** A `fanout` fixture: 500 orders against 100 customers of whom 10
hold two rows, so the join is 100% with `maxRowsPerKey` 2 and `fanOut` 1.1,
and a second join to a primary key that takes no statement and reports no
fan-out. The written line tells an agent to deduplicate. `check` reports a
key that gains a duplicate after the snapshot. Sabotage: the statement
dropped; `maxRowsPerKey` read as the count of keys; the primary-key shortcut
applied to every target; `fanOut` inverted.

**Acceptance.**
- A1 A join to a non-unique key reports `maxRowsPerKey` and `fanOut` beside
  its hit rate, with the numbers the fixture's header gives.
- A2 The written line says an aggregate through it double-counts and what to
  do instead.
- A3 A join to a primary key sends no extra statement and carries no fan-out
  numbers.
- A4 Every measurement says whether it was exact or sampled.
- A5 `check` reports a key that becomes non-unique after the snapshot.

**Docs.** README "How it works": what fan-out is and why a 100% join can
still be wrong. NOTES entry; CHANGELOG.

---

### Phase 12: what an analysis of 0.6.0 found

A codebase analysis of 0.6.0 (commit `c447934`, 2026-12-21) reproduced each
defect it reports on Postgres 16 before any code changed. The three with a
one-line cause came first. The fourth, a server's error message that quotes a
value and reaches prompt A in the default mode, wanted a decision, which T12.4
makes. A fifth, a key typed as a domain over text shown in sample rows, is
T12.5. Two relations that share a per-table file name are T12.8, and a
dead-table age that reads whole tables is T12.9, once the owner had decided it.

#### T12.1 A foreign key to a partitioned table is one join (P1)

**Why.** Postgres enforces a foreign key that references a partitioned table
with a constraint row of its own for every partition under the target, each
with `conparentid` set, beside the row the user declared. `listKeys` adds
every row whose referenced relation it can name, partitions among them, while
the extract folds partitions into their parent. So one key read as several:
the declared join, measured, and one join per partition, each `not measured:
unknown table accounts_1`. Reproduced on a scratch database:
`payments.account_id` declared against `accounts`, partitioned in two, gave
three joins in `payments.md`, two of them unmeasurable; the summary counted
all three among the joins the schema declares; prompt A was sent keys to two
relations it is never shown; and the schema fingerprint held them too.

**Build.**
- `listKeys` keeps a foreign key only where it is declared, `conparentid = 0`.
  The rows Postgres adds for a referenced partition are left out. The
  partition bookkeeping (how many partitions declare keys of their own, and
  which) reads only declared rows already, and does not move.
- A schema with no key to a partitioned table: the same extract, fingerprint
  and output as before. One with such a key sees its fingerprint move once,
  since its description was wrong before: the first `check` after the upgrade
  notes that the schema changed.

**Edge cases.**
- A target partitioned two levels deep: Postgres adds a row for every
  partition at every level, and all of them are left out.
- A referencing table that is partitioned: its partitions' inherited rows were
  never claimed, since partitions are folded, and are not now.
- A key a user declares to one partition directly: declared, so kept, and not
  measured, as before (NOTES says why).

**Tests.** `test/sent.test.ts`, on a copy of `fixture_template`: `accounts`
partitioned in two, the second partition partitioned again in two, and
`payments` with a key to `accounts`. Without a key: one join of `payments`, to
`accounts`, confirmed; no join names a partition and none is unverifiable; the
summary counts the fixture's joins and this one. With `--dry-run`: the
request's `payments` carries one foreign key. Sabotage: every constraint row
kept again.

**Acceptance.**
- A1 Without a key, a foreign key to a partitioned table is measured as one
  join, to that table, and no join names a partition.
- A2 The request for prompt A carries the key once, to the partitioned table.

**Docs.** NOTES entry; CHANGELOG, in a new Unreleased section above 0.6.0's.
That moves 0.6.0's section from the top, which T11.6's `changelog` check
pins: the check allows one Unreleased section above it, as T11.4's did for
0.5.2, and NOTES names the change (4.4).

---

#### T12.2 A conditional join that fans out keeps a query that reruns (P0)

**Why.** R7: every verdict carries a query to rerun. A conditional (`when`)
join's query is its statement, then a note that gives `$1` (T2.3), which the
weighing (T2.2) keeps last. The fan-out statement (T8.10) is appended after
the note, so its `;` falls inside the comment and the two statements run
together; and when the join is weighed too, the weighing takes the last
`note.length` characters for the note and cuts them off the fan-out
statement instead. Reproduced on a scratch database: a branch of
`notes.subject_id` to `ledger.account_no`, a non-unique key, whose stored
query ends its first statement inside `-- $1 = 'account';`, holds a fan-out
statement cut 18 characters short (`WHERE t."acc;`), and gives the note
twice. The numbers are right, and `check` never runs a stored query, so no
verdict was wrong; the query a person or an agent is handed cannot be rerun,
in `--json`, the snapshot, prompt B and `measure_join`'s answer.

**Build.**
- `measureRelationship` keeps the join's statement, then the fan-out
  statement where one was measured, then the note: the note stays last, as
  the weighing expects, and is given once.
- No other query moves: a join with no condition has no note, and one to a
  unique key sends no fan-out statement.

**Edge cases.**
- Weighed: three statements, the join's, the fan-out's and the weighing's,
  then the note.
- Not weighed (a stated claim): two statements, then the note.
- A fan-out statement that fails, a join that is skipped and an empty source
  keep the statement and the note, as before.

**Tests.** `test/fanout.test.ts`, on a copy of `fanout_template` with a
`contacts` table whose `channel` column says which table `customer_id`
points at: the `email` branch, to `customer_emails.customer_id`, which holds
two rows for ten of its keys. For the claim inferred, so weighed, and stated,
so not: the query ends with the note, gives it once, and splits at `;` into
the statements sent, in the order sent; each reruns with `$1` bound to the
numbers kept. Sabotage: the fan-out statement appended after the note again.

**Acceptance.**
- A1 A weighed branch of a join to a non-unique key keeps the join's, the
  fan-out's and the weighing's statements, each of which reruns to the
  numbers kept, and the note once, last.
- A2 A branch of a join to a non-unique key that is not weighed keeps the
  join's and the fan-out's statements, and the note once, last.

**Docs.** NOTES entry; CHANGELOG, under Unreleased.

---

#### T12.3 A member of the owning role bypasses row level security as the owner does (P1)

**Why.** Postgres applies a relation's policies to every role except a
superuser, a role with `BYPASSRLS`, and the relation's owner where the
relation does not `FORCE ROW LEVEL SECURITY`; and the owner, there, is any
role with the owner's privileges, so a member of the owning role that inherits
them bypasses the policies too. T8.3's predicate compared `relowner` with
`current_user` alone. Reproduced on a scratch database: a LOGIN role in the
group role that owns `tickets` read all 100 of its rows, 50 of them ones the
policy would hide, while `doctor` told it row level security filtered
`tickets`, and a run left the dead-table claim over it unmeasured. Nothing
was reported wrong; measurements were lost, for tables owned by a group role
that application roles belong to, which is a common setup.

**Build.**
- `FILTERED_BY_ROW_SECURITY` becomes the server's own answer for the
  connected role, `row_security_active(c.oid)`, which Postgres 9.5 and later
  have. It covers the superuser, `BYPASSRLS`, the owner and a role with the
  owner's privileges, and `FORCE ROW LEVEL SECURITY`, and reads flags and
  memberships, never a policy. `doctor` and the extract still share the one
  definition.
- Every role this did not affect gets the same answer as before; a member of
  the owning role that inherits its privileges is filtered only where the
  relation forces the policy.

**Edge cases.**
- A member that does not inherit the owner's privileges (`NOINHERIT`): without
  `SET ROLE` it is not the owner, so every policy filters it, as before.
- A role with `BYPASSRLS`, which the fixture lacked: it bypasses every policy,
  the one that forces the policy on its owner included.
- The superuser, the owner and the owner of a relation that forces the policy
  keep T8.3's tests, unchanged.

**Tests.** `test/rls.test.ts`, over three roles added to `rls.sql`:
`tickets_team`, a member of `tickets_owner` that inherits; `tickets_auditor`,
a member that does not; and `rls_bypasser`, with `BYPASSRLS`. `doctor` and a
full run for each. Sabotage: the comparison with `current_user` alone again;
and membership taken without inheritance (`pg_has_role(..., 'MEMBER')`).

**Acceptance.**
- A1 `doctor` counts a member of the owning role that inherits its privileges
  as the owner: of `rls`'s three relations, only the one that forces the
  policy is filtered.
- A2 In a full run, such a member measures a relation that does not force the
  policy over all its rows, as the owner does, and nothing over one that does.

**Docs.** NOTES entry; CHANGELOG, under Unreleased; `docs/setup.md`'s
paragraph on row level security names the member of the owning role.

---

#### T12.4 A server's message that can quote a value is not passed on (P0)

**Why.** A statement over a relation that fails is told in the server's words,
unless its SQLSTATE is of class `22` or `P0`, whose words quote the value it
failed on (T5.1). The code does not tell the two apart. Text cast to
`regclass`, `regrole`, `regproc` or `regnamespace` fails with the code of a
missing table, role, function or schema, in words that quote the text, and
cast to `regtype` with a syntax error that does. A function raises any message
under any code (`USING ERRCODE`), `42501`, the code of a refused privilege,
among them. A function that builds a statement from a value fails with a parse
error that quotes it. Reproduced on copies of
the fixture, each with one view over one row that holds `canary_secret`: `npx
dbtruth --dry-run` wrote `"unmeasured": "relation \"canary_secret\" does not
exist"`, or the function's sentence, into the request a run sends by default,
which holds no value from any row (R3). The same words reach a verdict's
`skipped`, and with it the table files, the snapshot, prompt B, `check` and
the MCP answers.

Two more ways were found reproducing it. A function that raises `57014` is
told as a timeout, in its own words. And one that raises `08006` or `57P01`
stops the run with `database connection lost:` and the value, because T9.5
takes every error of class `08` or `57` for the end of the session. It is not:
the session goes on after a function's, and after that of a view over a
foreign table whose server is down, which stops the whole run too.

**Build.**
- The server's words are passed on only where they cannot quote a value:
  - a wrong name in the text dbtruth sent, which holds names and no value
    (values are bind parameters, R8): the code of a column, a table, a
    function or an operator the server could not find, or of types that do not
    fit, with a position. In a statement a function built such an error has an
    internal position instead, and in a row's text none. The position alone is
    not enough: text cast to `regtype` is read by the server's own parser, and
    from Postgres 14 the syntax error it raises has a position in the row's
    text, which it quotes;
  - an error raised by one of the server functions that word theirs from the
    catalog, a command or a setting: `aclcheck_error` (a refused privilege),
    `ProcessInterrupts` and, from Postgres 17,
    `ProcessRecoveryConflictInterrupt` (a timeout, a cancel, a shutdown, a
    replica's conflict with recovery), and `PreventCommandIfReadOnly` (a view
    that writes, in dbtruth's read-only transaction).
- Any other is told by its code: `the statement failed (SQLSTATE <code>)`.
  Classes `22` and `P0` keep their sentence.
- An error of class `08` or `57` ends the session only when it comes from
  those that end one: the server's interrupts, or a pooler, whose errors name
  no server function. Any other is a failed statement like the rest: its
  transaction is rolled back, and the run goes on.
- All of it in `safety.ts`, where the error is caught, so that no caller can
  pass on what it should not.

**Edge cases.**
- One code, both ways: `42P01` for a table that is gone keeps the server's
  words and for a cast to `regclass` does not; `42501` the same, refused by
  the server or raised by a function.
- Text cast to `regtype` that the server's parser cannot read: an error with a
  position that is not in dbtruth's text.
- With a bind parameter and without: two protocols, two paths to the rollback.
- A view over a foreign table whose server is down (`08001`): that view is not
  measured, and everything else is.
- A session the server does end while a statement runs keeps T9.5's tests,
  unchanged.
- A session a pooler ends, by PgBouncer's `query_timeout`: its error names no
  server function, and is told in its words.

**Tests.** `test/safety.test.ts`, on a copy of the fixture: each way a row can
fail a statement, after checking that the server's own message quotes the
value; each kind of words that is kept; and the session that goes on.
`test/mcp.test.ts`: a full run and every tool over views that fail in each of
these ways. `test/pooler.test.ts`: PgBouncer's own error. Sabotage: the rule by
SQLSTATE alone again; `42501` trusted by its code; a position trusted whatever
the code; every error of class `08` or `57` taken for the end of the session; a
pooler's error not taken for one; and no words kept at all.

**Acceptance.**
- A1 A statement that a row fails is told by its code, whatever the code: a
  cast to a name, a function's own error, a statement a function builds. The
  result holds no part of the value.
- A2 The server's words are kept where they cannot quote a value: a name in
  dbtruth's own text that does not exist, a refused privilege, a timeout, and
  a write in a read-only transaction.
- A3 A statement that fails with the code of a lost connection while the
  session goes on fails alone: the next one runs, read-only and under its
  timeout, and `lost()` says nothing.
- A4 Over views that fail in each of these ways a full run finishes, and
  neither prompt, nor `--json`, the snapshot, a table file or an MCP answer
  holds a value from them.

**Docs.** `docs/setup.md`: a troubleshooting row for the new sentence, and the
rows it touches; `docs/privacy.md`, what is told of a statement that fails;
guarantee 7 in `safety.ts`. NOTES entry, which names what it reverses in T5.1
and T9.5; CHANGELOG, under Unreleased.

#### T12.5 A declared key whose type can hold text is not shown (P0)

**Why.** A declared key column is shown whatever its values, an identifier by
declaration, unless its type is text (0.1.6). Whether it is was read from the
type's name as the catalog prints it, against a list. A domain over text has a
name of its own, and `citext` installed in a schema outside the search path is
printed with that schema, as T3.1's notes say; neither is on the list, so both
were shown. Reproduced on a scratch database, a key typed `email_address`, a
domain over text, beside the same key typed `text`:
- with `--with-samples` the request carried fifteen addresses of the first,
  one per sample row, and `"[hidden]"` for the second;
- by default, with no sample row sent, a condition on the first was measured:
  `email = 'person7@...'` over 1 row, and an address no row holds over 0, so
  that the answer tells which address exists. On the second both are refused,
  as T5.1 has it. A condition is measured only on a column with few, short
  values, so this needs a key of at most 50 of them, none over 30 characters.

Other types hold text and are not on the list either: `hstore` and `ltree`, an
array, a composite type with a text field, a range over text. Each can be a
key.

**Build.**
- A type is judged by the function that prints its values
  (`pg_type.typoutput`), which a domain takes from the type under it, however
  deep, and which neither the type's name nor its schema changes.
- A declared key is shown only when that function is one of a closed list:
  those of numbers, uuids, dates and times, booleans, enums, network addresses
  and bit strings. Any other type may hold text and counts as text: text under
  any name, `json`, `bytea`; an array, a range or a composite type, whose own
  entry does not say what it holds; and a type an extension adds.
- The mark travels beside the catalog's columns, as `nondeterministic` does: in
  nothing that is sent or written, and not in the schema's fingerprint.
- `typeFamily` answered two questions by the printed name. The one about text
  goes; the one about dates stays, as `isTimeType`, with the same answers.
- Prompt A says that declared keys are always shown. It was not so for a text
  key; it now says which are.

**Edge cases.**
- A domain over a domain; a domain over `citext`; an array of a domain.
- A foreign key column, as well as a primary key; a key over two columns, one
  of each kind, each judged by its own type.
- A key hidden for its type whose values are few and repeat: categorical by
  its values, and shown, as any column is.
- `--reveal` shows such a key, and `--hide` still wins over it.
- A domain over a number, a uuid, a date or an enum: shown, as its base is.

**Tests.** `test/keys.test.ts`, on a copy of the fixture: a table keyed by each
type a key can have and one that points at it, read in the request the command
line writes with `--with-samples`, and guesses at a key's value given to a run
with `--claims`. `test/mcp.test.ts`: the same guesses by `measure_join`.
Sabotage: the printed name judged by the old list again; the category `S` alone
for text; a domain judged by its own entry; a type off the list shown; every
key hidden; and the mark left in what is sent.

**Acceptance.**
- A1 With `--with-samples` the request holds no value of a declared key whose
  type can hold text, whatever the type is called, and still holds its type,
  null rate, distinct count and longest value.
- A2 A declared key whose type holds none is shown as before, and so is one
  typed as a domain over such a type.
- A3 A condition on a declared key whose type can hold text is not measured,
  and the answer for a value that exists is the one for a value that does not:
  `measure_join`, and a run given `--claims`.

**Docs.** `docs/privacy.md` and `SECURITY.md`, the rule on declared keys; prompt
A's sentence on it. NOTES entry, and the part on string matching, which names
`typeFamily`; CHANGELOG, under Unreleased.

#### T12.6 A foreign key with a PERIOD is measured as the server holds it (P0)

**Why.** Postgres 18 takes a foreign key whose last column is a range:
`FOREIGN KEY (room, PERIOD during) REFERENCES rooms (id, PERIOD valid)`. The
server holds a row when the target's rows with the same room cover its range
together. dbtruth compared the ranges for equality, so a key the server
enforces read `rejected`, 0 of 100 rows, and a rejected claim is left out of
`context/`: a valid declared key vanished, or `measure_join` told an agent to
"find the right key". Found during T12.5.

**Build.**
- `extract` reads `pg_constraint.conperiod`, in a statement every supported
  version accepts, and marks the key `period`. The mark is in what the model
  and `describe_table` are given, and not in the schema's fingerprint.
- `verify` measures a claim over exactly such a key's columns, in any order, by
  the server's rule: the target's rows with the same other columns that overlap
  the range, taken together (`range_agg`), contain it. A key only partitions
  declare counts too. Any other claim keeps its statement, word for word.
- The fan-out is measured over the overlap, though the target's key is unique:
  a range can overlap several of its rows.
- The verdict's numbers gain `period`, the place of the range among the
  columns, and the join's line says to join on the overlap (`&&`). Of a table
  joined to itself, it gives each side a name.
- The sampled keys take the types of the target's columns before they are
  looked up, as the server casts them: the target's index is GiST, which
  compares a column with its own type only.
- `check` measures a join by the rule its snapshot's run measured it by: one
  whose numbers have a hit rate and no `period` was compared for equality, and
  is compared so again, whatever its key is now.

**Edge cases.**
- A range that two rows of the target cover only together; one covered in part;
  one of a key the target does not have; a null in either column.
- A multirange; a domain over a range; a target whose unique key holds nulls; a
  key declared by a partition alone; a key added `NOT VALID`.
- A key from a table to itself; one whose two sides differ in type; a value
  finer than the target's precision.
- For `check`: a plain key replaced by one with a `PERIOD` on the same columns,
  and the other way round; a snapshot 0.6.0 wrote; one whose run could not
  measure the key.
- Postgres 12 to 17, which have no `conperiod`.

**Tests.** `test/period.test.ts`, on a copy of the fixture, skipped before
Postgres 18; `test/write.test.ts`, the prompts. Sabotage: equality again;
overlap alone; containment in a single row; the mark not read; the fan-out left
to the unique key; the mark in the fingerprint; a partition's key not looked
at; the snapshot's numbers not read by `check`, or read where they give no hit
rate; the table's own name on both sides; the types left as they are, in either
statement, or cast by name.

**Acceptance.** On Postgres 18; the checks of A1 to A7 fail on an older server,
where their tests are skipped.
- A1 A key the server enforces is confirmed at 100%, ranges that take two rows
  to cover among them.
- A2 A range covered in part, or for a key the target lacks, is an orphan.
- A3 The join's line gives the overlap to join on, with its fan-out, and the
  query kept reruns to its numbers.
- A4 `measure_join` and `describe_table` know the key, whichever of its columns
  is named first.
- A5 `check` finds a plain key replaced by one with a `PERIOD` on the same
  columns a regression once the ranges differ, since `context/` joins them on
  equality, and a key 0.6.0 rejected unchanged.
- A6 The join's line for a key from a table to itself names its two rows apart,
  and the join it gives finds each row's match and no other.
- A7 A key whose two sides differ in type is looked up in the target's index by
  all its columns, and no value is rounded to the target's precision.

**Docs.** `docs/how-it-works.md`, beside the key over more than one column;
`docs/check-and-ci.md`, how a claim is measured again; both prompts. NOTES
entry; CHANGELOG, under Unreleased.

#### T12.7 A domain is a date by its type, not by its name (P1)

**Why.** `isTimeType` takes a column for a date or a timestamp when its printed
type starts with `timestamp`. A domain prints its own name, so one called
`timestamp_ms` over a `bigint` is taken for a timestamp:
`date_part(unknown, bigint)` does not exist, the statement that measures the
table fails, and the whole table is reported as not measured. The other way
round, a domain over a date with any other name is not taken for one: it has no
year range and ages no table. Found during T12.5.

**Build.**
- `isTimeType` compares the whole printed type, not its start.
- `extract` asks the catalog whether a domain is over a date or a timestamp, by
  the function that prints its values, as T12.5 asks about text, and marks the
  column `dated`. The mark is only on such a domain's column, and not in the
  schema's fingerprint.
- The year range and the dead-table age read both.
- `check` does not date a table by a domain where its snapshot's run found rows
  and no date.

**Edge cases.**
- A domain over a domain; a domain over an array of dates; an array of a domain
  over a timestamp; a domain over text or a number in a schema whose name
  starts with `timestamp`; `timestamp(3)`.
- A domain over a timestamp whose name starts with `timestamp`: dated before,
  and still.
- `--hide` on a column so typed: no year range, and it ages no table.
- For `check`: a snapshot 0.6.0 wrote; one that dates the table; a table that
  had no rows, that lost them since, or that has a date column of its own.

**Tests.** `test/times.test.ts`, on a copy of the fixture, through the command
line; `test/write.test.ts`, prompt A. Sabotage: the start of the name again; the
whole name alone, no catalog; a domain over anything marked; the mark not read
by `extract`, or by `verify`; `--hide` passed over; the snapshot's numbers not
read by `check`; every date column passed over with the domains; a table that
had no rows taken for one that could not be dated.

**Acceptance.**
- A1 A table with a domain named like a timestamp over another type is measured,
  that column as its own type, and so is a suspicion that the table is dead.
- A2 A column typed as a domain over a date or a timestamp, whatever its name,
  has a year range when hidden and ages its table.
- A3 The first `check` after the upgrade finds no table dead that no row
  changed in.

**Docs.** `SECURITY.md`, `docs/privacy.md` and `docs/how-it-works.md`, where
they name dates; `docs/check-and-ci.md`, how a claim is measured again; prompt
A. NOTES entry, and the part on string matching; CHANGELOG, under Unreleased.

#### T12.8 Every relation gets a file and a name of its own (P1)

**Why.** `write` keyed the per-table files by path before it told equal paths
apart, so of `a/b` and `a_b` one had no file, and nothing said so. Over MCP
`context("a/b")` answered with the file of `a_b`. And two relations could have
one name: `public."sales.orders"` and `sales.orders` were both `sales.orders`.
Reproduced on a scratch database: eight relations, five files. On a copy of the
fixture, a key declared to `public."sales.orders"`, which every row satisfies,
was measured against `sales.orders` and read `rejected`.

**Build.**
- `write` gives each relation a path from the list of them, and the later ones
  of one path `~2`, `~3`. A name that is a file name as it is chooses first.
- `displayName` never gives two relations one name: a table of `public` with a
  dot in its name carries its schema, and a schema with a dot or a quote in its
  name is quoted. `bareName` undoes exactly that.
- `findTable` still finds such a table of `public` by its name alone, after any
  relation called that.
- `context` over MCP goes by the title of a file, not by its name alone.
- `--hide` and `--reveal` also take the name `context/` gives a relation.

**Edge cases.**
- A table named `a_b~2` beside `a_b` and `a/b`.
- Names that differ only by case, as before; or by how an accent is encoded.
- A schema `a` with a table `b.c` beside a schema `a.b` with a table `c`.
- A table of `public` named `public.orders`, beside `orders`.
- A name asked of `context` that comes to a file name another relation has.

**Tests.** `test/sent.test.ts`, on a copy of the fixture with such pairs;
`test/write.test.ts` and `test/schemas.test.ts` for the rules alone. Sabotage:
no `~n`; catalog order alone; accents as encoded; each half of `displayName`
and `bareName` as it was; `context` by file name; a second spelling before a
name, and none; `--hide` without the name `context/` gives.

**Acceptance.**
- A1 A run writes one file for each relation of the snapshot, titled with a
  name no other has.
- A2 A declared key to one of two relations that shared a name is measured
  against that one, and is in its file alone.
- A3 `context` answers each relation's name with its own file, and a name no
  relation has with none.

**Docs.** `docs/agents.md`, on `context`; `docs/setup.md`, the row on an unknown
table. NOTES entry; CHANGELOG, under Unreleased.

#### T12.9 The dead-table age is read from an index or a sample before every row (P1)

**Why.** The age of a table suspected dead is `max(c) FILTER (WHERE c <= now())`
over every date and timestamp column, and Postgres answers no aggregate with a
`FILTER` from an index. So the statement reads every row, on exactly the tables
too large to be counted; one that needs more than the statement timeout leaves
the claim `unverifiable`, its budget spent. Reproduced on 10 million rows,
2.1 GB, with an index on each of its two timestamp columns: 270,271 blocks
read for a value each index holds at its end.

**Build.**
- Of a table larger than `sampleRows`, a column that an index leads with is
  read by a subquery of its own, `(SELECT max(c) FROM t WHERE c <= now())`,
  which is one lookup in that index. The other columns keep the `FILTER` form
  and share one read; with none left, the table is not read.
- Where some are left, that one read is of a sample first, the sample the
  statistics are taken over. A value within `staleAfterDays` there proves the
  table alive: the claim is rejected, and the number kept is `ageDaysAtMost`,
  since the newest value may be newer still. Otherwise, a sample that failed or
  held no date included, every row is read, as before. The owner chose this
  over reading every row always and over leaving such a table unmeasured.
- Which columns those are is asked of the catalog, when a large table is
  suspected dead and has a column to date it by: a valid B-tree index over
  every row, the column first, in the type's default order.
- `ageDays` means what it did: the newest value up to now over every date and
  timestamp column. No verdict moves, but for a claim that timed out: only
  every row, or the indexes, can call a table dead.
- Prompt B is told what `ageDaysAtMost` is.

**Edge cases.**
- Nulls, dates to come, `infinity` and a column with no value at all.
- A partitioned table, by an index on the parent, and a materialized view.
- An index that cannot answer: partial, on an expression, the column second,
  hash, BRIN, or invalid. Its column is read like one with none.
- A sample whose newest value is exactly `staleAfterDays` old settles the claim;
  one a day older does not. A lone recent row the sample missed is found by the
  read of every row.
- A small table is counted, so read whole whatever its indexes: the same
  statement as before, and nothing asked of the catalog.
- A catalog that does not answer: every column is read as before.
- A column typed as a domain over a date (T12.7) is looked up in its index like
  any other. For `check`, a snapshot whose number is `ageDaysAtMost` dated the
  table, so the table is dated by its domains again.

**Tests.** `test/deadtable.test.ts`, on copies of the fixture with tables of
60,000 rows: what the plan of the kept query reads, and its numbers against
those of the statement that reads every row. `test/verify.test.ts`: when the
catalog is asked, what follows when it does not answer, and where a sample
settles the claim. `test/verdict.test.ts` and `test/write.test.ts`: the new
number. Sabotage: the indexes ignored; a partial or an invalid index taken for
a whole one; the bound at `now()` dropped from the lookup; the columns with no
index left out; a sample trusted to call a table dead; no sample read; and a
snapshot's `ageDaysAtMost` not taken for a date.

**Acceptance.**
- A1 The age of a large table whose date and timestamp columns each lead an
  index is read without a scan of it, and dead and live tables get the
  verdicts they are due.
- A2 The age read from indexes is the number a read of every row gives.
- A3 With nothing recent in a sample, the columns no index can answer for are
  read whole, in one scan, and only that calls a table dead.
- A4 A recent value in a sample keeps a table alive without a scan of it, and a
  recent row the sample missed still does, by the scan.

**Docs.** `docs/how-it-works.md`, what the age costs. NOTES entry; CHANGELOG,
under Unreleased.

#### T12.10 The README: what it shows is real, what it promises can be checked (P0)

**Why.** The owner asked for a README a user can trust fully, that is easy to
use and good to look at. Read against the code, the one of 0.6.0 did not
deserve that trust in places:
- `docs/demo.gif` shows 15 sample rows per table being sent, which stopped
  being the default in 0.5.0, and a first attempt by an agent that was written
  by hand. `docs/steps/1-measure.png` shows values a default run no longer
  writes.
- The workflow step it tells people to copy runs the Action's own default,
  0.4.1. On a database with a foreign key of two columns that version cannot
  read the snapshot today's dbtruth writes, so every pull request fails:
  `claims.relationships.0.from.column: Invalid input: expected string,
  received array`, reproduced with the Action's own script.
- It says that nothing but the database and the Anthropic API is ever talked
  to, and no test held `src/` to it.
- `SECURITY.md` gives an address "to be replaced by the maintainer", and the
  skill tells the agent that a run sends sample rows.

It was also hard to start from: requirements, costs, three steps and a quick
start said the same things twice before the first command that measures.

**Build.**
- `README.md`, in this order: one sentence, the picture, the promises in one
  line; Quick start (`init --skill`, the `.env`, `doctor`, then one row for
  each kind of reader: with a key, with Claude Code and no key, with neither);
  what you get; giving it to an agent; keeping it true on every pull request;
  "Don't trust it, check it", with a way to check each promise beside it; the
  test database; the comparison; the documentation; the license. Still under
  200 lines.
- Two pictures, drawn by `scripts/readme-images.mjs` from the README's own
  text, each in light and dark and for a wide and a narrow screen, each on a
  background of its own: npm's page is light whatever the reader's system is.
- What the README shows comes from a run anyone can repeat: the claims Claude
  Code wrote when asked the README's own sentence, kept as
  `test/fixtures/agent-claims.json`.
- The workflow snippets, there and in `docs/check-and-ci.md`, name the version
  of dbtruth to run.
- No module of `src/` opens a connection but through the Postgres driver and
  the two SDKs, and `git` is the only program one starts: a structure test.
- The old pictures stay in the repository, unlinked: npm's pages of 0.6.0 and
  earlier load them from `main`. The script that drew the GIF goes.

**Edge cases.**
- A reader whose system is dark, on npm's light page.
- A phone, where a wide picture's text would be a few pixels high.
- The Action's README, which links this one's `#in-three-steps`.
- A picture that does not load: its text says what it shows.

**Tests.** `test/shown.test.ts`, on the fixture: the file, the query's result
and the numbers the README shows. `test/readme.test.ts`: the pictures are what
the script draws, in every variant, each with a text; links in HTML resolve as
those in Markdown do; the comment is the one `docs/check-and-ci.md` shows,
which a test already compares with a real one; the snippets' version.
`test/structure.test.ts`: the network. Sabotage: a number changed in the
README; a picture edited by hand; a variant missing; another version in a
snippet; a `fetch` in `src/`.

**Acceptance.**
- A1 Before its first section the README says what dbtruth does, shows it in a
  picture, and gives its promises with a link to where each can be checked.
- A2 The file, the query's result, the comment and the pictures the README
  shows are what dbtruth writes on the test database.
- A3 Beside every promise is a way to check it, and the one that nothing else
  is talked to is held by a test.
- A4 Every command in the README works as written (manual: what each printed).
- A5 A workflow copied from the README or the documentation runs the version
  of dbtruth it ships with.
- A6 It reads well as GitHub shows it, light and dark, wide and on a phone
  (manual: the pictures looked at, and by whom).
- A7 T10.5's checks `A2` and `try` pinned the GIF, the box under it and the
  test database before the quick start. They pin the picture, the promises and
  the new order instead, every fact they held kept.

**Docs.** `README.md`, `docs/README.md`, `docs/check-and-ci.md`,
`SECURITY.md`, `CONTRIBUTING.md`, the skill, NOTES, CHANGELOG.

#### T12.11 Release 0.7.0 prepared (P0)

**Why.** 0.6.0 is on npm; T12.1 to T12.10 and T9.7 ship in 0.7.0. A minor, not
a patch: more key columns are hidden by default, some relations change their
name or file, a server's message is told by its code where it could quote a
value, and a database with a foreign key to a partitioned table sees its schema
fingerprint move once.

**Build.** Version 0.7.0, in the workflow steps the pages give too; the
"Unreleased" sections of CHANGELOG and NOTES become 0.7.0, the CHANGELOG's with
what to do when upgrading at its head. The version check of 0.6.0 takes any
0.x. Publishing, the tag and the release are the maintainer's.

**Acceptance.** A1 `npm run verify`, and the acceptance run no lower than it
stands, with no task of this release below 100. A2 The workflow steps name
0.7.0.

#### T12.12 The README: what you get without dbtruth, and with it (P1)

**Why.** The owner asked for a comparison of the two. The page shows a broken
join and the file a run writes, and never says what follows from them: a query
that runs without an error and answers with the wrong number.

**Build.**
- A section before the quick start, linked from the opening: three questions
  about the test database, each asked twice. Without dbtruth the query goes by
  the names of tables and columns; with it, the same query is changed by what a
  file under `context/tables/` says, in that file's words, and by nothing else.
  A last row says what happens when a join breaks later.
- Under it, that a good agent with a few tables may need no tool at all. That
  stood at the end of "How it compares" and moves here, where a reader who has
  just seen the table needs it.
- The page stays under 200 lines: the lines come from its layout, and no fact
  it states goes.

**Edge cases.**
- A reader who takes the table for a promise that an agent answers better.
  None was measured that would carry it, so the page does not say it.
- The test database changes, or the wording of a file does: the test reads
  both sides from the page and runs them.
- A phone, where the table has three columns.

**Tests.** `test/shown.test.ts`, on the fixture: each question's two queries,
taken from the page, return the numbers beside them; what the page quotes from
a file is in the file a run writes, and names the change between the two
queries. Sabotage: a number changed on either side; a quote the file does not
hold; the fix of the join in `src/` worded another way.

**Acceptance.**
- A1 Before the quick start, and linked from the opening, the page shows what
  a question about the test database is answered without dbtruth and with it.
- A2 Every number in it is what its query returns on the test database, and
  every change between the two queries is one a file of `context/` names.
- A3 Beside it the page says when no tool is needed, and nowhere that an agent
  answers better with dbtruth.
- A4 The page is still under 200 lines and has lost no fact (manual: what
  moved, and where to).
- A5 It reads well as GitHub shows it, light and dark, wide and on a phone
  (manual: looked at, and by whom).

**Docs.** `README.md`, `docs/README.md`, NOTES, CHANGELOG.

### Phase 13: what a check of 0.7.0 with its Action found

The Action was checked on 2026-12-22 with the method of phase 12: what a user's
workflow does, run for real. Most of what it found is the Action's, and is
fixed there. What follows is dbtruth's own. It ships in 0.7.1.

#### T13.1 An install brings the versions that were tested, and no others (P0)

**Why.** An install of dbtruth brings 23 packages. 20 of the 25 entries that ask
for them name a range, and npm answers a range with the newest version there is
that day. So a user of `npx dbtruth`, and every workflow that runs the Action,
gets a package's new version the day it comes out, whatever is in it. Seen with
0.7.0 on the day of its release: six of the 23 arrived in a version no test here
had run, `pg` 8.23.1 among them, where the lock had 8.23.0.

**Build.**
- `package.json` names all 23 under `dependencies`, each at one exact version,
  the lock's. A range inside one of them then finds the version already there.
- First the lock moves to what users get today, so that 0.7.1 takes nobody back
  a version: `commander` 15.1.0, and `pg` 8.23.1 with the three packages of its
  own that moved. None is younger than two weeks: `@babel/runtime` 7.29.20 came
  out a week ago and stays out.
- `scripts/pack-smoke.mjs` compares what the installed package brought with
  that list.
- Not a lock file inside the package, `npm-shrinkwrap.json`: npm 12 no longer
  reads one, and npm 10 and 11 install the development packages it lists as
  well. Not the packages themselves inside the package: 3,534 files in place of
  21, for anyone who wants to read what they run.

**Edge cases.**
- npm 10, 11 and 12, which place packages each in their own way.
- A project that has some of the 23 in another version.
- An update that brings a package of its own, or a second version of one.

**Tests.** `test/structure.test.ts`: `dependencies` is exactly the lock's list
of packages an install brings, name and version. The package smoke test: the
installed package brought exactly those. Sabotage: a range in place of a
version; a package of a package left out; the lock moved without
`package.json`; a range for a package that has a newer version out.

**Acceptance.**
- A1 `package.json` names every package an install brings, each at one exact
  version, the one the lock holds and the tests ran with.
- A2 The packed package, installed into an empty project, brings exactly those.
- A3 So it does with npm 10, 11 and 12 by `npx`, while newer versions are out
  (manual: what each brought).
- A4 It works in a project that has other versions of the same packages
  (manual: which, and what ran).
- A5 T9.7's test asks for a range for `zod`, and T12.10's counts five
  `dependencies`. The first asks for an exact version instead, above the same
  floor; the second counts the packages `src/` imports.

**Docs.** The README's promise, with a way to check it; `SECURITY.md`, with what
it costs; `CONTRIBUTING.md`: how to move a version; NOTES, CHANGELOG.

#### T13.2 A release is built in one job and published in another (P0)

**Why.** The job that may publish to npm and write to this repository also
installs and runs the 64 development packages, and at its end the published
package with its 23. Any of them could use those rights while the job runs. None
was seen doing so.

**Build.** `.github/workflows/release.yml`, in three jobs:
- `build` may only read. It checks the version, installs, runs the typecheck and
  the tests that need no database, builds, packs, and hands over the package and
  the release's text. It keeps no token in its checkout and takes no cache from
  another run.
- `publish` holds the rights, and runs nothing but npm and `gh`: it publishes
  the package it was handed, then tags and makes the release.
- `try` has no rights at all, and runs the published package.
- Nothing changes on npmjs.com: npm knows the workflow by its file name.

**Edge cases.**
- Started on another branch, or a build that fails: nothing is published.
- The two files handed over lie in one folder of their own. From two places they
  would arrive in the folders they came from.
- `gh` outside a checkout has to be told the repository.
- A package already packed: `npm publish` runs no script of it, and records its
  provenance as before.

**Tests.** `test/ci.test.ts`: which job has which rights, and what the one that
can write runs; that what is published is what was packed. Sabotage: a right
given to `build`; one given to `try`; `npm ci` in `publish`; the token kept; the
cache back; another file published; `needs` dropped.

**Acceptance.**
- A1 One job has rights to write, and it installs nothing but npm, at one exact
  version.
- A2 What it publishes is the package the tested job packed.
- A3 The job that runs the published package has no rights.
- A4 The jobs' steps work as written (manual: run on GitHub without the right to
  publish, and against a registry on this machine).
- A5 The test on this workflow asks for `npm publish` alone and for the same
  actions as `ci.yml`. It asks for the packed file instead, and that an action
  both use is at the same commit; every action of either is pinned.

**Docs.** The workflow's own comments, `SECURITY.md`, NOTES, CHANGELOG.

#### T13.3 Spaces around the database URL are left out (P1)

**Why.** A secret pasted with a space before it fails every pull request with
`the host in the URL was not found; check its spelling`. The host is spelled
right, and GitHub hides the value, so nothing shows what is wrong. A space after
it is `the database named in the URL does not exist on that server`. A line
break or a tab at either end was never a problem.

**Build.** White space at either end of `--url` or `DATABASE_URL` is cut off
where every command reads it. A URL of nothing else counts as not set.

**Edge cases.**
- `--url` of spaces alone, with `DATABASE_URL` set: that one is used, as with an
  empty `--url`.
- A space inside the URL stays: it is part of it.
- A quoted value in a `.env`, which keeps its spaces.

**Tests.** `test/safety.test.ts`: each of these. `test/doctor.test.ts`, on the
fixture: a URL with spaces around it connects. Sabotage: only one end cut; only
the environment's value cut; spaces alone kept as a URL.

**Acceptance.**
- A1 With white space around the URL, from `--url`, the environment and a
  `.env`, a command connects.
- A2 White space alone reads as no database URL.

**Docs.** `docs/setup.md`, NOTES, CHANGELOG.

#### T13.4 The column of a problem over two tables: a test (P2)

**Why.** `check` looks for a problem's column in the first of its tables, where
the claim puts it. Changed on purpose to look in every one, no test noticed. A
claim over two tables would then read `stale`, which fails a build by default,
with nothing lost.

**Build.** Nothing in `src/`.

**Tests.** `test/check.test.ts`: a problem over two tables with a column only
the first has is unchanged; it is stale once the first loses the column, and
once the second is gone. Sabotage: the column looked for in every table; in the
last; in none.

**Acceptance.** A1 Those three.

**Docs.** NOTES.

#### T13.5 Release 0.7.1 prepared (P0)

**Why.** 0.7.0 is on npm; T12.12 and T13.1 to T13.4 ship in 0.7.1. A patch:
nothing that is measured, written or sent changes, and `context/` stays valid.

**Build.** Version 0.7.1, in the workflow steps the pages give too; the
"Unreleased" sections of CHANGELOG and NOTES become 0.7.1, the CHANGELOG's with
what to do when upgrading at its head. The version check of 0.7.0 takes any 0.x.
Publishing, the tag and the release are the maintainer's.

**Acceptance.** A1 `npm run verify`, and the acceptance run no lower than it
stands, with no task of this release below 100. A2 The workflow steps name
0.7.1. A3 `check` reads a snapshot 0.7.0 wrote as unchanged (manual: how many
claims).

#### T14.1 The README links the Action (P2)

**Why.** The Action's README links dbtruth, and dbtruth's names the Action
without a link: a reader on GitHub or npm has nothing to click.

**Build.** The first mention of the Action in "Keep it true on every pull
request" links its repository.

**Tests.** `test/readme.test.ts`: that first mention is the link. Sabotage: no
link; a link to dbtruth itself; the link on a later mention only.

**Acceptance.** A1 The first mention links the Action's repository.

**Docs.** README, NOTES, CHANGELOG.

#### T14.2 The README for a reader who writes no SQL (P1)

**Why.** The README is right and dense. Someone who does not know what a join is
cannot tell what goes wrong without dbtruth.

**Build.** A paragraph in plain words before the first section. Pictures of the
three questions, of the three steps, of an agent at work and of a pull request,
drawn by `scripts/readme-images.mjs` with the page's own numbers. The quick start
in numbered steps. Nothing the page says is dropped. The limit of 200 lines
counts the lines to read, not a picture's markup.

**Tests.** `test/readme.test.ts`: the plain words hold no term of the trade; the
pictures show the numbers of the table and of the comment, and a number changed
or gone on the page changes them or stops the script. Sabotage: a number written
into the script; the plain words with a term; a picture left out of the page.

**Acceptance.** A1 The plain words. A2 The pictures' numbers. A3 Every sentence
and link of the page before is on it still (manual).

**Docs.** README, NOTES, CHANGELOG.

#### T14.3 Release 0.7.2 prepared (P0)

**Why.** npm shows the README of the last version published. T14.1 and T14.2
reach its page only with a release. A patch: nothing in `src/` changed.

**Build.** Version 0.7.2, in the workflow steps the pages give too; the
"Unreleased" sections of CHANGELOG and NOTES become 0.7.2, the CHANGELOG's with
what to do when upgrading at its head. The checks of 0.7.1 that pinned its
version take any 0.x. Publishing, the tag and the release are the maintainer's.

**Acceptance.** A1 `npm run verify`. A2 The workflow steps name 0.7.2. A3 The
package differs from 0.7.1 in the README and the version alone (manual: which
files).

### Phase 15: a README an agent can rely on

`context/README.md` is what an agent is told to read first: the line for
`CLAUDE.md`, the skill and the `context` tool all name it. Until 0.7.2 a model
writes it in a second request. So it is missing without a key, with `--claims`,
which is how Claude Code builds `context/`, and on a database too large for that
request: the three cases dbtruth is for. And where it is there it can be wrong:
NOTES lists what it got wrong in every recorded run ("Known limits", 0.4.0). It
ships in 0.7.3.

#### T15.1 What was measured and not said (P0)

**Why.** A README can say no more than the files it sums up, and they keep back
what an agent needs most. Read against a real database of 418 tables: 52 joins
that the names suggest match less than half their rows, nearly all of them real,
with 0 for "none". `llx_societe.fk_departement` finds its department on 4 of 13
rows. Such a join is `rejected`, and no file mentions it, so an agent joins on it
and loses the rest without an error. A join confirmed at 96.9% does not say that
the other 926 rows are dropped. A table that row level security hides reads `no
rows`, and one the role may not read says nothing at all.

**Build.**
- A rejected join is a line in both its tables' files, with its numbers. The line
  no longer says that the columns do not relate, which the numbers cannot show:
  it is the wrong key, or a value that stands for none.
- A confirmed join with orphans says how many, where they lie, and what an inner
  join does.
- A relation filtered by row level security, or that could not be read, says so
  where its size stands. Its comment is in its file.
- A join is `stated` where the catalog declares it and `inferred` everywhere
  else, whatever the answer says of it; what a table is for is always a model's
  word, so always `(inferred)`.

**Edge cases.**
- A rejected suspicion stays out: there a rejection means there is no problem.
- A key declared on partitions only; one whose columns the answer gives in
  another order; a condition on a declared key's column.
- A join on weak evidence that loses rows too.
- A materialized view never refreshed, which has a reason of its own.
- A comment over several lines.

**Tests.** `test/write.test.ts`, `test/verdict.test.ts`, `test/rls.test.ts`,
`test/keys.test.ts`: each of these. Sabotage: the rejected join left out again;
the orphans of a confirmed one unsaid; `no rows` for the filtered table; the
answer's basis kept.

**Acceptance.**
- A1 Every join that was measured is in both its tables' files, with its counts.
- A2 No file says `no rows` of a relation whose rows the role could not count.
- A3 `(inferred)` is on every join the catalog does not declare, and on no other.
- A4 The tests and checks that pin the old wording of a rejected join, and that
  it is left out, change with it; NOTES names each.

**Docs.** `docs/how-it-works.md`, the skill, NOTES, CHANGELOG.

#### T15.2 `context/README.md` on every run, from the measurements (P0)

**Why.** Above. In a test on that database an agent reported `There is no
context/README.md, so I read only the per-table files`.

**Build.**
- `write.ts` renders `README.md` from `Verified`, as it has rendered the table
  files since 0.1.8: first the joins that lose rows, that do not hold, that
  multiply rows, and the other confirmed problems; then every relation with its
  size and what it is for; then the joins that hold; last what was not measured.
- What a table is for is its comment, in quotes, or else the model's words. No
  sentence of the file is a model's but those, and the file says so.
- `ENTITIES.md` is rendered too, from the entities a model named; a run without
  a model has none.
- The second request goes, with its prompt: nothing is left for it to write. A
  run makes one request, the one `--dry-run` shows.
- `readmeMaxTokens` (7,500) is the most the file takes. A list that does not fit
  is cut to the lines that count most, and says how many it left out and where
  they are. The findings take half at most where the relations need the rest.

**Edge cases.**
- No key; `--claims`; a key; a run without a key after one with.
- A database over the model's input limit; no relation at all; none examined; no
  join; only views; 300 relations; thousands of relations and broken joins.
- A name that is no file name, two names of one file, a name with a line break.
- A comment or a model's words with line breaks, headings or 5,000 characters.
- A materialized view never refreshed, partitions, a size unknown or estimated.
- A composite key, a condition, a `PERIOD` key, a table joined to itself; a join
  on weak evidence; one that loses rows and multiplies them too.
- A suspicion that names more tables than it was measured over.
- Claims and relations in another order: the same bytes.

**Tests.** `test/contextreadme.test.ts`: each of these, and that every count of
the README is its table's file's. On the fixtures: with no key, with `--claims`
and from the API, the last two with the same claims giving the same files; the
file `docs/how-it-works.md` shows is the one a run writes. Sabotage: a count
taken from another number; the cut without its line; a list cut from its end; the
file left out without a key.

**Acceptance.**
- A1 Every run that measures writes `context/README.md`: with no key, with
  `--claims`, with a key, and over the model's input limit.
- A2 Every relation is in it once or counted as left out, and so is every claim
  that was measured or could not be; each number is the one its file gives.
- A3 It is never longer than `readmeMaxTokens`, and a list it cuts says so.
- A4 A run makes one request, and `--dry-run` writes that one.
- A5 The same claims on the same data give the same bytes, in any order.
- A6 Tests and checks that pin the second request, its prompt or the lines that
  say the file is not written change with them; NOTES names each.

**Docs.** README, `docs/`, `SECURITY.md`, the skill, `doctor`'s note, NOTES,
CHANGELOG.

#### T15.3 Spellings counted on every run, with a model or without (P1)

**Why.** In a test of 30 questions on 15 tables, every wrong answer an agent
gave without dbtruth came from one value spelled in several ways, and a run
without a key measured none of them: only a model proposes that, and by default
it is shown no values, so it can only guess.

**Build.** After the claims are measured, one statement for each table that has
columns of a few short values counts those values with case and outer spaces set
aside. A column with fewer that way becomes a suspicion like a model's, measured
like one, so `check` measures it again.

**Edge cases.**
- A column a model named already: once, with its words.
- A column `--hide` names; one with many values; a table row level security
  filters or that could not be read; a column of numbers.
- The budget spent: the claims come first, and what is left is not searched.

**Tests.** On the fixture without a key: `orders.status`, and nothing else; each
edge case. Sabotage: a hidden column counted; a column named twice; the search
before the claims.

**Acceptance.**
- A1 Without a key, the fixture's one column with several spellings is found,
  and the run exits 2 for it.
- A2 No column is claimed whose values do not differ so, and no value is shown.
- A3 `check` measures it again with no model.
- A4 Tests that expect a run without a model to claim joins alone change; NOTES
  names each.

**Docs.** README, `docs/`, NOTES, CHANGELOG.

#### T15.4 Every declared join is measured, whatever a model had room for or left out (P1)

**Why.** Over the model's input limit whole tables are dropped from what it is
sent, and with them from everything else: no file, no size, no declared join. And
a model is told to propose every declared join, and may forget some, as an agent
that answers in its place may. Either way a run with a model then knows less than
one without: the README lists fewer tables, and says of a join the server itself
enforces that it is not known to hold.

**Build.** Only the request is trimmed. Every relation examined keeps its file
and its size. The joins the schema declares and the answer leaves out are measured
beside the claims, as a run without a model measures them.

**Edge cases.** A join declared between a relation that was sent and one that was
not; one the answer proposed as well, with its columns in another order; an answer
with no claim at all.

**Tests.** The fixture at a limit of 500 tokens, and with answers that leave the
declared joins out. Sabotage: the trimmed extract measured; the declared joins left
to the answer; one measured twice.

**Acceptance.**
- A1 Every relation examined has its file and its size, whatever the request had
  room for.
- A2 Every join the schema declares is measured on every run, once.
- A3 The request is no larger than before, and the line that announces it still says
  what was dropped.
- A4 Tests that expect the answer's claims alone change; NOTES names each.

**Docs.** `docs/setup.md`, `docs/agents.md`, NOTES, CHANGELOG.

#### T15.5 The rows a join multiplies: counted without an index, said when not, watched by `check` (P0)

**Why.** Found while T15.2's list of the joins that hold was written. How many
rows one key holds is counted by a lookup per sampled key. Where the target has
no index on the column each lookup reads the whole table: on a million rows the
statement runs into its timeout, the failure is dropped without a word, and the
join reads `confirmed, 100.0% of 49980 sampled rows match`, though every sum
taken through it is five times too high. A join on a column no index serves is
where repeated values are most likely. And `check`, which the README of
`context/` names for what has changed since, compares the hit rate alone: a
duplicate that starts to double a join's sums is `unchanged`.

**Build.**
- The statement joins the sampled keys to the target and groups what it finds,
  so the server reads the target once, or its index where that is cheaper.
- When it still could not be counted the verdict carries the reason, and the
  join's line and the README say that the join may multiply rows. No sentence
  calls every join clean then.
- `check`: a join whose every key held one row, and one now holds several, is a
  regression, and the other way round improved; one the snapshot says nothing of
  is a change, which fails no build unless it is asked to.

**Edge cases.**
- A target with an index, without one, with no matching row, with no row at all;
  a key over two columns; a branch; a `PERIOD` key; both sides compared as text.
- A snapshot of 0.7.2, which does not say that a count failed: an upgrade alone
  fails no build.
- A target that is its whole primary key: no statement, as before.

**Tests.** A join to 200,000 rows without an index within a timeout of a few
seconds; the same numbers as before on the `fanout` fixture; a failed count in
the verdict, the table's file and the README; each move in `check`, with its exit
code. Sabotage: the lookup per key; the reason dropped; the move not looked at.

**Acceptance.**
- A1 The fan-out of a join to a large table without an index is counted, and
  every number on the fixtures is as it was.
- A2 Where it was not counted the join's line and the README say so, and the
  README calls no such join clean.
- A3 A key that comes to hold several rows is a regression in `check` and fails
  the default build; a snapshot of 0.7.2 on unchanged data fails none.

**Docs.** `docs/how-it-works.md`, `docs/check-and-ci.md`, NOTES, CHANGELOG.

#### T15.7 A sample reaches every part of a table, or says that it does not (P0)

**Why.** A `LIMIT` bounds what a sample reads, and rows come in the order of the
file: what the limit cuts off is the newest. Nothing said so. Found by a test of
T15.3's, then looked for elsewhere, on one scratch database of a million rows a
table, where the rows without a match are all among the newest:

```
                                              said                          true
a tree of 180 daily partitions, 2,500 rows    100.0% of 150000 sampled      91.7%
  each: the first 60 days fill the limit
a table of 1,000 rows when last analyzed      100.0% of 50000 sampled       70.0%
one of 80,000 rows then                       100.0% of 150000 sampled      70.0%
a view over one of them                       100.0% of 50000 sampled       70.0%
```

All four stood in `context/README.md` under "Joins that hold". A table that
passes `sampleRows` between two runs of autovacuum is enough. T8.8 read small
partitions whole on the ground that a tree of small ones is small; it is not.

**Build.**
- **Partitions.** The small leaves of a tree are read whole, the smallest first,
  while together they hold no more rows than a join may lose of a sample and still
  be confirmed: read whole they count for more than their share, and so bounded
  they are told and turn no verdict over. The others are sampled row by row.
- **A scan that contradicts the estimate it was made from.** One that gives as
  many rows as its limit allows, or fewer than one part in `sampleOversample` of
  what was asked for. The relation is sized again, from its files as they are now
  and the pilot that sizes a table never analyzed, and read again, once.
- **What cannot be sampled**, a view of more rows than a sample, is still read
  from its start. Its joins say so, in every file and in `measure_join`'s answer.
- **An inferred join tested on so few rows that a broken one could pass** says in
  the README how many they were.
- A list of values, and a column in which a sample found none, say that a sample
  is what was read.

**Edge cases.** A leaf analyzed while small and grown since; a tree of more
leaves than `sampleMaxLeafBranches`; an estimate far too high, after a large
delete; a pilot that finds nothing; a relation that row level security filters,
or with a foreign partition; a view of fewer rows than a sample, read whole; a
join under a condition, where the rows read are not counted.

**Tests.** `test/cut.test.ts`, on a copy of the fixture with the table's shapes
above at a fiftieth of the size. Sabotage: every small leaf read whole again; the
rest of them by pages; no second size; a second size without its leaves; the
mark left out of each file.

**Acceptance.**
- A1 In a tree of any number of small partitions every one is read, and a join
  from it has the share of all of its rows, within what a sample errs by.
- A2 The same for a table that has grown or shrunk past its estimate, and its size
  is given as it is now.
- A3 A join from a view of more rows than a sample says that only its first rows
  were read; one of fewer is whole and says nothing.
- A4 A join the README lists as holding on too few rows to tell says how many.
- A5 No statement changes for a table whose estimate is right, or for a tree
  whose small leaves fit; the others are named in NOTES.

**Docs.** `docs/how-it-works.md`, `docs/setup.md`, NOTES, CHANGELOG (a `check` can
report a join that was never right as a regression).

#### T15.8 A join out of a table too large to read whole is measured on pages of it (P1)

**Why.** Since T11.3 the rows of a join are sampled one by one, which reads every
page of the table, "within the same statement timeout and budget, which still
skip it when it is too slow". What is skipped then is every join out of the
largest tables, the ones a query is most often about, ten seconds each. A table
of 12 million rows is 4.3 GB: a second here, where it is in memory, and twenty at
the 200 MB/s of a small hosted database. The README gave these as `not measured:
canceling statement due to statement timeout`. By pages the same sample takes 14
milliseconds, and up to 0.5.1 that is how it was taken.

**Build.** A join whose rows cannot be read one by one within the timeout is
measured again on a sample of whole pages, and says so. Every later join out of a
table of as many rows goes straight to pages, so the timeout is paid once. `check`
measures each join by the way its snapshot was measured.

**Edge cases.** The target is what takes too long, so by pages it does too: the
join is not measured, as before, and nothing is concluded of its table. A table
small enough to be read whole. The statements that count a join's fan-out and
weigh it, which read the same rows.

**Tests.** `test/verify.test.ts`, on answers from a script, and `test/remeasure.test.ts`
for `check`. Sabotage: no second attempt; the first attempt made for every join;
the target's fault put on the table; the fan-out read row by row again; the mark
left out; `check` trying row by row first.

**Acceptance.**
- A1 A join whose rows could not be read one by one in time has a verdict, from
  pages, marked in its numbers and its line.
- A2 The time is lost once for the tables of a size, not once for each join.
- A3 `check` measures such a join by pages, and one read row by row that way.

**Docs.** `docs/how-it-works.md`, `docs/setup.md`, NOTES, CHANGELOG.

#### T15.6 Release 0.7.3 prepared (P0)

**Why.** T15.1 to T15.8 reach users only with a release.

**Build.** Version 0.7.3, in the workflow steps the pages give too; the
"Unreleased" sections of CHANGELOG and NOTES become 0.7.3, the CHANGELOG's with
what to do when upgrading at its head. Publishing, the tag and the release are
the maintainer's.

**Acceptance.** A1 `npm run verify`, on Postgres 16 and in CI on every version.
A2 The workflow steps name 0.7.3. A3 `check` reads a snapshot 0.7.2 wrote as
unchanged (manual: how many claims). A4 An agent with the new `context/` opens its
README first, and answers no worse than one with 0.7.2's (manual: the scores).

---

## Appendix A: files this plan adds or changes

| File | Task |
|---|---|
| `package.json` (scripts, `files`, MCP SDK dependency) | T0.1, T5.1, T5.2 |
| `scripts/pack-smoke.mjs`, `scripts/acceptance.mjs`, `acceptance/checks.json`, `acceptance/manual.json`, `PROGRESS.md` | T0.1 |
| `.github/workflows/ci.yml` | T0.2 |
| `src/safety.ts` (`findDotEnv`, `isIntegerType`, `querySampled` parameters, `resetBudget`) | T1.1, T2.2, T2.3, T5.1 |
| `src/cli.ts` (`--env-file`, `--version`, subcommands, summary line) | T1.1 to T1.4, T2.2, T3.1, T3.2, T5.1 |
| `src/doctor.ts` | T1.3 |
| `src/extract.ts` (`estimateRows`, partition catalog read, `extractRelations`) | T2.1, T3.2 |
| `src/verify.ts` (conditional joins, weak evidence, orphan shape; `missing_key` of a view) | T2.2 to T2.4, T9.3 |
| `src/verdict.ts` (`assemble()` carries `estimateSource`; verdict rules unchanged until T9.3's `canHavePrimaryKey`) | T2.1, T9.3 |
| `src/schemas.ts` (`estimateSource`, `when`, `SnapshotSchema`, `CheckReport`) | T2.1, T2.3, T3.1, T3.3 |
| `src/config.ts` (new tunables, Appendix C) | T2.1, T2.2, T3.2, T5.1 |
| `src/write.ts` (per-table wording, `snapshot.json` in `previousOutputs`) | T2.1 to T2.4, T3.1 |
| `src/prompts/contextualize.md`, `src/prompts/write.md` | T2.2 to T2.4 |
| `src/snapshot.ts`, `src/check.ts` | T3.1, T3.2 |
| `src/mcp.ts` | T5.1 |
| `skills/dbtruth/SKILL.md` | T5.2 |
| `test/fixtures/sampling.sql`, `test/fixtures/polymorph.sql`, `fixture_template` in init | T2.1, T2.3, T3.2 |
| `docker-compose.yml` (new init files) | T2.1, T2.3, T3.2 |
| `test/*.test.ts` (new files per task, `structure.test.ts` map) | every task |
| `README.md`, `NOTES.md`, `CHANGELOG.md` | every task |
| `scripts/make-fixture-snapshot.mjs` | T4.1 |
| repository `dbtruth-action` | T4.1, T6.2 |
| `eval/*.json`, `scripts/eval.mjs`, `scripts/load-pagila.mjs`, `test/eval.test.ts` | T9.1 |
| `README.md`, `docs/*.md`, `CONTRIBUTING.md`, `test/readme.test.ts` | T9.2 |
| `src/snapshot.ts` (`printedSince16`), `test/fixtures/viewdefs.json`, `test/viewdefs.ts`, `eval/fixture.json`, `eval/pagila.json` | T9.4 |
| `src/safety.ts` (no rollback after a session the server ended) | T9.5 |
| `src/safety.ts` (`plainTextAcrossNetwork`), `src/doctor.ts`, `test/wire.ts` | T9.6 |
| `package.json`, `package-lock.json` (MCP SDK 2.4.0, `zod` ^4.6.6) | T9.7 |
| `src/cli.ts` (`--with-samples`, `--dry-run`, a run without a key), `src/model.ts` (`requestBody`), `src/contextualize.ts` (`declaredClaims`), `src/write.ts` (no model), `src/doctor.ts`, `src/safety.ts` (the warning's link), `test/sent.test.ts`, `test/local.ts` | T10.1 to T10.4 |
| `SECURITY.md`, `README.md`, `docs/*.md`, `docs/release-0.5.0.md` | T10.1 to T10.6 |
| `package.json`, `package-lock.json` (every package at one version), `scripts/pack-smoke.mjs` | T13.1 |
| `.github/workflows/release.yml` (three jobs), `test/ci.test.ts` | T13.2 |
| `src/safety.ts` (`resolveDatabaseUrl`) | T13.3 |
| `src/write.ts` (every file rendered, `README.md` and `ENTITIES.md` among them), `src/prompts/write.md` (removed), `src/config.ts` (`readmeMaxTokens`), `test/contextreadme.test.ts`, `test/verified.ts` | T15.1, T15.2 |

## Appendix B: `structure.test.ts` dependency map after this plan

```
cli.ts         config, safety, extract, contextualize, verify, verdict, write,
               schemas, model, doctor, snapshot, check, mcp
config.ts      (none)
safety.ts      (none)                      only importer of pg
model.ts       config                      only importer of @anthropic-ai/sdk
extract.ts     safety, config, schemas
contextualize.ts model, schemas
verify.ts      safety, schemas, config
verdict.ts     config, schemas
write.ts       schemas                     (model too, for its types, until T15.2)
schemas.ts     (none)
doctor.ts      safety, model, config
snapshot.ts    schemas, config
check.ts       schemas, config, extract, verify, verdict, snapshot
mcp.ts         config, safety, extract, verify, verdict, schemas, snapshot,
               check, write                only importer of @modelcontextprotocol/sdk
```

Add two assertions: `check.ts`, `snapshot.ts` and `mcp.ts` never import
`model`; only `mcp.ts` imports the MCP SDK. (`write.ts` imported `model` for types
only, which TypeScript erases, until T15.2; since then it imports it for nothing.)

## Appendix C: new tunables in `config.ts`

Each needs its comment, a range in `overridable`, a `DBTRUTH_*` variable and a
flag (R5).

| Name | Default | Range | Task |
|---|---|---|---|
| `pilotPages` | 100 | integer, at least 1 | T2.1 |
| `denseKeyShare` | 0.9 | 0 to 1 | T2.2 |
| `weakEvidenceMaxCandidates` | 50 | integer, at least 0 (0 disables) | T2.2 |
| `checkHitRateTolerance` | 0.01 | 0 to 1 | T3.2 |
| `mcpCallBudgetSeconds` | 20 | above 0 | T5.1 |
| `readmeMaxTokens` | 7,500 | integer, at least 1,000 | T15.2 |

## Appendix D: draft of `skills/dbtruth/SKILL.md`

```markdown
---
name: dbtruth
description: Use before writing, reviewing or debugging SQL against this project's Postgres database. Reads context that was measured against the real data, and measures a join before you rely on it.
---

# Verified database context (dbtruth)

This project keeps measured facts about its Postgres database in `context/`,
and the dbtruth MCP server measures more on demand. Anything marked confirmed
was checked against the data. Anything marked (inferred) was not.

## Before writing SQL

1. Read `context/README.md` once per task. Broken relationships come first
   because they matter most.
2. For every table the query touches, read `context/tables/<table>.md`, or call
   the `context` tool with the table name.
3. Before joining on columns that those files do not list as confirmed, call
   `measure_join`. Use `describe_table` for columns, keys and allowed values.

## Acting on what you find

- broken: do not use an inner join without a reason. Use LEFT JOIN, or filter
  the orphans on purpose, and tell the user how many rows are affected.
- rejected: the columns do not relate; find the right key.
- inferred, empty or unverifiable: never present it as fact; say it is
  unverified.
- inconsistent values such as `shipped` and `SHIPPED`: compare with
  `lower(btrim(column))`, or use a view that already normalizes.
- dead tables: do not read current data from them.

## Keeping it current

If the `check` tool reports stale or regressed items, tell the user to run
`npx dbtruth` and commit `context/`. Never edit files in `context/` by hand.

## Never

- Never run `npx dbtruth --reveal`: it sends real column values to a model.
  Only the user decides that.
- Never print connection strings or other secrets.
```

## Appendix E: commands and exit codes after this plan

```
npx dbtruth [--url] [--env-file] [--no-samples] [--reveal <t.c>] [--json] [--dry-run] [--model-effort <level>] [tunables]
npx dbtruth doctor [--url] [--env-file]
npx dbtruth init [--skill] [--force]
npx dbtruth check [--snapshot <path>] [--fail-on regression|change|never] [--json] [--markdown <path>] [--url] [--env-file]
npx dbtruth mcp [--url] [--env-file] [--project <dir>]
npx dbtruth --version
npx dbtruth --help
```

| Command | 0 | 1 | 2 |
|---|---|---|---|
| `dbtruth` | nothing an agent must know | could not run | findings (broken join, confirmed suspicion) |
| `doctor` | ready | something to fix | not used |
| `init` | done | could not write | not used |
| `check` | passes under `--fail-on` | could not run | fails under `--fail-on` |
| `mcp` | clean shutdown | could not start | not used |

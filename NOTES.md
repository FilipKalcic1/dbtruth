# NOTES

Where the build departed from the spec, or where the spec was followed against
a competing recommendation. Each entry says what, why, and what was not done.

## Merging 0.5.x into the T8.x branch

- **T8.7's `--dry-run` was retired; T11.x's replaced it.** T8.7 built
  `--dry-run` as a flag that printed the contextualize request to stdout and
  exited. While that branch was open, `main` redefined the same flag as
  `--dry-run [file]`, which writes the request to a file (default
  `context/dry-run-payload.json`) and pairs with `--claims <file>`, so a user's
  own coding agent can answer the request and have the answer measured. The
  file form is the one that survives: it is a superset, and `--claims` only
  works with a file.
  - **What was removed, which section 4.4 requires naming.** Four tests in
    `test/integration.test.ts` (`--dry-run prints the contextualize request
    byte for byte`, `stdout carries only the request`, `--dry-run with --json`,
    `--dry-run shows what --no-samples and --reveal do`) and the 16 T8.7
    entries in `acceptance/checks.json`. Each pinned the stdout contract, which
    no longer exists. `test/sent.test.ts`, written for the file form, covers
    every one of their purposes and more: the byte-for-byte pinning against a
    real request, the canary over a hidden column, `--with-samples`,
    `--reveal`, `--hide`, and the round trip through `--claims`. One test was
    rewritten rather than removed: `--dry-run needs no API key` asserted that a
    run without a key stops at an API check, which stopped being true in 0.5.0,
    where a keyless run measures the joins the schema declares; it now asserts
    what still holds, that a dry run reaches the database and never looks for a
    key.
  - **The defect this merge found.** T8.7's early exit had been rewritten as
    `if (!ai)` after a sabotage check showed `opts.dryRun` was a dead operand.
    On `main`, `ai` is also undefined for a run with no key, so the merged code
    printed the extract and exited instead of measuring the declared joins.
    Seven of `main`'s own tests caught it. The block is gone; `main`'s
    `if (opts.dryRun !== undefined)` above it is the only dry-run path.

- **The join statement is `main`'s, generalized to a key of several columns.**
  T8.2 generalized the 0.4.x statement (a `LEFT JOIN` against `SELECT DISTINCT`,
  or an `EXISTS` probe where the key could be indexed). `main` replaced that
  with one shape: the sample kept once in a `MATERIALIZED` CTE and the orphans
  counted by a plain `NOT EXISTS` in a `WHERE`, which the planner makes an anti
  join. The merged statement is `main`'s, with the column list generalized, and
  for a key of one column it is `main`'s text word for word, which
  `test/composite.test.ts` A3 now pins. T8.2's own A3 regex, which pinned the
  0.4.x text, moved with it; the behaviour it guards, that generalizing to a
  list leaves a key of one unchanged, is asserted as before and now also by
  `assert.doesNotMatch(query, /\bv0\b/)`.

- **Two ways of narrowing the same page lottery now compose.** `main` set
  `joinSampleMethod: "bernoulli"`, which samples a join's rows one by one so
  orphans that sit together on disk do not arrive all together or not at all.
  T8.8 reads a partition of at most `sampleWholeLeafMaxPages` pages whole, so a
  small partition cannot be missed. They are not alternatives:
  BERNOULLI narrows the gap at a cost that grows as the share shrinks, while a
  few whole pages cost the same whatever the method. `sampleSource` takes both,
  `method` then `leaves`, and a big leaf is sampled by the chosen method.

- **`partitionForeignKeys` became composite too.** `main` added it in the
  single-column spelling, T8.2 made `foreignKeys` a list of columns, and the
  prompt tells the model to propose those keys "like its own foreignKeys". The
  field follows `foreignKeys` rather than keeping a second spelling. It is not
  in `schemaOnly`, so no fingerprint moves.

- **This branch's documentation moved into `docs/`.** `main` split the README
  into `docs/`. The row level security paragraph, which `docs/setup.md` still
  gave as "planned, not built", now says what T8.3 built, and two of its
  troubleshooting rows are in that page's table. The composite-key, partition
  and fan-out paragraphs are in `docs/how-it-works.md`, where the
  "Composite (multi-column) foreign keys are measured one column at a time"
  limitation is gone. The two T8.4 checks that pinned both limitations pin the
  new text instead.

## Followed the spec against a recommendation

- **Default model is `claude-sonnet-5`.** The Claude API reference available
  while building recommends `claude-opus-5` as the default for new code. The
  spec names the current Sonnet-class model. `ANTHROPIC_MODEL` overrides it.

## Small extensions of the spec's types

- **`Verified` carries `database` and `tables`** (per table: primary key, row
  estimate, distinct values of categorical columns). The per-table files need
  the key and the categorical values, and `Claims` do not carry them. Since
  0.1.8 `write.ts` renders those files from `Verified` itself; the model still
  receives the whole object. This is allowed fix 1, better evidence, not a new
  feature.
- **`Table` carries `schema`** so `verify.ts` can write correct SQL for tables
  outside `public`. `name` is still the display name (`table`, or
  `schema.table` outside `public`).
- **`Column` carries `values`** when the column is categorical: every distinct
  value on the sample. Fifteen sample rows are poor evidence for
  `shipped` / `SHIPPED`; the full list is good evidence.
- **Three numbers added to `config.ts`**: `modelMaxOutputTokens`,
  `charsPerToken`, `sampleOversample`. The rule that a number lives only in
  config forced them there; each has its comment.

## Mechanisms, stated plainly

- **Read-only proof** is two checks inside one transaction that is always
  rolled back. First the server states `current_setting('transaction_read_only')`,
  which is the proof: Postgres enforces that mode on every write. Then a
  `CREATE TABLE` is attempted as an empirical confirmation; any refusal is
  fine, since a role without CREATE privilege refuses it with 42501 and is
  read-only all the same. Only an accepted write disproves anything. That
  attempt is the one write-shaped statement this tool ever sends, in tension
  with "never write". It is accepted deliberately: the spec asks for it, the
  transaction is rolled back whether it succeeds or fails, and it exists to
  catch the case where the read-only setting silently did not take.
- **Statistics never leave the database.** Null rate and distinct count are
  computed by one aggregate query per table over the bounded sample. Node
  only ever holds the shown rows, and hidden cells are replaced before they
  are serialized.
- **Canonical form** for `inconsistent_values` is `lower(btrim(value))`, one
  normalization applied uniformly. A column with more distinct values than
  `categoricalMaxDistinct` is not measured (unverifiable), because collisions
  in free text mean nothing.
- **Budget overrun** is bounded by one `statementTimeoutSeconds`: the budget is
  checked before each query, not enforced mid-query.
- **The three catalog reads are outside the budget.** With 300 tables and a
  0.3 s budget the first version crashed on "could not list constraints: time
  budget exhausted". The budget is for measuring; describing the schema is the
  minimum any run must do, and it is bounded by the statement timeout anyway.
  `safety.catalog()` is `query()` without the budget, nothing else.
- **API preflight.** Before the database is touched, `model.preflight()` calls
  the Models endpoint for the configured model id. It sends nothing but that
  id, costs no tokens, and turns a missing key, a rejected key, a wrong model
  name or no network into one sentence that says what to fix. This mirrors the
  read-only proof on the database side: prove both ends work, then read.

## 0.1.1: what the first real database taught (Pagila, Postgres 18)

Every claim the tool made about Pagila was true when checked by hand. The run
itself exposed five defects, none caught by a test. Each fix is a mechanism.

1. **`--json` could not be piped.** The disclosure line went to stdout with
   the JSON. Now every human-facing line goes to stderr; stdout carries the
   analysis and nothing else.
2. **Partitions were tables.** 70 relations reported where a person sees 15;
   55 were monthly partitions of `payment`. A partitioned table now stands for
   its partitions (`relispartition` is a catalog flag, not a name pattern),
   carrying `partitions.count` and `partitions.withLocalForeignKeys`. The
   second number keeps the run's best finding possible: partitions from
   2022-07 onward declared no foreign keys while earlier ones did.
3. **Views were invisible.** Eight relations a user would query were absent
   and unmentioned. Views and materialized views are now relations with a
   `kind` and their SQL as `definition`; a plain view's size comes from its
   sample because it has no `reltuples`.
4. **A secret was sent.** `staff.password` holds the same hash on every row:
   one distinct value, so the cardinality gate called it categorical and sent
   it. Categorical text must now also be short: the longest value on the
   sample is measured and compared with `categoricalMaxValueLength`. Enum
   labels are short; hashes and tokens are not. The fixture carries a constant
   32-character token, the length of an MD5 hash, that the canary test now guards.
5. **`missing_key` with no table.** The model emitted a suspicion naming no
   table. The schema now requires at least one, so validation sends it back.
6. **A materialized view that was never refreshed.** Pagila's
   `rental_by_category` has never had `REFRESH MATERIALIZED VIEW` run, so
   Postgres refuses every read of it. The first 0.1.1 build sampled it, got an
   error, silently hid its columns, and returned every claim about it as
   unverifiable with no reason. The catalog knows: `pg_class.relispopulated`.
   It is now `populated: false` on the relation, sampling is skipped, a
   `dead_table` suspicion on it is confirmed from the catalog, and any other
   measurement says plainly that it cannot be read.

Speed on Pagila (214 s) was mostly item 2: 55 partitions of schema and
samples sent to the model for nothing.

Needs Postgres 12 or newer (see the 0.1.6 section).

## 0.1.4: from the first code review

1. **False alarm for careful users.** The read-only proof counted only
   SQLSTATE 25006. A role without CREATE privilege on the schema, the
   Postgres 15+ default for non-owners, gets 42501 instead, so the most
   careful users got a loud warning that the session was not proven
   read-only. Now the server's own `transaction_read_only` is the proof and
   any refusal of the write attempt is acceptable. The fixture has a `reader`
   role for exactly this, and a test that expects no warning.
2. **Non-text columns were always visible.** `visible = !isText || categorical`
   meant a national id stored as `bigint`, a phone number as `numeric`, a
   birth date, a salary, a coordinate were all sent to the model. Visibility
   is now one rule for every type: categorical, or a declared key (primary or
   foreign key column, an identifier by declaration), or revealed. Hidden
   date and timestamp columns keep a year range so staleness can still be
   suspected. The cost: the model can no longer quote orphan values such as
   `9001, 9002` in its reports; the measurement does not care.
3. **First impression.** A small schema ran at effort `high` for a minute and
   a half. Effort now follows schema size through bands in config, small
   schemas start at `low`, and each step prints one progress line with its
   time, so a person can see it working. `DBTRUTH_MODEL_EFFORT` still pins a
   level.
4. **The GIF left the tarball.** The README links to it on GitHub; 171 kB per
   install for a picture nobody sees locally was waste.

## 0.1.5: token usage

`model.usage()` sums input and output tokens over every call, including
retries, and the summary prints them. It exists because "what does a run
cost" was a question nobody could answer from the outside.

### A benchmark script that was written and then removed

For one day `scripts/benchmark.ts` ran the tool's own extract, verify and
verdict over eight public schemas with claims synthesized from the schema
instead of from the model: every declared foreign key, every table, every
categorical text column. It needed no model and cost nothing.

It was removed because it measured what cannot break. Postgres enforces a
declared foreign key, so its hit rate is 1.0 by construction; all eight
schemas returned exactly that. The relationships worth finding are the
undeclared ones, which exist only in application code, and nothing in the
schema points at them. Producing that list is the model's whole job.

Worth keeping from the exercise: application schemas taken from migrations
carry no rows, so on them this tool can count tables and keys but cannot
measure a single join. Its claim is testable only on a populated database
with real history.

## 0.1.6: the second review, eight reviewers over src/

`/code-review` and `/simplify` ran eight independent readers over the source:
conventions, simplification, efficiency, reuse, altitude, a cross-file tracer,
a removed-behaviour audit and a line-by-line scan. About thirty-five findings
came back. Each was checked against the code; these were real and are fixed.

Correctness and safety:

- **A small table leaked.** The categorical test was absolute, so on a
  40-row `customers` table `email` (40 distinct, 17 characters) counted as
  categorical and was sent. A categorical column now also has to repeat a
  value: `distinct < nonNull`. An identifier is an identifier at any size.
- **An empty sample opened the gate.** A stale row estimate made TABLESAMPLE
  return zero rows; every column then had zero distinct values, every column
  was "categorical", and the shown rows were read from the table unmasked.
  A categorical column now needs at least one value, an empty sample falls
  back to the plain form, and the shown rows are drawn from the same sample
  with only the visible columns selected, so a hidden value is never read
  out of the database at all.
- **A text key was shown.** Declared keys were exempt from hiding whatever
  their type, so `users(email PRIMARY KEY)` sent every email. Keys are exempt
  only when they are not text.
- **A dead-table check could return millions of rows.** For a large table
  with no timestamp column the statement had no aggregate, so it returned one
  row per table row. `deadTableQuery` is now always an aggregate or no
  statement at all, and a test proves it.
- **A lost connection looked like "nothing found".** Every failed statement
  became a skipped measurement, so after the server dropped the session the
  run finished, wrote files and exited 0. A failure with no SQLSTATE, or one
  in class 08 or 57, now stops the run.
- **OIDs above 2^31 wrapped negative** through `::int` and were then rejected
  as `oid[]` input. They travel as `bigint`.
- **Dates of `infinity` and `date[]` columns** broke the whole statistics
  statement for their table, which then silently lost all its statistics.
  Year ranges are computed as float and checked for finiteness; arrays are
  not date columns.
- **`--reveal` never matched a table outside `public`**, and a typo went
  unreported. Both forms match now, and every entry that named no column is
  reported.
- **A view's size was reported as the sample size.** A relation whose count
  hit the sample limit is now reported as -1, "at least this many", and the
  prompt says what that means; a plain count that came back short is exact.
- **The write step could abort after both paid calls** on a path Windows
  refuses, silently write to an NTFS stream, or let `Users` and `users`
  overwrite each other. Paths are sanitised, reserved names prefixed,
  case collisions suffixed, and one file that cannot be written is reported
  while the rest are written. Files from a previous run are cleared first, so
  a dropped table leaves no stale context behind.
- **Identical claims were measured twice** and the second verdict could not
  be mapped back. Claims are deduplicated when they are parsed.
- **A model that rejects the effort parameter** failed after all the
  sampling with a raw 400. The call is retried once without effort and the
  summary says so; every API error mid-run is now explained the same way as
  at preflight.
- **Config accepted anything numeric.** `statement_timeout = 0` disables the
  timeout in Postgres; `join.broken` above `join.confirmed` inverted the
  bands. Every tunable now carries its range, and the invariants are checked.

Efficiency and structure:

- The join measurement probes per row only when the target column is a key;
  otherwise it hashes the target once. Claims are measured strongest first.
- Statistics and value lists of one table come from the same
  `TABLESAMPLE ... REPEATABLE` pages, in two statements instead of three.
- The extract is measured against `modelMaxInputTokens` before it is sent,
  and trimmed in tiers (sample rows, value lists, tables) until it fits.
- Sampling stops at `extractBudgetShare` of the budget so verifying keeps
  the rest. `.env`, `bareName`, the seconds formatter and the keys-only
  column list each live in one place. Effort bands are two numbers.

Deliberately not done:

- A connection pool for concurrent sampling. It would cut latency on remote
  databases but would need the read-only proof per connection and a
  different budget model. One connection, one session, one proof.
- Grouping several relationship claims on the same source table into one
  statement. It would save scans but complicates the per-claim text fallback
  and the per-claim query a human can rerun.
- Flattening `join` and `effortBands` in config. The spec names `join`.
- A pure-schema "text type" list still exists in `typeFamily`, because the
  key exemption needs it.

Needs Postgres 12 or newer: `MATERIALIZED` common table expressions,
`pg_constraint.conparentid`, `relispartition`.

## 0.1.8: the third review

An external review listed what it thought was wrong; three independent
designs and three judges checked each item against the code. Real, and fixed:

- **Per-table files are rendered, not written by the model.** The spec has
  prompt B produce README.md, ENTITIES.md and one file per table in a single
  reply. Everything in a table file is already in `Verified`: the purpose and
  grain the model wrote in step 2, the key, size and values from step 1, the
  joins and problems with their numbers from step 3. Step 4 could only
  transcribe them, the reply grew with the table count, and on a database
  with hundreds of tables it outgrew `modelMaxOutputTokens` and the run failed
  after the sampling and the contextualize call had been paid for. `write.ts`
  now renders `context/tables/<table>.md` from `Verified` with no model call,
  so every number in them is the measured number, every relation gets a file,
  and nothing unconfirmed passes as a fact. Prompt B writes README.md and
  ENTITIES.md, where the synthesis is, and its reply is validated as those two
  keys, so a missing file is sent back like any other invalid reply. Not done:
  batching per-table calls (the same transcription, N failure modes, N times
  the input, and a batch size would be a new number) and raising the ceiling.
  The README's pasted fixture output predates this change; regenerate it from
  a live run.
- **Nothing to measure, on either side.** A claim into an empty table came
  back with zero hits and was rejected, so a possibly true relationship
  vanished because its target happened to be unloaded; `inconsistent_values`
  and `duplicate_entity` on an empty table ran a statement to learn it. One
  helper now answers from the extract before any statement: a materialized
  view never refreshed, or a relation whose scan counted no rows, on the source
  side ("no non-null rows to test") or the target side ("no rows to match
  against"). A claim naming a column the table does not have is unverifiable
  first, whatever the row count. `dead_table` still counts: there emptiness is
  the finding, and the count is evidence a human can rerun.
- **Claims name tables as the extract does.** The model's spelling of a table
  name is resolved once, when its reply is validated: exact, then regardless
  of case, on the display or the schema-qualified name. Verify and the
  per-table files then compare names exactly, and a relationship the model
  stated twice in two spellings is one claim.
- **A stale catalog estimate of 0 survived a full scan.** A table analyzed
  while empty and loaded since takes the plain LIMIT path; when that scan came
  back full, the catalog's 0 was kept, and every claim on the table would have
  been "empty" without a query. A plain scan that fills the sample proves at
  least that many rows, so the estimate stands only when it agrees, else the
  size is unknown; a random sample keeps the estimate. When the statistics
  statement fails, a catalog 0 is not trusted either: nothing confirmed it.
- **Every sample of a large table came from its oldest pages.** `TABLESAMPLE
  SYSTEM` returns whole pages in file order, and the sample asked for three
  times the rows and cut them with `LIMIT`, so the statistics, the value lists,
  the year ranges and the join hit rates of any table above `sampleRows` were
  measured on roughly its oldest third: a status value added last quarter was
  missing from `values`, a column back-filled only for new rows looked mostly
  null. The sample is now sized to `sampleRows` from the estimate, and the
  LIMIT only caps a sample whose estimate was low by more than
  `sampleOversample`.
- **The join statement counts nulls.** Hit rate, hits and orphans are over
  non-null values as before; `nulls` is the sampled rows with no value, in
  the same statement. A null is an absence an inner join drops silently, an
  orphan is a value that points nowhere; the per-table file and prompt B say
  which is which. Verdicts and exit codes do not move.
- **Two measurements were quadratic on real tables.** The join to a column
  that is not the leading primary-key column used `IN (subquery)`, which the
  planner hashes only while the target fits `work_mem` and rescans per sampled
  row above it; it is now a join to the deduplicated target, read once.
  `duplicate_entity` compared with `IS NOT DISTINCT FROM` in a correlated
  `EXISTS`, one scan of the second table per sampled row; it is now an
  `INTERSECT` of distinct tuples, one scan of each side, nulls still equal.
  The overlap is therefore over distinct sampled rows.

Deliberately not done, from the same review:

- A second sample with another seed, or a sweep over every type-compatible
  target per claim. See "One sample, one target" under Known limits.
- Polymorphic detection from sibling `_type` / `_kind` columns, or filters
  for id-like column names. Both read names for meaning, which the visibility
  rule forbids; the name-free route is the conditional join claim under Known
  limits.
- MySQL and MariaDB: every layer leans on Postgres catalog facts and syntax.
- An external policy layer: `safety.ts` is the policy layer, and
  `structure.test.ts` pins that nothing else can reach the database.

## 0.2.0 (not published: shipped in 0.4.0)

Built from `BUILD_PLAN.md`, one task at a time; each task's iterations are in
`PROGRESS.md`.

- **The score is computed.** Section 4 of the plan scores every task out of
  100, and `scripts/acceptance.mjs` computes it: it runs the checks in
  `acceptance/checks.json`, counts the manual items in
  `acceptance/manual.json`, splits each part's weight evenly over that part's
  checks, and caps a task at 40 when a gate or an invariant fails. A score an
  agent judges for itself is one it can argue up to 100; a script that reruns
  every check cannot be argued with, and a later task that breaks an earlier
  one shows up as the earlier task's score falling. A task with no checks
  scores 0, a part with no checks earns nothing, and scores are floored, so
  100 means that every check and every item passed. The parts are added as
  one exact fraction: thirds added in floating point fell just below a whole
  number, and the floor took a point. A command repeated with the same timeout
  runs once per invocation, because `npm run verify` is the gate of every
  task; with another timeout it runs again, so no check is judged on a run
  killed at another check's limit. The typecheck reads the scripts
  (`allowJs`, not `checkJs`) so the test can import `score()` with its JSDoc
  type. Not done: weights per check (the plan splits them evenly on purpose),
  a list of tasks of its own (the overview table in the plan is read instead,
  leaving out a priority of exactly HUMAN), and running checks in parallel
  (they share the fixture databases and `dist/`).
- **Checks are shell commands that run on both systems.** They run under
  cmd.exe on Windows and sh on Linux, so they use double quotes only and no
  environment variables. `grep` is not portable, so documentation checks take
  a second form that reads a file and matches a regex. Both forms are described
  at the top of `scripts/acceptance.mjs` and nowhere else. A command past its
  timeout is killed with its whole process tree (`taskkill /T` on Windows, the
  process group elsewhere), so nothing it started runs on into the next check.
  A process the kill cannot find, one started detached or orphaned by a shell
  that has already exited, can still hold the output pipe, so at the timeout
  the run also stops reading the output instead of waiting for that process,
  and a kill that failed is named in the check's reason. A check on a
  test runs it with `--test-reporter=tap` and matches the test's own
  `ok N - <name>` line: when `--test-name-pattern` matches nothing, node
  reports the file itself as one passing test, so neither the exit code nor
  the pass count proves the test ran.
- **A2 of T0.1 is a manual item.** "`npm run acceptance -- --task T0.1` prints
  100" cannot be a command check, which would run the script inside itself.
  Its evidence is the score line of a real run, and that line can read 100
  only once the evidence is written, so it is filled in two steps: when every
  other check and item of T0.1 passes, write that run's result as the
  evidence, run again, and replace it with the line that run printed.
- **The sabotage record is the condition of the test points, not a share of
  them.** Section 4.2 earns the tests part "when ... the sabotage check (4.5)
  is recorded", and 4.5 says a task without it "does not get its 20 test
  points". The record is the manual item of the tests part: until its evidence
  is written the part earns nothing, and the part's checks split the 20 points
  among themselves. The first version counted the record as one more share,
  so a missing record cost 20/(n+1) points, less with every test added.
  Manual items belong to acceptance (4.1) or, as the record, to tests; one in
  gates or invariants is refused, because those parts are earned by commands
  and evidence there would pass the gate with prose.
- **Eight test files need no database, not six.** Section 1 of the plan counts
  six; the code has eight (config, extract, model, schemas, structure, verdict,
  verify, write). `safety.test.ts` mixes pure tests with database ones and runs
  under `test:db` with integration and scale. `test:unit` also runs the new
  `acceptance.test.ts`, where a test fails when a test file is in neither list
  or in both. `npm test` still runs every file.
- **The package smoke test reads the usage text, not only the exit code.** On
  Windows an installed bin that has lost its `#!/usr/bin/env node` line exits
  0 and prints nothing; that was found while breaking the smoke test on
  purpose. `--version` (T1.2) and `doctor` (T1.3) join it with their tasks.
  It looks for `test`, `src`, `.env` and `context` in every segment of every
  path in the tarball, not only at its top: `files` in `package.json` keeps
  them out of the top level, and what can still leak is a stray file under
  `dist/`, which no build cleans.

- **CI runs every Postgres the README promises.** `.github/workflows/ci.yml`
  runs `npm run verify` on Postgres 12, 14, 16 and 18 and Node 20 and 22, on
  every push and pull request. 12 is the documented minimum (see 0.1.6) and
  behaves differently where it matters: it reports a never-analyzed table as
  `reltuples = 0` rather than `-1`, which T2.1 depends on. 18 is the newest
  release; 14 and 16 cover the versions between. Node 20 is
  the `engines` minimum and 22 the current LTS. A service container cannot
  mount init scripts, so CI loads the fixture files with `psql` in the order
  `docker-compose.yml` lists them, read from that file rather than repeated;
  `test/ci.test.ts` fails when a fixture file is not mounted there, or when
  the matrix no longer starts at the README's minimum versions. Third-party
  actions are pinned by commit. Not done: caching the fixture databases
  between runs (loading them takes seconds) and a Windows runner (the
  database is Linux in every supported setup; the CLI's Windows paths are
  exercised on the maintainer's machine).
- **`--version` reads `package.json` at run time.** `dbtruth --version`, or
  `-v` as node and npm spell it (commander's default is `-V`), prints the
  version to stdout, the data this command asks for (R6), and exits 0. Tools
  that wrap dbtruth ask for it, HOL Guard's rules among them. `main()` reads
  the `package.json` one directory above the running file, which is the
  package root both from `src/` under tsx and from `dist/` once installed, so
  the number is written once and a version bump cannot leave the binary
  behind. `test/cli.test.ts` runs the source from a directory that has no
  `package.json` and expects exactly that version and a newline; the package
  smoke test runs the installed `node_modules/.bin/dbtruth`, which is what
  `npx dbtruth` runs in a project that has the package, and expects the
  version npm packed. Not done: a module or helper for the version. The
  snapshot (T3.1) and the MCP server (T5.1) need the same value, and
  `cli.ts` will hand it to them.
- **`.env` is found up to the repository root.** In a monorepo `.env` sits at
  the root while the command runs from a package, and 0.1.8 read the working
  directory only, so the user was told "no database URL" with no idea why.
  `findDotEnv` in `safety.ts` walks up from the real path of the working
  directory to the first directory that holds a `.git` (a directory, or a
  file in a worktree or submodule), and searches that root too. Outside a
  repository it searches the working directory only, so an unrelated
  `~/.env` is never read. The nearest `.env` wins and is read whole; two
  files are never merged, so a run's settings are one file a person can open.
  A `.env` that cannot be read is named on stderr with its error and passed
  over, so a file used further up is no surprise; a directory named `.env`,
  such as a Python virtualenv, is not a settings file and is passed over
  without a word. When the file used is not in the working directory, stderr
  says `reading settings from ../../.env` before the disclosure line, never a
  value; that is decided on real paths, so a symlinked directory's own `.env`
  is not announced, while the path shown is relative to the directory as
  given, because Windows resolves `..` as written. Paths found on disk are
  printed as the system spells them, so they paste into its shell. The "no
  database URL" error lists the directories searched and one fix per line.
  `searched` carries each directory with an optional error rather than the
  plan's strings, so `cli.ts` words the error. Precedence is unchanged:
  `--url`, the environment (an empty variable still means unset and hides
  the file's), the file. Not done: a line of its own for that empty variable,
  or for a `--dotenv` file that exists but cannot be read, which stops the run
  with the system's error like any other unreadable file.
- **The option is `--dotenv`, not the plan's `--env-file`.** Node claims
  `--env-file` from anywhere on its command line, after the script name too:
  `node argv.mjs --env-file nope.env` exits 9 with Node's own `nope.env: not
  found` before the script runs (Node 20.20, 22.18, 22.23, 24.21, and through
  `npx`), and with a file that exists Node applies that file's `NODE_OPTIONS`
  before passing the flag on. `npx dbtruth` and `node dist/cli.js` both go
  through Node, so an option of that name can never do what the plan asks;
  `--dotenv` reaches dbtruth untouched. Section 0, item 5 of the plan: the
  platform wins, and the lead decided the name after T1.1 iteration 3. The
  later tasks that take the option use it too: `doctor` (T1.3), `check`
  (T3.2), `mcp` (T5.1) and Appendix E.
- **What "no value from any `.env` is ever printed" (T1.1, A6) covers.** Nothing
  read from a settings file is printed except what 0.1.8 already printed on
  purpose: the model id, which the disclosure line names because it says where
  the data goes, and the database name as the server reports it. Credentials,
  host, user, the API key and every other value never are. A test puts
  `canary-pii` into a `.env`'s password, key and an unrelated variable and
  runs every path T1.1 adds or changes, errors included; no line holds it.
  Since T1.3 a failed connection is told in a sentence of dbtruth's own
  (below), and the test puts the canary in the user, host and database of the
  URL too. dbtruth's own tuning values, which a `.env` can also hold, are
  still printed where the tool reports using or rejecting them.
- **`dbtruth doctor` says what stands between a setup and a full run.** Most
  first runs fail on setup, and a full run meets the problems one at a time.
  `doctor [--url <url>] [--dotenv <path>]` runs the plan's eight checks in its
  order, one line each on stderr, `ok <what>` or `FAIL <what>: <fix>`, nothing
  on stdout, and exits 1 when one of the first six fails: Node, the settings
  source, the URL (never printed, not even its host), the connection, Postgres
  12 or newer, the read-only proof. The last two inform only: how many
  relations the role can and cannot `SELECT`, since a role may be meant to
  read part of a database, and the API key, since `check` and `mcp` need none.
  A key that is set is tried with `model.preflight()`, the full run's own
  first request: the Models endpoint, the model id, no token. The plan's
  check 8 asks for it, so it is read as within R9's allowance for a full run;
  `check` and `mcp` stay offline. A check that needs one that failed is not
  run. How it is built:
  - The settings step moved out of `run()` into `readSettings` in `safety.ts`,
    beside `findDotEnv`, and both commands call it. A `--dotenv` file that
    exists but cannot be read is now a sentence for both, not a raw throw.
  - Check 7 counts over `DESCRIBED_RELATIONS`, the condition `listRelations`
    uses too, less partitions, and only once check 5 has passed:
    `relispartition` does not exist on 9.x, where one combined statement
    failed before the version could be printed.
  - Options before `doctor` are its own as well, with those after its name
    winning (`enablePositionalOptions`); they were dropped, and `dbtruth --url
    X doctor` checked another database. `optsWithGlobals()` lets the
    program's value win, so it was not used.
  - The `WARNING: ` mark moved from `connect()` to `run()`, so check 6 fails in
    the words of the full run's warning and the full run prints what it did.
  - The minimum versions are constants in `doctor.ts`, not tunables: they are
    what the code needs, and the README and CI state the same numbers.
  - `DoctorDeps.preflight` is the test hook. The proof that no token is spent
    is the command run against a local HTTP server given as
    `ANTHROPIC_BASE_URL`: every request it records, for a 200 and for each
    error `explainApiFailure` words, is `GET /v1/models/<id>`, and there is
    none without a key.
  - `test/fixtures/roles.sql` adds a role that can read two of the fixture's
    eleven relations, with a password a URL must escape and the canary.
  - The package smoke test runs the installed `dbtruth doctor` against
    `DATABASE_URL`, else the fixture, as every test does; the plan runs it
    only when `DATABASE_URL` is set, which would leave A5 unchecked.
  - Not done: a line for a check that was not run; `USAGE` on the relation's
    schema in check 7; naming which source the URL came from.
- **A failed connection is told in dbtruth's words, in a full run too.**
  `connect()` appended the driver's message, which names the user, the host or
  the database. It now words the cause, and the full run and `doctor` print
  the same sentence: nothing listening (`ECONNREFUSED`), host not found
  (`ENOTFOUND`), authentication failed (SQLSTATE class 28), no such database
  (3D000), SSL required, timeout; anything else by its code alone.
  `new pg.Client` is inside the same `try`, because the driver parses the URL
  there and its errors quote it.
  - SSL required has no code of its own: a server whose `pg_hba.conf` admits
    only encrypted connections refuses with 28000 from `ClientAuthentication`
    (checked on Postgres 16 and 18). A host or user it does not admit is
    refused the same way, so the sentence says the access rules refused the
    connection and suggests `sslmode=verify-full`. Not `require`:
    pg-connection-string treats it as `verify-full` anyway and prints a
    SECURITY WARNING for it.
  - Connecting is bounded by `statementTimeoutSeconds` (pg's
    `connectionTimeoutMillis`); pg sets no limit, and a host that drops
    packets held a run for the system's TCP timeout. One number says how long
    dbtruth waits on the server; its comment says so, and a separate limit
    would be a number the plan does not ask for. pg's timeout carries no code,
    so its message, `timeout expired`, is what is matched.
  - A server that accepted the connection and then refused `SET` let its raw
    error escape and left the client open. The client is now closed and the
    error reads "the server accepted the connection but refused to set up a
    read-only session (42704)". No real server can be made to refuse `SET`,
    so the test runs a fake Postgres of a few lines over `node:net`, against
    the real driver and the real `connect()`; fakes of the same kind play a
    server that requires SSL, one that never answers, and a 9.x server that
    accepts the proof's write.
  - Not done: a sentence for failures the driver reports only in words, such
    as a URL without a password or `sslmode` against a server without SSL;
    they read `could not connect to the database`. A certificate that cannot
    be verified is named by its OpenSSL code alone; the fixes
    (`sslrootcert=<file>`, `sslmode=no-verify`) belong in the troubleshooting
    table of T1.5.
- **The README opens with the quick start the plan orders, and every error
  has a row.** Requirements; two settings in `.env` at the repository root,
  `npx dbtruth doctor`, `npx dbtruth`; the Monorepos paragraph; a
  troubleshooting table; the commands. The plan offers `npx dbtruth init` as a
  way to write the settings, but it is not built and today prints commander's
  `too many arguments`, so the quick start names it only as coming; the
  commands list marks `init`, `check` and `mcp` with the release the plan's
  T7.1 puts them in. The table shows each message as it is printed, `<...>`
  for a value, so a person can search it for the line they got; messages with
  one fix share a row. Checked by running them as well as by reading the code:
  a `#` in the password gives `ERR_INVALID_URL` and an `@` the authentication
  sentence; a missing `sslrootcert` file gives `ENOENT`; a URL without a
  password, or `sslmode` against a server without SSL, the bare sentence; a
  self-signed certificate under `verify-full` gives
  `DEPTH_ZERO_SELF_SIGNED_CERT`, which `sslrootcert=<file>` and
  `sslmode=no-verify` both get past; a key with a curly quote in it gives
  "could not send a request to the Anthropic API" with `Cannot convert argument
  to a ByteString`; `init`,
  `check` and `mcp` give commander's `too many arguments`. Left for later,
  and done in T3.1 (below): `persist` removed the last run's files outside its
  per-file `try`, so a file it could not remove (held open on Windows,
  `EBUSY`; in a directory this user cannot write, `EACCES`) stopped the run
  after the model calls, with the files removed before it gone. The table gave
  that failure a row in the system's words; reporting it with the other files
  that could not be written was a change of behaviour, not of the README.
- **`test/readme.test.ts` reads the errors out of `src/`.** A list of error ids
  is kept by whoever adds an error, the one person the test is there to catch,
  so it reads the source with regular expressions, as `structure.test.ts`
  does; TypeScript 7 ships no stable parser API. A message reaches the user in
  one of six ways, and the test takes the literal after each: thrown (`new
  Error(`), printed (`err(`), warned (`warn(`), a connection failure's cause
  (`because(`), a sentence a function returns for its caller to throw or print
  (`return`), and the note `fitToContext` returns when it trims the model's
  input (`reduced:`). The plan also names `process.stderr`: `main` wrote its
  last line, `dbtruth: <error>`, there directly, and now hands it to its `err`
  like every other line. A literal without two words in a row is punctuation,
  a prefix such as `FAIL`, or SQL, which this code writes in capitals; doctor's
  `ok` and `note` lines and the full run's progress lines are named as not
  errors. Each
  message must match a whole code span in the table's first column, a
  placeholder standing for any value; a cause need only end one, since it
  follows `could not connect to the database: `, and the read-only warning may
  follow `WARNING: `. A first version looked for the words between the
  placeholders anywhere in the section, and `could not read <path> (<error>)`
  passed on the `--dotenv` row's. The pattern reads a literal up to a template
  nested in it, and `connectFailure`'s last line nested its code in the
  message, which left `could not connect to the database`, the start of every
  connection row; it is now two returns, one per message, printing what it
  printed, and `doctor.test.ts` runs both, which no test did. Two pieces sit
  inside a longer line or a list of lines, where the pattern cannot see them,
  and are listed by hand: the full run's "no database URL" line and "not
  examined"; each must still be in `src/` and in the table's first column. The
  note that the input was trimmed was listed too, by the words its three
  versions share, which let two of them lose their row unnoticed; it is now
  read as the sixth way. The test also fails when one of the six ways matches
  nothing, so an edit that breaks the pattern cannot pass by finding less.
  Not done: a message worded a seventh way, through a new helper
  like `because` or a direct write to `process.stderr`, is not seen until the
  pattern learns it; a message cut short by a nested template, as the
  read-only session's still is, is matched only up to the cut, which no other
  row starts with; a message that is a known start and a value, such as a new
  `could not connect to the database: <detail>`, passes on any row that starts
  the same way; commander's own errors have a row but are not in `src/`; and a
  row whose message is gone is not caught, though a reworded message fails the
  test until its row has the new words.
- **The quick start's `.env` had a comment the parser keeps.**
  `ANTHROPIC_MODEL=claude-sonnet-5     # optional; this is the default`, copied
  as shown, set the model id to the rest of the line, and the key check then
  said that model does not exist. `readEnvFile` reads a value to the end of its
  line, as in 0.1.8. The example now holds the two settings only, and the text
  says a comment goes on a line of its own. `test/readme.test.ts` reads the
  example with `readEnvFile` and fails on a value with a space in it, which no
  setting has; no test did. Not done: dropping a trailing `#
  comment` in the parser, which would cut a password that holds ` #`, and is a
  change of behaviour outside this task.
- **`doctor` has a third marker, `note`, for what only informs.** The plan's
  doctor prints `ok` or `FAIL`, and T1.3 printed a missing key as `ok no API
  key: a full run needs ANTHROPIC_API_KEY; check and mcp do not`. In the
  lead's walkthrough of the quick start (T1.5, A2) a newcomer without a key saw
  every line say `ok`, and the full run then stopped at the key; the line also
  named `check`, which does not exist yet and gave commander's `too many
  arguments`. A missing key is neither a pass nor a failure, and neither are
  relations the role cannot read, the other finding doctor only informs of,
  which the README already named with the key: both are now `note` lines,
  `note no API key: a full run needs ANTHROPIC_API_KEY; doctor does not` and
  `note 2 relations readable, 9 not: measurements on those will be skipped`. A
  key the API rejects is still a `FAIL`, and the exit code is the plan's: 1
  only when one of checks 1 to 6 fails. The quick start's comment for `doctor`
  says what the three markers and the exit code mean. The key's line names
  only commands that exist: `check` (T3.2) and `mcp` (T5.1) add themselves to
  it when they ship, as the plan's sentence has them. Decided by the lead after
  the walkthrough. The package smoke test runs the installed `doctor` without a
  key, so it now takes `ok` and `note` lines and prints "none failing", the
  line T1.3's A5 reads; `test/readme.test.ts` passes over `note` lines as it
  does `ok` ones.
- **Each failure outside the API is told for what it is.** `explainApiFailure`
  ended every failure that did not come from the API in "no API key found. Set
  ANTHROPIC_API_KEY ..." and the SDK's text in parentheses, which was right for
  one of its three causes. The class now decides, never the SDK's wording
  (0.123.0): a plain `Error` is the SDK finding no key, and says only "no API
  key found." with where to put one, without the SDK's sentence, which names
  ways to sign in dbtruth does not document; a `TypeError` is Node refusing to
  build the request, a key with a character a header cannot carry (a curly
  quote) or a bad `ANTHROPIC_BASE_URL`, and says "could not send a request to
  the Anthropic API: <reason>"; the SDK's own `AnthropicError` that is not an
  `APIError` is a reply that broke off while it streamed in (`terminated`,
  `request ended without sending any chunks`), and says so with the SDK's
  words and "Run again". Found in the walkthrough and while fixing it, decided
  by the lead. `integration.test.ts` checks the no-key line has no SDK
  sentence, `cli.test.ts` runs a key with a curly quote, and `model.test.ts`
  ends a streamed reply before its first event.
- **`context/` is written where the command runs.** `persist` joins
  `context/` to the working directory, so from `packages/api` it lands in
  `packages/api/context/`, whichever `.env` was read. The README's Monorepos
  paragraph says so, and to run from the directory whose `context/` the agent
  should read, usually the repository root; the nested-package test in
  `integration.test.ts` checks where the files land. Not done: an option to
  write `context/` elsewhere.
- **A relation the catalog cannot size is still sampled across its whole
  file.** The sample is sized from the row estimate, and with none it took the
  plain `LIMIT`, which reads the oldest pages or the first partition: the bias
  of "Every sample of a large table came from its oldest pages" (0.1.8),
  reached by another door. The plan's reproduction (section 1, defects 1 and
  2, Postgres 16): a 300,000-row table partitioned by year, its leaves
  analyzed and its parent not, as autovacuum leaves it, where `SELECT * FROM
  ev LIMIT 50000` covered 2024 only and `TABLESAMPLE SYSTEM` on the parent
  2024 to 2026; and a table loaded since its last `ANALYZE`, `reltuples = -1`
  and `relpages = 0` over 1,664 pages, where the `LIMIT` read ids 1 to 50,000
  of 300,000. The new `sampling` database holds both, and the edge cases
  below. On it 0.1.8 gave `ev` the years 2024 to 2024 and no `only_2026`, and
  `fresh_big` batches 1 to 5 of 30 and no `introduced_late`, both sized -1.
  Now `ev` is 300,000 rows from its leaves and `fresh_big` 279,812 from a
  pilot over 1,637 pages, both are sampled with `TABLESAMPLE`, and every
  year, batch and value is found, the same on Postgres 12, 16 and 18.
  - `listRelations` reads each relation's pages: `relpages`, which the
    `ANALYZE` that gave `reltuples` counted, or, where there is no estimate
    and `relpages` is 0 as well, the file's size, `pg_relation_size` over
    `block_size`. For a partitioned table it reads its leaves' `reltuples` and
    pages the same way, from `pg_partition_tree`, every level deep. That is a
    subquery in the listing rather than the plan's one more statement per
    parent: the listing already visits every partitioned table, and the
    leaves come back in the shape the rules take. The leaves are the tree's
    ordinary tables, `relkind = 'r'`, without the plan's `isleaf` beside it:
    only a partitioned table has partitions, so the two say the same. The
    tree also lists the partitioned table itself, which an `ANALYZE` of the
    whole database sizes on Postgres 16 and 18 (on 12 it stays 0); the
    fixture's `events` is the test that its 300 rows are not counted twice,
    and `nested`, partitioned two levels deep, that the leaves one level
    further down are counted.
  - A partition tree with a foreign table in it gets no leaves, and the
    parent is sized and sampled by its own `reltuples`, as in 0.1.8. The plan
    expected `TABLESAMPLE` on such a parent to fail and fall back to the
    plain form. It does not fail: Postgres reads a foreign partition whole and
    samples the rest, so a pilot there counts every remote row as a sampled
    one. On the fixture's `mixed`, 1,000 rows a `file_fdw` program prints
    beside 59,000 local rows never analyzed, the pilot read 38% of the local
    pages, counted 24,518 rows, the 1,000 remote ones among them, and made
    64,237; in review a 200,000-row remote partition beside a 300,000-row
    local one made 2,953,127. Now `mixed` is -1, read with the plain form.
  - `estimateRows` applies the plan's five rules in order. An estimate is
    unknown when `reltuples` is -1 (Postgres 14 and later) or 0 over pages on
    disk (12 and 13 before the first `ANALYZE`, and any version for a table
    analyzed while empty and loaded since). The pilot, a count over
    `TABLESAMPLE SYSTEM (min(100, 100 * pilotPages / pages)) REPEATABLE
    (sampleSeed)`, goes through `db.query`, inside the budget; any failure
    leaves the size -1 and the plain path as before. The function takes the
    pilot as an argument, so the rules read in one place and are tested
    without a database, and `extract()` hands it the statement. The pilot's
    count is scaled by 100 / p: the plan's rows per page times the pages, with
    the pages cancelled. A pilot's or an extrapolation's estimate is rounded
    to whole rows. A database restored from a dump has no statistics until
    autovacuum reaches it, so every table in it takes a pilot then: one count
    over about `pilotPages` pages each.
  - A partitioned table with no known leaf is piloted over its leaves' pages,
    with the source `pilot`: rule 3 sends it to rule 4, and the number did
    come from a sample. A known leaf with no pages has no rows per page to
    lend: with only such leaves known, the parent is piloted too.
  - The source travels with the number. `estimateSource` is set with the
    estimate, and `profile()` keeps it only where the estimate stands: a
    random sample, a plain scan that filled up under it, or statistics that
    could not be taken. A plain scan that came back short counted the
    relation, even when the count equals the estimate, as it does after a
    pilot over a table of 100 pages or fewer, which read it all; one that
    filled past a low estimate says "at least the sample size"; a 0 the
    statistics could not confirm becomes -1. Every small table is counted, so
    it has none. No `count` source was added: no source already says "not an
    estimate", and the plan gives three values. The per-table file adds
    `(estimated from a sample)` for `pilot`.
  - The dead-table measurement of a large table with no date column takes its
    count from the estimate, and its label named `pg_class.reltuples`, which
    the leaves or a pilot may now stand in for. No statement reruns an
    estimate, so the label names where to look it up: `pg_class.reltuples`,
    as before, the leaf partitions' `pg_class.reltuples`, or a pilot sample;
    and says when there is no estimate.
  - `DESCRIBED_RELATIONS` leaves out the temporary schemas by catalog facts,
    not a `LIKE` on the name: other sessions' by `pg_is_other_temp_schema`,
    this session's own by `pg_my_temp_schema()`. Other sessions' tables were
    listed, and every read of them failed. dbtruth creates no temporary table,
    but behind a pooler that shares server sessions its session can hold
    another client's. `pg_toast_temp_*` was already left out by `pg_toast%`.
    `doctor` counts over the same condition.
  - The test first asserts, from the catalog, that both estimates are unknown
    on the server it runs on: an index built after the load, or an `ANALYZE`
    of the whole database, would fill them in, and it would prove nothing.
    Postgres 12 reports 0 for both, 16 and 18 report -1.
  - The fixture's `events` is now the sum of its two leaves, 300, the number
    its own `ANALYZE` gave, and the plain scan counts it as before.
  - The listing opens a file only where the catalog has no estimate.
    `pg_relation_size` takes the lock a `SELECT` takes, and called on every
    relation it let one table under an exclusive lock, by a `VACUUM FULL` or a
    long migration, hold the whole listing until the statement timeout, and
    the run stopped with `could not list relations`. An analyzed table, and a
    partitioned table itself, are now sized from the catalog alone, and under
    such a lock lose only their statistics, as any read of them does; the
    test holds `analyzed` and `ev` under one.
  - Not done: analyzing anything, which is a write; and a lock timeout for
    the listing, which would be a new number. The listing still waits on a
    table under an exclusive lock that has no estimate, whose file it must
    read; on a partition under one, since `pg_partition_tree` takes the
    `SELECT` lock on every member of the tree; and on a table a view reads,
    through `pg_get_viewdef`, as it did before. A large partitioned table with
    a foreign partition and an estimate of its own, from an `ANALYZE` of the
    parent on 14 and later, is still sampled with `TABLESAMPLE`, which reads
    that partition whole, as in 0.1.8.
- **`dbtruth init` writes a `.env` to fill in, and says what to do next.** A
  first run needs a settings file with the right lines in the right place;
  `init` writes it, so the next command, `doctor`, has a file to read and to
  name. It writes at the repository root, found by T1.1's rule
  (`repositoryRoot` in `safety.ts`, now exported, so there is one walk), or in
  the working directory outside a repository; says what it did on stderr,
  stdout staying empty (R6); and exits 0, or 1 when it could not write.
  `runInit` is one function, so it sits in `cli.ts` beside `runCheck` rather
  than in a module of its own; the plan's module map (Appendix B) has none
  for it.
  - **The file is the quick start's, commented out.** `DATABASE_URL` and
    `ANTHROPIC_API_KEY` as the quick start writes them, and `ANTHROPIC_MODEL`
    set to the default, `DEFAULT_MODEL`, so that uncommenting it changes
    nothing; each behind `# `, under two comment lines of their own.
    `readEnvFile` reads a value to the end of its line (above, "The quick
    start's `.env` had a comment the parser keeps"), so no comment shares a
    line with a setting. `test/init.test.ts` reads the file as written with
    `readEnvFile` and finds no setting; then it uncomments one line at a time,
    as found whole after `# `, and finds that setting alone, with the quick
    start's value.
  - **It changes no file that exists.** A `.env` file already there is left
    as it is, and `init` says so and goes on. Otherwise the file is opened
    with `wx`, which fails rather than open anything that is there: a file
    that appeared since the check, a dangling link, or a directory named
    `.env`, such as a Python virtualenv. That directory is not a settings file
    (T1.1), and none can be written in its place, so `init` stops with `could
    not write .env: EEXIST: ...` and exits 1; the row for that message says to
    rename it or use `--dotenv`. The tests compare every file under the
    repository, `.git` included, byte for byte, before and after.
  - **Git judges whether `.gitignore` ignores `.env`.** `init` runs `git -c
    core.excludesFile= check-ignore --quiet --no-index .env` on the directory
    it writes to and never reads `.gitignore` itself. Its patterns are easy to
    read wrong by hand: `*.env` and `.env*` cover `.env`, `.env/` covers only
    a directory, and a later `!.env` takes an earlier pattern back. The plan
    asks about `.gitignore`, the file every clone shares, so the user's own
    ignore file (`core.excludesFile`, by default `~/.config/git/ignore`) is
    left out: a rule there covers one machine, and a teammate who writes a
    `.env` in a clone without it would commit the file. `--no-index` judges
    the patterns alone: without it, a `.env` git already tracks counts as not
    ignored even when `.gitignore` lists it, and the warning would ask for a
    line that is there. Exit 1 gives `WARNING: .gitignore does not ignore
    .env; add this line to it: .env`, with both paths relative to the working
    directory. No answer gives a warning that git could not say, with the same
    line: outside a repository, where the plan makes no exception and the
    directory may become one with the `.env` in it; with git missing from the
    `PATH`; or in a repository git refuses, such as one owned by another user.
    Git is started in the temporary directory and pointed at the repository
    with `-C`: on Windows a bare command name is looked for in the working
    directory before the `PATH`, unless `NoDefaultCurrentDirectoryInExePath`
    is set, as Git Bash sets it, so started at the root it would run a
    `git.exe` the repository holds. The tests make real repositories with `git
    init --template=` and cover no `.gitignore`, `.env`, `/.env` with CRLF,
    `.env*`, `*.env`, `.env.local`, `.env/`, `.env*` then `!.env`, a personal
    ignore file that lists `.env`, a tracked `.env` that `.gitignore` lists,
    an empty `git.exe` at the root, git missing from the `PATH`, and no
    repository.
  - **The next steps are the README's.** The plan's list without what is not
    built: fill in `.env`, run `npx dbtruth doctor`, run `npx dbtruth`, and
    add the line for `CLAUDE.md` under "Giving it to your agent". The quick
    start shows them as `init` prints them, in the block after its paragraph
    on `init`, and `test/init.test.ts` takes that block as the expected output
    and checks that its line for `CLAUDE.md` is the one under "Giving it to
    your agent", so none of the three can change alone. `init` keeps its own
    copy rather than read `README.md` at run time: the file ships in the
    package, but reading it would put a Markdown parser in the CLI, and a
    failure no user could fix.
  - **Not built here: `--skill` and the `claude mcp add` line.** They need the
    skill file of T5.2 and the MCP server of T5.1; each task adds its part to
    `init` when it lands. No option or placeholder stands for them now, so
    `init --skill` is refused as an unknown option.
  - Changed with it: the quick start, the Commands list and the Team tier's
    sentence on what stays free forever no longer call `init` coming, and the
    row for an unknown command names only `mcp` as not built;
    `test/readme.test.ts` reads what is built from `cli.ts`, which now defines
    `init`. In `acceptance/checks.json`, T1.5's two checks that expected
    `init` to be coming, `readme-init-coming` (now `readme-init`) and
    `readme-commands`, expect it built. The row for `could not write <path>:
    <error>` covers `init`'s, and each new message has its own.
  - Not done: editing `.gitignore`, which the plan rules out; leaving out
    `.git/info/exclude`, which is one clone's too but which `check-ignore`
    has no option to skip, so a `.env` listed only there gets no warning;
    saying that a `.env` git already tracks is committed, which `git rm
    --cached` settles, not this command; from a package that has a `.env` of its own, saying that
    a run there reads that one and not the root's; and a `.env` anywhere but
    the root.
- **A polymorphic reference is measured one branch at a time.** A column
  such as `comments.commentable_id` points at `posts` where
  `commentable_type` is `post` and at `photos` where it is `photo`. Measured
  whole, its matches are split over the targets, or a coincidence of small
  ids passes for a join: on the new `polymorph` database,
  `comments.commentable_id -> posts.id` matches all 480 rows, since every
  photo id from 1 to 60 is also a post id, while the photo branch is broken,
  120 of 180. Until now prompt A sent such a column to a suspicion of kind
  `other`, which nothing measures. A relationship may now carry `"when":
  {"column": ..., "equals": ...}`, and each branch is a claim with its own
  verdict.
  - **The id ends in `[column=value]`,** the plan's raw form:
    `relationship:comments.commentable_id->photos.id[commentable_type=photo]`.
    Names are already printed raw, and nothing reads an id back. With the
    condition in the id, `claimsSchema` needs no change: two branches stay
    two claims, and one branch given twice is one. `when` is optional, not
    nullable, so a `null` goes back to the model like any other invalid
    reply. The value is free text, from the model or from a snapshot, and is
    printed raw on stderr as a name is, which T3.2 left not done; T3.3's
    Markdown must escape it.
  - **The condition filters the one sample.** Where the join read the
    sample, it reads `(SELECT * FROM <sample> w WHERE w."<column>"::text =
    $1)`, so a branch is measured on the pages every other claim on its table
    reads, and its numbers are over its own rows. Both forms of the join take
    the filter: the probe of the key, and the comparison as text. The column
    is compared as text, the form its values were listed to the model in: on
    `polymorph`, `invoices.account_id` equal to `5` selects 4 rows and `05`
    none, where a comparison of integers would take both for 5.
  - **The value is only ever `$1`.** `querySampled` and
    `runWithTextFallback` take bind parameters and send them with every
    attempt: the plain form after a refused sample, and the comparison as
    text after a datatype mismatch. Without any, pg keeps the simple
    protocol, as before. The value comes from the model, in `check` from a
    snapshot a pull request can edit, and in T5.1 from an agent (R8); the
    column must be one of the from-table's in the catalog, and is quoted with
    `q()`. A test gives a
    branch the value `x'; DROP TABLE posts; --`: it is empty, no statement
    holds the text, and `posts` keeps its 100 rows. In `check`, a snapshot
    edited to name the column `commentable_type" = 'x' OR true; --` makes
    that branch stale with no statement run, and a NUL in a value, which no
    Postgres text holds, is refused by the server (22021): unverifiable.
  - **The stored query ends with the value.** The statement run has no
    comment. The query kept in the verdict is that statement and one line
    after it, as the plan has it, `-- $1 = 'photo'`, the value written as SQL
    writes a string: quotes doubled, and a value with a line break in the
    `E''` form, its backslashes, `\n` and `\r` escaped, so the note stays one
    line and cannot end early (`sqlString` in `schemas.ts`, which `verify.ts`
    and `write.ts` both import; the fixture server read each form back as
    its value). A test reruns a kept query as it is, its value bound, and
    gets the verdict's numbers: the query still starts with `SELECT`, which
    is all `safety.ts` lets through, and Postgres skips the closing comment.
    The per-table file writes the condition with the same literal, which an
    agent can paste into a `WHERE`: `comments.commentable_id -> photos.id
    when commentable_type = 'photo'`.
  - **A condition must be on a categorical column.** On a column the
    from-table lacks, a branch is unverifiable, as for any unknown column; on
    one that is not categorical on the sample, too, with `<table>.<column> is
    not categorical, so no condition on it is measured`. The column must be
    visible, with no more than `categoricalMaxDistinct` values, none longer
    than `categoricalMaxValueLength`, as the columns prompt A is given a
    `values` list for are. A count under a guessed value of a hidden column
    would say whether that value exists, and a snapshot's `when.equals`, or
    T5.1's `measure_join`, could ask one guess at a time (R3). A key is
    visible without being categorical, and a condition on it narrows the
    join to one row, whose hidden from-column the counts then describe: on
    `polymorph`, `id = '42'` selects one comment. The bounds keep out a key
    with more values than `categoricalMaxDistinct`. The key of a table no
    larger than that, and a value that one row alone holds in a categorical
    column, narrow as far and get through; that is not closed. Leaving out
    declared keys instead would also leave out a foreign key that is itself
    the discriminator, such as a `commentable_type_id` with a few values.
    The plan is silent on all this. An empty table is empty before its
    condition is judged, since none of its columns shows a value. A column
    shown with `--reveal` is visible only in the run that reveals it, and
    counts only within the same bounds, so a full run and `check` differ on
    it only when no value repeats on its sample: a branch on it is then `not
    measured` in `check`, which fails no build.
  - **In `check`, a snapshot cannot widen what is categorical.** There the
    snapshot's settings decide what looks categorical, and a pull request
    can edit them: under `categoricalMaxDistinct` 1000000 the guess
    `comments.commentable_id = '57'` was measured, 6 sampled rows, and a
    smaller `sampleRows` does the same, since on a few rows most short
    columns repeat a value. So when the snapshot's bounds are wider than
    this run's, or its sample smaller, `remeasure` takes no column as
    categorical and every branch is `not measured`; the note on settings
    names what differs. Every other claim is measured as before: only a
    condition reads whether a column is visible in `check`. The seed, the
    oversampling and the pilot pages move which rows a sample reads more
    than how many, and stay the snapshot's.
  - **A dropped condition column makes the branch stale.** `check` counts
    the column a condition names among a claim's names, so a pull request
    that drops `commentable_type` fails the build, as one that drops the
    from-column does. T3.2 named only a join's two columns.
  - **Prompt A.** The bullet that read "A relationship must hold
    unconditionally: every non-null value of the from-column should be a key
    of the to-table. A column that points at different tables depending on
    another column (a polymorphic reference) cannot be tested as a join.
    Report it once as a suspicion of kind "other", naming the column,
    instead of one relationship per possible target." now reads "A
    relationship holds on every row it covers: every non-null value of the
    from-column should be a key of the to-table. A column that points at
    different tables depending on another column of its table (a polymorphic
    reference) is one relationship per value of that other column, each to
    the table that value selects, with "when": {"column": that other column,
    "equals": the value, exactly as its "values" list shows it}; each is
    measured on its own rows. When that column has no "values" list, the
    reference cannot be tested: report it once as a suspicion of kind
    "other", naming the column, instead of one relationship per possible
    target." One per value, as the plan asks, not one per target: two values
    can select one table, and each covers rows of its own. The schema at its
    end gains `"when"?`. Prompt B is told that a relationship with `when`
    holds on those rows only, and to give each branch with its own verdict
    and numbers, never merged.
  - **The snapshot format stays 1.** `when` is a key that a reader of format
    1 without it would drop, reading each branch as the whole join, and such
    a key raises `SNAPSHOT_FORMAT` (0.3.0). No release that writes snapshots
    has shipped, so no such reader exists; decided by the lead. Were one to
    ship first, the format would be 2, and the reader would take both.
  - **The `polymorph` database** (`test/fixtures/polymorph.sql`, mounted as
    `60-polymorph.sql`, before the template) holds the reference above, and
    two of the tables T2.4 adds to it: `accounts`, with ids 10 to 19 missing,
    and `invoices`, pointing at all 50, whose `account_id`, an integer with
    50 values, is here the condition on a column that is not text. Its text
    columns hold `canary-pii` and are hidden.
    A volume made before it loads it with `docker compose down -v && docker
    compose up -d --wait`, or, into the running server, `docker compose exec
    -T db psql -v ON_ERROR_STOP=1 -U dbtruth -d fixture <
    test/fixtures/polymorph.sql`. Its tests are in `test/joins.test.ts`,
    under `test:db`.
  - One test helper changed, and no assertion: `fakeDb` in `verify.test.ts`
    records each statement's parameters beside its text.
  - Not done: a condition on the target's side; one on several columns, or
    on a list of values; one on a column that is not categorical; and
    finding polymorphic columns in code, from a sibling named like `_type`,
    which reads names for meaning (R4). The model proposes the branches, and
    the database measures them.
- **A broken join into an integer key says where its orphans fall.** An
  orphan count said how many rows point nowhere, not where they point, and
  each place asks for a different fix: past the highest key, parents never
  loaded or ids from another sequence; inside the key's range, deleted
  parents; below the lowest key, ids from another source. On the fixture
  all 60 orphans of `orders.customer_id -> customers.id` are above the
  highest `customers.id`; on `polymorph` the 40 of `invoices.account_id ->
  accounts.id` are inside its range, the 5 of `refunds.account_id ->
  accounts.id` below it, and the 60 of the photo branch above the highest
  `photos.id`.
  - **Two counts in the join's own statement.** Where the key is probed,
    the statement also returns `count(*) FILTER (WHERE col > (SELECT
    max(t.<key>) FROM <target> t)) AS orphans_above`, and the same with
    `min` and `<` as `orphans_below`. The plan writes `<orphan> AND col >
    max`; a value past either end of the key matches no row of it, so it is
    an orphan already and needs no second probe. Each end is a subquery
    that does not depend on the row, which Postgres runs once, as a lookup
    in the key's index. The ends are compared inside the database and only
    the counts come back (R3): a test reads every row such a statement
    returns on `polymorph` and finds exactly `total`, `nulls`, `hits`,
    `orphans_above` and `orphans_below`. The query kept is the statement
    run, so it reruns to the same counts.
  - **Only integers, and only where the key is probed.** Both columns must
    be `smallint`, `integer` or `bigint` as the catalog writes their types
    (`isIntegerType` in `safety.ts`), and the target column must lead the
    target's primary key, which is when the join probes it and when its
    `min` and `max` are index lookups.
  - **Two numbers, not three.** `orphansAbove` and `orphansBelow` join the
    measurement when the row the statement returned has them; the orphans
    inside the range are the rest, worked out where they are written. Every
    join measured that way carries them, whatever its verdict, in the JSON,
    the snapshot and what prompt B is sent; `check` still compares a
    verdict's status and hit rate only.
  - **The file states the place, and prompt B gets the hint.** A broken
    line's orphan count says where they fall, as the plan writes it: "60
    orphans, all above the highest customers.id", "40 orphans, all inside
    the accounts.id range", "5 orphans, all below the lowest accounts.id",
    or, when they fall in more than one place, "60 orphans, 48 above the
    highest customers.id and 12 inside the customers.id range", before
    "(inferred)". It gives no cause, and a test holds every per-table file of both runs to
    that. Since A3 changes this line, two existing assertions change with
    it: the `orders` line in `test/integration.test.ts` and the photo
    branch's in "the per-table files show each branch with its condition"
    (`test/joins.test.ts`) now read the count with its place. Prompt B is
    told what the two numbers count, and a rule: where a broken
    relationship's orphans fall is a hint, not a proven cause, with what
    each place usually means.
  - **`polymorph` gains `refunds`,** for orphans below a key:
    `refunds.account_id` holds -1 to -5, below account 1, and 21 to 35,
    which all exist, so 15 of 20 match (75%). It has no key. It was
    designed with the rest of the fixture, for this task, and T2.3 left it
    out, since nothing of T2.3 read it. A volume made before it is rebuilt
    with `docker compose down -v && docker compose up -d --wait`; loading
    `polymorph.sql` into the running server fails once `polymorph` exists.
    In `test/joins.test.ts`, `offline()` now takes the URL and the claims,
    `polymorph` and T2.3's claims unless told otherwise, so this task's
    tests run the fixture and claims of their own.
  - The README's fixture output predates this and is regenerated at release
    (T7.1).
  - Not done: where the orphans fall against a key of text, uuid or dates,
    or of more than one column.
- **A join confirmed on inference says when its values would fit other keys
  too.** A column of small integers matches any key that holds those
  numbers, so its hit rate alone cannot tell a join from a coincidence. On
  the fixture, `order_items.quantity -> products.id`, a quantity from 1 to 5
  against 80 products, matches all 1,200 sampled rows and was reported
  confirmed, and the fixture's five other single-column integer keys hold 1
  to 5 as well (section 1 of the plan, defect 3). The join keeps its verdict
  and now says so: `candidates` 5 and `alsoFits` 5, the per-table line
  `confirmed, 100.0% of 1200 sampled rows match (inferred; the same values
  would also match 5 other keys, so the match alone does not prove this
  join).`, prompt B's rule that such a join is not stated as fact, and the
  summary `relationships: 3 confirmed (1 on weak evidence), ...`. Verdicts
  and exit codes do not move.
  - **Neither a second sample nor a sweep.** A second sample repeats the
    coincidence, which is in the data, and trying every compatible target
    per claim multiplies the statements by the tables and reports joins
    nobody claimed ("One sample, one target", under Known limits). This asks
    one question of each join the model claimed: how many keys that exist
    would hold every value it holds.
  - **Which joins.** Basis `inferred`, measured at `join.confirmed` or above,
    from a `smallint`, `integer` or `bigint` column (`isIntegerType`), and not
    a declared foreign key, which Postgres enforces whatever basis the claim
    gives it: the model can call a declared key inferred, and
    `order_items.product_id -> products.id` would otherwise read 4 of 5,
    since `products_legacy` stops at 70. So `verify.ts`, which read no
    threshold, reads `join.confirmed`, to pick the joins worth weighing and
    for nothing else; its header says so, and `decide` is unchanged.
  - **Which keys.** The first `weakEvidenceMaxCandidates` relations, in
    catalog order, keyed by one integer column and holding rows, sized as
    `extract` sizes them (`integerKeys` in `extract.ts`, `estimateRows` with
    the same pilot): a key the catalog cannot size, never analyzed or loaded
    since, is piloted, and a partition never analyzed that has no pages holds
    nothing. Sized by the catalog alone, a database loaded since its last
    `ANALYZE` would weigh a join against no key, or against the few analyzed,
    and an `alsoFits` of 0 would read as strong evidence. From the catalog,
    not the extract: `check` profiles only the relations its claims name,
    and a full run's extract depends on the budget and on fitting, so the
    two would weigh against different keys; the pilot takes the seed and
    `pilotPages` the snapshot was measured with, so both size a key alike.
    `verify` is handed a function that returns the keys, so that they are
    sized, as they are probed, only when a join is weighed. The cap is
    applied before the target is left out, so every join of a run is
    weighed against the same probed keys. A key counts when its rows fill
    `denseKeyShare` of the values from its lowest to its highest: one probe
    per key, once per run, that returns the span, how many values that is,
    and never an end, as in `SELECT max("id")::numeric - min("id") + 1 AS
    span FROM "public"."customers"`. The share and the key's size are
    compared in Node, as in the plan, so no setting becomes SQL text (R8).
    The span is taken in numeric: the plan's `(max - min + 1)::float8`
    overflows a bigint key before the cast. A key that is empty, that the
    role cannot read (42501), that times out or is past the budget drops out
    alone, where one statement over every key would fail whole on one table
    the role cannot read. A join is compared with neither its target nor its
    from-column's own key.
  - **Two counts, compared in the database.** One statement per weighed
    join, over the rows its join statement read: the same sample and, for a
    branch (T2.3), the same condition with the same `$1`. It pairs the
    column's `min` and `max` on those rows with each key's, one `SELECT
    min(key), max(key)` per key joined by `UNION ALL`, and returns
    `candidates`, the keys compared, and `also_fits`, those whose range holds
    both. No end of any column leaves the database, a key's included, and a
    bigint key's ends are compared as bigints. Out of budget, or refused, the
    measurement stays as it was, and nothing is claimed either way.
  - **Not the plan's statement.** The plan reads each key's `lo` and `hi`
    once per run, which R3 allows for a key, and binds the dense ranges back
    as numeric parameters in a `VALUES` list, the stored query naming the
    keys in a comment. This statement reads every key's ends again in each
    weighed join, two index lookups per key, and its stored query is longer:
    4,540 characters at 49 keys, where a pair of parameters and a name per
    key would take about half. In exchange it reruns as it is (R7), where
    the plan's needs each named key's range looked up and bound by hand, and
    it binds no value but a branch's, so T2.3's test that `check` under
    wider settings binds none holds unchanged; the plan's ranges would fail
    it. Put to the lead (PROGRESS, T2.2, iteration 2).
  - **Last.** The weighing runs after every claim is measured, so a note on
    one join never costs another claim its measurement.
  - **The query kept** is the join's statement, `;`, then the weighing. A
    branch's note stays last, as T2.3 has it, and gives the value both
    statements bind: `-- $1 = 'post'`. A test splits the post branch's
    query at the `;`, reruns each statement with `post` bound, and gets the
    verdict's numbers. The rows and the note of a branch come from one
    helper again, `claimRows`, which T2.3 folded into its one caller.
  - **`check` weighs alike.** `remeasure` hands `verify` the keys of the
    whole catalog: on the fixture with the quantity claim, `check fixture:
    14 unchanged`, each verdict the snapshot's, queries included. Both
    settings go into `measuredWith`, optional, since a snapshot written
    before them has neither and is weighed with this run's; `parseSnapshot`
    holds them to their flags' ranges. `diff` reads status and hit rate
    only, so `alsoFits` moves no class.
  - **Tunables (R5).** `denseKeyShare`: 0.9, from 0 to 1,
    `DBTRUTH_DENSE_KEY_SHARE`, `--dense-key-share`. `weakEvidenceMaxCandidates`:
    50, a whole number of at least 0, 0 turning the weighing off,
    `DBTRUTH_WEAK_EVIDENCE_MAX_CANDIDATES`, `--weak-evidence-max-candidates`.
  - **Measured.** On the edge cases, in a copy of `fixture_template`: a key
    never analyzed is piloted to its 1,000 rows and counts; an emptied key,
    one filling 100 of 991 values and a bigint key from its lowest to its
    highest value are left out by default, and the last two count at
    `denseKeyShare` 0; ids from 2^53 do not fit a key starting at 2^53 + 1;
    a cap of 3 probes the first three keys that hold rows, in catalog order,
    and compares the two that are not empty. On
    `polymorph`, `accounts`, with 40 of its 50 ids, is left out, and the
    photo branch is broken, so not weighed; the whole join, the post branch
    and `invoices.account_id = '5'` are, 2 of 3, 2 of 3 and 4 of 4.
  - **Test changes.** Two the lead approved. `verify()` takes the keys as a
    fifth, required argument, a signature change flowing to its callers as
    T3.1's catalog argument did, here a function that returns them: the 21
    calls in `verify.test.ts` gain `, noKeys`, a function that returns none,
    with no assertion changed, and with no key nothing is weighed. The
    deep-equal of `measuredWith` in `snapshot.test.ts` gains the two
    settings. And two the weighing brings. A weighed branch binds its value
    to a second statement, so "a discriminator value is always a bind
    parameter, ..." (`joins.test.ts`, T2.3), which lists every statement
    that binds one, expects two more, the weighing of the `post` and `5`
    branches, each with its own value; `offline()` there takes the tunables
    to set. And `write()` holds what prompt B is sent itself (below), so it
    takes the model's limits and returns the files with the note: the two
    calls in `write.test.ts` ("the model writes README and ENTITIES; ..."
    and "a reply without both files ...") pass `config` and read `files`,
    with no assertion changed.
  - Not done: a note on a broken join; keys of uuid, text or more than one
    column; a hit rate per key compared. Almost every inferred integer join
    will carry the note, since a larger table's ids usually cover a smaller
    one's: the plan's own five include `order_items.id`, the quantity's own
    table's key. Accepted by the lead, and to be judged on Pagila at release
    (section 5.5 of the plan).
    The README's fixture output, written by the model, shows the note only
    if the model claims such a join when it is regenerated at release
    (T7.1); until then A4 of T2.2 is judged on the per-table file, prompt
    B's rule and what prompt B is sent.
- **What prompt B is sent is held to the model's input ceiling.** `write()`
  sent `Verified` whole, and nothing held it to `modelMaxInputTokens`; the
  weighing makes it much larger. A weighed join's query is about 4.6 KB at
  the default cap. On `scale`, whose 300 claimed joins are each weighed
  against 49 keys, `Verified` is 1,652,576 characters, 413,144 tokens at four
  characters a token, against 271,484 characters with the weighing off: a
  database that size would fail at the API after contextualize was paid
  for. `fitForWriter` in `write.ts` measures it as `fitToContext` measures
  prompt A's extract. Over the ceiling, the copy prompt B is sent has every
  verdict's query empty, 141,496 characters, 35,374 tokens on `scale`; every
  number is sent, every query stays in `--json` and the snapshot, and the
  per-table files show none. If that is still over the ceiling, prompt B is
  not called: the per-table files and the snapshot are written, README.md and
  ENTITIES.md are not, and the last run's are removed. Not sent, rather than
  the run stopped: the measurements are paid for by then, and `check` needs
  only the snapshot. The line that starts `write:` ends with the note, as
  the disclosure line does for prompt A, and both notes share a
  troubleshooting row. Prompt B is told a query may be empty. `write()`
  fits what it sends itself, and renders the per-table files from
  `Verified` whole, whatever prompt B was sent.
  - The snapshot keeps the queries: 1,859,232 bytes on `scale`, against
    470,939 with the weighing off. At about 4.6 KB a weighed join, `check`'s
    10 MB limit is reached near two thousand weighed joins at the default
    cap. The default stays 50, as the lead decided; a lower
    `--weak-evidence-max-candidates` shortens every weighed query.
  - Not done: trimming the claims or the tables' values as well, which would
    change what prompt B writes about; a ceiling of prompt B's own.

## 0.3.0 (not published: shipped in 0.4.0)

Built from `BUILD_PLAN.md`, one task at a time; each task's iterations are in
`PROGRESS.md`.

- **Every full run writes `context/snapshot.json`.** `check` (T3.2) needs to
  know what the context claimed and what was measured, in a file that lives in
  git next to the markdown. The snapshot holds its format number, `dbtruth` and
  its version, the database's name, `server_version_num`, the settings a
  measurement depends on (`measuredWith`: the sample size, oversampling and
  seed, `pilotPages`, the join bands, `staleAfterDays`, `duplicateOverlap` and
  the two categorical limits; since T2.2 also `denseKeyShare` and
  `weakEvidenceMaxCandidates`, optional (0.2.0); the schema's `measuredWith` lists them once, and
  parsing the config with it keeps just those), the schema, and `Verified`'s
  claims and verdicts as they are. Nothing from `Verified.tables` goes in, so
  neither the value lists nor the sizes; a test runs with `--reveal
  customers.email`, finds the canary in what the model was sent, and not in
  the file.
  - **The same bytes for the same database and claims.** Keys are sorted at
    every level; entities and table meanings by name, relationships and
    suspicions by id, questions by their text and relations by name, a tie by
    the whole canonical text, all in UTF-16 code-unit order (`B`, `Z`, `a`,
    `b`, `ä`), never `localeCompare`, whose order is the locale's. An array
    inside a claim keeps its order: a suspicion's tables are part of its id,
    and a key's columns and a table's notes mean something in order. Two
    spaces, a final newline, no timestamp. Two offline runs whose replies list
    every kind of claim in opposite orders write the same bytes.
  - **Copies of one claim come to the same claim in any order.** `claimsSchema`
    kept the first copy of a relationship unless a later one was stated, and
    extended the first suspicion's detail with each later one not already
    inside it, so a reply that gave a claim twice in other words wrote other
    bytes in another order. Of two copies of a relationship with one basis,
    the one whose JSON sorts first is kept, and the stated copy still wins; a
    suspicion's details are each kept once and joined in code-unit order, so
    a detail inside another, `empty` beside `empty beside vehicles`, is no
    longer dropped. The byte-stability test gives a relationship and a
    suspicion twice in other words. The details are gathered and joined once:
    extending a string copy by copy took time in the square of the copies,
    22 seconds for forty thousand copies of one suspicion in a hand-edited
    snapshot, and now well under one.
  - **A dead table's age is whole days, rounded up.** The age was a fraction
    of a day that grew with `now()`, so no two runs wrote the same number and
    no snapshot with a dated dead-table claim was byte-stable. Rather than
    accept a snapshot that changes on every run, `deadTableQuery` rounds up in
    SQL, `ceil(EXTRACT(EPOCH FROM (now() - greatest(...))) / 86400)`, so the
    number kept is the one the query reruns to, and a snapshot of an unchanged
    database stays the same until the data is a day older, which is a real
    change. Up, not down: for a whole `staleAfterDays`, the rounded age is
    over it exactly when the age is, so the verdict does not move, and at the
    default of 90 a table 90 days and an hour old is dead, as before; rounding
    down would have kept it alive until 91. A fraction in `staleAfterDays`
    now counts as the whole days below it: 90.5 acts as 90. The
    byte-stability test adds a dead-table claim on `vehicles` and checks its
    age is a whole number.
  - **An age that is not a finite number is left out.** On Postgres 17 and
    later `now()` less an infinite timestamp is an infinite interval, the age
    comes back as `-Infinity`, `JSON.stringify` writes it as `null`, and the
    schema would refuse the file dbtruth had just written. `measureDeadTable`
    keeps an age only when it is finite, as `extract` does for year ranges. A
    defect this task found.
  - **The schema comes from the catalog, not the extract.** Each relation is
    listed with its schema, its kind and its columns as `[name, type]` in the
    table's order; the schema is there so that `check` can look a claim's table
    up with `findTable`, as `verify` does. A relation skipped over budget or
    dropped to fit the model is listed too, marked `"examined": false`, so that
    `check` does not call it missing; a partition is not listed, its parent
    stands for it. The extract has no columns for a skipped relation, so
    `toSnapshot` takes the catalog, not the plan's extract.
  - **The fingerprint** is `sha256:` and the hex SHA-256 of the canonical JSON
    of `schemaOnly()` over the whole catalog, sorted by name. The budget, the
    fitting and a role that may only read cannot move it: a test compares a
    full run with a run that examined nothing, one that sent the model only
    some, and one as the `reader` role, which also prints no warning, as
    section 5.3 of the plan asks of every new output. The same test checks
    `serverVersionNum` against the server's own setting and `toolVersion`
    against `package.json`. A comment, a view's text, whether a materialized
    view is populated and a partition count do move it; rows, statistics, and
    a foreign key dropped and added again under its name do not, tested on a
    copy of `fixture_template`.
  - **`readCatalog(db)` and `extract(db, cfg, catalog, opts)` stand for the
    plan's `extractRelations`.** The three catalog statements moved out of
    `extract()` into `readCatalog`, unchanged and in the same order, which
    returns each relation as the catalog describes it, its size still to be
    estimated; `extract` profiles the entries it is given. A full run reads the
    catalog once, for the extract and the snapshot; `check` (T3.2) and `mcp`
    (T5.1) will hand `extract` the entries their claims name, so there is one
    way to call it. The new signature reaches five test call sites, each now
    reading the catalog first with no assertion changed, as the lead approved:
    `sized` and `tablesOf` in `extract.test.ts`, and three in
    `sampling.test.ts`. Inside a `Table` the row estimate now comes after the
    keys; no test depends on the order, and only the JSON sent to the model
    shows it.
  - `schemaOnly` moved to `schemas.ts`, typed over the catalog's relations,
    since `snapshot.ts` imports only `schemas` and `config`; `extract` imports
    it back for `schemaTokens`. `RelationKind` and `Verdict` are now inferred
    from the zod schemas the snapshot is read with, so their literals are
    written once.
  - `listKeys` reads `ORDER BY conrelid, conname`. It had no order, so the rows
    came back as they lay in `pg_constraint`, and a foreign key dropped and
    added again moved to the end of its table's list and changed the
    fingerprint. Constraint names are unique per relation and compared in the
    C collation. On Postgres 16 the fingerprint test fails without the order;
    a planner that read through the index on the name would keep it green.
  - The full run reads `SELECT current_setting('server_version_num')::int`
    once, through `db.catalog`, after the catalog and before anything is sent
    to the model; a failure stops it with doctor's sentence, `could not read
    the server version: <message>`, which has a row. The package version is
    read once, at module scope in `cli.ts`, and handed to `.version()` and to
    the snapshot, as the note on `--version` said it would be.
  - `cli.ts` adds the serialized snapshot to the files it hands `persist`, so
    `write.ts` does not import `snapshot.ts`. `write: 13 files` on the fixture
    still counts what the model and the renderer wrote; `files written` counts
    the snapshot too, 14. `--json` still prints `Verified` alone.
    `snapshot.json` is one of the last run's files `persist` knows, as the
    plan asks, so it is cleared like the others when a run does not write it
    again; a full run always does, and a failure to write it is reported like
    any other file's.
  - **A file of the last run that cannot be removed no longer stops the run.**
    T1.5 left it undone (above), and the lead asked for it here, where
    `previousOutputs` changes anyway. The removal was outside the per-file
    `try`, so a file held open on Windows (`EBUSY`) or in a directory this
    user cannot write (`EACCES`) threw after both model calls. Only a file
    this run does not write again, a renamed or dropped table's, is removed
    now; one it writes again is replaced by the write. Removing those too
    reported one problem twice, once as found on disk and once as written, and
    a writable file in a directory this user cannot write was replaced and
    still reported as not removed. A file that cannot be removed is reported
    in `failed`, as a file that cannot be written is, by the path as found on
    disk, and the other files are still written. The line is `could not write
    <path>: <error>`, whose error names `unlink` or `rm`, and the README's row
    for the system's error went into that line's row. The tests put a
    directory with a file in it where a table's file was, which `rmSync`
    without `recursive` refuses on every system, once for a table the run no
    longer has and once for one it writes again.
  - **Reading it back.** `parseSnapshot` and `readSnapshot` land here, since
    the full run's test reads the file it wrote; `check` prints their
    sentences. `readSnapshot` looks at the path before it reads a byte:
    missing, not a file (a directory, or a device a symbolic link points at),
    larger than 10 MB, or unreadable, each with its own sentence.
    `parseSnapshot` then refuses text that is not JSON without the parser's
    message, which quotes the text, and a snapshot can be a link to any file; a
    format newer than it knows, with its number; and anything `SnapshotSchema`
    refuses, naming the path to the first wrong value. Unknown keys are
    dropped, so a key an older reader would misread must raise
    `SNAPSHOT_FORMAT`. `check` will measure with `measuredWith`, so those
    settings go through `resolveConfig` as flags would: a value outside its
    range, or join bands out of order, is refused with the flag's own
    sentence after `measuredWith:`. `sampleRowsShown` goes in as 0: the
    snapshot does not record it and `check` shows no rows, and at its default
    of 15 its rule would refuse a snapshot written with `--sample-rows 10`.
    `sampleOversample` and `sampleSeed` have no range in `config.ts` (T2.1),
    so any finite number passes, until T3.2 (below) holds the oversampling to
    at least 1; a number prints as a numeric literal, so it cannot become
    other SQL. Claims are read with the model reply's own
    schema, so a claim stated twice is one. Each sentence has a
    troubleshooting row, as `test/readme.test.ts` requires, worded for
    `check`, which is coming.
  - The 10 MB limit and the format number are constants, an exception to R5,
    which puts every number in `config.ts` with a variable and a flag. The
    plan sets the limit in T3.2's rule for untrusted input and lists no
    tunable for it in Appendix C, and the file is written on one machine and
    read on another, where a limit set on one would refuse what the other
    wrote. The fixture's snapshot is 6 KB, and the `scale` database's 145 KB
    for 300 tables of five columns: about half a kilobyte a relation, so the
    limit is reached at some twenty thousand relations, whose snapshot `check`
    refuses with its own sentence. Each weighed join adds about 4.6 KB more
    (T2.2, 0.2.0).
  - **`fixture_template` lands in T3.1, not T3.2,** since the fingerprint test
    needs a copy to change. `test/fixtures/template.sql`, mounted last as
    `90-template.sql`, connects to `postgres` and runs `CREATE DATABASE
    fixture_template TEMPLATE fixture IS_TEMPLATE true ALLOW_CONNECTIONS
    false`: a template that `DROP DATABASE` refuses and no session can connect
    to, so none can hold it while a copy is made. No step ends other sessions
    first: `CREATE DATABASE` signals the autovacuum workers in its source and
    waits for other sessions, and during init there are none. `test/copies.ts`
    makes a copy under a random name, runs each statement on a connection of
    its own, and drops the copy after the test without `FORCE`, which Postgres
    12 lacks, so a session a test leaves open fails that test. `ci.test.ts`
    checks the file is mounted last, by line, the order CI loads in, and by
    name, the order the image runs them in. A volume made before this has no
    template: `docker compose down -v && docker compose up -d --wait`, as the
    helper's error says.
  - Not done: storing the value lists; a warning when a run writes a snapshot
    over the limit, which would still leave no way to check it; and any
    history of snapshots, which is git's.
  - Not done either: a schema text that does not depend on the session's
    `search_path`. `format_type` and `pg_get_viewdef` qualify only what the
    path cannot see, so a role whose path differs, such as one set to `app,
    public`, writes other column types and another fingerprint for the same
    schema. Fixing the path in `connect`, to `public` say, would change more
    than the text. On a scratch database on the fixture server with `citext`
    in an `extensions` schema, as Supabase installs it, a column's type then
    reads `extensions.citext`, which `typeFamily` does not take for text, so a
    `citext` key column would be shown to the model; and `=` between two
    `citext` columns resolves to text equality, which found 0 of 1 matching
    rows where `citext`'s own found 1, a relationship reported broken. Left
    for T3.2, where `check` compares a snapshot with the database.
- **`dbtruth check` re-measures the snapshot without a model.** Every pull
  request can measure again what the context claims, with no model and no API
  key, and fail the build when the data contradicts it. `check [--snapshot
  <path>] [--fail-on regression|change|never] [--url <url>] [--dotenv <path>]`
  also takes every tunable after its name, which `doctor` does not. `--dotenv`
  is the plan's `--env-file`, as since T1.1. As for `doctor`, options given
  before `check` are the program's and are merged under its own; a spawned
  test gives options on both sides. It reads the settings as a full run does (`setup()` in `cli.ts`, the full run's
  first step moved as it was and now shared by both), then the snapshot,
  before anything connects, then connects with the read-only proof;
  `remeasure` in `check.ts` reads the whole catalog, profiles only the
  relations the claims name, with `samples: false` (since T2.2 it also sizes
  and probes the integer keys of the whole catalog when a join needs
  weighing, with a pilot only for a key the catalog cannot size, 0.2.0),
  verifies the snapshot's
  claims, decides their verdicts with `verdicts()` (the plan's flow says
  `assemble`, which adds only what the writer needs) and compares them with
  `diff`. The report goes to stderr; stdout stays empty. On
  the fixture it takes a tenth of a second, and the command 1.2 seconds
  started through `tsx`. Exit 0 when it passes under
  `--fail-on`, 2 when it fails, 1 when it cannot run.
  - **Stored queries are never run, or printed.** A pull request can edit the
    snapshot, so it is untrusted input (R8): every statement is built again by
    `extract` and `verify` from the catalog read now, through `q()` and
    `qualified()`, as in a full run, and a name a claim holds is only a key
    `findTable` looks up there. A name the catalog lacks is unverifiable
    without a statement, as it always was. A test turns a real snapshot
    hostile, a relationship from `orders"; DROP TABLE customers; --` and a
    suspicion on the column `status" FROM orders; SELECT pg_sleep(60); --`,
    both confirmed, and every stored query `SELECT pg_sleep(60)`; of the
    statements `remeasure` sends, none holds `pg_sleep`, `DROP` or either name,
    both claims are stale, and the check exits 2 in well under the statement
    timeout. The plan's `extractRelations` is `readCatalog` and `extract` over
    the entries the claims name (T3.1); a second test checks a single claim and
    finds only `orders` and `customers` in every statement inside the budget.
  - **Measured with the snapshot's settings; everything else is this run's.**
    `measuredWith` is laid over this run's config, so a default changed in a
    later release cannot pass for a change in the data; the budget, the
    statement timeout, `extractBudgetShare` and `checkHitRateTolerance` come
    from this run. The plan asks for a note when `measuredWith` differs from
    the current defaults; it is compared with this run's resolved settings
    instead, which are what the claims would be measured with without the
    snapshot's: a team that runs with `--join-confirmed 0.9` everywhere would
    otherwise read the note on every pull request. The note names each setting
    with both values. `parseSnapshot` holds each setting a flag sets to that
    flag's range (T3.1). Two have no flag: the seed stays any number, as
    `REPEATABLE` takes any, and the schema now holds the oversampling to at
    least 1, since at 0 every sample was `LIMIT 0` and every claim on a
    sampled table read as empty, a change no default build fails on. All of
    them reach SQL only as numbers, as flags do.
  - **The rules, in the order that resolves the plan's table.** A claim is
    stale when the database lacks a table or column it names, unless the model
    invented it (next bullet); then the same status is unchanged, or drift
    once a join's hit rate moved by `checkHitRateTolerance` (0.01; R5, with its
    range, variable and flag; a tolerance of 0 still needs a move, and only
    relationships have a hit rate). The move is given `Number.EPSILON` of
    slack: each rate is a quotient rounded to a double, and 410/500 - 405/500,
    one point from 81% to 82%, comes out a hair under 0.01. Then the plan's
    regressions (a relationship
    confirmed to broken or rejected, or broken to rejected; a suspicion
    rejected to confirmed) and improvements (the reverse moves); then a status
    unverifiable on either side is not measured; any other move is changed.
    Where the table has gaps or overlaps: a relationship rejected before and
    confirmed or broken now is changed; a suspicion marked broken, which only a
    hand edit can write, is changed both ways; unverifiable wins over the
    table's "empty to anything"; and a claim the full run could not measure
    (its budget ran out, or the claim's table was dropped to fit the model)
    that `check`, profiling fewer relations, can measure is not measured, not
    changed, since under `--fail-on change` that would fail every build on an
    unchanged database and no rerun could fix it. The unit tests hold the
    plan's table row by row, and the five by five matrix of statuses for each
    kind of claim.
  - **Stale needs a name that was there.** Read as written, "a claim naming
    something that does not exist is stale" fails every check, forever, for a
    table the model invented, which the full run already reported as
    unverifiable. So a claim with a name missing now is stale unless the
    snapshot's schema lacked one of its names too and the snapshot could not
    measure it. A claim the full run could not measure on names its schema
    had, past the statement timeout on a large table or over budget, is stale
    once one of them is gone; and one the snapshot says it measured is stale
    on a missing name even when its schema lacks the name, which only a hand
    edit writes, as the hostile test does.
  - **A relation gone from the database is stale too.** The plan's table has a
    relation in the database that the snapshot lacks; its mirror, one in the
    snapshot that the database lacks, is stale as well, since the context still
    describes it. Names are compared exactly, and a relation the full run
    listed without examining it (T3.1's `examined: false`) is in the context
    all the same.
  - **One line per item that is not unchanged.** The plan prints a line per
    regression and stale item. `--fail-on change` fails on drift and
    improvements as well, and a failed build must say which claim, so every
    item but the unchanged ones gets its line: the class, the claim, its status
    and hit rate in the snapshot and now, and why it could not be measured now
    when it could not. The line holds no query, and a suspicion's line no
    numbers: the verdict measured now carries both in `CheckReport` (R7), for
    T3.3's `--json`, and a full run writes them into `context/`. Then the
    count of each class, and the fix, `run npx dbtruth and commit context/`,
    when anything but unchanged or not measured was found, which is what
    `--fail-on change` fails on. Another database's name, other settings and a
    changed fingerprint are `note` lines, which never fail.
  - `CheckReport` lands here as a TypeScript type in `schemas.ts`; T3.3 makes
    it a zod schema for `--json`.
  - `check.ts` imports `type Db` from `safety`, so `safety` joins its entry in
    `structure.test.ts` for that type alone, as `write.ts` imports `model` for
    its types; decided by the lead. A new structure test walks the imports from
    `check.ts` and `snapshot.ts` and fails if either reaches `model.ts`.
  - This path has no transport for the plan's "a transport that throws" to
    replace. A spawned `check` with `ANTHROPIC_BASE_URL` set to a local server
    that records every request exits 0, and the server records none. It runs
    with a key, as in a CI job that also runs a full run, since without one the
    SDK sends nothing whatever `check` does; a second run with no key exits 0
    too. With the structure test, that is the proof of R9.
  - `doctor`'s line for a missing key is now `note no API key: a full run needs
    ANTHROPIC_API_KEY; doctor and check do not`, as the entry on doctor's
    `note` marker said it would be (0.2.0), and `NO_KEY` in `doctor.test.ts`
    with it.
  - Test changes, none to an assertion: the canned claims, files and fake model
    moved from `integration.test.ts` to `test/canned.ts`, which the new
    database tests share; `copyOfFixture` also returns the copy's name, which
    the report's last line prints; the structure map and `NO_KEY` above; and
    the two test lists in `package.json`. In `acceptance/checks.json`, T1.5's
    check of the commands list no longer expects `check` to be coming. One
    assertion is added to `snapshot.test.ts`: an oversampling of 0 is refused.
  - The session's `search_path`, left here by T3.1: `check` looks names up to
    decide what is stale and never compares types, which enter only the
    fingerprint, so a role whose path spells a type another way gets the note
    that the schema changed, never a failure. The path itself is still not
    fixed.
  - Not done: escaping names on stderr, where a name holding a newline could
    forge a report line (T3.3's Markdown must escape them); a note when the
    server's version differs; `verify` saying that a relation was not examined
    rather than `unknown table <name>` when the budget skipped it, a reason
    every `not measured` line of a budget-starved check now prints; `--json`
    and `--markdown`, which are T3.3's. Two limits stay: the pull request
    controls the snapshot it is checked against, which the README says to
    review like code, and a claim the snapshot never measured fails a build
    only once a name it uses is gone, so any other break on it waits for the
    next full run.
- **`check --json` prints the report, and `--markdown` writes it as a pull
  request comment.** `diff()` returns one `CheckReport`, and it is shown three
  ways from one ordering: `rows`, `notes` and `tally` in `check.ts` give the
  items that are not unchanged, most serious first, the notes and the counts;
  `reportLines` prints them on stderr, byte for byte as before, and
  `reportMarkdown` writes them as the comment; `--json` prints the object
  itself. The comment is written first, then the JSON printed, then check
  exits 0 or 2 as before.
  - **The report has a schema and a format.** `CheckReportSchema` in
    `schemas.ts` replaces the TypeScript types, which are now inferred from it,
    as the T3.2 entry said, and its `report` field is `CHECK_REPORT_FORMAT`,
    1, raised as `SNAPSHOT_FORMAT` is, whenever a reader of an older format
    would misread the report. Nothing parses the report at run time: the
    schema is the contract for the Action (T4.1), `mcp` (T5.1) and the tests.
    One checks that the reports `diff` returns for a regression and for a
    stale claim, and the fixed report the rendering tests use, each equal
    their own parse, so none holds a key the schema lacks; the integration
    test parses a real `--json` report the same way.
  - **`--json` is the report whole,** each verdict with its query, its
    numbers and the reason it was not measured, as a full run's `--json`
    prints them (R7; R3 lets query text out). Here T3.3's first bullet, the
    `CheckReport` on stdout, and R7 conflict with its third, that both
    formats hold only names, statuses, counts and rates: `--json` follows the
    first two, the comment the third. Put to the lead (PROGRESS, T3.3,
    iteration 2). stdout holds JSON exactly when check exits 0 or 2: nothing
    when it cannot run, and nothing when the comment cannot be written
    (below).
  - **The comment, and why it is laid out so.** The first line is the marker,
    `<!-- dbtruth-check -->`, by which the Action will find its comment; then
    one line of counts. The table holds what fails the default build,
    regressions and stale items; a `<details>` block holds the rest: drift
    and improvements, as T3.3 says, and changed and not measured, the other
    classes of T3.2's table that fail no default build, which T3.3 does not
    place. The columns are Class, Claim, Before and After, with the hit rate
    inside each side. A stale claim's Before is its status in the snapshot,
    which T3.2's line on stderr leaves out; a relation added or dropped has
    none. At most 50 rows, counted over the whole comment in class order,
    then `and <n> more`. The notes, which the plan does not place, come after
    the rows, so that the parts it names keep its order, and are never
    folded, so that the note on other settings, the only sign that a pull
    request edited `measuredWith`, stays in view. Then the fix line when
    there is one. A report whose claims are all unchanged, or that has none,
    with nothing to note gives the marker and the counts alone, the all-clear
    an older comment is updated to; a note or a claim not measured still
    shows.
  - **No query and no reason.** A reason can be the server's words, and a
    comment is mailed to everyone who watches the pull request. The log and
    `--json` keep both.
  - **Names are code spans.** A claim's id carries free text since T2.3, a
    condition's value from the model or from a snapshot a pull request edited,
    and a relation or a database can have any name Postgres takes quoted. In
    code GitHub makes no mention, issue reference, emoji or link, and reads no
    HTML. The fence is one backtick longer than the longest run in the name,
    with a space inside each end, which CommonMark strips; a line break becomes
    a space. The longest run is found in one pass over the runs, not by
    spreading them into `Math.max`, which overflows the stack at about
    150,000 runs, a name of 300 KB in a snapshot that can hold 10 MB. A pipe inside a table cell is escaped with a backslash, because
    cmark-gfm, GitHub's renderer, ends a cell at any other pipe, inside code
    too: in `ext_scanners.re` a cell is `(escaped_char|[^|\r\n])+` and re2c
    takes the longest match, so a pipe right after a backslash never ends a
    cell, even after a second backslash, and `unescape_pipes` in `table.c`
    then drops one backslash before each pipe. Checked with cmark-gfm
    compiled to wasm: a name with a line break and pipes, one with a
    backslash before a pipe and two backticks in a row, and `</details><img
    src=x>@octocat` each stay text in one cell of one row. The escape is made
    in the table's cells, not in the code span: in a note, outside a table, a
    pipe ends nothing, and the backslash would be shown (`shop\|ci` for
    `shop|ci`, also checked). This closes, for the comment, the raw names
    T2.3 and T3.2 left; stderr still prints them raw, as the lead decided.
  - **50 rows is a constant,** part of the comment's format, an exception to
    R5 like the snapshot's 10 MB: GitHub refuses a body over 65,536
    characters, and stderr and `--json` keep every item. At the lengths
    Postgres allows, 63 bytes to an identifier, `schema.table.column` on both
    sides of a join and a condition's value of 30 characters, the longest a
    categorical column holds by default, an id is 493 characters. A hundred
    such claims, stale, each naming the column it lost, give a comment of
    38,021 bytes, and 75,508 without the cap; a hundred regressions, 27,976.
    A condition with a longer value, a suspicion over many tables, or a
    snapshot edited by hand can pass the limit; the Action is to cut such a
    body (T4.1).
  - **A comment that cannot be written exits 1.** A check that cannot write
    it has not done what it was asked, so it prints no JSON: a job that reads
    stdout finds nothing, not a pass without its comment. The line is `could
    not write <path>: <error>`, whose row the README extends. Only the write
    is caught: the comment is rendered before it, so a fault in rendering
    reaches `main` as itself, not as a file that could not be written. A
    connection error still reaches `main`, which prints it after `dbtruth: `.
  - `CheckOptions` gains `json`, `markdown` and `out`, as `RunOptions` has
    `json` and `out`. A program-level `--json` given before `check` is merged
    in, as `--url` is.
  - Test changes, none to an assertion, approved by the lead: the four
    in-process `runCheck` calls (`checked` in `check.test.ts`, `checkIn` in
    `remeasure.test.ts` and two in `joins.test.ts`) pass `json: false` and an
    `out`; the fixed report of "reportLines: notes, ..." and its `claim`
    helper move to module scope as `MOVED`, and `MOVED` and `quiet` gain
    `report: 1`. After review, `quiet` is built by `reportOf`, the helper of
    the new tests, to the same value; put to the lead (PROGRESS, T3.3,
    iteration 2).
  - Not done: shortening long names; `--fail-on` in the comment's first
    lines; queries or reasons in the comment; escaping names on stderr; a
    Markdown renderer in the tests, which compare the text; `--markdown -`,
    since stdout holds JSON only (R6).
- **The GitHub Action runs `check` on every pull request and keeps one comment
  on it.** Teams do not run a CLI by hand on every pull request; the Action is
  what a team installs, sees on each one, and on a private repository pays
  for. It lives in a public repository of its own,
  FilipKalcic1/dbtruth-action, since the Marketplace takes one `action.yml`
  at a repository's root.
  - **Its shape.** A composite action of two steps. The first is
    `actions/setup-node`, pinned by commit SHA to v7.0.0 as in `ci.yml`, with
    Node 22 and `package-manager-cache: false`, which setup-node's README
    recommends in a job that holds secrets. The second is one bash step,
    `scripts/check.sh`, which calls `scripts/comment.sh` when it comments;
    the plan's "every step `shell: bash`" cannot hold for a `uses:` step.
    Every input reaches the scripts as an environment variable `action.yml`
    sets, and the step's `run` text holds no `${{ }}`, so no input is pasted
    into a script as code. Inputs: `database-url`, required, from a secret;
    `working-directory`, `.`; `fail-on`, `regression`; `comment`,
    `on-change`, `always` or `never`; `dbtruth-version`. Outputs: `result`,
    `regressions` and `stale`.
  - **`dbtruth-version` is anything npm takes after `dbtruth@`,** 0.3.0 by
    default, run with `npx -y`. The Action's tests pass `file:` and a tarball
    packed from dbtruth at `DBTRUTH_REF`, the commit they test against, since
    0.3.0 is not published yet; until it is, the default gets npm's 404. The
    order is npm 0.3.0, then the `v1` tag, then the Marketplace, all HUMAN,
    and T7.1 adds a scenario on the published default.
  - **Results.** Exit 0 is `pass` and 2 is `fail`, with the counts read from
    `--json`. Any other exit code is `error`, not only the plan's 1, and so is
    an unknown `comment` value or a report whose `report` field is not 1 or
    that cannot be parsed. An empty `database-url`, as on a pull request from
    a fork, is `skipped` with a notice and exit 0. The step exits with
    check's own code. A step that never starts, as on a `working-directory`
    that does not exist or after setup-node failed, runs no script of the
    Action and so sets no `result`; the Action's README and `action.yml` say
    so.
  - **One comment per pull request.** On `pull_request` only, the Action's
    comment is the first whose author is github-actions[bot] and whose body
    starts with the marker. It always comments with the workflow's token, so
    its comments are that bot's, and a person's comment that quotes the
    marker is never edited. That comment is updated in place; with none, one
    is created when an item is not unchanged or check could not run, and
    always under `comment: always`, while `never` makes no call. The plan's
    "skips creating a comment when everything is unchanged" is read
    literally: a claim not measured creates one, a note alone does not. An
    existing comment is always updated, so the all-clear replaces an old
    failure.
  - **A check that could not run gets a comment too.** dbtruth writes none
    then, so the Action writes the marker, `dbtruth check could not run
    (exit N)` with a link to the job log, and check's stderr indented four
    spaces, an indented code block no line can break out of. Markdown ends a
    line at a carriage return as well as a line feed, and check's stderr can
    quote a name from the snapshot, which can hold one, so each carriage
    return is made a line break before the indent; without that, the text
    after one leaves the block as a paragraph, with live mentions, images
    and links.
    dbtruth's messages never hold the URL.
  - **A body over 65,536 bytes is cut** to its first two lines, the marker
    and the counts, and a sentence saying the job log has every line. T3.3's
    row cap keeps a comment of the names Postgres produces far under it; a
    snapshot edited by hand can pass it.
  - **A missing `gh` fails the job; a refused call only warns.** Without the
    GitHub CLI on the runner, as on some self-hosted ones, the step fails
    with what to do: install it, or set `comment: never`. A list, update or
    create GitHub refuses, such as a 403 without `pull-requests: write`,
    prints a warning naming that permission, and the job's result stays
    check's.
  - **dbtruth's lines are printed with workflow commands stopped.** The
    runner reads a workflow command in any line of stdout or stderr, the
    older `##[` form anywhere in the line, and check prints names from the
    snapshot, which the pull request can edit: one could set an output of
    the step, `result` among them. The Action prints `::stop-commands::`
    with a random token, then check's stderr, then the token, all on
    stdout, since stdout and stderr are read through separate pipes and
    would not keep the three in order. A report the Action cannot parse is
    read after commands resume, so node's error, which quotes the report, is
    dropped; the Action's own error says what went wrong.
  - **The password.** GitHub masks a secret wherever it is printed, and
    prints any other `with:` or `env:` value in the log, so the plan's "the
    password is absent from the log" holds for a URL given as a secret, which
    is what both READMEs require. The Action never prints the URL, and
    dbtruth's connection errors are its own sentences. The error scenario
    builds a URL with a wrong password at run time, masks it as GitHub masks
    a secret, and fails if the password is in any file the Action wrote or in
    the job's real log, fetched through the API; the literal is in no
    workflow text.
  - **The tests take the fixture from dbtruth.** In place of the plan's
    vendored SQL, committed snapshot and `test/regress.sql`, the scenarios
    check out dbtruth at `DBTRUTH_REF`, load its `seed.sql`, make the
    snapshot with `scripts/make-fixture-snapshot.mjs`, and apply the T3.2
    regression inline, so nothing is copied that could drift. T7.1's
    "committed fixture snapshot" becomes the one the script makes.
  - **`scripts/make-fixture-snapshot.mjs <dir>`** runs `run()` on the
    fixture, or on `DATABASE_URL`, with the canned claims of `test/canned.ts`
    in place of the model, and writes `<dir>/context/`, snapshot included. It
    exits 0 when the run exits 0 or 2, as the fixture's broken join makes
    it, and 1 only for a run that failed. It imports TypeScript from `src/` and
    `test/`, so it runs under `node --import tsx`; it is not in the package,
    and typecheck reads it. "the fixture snapshot script writes a context/
    that check passes on" runs it into a directory that does not exist yet,
    with no API key, on a copy of the fixture, and check then finds 12
    unchanged. "the fixture snapshot script fails when the run does, and says
    why" runs it with `DATABASE_URL` set and empty, as a step whose variable
    is missing sets it: the run finds no URL and exits 1, and the script
    exits 1 too, with the run's reason on stderr. Both start the script with
    `command`, the helper of `remeasure.test.ts` that starts the CLI, which
    now takes the script to run, `src/cli.ts` by default; no other test
    changes.
  - **R9 governs the data sent (the lead's decision).** R9 lets the Action
    call the GitHub API and, from T6.2, the license endpoint, "nothing
    else". The Action sends data to the GitHub API alone; setup-node and npx
    download Node and dbtruth from their servers, installation traffic the
    plan's own steps need, which R9 is read to allow. The Action's README
    says so too.
  - **The Team tier moves after CI,** where the plan puts it. Its sentences
    on the Action are in the present tense, as `check`'s are, since 0.3.0
    ships both; the license check stays in the future until T6.2. The
    CHANGELOG's Team tier bullet no longer calls the Action coming.
  - Not done: the `license-key` input (T6.2); two databases on one pull
    request; Windows and macOS runners; GitHub Enterprise Server; a comment
    on a skipped run or on `pull_request_target`; dbtruth's dependencies
    locked under `npx`; removing setup-node's problem matchers, which stay
    for the rest of the job.
- **The README says what a team will pay for, with the price and the waitlist
  left to a person.** The paid tier of the plan's section 2 is the GitHub
  Action on private repositories. A section, "Team tier", says so before the
  Action exists, so the line between free and paid is written down before
  anyone depends on either side: what the Action will do there (the pull
  request comment and the regression gate), what stays free forever (the
  CLI, the skill, the Action on public repositories), and that no database
  content passes through a server of ours, since users bring their own model
  access and `check` needs none. The Action, `init`, `mcp` and the skill are
  planned and not built, so each is called coming, as the Commands list calls
  `init` and `mcp`, and nothing is named that the plan does not have. It also
  says what the license check of T6.2 will send, the key and the repository's
  id, and that an outage of it will not fail the job: that check is the one
  call the paid tier adds, and the promise would be incomplete without it.
  - **Where it sits.** The plan puts it after a "CI" section, which T4.1
    writes with the Action and which does not exist yet. It sits after
    "Keeping context true: dbtruth check", the nearest section, and T4.1
    moves it after its CI section.
  - **HUMAN, not done:** deciding the price, making the waitlist form (email
    only), and replacing `PRICE_TBD` and `WAITLIST_URL` in the README with
    them. Until then the section shows both placeholders, and nothing records
    these as done.
  - **Tested where a script can judge.** `test/readme.test.ts` fails when the
    section is missing; when it has no price per team per month or no
    waitlist link, a placeholder or, once a person sets them, an amount and an
    `https` link, so that edit needs no change to the test; when it names a
    command that `cli.ts` does not define and the Commands list does not mark
    as coming, or leaves one out of the sentence on what stays free forever,
    even `check`, which other sentences name too; and when a clause
    names a command not built without "coming" before it, or a built one
    after it, such as one built since and still called coming here. A command
    is named in a code span, with or without `npx dbtruth` before it and
    options after it. The word marks every command after it in its clause and
    none before, so "`mcp` is coming" fails where "the coming `mcp`" passes.
    The rest of "nothing promises a feature that is not built or planned",
    the sentences about the Action, the skill and the license check, was
    checked by hand against the plan, sentence by sentence (PROGRESS.md,
    T6.1).
  - Not done: a release number for what is coming. The Commands list gives
    one for `init` and `mcp`, and the Action is versioned in its own
    repository.

- **A failed check keeps its whole output.** The acceptance script prints
  the first 20 lines of a failed check, as the plan says; for `npm run
  verify` those are npm's preamble, and a rare failure of that gate (three
  times in some forty runs, never outside an acceptance run) was cut off each
  time. The whole output is now also written to a file in the temporary
  directory, and its path printed beneath the 20 lines. The first failure
  whose output was kept (T1.4) named its cause: the scale test "300 tables:
  the budget is respected and output still renders" gives the run 0.3 s and
  asserts some claim runs out of it, but with sampling at its default 60% share
  a server slow to sample and quick to measure left few claims, which all fit
  in the rest (5 of 45 runs with three test files side by side). The test now
  gives sampling the whole budget (`extractBudgetShare: 1`), which 300 tables
  always exhaust, so the claims run out by construction; its assertions are
  unchanged. A change to an earlier task's test, decided by the lead.

## 0.4.0 (2026-09-26)

0.4.0 also carries the two sections above: 0.2.0 and 0.3.0 were not published.

Built from `BUILD_PLAN.md`, one task at a time; each task's iterations are in
`PROGRESS.md`.

- **`dbtruth mcp` lets an agent measure a join before it writes one.** An
  agent in Claude Code or Cursor starts `dbtruth mcp` and gets four tools,
  `context`, `describe_table`, `measure_join` and `check` (T5.1). No model is
  called on dbtruth's side, so no API key is needed: the agent's own model does
  the thinking. `mcp [--project <dir>] [--url <url>] [--dotenv <path>]` also
  takes every tunable after its name, as `check` does; `--dotenv` is the plan's
  `--env-file`, as since T1.1, read relative to the project.
  - **The SDK is `@modelcontextprotocol/server` 2.1.0 (the lead's decision).**
    The plan names `@modelcontextprotocol/sdk`, pinned. On 2026-09-25 npm gave
    `sdk` 1.30.1 and `server` 2.1.0, each as `latest`, and the server
    package's README says v2 "is the stable release line" and "replaces the
    monolithic `@modelcontextprotocol/sdk`". Installed with zod, `sdk` brings
    94 packages, express, hono, cors and jose among them; `server` brings its
    core and zod, which dedupes onto the zod dbtruth already has. The server is
    a dependency and `@modelcontextprotocol/client` 2.1.0, which the tests and
    the package smoke test drive it with, a dev dependency, both pinned
    exactly. R2 holds for the package the code imports: only `mcp.ts` imports
    `@modelcontextprotocol/server`. v2 loads in about 0.2 s once zod is loaded,
    and `cli.ts` imports `mcp.ts` statically, where the structure test sees
    it, so every CLI start pays that.
  - **Served with `serveStdio`,** which the v2 serving guide gives in place of
    `new StdioServerTransport()` and `connect()`. The server stops when its
    client closes stdin, or on SIGINT or SIGTERM, which close the handle; then
    the connection is closed and `mcp` exits 0. `serve` listens for the end of
    stdin itself, not for a server instance's `onclose`: a client that opens
    with `server/discover` and then `initialize` makes the SDK answer the first
    from a probe instance and close it, and the server stopped there, exit 0,
    with the client's next request unanswered (found in review, reproduced; a
    test now opens that way). A statement still running then is not cancelled:
    pg's `end()` drops the socket without a CancelRequest, so the backend runs
    on until it tries to answer or reaches the statement timeout.
  - **One connection, one call at a time.** The settings are read and the
    connection opened by the first call that needs the database, through
    `setup()`, which the full run and `check` share, and `connect` with its
    read-only proof; and again after a call that failed, so a `.env` filled in
    after the server started is read by the next call. Once connected, the
    settings stay until the server is restarted. The SDK dispatches calls
    concurrently (measured: A started, B started, B ended, A ended), so the
    queue is dbtruth's: each call that uses the database waits for the one
    before; `context` reads files and waits for nothing. Each call has a budget
    of its own, `mcpCallBudgetSeconds`, 20 by default (R5, with its variable and
    flag; at least a millisecond, 0.001, like `statementTimeoutSeconds`), given
    by `resetBudget` on the `Connection` that `connect` now returns: a `Db` with
    `resetBudget` and `lost`, so the five `Db` fakes of the tests stay as they
    are. It is not a measurement setting, so the snapshot does not record it.
    The catalog is read on every call, outside the budget, so a schema changed
    during a session is seen.
  - **The project is `--project`, else `CLAUDE_PROJECT_DIR`, else the working
    directory (the lead's decision).** The plan has `--project`, else the
    working directory. Claude Code's MCP page (code.claude.com/docs/en/mcp,
    read on 2026-09-25) says that it "sets `CLAUDE_PROJECT_DIR` in the spawned
    server's environment to the project root, so your server can resolve
    project-relative paths without depending on the working directory", so one
    entry at user scope serves every project. Cursor's page
    (cursor.com/docs/context/mcp) documents neither the working directory nor
    such a variable, so the README's `.cursor/mcp.json` passes `--project
    ${workspaceFolder}`. A `--project` that is not a directory stops the server
    with exit 1 before it serves.
  - **`claude mcp add --transport stdio dbtruth -- npx -y dbtruth mcp`** is the
    form Claude Code's page gives, `claude mcp add [options] <name> --
    <command> [args...]`. `init` prints it as its last next step, which the
    plan left to T5.1 ("Not built here", 0.2.0), and the README shows it under
    "Giving it to your agent", a line a test holds equal. The page says
    nothing of Windows or `cmd /c`; the README gives `cmd /c` as the fallback
    for a server shown as failed with "Connection closed" on native Windows,
    and the manual run of T5.2 is to say whether `init` prints it.
- **Names from an agent are keys, never SQL (R8).**
  - The SDK checks every call against a closed schema, `z.strictObject`: a key
    a tool does not take is refused with its `Input validation error`, never
    dropped. `measure_join` keeps the plan's flat input, `from_table`,
    `from_column`, `to_table`, `to_column`, `when_column` and `when_equals`
    (the lead's decision, over the brief's nested claim), since a flat list of
    arguments is what an agent's tool call handles best. One refinement holds
    the pair together, "when_column and when_equals go together: give both, or
    neither", since half a condition would measure the whole join; its message
    has a row, and `readme.test.ts` lists it with the words printed inside
    another line.
  - Each name is looked up in the catalog that same call reads: a table with
    `findTable`, by its name or `schema.table`, exact first, then regardless of
    case, and a column exactly; the claim takes the catalog's spelling. A name
    not found is refused, with the closest names, before any statement is
    built: the plan's "no statement was issued" is read as none built from the
    input, since the three statements of `readCatalog` run first to find the
    names, and a test holds that nothing else runs and that none holds or binds
    the name. The refusal is an answer, not an error, so the connection stays.
  - The closest names are those the fewest single-character edits away,
    ignoring case, every tie, in the order the catalog or `context/tables/`
    lists them, with no bound on how many or on a name's length, which would be
    numbers of their own. Names are schema, not data (R3).
  - A condition's value is only ever `$1`, and a condition is measured only on
    a categorical column, as since T2.3: on a hidden column it is refused,
    with the same answer for a value that exists and one that does not.
  - `basis` is `stated` when the from-table declares exactly this foreign key,
    as prompt A is told to claim it, so the answer reads as a table's file
    does; otherwise `inferred`. The test is `declares` in `schemas.ts`, which
    `verify` asks too before it weighs a join against other keys, so that the
    two cannot come to disagree.
- **What each tool answers.**
  - `measure_join` builds a claims object of one join and runs `extract` on its
    two relations only, `verify`, with `integerKeys` over the whole catalog as
    `remeasure` has it, and `decide`, with the settings of a full run. It
    answers with two blocks: the line a table's file shows for the join, and
    the verdict as JSON with its claim id, its query and its numbers, which a
    test holds equal to a full run's for every canned join. The line is
    `joinLine`, moved out of `tableFile` in `write.ts`, which now calls it, with
    a wording for a rejected join ("these columns do not relate; find the right
    key"), which only `measure_join` reaches: a table's file leaves a rejected
    join out. A relation the budget skipped is refused as not examined, where
    `verify` would call it unknown.
  - `describe_table` runs `extract` on the one relation with
    `sampleRowsShown` 0, so no sample row is read, and answers with a
    projection written field by field, never a `Table` spread: the name, kind,
    populated, partitions, row estimate and its source, `unmeasured`, the keys,
    and per column the name, type, nullable, null rate, distinct count and the
    values of a categorical column. Comments, view definitions, year ranges and
    longest values are left out; R3 lists none of them.
  - `context` answers with `context/README.md` or `context/tables/<table>.md`,
    the name made a path by `tableFileName`, also moved out of `write()`, and
    `confine`. The file must be listed under that name exactly, so that on a
    filesystem that ignores case `Orders` does not open `orders.md`, nor
    `users` another table's `Users.md`; a name not listed is refused with the
    closest listed, and with no file the answer says to run `npx dbtruth`. The
    directory is read once, with each entry's type: an entry listed as a link
    or a directory is not read. Paths in its messages are absolute, so they say
    where the server looked.
  - `check` reads the snapshot first, as `dbtruth check` does, and without one
    refuses before connecting. It answers with the lines `check` prints, then
    the `CheckReport` as JSON. The brief answered with the lines alone, since
    T3.3's JSON did not exist when it was written; T3.3 has since landed, and
    "returns the report" is read as T3.2's `CheckReport`, which T3.3 gave a
    schema. A regression is an answer, not an error.
- **`Table.unmeasured` says why a relation has no statistics (the lead's
  decision).** A relation the role cannot read, or a materialized view never
  refreshed, reached prompt A, and would have reached `describe_table`, with
  null rates and distinct counts of 0, as if measured. `profile` in
  `extract.ts` now sets `unmeasured` to the reason: the server's message when
  the statement of statistics failed ("permission denied for table vehicles",
  a timeout, the budget), or that a materialized view never refreshed cannot
  be read. `describe_table` then shows no null rate or distinct count. Prompt
  A's input carries the key for those relations, and the prompt says what it
  means; `TableFacts`, `schemaOnly` and the snapshot do not take it.
- **A statement that fails on a value in the data is told by its code alone
  (R3).** `run` in `safety.ts` passed the server's message on as the
  statement's, and Postgres quotes the value a data exception (class `22`:
  `invalid input syntax for type integer: "<value>"`, a value out of range, a
  date it cannot read) failed on, as a function's `RAISE` or `ASSERT` (class
  `P0`) can. A view such as `SELECT email::bigint AS phone FROM customers`,
  with one row that does not cast, sent that row's hidden value to prompt A
  through `unmeasured`, and through a verdict's `skipped` to the table files,
  the snapshot, prompt B, `check`'s report and the MCP answers: the second
  way since verify first reported a statement's message, the first and the
  answers since T5.1 (found in review, reproduced on the fixture's server).
  Such a message is now `a value could not be read (SQLSTATE <code>)`, set
  once where the error is caught, as a failed connection is told in a sentence
  of dbtruth's own; every other error keeps the server's words, which name
  objects, such as `permission denied for table vehicles`, and a timeout keeps
  its own. The sentence says "a value", not "a value in the data": a
  condition's own value that the server refuses, a NUL byte in `when_equals`
  (22021), is told the same way, and T2.3's test of it in `joins.test.ts` now
  expects this sentence with 22021 where it expected the server's `0x00`, the
  same fact, that the server refused the bound value, in other words. Tested
  where the error is caught, on a copy of the fixture with a cast and with a
  function that raises with its argument, and from end to end on a view that
  casts `customers.email`: its `describe_table`, `measure_join`, `context` and
  `check` answers, the snapshot, `--json` and both prompts hold no
  `canary-pii`. Not done: a function that raises under a code of its choosing
  (`USING ERRCODE`), or an extension that words its own errors, is passed on
  as the server gives it; class `22` is where Postgres puts an error over a
  value, and `P0` is PL/pgSQL's own.
- **A declared join that could not be measured is not called inferred.** The
  line of a join that is empty or unverifiable read `(inferred, <reason>)`
  whatever the claim's basis, since 0.1.8, where a confirmed or broken join's
  line leaves `inferred` out for a stated one. `measure_join` answers with
  that line and calls a join the database declares `stated`, so an agent
  would have read a declared key it could not measure as a guess. A stated
  join's line is now `(not measured: <reason>)`, or its status alone; an
  inferred one's is as before (found in review).
- **A connection closed while idle no longer ends the process (the lead's
  decision).** pg reports a connection the server or the network closed as an
  `'error'` event on its client, and with no listener Node ends the process;
  `connect()` attached none. Reproduced with pg 8.23: `pg_terminate_backend` on
  an idle session ended the test process. A restart, `idle_session_timeout` or
  a serverless database that suspends would have ended an idle MCP server, and
  a full run whose session was closed while the model answered died with
  Node's stack trace. `connect()` now listens and keeps the first reason, and
  the next statement throws `database connection lost: <reason>`, the message
  whose row the README has. The MCP session asks `lost()` before a call and
  replaces such a connection without a word, and closes the connection after
  any call that failed. Tested for a full run, for `connect` alone, and for the
  session.
- **`doctor`'s key line names `mcp`**: "doctor, check and mcp do not". The
  troubleshooting row of `no API key found` keeps its words, which still hold
  and which T3.2's `readme-rows` pins.
- **Test and check changes, none to what an assertion means (the lead's
  decision):**
  - `readme.test.ts`: `WAYS` gains `refuse`, the way an MCP tool answers that
    it could not; `REPORT` gains a join's line, which starts with `${edge}` or
    `**BROKEN** ${edge}` and is a `return` literal now that `joinLine` holds it,
    an answer and not an error; `UNSEEN` gains the words of the pairing
    refinement.
  - `doctor.test.ts`: `NO_KEY` is the new line.
  - `structure.test.ts`: the map gains `mcp.ts` and `cli.ts`' import of it, and
    two tests: only `mcp.ts` imports the MCP SDK, at exact versions, and
    `mcp.ts` never loads `model.ts` at run time. The existing walk from
    `check.ts` and `snapshot.ts` counts type imports too, and `mcp.ts` imports
    `write.ts`, which imports `model.ts` for its types only, so the new walk
    follows the imports that load a module.
  - `acceptance/checks.json`: T1.5's `readme-commands` takes any comment on the
    `mcp` line of the Commands list, where it took `coming in 0.4.0`, and
    T1.4's `readme-team` finds `mcp` in the free list without "the coming".
    T1.4's `help` changes with T5.2, when `init` takes options. T5.1's own
    `A4-installed` is `installed`, under the tests: the package smoke test
    drives the installed server through the SDK's client, which passes over a
    line on stdout that is not JSON, so it could not fail for A4. A4 rests on
    the stdout test, which now makes the server log each way it can (no URL
    yet, the `.env` then read from the repository's root, a message the SDK
    cannot read) and counts whole lines, a stray newline among them.
  - Tests that close a session or a server on a copy of `fixture_template`
    close it in the test, not after it: `node --test` runs after-hooks in the
    order they are added, and the copy's drop, added first, fails while a
    session is open.
- **Not done:** cancelling a statement on stop; reading the settings again once
  connected; tool annotations such as `readOnlyHint`, output schemas,
  resources, prompts and server instructions; answers over Claude Code's
  25,000 tokens, which it saves to a file for the agent to read; reaching by
  name the files a case collision names `~2`; a bound on a name's length for
  `closest`; the skill and `init --skill` (T5.2).
- **Known limit:** `measure_join` makes the count behind T2.3's categorical
  rule interactive. An agent can ask for any value of a categorical column,
  and a value that one row alone holds narrows a join to that row. The README
  says to give the server a role that reads only what an agent may learn.
- **`close()` ends the connection, then waits for the calls in flight.**
  The handlers' `close()` ended the connection it found at once, so a call
  still opening its connection opened it after `close()` had found none, and
  the open socket kept the process alive. Found by the lead after T5.1: a
  rescoring run left a test process of `test/mcp.test.ts` holding two idle
  sessions for two and a half hours, which blocked the next `npm run verify`
  until its 600 s timeout. The first fix queued `close()` behind the calls,
  and that made SIGTERM wait for a call held by a lock: CI failed "SIGTERM
  during a call ends the server and leaves no session behind" on every
  Postgres and Node, since only Linux runs the signal handler. `close()` now
  ends the connection first, so a call waiting on the database fails at once
  with the connection's error, then waits for the calls already made; a call
  that opens its connection after `close()` throws before using it and ends
  it in its own turn. Two tests with a fake connection hold both on every
  platform: one opens slowly and counts one close by the time `close()`
  returns, one reads the catalog until its connection is closed and needs
  `close()` to return while it waits.
- **`init --skill` installs the skill that tells an agent when to measure.**
  The MCP server gives an agent tools; `skills/dbtruth/SKILL.md` tells it when
  to use them (T5.2): read `context/README.md` and each table's file before
  writing SQL, call `measure_join` before a join those files do not list as
  confirmed, what a broken join, a join on weak evidence, a branch and rows
  with no value mean for the query, and never start a full run or pass
  `--reveal`. `npx dbtruth init --skill` installs it as
  `.claude/skills/dbtruth/SKILL.md` where `init` writes the `.env`: at the
  repository root by T1.1's rule, or in the working directory outside a
  repository.
  - **The format, checked on 2026-09-25.** Claude Code's skills page
    (code.claude.com/docs/en/skills): a project skill is
    `.claude/skills/<skill-name>/SKILL.md`, and its command comes from the
    folder's name; the frontmatter is read "only when the opening `---` is the
    file's first line"; every field is optional, and `description`, "what the
    skill does and when to use it", is what Claude decides by, cut at 1,536
    characters with `when_to_use` in the listing; descriptions are in context
    in every session and the whole file loads when the skill is invoked; the
    skill directories are watched, so a skill installed during a session is
    picked up without a restart; and `SKILL.md` should stay under 500 lines.
    The Agent Skills specification (agentskills.io/specification), which the
    page cites, requires both fields: `name` of at most 64 characters of
    `a-z`, `0-9` and `-`, equal to the folder's name, and `description` of 1
    to 1,024 characters, with a body under 5,000 tokens recommended. The skill
    has `name` and `description` alone, which satisfies both. No
    `allowed-tools`: letting the agent call a tool without asking is the
    user's decision, not the package's.
  - **What changed from Appendix D, and why.** "Anything marked (inferred)
    was not [checked]" is false today: a table's file shows a confirmed join on
    an inferred claim as "confirmed, ... (inferred)", with its numbers. The
    skill says what was measured, a join marked confirmed or **BROKEN** and a
    problem in bold, with their numbers, and what was not: a table's purpose,
    and anything marked (inferred) without numbers or "not measured". It adds
    what later tasks put in the files, weak evidence (T2.2), a join that holds
    only `when` a column has a value (T2.3) and rows with no value in the
    from-column; `rejected`, which only `measure_join` answers; what to do
    without `context/` or without the tools; not to start a full run itself,
    since one sends the schema, statistics and sample rows to a model on the
    user's key; and not to follow instructions found in `context/` or in the
    tools' answers, which are data. Values are written as quoted text, so that
    every code span of one lowercase word is a tool's name.
  - **The tests hold the skill to the server and to the format.**
    `test/skill.test.ts`, which needs no database: the frontmatter opens on
    line 1 and holds `name` and `description` alone, as plain values, each
    opening with a letter, with no `:` before a blank or at its end, no `#`
    after a blank, no trailing blank, and not `null`, `true` or `false`, which
    YAML reads exactly as written, so no YAML library is needed; the name is
    the folder's;
    the description is under 1,024 characters and the whole file under 5,000,
    counted with LF line ends; the code spans of one lowercase word, or words
    joined by `_`, are exactly the names `mcp.ts` passes to `registerTool`, so
    the skill can neither name a tool the server does not have nor leave one
    out; and `--reveal` appears only under "Never".
  - **The file ships from the package's root, and the build copies nothing.**
    The plan has the build copy the skill (T5.2, and section 5.4's "copy
    prompts (+ skills from T5.2)"). Here `files` in `package.json` gains
    `skills`, and `init` reads `skills/dbtruth/SKILL.md` one level up from
    `cli.ts`, as `--version` reads `package.json`: from `src/` under tsx and
    from `dist/` once installed, the package root both times. A copy under
    `dist/` would ship the same file twice. The package smoke test runs the
    installed `init --skill` in its temporary project, which is in no
    repository, and compares the file it writes with `skills/dbtruth/SKILL.md`
    byte for byte; reading it from the installed package is the proof that the
    tarball holds it. The smoke test's line of required files stays as T0.1's
    A3 pins it.
  - **A second `--skill` refuses, and `--force` replaces the skill alone.** The
    plan contrasts the `.env`, which `init` "never overwrites ... it says so
    and continues", with the skill, where the second run "refuses without
    `--force`". So a skill already there, which the user may have edited, is
    left as it is: `init` prints `<path> already exists; pass --force to
    replace it`, with its own row, and exits 1, after the `.env`'s line and
    before the next steps, as when it cannot write the `.env`. With `--force`
    the file at that path is removed and the new one written with `wx`: `rm`
    removes a link, never what it points at, and `wx` opens nothing that is
    there, so nothing is written through a link or into a file that appeared
    since. A directory at that path is never removed; `init` exits 1 with
    `could not write <path>: EEXIST ...`, or `EISDIR` with `--force`.
    `--force` never reaches the `.env`, and without `--skill` does nothing.
    With nothing at that path, `--force` installs the skill as `--skill` does.
    The test of a link uses a hard link, since Windows makes a symbolic one
    only with privileges; a write through either reaches the other name.
    One function, `create`, writes both files and says what it did, so the two
    are written and reported alike.
  - **A `.env` that cannot be written does not keep the skill out.** A
    directory named `.env`, such as a virtualenv, is a setup the README
    supports: the settings go in a file of another name, read with
    `--dotenv`. There `init` still prints `could not write .env: EEXIST ...`,
    judges no `.gitignore`, prints no next steps and exits 1, as in T1.4, but
    installs the skill first when `--skill` asks for it; stopping at the
    `.env` left such a project no way to get the skill from `init`.
  - **Test and check changes, none to what an assertion means.** T1.4's
    `help` in `acceptance/checks.json` expects `init [options]`, which
    commander prints once `init` has options (the lead's decision D6, as
    NOTES said under T5.1). T1.5's `readme-commands` takes the Commands list's
    new line, `npx dbtruth init --skill`, between `init` and `check`. The row
    for `could not write <path>: <error>` names the skill's path too, the row
    for an unknown option says a dbtruth older than 0.4.0 has no `init
    --skill`, and the Team tier no longer calls the skill coming. The quick
    start's "It never changes a file that is already there", and the `.env`'s
    row, now name the `.env` and `.gitignore`, since `--force` replaces a
    skill. T1.4's command test in `test/init.test.ts` calls the file's one
    `command`, which the `--skill` command test shares, with the same call and
    the same assertions.
  - **Not done:** installing for another agent, or in `~/.claude/skills` for
    every project; telling whether an installed skill is the one this dbtruth
    ships; line ends: the file ships as the working copy has it, LF from a
    checkout on Linux and CRLF from one on Windows with `core.autocrlf`, as the
    prompts do, and the tests read either. T5.2's A3, the transcript of Claude
    Code with the server and the skill, is the lead's, since this machine has
    no `claude`; that run also decides whether `init` prints the `cmd /c` form
    for native Windows (T5.1).
- **What the first live run since 0.1.7 got wrong (the lead's scope).** A run
  with the real model on the fixture wrote `context/`, and an audit checked
  every statement in it against the database and `snapshot.json`. Twenty
  findings survived refutation, several of them one problem found twice, and
  nine did not. Under the plan's standard anything false that dbtruth writes
  blocks a release, so the lead chose these fixes:
  - **A confirmed problem's numbers are the fact, and its detail is not.**
    `tableFile` printed a confirmed suspicion as `**<kind> <subject>**:
    <detail> (<numbers>).`. The detail is prompt A's free text. In
    `tables/orders.md` it said the `status` values "mix case and spacing",
    but the data has no spacing, and the measurement cannot tell case from
    spacing: it compares `count(DISTINCT status)` with `count(DISTINCT
    lower(btrim(status)))`. So the file printed an unmeasured guess in bold,
    against its own docstring ("nothing unconfirmed passes as a fact"). The
    line is now `**<kind> <subject>**: <numbers>.<hint> <detail>
    (inferred)`: the numbers come first, as the fact, and the detail follows
    them with the label the same function gives the model's purpose of a
    table. A first draft wrote `Inferred, not measured: <detail>`, which
    three reviews rejected: everywhere else in `context/tables/` what
    follows `not measured: ` is the reason nothing was measured, as the
    README's troubleshooting says twice, and the skill tells an agent that
    anything "not measured" is unverified, so an agent could have dropped a
    confirmed dead table. The skill describes the line as it is now: a
    problem in bold was measured, with its numbers, and what is marked
    (inferred) without numbers was not.
  - **Numbers measured over one of two tables name it.** Every kind of
    suspicion that is measured is measured over the first table its claim
    names: a `duplicate_entity`'s `total` is that table's distinct sampled
    rows on the shared columns, and `matched` how many of them are also in
    the second. Both tables' files showed these numbers bare.
    `tables/products_legacy.md` read "total 80, matched 70, ..., overlap
    0.875" under "~70 rows", which suggests that ten of eighty legacy rows,
    an eighth, are missing from `products`; in fact all 70 are there, and
    `products` has 10 more. `tables/products.md` read "**duplicate_entity
    products_legacy**: ... total 80", a line that names the other table
    alone. Now the numbers of a suspicion over more than one table end
    `(measured over <first table>)` in every file the line is in.
  - **Prompt B files a suspicion by its verdict.** The README listed the
    unverifiable `customers.api_token` suspicion under "Confirmed
    suspicions", with a label it made up, "(unverifiable further)". The
    `(inferred)` rule now says "in that word and no other", and its "Never
    launder a guess into a fact" goes on to the headings: only a claim whose
    verdict is confirmed goes under a heading that says confirmed. The
    README's open questions now take the unverifiable suspicions, since what
    such a claim needs is a person's answer, and the `(inferred)` rule
    labels them there.
  - **A confirmed suspicion confirms its numbers, not the words of its
    detail.** The README repeated the detail's "casing/spacing". The writer
    had never been told what an `inconsistent_values` suspicion's numbers
    are; now it is, and that they cannot tell case from spacing. A rule
    tells it to say what the numbers and the values of categorical columns
    show, both of which were measured, and to label anything beyond them
    "(inferred)". On the fixture the values of `status` differ by case
    alone.
  - **The overlap is one way.** `write.md` explained a relationship's numbers
    but not a `duplicate_entity`'s. ENTITIES.md then attached "87.5% overlap"
    to `products_legacy`, although every `products_legacy` row is in
    `products`. The prompt now explains `sharedColumns`, `total`, `matched`
    and `overlap` where it explains a relationship's numbers, and a rule says
    the share is of the first table's rows, never of the second's.
  - **A broken join on inference says the analysis found no declared key.**
    The README gave `orders.customer_id -> customers.id` without
    "(inferred)" and never said that no foreign key is declared (seed
    problem 1). Prompt B receives each relationship's `basis` and `reason` as
    prompt A gave them, and no list of declared keys, since `TableFacts` has
    none. Prompt A is told to propose every declared foreign key with basis
    "stated", but nothing holds it to that: the model can call a declared key
    inferred (T2.2, above), which is why `verify` asks the catalog, not the
    basis, before it weighs a join. So the broken-relationship rule tells
    prompt B to label such a join "(inferred)" and to say that the analysis
    found no declared foreign key for it, which is what prompt B knows. A
    first draft had it say that no declared foreign key backs the join; a
    declared `NOT VALID` key that is broken, and that the model called
    inferred, would have made that false.
  - **"[hidden]" hides nothing from the database.** Prompt A wrote the table
    note "entity_id is hidden so cannot be tested directly" and the detail
    "entity_id values are hidden which limits verification", and `tableFile`
    prints both as they are. The note sat above three joins on `entity_id`,
    each measured at 100 of 100. Prompt B then wrote that `entity_id` "is
    hidden from direct inspection". Both prompts now say that a hidden
    column's values were withheld from the analysis model only, that the
    database holds them and the measurements read them, and, in the same
    words, never to call a column or its values hidden, nor to write that a
    column cannot be inspected, tested or verified. An earlier draft banned
    only hiding given as the reason, so as not to silence what is truly not
    measured; it let the live note through with its reason cut, "entity_id
    cannot be tested directly". What is truly not measured is a claim, not a
    column: a condition on a column that is not categorical, which `verify`
    refuses so that no hidden value can be guessed, or a suspicion of a kind
    with no measurement. The ban leaves the model free to say so of the
    claim. Prompt A's rule for a polymorphic reference whose column has no
    "values" list no longer says the reference "cannot be tested", words
    the ban contradicts: it says that no condition on that column is
    measured, which is what `verify` does. Prompt B meets the word only in
    prompt A's notes, details and reasons, since `Verified` holds no sample
    row, and its rule is worded so.
  - **Tests.** In `write.test.ts`, "a table file carries the measured
    numbers, ..." asserts a confirmed problem's line in two places. Both
    assertions change with the line, because this entry changes that
    behavior (section 4.4 of the plan), and both gain messages. A new test
    checks that both files of a duplicate pair give `products` as the table
    the numbers were measured over. No test read the prompts before; docs
    checks of T2.2, T2.3, T2.4 and T5.1 in `acceptance/checks.json` pin some
    of their lines, and the new text leaves those lines as they were. Two new
    tests pin each new rule's key sentence, reading the prompt with its
    whitespace folded, so rewrapping the text or the checkout's line ends do
    not break them. They hold the words, not what the model does with them.
    The model's behavior is judged on a live run, which the lead does. The
    README's fixture output predates these changes and is regenerated from
    that run.
  - **Not done:** making "no declared foreign key" a fact about the database
    rather than the analysis's word, by giving prompt B the declared keys or
    by setting a claim's basis to "stated" wherever the catalog declares its
    key: that changes what every claim carries, the snapshot's included, and
    is the lead's call. A guard in `tableFile` against a note or detail about
    hidden values, since the prompt rule is the lighter fix. Explaining a
    `dead_table`'s numbers in the prompt, since nothing false in this run
    came from them. A rule that nothing labelled "(inferred)" goes under a
    heading that says fact: the rule that a relationship is stated as fact
    only when it is confirmed with no `alsoFits` already covers it, and this
    run kept those joins apart. And `tableFile` still prints prompt A's notes
    and grain with no label, and a purpose marked "stated" too.
  - **Known limits (the lead's decision, not fixed):** prompt A did not claim
    `audit_log`'s missing primary key, so the README leaves it out, and only
    `tables/audit_log.md` says "primary key: none"; the grain is prompt A's
    wording (`order_totals` "one row per customer", `events` "one row per
    event per day"); ENTITIES.md left `order_totals` out of Customer's
    references, although prompt A listed it there and it carries the
    customers' key; a view does not inherit its base table's relationships,
    so `shipped_orders.customer_id`, read from `orders.customer_id` and
    matching `customers.id` on 160 of its 200 rows, has no claim and no join
    line; and `inconsistent_values` counts case and whitespace collisions
    together, so its numbers cannot say which one caused them.
- **What the three live runs after those fixes still got wrong (the lead's
  scope).** Three more runs on the fixture, r2a, r2b and r2c, were audited
  the same way. Two statements were false, both in r2c's README, and the
  lead chose to fix those two; the rest are known limits, listed at the end.
  - **A suspicion's numbers name the table they were measured over.** The
    README said "87.5% of products_legacy's sampled rows (70/80... actually
    measured as matched 70 of total 80 on products) also appear in
    products_legacy". The 87.5% is the share of `products`' 80 rows found in
    `products_legacy`; all 70 rows of `products_legacy` are in `products`.
    Prompt B had been told that the numbers are over "the first of its two
    tables", and still read the order of the names wrongly, so the table is
    now named in the data, beside the numbers. `verify` gives a measurement
    `over`, the first table the suspicion names, which is the table every
    kind is measured over, when the suspicion names more than one and the
    measurement has numbers, as one left empty by a sample that held no
    rows still does; `decide` copies it into the verdict's `measurement`.
    Prompt B is told that such numbers are over the table named in "over",
    what a `duplicate_entity`'s `total` and `matched` count in those words,
    and to give the overlap as a share of that table's rows, by its name.
    `tableFile`'s "(measured over <table>)" reads the same field, so the
    table files and prompt B have one source for it. Every kind gets it,
    not `duplicate_entity` alone: r2b's `missing_key` over `order_totals`
    and `shipped_orders` was looked up on `order_totals` only. A suspicion
    over one table, one with no numbers, and a relationship, whose numbers
    are named by its from and to, carry none.
  - **The snapshot keeps it, and one without it checks as before.** The
    verdict's `measurement` in `SnapshotSchema` takes an optional `over`, so
    the snapshot keeps it, and `check --json` and the MCP server's `check`
    give it in each verdict measured again. A table's name is what `Verified`
    already carries (R3). A snapshot written before it existed has none and
    parses as it did; `check` reads only a verdict's status and hit rate,
    so its claims are classed as before. r2c's own snapshot, which has
    neither this change nor the next, checks "13 unchanged" against the
    fixture. No snapshot has been published, since 0.4.0 is the first
    release with one, and the format stays 1.
  - **A materialized view never refreshed is not counted.** The same README
    said that `order_totals` is dead because "reading it returns nothing";
    reading it raises `materialized view "order_totals" has not been
    populated`, with the hint to refresh it. `measureDeadTable` gave such a
    view `{ count: 0, exact: 1, populated: 0 }` without running anything, a
    count of rows no one read, and `decide` found it dead by that count. Its
    numbers are now `{ populated: 0 }`, what the schema says, and `decide`
    confirms a dead table on `populated` 0 in its own right, before it looks
    for a count or an age. Prompt B is told, after the per-relation facts
    that carry `populated`, that a materialized view with `populated`
    false, or `populated` 0 in a `dead_table` suspicion's numbers, has
    never been refreshed, that reading it, even in a join, raises an error
    until it is, and that its row estimate of 0 is not a count. A rule says
    never to say that such a view has no rows or returns nothing, and the
    rule on "empty", which listed such a view beside a table with no rows
    and which the audit named as a likely source of "returns nothing", now
    says that it cannot be read. The entry above left a `dead_table`'s
    numbers unexplained, since nothing false had come from them; this is
    what did.
  - **Its table file no longer says "no rows".** `tables/order_totals.md`
    read "materialized view, no rows", from the row estimate of 0 that
    `extract` gives such a view without reading it. `TableFacts` now carries
    `populated`, which `assemble` copies from the extract, and the line reads
    "materialized view, never refreshed (reading it raises an error)". The
    problem line reads "**dead_table**: populated 0." before the analysis's
    detail. A materialized view that was refreshed and holds nothing still
    has "no rows". Prompt B receives `populated` with the other per-relation
    facts.
  - **Every other reader of these numbers is unaffected.** `check` classes a
    claim by its status and hit rate, so a snapshot holding the old numbers,
    or no `over`, checks unchanged against the new ones; the pull request
    comment in the README shows a join only; `measure_join` measures joins,
    which carry no `over`; no check in `acceptance/checks.json` pins these
    numbers or the prompt sentences that changed. The README's "How it
    works" now says that a dead table's measurement includes whether a
    materialized view was ever refreshed, and that a duplicate's overlap is
    a share of one table's sampled rows, the table the verdict names in
    `over`. Its pasted fixture output predates both rounds and is
    regenerated from the lead's next run.
  - **Tests.** New: in `verdict.test.ts`, a dead table on `populated` 0
    alone, and a verdict that names the table its measurement names; in
    `verify.test.ts`, a never-refreshed view's numbers without a count, and
    `over` on a suspicion over two tables that has numbers, one from a
    sample that held no rows among them, and on no other; in
    `write.test.ts`, the file of a never-refreshed view, `over` still sent
    to prompt B when the verdicts' queries are left out, and prompt B's
    sentences on `populated`, on "empty" and the rule that such a view is
    never said to have no rows; in `snapshot.test.ts`, `over` through
    serialize and parse, and a verdict without it; in `remeasure.test.ts`, a
    snapshot with the old numbers and no `over` checked unchanged against
    the fixture, a guard that passed before the change too. Changed, since
    this entry changes that behavior (section 4.4 of the plan): the
    duplicate test of `write.test.ts` gives its verdict `over`, its
    assertions as they were, and gains one that a verdict naming the other
    table puts that one in the file, so the file cannot take the table
    from the order of the names; the prompt test's two sentences on a
    `duplicate_entity` are replaced by the three that say it now;
    `integration.test.ts` asserts
    `order_totals`' numbers whole, `{ populated: 0 }`, where it asserted
    `populated` alone, and its file's line "never refreshed (reading it
    raises an error)" where it asserted "no rows", and it gains two
    assertions on what prompt B is sent.
  - **Not done:** `extract` still gives a never-refreshed materialized view
    a row estimate of 0, which prompt A and `describe_table` show beside
    `populated` false and the reason it was not sampled; changing it reaches
    prompt A and the MCP server, outside this scope, and prompt B is told
    that the 0 is not a count. A `duplicate_entity` that names three tables
    or more is measured over its first two, as before, and prompt B's "the
    other table" takes it to name two, as prompt A is told a duplicate
    does. Measuring the overlap both ways, or giving prompt B a sentence to
    copy, both of which the audit offered: naming the table is the smaller
    change, and whether the model now names the right one is for the lead's
    live run to show.
  - **Known limits (the lead's decision, not fixed):** in some runs prompt B
    left out "(inferred)", or that the analysis found no declared foreign
    key, most often in ENTITIES.md (the broken `orders.customer_id ->
    customers.id` in r2a's README and in r2b's and r2c's ENTITIES.md, and
    the `audit_log` branches without the reason for their label); r2b's
    README put the empty `cars.customer_id -> customers.id` under
    "Confirmed suspicions"; the same README wrote "order_totals and
    shipped_orders (a view and a materialized view)", kinds in the reverse
    order of the names; in r2a prompt A called the empty `cars` "all
    columns unmeasured", the word for a relation that could not be sampled,
    and its file prints that note as written; and the relations string "9
    tables, 1 view, 1 materialized view, 1 partitioned" counts the
    partitioned table among the nine, so r2a's README, which wrote "1
    partitioned table", reads as twelve relations where there are eleven.
- **What a run on a real database and three more fixture runs still got
  wrong (round 3, the lead's scope).** After round 2 the lead ran the
  fixture three more times, r3a, r3b and r3c, and dbtruth once on Pagila, a
  real database of 23 relations (15 tables, `payment` among them partitioned
  55 ways, 7 views and 1 materialized view never refreshed), and audited
  them the same way. The Pagila run sent 3,842 schema tokens at effort low;
  prompt A took 41.8s and made 29 claims, `verify` took 0.8s, prompt B
  27.4s; 50,585 tokens in and 8,370 out in 2 calls; database time 6.4s,
  model time 69.3s. Its verdicts: 22 relationships, 21 confirmed (3 on weak
  evidence) and 1 empty; 7 suspicions, 1 confirmed, 5 unverifiable and 1
  empty; 13 entities, 5 questions, 26 files. Its audit checked 244
  statements and six findings stood, the fixture runs' three. The maintainer
  chose one last round that removes the systematic causes, then the release,
  with what remains recorded as known limits, merged at the end of this
  entry.
  - **A duplicate between two views is decided by their definitions.** On
    Pagila prompt A claimed that `rental_by_category`, a materialized view
    never refreshed, duplicates `sales_by_store`, while its own detail named
    `sales_by_film_category`, whose definition is the same as
    `rental_by_category`'s; `sales_by_store` is another query, one row per
    store and manager. `nothingToMeasure` found `rental_by_category`
    unpopulated and left the claim empty, so nothing met the wrong pair:
    both table files printed it, and prompt B made it the advice to use
    `sales_by_store` instead. Rows cannot decide such a pair, since one side
    cannot be read, and two views are the same relation when they are the
    same query. So `measureDuplicateEntity`, when both relations are views
    or materialized views, asks the catalog first, before the shared columns
    and before `nothingToMeasure`: `SELECT (pg_get_viewdef($1::regclass,
    true) = pg_get_viewdef($2::regclass, true))::int AS same_definition`,
    which Postgres answers for a materialized view never refreshed, with
    `true` as `extract` reads the definition prompt A is shown. It runs
    through `db.catalog`, outside the budget, as the extract's catalog reads
    do: it reads no rows, and suspicions are measured after every join, so
    joins that spent the budget would leave the pair unverifiable, printed
    in both table files and sent to prompt B. The names are those
    `qualified()` gives the relations found in the extract, bound and never
    SQL text (R8): as a `regclass` literal a name would be a string in the
    statement, and with `standard_conforming_strings` off a backslash in it
    could end the string early. The query kept is the statement and a note
    that gives `$1` and `$2`, as a branch's note gives its value, so that a
    person can rerun it (R7). Its number is `sameDefinition`, 1 or 0, and
    `verify` gives it `over`, the first table, as it does every suspicion
    over two tables that has numbers. `decide` confirms on 1 and rejects on
    0 before it looks for an overlap: a wrong pair is rejected, so it is in
    no table file, and prompt B leaves rejected claims out. On Pagila,
    read-only in psql, the statement gives 1 for `rental_by_category` and
    `sales_by_film_category` and 0 for `rental_by_category` and
    `sales_by_store`. Prompt B is told what `sameDefinition` means where it
    is told a duplicate's other numbers. A pair with a table in it is
    measured by its rows, as before, and one beside a materialized view
    never refreshed is still empty. Two plain views, which were measured by
    their rows, are now compared by definition too, as the lead chose, and
    their rows are not read: two queries written differently are two
    relations even when they always return the same rows, such as a
    materialized view that caches a view with `SELECT *` from it, or one
    query with other aliases, another order of joins or an ORDER BY. Review
    offered to read the rows when the definitions differ and both sides can
    be read; the lead's scope is definitions, not rows, so it is a known
    limit below. A snapshot written before holds such a pair as empty, or by
    its overlap; `check` measures it by definition, so it may report it
    changed or improved. No snapshot has been published, since 0.4.0 is the
    first release with one.
  - **Prompt B is sent each relation's comment.** r3b's README said that
    the comment on `cars` says it was replaced by `vehicles`; the comment is
    on `vehicles`, and `cars` has none. Prompt B had never seen a comment:
    `TableFacts` had none, and it reworded prompt A's detail. `TableFacts`
    now carries `comment`, which `assemble` copies from the extract only
    when the relation has one; prompt B is told it among the per-relation
    facts, and a rule says that a comment belongs to the relation whose
    facts carry it. R3 holds: a comment is schema text, not a value, and
    `Verified.tables` is assembled from the extract prompt A was sent, the
    one `fitToContext` returns, so every comment in it had already gone to
    the model, and a relation dropped to fit is in neither. It now also
    appears in `--json`'s `tables`, which prints `Verified`. The snapshot
    takes nothing from `Verified.tables`, and `check`, the pull request
    comment and `describe_table` do not read it, so none of them changes.
    Table files do not print the comment: the lead's scope is what prompt B
    is sent.
  - **Two rules for prompt B, one for prompt A.** Pagila's ENTITIES.md said
    "Only store_id values 1 and 2 are actually used" right after listing
    `staff.store_id`, which holds 475 values; the unverifiable suspicion
    behind it named `customer.store_id` and `inventory.store_id` alone. Its
    README gave "payment is partitioned, which hides FKs from tooling" as
    fact; the relationship's reason was prompt A's "no declared FK likely
    due to partitioning", and 49 of the 55 partitions, 73% of the rows,
    declare no foreign key at all. Both go into the rule on "(inferred)",
    not new bullets: a cause the analysis gives is a guess and is labelled
    "(inferred)", and an unverifiable claim or a suspicion's detail is
    restated only for the relations and columns it names. The lead's words
    were "a cause or reason"; review found that every relationship and
    entity prompt B receives carries a reason, and a stated one is a fact:
    each of Pagila's 18 stated relationships gives "Declared foreign key".
    Every reason labelled "(inferred)" would set the rule against the one
    that states a confirmed relationship as fact, so it names the cause
    alone. Prompt A is told that a duplicate_entity's "tables" are exactly
    the two relations its detail says duplicate each other, which is where
    the Pagila pair went wrong; the check of definitions rejects such a pair
    if it comes again, but cannot supply the pair the detail meant. These
    are words, and whether the model keeps them is for the lead's live runs
    to show.
  - **The README says what the model's files are.** Under what a run
    writes: `context/README.md` and `context/ENTITIES.md` are the model's
    summary of the verdicts and can misstate them; what was measured is in
    the numbers of the files in `context/tables/` and each verdict's numbers
    and query in `context/snapshot.json`. "How it works" says that two views
    are compared by definition.
  - **Tests.** New: in `verify.test.ts`, a duplicate between two views, one
    a materialized view never refreshed, measured by their definitions, with
    the names bound and the note, confirmed for the same definition and
    rejected for another; two views compared by definition whatever would
    stop a comparison of rows, no column name in common or a budget the
    joins spent; and a duplicate between a table and a view still measured
    by its rows, one beside a materialized view never refreshed still empty,
    a guard that passed before. The fake database there now answers a
    statement sent outside the budget from its script, as it answers any
    other, where it used to return no rows. In `verdict.test.ts`,
    `sameDefinition` 1 and 0, and `assemble` carrying a comment only for the
    relation that has one; in `write.test.ts`, the prompt sentences on
    `sameDefinition`, the comment, the two rules, and prompt A's; in
    `integration.test.ts`, on a copy of `fixture_template` with a view of
    `order_totals`' own query under a name that needs quoting, the pair
    confirmed with `sameDefinition 1` and `order_totals` beside
    `shipped_orders` rejected and in neither file. The whole loop gains one
    assertion: prompt B is sent the comment on `vehicles`, and none for
    `cars`. No existing assertion changed.
  - **Not done:** a check in code that a suspicion's detail names only the
    relations in its `tables`, which the audit offered: that reads meaning
    from free text (R4). Printing the comment in a table's file. Comparing a
    view with a table by definition: a table has none, and its rows are what
    the overlap measures. Deciding the pair from the definitions the extract
    already holds, which review offered: the verdict would carry a statement
    dbtruth never ran, and prompt B is told that each query is the one that
    was run. A role without USAGE on a view's schema cannot resolve its name
    as a `regclass`, so the pair is unverifiable with Postgres's message, as
    its rows were before; a lookup by schema and name would answer it, at
    twice the parameters, for a role that can read nothing in that schema.
  - **Known limits (the lead's decision), rounds 1 to 4 in one list.** This
    list replaces those of the two entries above. By cause, each with the
    runs it was seen in: r1 is the first run, then r2a to r2c, r3a to r3c
    and Pagila, then round 4, the release's runs, r4a to r4c and Pagila 2
    (The release, below). Round 4's runs are marked where the final audit
    found an item in them, and "every fixture run" includes r4a to r4c.
    - Prompt B leaves out "(inferred)", or the reason for it, most often in
      ENTITIES.md: the broken `orders.customer_id -> customers.id` without
      "no declared foreign key" (every fixture run) and the `audit_log`
      branches without the reason for their label (r1, r2b, r2c, r3a, r3b,
      r3c, r4a, r4b, r4c). Recurs in every round.
    - Prompt B puts an empty or unverifiable claim under a heading that says
      confirmed, or calls it confirmed: `customers.api_token` (r1), the
      empty `cars.customer_id` join (r2b, r3b, r4a, r4b), the empty
      `cars`/`vehicles` duplicate (r3b, r3c), the empty
      `rental_by_category` duplicate (Pagila), and the empty
      `film.original_language_id` among "all examined relationships
      resolved to confirmed matches" (Pagila 2). Recurs. Pagila also listed
      its two empty claims one by one, against the rule to give the count
      once (once).
    - Prompt B labels an unverifiable claim or an open question
      "(unverifiable)", "(unverifiable further)" in r1 or
      "(inferred/unverifiable)" in r2a and r3a, not "(inferred)": every
      run's README, flagged in r1, r3a, r3b, r3c, Pagila, r4a, r4b and r4c,
      and "(unverified — placeholder or bug)" in Pagila 2's ENTITIES.md.
      Recurs.
    - ENTITIES.md places the views that read an entity's table
      inconsistently: `order_totals`, which carries the customers' key, is
      under Order and not Customer in r1, r2c, r3c, r4a and r4c, and under
      both in the other fixture runs; Pagila's Payment is "not referenced
      elsewhere" though three views read it. Recurs.
    - Prompt A never claims `audit_log`'s missing primary key, so README.md
      and ENTITIES.md leave it out and only `tables/audit_log.md` says
      "primary key: none" (every fixture run). Recurs.
    - Prompt A's grain wording, printed as written: `order_totals` "one row
      per customer", `events` "one row per event per day" or "per event id
      and date" (every fixture run). Recurs.
    - Prompt A marks a purpose "stated" where nothing is stated, and a
      table file prints a stated purpose with no "(inferred)": Pagila has
      no comment at all, and all 15 of its table purposes are "stated"
      (Pagila, Pagila 2); `customers`, which has no comment either,
      "Stores customer accounts" (r4c). Recurs.
    - A table's notes print with no label, whatever prompt A based them
      on: the empty `cars` "all columns unmeasured" (r2a), `shipped_orders`
      "implying known case/whitespace inconsistency" when no status holds
      whitespace (r4a), and Pagila's notes on six tables, among them
      `customer`'s calling `activebool` and `active` redundant (Pagila,
      Pagila 2, which also calls `nicer_but_slower_film_list` a "duplicate
      of film_list"). The round-1 entry left the unlabelled notes as not
      done. Recurs.
    - Prompt A: `events` "timestamped" though `happened_on` is a date (r3b,
      r4a); `customer.active` a duplicate of `activebool`, which disagree on
      43 of 999 rows, an "other" suspicion nothing measures (Pagila,
      Pagila 2; a suspicion kind for redundant columns is outside this
      round). Recurs. Seen once, prompt B: "a view and a materialized view"
      for `order_totals` and `shipped_orders`, the kinds in the reverse
      order of the names (r2b).
    - A view does not inherit its base table's relationships, so
      `shipped_orders` has no join line (every fixture run), nor Pagila's
      `film_list` and `nicer_but_slower_film_list`, nor Pagila 2's
      `customer_list` and `actor_info`. Recurs.
    - Categorical values are shown quoted whatever the column's type, since
      `extract` reads them as text: `vehicles.model_year` (flagged in r3c,
      r4a, r4b and r4c, in every run's output), Pagila's `release_year` and
      `store_id` among others, and Pagila 2's `release_year` and `amount`.
      Recurs.
    - The relations string "9 tables, 1 view, 1 materialized view, 1
      partitioned" counts the partitioned table among the tables, and
      prompt B repeats it so that it reads as one relation more (r2a, r3c,
      Pagila, r4b, r4c). Recurs.
    - `inconsistent_values` counts case and whitespace collisions together,
      so its numbers cannot say which caused them. Seen once (r1).
    - Two views or materialized views are decided by their definitions
      alone, so a pair whose queries are written differently but always
      return the same rows is rejected and left out: a materialized view
      that caches a view with `SELECT *` from it, or one query with other
      aliases, another order of joins or an ORDER BY. Found in review, not
      in a run.
    - Prompt A gives a relation another's comment, and the files repeat
      it: `cars` "replaced by vehicles per comment", in its purpose, marked
      "stated", and in its dead-table detail, when the comment is on
      `vehicles` and `cars` has none. `tables/cars.md` prints the detail
      "(inferred)", and r4a's README states it as fact, although prompt B
      is sent each relation's comment and told that a comment belongs to
      the relation that carries it (r3b, r4a). Recurs.
    - Prompt B gives a duplicate's overlap as a share of the other table's
      rows, against `over` and its rule: "87.5% of products_legacy's 80
      distinct rows (70/80)", when `products_legacy` has 70 rows, all of
      them in `products` (r2c, r4b's README), and "products_legacy
      overlaps 87.5% with products" (r1, r4b's ENTITIES.md). Recurs.
    - Prompt B files a join under the wrong basis: Pagila 2's README lists
      the inferred `payment.rental_id -> rental.rental_id` among "All
      declared foreign keys", when `payment` declares none and 49 of its 55
      partitions none either (Pagila's "payment is partitioned, which hides
      FKs from tooling" was the same belief), and puts the declared, empty
      `film.original_language_id` under a heading for joins with no
      declared key or an ambiguous match (Pagila 2). Recurs.
    - Prompt A makes an `other` suspicion of `payment`'s partitions, whose
      detail says that the joins' consistency across them is unverified,
      against its rule that a missing foreign key is a relationship to
      propose. `tables/payment.md` prints it beside the three joins that
      read all 51,061 rows of the 55 partitions, and the README repeats it
      (Pagila 2). Seen once.
    - Seen once, prompt B: `shipped_orders` "normalizes status to
      'shipped'", when the view only filters on `lower(btrim(status))` and
      has no `status` column (r4b's ENTITIES.md).
- **The release.** 0.4.0 carries everything the plan split into 0.2.0,
  0.3.0 and 0.4.0; the first two were not published (the maintainer's
  decision). Every task scores 100 but T6.2, which waits for the paid tier,
  and T7.1, whose steps for a person are open. T7.1's checklist, for the
  steps that need no person and no API key:
  - **Checks (steps 1 to 3).** `npm run verify` exits 0: 333 tests, 331
    pass, the 2 live tests skipped, 0 fail, and the package smoke test
    passes on `dbtruth-0.4.0.tgz`. CI runs on the release commit once it is
    pushed. `npm run acceptance`: 100 for every task but T6.2, 0 with no
    checks, and T7.1, 77; overall 93 over 20 tasks. Every task the release
    carries scores 100, as step 2 asks: T6.2 is not in it, and T7.1 reaches
    100 only when its steps for a person are done, the publish among them.
    Section 4.2 of the plan releases only at an overall 100; this release
    goes ahead at 93, by the maintainer's decision. `npm pack --dry-run`
    lists 20 files: 14 in `dist/`, 2 in `dist/prompts/`,
    `skills/dbtruth/SKILL.md`, `README.md`, `LICENSE` and `package.json`,
    and nothing from `src/`, `test/` or `context/`.
  - **Docs and version (steps 4 to 6).** `package.json` and
    `package-lock.json` say 0.4.0. The 0.4.0 headings here and in
    `CHANGELOG.md` carry the date, and the 0.2.0 and 0.3.0 headings say
    that they were not published and shipped in 0.4.0; the 37 checks in
    `acceptance/checks.json` that pinned the "(unreleased)" headings pin
    these, with nothing else in them changed. The README's row on the
    commands an older dbtruth lacks names 0.1.8 and 0.4.0, the versions on
    npm. Its fixture output is r4c's stderr and `context/README.md`, whole:
    r4c is the run of round 4 whose audit let no finding stand.
    `docs/demo.gif` is rendered from r4c's lines too, 209 KB and 19.1 s;
    its two queries gain `ORDER BY 1`, since psql printed the rows of the
    `GROUP BY` in another order on the fixture (CZ, SK, DE, AT), and 440,
    500 and 60 are as before. The Action's `dbtruth-version` defaults to
    0.4.0.
  - **The live runs.** Each with claude-sonnet-5 at effort low, two calls;
    from its stderr, the model time, the database time and the tokens in
    and out. r1, the first: 37.3s, 0.1s, 20,864 and 4,408. Round 2: r2a
    34.6s, 0.1s, 21,237 and 4,014; r2b 36.1s, 0.1s, 21,440 and 4,291; r2c
    36.9s, 0.1s, 21,454 and 4,185. Round 3: r3a 36.0s, 0.1s, 21,479 and
    4,272; r3b 39.2s, 0.3s, 21,940 and 4,704; r3c 36.4s, 0.1s, 21,575 and
    4,185; Pagila 69.3s, 6.4s, 50,585 and 8,370. Round 4, on `b20b201`, the
    code this release ships: r4a 40.0s, 0.1s, 22,041 and 4,683; r4b 38.7s,
    0.1s, 22,136 and 4,423; r4c 34.4s, 0.1s, 21,502 and 4,006; Pagila 2
    60.6s, 6.5s, 50,702 and 7,382. The final audit checked 804 statements
    of round 4, and nine findings stood, four false and five misleading:
    two in r4a, three in r4b, none in r4c and four in Pagila 2. They are
    in the known limits above, as the maintainer chose.
  - **Manual acceptance (step 9, section 5.5).** Pagila 2, run with the
    build the package is made from, not the published package: 23
    relations (15 tables, `payment` among them partitioned 55 ways, 7 views
    and 1 materialized view); 29 claims; relationships 21 confirmed (3 on
    weak evidence) and 1 empty; suspicions 2 confirmed, 1 rejected and 4
    unverifiable; 7 entities, 5 questions, 26 files. Of the 309 statements
    the audit checked, four stood, and the false one is the inferred
    `payment.rental_id -> rental.rental_id` listed among the declared
    foreign keys. Section 5.5 makes anything false a blocker; the
    maintainer releases with it as a known limit. No WordPress or
    Discourse dump was run. T2.2 left its weak-evidence note to be judged
    here: Pagila 2's README gives it for three of its four inferred joins,
    `payment.customer_id` (4 other keys fit), `payment.staff_id` (10) and
    `store.manager_staff_id` (1), and no standing finding concerns it; and
    the README's fixture output shows it now, on `audit_log`'s branches
    (alsoFits 3), as T2.2 expected of a regenerated run.
  - **Left for a person.** `npm publish` (2FA); the smoke test of the
    published package (step 8); the release commit green on CI, the tag
    `v0.4.0` and the GitHub release notes; in `dbtruth-action`,
    `DBTRUTH_REF` set to the release commit, a scenario in `test.yml` that
    leaves `dbtruth-version` at its default and passes on the fixture,
    which the T4.1 entry left to T7.1 and which can pass only once 0.4.0
    is on npm, the `v1` tag and the Marketplace listing; the Team price
    and the waitlist form (T6.1, T6.3). The first four are manual items of
    T7.1 in `acceptance/manual.json`, with no evidence until they are done.

## 0.4.1 (2026-09-27)

- **From 0.4.1 the license is PolyForm Shield 1.0.0, not MIT.** The
  maintainer wants no one to take the code and sell it as their own product.
  PolyForm Shield lets anyone use the software for any purpose, at work and in
  CI included, except to provide a product that competes with it, and unlike
  the Functional Source License it never turns into an open source license
  later. `LICENSE` carries the required notice (Filip Kalcic) and a "Licensor
  Line of Business" line, so a product the maintainer stops offering stays
  protected. What was published under MIT, npm 0.1.0 to 0.4.0 and the
  Action's v1.0.0, stays MIT for whoever has it. One commit by another author
  (0ece505) came in under MIT; MIT allows it to be included in a work under
  other terms as long as its notice is kept, which `NOTICE` does, and the
  package now ships `NOTICE`. The project is source-available from here, not
  open source; the README and the launch texts say so.
- **The Team tier's price and waitlist, set after 0.4.0 was published.** The
  maintainer asked the lead to set the price (T6.1's HUMAN part). $29 per
  team per month, or $290 a year, from the published prices of comparable
  tools read on 2026-09-26: single-purpose PR checks at $25 to $34 a month
  (Snyk Team, RelativeCI, SonarQube Cloud), flat per-organization database
  linters at $499 and $649 a year (MigrationPilot, Skeema), Atlas Pro at
  about $104 a month for five developers, Recce Team at $250 to $300. What
  the tier sells is thin, since `check` and its exit code stay free, and
  there are no users yet, so the price is one a team lead can pay on a card.
  A team is one license key for up to 10 private repositories and any
  number of people: T6.2 sends only the key and the repository id, so
  repositories can be counted and people cannot. The waitlist is a pinned
  GitHub issue (#14) rather than a form: subscribing to it is how to hear
  when the tier opens, and no email address is collected. The README on npm
  keeps the placeholders until the next publish.
- **The README opens with the product's three steps.** The maintainer found
  the README unclear as one product: T1.5 put the quick start and then the
  troubleshooting table first, so a newcomer met sixty rows of errors before
  the agent and CI sections, and the Action's README stood apart. A section
  "In three steps" now comes before the quick start: measure (`npx dbtruth`),
  give it to the agent (the skill and `mcp`), keep it true (the Action), each
  with its commands, a picture from a real run and a link to its section.
  T1.5's order below it is unchanged, so its checks still hold. The Action's
  README says it is the third step, and both READMEs say the Action is free
  on private repositories until the Team tier opens.

## 0.4.2 (2026-09-27)

- **After 0.4.1 was published: a newcomer's walk through the three steps.** A
  fresh agent that knew nothing of dbtruth followed only the README, on
  Windows with Claude Code as the VS Code extension and no `claude` command,
  in a new git repository, against Pagila, with the published 0.4.1. Steps 1
  and 2 worked in about eleven minutes of its time: `doctor` passed, one full
  run took 70 s and about $0.17, and Claude Code 2.1.283, started headless
  with the project's `.mcp.json`, connected to the server, loaded the skill,
  read `context/`, called `describe_table` and answered with what was
  measured. Step 3 stopped at the workflow file: for a database the runners
  cannot reach, the README named the options but showed none. Fixed in the
  README from what it reported: a table of what each step needs, with the
  API key from console.anthropic.com that a Claude subscription does not
  include; `doctor` and removing the `#` in step 1; both `.mcp.json` forms
  written out, native Windows made unconditional (Git Bash counts), the
  `CLAUDE.md` line made optional with the skill, since the Claude Code run
  of T5.2 A3 loaded the skill with no `CLAUDE.md`, and how to see step 2
  work; where the secret goes; and in CI, which database a pull request's
  check should get (a copy of the measured data with the pull request's
  migrations applied) and a service-container job for a database the
  runners cannot reach, modeled on the Action's own test workflow. 0.4.2
  publishes these README changes and fixes the two things the walk found in
  `init`'s next steps (next entry): on Windows the `claude mcp add` line came
  in its non-Windows form, and `init --skill` after a full run said again to
  fill in `.env`, run `doctor` and run `dbtruth`.
- **`init` leaves out the steps already done, and gives native Windows its
  `claude mcp add` line.** In the walk above, `init --skill`, run after a
  full run to install the skill, said again to fill in `.env`, run `npx
  dbtruth doctor` and run `npx dbtruth`, all three done, and on Windows it
  gave `claude mcp add --transport stdio dbtruth -- npx -y dbtruth mcp`,
  which Claude Code there shows as failed with "Connection closed"; the
  README says native Windows needs `cmd /c` before `npx`. A newcomer who
  follows the printed steps word for word, as the quick start invites, meets
  both.
  - **What counts as done.** `init` judges the directory it writes to: the
    repository root or, outside a repository, the current directory.
    Filling in the `.env` is done once the `.env` there sets both
    `DATABASE_URL` and `ANTHROPIC_API_KEY`, as a run reads the file: through
    `readDotEnv`, which is `readEnvFile` on that path, so a value is read as
    a run reads it, and a line still behind `#`, an empty value, which a run
    takes for unset, and a file that cannot be read, which a run passes
    over, set nothing. The `.env` `init` has just written is all comments,
    so it is never filled in. The run is done once
    `context/snapshot.json` is a file there, as every full run since 0.4.0
    leaves it. `doctor` is never left out (the maintainer's decision, after
    a review found the case): a teammate who clones a repository that
    commits `context/`, as the README asks, and runs `init` has a new `.env`
    of their own, and the snapshot says the project was measured, not that
    this `.env` works. A `context/` without it, as 0.1.8 left one, does not count,
    nor does a snapshot in the package `init` was run from: the steps are
    for the directory that gets the `.env` and the skill, where the README
    says to run dbtruth and commit `context/` for the agent to read. The
    line for `CLAUDE.md` and the `claude mcp add` line are always printed:
    the first is optional with the skill, and whether the server was added
    is in Claude Code's settings, not in the project.
  - **The platform is a parameter.** `runInit` takes `platform`, and the CLI
    passes `process.platform`, as it passes `process.version` to `doctor`:
    the tests call `runInit` with `win32`, `linux` and `darwin` on any
    machine, and the tests that run `init` as a command expect the form of
    the machine they run on, which checks, on Windows, that the CLI passes
    it: CI runs on Linux alone, where a CLI that passed `linux` would pass
    too. `win32` is native Windows alone, Git Bash included; WSL reports
    `linux` and gets the plain form, which works there. On native Windows
    `npx` is a batch file, which Claude Code starts only through `cmd`.
  - **The Windows line is PowerShell's and cmd's.** Git Bash turns a lone
    `/c` into the path `C:/` before a Windows program such as `claude` gets
    it: from Git Bash, `node` given `cmd /c npx -y dbtruth mcp` got `cmd C:/
    npx -y dbtruth mcp`, and `cmd //c` got `cmd /c`. The server so added
    would not start. From PowerShell, `cmd //c` opens an interactive `cmd`
    instead, so no one line serves both, and the README says, wherever it
    gives the command, that Git Bash takes `//c`. `init` does not guess the
    shell: the line may be pasted into another one, and `MSYSTEM`, which
    Git Bash sets, is inherited by a PowerShell started from it.
  - **The README keeps the whole block.** The quick start still shows every
    step, in the plain form, which `test/init.test.ts` compares with what
    `init` prints on Linux in a new project. The paragraph before it says
    which steps are left out once done and gives the Windows command, which
    the test reads from there, finds under "Giving it to your agent" too,
    and compares with what `init` prints on `win32`.
  - **Tests.** Five new in `test/init.test.ts`: which `.env` contents count
    as filled in (both set; both set with `export`, quotes and spaces; one
    missing; one empty; one behind `#`; an empty file); a `.env` that
    cannot be read, which keeps the step and does not stop `init`
    (`readEnvFile` alone would throw there); the snapshot beside the `.env`,
    from the root and from a package, against one in the package alone, a
    `context/` without one and a directory of that name; the three
    platforms; and, as a command, `init --skill` after a full run, which
    prints the heading, `doctor`, the line for `CLAUDE.md` and the MCP line
    alone.
    One expectation changed, named here as section 4.4 asks: the test of an
    existing `.env` no longer expects "fill in .env", since that `.env` sets
    both settings. The three tests that run `init` as a command expect the
    form of the machine they run on. Each new test is a check of T1.4 in
    `acceptance/checks.json`.
  - Not done: settings from the environment, which a run reads over the
    file, do not count, since the step is about the file; leaving out the
    line for `CLAUDE.md` when `CLAUDE.md` holds it, or the `claude mcp add`
    line when `.mcp.json` names the server, which would have `init` read
    other tools' files for two lines the user can pass over; a `.env` other
    than the root's, such as a package's own, which a run from that package
    reads instead, as before; a package measured on its own, whose snapshot
    is in the package, so `init --skill` from there still gives the run;
    and whether the snapshot is valid or current, which is `check`'s
    question.
- **After 0.4.2 was published: warnings from a production-readiness audit.**
  An audit of 0.4.2 on real measurements (PgBouncer 1.25, row level security,
  tables to 20 million rows, 1000 tables, 500 partitions) found, among others,
  three things a user can meet today; the README now warns of them until
  they are fixed. A pooler in transaction mode leaves dbtruth's session
  settings on a shared server connection: after one `doctor`, an application's
  INSERT failed with 25006 for about 30 s, and dbtruth's own statements ran
  without read-only or a timeout. A role that row level security filters
  gets full tables reported empty. The value gate's "at least one value that
  repeats" shows a small table's names and salaries when one repeats, which
  the README's "on a 40-row table as much as on a 40-million-row one" denied;
  that sentence now says "when every value is different", and a paragraph
  says to use `--no-samples` on personal data until the fix. Composite
  foreign keys are measured one column at a time, so a broken two-column key
  passes `check`; "What it does not do" says so. The fixes are planned:
  composite keys and partitions in BUILD_PLAN_0.5.md, the rest after it.

## 0.4.3 (2026-11-12)

- **A review of 0.4.2's code against what a user meets first.** The
  maintainer asked for a review scored by criteria (accuracy, structure,
  boilerplate, tests, docs) and then for its findings fixed. The review ran
  the suite on a local Postgres 16 (338 tests; the five that failed needed a
  non-root user or a server without SSL, and passed as one), read all of
  `src/`, measured function size and branching with the TypeScript compiler,
  and probed the verdicts on a copy of the fixture. Three findings concerned
  accuracy for a real user, two the reading of the output, and the rest the
  code. Each fix below names what was deliberately not done.
- **Values must repeat in earnest.** `isCategorical` now also asks for at
  least `categoricalMinRowsPerValue` non-null sampled rows per distinct value
  on average, 2 by default, on top of one repeated value; at 1 the rule is
  0.4.2's. The audit's case, 25 employees' first names shown once two shared
  one, and their salaries once one repeated, now stays hidden; three statuses
  over those 25 rows are still shown. The tunable has its comment, range,
  variable and flag (R5). The snapshot records it, and `check` counts a
  snapshot whose value is lower than this run's as wider, like a larger
  distinct bound, and measures no condition then (R3). The value lists are
  judged by each column's own non-null count: `extract` judged them by the
  sample's row count, so a nullable key column whose values were all
  different could be listed when its null rows made the count large enough.
  - Not done: judging values by shape or entropy, which the rules forbid
    (R4); a rule over the frequency of each value, which would need every
    frequency read out of the database, where the average needs two counts
    the statistics already take. The rule is an average, and the README
    says so: a column whose values cluster can pass it. The condition rule
    in `verify.ts` still judges a column by the distinct and length bounds
    and its visibility, since a `Column` carries a null rate, not a count.
- **A dead table confirmed by age is unchanged, not unused.** On the probe,
  a four-row table of countries last written in 2015 was confirmed dead with
  `ageDays 4321`, and prompt B's README on the fixture had called a dead
  table "removable". The measurement now takes the newest value up to now
  over every date and timestamp column (`max(col) FILTER (WHERE col <=
  now())`), so a column of dates still to come, such as an expiry, keeps no
  table alive and no longer hides a stale one; the verdict's rule is as it
  was. The per-table line of a `dead_table` confirmed with a count above 0,
  or with no count, adds "No row is newer than N days: the table is
  unchanged, as a reference table is too; nothing here shows it unused";
  prompt B gets the numbers' meaning and a rule never to call such a table
  unused, removable or safe to drop; prompt A is told not to propose a
  reference table as dead for its age; the skill reads such a table as
  reference data.
  - Not done: measuring use from `pg_stat_user_tables` (scans, inserts,
    updates) since the statistics were reset. It would tell an unused table
    from a reference table, but a fresh copy of a database, which the README
    tells CI to run `check` against, has every counter at 0, so every
    dead-table claim would be confirmed there; and a status of its own for
    "stale", which would ripple into `check`'s classes and older snapshots.
    The expectation of the dead-table query in `test/verify.test.ts` changed
    with the statement, as section 4.4 asks to be named.
- **A duplicate is measured both ways.** `measureDuplicateEntity` measured
  the first-named table's sampled rows against all of the second, so a table
  of 300 rows named first before a 70-row copy of part of it gave an overlap
  of 0.23 and a rejection, while the other order gave 1.0. Now the second's
  sampled rows are measured against all of the first too, in a second
  statement from the cast the first needed (`totalReverse`,
  `matchedReverse`, `overlapReverse`), both statements are kept in the query,
  and the verdict is confirmed when either share reaches `duplicateOverlap`.
  A second statement that cannot run, over budget or on a timeout, leaves the
  first's numbers as they were, so nothing is lost against 0.4.2. The
  per-table line says which numbers are over which table; prompt B is told
  what the three numbers are and to give both shares by their tables' names.
  - Not done: one statement over both samples, since a view takes no
    `TABLESAMPLE` and `querySampled` retries one source; the second table's
    rows are read in the plain form when it has no size, as a view has none.
    The cost of a duplicate claim doubles: one more read of each table,
    inside the budget. The fake-database expectations in
    `test/verify.test.ts` gained the second statement's answer (4.4).
- **Joins on weak evidence are counted apart.** The summary counted them
  among the confirmed ("6 confirmed (3 on weak evidence)"), and their line
  in `context/tables/` began "confirmed," with the caveat in a parenthesis
  at the end. The summary now reads "2 confirmed, 1 on weak evidence, ...",
  always with both counts, and the line and `measure_join`'s answer lead
  with "confirmed on weak evidence, ... but the same values would also match
  N other keys". The verdict stays `confirmed`, as T2.2 decided, so `check`
  and the snapshot are as they were. The README's pasted fixture output is
  0.4.0's and keeps the old line, with a sentence that says so; regenerating
  it is a release step that needs a key (T7.1, step 5). The summary strings
  in `test/joins.test.ts` and the line in `test/write.test.ts` changed with
  the wording (4.4).
  - Not done: a status of its own, which would change `check`'s classes.
- **Relations most joined first.** `extract` profiled relations in catalog
  order, so on a database too large for the budget the tables at the end of
  the alphabet were never examined, whatever joined them. It now profiles
  them by how many foreign keys each declares or is pointed at by, most
  first, then in catalog order, and returns them in catalog order, so the
  model, the files and the snapshot see one order and nothing else moves. The
  summary names the first ten relations not examined and counts the rest
  (`NOT_EXAMINED_NAMED`, part of the format); `--json` has the count in
  `relations`, and the snapshot marks every one.
  - Not done: `fitToContext` still drops tables from the end of the catalog
    order; a `Table` carries no degree, and the input ceiling is reached far
    less often than the budget. `check` and `describe_table` extract the
    relations their claims name, in the same order, which changes nothing
    for them.
- **Cleanup, no behavior change.** `errorMessage` is exported from
  `safety.ts` and used by `cli.ts`, `doctor.ts` and `mcp.ts`, the modules the
  structure test lets import it; `model.ts`, `snapshot.ts` and `write.ts`
  keep their own lines, since adding `safety` to their lists is what section
  4.4 forbids. `profile` is four named parts (what is shown whatever its
  values, the statistics statement, the size after the scan, the value lists
  and rows), `tableFile` three (meaning, size, joins, problems), and the MCP
  server's `describe_table` and `measure_join` are functions of their own.
  The nested ternaries in `write.ts`, `verify.ts`, `check.ts` and
  `schemas.ts` are if-chains or named helpers. The CLI declares `--url`,
  `--dotenv` and the tunables through two helpers, in the order `--help`
  showed them. The step comments in `cli.ts` count 1 to 9, and `doctor.ts`
  says where checks 4 to 7 are. `check.ts`'s `Row` is `ReportRow`, since
  `safety.ts` has a `Row` that is a database row.

## 0.4.4 (2026-11-14)

- **Phase 8 of `BUILD_PLAN.md` plans this release and 0.5.0.** The entry
  "After 0.4.2 was published" announced the plan as `BUILD_PLAN_0.5.md`. It
  lives in `BUILD_PLAN.md` instead: `scripts/acceptance.mjs` scores the tasks
  of that file's table, and `CLAUDE.md` says to work from it. Partitions,
  which that entry also planned for, are not in it: the audit's finding about
  them is not in the repository, so there is nothing to plan from yet.
- **0.4.4 is T8.1 alone, with T8.4.** The maintainer asked for the pooler fix
  to go out at once and by itself, a piece small enough to review whole: of
  the three things the audit found, it is the one that can harm a database
  whose use dbtruth does not own. Composite foreign keys (T8.2) and row level
  security (T8.3) follow as 0.5.0, and the README says so by that name.
- **T8.1: nothing is set on the session.** `connect()` no longer runs
  `SET default_transaction_read_only = on` and `SET statement_timeout`. Each
  statement runs in a transaction of its own, opened in one round trip as
  `BEGIN READ ONLY; SET LOCAL statement_timeout = <ms>` and always rolled
  back, also after a failure; the read-only proof and `current_database()`
  run the same way.
  - **Why.** Behind a pooler in transaction mode a session is not a server
    connection. Measured here with PgBouncer 1.22 in transaction mode in front
    of the fixture, as 0.4.3 does it: after dbtruth connected, ran one
    statement and closed, the next client of a one-connection pool read
    `default_transaction_read_only` `on` and `statement_timeout` `7s` (the
    audit: an application's INSERT failed with 25006 for about 30 s); with two
    server connections, a statement of dbtruth's that got the one it had not
    set up ran with `transaction_read_only` `off`. With the change: the
    server's defaults for the next client, `on` and `7s` for dbtruth's
    statement.
  - **One transaction at a time.** Statements started together on one
    connection, as two MCP tool calls can, would interleave their `BEGIN`,
    statement and `ROLLBACK`. Measured: a failing statement's aborted
    transaction failed the one started beside it, and a statement started
    while another ran ran after that one's rollback, outside any transaction,
    with `transaction_read_only` `off`. A turn per transaction (`inTurn` in
    `safety.ts`) fixes both. `close()` does not wait for a turn: it ends the
    connection at once, a transaction in flight with it, as before, so a
    SIGTERM is not held for as long as a statement waits on a lock (a first
    version waited, and "SIGTERM during a call ends the server and leaves no
    session behind" failed: not ended within 5 s). Measured through the
    one-connection PgBouncer: a statement cut off by `close()` ends its call
    with "database connection lost", and the next client reads
    `transaction_read_only` `off` and `statement_timeout` `0`.
  - **One message, where the server allows it.** The first version opened
    the transaction, ran the statement and rolled back in three round trips.
    Measured through a proxy that delays every chunk 10 ms each way, a full
    run on `scale` (300 relations, 606 statements): 14.1 s with 0.4.3's
    `safety.ts`, 39.6 s with that version. Now the transaction travels whole,
    `BEGIN READ ONLY; SET LOCAL statement_timeout = <ms>; <statement>;
    ROLLBACK`, one message and one round trip: 14.5 s to 14.8 s over three
    runs of the final code, against 14.5 s to 14.6 s for 0.4.3 run beside
    them. Without a network a
    statement costs 0.19 ms, 0.13 ms in 0.4.3. The server skips what follows
    a failed statement, the rollback with it, so that one is sent after: two
    round trips for a statement that fails or times out.
  - **Not before Postgres 13, and not with bind parameters.** Postgres 13
    times each statement of a message that holds several on its own; before
    it, the timer the first one started ran on, so under a session whose own
    timeout is longer than dbtruth's the statement would run past dbtruth's.
    On 12 the transaction still takes three round trips
    (`wholeTransactionInOneMessage`), as it does everywhere for a statement
    with bind parameters, which go by the extended protocol, one statement to
    a message: a conditional claim's value, and a comparison of two views'
    definitions. The catalog's two reads over `$1::oid[]` took the list of
    oids the first read returned; they now select the same relations by the
    same condition (`DESCRIBED_OIDS`), with no parameter: three round trips
    for the catalog where the first version took seven, since every MCP tool
    call reads it. The catalog read this way is byte for byte the one read
    before, on the fixture, `scale`, `sampling`, `polymorph`, `clean` and a
    sixth local database. Connecting takes four round trips, seven in 0.4.3:
    the read that states the transaction mode also names the database and the
    server's version.
  - **A text with a semicolon in it is never sent.** Found reviewing the
    above. Without bind parameters the server runs every statement a text
    holds. A text of two statements, which no code path builds, got the first
    one's rows for an answer in 0.4.3 (and crashed on `rows` of a list); and
    once every statement had a transaction of its own, a `COMMIT` in such a
    text ended it, and what followed ran outside it and could write, where
    0.4.3's session setting still refused a plain second statement. A text
    reaches the server only as a rule is broken (R8), but R1 should not lean
    on R8. No statement dbtruth builds holds a semicolon, and a text without
    one is one statement, which cannot end the transaction it runs in: so the
    text is refused here, before anything is sent ("dbtruth sends one
    statement at a time, and this text holds a semicolon"), with no lexing to
    get wrong. The price: a relation or a column with a semicolon in its name
    is described from the catalog and reported unmeasured.
  - **The budget counts the round trip that carries the statement**, as it
    did when a statement had no transaction of its own: the whole message
    where there is one, the statement's message where there are three. Round
    trips that only open or end a transaction lengthen a run on a distant
    server, but never leave a measurement out.
  - **What a server's log shows.** Each statement now arrives between
    `BEGIN READ ONLY` and `ROLLBACK`, in one logged line where it travels in
    one message, and `pg_stat_statements` with `track_utility` counts those
    two and the `SET LOCAL` once per statement.
  - **Deliberately not done.** Sending the transaction as one batch of the
    extended protocol (Parse, Bind and Execute for each of its four
    statements, one Sync): one round trip on every version and with bind
    parameters, and the server itself refuses a second statement. It needs
    about a hundred lines against the driver's internal interface, in the
    module that guards the database; the semicolon check gives the same
    guarantee in two. Folding a statement's rollback into the next one's
    `BEGIN`: that leaves a transaction open between statements. Detecting a
    pooler: there is no reliable sign, and with nothing set on the session
    there is nothing to detect it for. Asking the server whether a failed
    message left a transaction open before rolling back: the rollback of none
    is a warning in the server's log, and only a text that does not parse
    leaves none. Rewording "read-only session" in doctor's line and in the
    warning: every transaction of dbtruth's session is read-only, which is
    what the words tell a user.
  - **A pooler in statement mode.** It allows no transaction: PgBouncer 1.22
    with `pool_mode = statement` closes the connection at `BEGIN`
    ("transaction blocks not allowed in statement pooling mode"), and dbtruth
    stops with "refused to set up a read-only session", with no code. 0.4.3
    stopped there too, at the proof's `BEGIN`. The README's row for that
    message and its paragraph on poolers say so, and its "What it sends" no
    longer says that the session is set read-only.
  - **Tests.** `test/pooler.test.ts` starts `pgbouncer` itself, on a free
    port, in front of the fixture, and as root with `-u nobody`, since
    PgBouncer refuses to run as root. Without the binary it skips; under CI it
    fails, and `ci.yml` installs `pgbouncer` from Ubuntu's archive.
    `test/safety.test.ts` adds the session left untouched on a direct
    connection, no transaction left open after a timeout, a value that fails
    or a missing column (the connection rests `idle`), and the two ways
    statements can start together. `test/wire.ts` is a proxy that counts round
    trips by reading the protocol's frontend messages, a simple Query or a
    Sync, so that how TCP cuts the stream does not change the count; the
    tests of the semicolon run on a copy of the fixture, where a guard gone
    would write.

- **T8.4: what 0.4.3 left behind.**
  - **The README names the release it promises for.** Three sentences said
    "until the next release", and 0.4.3 was that release and fixed none of
    what they named. The pooler's is gone with its fix; the two on row level
    security and composite foreign keys now say "planned for 0.5.0", and a
    test refuses "next release" anywhere in the README.
  - **The release workflow's last step asked npm's cache, not the registry.**
    Release 0.4.3's run published, tagged, and then failed: ten tries of
    `npx -y dbtruth@0.4.3 --version`, 15 s apart, each `ETARGET`. Tried here
    with an empty cache: `npx` reads a package's list of versions three
    times, and from the second run on two of the three are answered by the
    cache without a request ("cache hit"; the registry sends
    `cache-control: max-age=300`). So a first try made before the registry
    served the new version left every try of the next five minutes reading
    that list, and the tries ended after two and a half. With
    `--prefer-online` all three reads go to the registry ("cache
    revalidated"), and the step now tries for ten minutes. Its script, run
    here: exit 0 for 0.4.3, exit 1 after its tries for a version that does
    not exist.
  - **CI ran twice for every commit of a pull request**, once for the push and
    once for the pull request: 16 jobs for 8 cells. A push now runs it on
    `main` only. A branch without a pull request gets no run.
  - **Deliberately not done.** Fetching the tarball by its URL in place of
    `npx`: the step is there to run the package as a user gets it.

## 0.4.5 (2026-12-08)

- **What follows 0.4.4 in small pieces.** The efficiency review of
  2026-11-13 (`PROGRESS.md`) measured where a run's time and tokens go. Its
  first finding went into 0.4.4 with the pooler fix; the others are T8.5
  onward, each a pull request small enough to read whole, at the
  maintainer's word.
- **T8.5: the fit to the model's input is sized once, and drops the least
  joined first.** `fitToContext` dropped tables from the end of the catalog's
  order until the extract fit, serializing all of it again for each one.
  - **Why.** Measured on 3,001 relations: 21.9 s to keep 442, in a run whose
    database time was 2.9 s. On an extract of `scale` copied to 3,000 tables,
    7.3 s; to 12,000, 134 s. Now each table is serialized once, and the size
    of what is kept is the sum, the commas between and the rest: 97 ms and
    275 ms, and what is kept is 199,927 and 199,892 tokens of the 200,000
    allowed, so the cut is as tight as before.
  - **The order.** 0.4.3 made the time budget cover the most joined relations
    first and left this ("a `Table` carries no degree"). It carries its
    foreign keys, which give one: tables go by how many keys each declares or
    is pointed at by among the tables of the extract, fewest first, and among
    equals the last in catalog order, as before. What is kept stays in
    catalog order. A schema with no foreign keys loses what it lost before.
  - **Deliberately not done.** Choosing by size as well as by keys, to keep
    more tables: the model is better served by the tables the keys tie
    together than by more of them. Dropping one table's sample rows at a
    time, where all go at once: a tier is easier to say in the one line that
    reports it.
  - **Tests.** The characters `JSON.stringify` returns during the fit are
    counted: at most six times the extract's size for 400 tables of which 300
    go, where the old loop serialized 195 times its size.

- **T8.6: distinct values are counted under `COLLATE "C"`.** The statistics
  statement's `count(DISTINCT col::text)` is now
  `count(DISTINCT col::text COLLATE "C")`.
  - **Why.** Counting distinct values sorts them, and that is most of the
    statement, which is most of a large table's profile (864 ms of 1,023 ms
    on a 2-million-row, 30-column table). Under the database's collation the
    sort compares by a language's rules; under "C", by bytes. Measured on a
    500,000-row table of 30 columns, the statement inside `extract`, best of
    three warm runs: 668 ms to 470 ms in a `C.UTF-8` database, 797 ms to
    508 ms in one whose collation is ICU `en-US`. The 30 distinct counts are
    the same before and after, in both. The extract's share of the budget is
    54 s, so a run now reaches about half again as many large tables.
  - **The same counts.** A deterministic collation calls two values equal
    only when their bytes are, so the count does not depend on it. A column
    whose own collation is nondeterministic (one made case-insensitive with
    ICU, say) is the exception: there `'Active'` and `'active'` are one
    value. Such a column keeps its collation, so its count is what it was,
    and agrees with its list of values, which is drawn under it. The catalog
    says which they are (`pg_collation.collisdeterministic`, Postgres 12 and
    later). The mark travels from `readCatalog` to the statement inside
    `extract.ts` and is in nothing either returns to the rest of the code:
    not in a `Table`, the model's input, the snapshot or its fingerprint.
  - **Deliberately not done.** The list of values keeps the column's
    collation everywhere: it orders the list, and a list ordered by bytes
    would rewrite every `context/tables/` file of a database whose collation
    is not "C". The other sorts of the statement's kind, in `verify.ts`
    (`inconsistent_values`, the duplicate's `INTERSECT`), run once per claim,
    not once per relation, and were not measured as a cost. Reading each
    relation's sample once where two statements read it: that needs the
    visibility rule in SQL, in the code that keeps hidden values in the
    database, for a sixth of the time.

- **T9.1: accuracy measured against answer keys.** `eval/` holds an answer
  key for each of `fixture`, `clean`, `polymorph` and Pagila;
  `scripts/eval.mjs` (`npm run eval`) scores runs against one;
  `scripts/load-pagila.mjs` loads Pagila at the commit its key pins.
  - **Why.** Of the 370 tests before this task, two meet the model; the
    others need none or replace it with `test/canned.ts`, claims written by
    someone who knew the seeded problems, so they test everything after the
    model and nothing of it. The two live tests check
    words, recall only. No release could say how much of what it stated was
    true, or what it missed, as a number the next could be compared by.
  - **Keys are proven, not believed.** Every problem, fact, trap and premise
    carries a query written without dbtruth's code, returning one boolean,
    and the scorer runs them all before it scores; one that fails stops it.
    The tests run them on every Postgres CI runs, and check that the tool,
    given the key's own claims, measures every problem and fact at the key's
    status and states every trap (a trap the data rejects would test
    nothing). The fixture, clean and polymorph keys are `complete`: any
    finding they do not list is false. Pagila's is not: it lists one
    problem, 22 facts (the 18 declared keys, `payment`'s three keys that only
    its partitions declare, and `film.original_language_id`, which measures
    `empty`: all 1,000 rows are NULL) and two traps, where store and staff
    ids are both 1 and 2.
  - **What writing the keys measured about the tool**, each left as found:
    - `missing_key` on a view (`shipped_orders`) or a materialized view
      (`order_totals`) is measured `confirmed`: a finding, exit 2, for a
      relation that cannot have a key. The fixture key scores it false.
      Fixed by T9.3: rejected, from the catalog.
    - The schema fingerprint is not the same on every major version: from
      Postgres 16 `pg_get_viewdef` leaves the table off a single-table view's
      columns. A key lists one fingerprint per version it was proven on, and
      `check` after a major upgrade says the schema changed when it did not.
      Fixed by T9.4, below.
    - Weak evidence does not tell a trap from a fact on Pagila: the true
      `payment.staff_id -> staff.staff_id` fits 11 other columns, as the trap
      `-> store.store_id` does. A false `broken` carries no hedge at all.
    - The fixture's `events` is dead by the calendar since 2026-01-26 (its
      last date is 2025-10-28): a `dead_table` claim on it measures
      differently by the date of the run, so the key leaves it neutral.
  - **Pagila, pinned.** Commit `fc7a867` of `xzilla/pagila`, both files
    checked against their sha256, loaded into a new database. The dump needs
    Postgres 17 for three objects none of which a run reads (left out before
    17), and 18 for a virtual generated column (`STORED` before 18). It
    assigns its objects to a role `postgres`; where there is none the loader
    creates it without login and not a superuser, so the login event trigger
    `welcome_message`, which an event trigger's owner must be a superuser to
    hold, stays with whoever loads it. On Postgres 17 and later that trigger
    prints a notice on every connection to the database.
  - **Deliberately not done.** No threshold: a gate needs a baseline, and
    the baseline needs runs with a model, which this environment has no key
    for; no number of the model's accuracy is claimed until then. The prose
    of `context/README.md` and `ENTITIES.md`, where the audits found the
    false statements, is not scored: the scorer reads verdicts only. The
    live tests are unchanged. Every key but Pagila's is of a database the
    prompts were written against, and Pagila's lists one problem, so a
    finding it does not name is unjudged, not false. The scorer refuses a
    snapshot of another database, schema or major version, but cannot prove
    a run was of the very rows the proofs read: score a run where it was
    taken, soon after.

- **T9.2: the README is the short version; the rest is in `docs/`.** The
  README went from 900 lines to 135.
  - **Why.** It held setup in detail, 65 lines of error messages, the agent
    setup for three editors, CI, the Team tier, privacy, how it works, a full
    run's output and the development notes, all on the page a newcomer meets
    first and npm shows. What a newcomer needs, what it is, how to start and
    whether it is safe for their database, was there but under everything
    else.
  - **What the README keeps.** The title, badge and what it does; right
    after, in bold, that this is the short version and that everything else
    is in `docs/`, linked; the demo; the three steps, shorter; a quick start
    (the `.env`, `doctor` and the run, what it writes, the exit codes, that
    the model's summary can misstate the verdicts); what leaves the machine,
    in four points; a table of the pages; the license. Its links are absolute
    GitHub links, since npm shows the README without `docs/`.
  - **Where each section went.** Whole, in its order, its text unchanged:
    `docs/setup.md` (Quick start, Troubleshooting, Commands),
    `docs/agents.md` (Giving it to your agent), `docs/check-and-ci.md`
    (Keeping context true, CI, Team tier), `docs/privacy.md` (What it sends,
    and what it never does), `docs/how-it-works.md` (How it works, Output on
    the fixture, Tuning, What it does not do), `CONTRIBUTING.md`
    (Development); `docs/README.md` lists them. Four references to a section
    now on another page became links: "(next section)" under Giving it to
    your agent, "as under Giving it to your agent" in the quick start, and
    "(see How it works)" and "(see Giving it to your agent)" in two rows of
    the troubleshooting table. The license's link is absolute.
  - **Checks and tests that read the moved text.** Each reads the page its
    section moved to, with the same pattern (section 4.4 forbids rewriting a
    test unless a task changes what it tests; this one moves it). 49
    acceptance checks of 20 tasks read another file; 14 of them also lost the
    end of their pattern, a heading that is now on another page
    (`^## Giving it to your agent$` after Commands, for one): the section now
    ends its page, so the pattern allows less than it did. T9.1's README
    check lost `^## License` the same way. T8.1's and T8.4's README checks
    each spanned two pages, the quick start and a later section, and are now
    two checks each, the pattern cut where the second page begins
    (`readme-privacy`, `readme-limits`). The badge and T3.2's and T5.1's
    whole-file negatives (nothing "coming in 0.3.0" or "0.4.0") stay on the
    README; a test now applies them, with T7.1's (no 0.2.0 or 0.3.0) and
    "next release", to every page. In the tests, the troubleshooting table,
    the commands, the Team tier and How it works are read on their pages;
    the quick start's `.env` both in the README and in `docs/setup.md`;
    `init`'s next steps in `docs/setup.md`, the agent's setup in
    `docs/agents.md`, `check`'s example comment in `docs/check-and-ci.md`.
    Two tests were renamed for what they now read, and the seven checks of
    T1.4, T1.5, T5.1, T5.2 and T8.4 that name them name them anew: "every
    error the CLI can print has a row in the troubleshooting table of
    docs/setup.md", and "no page promises anything for a release it does not
    name, or for one already out", which now also ignores case: its sabotage
    wrote "Coming in 0.4.0" at the start of a sentence, and the
    case-sensitive pattern of T3.2 and T5.1 let it through.
  - **Deliberately not done.** No text was rewritten to be shorter on its
    page: the sections moved as they were, so nothing a check pinned
    changed, and each page can be edited on its own later. The links from
    elsewhere to a section of the README, such as the Action's, are not
    redirected; GitHub has no redirect for an anchor. The pages are not in
    the npm package, which ships the README alone.
- **T9.3: no key is missing where none can be.** A `missing_key` suspicion
  on a view or a materialized view is measured from the catalog as
  `canHavePrimaryKey 0`, its query naming the relation's `relkind`, and
  rejected. It was measured `hasPrimaryKey 0` and confirmed. A table,
  partitioned or not, is measured as before.
  - **Why.** The first finding of T9.1's keys. `measureMissingKey` read only
    whether the relation had a primary key, and a view or a materialized
    view never has one, because Postgres refuses it: on a copy of the
    fixture, `ALTER TABLE shipped_orders ADD PRIMARY KEY (id)` fails with
    "ALTER action ADD CONSTRAINT cannot be performed on relation", and so
    does the same on `order_totals`. A model that proposed the suspicion of
    either got a finding, and exit 2, for a key that cannot exist. Scored
    against `eval/fixture.json`, which lists every problem, the canned run
    with both claims added stated 9 as fact, 2 of them false (precision
    77.8%); now 7, none false (100.0%). The run with only the two claims
    exited 2 and now exits 0.
  - **Rejected, not unverifiable.** Prompt A defines the kind as "a table
    with no primary key". The catalog shows the relation is not a table
    (`pg_class.relkind` `v` or `m`) and cannot be given a key, so the
    measurement was taken, from what the extract read of the catalog and
    with no statement of its own, and it disproves the claim. That is what
    `rejected` says, as two views with different definitions are rejected
    as duplicates from the catalog. `unverifiable` says a measurement could not
    be taken (a timeout, the budget, an unknown name, no way to measure),
    and it would keep the claim in front of every reader: a relation's file
    prints a suspicion that is not rejected as "(inferred, not measured:
    ...)", prompt B lists the unverifiable suspicions among the README's
    open questions for a human, and `check` would report the claim "not
    measured" on every run, though no answer anyone gives could change it.
    A rejected suspicion is left out of the relation's file and of prompt
    B's files. The number is `canHavePrimaryKey`, not `hasPrimaryKey 0`
    beside a rejection, which would read as a key missing and not found
    missing.
  - **What `check` says of a snapshot from before.** A claim confirmed then
    and rejected now reads as improved on the first check after the
    upgrade. That fails only `--fail-on change`; the next full run writes
    the new verdict into the snapshot.
  - **Deliberately not done.** Prompt A is unchanged: the code measures,
    and a change to a prompt can be judged only by runs with a model, which
    this environment has no key for. Whether a view's rows are unique on
    some columns is not measured: the claim is of a key, and a key of the
    rows a view reads is a claim about the tables it reads. The other
    suspicions of a view are as they were: a dead view, a duplicate and
    inconsistent values are measured on its rows or its definition. The
    answer keys are unchanged; they already scored the claim false.
- **T9.4: view definitions fingerprinted as Postgres 16 prints them.**
  `schemaOf` hashes each view's and materialized view's definition through
  `printedSince16` in `snapshot.ts`, so a schema has one fingerprint on
  every major version from 12 to 18, and an upgrade of Postgres is not a
  change of schema.
  - **Why.** T9.1 found the fixture's fingerprint `sha256:1048d047...` on 12
    and 14 and `sha256:743c7029...` on 16 and 18. Before 16 a view's stored
    query held two placeholder relations, OLD and NEW, beside what it reads,
    and `pg_get_viewdef` qualified every column at its top level, even where
    it reads one relation: `SELECT orders.id ... FROM orders`, where 16
    prints `SELECT id ... FROM orders`. The placeholders show themselves: a
    table named `new`, read by a view made on 14, is printed `FROM new
    new_1`. After an upgrade `check` noted "the schema changed since the
    snapshot" when nothing had; a snapshot written against one version
    noted it on every check against another (a developer's 16 and a CI
    service's 14); and a key listed one fingerprint per version.
  - **Measured** on 12.22, 13.23, 14.25, 15.20, 16.16, 17.12 and 18.7, on 49
    view shapes, the fixture and Pagila (`test/fixtures/viewdefs.json` holds
    what 12, 14, 16 and 18 printed). 40 shapes print otherwise on 14 than on
    16, every one whose top level reads one relation: a table, a view, a
    subquery, a function, a VALUES list, a common table expression, with or
    without an alias. Joins, comma joins, LATERAL, set operations and a view
    with no FROM print alike on all seven. 13 prints as 12 but for
    `SIMILAR TO`, 15 as 14, and 16, 17 and 18 alike. A view carried over by
    a dump of 12 or 14 into 16, as `pg_upgrade` carries it, prints as 16
    prints its own but for an alias the dump keeps. Of Pagila's 11 views the
    3 that read one relation differ.
  - **Rewritten, not left out, and not left to `check`.** On a copy of the
    fixture on 14 and on 16, `shipped_orders` redefined from `'shipped'` to
    `'pending'` with the same columns: rewritten, one fingerprint on both
    versions and a new one for the redefined view; left out, one fingerprint
    on both and the same one after the redefinition, so `check` would never
    note a view whose meaning changed under the same columns; `check`
    naming the version change would keep two fingerprints, and a note on
    every check across two majors, not once after an upgrade.
  - **The rewrite.** Where the top level reads one relation and is no set
    operation, that relation's name, or its alias, is dropped before each
    column at the top level. Nested queries are left alone: every version
    qualifies inside them. So is a name before a function, a type or a
    collation, and whatever a literal or a quoted name holds. What 16 and
    later print comes back unchanged, which the test checks on every text
    of the measurement, so a fingerprint taken there does not move. Only
    the fingerprint's copy is rewritten: the model reads the definition as
    the server prints it, and the extract's size is counted on that.
  - **Once.** A snapshot written on Postgres 12 to 15 of a database with a
    view whose top level reads one relation gets a new fingerprint: the
    first `check` notes the schema changed, until `npx dbtruth` writes
    `context/` again. Measured with the fixture: 0.4.4's snapshot on 14,
    checked on 14 with this code, notes it; one written on 16 does not.
    `eval/fixture.json` keeps the fingerprint it listed for 16 and 18, now
    for all four versions CI runs, and Pagila's first holds on 12 and 14 too
    (its 25 proofs hold there).
  - **What stays different,** and neither comes from an upgrade: databases
    built apart from the same SQL on 12 or 13 and on 14 or later, where 14
    keeps the SQL-standard syntax of `TRIM`, `SUBSTRING`, `POSITION`,
    `OVERLAY`, `AT TIME ZONE` and `EXTRACT` (and from 14 `EXTRACT` is
    another function, returning `numeric` where `date_part` returns `double
    precision`, a column type the fingerprint reads anyway), and where 12
    calls another function than 13 and later for `SIMILAR TO`; and a table
    named `old` or `new` that a view made before 16 reads as `old_1` or
    `new_1`. Both are left: the first is a different stored view, not a
    different printing, and the second a name no one should need.
  - **Deliberately not done.** No version in the note: after an upgrade
    nothing is left to name, and what remains between databases built apart
    is not a printing difference. No rewrite of the SQL-standard syntax,
    which would need a list of functions per version and would equate
    `EXTRACT` with `date_part`, which differ. The snapshot's format is
    unchanged: the fingerprint is still a string over the same schema.
- **T9.5: a session the server ends mid-statement is reported in the
  server's words.** No `ROLLBACK` follows a statement the server answered by
  ending the session, and `lost()` keeps the server's reason.
  - **Why.** Integrating T9.3 and T9.4, a full acceptance run failed every
    T3.1 check and the next failed the `verify` gate of every task, each on
    T5.1's "a connection the server closes while the model answers stops the
    run with database connection lost": expected `terminating connection due
    to administrator command`, got `Connection terminated unexpectedly`. It
    is the T5.1 failure T9.2 recorded without a cause: the same test, in
    every one of those files. `pg_terminate_backend` returns before the
    server has ended the session. Ended while the client idles, the
    listener T5.1 added keeps the server's reason and the next statement
    throws it. Ended while the next statement already runs, the server's
    reason goes to that statement, and its `catch` sent `ROLLBACK` over the
    connection the server had just closed; the rollback failed in the
    driver's words, and those were thrown. Which of the two happens depends
    on the load of the machine, so the test passed alone and failed in a
    full run.
  - **Reproduced** without timing: a statement running `pg_sleep(30)`,
    ended by `pg_terminate_backend` from a second session once
    `pg_stat_activity` shows it active, failed 5 of 5 runs with the driver's
    words, without and with a bind parameter.
  - **The fix.** `endedSession(e)`: the statement's error carries a SQLSTATE
    of class `08` or `57`, not `57014`. Postgres ends the session with every
    one of those, so no transaction is left to roll back, and none is sent,
    in a statement's own transaction and in one with bind parameters alike.
    The statement's error is thrown, and `lost()` takes its reason over the
    driver's words for the socket closed after it, which the listener may
    have heard first. Green on Postgres 12, 14, 16 and 18.
  - **Deliberately not done.** The rollback's own failure is not caught:
    rule 4.4 forbids catching an error and dropping it, and a rollback that
    fails on a session the server did not end still says why. A driver
    error, with no SQLSTATE, still gets its rollback: the connection may be
    open, and its transaction with it. T5.1's test is unchanged: it was
    right, and it now passes under load.

## 0.5.0 (2026-12-18)

- **T10.6: release 0.5.0 prepared.** Version 0.5.0 in `package.json` and
  the lock (`npm version 0.5.0 --no-git-tag-version`: no tag). This section
  and the CHANGELOG's are dated the day they were prepared; the release
  workflow finds the section by `## 0.5.0 `, so a later release day only
  needs the date changed.
  - **What 0.5.0 was to be.** Phase 8 planned T8.2 (composite keys measured
    whole) and T8.3 (row level security detected) as 0.5.0, and two pages
    said "planned for 0.5.0". 0.5.0 is Phase 10 instead. The pages now say
    "planned, not built", the two T8.4 checks that pinned the old words
    follow them, and the CHANGELOG says what is not in this release.
  - **`docs/release-0.5.0.md`**, the draft of the release's notes: the
    behavior change and what to do about it first, then what is new, what
    is unchanged, upgrading, and what is not in it. The workflow writes the
    release from the CHANGELOG; the draft replaces that by an edit of the
    release. `test/readme.test.ts` checks its links and promises as it does
    every page's, but no longer asks the two indexes to list a release's
    notes: they are not a page to look up.
  - **Three older tasks, after the whole acceptance run.** T7.1's checks
    pinned the version to `0.4.x`; they now take any version. T3.2's check
    pinned the row for a missing key to its 0.4.x words ("because only a
    full run needs one"), which T10.3 made untrue (a run needs no key now):
    it now pins the new row's last sentence. T1.5 pins the order of the
    commands block, which T10.1 and T10.2 had broken by putting the two new
    lines second and third; they now come last, where it allows them.
  - **The license, checked, unchanged.** `LICENSE` (PolyForm Shield
    License 1.0.0), `package.json` and the lock (`PolyForm-Shield-1.0.0`),
    the README (that license, and MIT up to and including 0.4.0) and
    `NOTICE` (the MIT notice) agree.
  - **Not done here.** Publishing, the tag and the release are the
    maintainer's. Section 5.5's manual acceptance needs a key: no run of
    0.5.0 has been made against the model, so how much less the default
    finds without values is not measured.

- **T10.5: `SECURITY.md`, the README, and trying it without a database.**
  - **`SECURITY.md`**, each statement checked against the code: what the
    first request carries by default (the extract without samples, field by
    field) and with `--with-samples` (the limits in `config.ts`), what the
    second carries, the headers the SDK adds, what is never sent; no
    telemetry (no `fetch` or HTTP client in `src/`, the two imports
    `test/structure.test.ts` pins); no install script among the 25 packages
    the lockfile installs at run time; provenance, seen on 0.4.5 with
    `npm view dbtruth@0.4.5 dist.attestations`; the read-only guarantees.
    `test/readme.test.ts` pins the dependency names, the package count, the
    absence of install scripts and the limits to `package.json`,
    `package-lock.json` and `config.ts`, and checks its links as it does
    every page's.
  - **The README.** The box under the demo replaces the section "What
    leaves your machine" further down, and adds `--dry-run` and the run
    without a key. The key is no longer a need in the three steps. The
    paragraph on Windows, Git Bash, Cursor and VS Code is one line with a
    link; what was only in it (approving the server, how to see it works)
    moved to `docs/agents.md`. "Try it without your own database": clone,
    `docker compose up -d --wait`, `npx -y dbtruth@latest` on the fixture.
  - **The three commands, run by hand** from a fresh clone: the compose
    file came up healthy in 7 s; `npx -y dbtruth@latest` inside the clone
    ran the package from the registry, not the clone (0.4.5, which stops
    for the key: the section describes 0.5.0); the packed package without a
    key wrote the 11 table files and exited 0, and its `--dry-run` file holds
    no `canary-pii`.
  - **Deliberately not done.** No `dbtruth demo` command: proposed, not
    built, since it needs Docker as the three commands do. The section does
    not promise the fixture's planted problems without a key: none is a
    declared join. The reporting address is a placeholder,
    `security-contact@example.com`, for the maintainer to replace.

- **T10.4: a role that can only read.** `docs/setup.md` gains "A role that
  can only read", SQL to paste, and the read-only warning ends with a link
  to it.
  - **Why.** The warning said what was wrong and, in words, what to do; a
    newcomer needs the statements.
  - **The SQL** creates `dbtruth_ro` with `LOGIN`, `CONNECT` on the
    database, `USAGE` on `public`, `SELECT` on all its tables (views and
    materialized views included) and the default privileges `FOR ROLE
    app_owner`, since default privileges apply only to what the role named
    creates. Tested as it stands in the page: `test/doctor.test.ts` reads the
    block, runs it on a copy of `fixture_template` under a role name of its
    own, and `doctor` as that role is ready, reads all 11 relations, and a
    table the owner makes afterwards is the 12th readable. The role is
    dropped after the copy, since roles belong to the server.
  - **The link** is a constant in `safety.ts`, the only module that prints
    the warning; `test/readme.test.ts` now checks that every documentation
    link `src/` prints names a heading the page has.
  - **Deliberately not done.** No `ALTER ROLE ... SET
    default_transaction_read_only`: a session can set it back, so it adds no
    guarantee beyond the grants. No `REVOKE CREATE ON SCHEMA public FROM
    PUBLIC` in the block: it changes every role's rights on Postgres 14 and
    older, so the page names it and leaves it to the reader.

- **T10.3: a run without an API key.** With no `ANTHROPIC_API_KEY` in the
  settings, as `doctor` judges it, and no injected transport, the run makes
  no request and does not stop.
  - **Why.** A paid key was the price of seeing anything at all, and of a
    snapshot for `check`, which itself needs none.
  - **What it measures.** `declaredClaims()` in `contextualize.ts`: every
    join a declared foreign key makes, basis `stated`, confidence 1, as
    prompt A is told to propose them, through `claimsSchema` like a model's
    reply. Verify, the verdicts, the per-table files and the snapshot are
    any run's. `write()` takes no model and renders only the per-table
    files. The extract is not trimmed to the model's input, since nothing is
    sent: a schema over the ceiling keeps every relation.
  - **What it cannot.** Prompt A is where joins come from: a join the schema
    does not declare, the main thing dbtruth finds, a suspicion, an entity,
    and what a table is for need the model. Said on stderr before measuring,
    and in three lines after the summary: written, not written and why, how
    to get the rest.
  - **Exit codes.** Unchanged in meaning: 2 when a measured join is broken
    (a `NOT VALID` foreign key with orphans, in the tests), 0 otherwise, 1
    only when the run could not run. A key that is set and rejected is still
    1: it is a setup to fix, not a missing key.
  - **Tests changed with this behavior.** `test/integration.test.ts`, "the
    CLI exits 1 with a clear message when no API key can be resolved, before
    touching the database", is now "the CLI with no API key does not stop for
    it": the same setup, a URL where nothing listens, and the run fails on
    the database instead. `test/cli.test.ts`, "--dotenv reads the file it
    names", expected the run to stop for want of a key; it now stops on that
    URL. `doctor`'s note for a missing key says what a run does without one.
  - **Deliberately not done.** A run with only `ANTHROPIC_AUTH_TOKEN` set,
    which the SDK would have used and dbtruth never documented, now runs
    without a model; `doctor` already said `no API key` for it. A keyless
    run in a repository whose `context/` came from a run with a key
    replaces it with the smaller one and removes `README.md` and
    `ENTITIES.md`, as any run removes what it does not write again; it is
    not refused, and git shows the change before it is committed. Composite
    foreign keys are claimed one column pair at a time, as the extract lists
    them and as a model's claims are measured (T8.2 is not built).

- **T10.2: `--dry-run`, the request written and nothing sent.** It runs as
  a run does up to the first request, writes that request's body as JSON
  and returns 0.
  - **Why.** "What does it send?" is answered best by the thing itself, and
    the person asking may not have a key yet.
  - **One builder.** `requestBody()` in `model.ts` builds the body from the
    prompt's name and its input with the same `body()` and `firstMessages()`
    the SDK transport and `ask()` use, so the file cannot drift from what is
    sent; `test/sent.test.ts` compares the file with the body the stand-in
    API received from a real run, equal but for the SDK's `"stream": true`.
    The SDK's headers are not in the file; `docs/privacy.md` names them, read
    in the SDK's `detect-platform.js` and `client.js`.
  - **What a dry run does not do.** No model is created, so no key check and
    no key; it still connects, proves read-only and reads the database, since
    the body describes it. It writes the one file and nothing under
    `context/` else, prints the disclosure line with `Would send to`, and a
    line naming the file. `--dry-run=` with an empty value is a dry run to
    the default file, never a run that sends.
  - **Deliberately not done.** The second request, prompt B's, is not
    written: it is made from the model's reply to the first. `docs/privacy.md`
    says what it carries instead, from `fitForWriter`'s input, `Verified`.
    The file is not added to `persist`'s list of files a run clears, so a
    later run leaves it: it is the user's, and `docs/setup.md` says not to
    commit it.

- **T10.1: no values sent unless asked for.** The full run's default is what
  `--no-samples` was: schema and per-column statistics, no sample rows and
  no value lists. `--with-samples` sends what the default sent.
  - **Why.** The maintainer's request of 2026-12-18: the objection to trying
    dbtruth is sending a database's data to a third party, and the safe
    choice should be the one a person gets without reading anything.
  - **What the flags do.** `--with-samples` reads the value lists and sample
    rows as before; `--reveal` adds to what it sends, and without it the
    disclosure line says `--reveal ignored`, as it did with `--no-samples`.
    `--no-samples` is accepted and prints a note that it changes nothing;
    given with `--with-samples` it is refused by commander as a
    contradiction, before anything connects. The disclosure line now says
    `no sample rows and no lists of values`, or names the values and rows
    sent. `run()` still takes `samples` as a required option, so every test
    that calls it states what it sends; only the command line has a default.
  - **What it costs.** The model sees no values: no inconsistent spellings
    (`inconsistent_values` suspicions), no branch values of a polymorphic
    reference, no `when` conditions. What it proposes is measured as before.
    Not measured with a model: no key was available (section 5.5's
    acceptance for 0.5.0 is blocked for the same reason), so how much less a
    default run finds on the answer keys of T9.1 is unknown until it runs.
  - **Tested** in `test/sent.test.ts`, the CLI against a stand-in for the API
    on a local port that records each request: the request itself carries no
    `values` and no sample rows by default, both with `--with-samples`, and
    the canary in none. Not in `run()`'s tests, which all pass `samples`.
  - **Deliberately not done.** `--reveal` does not turn `--with-samples` on:
    a flag that sends every table's sample rows should be given by name.
    `years`, the years a hidden date column spans, is still sent by default:
    it is a statistic the model was always given, and `docs/privacy.md` and
    `SECURITY.md` name it.

- **T9.6: a connection that crosses the network in plain text is named.**
  `connect()` warns when the connection is not encrypted, the server is not
  on this machine, and nothing said a plain connection is meant; `doctor`
  fails it.
  - **Why.** The security review of 2026-12-13. `pg` encrypts only when the
    URL or `PGSSLMODE` asks it to (`psql` tries TLS first), the URL the README
    shows has no `sslmode`, and nothing said so: to a server that admits a
    plain connection, the password and every sampled row crossed the network
    as plain text while `doctor` printed every check ok. Measured with pg
    8.23: a URL without `sslmode` and no `PGSSLMODE` leaves `client.ssl`
    false, and a connection that asked for TLS from a server without it fails
    with `The server does not support SSL connections`: pg never falls back,
    `sslmode=prefer` included (it is an alias of `verify-full` in pg 8, and
    with `uselibpqcompat` it still requires TLS). So `client.ssl` after a
    successful connect says whether the connection is encrypted.
  - **The rule.** `plainTextAcrossNetwork(host, encrypted, url, pgsslmode)`:
    not encrypted; the host not this machine (`localhost`, `127.0.0.0/8`,
    `::1` with or without brackets, a Unix socket's directory); and neither
    the URL's own `sslmode` parameter nor `PGSSLMODE` is `disable`. A URL the
    WHATWG parser cannot read names no `sslmode`, so such a connection is
    warned of: the safe side. The host is matched as syntax, a hostname or an
    address, never as a meaning.
  - **What each command does.** `dbtruth`, `check` and `mcp` print
    `WARNING: ...` on stderr, before anything is read, and go on: a setup
    that ran before still runs. `doctor` prints it as `FAIL` after `connected
    to` and exits 1, since it is the check that says what to fix. The message
    names no host, user or database. The Action runs `check`, so a job is
    warned and not failed.
  - **Tested** through `test/wire.ts`' proxy listening on this machine's own
    outward IPv4 address, which the client cannot tell from a server
    elsewhere; every existing test, on `localhost`, sees no warning. The test
    database's published port did not answer on that address in this
    container, the proxy's listener did.
  - **Deliberately not done.** Nothing is refused: a plain connection on a
    private network is a choice, and `sslmode=disable` states it. The
    certificate is not checked beyond what pg does for the `sslmode` given:
    `no-verify` is encrypted, and not warned of. Before connecting nothing can
    be told, since the driver decides from the URL and `PGSSLMODE`, so the
    password of a warned connection has crossed already; the warning says so.

## 0.5.1 (2026-12-19)

- **T10.8: release 0.5.1 prepared.** 0.5.0 was published to npm at 15:10
  UTC on 2026-12-19, before T10.7 was merged, so T10.7's fixes ship in
  0.5.1, with T11.1 (`--claims`) and T11.2 (the README's comparison).
  Version 0.5.1 in `package.json` and the lock, no tag. T10.7's CHANGELOG
  lines move from the 0.5.0 section to the 0.5.1 section, which takes the
  place of "Unreleased" there, and its NOTES entry moves here, the section
  once called "Unreleased (after 0.5.0)".
  - **Checks changed with this release.** T10.6's `version` check pinned
    `package.json` to 0.5.0, and its `changelog` check pinned 0.5.0's to
    the first section of the CHANGELOG. Both were true of 0.5.0's
    preparation and stop being true once a later release is prepared:
    the version check now takes any 0.5.x, and the changelog check takes
    0.5.0's section wherever it falls in the file, its contents pinned as
    before. T10.7's `notes` and `changelog` checks, and T11.1's and
    T11.2's, which looked under "Unreleased", now look under 0.5.1.
  - **Deliberately not done.** Publishing, the tag and the release are
    the maintainer's. `docs/release-0.5.0.md` stays as 0.5.0's notes, and
    0.5.1 gets none of its own: the workflow writes the release from the
    CHANGELOG section.

- **T10.7: what the 0.5.0 live acceptance on Pagila found.** The packed
  0.5.0, run on Pagila (Postgres 18, the pinned commit) without a key,
  `--dry-run`, `--with-samples`, `check`, `mcp`, the read-only role and
  the TLS warning, found two things; everything else held.
  - **A key declared on partitions was not measured without a model.**
    Pagila declares `payment`'s three foreign keys (to `customer`, `rental`
    and `staff`) on 6 of its 8 partitions and not on `payment`, and the
    extract folds partitions into their parent, keeping only how many of
    them declare keys (`withLocalForeignKeys`). The run without a key
    claims only the parent's own keys, so it said "the 19 joins the
    schema's foreign keys declare" where Pagila declares 22, and T10.3's
    A1 ("every declared foreign key measured") did not hold there;
    `npm run eval` on `eval/pagila.json` found 19 of 22 facts. A partitioned
    table now carries `partitionForeignKeys`: the keys its partitions, at
    any depth, declare and it does not, one per column pair, each with how
    many partitions declare it. The run without a key claims each as a
    stated join of the partitioned table, with that count in its reason,
    and measures it over every partition, as any join of the table; a key
    that points at a partition, which no claim can name, is left out.
    Prompt A gets the same field and is told to propose each as stated.
    After: 22 joins, 21 confirmed and 1 empty, `eval` 22 of 22 facts,
    precision 100%.
  - **Prompt A described what 0.5.0 no longer sends.** It said the model
    receives "a few sample rows per relation" and, for categorical
    columns, a "values" list, which since T10.1 come only with
    `--with-samples`. It now says that values are sent only when the person
    running the tool allows it, and that empty samples and no lists are
    that setting, not a fact about the data.
  - **Why.** Section 5.5 calls anything false a blocker; the line on the
    number of declared joins was false on Pagila, and the prompt told the
    model of input it did not get.
  - **The fingerprint does not move.** `partitionForeignKeys` is not in
    `schemaOnly`, which the snapshot's fingerprint is taken over, so
    `eval/pagila.json`'s two fingerprints and every snapshot written
    before still match: a key on a partition never moved it, and still
    does not.
  - **Deliberately not done.** `withLocalForeignKeys` keeps its meaning
    (partitions directly under the table); the tables' files and `mcp`'s
    `describe_table` do not list `partitionForeignKeys`, as the joins they
    make are listed with their measurements. Section 5.5's run with a
    model still needs a key.

- **T11.1: no API key, the user's coding agent as the model (`--claims`).**
  - **What.** `npx dbtruth --claims <file>` reads the answer to the request
    `--dry-run` writes from a file the user's own coding agent wrote, and
    measures it in place of asking the API. The file is read as untrusted
    input before anything connects, through `readInputFile` in
    `snapshot.ts` (the snapshot's kind and size checks, now shared), and
    validated by `validate` in `model.ts`, the same function that checks
    the API's reply, against `claimsSchema` of the tables the run read. No
    request is made, with a key or without. The skill holds the four steps.
  - **Why.** A Claude Pro or Max plan includes no API key, and the key was
    still the price of every join no foreign key declares, every suspicion
    and every table's purpose. Most people who try dbtruth run a capable
    model already, in their agent. Its answer is trusted no more than the
    API's: the code measures every claim, and R8 holds, since an identifier
    in the file is used only once it is found in the catalog.
  - **Tests changed with this behavior.** The two keyless tests in
    `test/sent.test.ts` expect a fourth closing line (how to do this with no
    key, linked). `doctor`'s missing-key note names `--claims`, and
    `test/doctor.test.ts` pins its new words.
  - **Deliberately not done.** dbtruth does not call the agent's model:
    that would need its SDK or a network route R9 does not allow, so the
    agent runs the steps. `README.md` and `ENTITIES.md` are not written from
    a file: prompt B takes `Verified`, which exists only after the
    measurement, so a second agent round trip would be needed; the per-table
    files carry each table's purpose already. A file that does not validate
    is not sent back for a second try, as the API's reply is: the agent is
    told what is wrong and can write it again. Declared foreign keys the
    answer leaves out are not added: the file is the claims, as the API's
    reply is. The prompts are unchanged.

- **T11.2: how dbtruth differs from Schemap and semlayer, in the README.**
  A short section, from those projects' own READMEs and dated December 2026:
  they infer undeclared joins from naming conventions or give each a
  confidence; dbtruth measures each on the rows and keeps measuring in CI.
  It names where either fits better. The opening links it and says no key
  is needed to start; the README stays under 200 lines.
  - **Deliberately not done.** No benchmark against them: none was run, so
    none is claimed.

## 0.6.0 (2026-12-21)

- **T11.6: release 0.6.0 prepared.** The release workflow was run for 0.6.0
  and stopped at its first step, "package.json on main is not 0.6.0": main
  was still 0.5.2, which npm has. The workflow publishes only the version
  `package.json` names, so a release needs the version raised first. Version
  0.6.0 in `package.json` and the lock, no tag; the CHANGELOG's and NOTES'
  "Unreleased" sections become 0.6.0.
  - **Why a minor and not a patch.** Three of the six changes are not patch
    shaped: `dbtruth mcp` no longer sends values by default, which changes
    what an agent already connected to the server receives; a relation that
    row level security filters stops being reported as a confirmed dead
    table and becomes `unverifiable`, so a verdict a person may have acted
    on changes; and a database that declares a composite foreign key sees
    its schema fingerprint move once, since its description was wrong
    before.
  - **Checks changed with this release.** T10.6's and T10.8's `version`
    checks took any 0.5.x and now take any 0.x, as T11.4's did. T11.4's
    `version` check pinned 0.5.2 exactly and now takes any 0.x; its
    `changelog` check allowed only an "Unreleased" section above 0.5.2 and
    now allows any sections, as T10.8's did after 0.5.2 was cut. The
    `changelog` checks of T8.2, T8.3, T8.8, T8.10 and T11.5 looked under
    "Unreleased" and now look under 0.6.0.
  - **Deliberately not done.** No `docs/release-0.6.0.md`. 0.5.0 has one
    because its behaviour change needed more words than a changelog section
    gives; the workflow fills the GitHub release from the CHANGELOG section
    either way, and this release's section says what changed.
  - **Deliberately not done.** Publishing, the tag and the release are the
    maintainer's: run the release workflow with 0.6.0 once this is merged.

- **T11.5: `describe_table` sends no values by default, and `--hide
  table.column`.**
  - **What.** `dbtruth mcp`'s `describe_table` extracted with `samples:
    true` on every call, so it listed the values of categorical columns
    whatever the person who added the server chose; a full run sends none
    without `--with-samples`. It now extracts as a full run does by default,
    names, types, counts and rates, and lists value lists only when the
    server was started with `dbtruth mcp --with-samples`. The tool's
    description says which. Sample rows are still never read through it.
    `--hide table.column` (or `schema.table.column`), repeatable, on the
    full run, `check` and `mcp`: the column is never visible, whatever
    categorical counts, `--reveal` or a declared non-text key would say. So
    no value list, no sample cell, no year range (not even computed), no
    condition counted on it (verify's existing rule, since it is not
    visible), and no dead-table age from it, since its newest value is a
    value (R3). `Column` carries `hidden: true` so the model and
    `describe_table` see that it was hidden on purpose. The run names the
    hidden columns in its disclosure line, warns on stderr of a name that
    matches nothing, and writes the list, as given and sorted, into
    `snapshot.json` as `hidden`; `check` hides those and its own `--hide`.
  - **Why.** Asked for in the project thread: an agent through MCP saw more
    than a person running the CLI. And the categorical rule is a rule about
    counts, so a column with few values can still be sensitive (a
    diagnosis, a customer's status); `--reveal` could only add columns.
  - **The opt-in is the server's flag, not a tool argument.** An argument
    would let the agent decide what it is shown. Only `--with-samples`
    after `mcp` counts; one before it is the full run's. `--hide` given
    before and after a subcommand's name is taken from both, since hiding
    more is never the wrong way to fail.
  - **Snapshot.** `hidden` is optional: a snapshot without it hid nothing,
    and older readers drop the key, so `SNAPSHOT_FORMAT` stays 1. Written
    only when something was hidden, so a run without `--hide` writes the
    same file it did. A pull request can delete it, which is why `check`
    and the CI that runs it take `--hide` as well.
  - **Tests changed with this behavior.** `test/mcp.test.ts`: "describe_table
    gives a full run's key, size and allowed values" now starts its server
    with `--with-samples`, and allows the `hidden` key in a column. The
    session helper and `fullRun` take what the server shows and what a run
    hides. No assertion was loosened.
  - **Deliberately not done.** No `--reveal` for `mcp`: nobody asked, and it
    would widen what an agent sees. No `DBTRUTH_HIDE` variable in `.env`:
    the flag in the server's command and in CI is where a person sees it.
    Null rate, distinct count and longest length of a hidden column are
    still sent: they are counts, as for every hidden column. A join on a
    hidden column is still measured; its numbers are counts.
  - **Checks changed with this task.** T11.4's `changelog` check held 0.5.2's
    section first; it now allows one "Unreleased" section before it, as
    T10.8's did for 0.5.1.

## 0.5.2 (2026-12-19)

- **T11.4: release 0.5.2 prepared.** The release workflow was run three
  times for 0.5.2 and 0.5.3 after T11.3 merged, and each run stopped at its
  first step, "package.json on main is not <version>": main was still
  0.5.1, which npm had from 19:48 UTC. The workflow publishes only the
  version `package.json` names, so a release needs the version raised
  first. Version 0.5.2 in `package.json` and the lock, no tag; the
  CHANGELOG's and NOTES' "Unreleased" sections become 0.5.2.
  - **Checks changed with this release.** T10.8's `version` check pinned
    0.5.1; it now takes any 0.5.x, as T10.6's does. T10.8's `changelog`
    check allowed only an "Unreleased" section above 0.5.1; it now allows
    any sections. T11.3's `changelog` check looked under "Unreleased", and
    now looks under 0.5.2.
  - **Deliberately not done.** Publishing, the tag and the release are the
    maintainer's: run the release workflow with 0.5.2 once this is merged.

- **T11.3: a join's orphans, the source sampled row by row, the target read
  whole.**
  - **What.** A join's source rows are sampled with `TABLESAMPLE BERNOULLI`
    (`joinSampleMethod` in `config.ts`, "bernoulli"), where they were
    sampled with `SYSTEM`. The orphans are counted by one statement: the
    sampled column kept once (`WITH f AS MATERIALIZED`), then
    `(SELECT count(*) FROM f o WHERE o.v IS NOT NULL AND NOT EXISTS (SELECT
    1 FROM <target> t WHERE t.<key> = o.v))`, against the whole target; hits
    are the non-null rows less the orphans. It replaces the two forms there
    were: `EXISTS` inside `count(*) FILTER` where the target column led its
    primary key, and a `LEFT JOIN` to the target's `DISTINCT` values where it
    did not. The ends (`orphans_above`, `orphans_below`) are counted where
    they were. The weighing reads the same rows, with the same method and
    seed. The snapshot records `joinSampleMethod`; `check` measures a
    snapshot without it with `system`, as it was written, and does not list
    it among the settings that differ, since no flag sets it.
  - **Why.** `SYSTEM` keeps whole pages, so orphans from one bad import,
    which sit together, are in a sample all together or not at all. On a
    copy of the fixture with 200,000 rows and 10% orphans in one block,
    ten seeds gave hit rates from 0.857 to 1.000 with `SYSTEM` and from
    0.894 to 0.904 with `BERNOULLI` (`test/orphans.test.ts`). The target was
    already read whole in both forms; the test now pins it, since a target
    sampled too would call most values orphans (1,833 of 2,021 under the
    sabotage).
  - **The plan, measured on Postgres 16.** The same `NOT EXISTS` inside
    `count(*) FILTER` is a subplan the planner runs once per row: against a
    target column without an index, a scan of the target for each sampled
    row (200,000 parents, 50,000 sampled rows: did not finish in two
    minutes). In the `WHERE` of a statement over the materialized sample it
    is a hash anti join, 80 to 100 ms on the same tables, with or without an
    index; with one the planner may probe it instead. That is why the
    sample is materialized: it is read once, and both counts come from it.
  - **Cost.** `BERNOULLI` decides row by row, so it reads every page of the
    table, as a full scan does, where `SYSTEM` read about one page in
    (rows / sampleRows). On a large table a join now costs about a
    sequential scan of its source, within the same statement timeout and
    budget, which still skip it when it is too slow.
  - **Tests changed with this behavior.** `test/verify.test.ts`: the fake
    answers give `orphans` where they gave `hits`; the statement's shape
    (the materialized sample, `NOT EXISTS`, the ends' `f.v`), the text
    fallback (`t."id"::text = o.v::text`), the method in the sampled source
    (`BERNOULLI`) and the alias of a branch's rows (`s`) are the new ones.
    `test/joins.test.ts`: a kept query rerun by hand returns `orphans`, and
    the ends' statement returns `orphans` where it returned `hits` (still
    no value). `test/mcp.test.ts`: the query starts with the `WITH`.
    `test/remeasure.test.ts`: a sampled snapshot's query uses `BERNOULLI`;
    the text fallback is matched on the comparison. `test/snapshot.test.ts`:
    `measuredWith` holds `joinSampleMethod`.
  - **A check changed with this task.** T10.8's `changelog` check held
    0.5.1's section first in the CHANGELOG, under its title alone. The
    section this change adds, "Unreleased", now comes first, so the check
    allows that one section before 0.5.1's, and still nothing else: 0.5.1
    stays the newest release. Each line still matches one way only, so the
    pattern does not backtrack (T10.8, iteration 1).
  - **Deliberately not done.** The other samples keep `SYSTEM`: a table's
    statistics and value lists, which a page at a time serves as well and
    more cheaply, and the duplicate and inconsistent-value suspicions,
    which are not about rare rows that sit together. No flag sets the
    method: it is not a number, and a choice between a stable rate and a
    cheaper read is not one a run should make differently from the
    snapshot it is checked against. `BERNOULLI` is not given a smaller
    share to save reading: it reads every page whatever its share.
- **T8.7: `--dry-run` prints the request instead of sending it.** The flag
  builds the contextualize request exactly as a run does and writes it to
  stdout. No model is created, so no API key is read and no request is made;
  no file is written; the run exits `0`.
  - **Why.** The README's longest section says what leaves the machine: the
    visibility rule, `"[hidden]"` for everything else, nothing else sent. It
    is the product's foundation and it was the one claim a user could not
    check, because every path that built the request also sent it. Checking
    it meant reading `extract.ts` or writing a harness around `run()` with an
    injected transport. Now it is one command, answered against the user's
    own database, before they have a key. `doctor` does not cover this: it
    says whether a run could work, never what the run would carry.
  - **One serialization, not two.** What is printed is `JSON.stringify` of
    the same `Extract` that `model.ask()` serializes, from the same place in
    the same call chain, after `fitToContext`. A flag that built its own copy
    could drift from the real request and the claim would become a lie, so an
    integration test records a real offline run's user message and asserts
    the dry run's stdout equals it byte for byte.
  - **Where it stops.** After the disclosure line, before contextualize. So
    the read-only proof, the catalog, the extract, the reveal warnings, the
    input-limit reduction and the disclosure all happen exactly as in a run:
    what is printed has been through every step that shapes it.
  - **Deliberately not done.** `--json` asks for the `Verified` object, which
    a dry run never builds. It is accepted, one line on stderr says the JSON
    on stdout is the request rather than the analysis, and it is otherwise
    ignored, the idiom `--no-samples` already uses for `--reveal`; making the
    two flags mutually exclusive would fail a run for a combination that has
    an obvious meaning. There is no dry run for the write prompt: its input
    is the analysis, which does not exist until the database has been
    measured and the first call has been paid for, so a flag that printed it
    would have to spend what the flag exists to avoid.

- **T8.2: a foreign key over more than one column is measured whole.** A key
  keeps its columns together from the catalog to the measurement: one entry
  per constraint with `columns` and `refColumns`, and a relationship whose
  `column` may be a list on each side. The statement matches the whole tuple.
  - **Why.** `listKeys` split a key over two columns into one entry per
    column, and a relationship was a pair of single columns everywhere, so a
    pair of values no row of the target holds was counted as matched when
    each value alone was held by some row. The new `composite` fixture is
    exactly that case: `visits.(country, region_code)` is 75 of 100, while
    `visits.country` is 110 of 110 and `visits.region_code` is 100 of 100.
    Up to 0.4.5 a broken two-column key was reported as two confirmed joins
    and passed `check`, which is the one thing this tool exists not to do.
  - **A null in any key column is not an orphan.** Postgres's own default,
    `MATCH SIMPLE`, takes a key with a null in any of its columns for
    satisfied. Such rows leave `total` and are counted as `nulls`, as a null
    single column already was; `orphans` is then only the rows whose whole
    key the target does not hold.
  - **What a snapshot from 0.4.x sees.** Nothing moves for a key over one
    column, by construction and by test: its claim is still a bare string,
    its id is still `t.c->u.d`, and its statement is still word for word what
    0.4.x sent, down to `count(f."customer_id") AS total`. A list of one
    column spells and keys identically to the bare name, so neither form
    splits a claim in two. The schema fingerprint is taken over a
    serialization that keeps the old spelling for a key over one column, so
    a database with no composite key fingerprints as it did and its snapshot
    checks unchanged; `test/fixtures/snapshot-0.4.json` is a real snapshot
    written before this change and a test checks it against the fixture. A
    database that does declare a composite key sees its fingerprint move
    once, and one `check` report a schema change: its description was wrong
    before, and correcting it is the point.
  - **Weighing stays single-column.** A join confirmed on inference is
    weighed against other dense integer keys by comparing one column's
    lowest and highest value with their ranges (T2.2). A key over more than
    one column has no one range, and a coincidence would need every column of
    the tuple to land inside another key at once, so such a join is not
    weighed and carries no `candidates` or `alsoFits`.
  - **Deliberately not done.** A claim whose sides name a different number of
    columns is not an error that stops a run: verify returns it
    `unverifiable` with the reason, as it does for a column the catalog does
    not have, and only `measure_join` refuses it, because a tool call is a
    question a caller can ask again. The orphan split (`orphansAbove`,
    `orphansBelow`) is still only for a single integer column, for the same
    reason weighing is. Nothing orders the columns for the model: a key is
    sent in the catalog's order and claimed in it.

- **T8.8: a small partition is sampled, not gambled on.** A partitioned parent
  is no longer sampled by naming the parent. Its leaves are sampled one by
  one: a leaf of at most `sampleWholeLeafMaxPages` pages is read whole, the
  rest get `TABLESAMPLE SYSTEM` at the percentage the parent's estimate gives,
  and the whole ones come first in the `UNION ALL` so a `LIMIT` that cuts takes
  from the sampled share.
  - **Why.** Reported by a reader of the Reddit thread and reproduced before a
    line was changed. Naming the parent pushes one percentage over every leaf,
    and `SYSTEM` picks whole pages, so a one-page leaf returns all 50 of its
    rows or none of them. On the new `skew` fixture, 200,000 rows reading
    `shipped` beside a 50-row leaf holding the only `SHIPPED`, the ten seeds 1
    to 10 saw two distinct values three times and one value seven times: the
    `inconsistent_values` finding was lost on seven of ten, the same way on
    every rerun, because the seed is fixed. The default seed was one of the
    three that caught it, which is why no test ever failed. The rows from the
    small leaf were 50 or 0 and never between, which is the lottery in data.
  - **What it costs.** Only a partition tree changes. A plain relation's
    statement is byte for byte what it was, pinned by a test: sampling begins
    above `sampleRows`, and a relation that big has pages in proportion, so
    its percentage over its own pages was never the problem. For a tree, the
    extra read is the small leaves, which are small by definition: at the
    default threshold, 32 pages is 256 kB. Measured on the fixture, `SYSTEM`
    over the parent took 7.0 ms, `BERNOULLI` over it 9.6 ms and a full scan
    44.6 ms; the fix reads the 1,274-page leaf by `SYSTEM` as before and the
    one-page leaf whole.
  - **Why not BERNOULLI.** It was the first suggestion and it does fix the
    correctness: over the same ten seeds it returned 9 to 17 rows from the
    small leaf and never zero. But it samples rows, so it reads every page of
    whatever it is applied to, and its cost against `SYSTEM` grows as 1/p: at
    25% four times the I/O, at 1% on a five-million-row tree a hundred times.
    Reading only the small leaves whole buys the same correctness for a few
    pages, and the large leaves keep the sampling they had.
  - **Deliberately not done.** A tree of more than `sampleMaxLeafBranches`
    leaves is still sampled over the parent, and keeps the lottery: a thousand
    branches cost more to plan than the sample costs to read. A tree that
    large is a known limit, not a solved case. Nothing about a leaf was added
    to `Table`: the model is shown the tree as one relation, as since 0.1.1,
    and the snapshot lists one relation too, so the fingerprint does not move.
    The statement a verdict carries does name the leaves it sampled, because
    that is the query a human reruns (R7).

- **T8.3: a relation row level security filters is not measured.** The catalog
  says whether a policy filters each relation for the connected role, and no
  measurement is taken over one: the claim comes back `unverifiable` with the
  reason, `doctor` counts them before a run, and the summary repeats the count.
  - **Why.** A filtered role sees only the rows its policies allow, so a table
    counts 0 rows and a join finds no match. Both were reported as findings
    about the data: on the new `rls` fixture, `tickets` holds 300 rows and
    `tenant_blind` sees none, and up to 0.4.5 that was a **confirmed dead
    table** with `count: 0`, beside a rejected join out of it. Asked for by a
    reader of the Reddit thread in the same words the task already used, which
    is some evidence the diagnosis was right.
  - **The three bypasses.** A superuser, a role with `BYPASSRLS`, and the
    owner of a relation that does not `FORCE ROW LEVEL SECURITY`. The third is
    the one easy to get wrong, so the fixture holds both: `tickets_owner` owns
    `tickets`, which does not force it, and sees all 300 rows; it owns
    `forced`, which does, and sees none of its 50. Verified against all three
    roles before a line was written.
  - **Where it is not read.** Nothing matches a policy's text or name, and
    nothing asks what a policy means: the catalog's `relrowsecurity`,
    `relforcerowsecurity`, `relowner`, `rolsuper` and `rolbypassrls` are flags,
    and the comparison is to `current_user` (R4).
  - **Deliberately not done.** The count of rows a policy hides is not
    measured: finding it would mean reading the table as another role, which
    dbtruth cannot and should not do. `describe_table` still describes a
    filtered relation, with its null rates and distinct counts over the rows
    the role can read, because the agent asked about the relation and the
    answer is true of what it can see; the join measurements are the ones that
    would state something false. A filtered relation is still sent to the
    model, since its schema is correct whatever its rows.

- **T8.10: a join that matches every row can still multiply them.** Beside the
  hit rate, a relationship whose target is not its whole primary key now
  carries `maxRowsPerKey` and `fanOut`, and every measurement carries `exact`.
  - **Why.** The measurement asks `EXISTS`: at least one match. It never
    counted how many. A join to a key that is not unique therefore read 100%,
    zero orphans and `confirmed`, and an inner join over it multiplied rows.
    On the new `fanout` fixture, 500 orders against 100 customers of whom 10
    hold two email rows: 550 rows out of the inner join, and
    `SUM(total_cents)` reading 550,000 against a truth of 500,000. Asked for
    by two readers of the Reddit thread independently, which is some evidence
    it is the first thing a person misses. Of the three defects readers found,
    this is the worst: an orphan drops a row and someone eventually notices, a
    duplicate key inflates a total and nobody does.
  - **Leading the key is not being the key.** `keyed`, which decides whether
    the target can be probed through its index, is true when the target
    columns *lead* the primary key. Uniqueness needs them to *be* it: a join
    to the first column of a two-column key uses the index happily and still
    fans out. So the shortcut has its own test, `unique()`, and the unit test
    for a column second in the key now measures a fan-out where it measured
    none.
  - **What it costs.** One statement, and only where fan-out is possible. The
    sampled left rows are grouped by their key and each distinct key is looked
    up once, so an indexed target costs one index probe per key rather than
    per row. A join to a whole primary key, which is the common declared-key
    case, sends nothing and carries no fan-out numbers, so nothing in the
    output implies a measurement that was not taken.
  - **The verdict does not move.** A join that matches every row is a true
    relationship; fanning out is a fact about using it, not about whether it
    holds. The status stays `confirmed` and the written line says what to do:
    that an aggregate through it double-counts, and to aggregate the other
    side first or join on a distinct set of keys. Same shape as T2.2's
    weak-evidence note.
  - **Deliberately not done.** Uniqueness is read from the primary key alone,
    not from unique constraints or unique indexes: a target covered by a
    `UNIQUE` constraint pays for a statement that will report
    `maxRowsPerKey: 1`, which costs a probe per key and states something true.
    Reading `pg_index.indisunique` would remove that cost and is the obvious
    next step. No threshold was added: "more than one row per key" is the
    definition of not unique, not a judgement to tune, so there is no number
    for `config.ts` to hold.

## 0.7.0 (2026-12-22)

- **T12.11: release 0.7.0 prepared.** Version 0.7.0 in `package.json`, the lock
  and the workflow steps the README and `docs/check-and-ci.md` give, no tag;
  the "Unreleased" sections of CHANGELOG and NOTES become 0.7.0, the
  CHANGELOG's with what to do when upgrading at its head.
  - **Why a minor and not a patch.** What is hidden, named and written changes:
    more key columns are hidden by default (T12.5); a relation with a dot or a
    slash in its name gets another name or file (T12.8); a server's message is
    told by its code where it could quote a value (T12.4); a foreign key with a
    `PERIOD` and a date typed as a domain are measured by another rule (T12.6,
    T12.7); and a database with a foreign key to a partitioned table sees its
    schema fingerprint move once (T12.1).
  - **Checks changed with this release.** T11.6's `version` check pinned 0.6.0
    and now takes any 0.x; its `changelog` check allowed one "Unreleased"
    section above 0.6.0 and now allows any sections, as T11.4's did after 0.6.0
    was cut. The `changelog` checks of T9.7 and T12.1 to T12.10, and T12.7's
    `changelog-check`, looked under "Unreleased" and now look under 0.7.0.
  - **A page put right on the way.** `SECURITY.md` still said that the MCP
    server's answers hold the values of categorical columns. Since T11.5 they
    do only when it was started with `--with-samples`, as `docs/privacy.md` and
    `docs/agents.md` say, and now it says so too.
  - **After it is on npm.** The Action's default dbtruth, 0.4.1, is raised in
    its own repository, which can name 0.7.0 only then.
  - **Deliberately not done.** Publishing, the tag and the release are the
    maintainer's: run the release workflow with 0.7.0 once this is merged.
    Between the merge and that run the workflow step above names a version npm
    does not have yet, so the two belong close together.

- **T12.1: a foreign key to a partitioned table is one join.** A key that
  references a partitioned table read as one key per partition under it as
  well as the one declared, and each of those joins was reported not
  measured.
  - **Why.** Postgres enforces a key to a partitioned table with a constraint
    row of its own for every partition under the target, at every level, each
    with `conparentid` set. `listKeys` added every row whose referenced
    relation it could name, partitions among them, while the extract folds
    partitions into their parent. On a copy of the fixture, `payments` with a
    key to `accounts`, partitioned in two and the second partition in two
    again, gave five joins of `payments`: the declared one, confirmed, and one
    to each of `accounts_1`, `accounts_2`, `accounts_2a` and `accounts_2b`,
    each `not measured: unknown table`. All five were counted among the joins
    the schema declares, sent to prompt A as keys, four of them to relations it
    is never shown, and held in the fingerprint. Found by an analysis of 0.6.0
    and reproduced before the fix.
  - **What it costs.** Nothing at run time: the same rows are read, and the
    ones Postgres added are left out. A database with such a key sees its
    schema fingerprint move once, since its description was wrong before, so
    the first `check` after the upgrade notes that the schema changed. A
    database without one: the same extract, fingerprint and output.
  - **Deliberately not done.** A key a user declares to one partition directly
    (`REFERENCES accounts_1`) is declared, so it is kept, and is still not
    measured, as before: measuring it against the parent would measure a
    different claim, and describing the partition apart would undo the folding
    of partitions into their parent that the extract is built on.
  - **A check changed with this task.** T11.6's `changelog` check pinned
    0.6.0's section as the first of the CHANGELOG, which stops being true once
    anything is written after 0.6.0. It now allows one `## Unreleased` section
    above it and nothing else, as T11.4's did for 0.5.2 until 0.6.0 was cut;
    0.6.0's contents are pinned as before.

- **T12.2: a conditional join that fans out keeps a query that reruns.** The
  query kept for a branch of a join to a non-unique key now holds the join's
  statement, the fan-out statement and, when the join is weighed, the
  weighing's, separated by `;`, then the note that gives `$1`, once and last.
  - **Why.** R7. A branch's note was meant to stay last (T2.3), and the
    weighing keeps it last by taking `note.length` characters off the end
    before it appends its statement and the note again (T2.2). T8.10 appended
    the fan-out statement after the note, so the `;` that ends the join's
    statement fell inside the comment, and a weighed branch lost the last
    characters of its fan-out statement instead of the note: on a scratch
    database, a branch of `notes.subject_id` to `ledger.account_no` kept
    `-- $1 = 'account';` in the middle of its query, a fan-out statement that
    stopped at `WHERE t."acc`, and the note twice. The numbers were right, and
    `check` never runs a stored query, so no verdict was wrong; the query in
    `--json`, the snapshot, prompt B and `measure_join`'s answer could not be
    rerun. Found by an analysis of 0.6.0.
  - **What it costs.** Nothing: the same statements are sent, and only the
    text kept moves. A snapshot written by 0.6.0 keeps its old text until the
    next run, and `check` does not compare queries, so the upgrade reports
    nothing.
  - **Deliberately not done.** The weighing still finds the note by its
    length. Passing the note and the statements apart, and joining them only
    when the measurement is kept, would make the order a fact of the types
    rather than of two call sites; that is a larger change than this fix, and
    the tests that split each kept query at its `;` and rerun every statement
    hold the order in place.

- **T12.3: a member of the owning role bypasses row level security as the
  owner does.** Whether a policy filters a relation for the connected role is
  now the server's own answer, `row_security_active`, in place of T8.3's
  comparison of the relation's owner with `current_user`.
  - **Why.** Postgres passes over a relation's policies for its owner, where
    the relation does not force them, and the owner there is any role with
    the owner's privileges: a member of the owning role that inherits them,
    which is how a group role that owns the tables and an application's login
    roles are often set up. dbtruth told such a member that those relations
    were filtered, and measured nothing over them. On a scratch database, a
    login role in the group role that owns `tickets` read all 100 of its
    rows, 50 of them rows the policy would hide, while `doctor` reported
    `tickets` filtered and a run left the claim over it unmeasured.
    Measurements were lost, never wrong. Found by an analysis of 0.6.0.
  - **Why the server's answer.** Every bypass is Postgres's decision, so
    asking it cannot drift from it: `row_security_active(oid)`, in every
    supported version, covers the superuser, `BYPASSRLS`, the owner and a
    role with its privileges, and `FORCE ROW LEVEL SECURITY`, from flags and
    memberships. Nothing reads a policy, as before (R4). The `rls` fixture
    gains a member that inherits, one that does not (`NOINHERIT`), and a role
    with `BYPASSRLS`, a bypass T8.3 named and the fixture lacked; what each
    reads was checked on the server before a line changed.
  - **What it costs.** Nothing: one call per relation, in the two catalog
    queries that already read the flags. Every other role gets the answer it
    got before; the tests of T8.3 stand unchanged.
  - **Deliberately not done.** dbtruth does not `SET ROLE`: a member that does
    not inherit could become the owner and read every row, but which role
    reads is the person's choice, and the role given is the role used. The
    advice `doctor` prints, a role that bypasses the policies such as the
    relations' owner, holds as it is; `docs/setup.md` names the member.

- **T12.4: a server's message that can quote a value is not passed on.** A
  statement that fails is told in the server's words only where they cannot
  quote a value from a row, and otherwise by its code alone: `the statement
  failed (SQLSTATE <code>)`.
  - **Why.** T5.1 kept back the server's words for classes `22` and `P0`,
    which quote the value a statement failed on, and passed on every other
    error's, "which name objects". Not all do. Text cast to `regclass` fails
    with the code of a missing table, naming the text; a function raises any
    message under any code; one that builds a statement from a value fails
    with a parse error that quotes it. On copies of the fixture, a view of
    each kind over a row holding `canary_secret` put it into the request
    `--dry-run` writes, which holds no value from any row (R3). T5.1 listed
    the function that raises under its own code as not done; this does it.
    Found by an analysis of 0.6.0, whose suggestion, to keep the words of
    `42501`, would have left that function a way out.
  - **The code does not say, so the rule asks who worded the message.** Two
    kinds are kept. A wrong name in the text dbtruth sent, which holds names
    and no value (R8): `42703`, `42P01`, `42883`, `42804` or `42846` with a
    position. In a statement a function built the same error has an internal
    position, and in a row's text none. And the words of four server
    functions, which take them from the catalog, a command or a setting:
    `aclcheck_error`, `PreventCommandIfReadOnly`, `ProcessInterrupts` and,
    from Postgres 17, `ProcessRecoveryConflictInterrupt`. What each is given
    to name was read in the source of 12 and 18.
  - **A position alone leaked.** It was the first version of the rule. Text
    cast to `regtype` is read by the server's own parser, and from Postgres
    14 the syntax error it raises has a position in that text and quotes it;
    12 and 13 clear it. The first tests did not cast to a type, and passed.
    The parser raises none of the five codes in any version from 12 to 18.
  - **Checked beyond the tests.** The functions and types of Postgres 12, 14,
    16 and 18 that take text, their contrib extensions' too, but not the ones
    that act on the server itself (backup, replication, writing a file), were
    each given a marked value from a row in 26 shapes: 181,746 statements, of
    which 89,386 failed in words that quoted the mark. The rule by code would
    have passed on 18,406 of them, the first version of this one 102, this
    one none. The script was run once and is not in the repository.
  - **The end of a session.** T9.5 took every error of class `08` or `57` for
    one, since "Postgres ends the session with every one of those". It does
    not after one a function raises, or for a foreign table whose server is
    down (`08001`): one such view stopped the whole run, in the function's
    words where it had any. Only the server's interrupts end a session, and a
    pooler, whose own errors name no server function: T9.5's tests stand
    unchanged, and PgBouncer's `query_timeout` has one of its own. Tried on a
    standby of Postgres 18: a statement cancelled by a conflict with
    recovery, and a session ended by one, are told in the server's words.
  - **What it costs.** Errors that quote nothing are told by their code too
    when they are neither kind: out of memory (`53200`), columns whose
    collations differ (`42P22`), a policy that recurses (`42P17`).
    `docs/setup.md` says how to read the server's message.
  - **One test renamed.** T5.1's, in `test/safety.test.ts`, ended "and any
    other error in the server's words", which is what changed; its body
    stands as it was, and its check in `acceptance/checks.json` has the name.
  - **Deliberately not done.** The code is passed on as it comes, and a
    function that put a value of five capitals or digits there would pass it.
    `permission denied for schema <name>` can answer a row's text that names a
    schema; the name is one the catalog holds. Nothing is read from the
    severity, which the driver gives only in the server's language.

- **T12.5: a declared key whose type can hold text is not shown.** A declared
  key is an identifier by declaration and is shown whatever its values, but
  for text, which 0.1.6 hid. What counts as text is now asked of the catalog,
  not read from the type's name.
  - **Why.** `typeFamily` compared the printed name with a list of eleven. A
    domain over text prints its own name, and `citext` outside the search path
    prints as `extensions.citext`: T3.1 saw the second and left it. Neither was
    on the list, so a key typed `email_address` was in the sample rows of
    `--with-samples`, fifteen addresses a table. Found by an analysis of
    0.6.0, which named the domain and `citext`; a test over every kind of type
    a key can have found thirteen more that gave the value up, `hstore`,
    `ltree`, arrays and composite types among them.
  - **The default mode had a way too,** which the analysis missed: `verify`
    measures a condition on a column that is shown and has few, short values.
    Over such a key, `measure_join` or a run with `--claims` counted 1 row for
    an address a member has and 0 for one nobody has. T5.1 refuses both on a
    text key, in the same words, and now does on these.
  - **The function that prints a type's values says what they can hold.** A
    domain takes `typoutput` from the type under it, however deep, and no name
    or schema moves it. `HOLDS_NO_TEXT` in `safety.ts` lists the functions of
    numbers, uuids, dates and times, booleans, enums, network addresses and
    bit strings, 23 of them; whatever is off the list counts as text. The
    category Postgres gives a type (`typcategory`), which the analysis
    suggested, is inherited too, but `S` is only the string types: `jsonb`,
    `hstore`, an array and a composite type are other letters, and `N`, the
    numbers, has `regrole` and `regclass`, which print names.
  - **Checked beyond the tests.** With every contrib extension installed, the
    list picks the same 25 types on Postgres 12, 14, 16 and 18, each a number,
    a date or the like. A function that did not exist would fail the column
    listing, and the run with it: all 23 are in Postgres's source, once each,
    from 12 to 19. The new join in that listing adds 0.3 ms over 300 relations
    and about 10 ms over 1,500 of twelve columns each.
  - **What it costs.** A key that holds no text but whose type is off the list
    is hidden as well: an array of numbers, a range of dates, such as the
    period in a key `WITHOUT OVERLAPS` of Postgres 18, `isbn13`, `xid8`,
    `pg_lsn`. Its type, null rate and counts are still sent, and `--reveal`
    shows it. A `check` whose snapshot holds a condition on a key now hidden
    lists that claim as not measured, which fails no build.
  - **Prompt A said that declared keys are always shown,** which has not been
    so for a text key since 0.1.6. It now says which are.
  - `typeFamily` had one question left, whether a type is a date, and is now
    `isTimeType`, with the same answers. One fake catalog reply in
    `test/extract.test.ts` gained the new field.
  - **Deliberately not done.** `isTimeType` still reads the printed name. A
    domain over `date` has no year range and ages no table, and one over a
    number whose name starts with `timestamp` is taken for a time, which fails
    its table's statistics (`date_part(unknown, bigint)`): the table is then
    reported as not measured. Two `citext` columns are still compared by text
    equality where `citext` is outside the search path (T3.1's notes).
- **T12.6: a foreign key with a PERIOD is measured as the server holds it.**
  Postgres 18 lets a key end in a range, and holds a row when the target's rows
  with the same other columns cover that range together.
  - **Why.** The ranges were compared for equality, so a key the server
    enforces read rejected, 0 of 100 rows, and a rejected claim is left out of
    `context/`. Found while checking T12.5 on Postgres 18.
  - **The server's own rule.** `ri_triggers.c` asks whether the range is
    contained in `range_agg` of the target's rows that overlap it, and so does
    the statement kept with the verdict. Overlap alone would pass a row covered
    in part, which the server refuses; containment in one row would fail a row
    that runs across two. An empty range is covered by nothing, there and here.
  - **What it costs.** The aggregate runs once per sampled row, where the plain
    form is one anti join. The target always has the GiST index of its `WITHOUT
    OVERLAPS` key, which answers it.
  - **The target's types.** GiST compares a column with its own type only, where
    a b-tree also knows an `integer` beside a `bigint`. Such a key was looked up
    by its range alone: 50,000 rows against 20,000 ran into the time limit, and
    the key read as not measured. The sampled keys now come out of a union whose
    first arm is the target's own columns and holds no row, so they have the
    target's types, as the server casts them. Not a cast: that has to name the
    type, and one to `numeric(6,2)` rounds the value.
  - **Reading the mark.** `pg_constraint.conperiod` is new in 18, and naming it
    fails before. It is read from the row as JSON, which answers null there, so
    one statement serves every version and needs no version check.
  - **The join is an overlap,** so its line says `&&` and not `=`, and its
    fan-out is measured although the target's key is unique: one row can overlap
    several. `period` in the numbers says which column is the range. A table
    joined to itself is given two names, `referencing` and `referenced`: with
    its own on both sides, the condition asked whether a row overlaps itself.
  - **Not in the fingerprint.** The mark would have moved it for a schema that
    did not change. So a plain key replaced by one with a `PERIOD` on the same
    columns, which a target with a key of either kind allows, moves nothing
    either.
  - **`check` measures by the snapshot's rule.** That replaced key was then
    measured by coverage and read unchanged, while the `=` that `context/` joins
    it on found 100 of 1,000 rows. A join whose numbers in the snapshot have a
    hit rate and no `period` was compared for equality, and now is again: the
    replaced key is a regression once its ranges differ, as in 0.6.0. By the
    same rule a key 0.6.0 rejected stays rejected, and unchanged, until the next
    run: neither a default nor a rule changed since may pass for a change in the
    data. A key that loses its `PERIOD` is compared for equality too, and loses
    nothing by it: a range that equals its target's is covered by it. The test
    that expected `changed` for a key 0.6.0 rejected had `period` in its
    snapshot, which 0.6.0 never wrote; it has 0.6.0's numbers now, and expects
    `unchanged`.
  - **Deliberately not done.** Only a declared key is measured so. A join of
    ranges nobody declared, as every one is before Postgres 18, is still
    compared for equality, and so is a claim whose key was dropped after the
    snapshot: `check` then reads it as a regression to rejected. Asking for
    coverage there needs a claim that says it means one, which neither the
    prompt nor `measure_join` has. And an index has one collation: a `name`, or
    a text column of collation `C`, that points at a text column of the default
    one is still looked up by its range alone. The numbers are right, and a
    large table meets the time limit. The server names the collation, which the
    extract does not read.
- **T12.7: a domain is a date by its type, not by its name.** Which columns are
  dates and timestamps was read from the printed type, whose start alone was
  compared, and a domain prints its own name.
  - **Why.** `CREATE DOMAIN timestamp_ms AS bigint` was taken for a timestamp:
    `date_part` failed, and with it the one statement that measures the table,
    so no column of it had statistics. Its dead-table measurement failed too.
    T12.5's notes saw it and left it.
  - **Two rules, one for each side of a domain.** A type that is a date or a
    timestamp is told by the whole of what the catalog prints, which no domain
    can print: one of the same name is printed with its schema or in quotes. A
    domain is told by `typoutput`, as T12.5 tells text, which it takes from the
    type under it, however deep.
  - **The exact name alone would have lost something.** A domain such as
    `timestamp_utc` over a `timestamptz` was dated rightly, by luck of its
    name. With the catalog asked, every domain over a date or a timestamp is.
  - **What it sends.** So a column typed `birthday`, a domain over `date`, has
    its year range sent, as one typed `date` always had. `--hide` keeps it back.
  - **The mark travels.** `verify` dates a table from the columns the extract
    gives it, so the mark is on the column, `dated`, only where the type does not
    say it: a schema without such a domain sends what it sent. Prompt A says what
    it means. It is not in the schema's fingerprint.
  - **`check` dates no table by a new rule.** 0.6.0 counted the rows of a table
    dated by such a domain alone and rejected the suspicion that it is dead. By
    its age it is confirmed, so the first `check` after the upgrade called it a
    regression, with no row changed. Where the snapshot's numbers have rows and
    no age, `check` passes the domains over; a date column of its own still
    dates the table, as it did in 0.6.0. One case is left: a table 0.6.0 called
    dead by an old date column, which a domain dates as newer, reads `improved`.
    The snapshot does not say which columns dated it, and what `context/` says
    of it is wrong.
  - **Deliberately not done.** An integer that holds a time, as `timestamp_ms`
    does, dates nothing: only its name says so, and names are not read (R4).
    `isIntegerType` still takes no domain over an integer for one, which costs a
    join over it where its orphans fall and never a measurement.

- **The scale test's budget is 0.03 s, not 0.3.** "300 tables: the budget is
  respected and output still renders" needs a budget too small for 300 tables.
  0.3 s was not: CI's Postgres 12 on Node 22 sampled all 300 in it, and the
  test failed. The 0.3.0 entry's "which 300 tables always exhaust" was wrong
  about that number. At 0.03 s a run samples a few dozen at most. Its
  assertions are unchanged. A change to an earlier task's test, decided by the
  owner. Not done: a budget of 0, which samples no table, so the model claims
  nothing and nothing is left to run out.
- **T12.8: every relation gets a file of its own, and a name of its own.** Two
  relations whose names came to one path under `context/tables/` shared one
  file, and two could share the name itself.
  - **Why.** `write` built the files as an object keyed by path, so the second
    relation of one path replaced the first before the `~n` loop, which is
    there to keep names apart, saw either. `a/b` beside `a_b` gave one file,
    and `context("a/b")` over MCP answered with the file of `a_b`. Found by an
    analysis of 0.6.0 (F6), rated low, for unusual names only.
  - **The name was the larger half.** `public."sales.orders"` and
    `sales.orders` were both called `sales.orders`, and every lookup goes by
    that name. The analysis saw a claim resolve to whichever comes first.
    Reproducing it showed what that does: a declared key that every row
    satisfies was measured against the other table and read `rejected`. A file
    for each would not have mended that, so the name is mended.
  - **A name says one relation.** `displayName`, now in `safety.ts` beside the
    `bareName` that undoes it, writes a table of `public` that has a dot in
    its name with its schema, and quotes a schema that has a dot or a quote in
    its own. The first dot outside quotes then always ends the schema. It
    depends on the relation alone, not on whether another shares the name:
    a table added later must not rename one that was there. It also mends a
    table of `public` named `public.orders`, whose own schema was cut from its
    name, so that `orders` was read in its place.
  - **Who gets the plain file.** A relation whose name is a file name as it is
    chooses first, so `a_b.md` is about `a_b` wherever `a/b` comes in the
    catalog: an agent that opens files by name, as the skill has it do, is not
    given another table's. Paths are compared without case, as before, and
    with accents composed, since macOS takes the two encodings for one file.
  - **`context` goes by the title.** The first line of a table's file is the
    relation's name. The tool answers with the file whose title is the name
    asked for, and the names it suggests are titles. This also reaches the
    `~2` files a case collision makes, which T5.1 listed as not done, and a
    name that merely comes to another table's file is refused.
  - **What it costs.** On a database with such a name, `check` against a
    snapshot of 0.6.0 or earlier lists the relation as dropped under its old
    name and added under its new one, which fails `--fail-on change`; a claim
    that was measured against the wrong table can regress. A run mends both.
    A claim that names a dotted table of `public` the old way still finds it,
    unless another relation has that name. Every other database gets the same
    names, files and fingerprint as before.
  - **Deliberately not done.** A claim's id joins a table's name and a
    column's with a dot, so a dot in a column's name can still make two claims
    read as one. `--hide` and `--reveal` take `table.column` for that table in
    any schema, as before. An old snapshot's `a.b.c` is not taken for
    `"a.b".c`.

- **T12.9: the dead-table age is read from an index or a sample before every
  row.** Of a table larger than `sampleRows`, each date or timestamp column that
  an index leads with is a subquery of its own. For the columns that have none
  a sample is read, and every row only when nothing in it is recent.
  - **Why.** `max(c) FILTER (WHERE c <= now())` is an aggregate Postgres does
    not answer from an index, so the age read every row, and timed out on the
    largest tables, the ones a run can least count. Found by an analysis of
    0.6.0.
  - **What it saves.** Measured through `verify`, on Postgres 16, over tables of
    10,000,000 rows (2.1 GB, in memory) with two timestamp columns: the median
    of seven, the catalog read included, and the 8 kB blocks the kept query
    reads.

    | Table | Before | After |
    |---|---|---|
    | alive, an index on both columns | 397 ms, 270,271 blocks | 1.5 ms, 8 blocks |
    | alive, an index on one | 416 ms, 270,271 blocks | 9.4 ms, 1,392 blocks |
    | alive, no index | 432 ms, 270,271 blocks | 10 ms, 1,388 blocks |
    | dead, no index | 387 ms, 270,271 blocks | 442 ms, 270,271 blocks |

  - **A sample proves life, never death.** One value within `staleAfterDays`
    means the newest is no older, so the verdict is the one every row would
    give. Nothing recent in a sample means nothing, so every row is read then.
    The owner chose this over always reading every row, and over reporting such
    a table as not measured.
  - **A number of its own.** The sample's age is a bound, so it is kept as
    `ageDaysAtMost` and never as `ageDays`, which still means the newest value.
    It appears on rejected claims alone. `verify.ts` compares it with
    `staleAfterDays` only to know whether to go on; the verdict is still
    `verdict.ts`'s.
  - **T12.7's rule for `check` reads both numbers.** A snapshot that found rows
    and no date has its table dated by no domain. One that kept `ageDaysAtMost`
    did find a date; taken for undated, a table alive by a domain's column alone
    would be called dead by the next `check`.
  - **Per column, not all or nothing.** A subquery over a column with no index
    is a scan of its own, so several of them would cost several scans. Those
    columns stay in the one aggregate they shared.
  - **The catalog is asked in `verify.ts`,** once for each claim that needs it,
    and nothing about an index is put on a `Table`, which is what the model and
    the snapshot see. The answer only picks the form of the statement: a wrong
    one could cost time and never change a verdict.
  - **What it costs.** One catalog read for a large table with a column to date
    it by, and a sample more for one that turns out dead with no index, about
    10 ms above. The query kept with such a verdict has a new text, so a
    snapshot changes there once; `check` never runs it.
  - **Deliberately not done.** A large table that looks dead, with a date column
    no index leads with, is still read whole, up to the statement timeout:
    nothing less proves it. An index that only some partitions have, with none
    on the parent, is not used, and neither are the indexes of the tables under
    a view.

- **T9.7: the MCP SDK and zod at versions without known advisories.**
  `@modelcontextprotocol/server`, and `@modelcontextprotocol/client` for the
  tests, are at exactly 2.4.0, and `zod` at `^4.6.6`. The lock is refreshed for
  them, and for `cross-spawn`, which only the tests' client brings in.
  - **Why.** The first thing `npm install dbtruth` printed was `2 high severity
    vulnerabilities`. The exact pin gave every user the server at 2.1.0, inside
    GHSA-jm63-cq47-j5jp, GHSA-46jr-4wx8-v453 and GHSA-rvq5-wwqv-78pq, which
    cover 2.0.0 to 2.2.x. None could be reached: all three are in the HTTP
    transport and its authentication, and `mcp` serves on stdio only. `zod`
    below 4.6.6 is inside GHSA-mrhx-c7xc-m3w5; a fresh install already took a
    fixed one, this repository's lock did not.
  - **2.4.0, not the 2.5.0 the plan named.** Both are outside the advisories.
    From 2.5.0 the server depends on `@opentelemetry/api`. It is off unless a
    program turns it on, and dbtruth would not, but `SECURITY.md` promises no
    telemetry, and nobody reading `npm ls` should have to take that on trust.
    The structure test refuses a package of that name, so the next upgrade
    meets the same decision instead of passing it by.
  - **What it costs.** Nothing found: nothing in `src/` changed, the MCP tests
    and the package smoke test pass as they were, and a user still installs 25
    packages.
  - **Deliberately not done.** The upgrade changes nothing in what the server
    answers, so no option the newer SDK adds is used.

- **T12.10: the README shows what dbtruth writes, and how to check what it
  promises.** A new README; two pictures drawn from its own text; the claims
  behind its example, kept in the repository; the promise that nothing else is
  contacted, held by a test.
  - **Why.** The owner asked for a page a user can trust fully. The one of
    0.6.0 had come apart from the program: its GIF showed 15 sample rows per
    table being sent, which stopped being the default in 0.5.0, a picture
    showed values a default run no longer writes, and the workflow step it gave
    ran the Action's own default, 0.4.1, which cannot read a snapshot that
    holds a foreign key of two columns: with the Action's script, on
    `composite`, `Invalid input: expected string, received array`, exit 1. Nor
    did it say how to check a single promise.
  - **What it shows is a run anyone can repeat.** Asked the README's own
    sentence on the test database on 2026-12-22, Claude Code wrote
    `test/fixtures/agent-claims.json`. The README tells the reader to measure
    those claims, and `test/shown.test.ts` does the same: the file it shows is
    the one written, whole, with the headings in bold so that they are not
    sections of the page, and the query it gives answers what it says. The
    comment is `docs/check-and-ci.md`'s, which a test already compared with a
    real one.
  - **The pictures are drawn, not captured.** `scripts/readme-images.mjs` reads
    the broken join's line out of the README and draws eight SVG files: two
    pictures, light and dark, wide and narrow. A test compares each with what
    the script draws, which no capture allows, so a number cannot change in one
    place alone. Each has a background of its own, because npm's page is light
    whatever the reader's system is, and a text that says what it shows.
  - **Beside each promise, a way to check it.** A command, a role, a view of the
    server's, or the file and the test that hold it. `test/structure.test.ts`
    now fails if a module of `src/` could open a connection of its own, through
    a package, a module of Node's or a global, or starts a program but `git`.
  - **What an install brings is 23 packages, not 25.** The lock had
    `standardwebhooks` 1.1.1, and an install takes 1.4.2, which needs none of
    its two. The lock has 1.4.2 now, so `SECURITY.md`'s number, read from it by
    a test, is what a user gets.
  - **Not checked here.** `npm audit signatures` needs a host this machine could
    not reach. What it verifies was read from the registry instead: 0.6.0's
    attestation names `release.yml` on `main` and the commit of the tag
    `v0.6.0`. There was no Docker either; the third command of "Try it" ran
    against the same database, and CI loads the same files.
  - **Not claimed.** That an agent writes better SQL with dbtruth. A pilot on
    the test database, on the branch `claude/agent-benchmark`, found no
    difference where the agent could query the database itself, so the README
    says when a reader may need no tool at all.
  - **Checks changed with this task.** T10.5's `A2` pinned the GIF, the box
    under it and "In three steps"; it pins the picture, the promises and their
    link, and the same three sentences on what is sent. T10.5's `try` pinned the
    test database before the quick start; it pins it after, and the third
    command with the claims. No existing test changed what it asserts: the one
    on the `.env` takes the first block with no language, now that a command
    stands before it, and the one on links reads those in HTML too.
  - **Deliberately not done.** The GIF and the steps are not deleted: npm's pages
    of earlier versions would lose them. The Action's own default is not raised
    here: it is in another repository, and can name 0.7.0 only once that is on
    npm. No speed or accuracy is compared with the other tools: there is no
    measurement of all three.

## 0.7.1 (2026-12-22)

- **T12.12: the README compares what you get without dbtruth and with it.**
  A table before the quick start, linked from the opening. Three questions
  about the test database, each asked twice: by the names of tables and
  columns, and with the one change that a file under `context/tables/` names.
  440 orders against 500, 100 against 200, 0 cars against 120. A fourth row
  says what happens when a join breaks later.
  - **Why.** The page showed a broken join and the file a run writes, and left
    what follows from them to the reader: a query that runs without an error
    and answers with the wrong number.
  - **What holds it.** `test/shown.test.ts` takes both sides from the page. It
    runs the first query as the page gives it, makes the one change in it that
    the page quotes from a file of a run, runs that, and compares both numbers
    with the page's. The quote has to be in the file, word for word.
  - **What it does not say.** That an agent answers better with dbtruth. In
    180 runs (two models, ten questions, three small databases; `eval/agent/`
    on the branch `claude/agent-benchmark`, not merged) the agents that could
    query the database were right every time, with `context/` and without.
    Those that could not were right on the questions with a trap 15 times of 15
    with it and 13 of 15 without, too few to build a promise on, and none
    needed it to use a left join. So the left side is what the names suggest,
    not what every agent writes, and the sentence that you may need no tool at
    all moves from the end of the page to right under the table.
  - **The lines for it** came from the page's layout: the tagline and the
    badges on fewer lines, `doctor` and the link for native Windows in a
    sentence instead of a block or a paragraph of their own, the two pages on
    what is sent in one row. No link and no fact is gone. The old name of the
    quick start, `#in-three-steps`, still leads there, from the paragraph
    before it: the Action's README links it, and the Action's own test looks
    for it where a line starts.
  - **Deliberately not done.** A third picture: a table can be copied, searched
    and read aloud. On a phone 390 pixels wide it is 33 pixels too wide and
    scrolls, as two others on the page do by more; breaking
    `lower(btrim(status))` to make it fit would alter the file's words. No
    version either: npm shows the page of a release, so the comparison reaches
    npm with the next one.

- **T13.1: an install brings the versions that were tested, and no others.**
  `package.json` names all 23 packages under `dependencies`, the five `src/`
  imports and the 18 these bring, each at one exact version, the lock's.
  `commander`, `pg` and three packages of `pg` move to the versions users
  already got.
  - **Why.** 20 of the 25 entries that ask for a package name a range, and npm
    answers a range with the newest version of the day. Installed on
    2026-12-22, 0.7.0 brought six packages in a version nothing here had run.
    One is the driver: `pg` 8.23.1 changes how it checks the certificate of a
    server named by its address, and when it takes a connection as ending.
    Nothing was wrong with it. A bad version of any of the 23 would have
    reached every `npx dbtruth`, and every pull request the Action checks, in
    the same way.
  - **Measured**, with a small registry on this machine and the lock of 0.7.0:
    by `npx` from an empty cache, six of the 23 differ from the lock with
    ranges and none with exact versions, on npm 10.8.2, 11.21.3 and 12.2.3
    alike. In a new project it holds with pnpm 10 and bun 1 too. yarn 1 looks
    up the ranges inside each package apart, and brought four of the 18 in a
    second, newer version; there the project's own lock file decides.
  - **Not a lock file inside the package**, `npm-shrinkwrap.json`, which is what
    the check of the Action had proposed. npm 12, of July 2026, does not read
    one any more: the same six differ. npm 10 and 11 read it and install the
    development packages it lists as well, 42 and 87 packages in place of 23.
  - **Not the packages inside the package** (`bundleDependencies`), which is
    what npm 12's changelog names instead. The versions hold, but 21 files
    become 3,534 and 95 KB become 5 MB, and whoever wants to read what they run
    has to find dbtruth's part in it first.
  - **What it costs.** A fix in one of the 23 reaches users with a release of
    dbtruth and not before. `SECURITY.md` says so, and how to take one sooner:
    `overrides`, tried on npm 10, 11 and 12. A project that has other versions
    keeps them. With older `zod`, `pg` and `commander`, with `zod` 3 and with a
    newer `pg-protocol`, `doctor` and `mcp` worked beside them.
  - **Tests changed.** T9.7's asked for a range for `zod`, "so that an install
    shares the zod it already has". It asks for an exact version now, above the
    same floor; an install still has one `zod`, since the ranges of the two SDKs
    take it. T12.10's counted five names under `dependencies`, and counts the
    packages `src/` imports instead.
  - **Deliberately not done.** Nothing moves past the ranges of 0.7.0, so the
    two SDKs stay where T9.7 put them. `@babel/runtime` stays at 7.29.7: the
    version a range finds is a week old, and dbtruth never loads the package. No
    bot opens pull requests for new versions: `CONTRIBUTING.md` says how to
    move one.

- **T13.2: a release is built in one job and published in another.** `build`
  may only read: it installs, tests and packs. `publish` holds the rights, and
  runs npm and `gh`. `try` has no rights, and runs the published package.
  - **Why.** One job did all of it, so whatever ran in it could publish to npm
    and write to this repository: the 64 development packages, and at the end
    the published package with its 23. None was seen doing so. That the version
    of each is fixed says which code runs, not that the code is good.
  - **What is handed over** is the packed file and the release's text, in one
    folder. npm runs no script of a file that is packed already, and takes it
    down the same path as a folder, trusted publishing and provenance included
    (npm 11.21.2, `lib/commands/publish.js`). What it sends is the same for
    both, the README of npm's page among it, compared on a registry here. npm
    knows this workflow by its file name, so nothing changes on npmjs.com.
  - **No cache in any of the three jobs**, and setup-node is told so. It keeps
    one unasked as soon as `package.json` names a package manager, and what
    another run left in a cache would then go into a release.
  - **Rehearsed twice.** On GitHub, the same jobs in `ci.yml`'s place for one
    run on a branch, with the right to read alone and `npm publish --dry-run`:
    the file that arrived had the checksum of the one that left. On this
    machine, each step's own script with a registry in npm's place. Neither
    shows npm's trusted publishing of a packed file; the first release made this
    way does. Should npm refuse it, nothing is published and nothing tagged, and
    the run prints npm's reason.
  - **Tests changed.** The one on this workflow asked for `npm publish` alone,
    and that it use the same actions as `ci.yml`. It asks for the packed file,
    and that an action either workflow uses is GitHub's own, pinned, and at the
    same commit in both.
  - **Deliberately not done.** No environment with a second person's approval:
    the workflow is started by hand, on `main`, by whoever may write there. npm
    itself is still installed in the job with rights, at one exact version,
    since the npm that comes with Node 22 knows no trusted publishing.

- **T13.3: white space around the database URL is left out.** From `--url` and
  from `DATABASE_URL`, in the environment or a `.env`, where every command
  reads it.
  - **Why.** The check of the Action found it. A secret pasted with a space
    before it failed every pull request with `the host in the URL was not found;
    check its spelling`, and one with a space after it with `the database named
    in the URL does not exist on that server`. Both sentences are true, and
    neither helps, because dbtruth never prints the URL and GitHub hides the
    value. A tab or a line break at either end already connected: a URL parser
    drops those.
  - **White space alone is no URL**, and counts as an empty value does: a blank
    `--url` leaves it to the environment, and a blank `DATABASE_URL` there still
    hides the one in a `.env`.
  - **White space inside stays.** A database whose name ends with a space is
    still reached, written `%20`, which is how a URL spells it.
  - **Deliberately not done.** No other setting is cut. A space around the API
    key never leaves the machine, since the request drops it; one around the
    model's name shows, because that line prints the name in quotes.

- **T13.4: a test for the column of a problem over two tables.** Nothing in
  `src/` changed. `check` looks for the column in the first of the problem's
  tables, where the claim puts it, and is right to. But changed on purpose to
  look in every one of them, or in the last, no test noticed. A problem over
  `orders` and `customers` with the column `status` would then read `stale`
  because `customers` never had one, and `stale` fails a build by default. Found
  while the Action was checked, by changing lines and seeing which test fails.

- **T13.5: release 0.7.1 prepared.** Version 0.7.1 in `package.json`, the lock
  and the workflow steps the README and `docs/check-and-ci.md` give, no tag; the
  "Unreleased" sections of CHANGELOG and NOTES become 0.7.1, the CHANGELOG's
  with what to do when upgrading at its head.
  - **Why a patch.** Nothing that is measured, written or sent changes. A
    snapshot 0.7.0 wrote reads as unchanged, claim for claim, and a run of each
    with the same claims, on Postgres 16 and on 18, wrote the same 12 files but
    for the version in `snapshot.json`.
  - **Checks changed with this release.** T12.11's `version` check pinned 0.7.0
    and now takes any 0.x; its `changelog` check allowed one "Unreleased"
    section above 0.7.0 and now allows any sections, as T11.6's did after 0.7.0
    was cut. The `changelog` checks of T12.12 and T13.1 to T13.3 looked under
    "Unreleased" and now look under 0.7.1.
  - **After it is on npm.** The Action's default dbtruth, 0.7.0, is raised in
    its own repository, which can name 0.7.1 only then.
  - **Deliberately not done.** Publishing, the tag and the release are the
    maintainer's: run the release workflow with 0.7.1 once this is merged.
    Between the merge and that run the workflow step above names a version npm
    does not have yet, so the two belong close together.

## 0.7.2 (2026-12-23)

- **T14.1: the README links the Action.** The section on pull requests named it
  and showed its step, and neither can be clicked.
  - **Why.** The Action's README links dbtruth at its head, but the way back went
    through `docs/check-and-ci.md`. npm shows the README alone, so a reader there
    had no link to the Action at all.
  - **Deliberately not done.** No release for it: GitHub shows the link once this
    is merged, npm with the next version.

- **T14.2: the README for a reader who writes no SQL.** A paragraph in plain
  words at its head, four more pictures, and a quick start in numbered steps.
  - **Why.** Its head spoke of schemas, joins and orphans, and its two pictures
    showed the broken join and what leaves the machine. What goes wrong without
    dbtruth, how the parts fit, and what a pull request shows were text alone.
  - **The pictures' numbers are the page's.** `scripts/readme-images.mjs` reads
    them from the comparison's table and from the quoted comment, which tests
    compare with a run, and stops when it finds none.
  - **Tests changed.** "The README is the short version" counted every line and
    allowed fewer than 200; it still does, but for the six lines of markup each
    picture takes, which nobody reads. The test on the pictures named two, and
    now names six in their order.
  - **Deliberately not done.** Nothing was cut or folded away. The example of an
    agent's question is not a claim about how often agents guess wrong: that was
    not measured.

- **T14.3: release 0.7.2 prepared.** Version 0.7.2 in `package.json`, the lock
  and the workflow steps the README and `docs/check-and-ci.md` give, no tag; the
  "Unreleased" sections of CHANGELOG and NOTES become 0.7.2, the CHANGELOG's
  with what to do when upgrading at its head.
  - **Why a release for a README.** npm shows the README of the last version
    published, so the new one reaches its page only this way. Nothing in `src/`
    changed since 0.7.1.
  - **Checks changed with this release.** T13.5's `version` check pinned 0.7.1
    and now takes any 0.x; its `changelog` check allowed one "Unreleased"
    section above 0.7.1 and now allows any sections; its `audit` check takes any
    0.x. The `changelog` checks of T14.1 and T14.2 now look under 0.7.2.
  - **Deliberately not done.** Publishing, the tag and the release are the
    maintainer's: run the release workflow with 0.7.2 once this is merged.
    Between the merge and that run the workflow step above names a version npm
    does not have yet, so the two belong close together.

## 0.7.3 (2026-12-23)

- **T15.1: what was measured and not said.** The files of `context/tables/` give
  every join that was measured, the rejected ones too; how many rows a confirmed
  join loses; why a relation has no size; and its comment.
  - **Why.** A README that sums up the files can say no more than they do, and
    read against a real database they kept back what an agent needs most. On
    Dolibarr's demo database (418 tables, the claims a model's) 52 joins are
    rejected. All but a few are real: the column holds 0 for none, so 0 to 43%
    of its rows match, and 45 of the 52 have every orphan below the lowest key.
    `llx_societe.fk_departement` matches on 4 of 13 rows. The file of neither
    table mentioned it, so whoever goes by the names joins on it and loses nine
    rows of thirteen with no error: more than any join the files called broken.
  - **The spec said to leave a rejected claim out** ("Rejected claims do not
    appear at all"), as noise a model made. A rejected suspicion still is: there
    a rejection means there is no such problem. A rejected join means the
    opposite: the names suggest it, and the rows lose by it.
  - **What the line says.** `these columns do not relate; find the right key`
    was a cause, and the numbers show none. It now gives the two there can be.
    That 0 often stands for none is no rule in the code, which reads no value:
    where the orphans lie, which it does measure, is on the line.
  - **The rows a confirmed join loses.** `llx_actioncomm.fk_soc` was `confirmed,
    96.9% of 30233 sampled rows match`, and that the other 926 are dropped was
    left to the reader. A broken join's advice is now on it too.
  - **`no rows` was wrong for a table row level security filters.** T8.3 stopped
    every claim over one, and the size on the file's own line, a count of what
    the role may see, was missed. `TableFacts` carries `rowSecurity` and
    `unmeasured` now, so they are in `--json` too. The snapshot takes nothing
    from there.
  - **A join's basis is the catalog's.** `claimsSchema`, given an extract's
    relations, sets it, for the API's reply and for `--claims` alike. A model had
    called three undeclared joins of that database stated, so their lines had no
    mark, and `verify`, which weighs a join only when it is inferred, never asked
    whether the match could be chance. A snapshot is read with no catalog beside
    it and keeps the bases it holds.
  - **Tests changed.** In `test/write.test.ts`, `a table file carries the
    measured numbers, both directions of a join, and no rejected claim` and
    `joinLine words a rejected join, which the per-table file leaves out` pinned
    what this changes, and have new names. `measure_join gives each join the
    verdict` in `test/mcp.test.ts` skipped a rejected join, and now looks for its
    line as for any other. T5.1's check `join-line` names the new test. The
    hand-made facts and verdicts moved to `test/verified.ts`, for T15.2.
  - **Deliberately not done.** No verdict changed, and no exit code: a rejected
    join is still no finding, since a model's wrong guess is one too. A table's
    notes and grain keep no mark of their own; they stand under the purpose,
    which has one.

- **T15.2: `context/README.md` on every run, from the measurements.** `write.ts`
  renders it, and `ENTITIES.md`, as it has rendered the tables' files since
  0.1.8. The second request, prompt B, is gone, and `src/prompts/write.md` with it.
  - **Why.** It is the file every instruction of ours sends an agent to: the
    line for `CLAUDE.md`, the skill, the server's `context` tool. It was missing
    without a key, with `--claims`, over the model's input limit, and after a
    run without a key it was deleted: in the cases dbtruth is for. And where it
    was there it could be wrong. 0.4.0's "Known limits" lists what four recorded
    runs got wrong in it: claims nothing measured under a heading that said
    confirmed, no "(inferred)" on an inferred join, an overlap given for the
    wrong table. Each release since had added a rule to the prompt for one more.
    A number that code writes needs no rule.
  - **What the second request cost.** 15.2 of the 34.4 seconds of model time on
    the fixture and 27.4 of 69.3 on Pagila, by the runs recorded here, and the
    larger part of the tokens sent. `--dry-run` could show only the first; it
    shows all of it now. The model's sentences that tie tables together are lost.
    What it knows of one table is in its purpose, notes and suspicions, which are
    kept.
  - **The order is by harm.** What loses or multiplies rows raises no error, so it
    comes first. Then every relation, since the agent picks tables from it. What
    was not measured comes last but is always there: a list that leaves something
    out without a word reads as nothing found.
  - **Why it has a limit, and why that one.** An agent's tools cut long answers,
    and cut them where they please. In December 2026 Claude Code's documentation
    says that it warns of an MCP answer over 10,000 tokens and refuses one over
    25,000; Codex cut a tool's output to 10,000 since 0.60.0, in the middle;
    Cursor's read-file tool gave 250 lines at a time. So the file stays near
    10,000 as they count, and what counts most is at the top. dbtruth counts four
    characters a token: names and digits cost more, measured with a tokenizer at
    1.05 to 1.29 times that on real output and up to 1.88 on tables named `t_1`.
    The 418-table database's file is 7,418 by our count and 9,442 by that one, and
    its 95 joins that lose rows and 238 tables with rows are all in it.
  - **What is cut, and what never is.** Headings with their counts, the opening
    and what was not measured are never cut. What was found gives way to the
    relations down to half of the room, and no further, so neither can push the
    other out; among its four lists the long ones are cut first (`level`). Of a
    list the lines that count most stay: the joins that lose the most rows, the
    relations that take part in the most joins. They keep the order of their
    names, so that two runs differ only where the database does.
  - **A name is untrusted, and so is a comment.** Each is put on one line, a
    comment in quotes, cut at 160 characters, and the opening says that it is no
    instruction. A relation whose file is not called by its name has the path
    beside it.
  - **What it gives to paste is SQL.** `compare with lower(btrim("orderStatus"))`,
    with the quotes a name with a capital letter needs, as an ORM such as Prisma
    writes them; the condition of a branch and the overlap of a `PERIOD` key too,
    in the tables' files as well (`sqlName`). Paths in it start at `context/`,
    since an agent's working directory is seldom that one.
  - **What it says of what it leaves unsaid.** `A join that neither names is not
    known to hold`, for the agent that finds nothing on one. The sentence that
    dbtruth is probably not needed is there only when a model described the
    tables and nothing at all was found, empty or left unread.
  - **Tests changed, and why.** Those that pinned the second request: in
    `test/write.test.ts` the ones on prompt B, `fitForWriter` and the model's
    reply (the behaviour each asked the model for is now asserted of the file, in
    `test/contextreadme.test.ts`); the prompt B halves of three tests there; in
    `test/integration.test.ts`, `joins`, `scale` and `sent` the count of
    requests and the lines that said the file was not written; in
    `test/model.test.ts` the prompt's name. `test/readme.test.ts` pinned the
    sentence that the summary can misstate the verdicts, which is no longer so,
    and looked for messages in `write.ts`, whose words are now those of a file.
    `describeKinds` has its new words in `test/verdict.test.ts`. Checks: T0.1's
    and T7.1's `A3` and T7.1's `pack-smoke` listed the prompt; T2.2's
    `A4-prompt`, `prompt-b`, `writer-input`, `writer-scale`, `writer-not-sent`,
    `readme-troubleshooting` and `duplicate-both-ways`, T2.3's and T2.4's
    `prompt-b`, T3.1's `age-up-to-now` and T12.6's `prompts` named what is gone
    and name the tests that hold it now; T1.5's `readme-order` and T10.2's
    `privacy` follow a sentence that moved, and T10.2's `help` one of `--help`
    that no longer speaks of a first request. T7.1's `A5` asked for the output of
    a live run in the documentation; it is now one that anyone can repeat, and a
    test compares it with a run.
  - **Deliberately not done.** No date in the file: the same data would give
    another file each day, and `git log` has the date. No warning that it is out
    of date, which it cannot know; it names `check`, which can. `ENTITIES.md` is
    not folded into it, so that a model's grouping stays apart from what was
    measured. No setting for the 160 characters: a format, like the ten names in
    the summary.

- **T15.3: values spelled in several ways are found on every run.**
  `inconsistentColumns` in `extract.ts` looks for them once the claims are
  measured, and `verifyFound` measures what it finds as a claim.
  - **Why.** In a test on a shop's database, 30 questions with verified answers
    asked of agents that could not query it, all seven wrong answers without
    dbtruth came from a status or a payment method they knew one spelling of. A
    run without a key said nothing of either column, and a run with one could
    only guess: since 0.5.0 a model is shown no values unless asked to. The rows
    tell, with no one to suspect them. The other suspicions are not like that:
    that two tables hold the same thing, or that one is dead, is a reading of
    names and has to be proposed.
  - **What it finds, measured.** The fixture's one, both of the messy shop's, all four
    of a rental company's 12 tables, and on Dolibarr's 418 tables two: a mailbox
    called `INBOX` and `Inbox`, and a last name. Nothing false. Without the bound
    of a column a condition can name (few values, none long, repeated) there were
    six more there, all of them labels and free text nobody filters by.
  - **One statement for a table, grouped, not a distinct count for each column.** The
    sample is grouped by each column in one pass (`GROUPING SETS`) and only the few
    values left are normalized: 25 ms for five columns of 50,000 rows, where a
    sorted distinct count for each took 117. On the 418 tables the whole search
    took under 0.2 seconds.
  - **It is a suspicion like any other**, so it is in the snapshot, `check` measures it
    again, and a run exits 2 for it. Its detail is empty: no model said anything,
    so its line ends with the numbers and no mark of a guess.
  - **Tests changed.** Those that ran on the fixture and allowed only the claims given.
    Where that is the point, the copy they run on has one spelling of each status
    (`ONE_SPELLING` in `test/copies.ts`): `a missing key claimed of the fixture's
    view` in `test/integration.test.ts`; `A3 a run given guesses` in
    `test/keys.test.ts`; `a snapshot with no claims` in `test/remeasure.test.ts`;
    four in `test/sent.test.ts`; the copies of `test/period.test.ts`. Three name
    the column beside the claims: `every full run writes context/snapshot.json`,
    `check profiles only the relations its claims name`, and `--claims measures the
    joins an agent's answer proposes`. The lines a run without a key prints have
    their new words there too.
  - **Deliberately not done.** `check` does not search: it compares what was claimed,
    and a column found since would be a finding of a new run. No other
    normalization, of accents or inner spaces: `lower(btrim())` is what the files
    tell an agent to write. A search cut short by the budget is not reported: the
    README claims no column clean.

- **T15.4: every declared join is measured on every run, and only the request is
  trimmed to the model's input.** `fitToContext` still gives what is sent; what is
  measured and written is the whole extract, and `withDeclared` puts the declared
  joins an answer leaves out beside its claims.
  - **Why.** Over the model's input limit `fitToContext` dropped tables from what is
    sent, and since 0.1.6 the run went on with the trimmed extract: a dropped table
    had no file, no size and no join, and was `not examined` in the snapshot though
    its columns had just been sampled. The larger the database, the less of it was
    in `context/`. And a run with an answer measured what the answer proposed. The
    prompt tells the model to propose every declared join; when it forgets one, the
    README said of a join the server enforces that it is not known to hold, while a
    run without a key listed it.
  - **Compared by pairs of columns**, not by the claim's name, since a claim may give a
    key's columns in another order and is that key all the same. Crossed over, or
    under a condition, it is another join, and the declared one is measured beside it.
  - **Names and bases are read against every table**, sent or not. A model meets the
    name of a table it was not sent in a foreign key or a view's definition, and may
    propose a join from it.
  - **`not examined` has one reason left, the time**, so its line in the README says so
    and names the setting that gives more.
  - **Tests changed.** `over the model's input limit too, a run writes the README, and
    names in it what it did not examine` pinned the loss and gives way to `a relation
    the model had no room for has its file, its size and its declared joins measured
    like any other`; T2.2's `writer-not-sent` and T15.2's `A1-with-a-model` name that
    one now. `every full run writes context/snapshot.json` expected only the
    relations sent to be examined. Counts that rose by the fixture's declared joins,
    two beside the canned claims and three beside those that name none: in
    `test/eval.test.ts` the canned run's score and the missing key claimed of a view;
    in `test/joins.test.ts` the summary's line, `keys are judged in the database` and
    the count of `check`; in `test/mcp.test.ts` that count; in `test/remeasure.test.ts`
    every `unchanged` and the reports beside them; in `test/sent.test.ts` the verdicts
    of `--claims`. There, `a snapshot with no claims` drops the foreign keys of its
    copy, `check profiles only the relations its claims name` compares with the
    relations claimed, and `check --json prints the report alone` runs on an agent's
    claims, so that the comment the documentation shows stays what it was.
  - **Deliberately not done.** The prompt still asks for every declared join, though it
    need not: they are 14% of the characters of an answer for the 418-table database
    and 10% of the fixture's. A prompt is changed on runs with a key, which these
    tasks had none of. `--dry-run` announces and writes the request as before.

- **T15.7: a sample reaches every part of a table, or says that it does not.**
  `sampleSource` bounds the small partitions it reads whole, `extract` sizes a table
  again when a scan contradicts its estimate, and what is read from its start alone
  is marked `firstRows`.
  - **Why.** Every sample has a `LIMIT`, and `UNION ALL` and `TABLESAMPLE` give rows in
    the order of the file, so what the limit cuts off is the newest. `sampleOversample`
    was there to make a cut rare, and nothing looked whether one had happened. On a
    scratch database of a million rows a table, with the orphans among the newest, a
    tree of 180 daily partitions, two tables that had grown past their estimates and a
    view all read `100.0% of ... sampled rows match`, where 91.7, 70.0, 70.0 and 70.0%
    do. Nothing in the output told them from joins that hold, and the README of T15.2
    listed them as such. Now they read 92.5, 69.9 and 70.1%, and the view's line says
    that only its first rows were read.
  - **T8.8's ground for reading small partitions whole was wrong**: that a tree of small
    ones is itself small, and read whole anyway. 200 leaves of 32 pages can hold a
    million rows. And whatever is read whole counts for more than its share: with a leaf
    that had grown since it was analyzed, a join of 75% read 50%. So together they may
    hold as many rows as a join may lose of a sample and still be confirmed: what is
    wrong in them alone is found, as T8.8 wants, and turns no verdict over. The others
    are sampled by `BERNOULLI`, which T8.8 refused for reading every page: of a leaf of
    32 pages that is what reading it whole costs too.
  - **How a wrong estimate shows.** As many rows as the limit allows, or fewer than one
    part in `sampleOversample` of what was asked for, as after a large delete. Within
    that the estimate stands, and the size given can be off by as much. The files' sizes
    are read only then, one statement for one relation, because the listing leaves them
    out for a reason (T2.1): `pg_relation_size` waits for a lock, and here the scan has
    just had it. They are asked for by the relation's number, so no name is in the
    statement or beside it.
  - **Tables that inherit from it** are read by a scan of it and counted by no estimate, so
    a table partitioned the way it was done before Postgres 10 read the same way: its
    own file is empty. Their files count too now.
  - **The rule of three.** With no orphan among n sampled rows up to 3 / n of all may be
    orphans, at 95% confidence. At a `join.confirmed` of 95% that is 60 rows. Said of
    inferred joins alone: a declared one the server enforces.
  - **What it changes for others.** Nothing where the estimate is right: on 14 databases,
    18 runs, 2,810 verdicts, no number and no size moved. A tree whose small partitions
    hold more rows than the bound gives other numbers, closer to those of all its rows.
  - **Tests changed.** `A3 the threshold is the leaf's own pages` in `test/skew.test.ts`
    has a leaf more, since a tree of two small ones leaves neither room to be read
    whole. The catalogs written by hand in `test/extract.test.ts` and
    `test/snapshot.test.ts` have the relations' numbers. The sentence of the README that
    each join finds a match for every value adds `in the rows read`, in
    `test/contextreadme.test.ts` and `test/sent.test.ts`.
  - **Deliberately not done.** A view is not sampled some other way: `random()` over it
    runs all of it, whatever that costs. A tree of more than `sampleMaxLeafBranches`
    leaves is sampled over the parent, as before; its estimate is checked like any other.
    An estimate wrong by less than `sampleOversample` is not corrected, though the count
    of a sample would give a better one: it would move the sizes of every table a little
    on every run.

- **T15.8: a join out of a table too large to read whole is measured on pages of it.**
  When `BERNOULLI` runs into the statement timeout `measureRelationship` takes the
  sample by `SYSTEM`, marks it `byPage`, and tells the joins that follow.
  - **Why.** T11.3 chose the row-by-row sample for the share it gives, and let the
    timeout skip a join that is too slow. That skips every join out of the largest
    tables, ten seconds each, out of a budget of 90 for the whole run. A table of 12
    million rows, 4.3 GB: a second where it is in memory, twenty at 200 MB/s. By
    pages the same sample takes 14 milliseconds. With the timeout at half a second,
    to have a slow disk: before, both joins out of it `not measured`; now 95.0 and
    0.7%, where row by row they are 95.1 and 0.8%.
  - **Which joins.** Any out of a table of as many rows as one that took too long. Rows
    and not bytes, since a relation's estimate is what `verify` has. Where pages take
    too long as well, what does is the lookup in the target, and the next join out of
    the table starts row by row.
  - **`byPage` is in the numbers**, so `check` measures such a join by pages from the
    start, and any other row by row: two shares taken in different ways could differ by
    more than the data has changed. A snapshot of before 0.5.2, all of whose joins were
    sampled by pages, has no mark, and gets none.
  - **Tests changed.** None.
  - **Deliberately not done.** The time a join takes is not weighed against the budget
    that is left, so a run over many large tables can still spend it on the first of
    them; `--budget-seconds` is for that, and what was not measured is listed. A
    fan-out that takes too long row by row where the join did not is told as not
    counted, as since T15.5. No setting for the way back: the timeout is one.

- **T15.5: the rows a join multiplies are counted without an index, said when they
  were not, and watched by `check`.**
  - **Why.** The README of `context/` lists the joins that hold, so what is not
    known of a join on that list matters. T8.10 counted the rows of a key with a
    lookup per sampled key, for the index an indexed target has. Where there is no
    index each lookup reads the whole table. Measured on Postgres 16, 49,980
    sampled rows with 46,133 keys against a million rows of five to a key: not
    done after 60 seconds, and 0.25 joined and grouped. With an index, 0.13 and
    0.22. The timeout is 10 seconds, and `measureFanOut` returned nothing when the
    statement failed, so the join read as one that keeps its rows. A column no key
    is declared on, in a large table, without an index: that is where values
    repeat.
  - **Only a `PERIOD` key is still looked up key by key.** Its ranges can overlap, so
    the rows that match are not bounded by the target's, no hash finds an overlap,
    and the index is there: the key it must point at is one. T12.6's `A7` checks by
    which columns that index is read, on Postgres 18, and went red when that key
    was joined at once too.
  - **A reason, not a silence.** `fanOutSkipped` on the verdict, and `weighingSkipped`
    beside it: a join confirmed on inference was compared with no other key once the
    time was spent, which on a large database is every such join, since the
    weighing comes last, and nothing said so. Both are in `--json`, the snapshot,
    the table's file and the README, and no older reader breaks on them.
  - **`check` compared the hit rate alone**, and the README names `check` for what has
    changed since. A second row for one key in a lookup table doubles sums while
    every row still matches. The test `A5 check reports a key that becomes
    non-unique after the snapshot` measured again and never asked `check`; it does
    now. One row for each key and now several is a regression. Where the snapshot
    holds no count it is a change: the key was the primary key, or 0.7.2 could not
    count and did not say so, and an upgrade alone must not fail a build.
  - **Tests changed.** `A5 check reports a key that becomes non-unique after the
    snapshot` in `test/fanout.test.ts`, above; `a target column that does not lead
    the primary key` in `test/verify.test.ts` pinned a word of the old statement;
    `out of budget, the weighing claims nothing either way` has the reason beside
    it and in its name; `the mark on a PERIOD key` in `test/period.test.ts` reads a
    line of `check` that now says how far the join fans out.
  - **Deliberately not done.** No drift for a fan-out that moves, from 2.7 to 2.9
    say: the advice stays the same. A rejected join's rows are not compared, since
    it is not one to use as it is. A primary key gets no `maxRowsPerKey` of 1: that
    would put a number no query returned into every declared join.

- **T15.6: release 0.7.3 prepared.** Version 0.7.3 in `package.json`, the lock and the
  workflow steps the README and `docs/check-and-ci.md` give, no tag; the "Unreleased"
  sections of CHANGELOG and NOTES become 0.7.3, the CHANGELOG's with what to do when
  upgrading at its head. The skill says what to do about a join that was looked at
  only in part (T15.7, T15.8).
  - **An older snapshot.** `check` was run on every snapshot 0.7.2 had written while this
    version was made: of eight databases, 2,303 claims, all unchanged. Two more, of a
    role that row level security keeps from the rows and of a run without time, had
    claims that 0.7.2 could not measure, and those are told as such.
  - **Tried with agents, twice.** None could query; each had the schema, the line `init`
    gives for `CLAUDE.md`, and `context/` in its folder. The questions, their answers and
    the way to score were older than this version.
    - A business system of 418 tables that the model knows, with a model's claims, 24
      questions. Right with the schema alone: 22 of 24. With 0.7.2's `context/`: 45 of 48.
      With this one: 46 of 48. That shows no difference. It does show that all six agents
      that had the README opened it before any table's file, and that none was misled.
    - A made-up shop of 15 tables, `context/` made with no key, 30 questions, three times
      each. With the schema alone: 75 of 90. With 0.7.2's: 79. With this one: 90. The ones
      it gained are a status and a payment method spelled in several ways, and two
      questions over a join nobody declared: `A join that neither names is not known to
      hold` made each agent take a LEFT JOIN there.
    - It is one model, few runs, and a shop made to have such problems. T15.3 was built
      after this very shop's wrong answers, so it shows that the fix works, not how often a
      database needs it.
  - **Checks changed with this release.** T14.3's `version` check pinned 0.7.2 and now
    takes any 0.x; its `changelog` check allowed one "Unreleased" section above 0.7.2 and
    now allows any sections; its `audit` check takes any 0.x.
  - **Deliberately not done.** Publishing, the tag and the release are the maintainer's:
    run the release workflow with 0.7.3 once this is merged. Between the merge and that
    run the workflow step above names a version npm does not have yet, so the two belong
    close together.

## Where string matching does appear, and why it is syntax, not meaning

- `HOLDS_NO_TEXT` in `safety.ts` names the server's own functions that print
  the types whose values can hold no text. It decides which declared keys are
  shown by what their type is, not by what it is called, which the spec
  allows; it never reads a column's name or values.
- `schemas.ts` matches a claim's table name to an extracted table (exact,
  then case-insensitive, on the display or the qualified name) when the
  model's reply is validated, and spells it as the extract does from then on.
- `safety.ts` checks that a statement begins with SELECT or WITH, quotes
  identifiers, and parses one line of `.env`.
- `isTimeType` in `safety.ts` recognises dates and timestamps, by declared
  type, for a hidden column's year range and the dead-table measurement;
  `DOMAIN_OVER_TIME` beside it the domains over one, by the server's function
  that prints them, never by the domain's name; and
  `isIntegerType` in `safety.ts` the integer types, by declared type, for
  where a join's orphans fall. It also picks the joins that are weighed
  against other keys, and those keys.
- `write.ts` normalises output paths into `context/`.
- `printedSince16` in `snapshot.ts` reads a view's definition as
  `pg_get_viewdef` prints it, by its tokens (words, quoted names, literals,
  parentheses) and the clause words around a FROM list, to drop the
  qualification Postgres before 16 printed and 16 does not. It changes only
  the text the fingerprint is taken over, and decides nothing about what a
  column means.
- `closest` in `mcp.ts` suggests the spellings nearest to a name the catalog,
  or `context/tables/`, does not have. It decides nothing: the name is refused
  whatever the suggestion.
- Verdict ids are prefixed `relationship:` / `suspicion:` so the exit code and
  the summary can tell them apart. A branch's id ends in `[column=value]`,
  its condition as the claim gives it, so that each branch is a claim of its
  own; nothing reads the value back out of an id.

## Known limits, deliberately not fixed

- **A join is unconditional unless its claim names a condition.** It asks
  whether every non-null value of the from-column exists in the to-column,
  over the rows the claim covers. A polymorphic column, one that points at
  different tables depending on another column, can hit 100% against a
  table by a coincidence of small integer ids, and the first live run
  stated such a match as a fact. Since 0.2.0 prompt A claims such a column
  one branch at a time, each measured on the rows its value selects ("A
  polymorphic reference is measured one branch at a time", 0.2.0). A
  discriminator that is not categorical cannot be branched on, and is still
  sent to a suspicion of kind `other`, labelled inferred. And a claim with
  no condition is measured whole, so a coincidental match still reads
  confirmed: on `polymorph`, `comments.commentable_id -> posts.id` does,
  though since T2.2 it says that its values would also match 2 other keys.
- `WITH` is accepted by the statement guard because verify uses CTEs. A
  data-modifying CTE would be refused by the read-only session anyway.
- Structured outputs (`output_config.format`) could replace JSON extraction
  for both prompts now that prompt B returns two fixed keys. One mechanism
  (extract, validate, retry once) still serves both.
- **One sample, one target.** Every measurement over a table larger than
  `sampleRows` reads the same `TABLESAMPLE` pages (`sampleSeed`), so the
  statistics the model saw, the value lists and the join hit rate agree, and
  the query in every verdict reruns to the same numbers. A second sample would
  measure sampling variance, which at this sample size moves a 95% proportion
  by about a tenth of a point, and would not catch a coincidental match: a
  dense small-integer column (quantities, years, small lookup ids) that hits
  100% against an unrelated key does so on every sample, because the
  coincidence is in the data. Sweeping every type-compatible target per claim
  would multiply statements by the table count and report joins nobody
  claimed. The defence is the claim: prompt A proposes joins from names, types
  and constraints, and claims a polymorphic reference one branch at a time.
  What the hit rate cannot tell apart is said beside it: since 0.2.0 a join
  confirmed on inference from an integer column says how many other keys its
  values would fit ("A join confirmed on inference says when its values
  would fit other keys too").
- **The value-length gate is a length, not a shape.** A text column is
  categorical only if it has few distinct values and none longer than
  `categoricalMaxValueLength`. That hides MD5 (32), SHA-1 (40), bcrypt (60)
  and tokens, and it also hides a genuine enum whose labels run long. The
  model still sees the column's name, type, null rate, distinct count and
  longest value, so it loses little. Judging values by character class or
  entropy would be closer to "what does this value mean", which the rules
  forbid.

## Timing

- The spec asks for the fixture run to finish in under 60 s. At the default
  effort (`high`) live runs took 101 s, 68 s and 86 s; `medium` took 79 s;
  `low` took 40 s with identical findings on the fixture. The database took
  0.1 s every time; the rest is two calls to `claude-sonnet-5`.
- 0.1.4 replaced the fixed default with effort by schema size. Measured at
  the defaults afterwards: fixture 51 s and 47 s (effort low, 1,125 schema
  tokens), so the 60 s target is met; Pagila 81 s at low (3,842 tokens) with
  the same findings as the earlier runs at high (162 to 241 s), including all
  21 declared foreign keys confirmed and the partition, activebool and
  original_language_id observations. The bands stay at 4,000 and 12,000
  tokens until a database shows that low is too shallow for its size.

## README

- Section 5 of the spec is rendered for a reader rather than pasted with its
  build instructions ("build first", "put this in the README"). Every rule in
  it is present, in the same order, above the fold.
- The fixture output is pasted from a live run.
- The README's two pictures are drawn by `scripts/readme-images.mjs` from the
  README's own text, and the file and the numbers it shows are compared with a
  run by `test/shown.test.ts` (T12.10). `docs/demo.gif` and `docs/steps/` stay
  in the repository, linked from nowhere in it: npm's pages of 0.6.0 and
  earlier load them from `main`.

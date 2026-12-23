# Changelog

Changes since 0.1.8. What earlier releases changed, and why, is in
`NOTES.md`.

## 0.7.3 (2026-12-23)

**Upgrading.** Run `npx dbtruth` once more and commit `context/`: it has a
`README.md` now, whoever runs it, with an API key or without. `check` reads what
0.7.0 to 0.7.2 wrote, and measures better than they did: it can report as
`regression` a join that they called good on a table's oldest rows alone, and
once as `changed` one whose rows per key they could not count. Neither is a
change in your data, and the run you commit has the right numbers. A run without
an API key can exit `2` where it exited `0`, for a column that spells one value
in several ways; a script may have to expect that. If you installed the skill,
`npx dbtruth init --skill --force` replaces it with this version's. In a
workflow, set `dbtruth-version` to 0.7.3.

- **Every run writes `context/README.md`**, the file an agent reads first, with
  an API key, with `--claims` or with neither, and on a database of any size.
  Up to 0.7.2 the model wrote it in a second request, so without a key there was
  none, and the line `init` gives for `CLAUDE.md` pointed at nothing. dbtruth
  writes it now, from what was measured: the joins that lose rows, that do not
  hold and that multiply rows; the other problems found; every table with its
  size; the joins that hold; and what was not measured. It cannot say other
  numbers than the tables' own files do.
- It is kept short enough for an agent's tool to read whole, about 10,000
  tokens (`--readme-max-tokens`, new): in a large database a list that does not
  fit keeps the lines that count most, and says how many it left out and where
  they are.
- **A run makes one request to the model, not two**, so it costs less, takes
  about 40% less time, and `--dry-run` shows everything it sends. What was
  measured is no longer sent. The model's advice across tables, in its own
  words, is gone with it.
- **A schema too large for the model loses nothing but the model's words.** Up to
  0.7.2 the tables dropped from the request to fit the model's input were dropped
  from `context/` too, with no file, no size and no join. They are read, measured
  and written like the rest now. And every join a foreign key declares is
  measured on every run: before, one that the model, or your agent with
  `--claims`, left out of its answer was in no file.
- `context/ENTITIES.md` is there when a model or your agent said what the
  database is about, with `--claims` too, and is written from what it said.
- The relations' count reads `9 tables, 1 of them partitioned, 1 view`, where
  `9 tables, 1 view, 1 partitioned` read as one relation more.
- In a table's file a share is never rounded to none or to all: 4,999 of 5,000
  is `over 99.9%`, not `100.0%`. And the SQL a line gives to paste has the quotes
  that a name such as `orderStatus` needs.
- **Every run finds the columns that spell one value in several ways**, such as
  `shipped` and `SHIPPED`, with no model to suspect them. Up to 0.7.2 only a model
  could propose one, and it is shown no values by default. So a run without a key
  can now exit `2` where it exited `0`: it found something your agent must know.
- **A join is no longer called good on a table's oldest rows alone.** A sample is
  read up to a limit, and rows come in the order they were written. Where the limit
  cut it, on a table that has grown since Postgres last analyzed it, or one of many
  small partitions, only the oldest rows were read and nothing said so: a join that
  loses 30% of its rows read `confirmed, 100.0% of 150000 sampled rows match`.
  dbtruth sees now that the size it went by is wrong, takes it from the files as
  they are, and samples the whole table. A `check` with a snapshot of an older
  version can call such a join a regression: it was never right. Its size in
  `context/` is right too.
- A view cannot be sampled, so of a large one the first rows are read. Every line on
  a join from it says so now.
- **A join out of a very large table is measured where it was given up.** Its rows
  are sampled one by one, which reads the whole table, and on one of several
  gigabytes that can take longer than the 10 seconds a statement has. Up to 0.7.2
  every join out of such a table read `not measured`, ten seconds each. It is
  measured on whole pages of the table now, which takes a moment, and says so.
- `context/README.md` says so when a join was tested on so few rows that a broken one
  could have passed, and a table's list of values says when it is from a sample.
- **A join that multiplies rows is found on a large table without an index.** Up
  to 0.7.2 the rows of each key were counted one key at a time, which there ran
  into the timeout, and the join read `confirmed, 100.0%` with no word of it,
  though every sum taken through it was several times too high. They are counted
  in one read now: 0.2 seconds for a million rows, where it was over a minute.
  When they still cannot be, the join's line and the README say that it may
  multiply rows. So does the line of a join there was no time to compare with
  other keys: its match may be chance.
- **`check` sees a join that starts to multiply rows.** A key that held one row and
  now holds several is a `regression` and fails the default build. Up to 0.7.2
  `check` compared how many rows match, and they all still do.
- A join that most rows fail is in the files of both its tables, with its
  numbers. Up to 0.7.2 it was left out, so an agent that joined on the names
  lost those rows without a word: on a real ERP database that was 52 joins,
  nearly all of them real, with 0 for "none". Its line, `measure_join`'s answer
  too, no longer says that the columns do not relate, which the numbers cannot
  show.
- A confirmed join that loses rows all the same says how many, where they lie,
  and what an inner join does.
- A table that row level security filters no longer reads `no rows`, and one
  the role may not read says so beside its size.
- A table's comment is in its file, in quotes.
- `(inferred)` is on every join no foreign key declares, whatever the model
  called it, and on every sentence on what a table is for.

## 0.7.2 (2026-12-23)

**Upgrading.** Only the README is new, for its page on npm. There is nothing to
measure again: `context/` stays as it is, and `check` reads what 0.7.0 and 0.7.1
wrote. In a workflow, set `dbtruth-version` to 0.7.2 or leave it.

- The README links the GitHub Action where it first names it.
- The README says in plain words what dbtruth is for, shows six pictures instead
  of two, and numbers the steps of the quick start. Nothing it said is gone.

## 0.7.1 (2026-12-22)

**Upgrading.** There is nothing to measure again: `context/` stays as it is, and
`check` reads what 0.7.0 wrote. In a workflow, set `dbtruth-version` to 0.7.1.
Coming from 0.6.0 or older, do what 0.7.0 asks for below.

- An install brings the versions dbtruth was tested with, and no others: all 23
  packages are fixed at one version each. Up to 0.7.0 most were asked for by a
  range, so a new version of any of them reached `npx dbtruth` and the Action on
  the day it came out. A fix in one of them now comes with a release of dbtruth;
  `SECURITY.md` says how to take one sooner.
- A database URL pasted with a space before or after it connects. One before it
  gave `the host in the URL was not found; check its spelling`, one after it a
  database that does not exist, and nothing showed why: dbtruth never prints the
  URL, and GitHub hides a secret.
- A release is built and tested in one job and published by another, which holds
  the right to publish and installs nothing but npm. Until now the development
  packages ran in the job that held it.
- The README compares what you get without dbtruth and with it: three
  questions about the test database, each asked by the names alone and then
  with what `context/` says, and the two numbers. A test runs every query of
  it, and holds dbtruth's side to the words a run writes.

## 0.7.0 (2026-12-22)

**Upgrading.** Run `npx dbtruth` once more and commit `context/`. Until then
its files hold what the older version wrote, a value from an error message or a
table's older name among it, and `check` measures by the rules they were
written with. In a workflow, set `dbtruth-version` to 0.7.0. More key columns
are hidden than before: to send one with `--with-samples` all the same, name it
with `--reveal table.column`.

- A foreign key to a partitioned table is one join. Up to 0.6.0 it also read
  as one join to each partition under the target, each reported not measured
  (`unknown table accounts_1`), counted among the joins the schema declares
  and sent to the model as a key to a relation it is never shown. A database
  with such a key sees its schema fingerprint move once, so its first `check`
  after the upgrade notes that the schema changed.
- The query kept for one branch of a conditional join to a non-unique key
  reruns. Up to 0.6.0 the fan-out statement was appended after the note that
  gives `$1`, which put the `;` ending the join's statement inside a comment,
  and a weighed branch lost the end of its fan-out statement. The numbers
  were right; the query handed out with them could not be rerun.
- A member of the role that owns a table, inheriting its privileges, now
  counts as the owner under row level security, as Postgres counts it: where
  the table does not force its policies, the member's measurements over it are
  taken. Up to 0.6.0 such a member was told the table was filtered, and every
  claim over it came back `unverifiable`.
- A statement that fails is told in the server's words only where they cannot
  quote a value from a row: a column, table or operator that dbtruth's own
  statement names, a refused privilege, a timeout or a cancel, a write refused
  in the read-only transaction. Any other is told by its code: `the statement
  failed (SQLSTATE <code>)`. Up to 0.6.0 a view that casts text to `regclass`
  or `regtype`, or calls a function that raises an error under a code of its
  own, could put a row's value into `context/`, an answer of `dbtruth mcp` and
  the request a run sends, without `--with-samples` too. Files written before
  hold what they held until the next run.
- A view that fails with the code of a lost connection, because a function
  raises it or a foreign table's server is down, is reported as not measured.
  Up to 0.6.0 it stopped the whole run with `database connection lost`.
- A declared key is shown whatever its values only when its type can hold no
  text: a number, a uuid, a date or time, a boolean, an enum, a network address
  or a bit string, or a domain over one of these. Up to 0.6.0 any type not
  named like a text type passed. So the values of a key typed as a domain over
  text, or as `citext` installed outside the search path, were in the sample
  rows `--with-samples` sends. And with or without that flag, a join's
  condition could be measured on such a key of at most 50 short values, which
  tells whether a guessed value exists. A key typed as an array, a range, a
  composite type or a type an extension adds is now hidden too, whatever it
  holds; `--reveal table.column` shows one.
- A foreign key with a `PERIOD` (Postgres 18) is measured as the server holds
  it: a row matches when rows of the target together cover its range. Up to
  0.6.0 the ranges were compared for equality, so a key the server enforces
  could be rejected with no row matching, and left out of `context/`. Its line
  now says to join on the ranges overlapping, and how far that fans out.
- A column typed as a domain is taken for a date or a timestamp by the type
  under the domain, not by the domain's name. Up to 0.6.0 one named like
  `timestamp_ms` over a `bigint` was taken for a timestamp, which failed its
  table's statistics, so the whole table was reported as not measured. And a
  domain over a date or a timestamp with any other name was not taken for one:
  its column now ages a table suspected dead, and the years of its oldest and
  newest value are sent, as a date column's are. `--hide table.column` keeps
  them back.
- `check` measures a claim by the rule its snapshot was measured by, so neither
  of the two changes above fails a build before the next `npx dbtruth` writes
  `context/` by the new rules. One case is listed as improved, which fails only
  under `--fail-on change`: a table that 0.6.0 called dead by its date columns,
  and that a column typed as a domain now dates as newer.
- Every relation gets a file of its own under `context/tables/`. Up to 0.6.0
  two whose names come to one file name, such as `a/b` beside `a_b`, shared
  it, and the first was dropped without a word. The second now ends in `~2`,
  a table whose name is a file name as it is keeps that file, and `context`
  over MCP finds each by the table's name.
- No two relations are called the same. A table of `public` with a dot in its
  name is written with its schema, `public.sales.orders`, and a schema with a
  dot or a quote in its name in quotes, `"a.b".c`. Up to 0.6.0
  `public."sales.orders"` and the table `orders` of schema `sales` were both
  `sales.orders`, and a declared key to one was measured against the other and
  could read `rejected`. A database with such a name sees it change once: run
  `dbtruth` again and commit `context/`, since `check` against an older
  snapshot lists the relation under both names.
- The age of a large table suspected dead is read from its indexes: a date or
  timestamp column that an index leads with costs one lookup. Where a column
  has no such index a sample is read first, and every row only when nothing in
  the sample is recent. Up to 0.6.0 every row was always read, and a table that
  took longer than the statement timeout came back `unverifiable`. Verdicts
  mean what they did. A table a sample shows to be alive carries
  `ageDaysAtMost` in place of `ageDays`: its newest value is no older.
- The MCP SDK is 2.4.0 and `zod` at least 4.6.6, both outside the advisories
  `npm audit` reported when 0.6.0 was installed. None of them could be reached
  in dbtruth, which serves MCP on stdio only.
- The README is new: a quick start for each kind of reader, what a run writes,
  and beside each promise a way to check it. What it shows is real output, and
  a test compares it with a run.
- The workflow steps, there and in `docs/check-and-ci.md`, name the version of
  dbtruth to run. Without `dbtruth-version` the Action runs a default of its
  own, 0.4.1 at the time of writing, which cannot read a snapshot that holds a
  foreign key of more than one column. Add the line to a workflow you have.
- The skill says what a run sends as it has been since 0.5.0: the schema and
  statistics, and no sample rows. `npx dbtruth init --skill --force` replaces
  the one a project has.

## 0.6.0 (2026-12-21)

- **`dbtruth mcp` sends no values by default.** `describe_table` listed the
  values of categorical columns on every call, so an agent learned through
  the server what a person running the CLI does not send without
  `--with-samples`. It now answers with names, types, counts and rates
  only. Start the server with `dbtruth mcp --with-samples` to have it list
  them again. Nothing else the tools answer changes.
- **`--hide table.column`** keeps one column's values in the database
  whatever else would show them (`--with-samples`, `--reveal`, a declared
  key): no value list, no sample cell, no year range, no condition counted
  on it. Repeatable; for a full run, `check` and `mcp`. A run records the
  hidden columns in `context/snapshot.json`, and `check` hides them again
  unasked. A name that matches no column is warned about.
- A foreign key over more than one column is measured whole, and a broken one
  no longer passes `check`. Up to 0.4.5 such a key was split into one
  relationship per column, each of which can match every row while the key
  itself is broken: on the new `composite` fixture the pair matches 75 of 100
  rows where each column alone matches every one. A row with a null in any of
  its key columns is not an orphan, as a null single column was not. Nothing
  moves for a key over one column: same id, same statement, same numbers, and
  a snapshot written by 0.4.x still checks unchanged. A database that declares
  a composite key sees its schema fingerprint move once, since its
  description was wrong before.
- A join is now measured for fan-out as well as for orphans. A join to a key
  that is not unique matches every row, reports no orphan and still multiplies
  rows: on the new `fanout` fixture it turns 500 rows into 550 and a
  `SUM(total_cents)` of 500,000 into 550,000. Such a join carries
  `maxRowsPerKey` and `fanOut` and says in words that an aggregate through it
  double-counts. A join to a whole primary key sends no extra statement, since
  one row per key is a fact of the schema. Every measurement also says whether
  it was `exact` or taken on a sample.
- A relation that row level security filters for the connected role is no
  longer measured: every claim over it is `unverifiable` with the reason,
  where a filtered table used to be reported as a confirmed dead table and a
  good join out of it as rejected. `doctor` counts them before a run and the
  summary repeats the count. Bypassing roles are unaffected: a superuser, a
  role with `BYPASSRLS`, or the relations' owner where they do not force it.
- A partition small enough to fit in a few pages is read whole instead of
  sampled, and a partitioned table is sampled leaf by leaf rather than through
  its parent. One percentage derived from the whole tree used to be pushed
  down to every partition, and because `TABLESAMPLE SYSTEM` picks whole pages,
  a one-page partition returned all of its rows or none: on a tree of 200,000
  rows beside a 50-row partition holding the only odd value, seven of the ten
  sample seeds missed it and the column was reported clean, the same way on
  every rerun. A plain table's statement is unchanged.

## 0.5.2 (2026-12-19)

- A join's rows are now sampled one by one (`TABLESAMPLE BERNOULLI`), not a
  page at a time. Orphans that sit together on disk, such as one bad
  import's, used to come into a sample all together or not at all, so a
  large table's hit rate moved with the seed: on 200,000 rows with 10%
  orphans in one block, ten seeds gave 0.857 to 1.000, and now give 0.894
  to 0.904. The sample still reads every page of the table, as a full scan
  does. Only the table the join starts from is sampled; each sampled value
  is looked up in the whole target with a plain `NOT EXISTS`. A large
  table's numbers can move once on upgrade. `check` measures a snapshot
  written before this as it was written, so it reports no change for it.

## 0.5.1 (2026-12-19)

- **No API key needed for most of `context/`.** `npx dbtruth --claims <file>`
  measures what your own coding agent proposes, in place of the Anthropic
  API: Claude Code on a Pro or Max plan reads what `--dry-run` writes,
  writes its answer to a file, and dbtruth validates it as it validates the
  API's reply and measures every claim in it. No request is made to any
  model, with a key or without. The skill holds the steps; ask Claude Code
  to build `context/` with no API key. `context/README.md` and
  `context/ENTITIES.md` still need the API. See `docs/agents.md`.
- A run without a key, and `doctor`'s note for a missing key, now say how.
- The README says how dbtruth differs from Schemap and semlayer.
- A run without `ANTHROPIC_API_KEY` now also measures a foreign key that a
  partitioned table's partitions declare and the table does not, as a join
  of the table over every partition. On Pagila, 0.5.0 measured 19 of the
  22 declared joins and missed `payment`'s three; 0.5.1 measures all 22.
  The model is given those keys too, and told to propose them as stated.
- The instructions sent to the model no longer say that it always receives
  sample rows and lists of values. Since 0.5.0 those are sent only with
  `--with-samples`, and the instructions now say so.

## 0.5.0 (2026-12-18)

- **Behavior change: a run sends no row values unless you ask.** By default
  a full run now sends the schema and per-column statistics only, what
  `--no-samples` did: no sample rows and no lists of values. The new
  `--with-samples` sends what the default sent before, and `--reveal` shows
  a column only with it. `--no-samples` is still accepted; it changes
  nothing, and says so. The line printed before the first request says
  whether any value is sent. Without values the model cannot tell
  `'Pending'` from `'pending'`, or which value of a type column selects
  which table, so it proposes less: add `--with-samples` for that.
- A run without `ANTHROPIC_API_KEY` no longer stops. It sends nothing to a
  model, measures the joins the schema's foreign keys declare, writes
  `context/tables/` and `context/snapshot.json` as any run does, and says
  what it did not write and why: `context/README.md`, `context/ENTITIES.md`,
  what each table is for, the joins no foreign key declares, and the
  suspicions, which need the model. The exit code keeps its meaning (2 when
  a declared join is broken); a missing key is never 1.
- `docs/setup.md` has the SQL for a role that can only read, with the
  default privileges for tables made later, and advises a read replica or a
  staging copy; the warning for a server that accepted the write test links
  to it.
- `--dry-run` shows what a run sends before anything is: it reads the
  database as a run does, writes the body of the first request to
  `context/dry-run-payload.json` (or `--dry-run=<file>`), and sends nothing,
  not even the key check, so it needs no key. The file is exactly what the
  Anthropic SDK is handed. A run's second request is written from the
  model's reply to the first, so it cannot be shown in advance.
- `SECURITY.md`: what a run sends, by default and with `--with-samples`,
  and what it never does; no telemetry; no install scripts, provenance and
  the runtime dependencies; the read-only guarantees; how to report a
  vulnerability. The README opens with what leaves your machine, and shows
  how to try dbtruth on its test database in three commands.
- A connection that is not encrypted, to a server that is not on your
  machine, is named: `dbtruth`, `check` and `mcp` warn of it on stderr, and
  `doctor` fails it. The Postgres driver encrypts only when the URL asks for
  it, so end such a URL with `?sslmode=verify-full`, or with
  `?sslmode=disable` if a plain connection is meant. Nothing that ran before
  is refused.
- Not in this release, though the documentation named 0.5.0 for them:
  composite foreign keys measured whole, and row level security detected.
  Both are built and are in Unreleased above; the pages no longer name a
  release for anything.

## 0.4.5 (2026-12-08)

- A schema too large for the model's input loses its least joined tables
  first, by how many foreign keys each declares or is pointed at by, where it
  lost the end of the alphabet. Choosing them took 21.9 s on 3,000 relations
  and now takes a tenth of a second.
- Sampling a large table is about a third faster: distinct values are counted
  byte by byte, not under the database's collation, which gives the same
  counts (a 500,000-row table of 30 columns: 668 ms to 470 ms, and 797 ms to
  508 ms under an English ICU collation). More large tables fit a time
  budget. A column whose own collation is nondeterministic is counted as
  before.
- The README is the short version: what dbtruth does, the three steps, a
  quick start and what leaves your machine. Everything else moved, word for
  word, to pages under `docs/` (setup, commands and troubleshooting; agents;
  check and CI; what it sends; how it works) and to `CONTRIBUTING.md`, and
  the README links each. A link to a section of the README, such as
  `#troubleshooting`, now finds it on its page.
- A missing primary key is no longer reported of a view or a materialized
  view, which Postgres refuses a key on: the suspicion is rejected from the
  catalog, where it was confirmed and made the run exit 2. A table,
  partitioned or not, is measured as before. A snapshot that holds such a
  claim confirmed reads it as improved on its next `check`.
- A schema has one fingerprint on every Postgres from 12 to 18, so `check`
  no longer notes "the schema changed since the snapshot" after an upgrade
  of Postgres, or between a snapshot written on one major version and the
  same migrations run on another (but for two rare cases `NOTES.md` names),
  when nothing changed. Before 16, Postgres prints a view or materialized
  view that reads one relation with each column qualified (`SELECT orders.id
  FROM orders`), and 16 does not; the fingerprint now takes each definition
  as 16 and later print it. A view redefined with the same columns still
  changes it.
- Once, on Postgres 12 to 15: a snapshot of a database with such a view
  gets a new fingerprint, so the first `check` with this version notes that
  the schema changed. Notes never fail a build; run `npx dbtruth` and
  commit `context/` to write the new one. A snapshot written on Postgres 16
  or later keeps its fingerprint.
- A run whose connection the server ends while a statement runs, as a
  restart or an administrator does, stops with the server's reason,
  `database connection lost: terminating connection due to administrator
  command`, where it said `Connection terminated unexpectedly`.

## 0.4.4 (2026-11-14)

One fix, released alone: dbtruth is safe behind a pooler in transaction mode.

- A pooler in transaction mode is safe (Supabase's port 6543, a Neon host
  ending in `-pooler`, PgBouncer with `pool_mode = transaction`). dbtruth sets
  nothing on the session: each statement runs in a read-only transaction of
  its own, with its timeout, and is rolled back at once. Up to 0.4.3 the
  session's read-only mode and timeout stayed on the pooled server connection
  for the next client, whose writes then failed with 25006, and dbtruth's own
  statements could run on another server connection without them.
  Statements started together on one connection, as two MCP tool calls can,
  take turns. From Postgres 13 the transaction travels with its statement in
  one message, so a run on a distant server takes as long as before (300
  relations at a 20 ms round trip: 14.5 to 14.8 s, against 14.5 to 14.6 s
  with 0.4.3); on Postgres 12, and for the few statements with bind
  parameters, it takes three round trips. Connecting takes four round trips,
  down from seven.
- A statement's text with a semicolon in it is never sent, so no text can end
  the read-only transaction it runs in and write after it. No statement
  dbtruth builds holds one; a table or column with a semicolon in its name is
  described from the catalog and reported unmeasured.

## 0.4.3 (2026-11-12)

Five changes from a review of 0.4.2's code against what a user meets first,
and a cleanup.

- Value visibility: a column's values are shown only when they repeat in
  earnest: on top of at least one repeated value, at least two non-null
  sampled rows per distinct value on average
  (`--categorical-min-rows-per-value`, `DBTRUTH_CATEGORICAL_MIN_ROWS_PER_VALUE`;
  1 is the old rule). The known gap of 0.4.2, 25 employees' first names shown
  once two shared one, is closed. A key or revealed column lists its values
  by its own non-null count, not the sample's row count. The snapshot records
  the setting, and `check` measures no condition under a snapshot whose
  setting is lower than this run's.
- `dead_table`: the age is taken over values up to now, so a date still to
  come, such as an expiry, keeps no table alive. A table confirmed dead by
  age alone, with rows in it, is reported as unchanged, not unused: its line
  in `context/tables/` says that no row is newer than that many days and that
  this does not show it unused; prompt B is told never to call such a table
  unused or removable, prompt A not to propose a reference table as dead for
  its age, and the skill reads such a table as reference data.
- `duplicate_entity` is measured both ways: the first table's sampled rows
  against all of the second, as before, then the second's against all of the
  first (`totalReverse`, `matchedReverse`, `overlapReverse`), from the same
  cast; the verdict is confirmed when either share reaches
  `--duplicate-overlap`, so a table that holds a copy of a smaller one is its
  duplicate whichever the analysis named first. An other way that could not
  be measured leaves the first way's numbers as they were.
- Joins on weak evidence are counted apart: the summary reads
  `relationships: 2 confirmed, 1 on weak evidence, ...`, and such a join's
  line in `context/tables/`, and `measure_join`'s answer, lead with
  "confirmed on weak evidence". The verdict stays `confirmed`, as before.
- Relations are read most joined first, by how many foreign keys each
  declares or is pointed at by, then in catalog order, so a budget too small
  for every relation covers the joins the schema declares rather than the
  start of the alphabet; the output keeps the catalog order. The summary adds
  `not examined: <names>, and <n> more` when any was left out.
- Cleanup, no behavior change: `errorMessage` shared from `safety.ts`;
  `profile`, `tableFile` and the MCP tool handlers split into named parts;
  nested ternaries replaced; the CLI's `--url`, `--dotenv` and tunable flags
  declared once; step comments renumbered.

## 0.4.2 (2026-09-27)

- `init`'s next steps leave out those already done: `fill in .env` once the
  `.env` it found sets both `DATABASE_URL` and `ANTHROPIC_API_KEY`, and `run
  npx dbtruth` once `context/snapshot.json` is beside that `.env`; `run npx
  dbtruth doctor` stays, since it checks each person's own `.env`.
  On native Windows its `claude mcp add` line starts the
  server through `cmd /c`, as PowerShell and cmd take it (typed in Git Bash,
  `cmd //c`); WSL gets the plain form.
- README: what each of the three steps needs, with the Anthropic API key
  from console.anthropic.com, which a Claude subscription does not include;
  in step 1, removing the `#` before each setting and running `doctor`
  before the run; on native Windows (Git Bash included, WSL not), the server
  started through `cmd /c` always, not only after "Connection closed", and
  in Git Bash typed with `//c`, since Git Bash turns a lone `/c` into `C:/`;
  both `.mcp.json` forms written out, the one for native Windows through
  `cmd`; the line in `CLAUDE.md` optional with the skill, and how to see that
  the agent uses dbtruth; where the Action's secret goes; and in CI, which
  database a pull request's check should get (a copy of the measured data
  with the pull request's migrations applied), with a job that runs Postgres
  as a service container for a database GitHub's runners cannot reach.

## 0.4.1 (2026-09-27)

- License: from 0.4.1, dbtruth is under the PolyForm Shield License 1.0.0
  instead of MIT. It is free to use for any purpose, at work included, except
  to provide a product that competes with dbtruth. 0.4.0 and earlier stay
  under MIT, and `NOTICE` keeps the MIT notice for code contributed under it.
- README: a section "In three steps" before the quick start; the Team tier's
  price ($29 per team per month, or $290 per year) and its waitlist, the
  pinned issue #14; the Action runs on private repositories for free until
  the Team tier opens.

## 0.4.0 (2026-09-26)

0.4.0 also carries the two sections below: 0.3.0 and 0.2.0 were not published.

- `npx dbtruth mcp` serves an agent four tools over MCP, with no model and no
  API key: `context` returns the files in `context/`, `describe_table` a table
  as the database holds it now, `measure_join` measures a join as a full run
  does, and `check` reports what `dbtruth check` reports. A name the database
  does not have is refused with the closest names. `--project` names the
  project; else Claude Code's `CLAUDE_PROJECT_DIR`, else the directory the
  server starts in. Each call has 20 seconds (`--mcp-call-budget-seconds`).
- `init`'s next steps end with the `claude mcp add` line.
- `npx dbtruth init --skill` also installs the dbtruth skill for Claude Code,
  `.claude/skills/dbtruth/SKILL.md` at the repository root, which tells the
  agent to read `context/` and to call `measure_join` before a join `context/`
  does not list as confirmed. A skill already there is left as it is and
  `init` exits 1; `--force` replaces it, and never the `.env`. The package
  ships the skill in `skills/`.
- A connection the server closes while dbtruth waits, such as during the
  model's answer, is now `database connection lost: <reason>` on the next
  statement, not a crash with Node's stack trace.
- `doctor`'s line for a missing key says that `mcp` needs none either.
- A relation dbtruth could not sample, one the role may not read or a
  materialized view never refreshed, now says why (`unmeasured`) in what the
  model is sent, next to its null rates and distinct counts of 0, and
  `describe_table` shows neither number for it.
- A statement that fails on a value in the data, such as a view whose cast
  fails on a row, is now reported as `a value could not be read (SQLSTATE
  <code>)`, never in the server's words, which quote the value.
- The line of a declared join that could not be measured no longer calls it
  inferred.
- A table's file states a confirmed problem by its numbers, then gives the
  analysis's description of it marked `(inferred)`. The numbers of a problem
  over two tables, such as a duplicate table's overlap, name the table they
  were measured over, in the table's file and as the verdict's `over` in
  `--json`, the snapshot and `check --json`. The model, which writes
  `README.md` and `ENTITIES.md`, is told to list under a confirmed heading
  only what was confirmed, to say what a confirmed problem's numbers show
  rather than repeat the analysis's description, to give a duplicate
  table's overlap as a share of the rows of the table named in `over`, by
  its name, and to say that the analysis found no declared foreign key
  behind a broken join it inferred. Both prompts now say that values
  withheld from the model are still read by the measurements, and tell the
  model never to call a column hidden, nor to write that one cannot be
  inspected, tested or verified.
- A materialized view that has never been refreshed is no longer given a
  count of 0 rows, since reading it raises an error: a dead table's numbers
  for it are `populated 0`, which confirms it dead on its own, and its file
  says `never refreshed (reading it raises an error)` where it said `no
  rows`. `--json` gives every materialized view's `populated` in `tables`.
  The model is told what `populated` means, and never to say that such a
  view has no rows or returns nothing.
- A duplicate table suspicion between two views or materialized views is
  decided by their definitions, compared in the catalog: `sameDefinition 1`
  confirms it and `sameDefinition 0` rejects it, so no table file lists a
  wrong pair, and the model is told to leave it out. It was measured by
  their rows, and was empty beside a materialized view never refreshed,
  which cannot be read. Two views whose queries differ are now rejected
  even when they return the same rows. A pair with a table in it is
  measured by its rows, as before.
- `--json` gives each relation's comment in `tables`. The model that writes
  `README.md` and `ENTITIES.md` is sent it too, and told that a comment
  belongs to the relation that carries it, to restate an unverifiable claim
  or a suspicion's detail only for the relations and columns it names, and
  to label a cause the analysis gives `(inferred)`. The analysis is told to
  name in a duplicate table suspicion exactly the two relations it says
  duplicate each other.
- The README says that `context/README.md` and `ENTITIES.md` are the model's
  summary of the verdicts and can misstate what they summarize, and where
  the measured numbers are.

## 0.3.0 (not published: shipped in 0.4.0)

- Every full run also writes `context/snapshot.json`: the claims, each
  verdict with its query and numbers, the settings they were measured with,
  and the schema with a fingerprint, for `check` to measure again. It is
  written in a fixed order and without a timestamp, so it changes only when
  the data, the schema or the claims do; commit it with the rest of
  `context/`. A dead table's age is now counted in whole days, rounded up, so
  that it stays the same from run to run until the data is a day older; a
  table is dead, as before, once its newest row is more than `staleAfterDays`
  days old.
- `npx dbtruth check` measures again what `context/snapshot.json` claims, with
  no model and no API key, and exits 2 when the database now contradicts it: a
  relationship that broke, a suspicion that came true, a table or column a
  claim names that is gone, or a relation added or dropped since. It prints a
  line for each claim that moved and each relation added or dropped, then the
  count of each class, on stderr.
  `--fail-on change` also fails on drift, improvements and other changes, and
  `--fail-on never` only reports; `--snapshot <path>` checks another file, and
  `--check-hit-rate-tolerance` sets how far a hit rate may move before it is
  drift. It measures with the settings the snapshot was measured with and never
  runs a query stored in the file. `doctor`'s line for a missing key now says
  that `check` needs none either.
- `check --json` prints the report on stdout (its `report` field is the
  format, 1), and `check --markdown <path>` writes it as a pull request
  comment: the counts, what fails the default build in a table, the rest
  folded, at most 50 rows, names as code, no query or reason. A comment file
  that cannot be written exits 1.
- The GitHub Action FilipKalcic1/dbtruth-action runs `check` on every pull
  request, keeps one comment updated in place, fails the job on a regression
  or a stale item by default, and skips a pull request from a fork, which gets
  no secrets. The README has a CI section.
- A file of the last run under `context/` is replaced by the new one, and
  only a file this run does not write again, such as a renamed table's, is
  removed. One that cannot be removed, held open by another program on
  Windows or in a directory this user cannot write, is reported like a file
  that cannot be written, and the other files are still written. It used to
  stop the run, after the model calls.
- README: a Team tier section. It says what a team will pay for (the GitHub
  Action on private repositories), what stays free forever, and that no
  database content passes through a server of ours. The price and the
  waitlist link are placeholders for now.

## 0.2.0 (not published: shipped in 0.4.0)

- `npx dbtruth --version`, or `-v`, prints the version.
- Runs from anywhere inside a repository: the `.env` nearest to the current
  directory is read, looking up to the repository root, and a file further up
  is named on stderr, as is a `.env` that could not be read.
  `--dotenv <path>` reads a settings file elsewhere. The "no database URL"
  error lists where it looked and how to fix it.
- `npx dbtruth doctor` checks the setup a full run needs, one line per check,
  `ok`, `FAIL` with what to fix, or `note` for what is worth knowing, such as
  a missing API key, without spending a token, and exits 1 when something must
  be fixed.
- `npx dbtruth init` writes a `.env` with the settings commented out at the
  repository root, or in the current directory outside a repository, and
  prints the next steps. It leaves a `.env` that is already there as it is,
  never edits `.gitignore`, and warns, with the line to add, when `.gitignore`
  does not ignore `.env`.
- A failed connection is told in one sentence per cause (nothing listening,
  host not found, authentication failed, no such database, SSL required,
  timeout), never in the driver's words, which could quote the user, the host
  or the database. Connecting is bounded by the statement timeout, and a
  server that refuses to set up a read-only session is disconnected.
- A missing API key is told in dbtruth's words only: "no API key found" is no
  longer followed by the SDK's sentence, which named ways to sign in dbtruth
  does not use. A key that is set but cannot be sent keeps its reason.
- A table never analyzed, and a partitioned table, which autovacuum never
  analyzes, are sampled across all their pages and partitions. Their size was
  unknown, and the sample then read the oldest rows or the first partition;
  their size now comes from the partitions' estimates or is scaled up from a
  count over a few pages (`--pilot-pages`), and the per-table file says when
  it was estimated from a sample. Temporary tables are no longer listed.
- A column that points at different tables depending on another column, such
  as `commentable_id` beside `commentable_type`, is measured one branch at a
  time: when that column is categorical, the model claims one relationship
  per value of it, each is measured on the rows that hold its value and gets
  its own verdict, and the per-table files give the condition, as in `when
  commentable_type = 'photo'`. The value is sent to the database as a
  parameter, never as SQL.
- A broken join from an integer column into an integer primary key says
  where its orphans lie: how many above the key's highest value, how many
  below its lowest, and the rest inside its range. The per-table files give
  the place with the count, as in "60 orphans, all above the highest
  customers.id"; the model, which writes `README.md`, is told what each place
  usually means, and to give it as a hint, not a cause.
- A join inferred from an integer column that the data confirms is compared
  with the other integer keys that fill most of their range
  (`--dense-key-share`), among the first `--weak-evidence-max-candidates`
  that hold rows. When its values would also fit one or more of them, as a
  quantity from 1 to 5 fits every table's id, it stays confirmed: the
  per-table files and the model say how many, and that the match alone does
  not prove it, and the summary line counts it (`3 confirmed (1 on weak
  evidence)`).
- What the model is sent to write `README.md` and `ENTITIES.md` is held to
  `--model-max-input-tokens`, as the schema is: over it, the verdicts'
  queries are left out, and when even that is too large, those two files are
  not written. The line that starts `write:` says so.
- README: a quick start that runs `doctor` before the first run, a
  troubleshooting table with a row for every message dbtruth prints when
  something is wrong, and the commands, with those not built yet marked as
  coming. The Monorepos paragraph says where `context/` is written. The `.env`
  example no longer has a comment on the model's line, which became part of
  the model id when copied.
- Development: `npm run verify` runs the typecheck, every test, the build and
  a smoke test of the packed package; `npm run acceptance` scores the tasks of
  `BUILD_PLAN.md`. Nothing changes for users of the CLI.

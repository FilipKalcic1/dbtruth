# Security

What dbtruth sends, where, and what it never does, as the code does it.
[docs/privacy.md](docs/privacy.md) says the same at more length.

## What is sent to the Anthropic API

Only a full run, `npx dbtruth` with `ANTHROPIC_API_KEY` set, sends anything
to a model, and only to the Anthropic API (or the address in
`ANTHROPIC_BASE_URL`), with your key. `doctor`, `check`, `init`, `mcp`, the
GitHub Action, `--dry-run`, a run with `--claims` and a run without a key
send nothing to it;
`doctor` asks it only whether the key works with the model, by the model's
name.

**By default** the first request describes the database by its schema and
statistics, with no sample rows and no lists of values:

- the database's name (never its URL, host, user or password);
- for each relation: its name, schema and kind, its comment, the SQL of a
  view or materialized view, whether a materialized view was ever refreshed,
  its partition count, its primary and foreign keys, its estimated row count,
  and why it could not be sampled, if it could not: by the error's code alone
  where the server's message could quote a value;
- for each column: its name, type, whether it may be null, its comment, and
  statistics measured on a sample: the share of nulls, the number of
  distinct values, the length of the longest value, and, for a date or
  timestamp column too varied to count as categorical, one typed as a domain
  over either among them, the years of its oldest and newest value;
- the names of relations left out, over the time budget or the model's
  input limit.

Comments and view definitions are sent as the database holds them, whole.

**With `--with-samples`** it also carries the values of categorical columns
(by default at most 50 distinct values, none longer than 30 characters, and
at least two rows per value on average: the rule in docs/privacy.md), and 15
sample rows per relation that show only those columns, declared key columns
whose type can hold no text, and a column named by `--reveal table.column`;
every other cell is `"[hidden]"`. A hidden value is never read out of the
database.

**With `--hide table.column`** a column's values stay in the database whatever
else would show them: no value list, no sample cell, no year range, no
condition counted on it. The same flag works for `check` and `mcp`, and the
snapshot records it so that `check` hides the column again. `dbtruth mcp`
answers with no values at all unless it was started with `--with-samples`.

**The second request** writes `context/README.md` and `context/ENTITIES.md`
from the model's answer to the first: what it claimed, each claim's verdict
with its numbers (counts, rates, and for a table suspected dead the age in
days of its newest row) and the query that measured it, and each relation's
name, kind, comment, size, primary key and the value lists the first request
carried. No sample row, and no value the first request did not carry.

**Every request's headers**, set by the Anthropic SDK: the key, the API
version, and the SDK's version, the operating system, the CPU architecture
and the Node version.

**See it first.** `npx dbtruth --dry-run` writes the first request's body to
`context/dry-run-payload.json` and sends nothing; the second cannot be shown
before the model answers the first.

## What is never sent

- The database URL, its password, or anything else in `.env`.
- A value of a column the visibility rule hides, which is never read out of
  the database; and, without `--with-samples`, any value at all.
- Anything to a server of dbtruth's own: there is none.

## No telemetry, no other network

The package connects to the database you name and, during a full run or
`doctor` with a key, to the Anthropic API. Nothing else: no telemetry, no
update check, no crash report. Only `src/safety.ts` imports the Postgres driver and only
`src/model.ts` imports the Anthropic SDK, which `test/structure.test.ts`
enforces. The MCP server speaks on stdin and stdout only, to the agent that
started it; its answers go from there to that agent's model, so they hold
names, types, counts, rates and queries, the values of categorical columns
only when it was started with `--with-samples`, and never a hidden value or a
sample row. The GitHub Action, a repository of its own, also calls GitHub's API
to keep one comment on the pull request.

## Installing it

- No install script: neither dbtruth nor any package it installs runs a
  `preinstall`, `install` or `postinstall` script (`package-lock.json` marks
  none among them).
- Five runtime dependencies: `@anthropic-ai/sdk`,
  `@modelcontextprotocol/server`, `commander`, `pg` and `zod`; 23 packages
  with theirs. The other 18 are `@babel/runtime`, `@modelcontextprotocol/core`,
  `json-schema-to-ts`, `pg-cloudflare`, `pg-connection-string`, `pg-int8`,
  `pg-pool`, `pg-protocol`, `pg-types`, `pgpass`, `postgres-array`,
  `postgres-bytea`, `postgres-date`, `postgres-interval`, `split2`,
  `standardwebhooks`, `ts-algebra` and `xtend`.
- Each of the 23 is fixed at one version in `package.json`, the version the
  release was tested with. `npx dbtruth` and the GitHub Action install those
  and no newer ones, so a bad update of one does not reach you on the day it
  comes out. The other side of it: neither does a fix, until dbtruth has a
  release with it. To have one sooner, install dbtruth in your project and name
  the package under `overrides` in its `package.json`. In a project that has
  another version of one of them already, dbtruth may share that one: there your
  own lock file decides.
- Releases are published from this repository's release workflow with npm
  trusted publishing, so no npm token exists to leak, and carry npm
  provenance tying the package to the commit and the workflow that built it.
  `npm audit signatures` in a project that installed it checks that. The job
  that may publish installs nothing but npm: another one, which may only read,
  installs, tests and packs, and hands it the packed file.
- `npm audit` had nothing to report on them when 0.7.2 was prepared
  (2026-12-23). Up to 0.6.0 it named three advisories in the HTTP transport
  of `@modelcontextprotocol/server` and its authentication, which dbtruth
  never used: it serves MCP on stdio only.

## Read-only, by construction

- Every statement runs in a transaction of its own, opened `READ ONLY` with
  a statement timeout, and rolled back at once. Nothing is set on the
  session, so nothing stays on a connection a pooler shares.
- Apart from that transaction's `BEGIN` and `ROLLBACK` and the one write
  test below, every statement is a `SELECT` or a `WITH`, sent one at a time;
  a text with a semicolon in it is never sent.
- Before anything else, dbtruth tries one write inside such a transaction
  and checks that the server refuses it. If the server accepts it, dbtruth
  warns and links to the SQL for a role that can only read
  ([docs/setup.md](docs/setup.md#a-role-that-can-only-read)); `doctor` fails.
- A name from a model, a flag, a file or an MCP client becomes SQL only
  after it is found in the catalog, quoted; a value is a bind parameter. SQL
  read from a file is never run.
- A time budget bounds a run; a statement that times out is a measurement
  skipped, not a crash.
- Give it a role that can only read, on a replica or a staging copy:
  [A role that can only read](docs/setup.md#a-role-that-can-only-read).

## Reporting a vulnerability

Write to `filipkalcic45@gmail.com` with what you found and how to reproduce
it. Please do not open a public issue for it.

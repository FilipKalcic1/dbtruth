# dbtruth 0.5.0

Draft of the GitHub release's notes. The release workflow fills the release
with the 0.5.0 section of `CHANGELOG.md`; to use the text below instead,
edit the release once the workflow has made it.

---

0.5.0 makes dbtruth easier to trust and to try. By default no row values go
to the model, you can see what a run would send before it sends anything,
and a run works without an API key.

## Behavior change: no values sent unless you ask

A full run now sends the schema and per-column statistics only: no sample
rows and no lists of values. That is what `--no-samples` did before.

- To send what 0.4.x sent by default, add `--with-samples`: the values of
  categorical columns and 15 sample rows per table, every other column
  still `"[hidden]"` and never read out of the database. `--reveal` now
  works only together with it.
- `--no-samples` is still accepted, changes nothing, and says so. Given
  together with `--with-samples`, the run stops before it connects.
- Without values the model cannot see that both `'Pending'` and `'pending'`
  are used, or which value of a type column points at which table, so it
  proposes less. Add `--with-samples` when you want those.

## New

- **`--dry-run`** writes the request a run sends first to
  `context/dry-run-payload.json` (or `--dry-run=<file>`) and sends nothing.
  It needs no key. The second request is written from the model's answer to
  the first, so it cannot be shown in advance.
- **A run without `ANTHROPIC_API_KEY`** no longer stops. It calls no model,
  measures the joins your foreign keys declare, and writes `context/tables/`
  and `context/snapshot.json`, which `check`, the Action and the MCP server
  use. It says what it did not write (`context/README.md`,
  `context/ENTITIES.md`, the joins the schema does not declare, the
  suspicions) and how to add them. Exit codes keep their meaning: 0 nothing
  found, 2 something found, 1 could not run; a missing key is never 1.
- **A role that can only read**: SQL to paste, in
  [docs/setup.md](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/setup.md#a-role-that-can-only-read),
  with the default privileges for tables created later. The warning shown
  when a server accepts dbtruth's write test links to it.
- **[SECURITY.md](https://github.com/FilipKalcic1/dbtruth/blob/main/SECURITY.md)**:
  what is sent, by default and with `--with-samples`, and what never is; no
  telemetry; installing it; the read-only guarantees; how to report a
  vulnerability.
- **Try it without your own database**: three commands in the README, from
  a clone of the repository to `context/` on its test database.
- A connection that is not encrypted, to a server that is not on your
  machine, is named: `dbtruth`, `check` and `mcp` warn of it, and `doctor`
  fails it. End such a URL with `?sslmode=verify-full`.

## Unchanged

`check`, the GitHub Action, the MCP server and `init --skill` work as
before, and none of them calls a model.

## Upgrading

- A script that relied on the samples being sent: add `--with-samples`.
- If you commit `context/`: a run without a key replaces a full run's
  `context/`, and removes its `context/README.md` and `context/ENTITIES.md`;
  git shows it. Run with the key to keep them.
- `--dry-run` leaves `context/dry-run-payload.json` beside what you commit:
  add it to `.gitignore`, or write it elsewhere with `--dry-run=<file>`.

## Not in this release

Composite foreign keys measured whole, and row level security detected,
which the documentation named for 0.5.0, are still planned.

Every change: [CHANGELOG.md](https://github.com/FilipKalcic1/dbtruth/blob/main/CHANGELOG.md).

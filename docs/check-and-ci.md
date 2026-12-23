# Keeping context true: check and CI

Part of dbtruth's documentation: [the README](../README.md) is the short version, and [the rest of the documentation](README.md) lists every page.

## Keeping context true: dbtruth check

`npx dbtruth check` measures again what `context/snapshot.json` claims, on the
database it connects to now, and says what moved. It needs no model and no API
key, and connects to nothing but the database, so it can run on every pull
request, in the CI job that has a database with the pull request's schema and
data in it.

```bash
npx dbtruth check                        # ./context/snapshot.json against DATABASE_URL
npx dbtruth check --fail-on change       # fail on any change, not only on a regression or a stale item
npx dbtruth check --json > report.json   # the report as JSON on stdout
npx dbtruth check --markdown comment.md  # the report as a pull request comment, in a file
npx dbtruth check --snapshot <path> --url <url>
```

Each claim is measured with a statement built from the schema as it is now,
never with the query the snapshot stores, and with the settings the snapshot
was measured with, so that a default changed in a later dbtruth cannot pass for
a change in the data. Nor can a rule changed there: a join on two ranges that
the snapshot compared for equality is compared so again, though its key has a
`PERIOD` now, and a table with rows that the snapshot could not date is not
dated by a column typed as a domain. The time budget and the statement timeout
are this run's. Only the tables the claims name are sampled. stderr gets a line
for each claim that is not unchanged and for each relation added or dropped,
then the count of each class; stdout stays empty unless `--json` asks for the
report there.

| Class | When | Fails with `regression`, the default | Fails with `change` |
|---|---|---|---|
| regression | A relationship confirmed before is broken or rejected now, or broken before and rejected now. A join whose every key held one row, and some hold several now: each row still finds a match, and every sum taken through the join is wrong. A suspicion rejected before is confirmed now. | yes | yes |
| stale | A claim names a table or column the snapshot had and the database no longer has. A relation is in the database and not in the snapshot, or the other way round. | yes | yes |
| drift | The same status, and a join's hit rate moved by at least `--check-hit-rate-tolerance`, 0.01 by default. | no | yes |
| improved | A relationship broken before is confirmed now. A join that multiplied rows no longer does. A suspicion confirmed before is rejected now. | no | yes |
| changed | Any other move between two measurements, such as from empty to confirmed. A join multiplies rows, and the snapshot does not say that it did or did not: it was to a primary key, or 0.7.2 or older could not count them and did not say so. | no | yes |
| not measured | Measured on one side only: a timeout or the time budget now, or a claim the full run could not measure. | no | no |
| unchanged | The same status, and the hit rate moved less than the tolerance, or not at all. | no | no |

`--fail-on never` reports and passes. The exit code is `0` when check passes
under `--fail-on`, `2` when it fails, and `1` when it could not run: no
snapshot, one it cannot read or that a newer dbtruth wrote, or no database. A
snapshot of a database with another name, measured with settings that differ
from this run's, or of a schema that has changed since, gets a `note` line;
notes never fail. Views are compared as Postgres 16 and later print them, so an
upgrade of Postgres is no change of schema, nor is a snapshot written on one
major version and checked against the same migrations on another, but for two
rare cases `NOTES.md` names under T9.4. When anything other than unchanged or
not measured is found, the last line is `run npx dbtruth and commit context/`.

`--json` prints the whole report on stdout: each claim's class, its status in
the snapshot, and the verdict measured now with its query and numbers; the
relations added or dropped; and the database names, the settings and whether
the schema changed, which the notes are made from. Its `report` field is the
format, 1.

`--markdown <path>` writes the report as a pull request comment: the marker
`<!-- dbtruth-check -->` on the first line, the counts, a table of what fails
the default build, the rest folded, at most 50 rows in all, the notes, then the
fix line. Names are written as code, so that nothing in a name becomes a
mention, a link or markup, and the comment holds no query and no reason. A
comment file that cannot be written makes check exit `1`, with nothing on
stdout. After the foreign key from `order_items` to `orders` was dropped and
every fifth line item was pointed at an order that does not exist, the comment
reads:

```markdown
<!-- dbtruth-check -->
dbtruth: 1 regression, 11 unchanged

| Class | Claim | Before | After |
|---|---|---|---|
| regression | ` relationship:order_items.order_id->orders.id ` | confirmed 100.0% | broken 80.0% |

- note: the schema changed since the snapshot

run npx dbtruth and commit context/
```

The snapshot is part of the pull request, so the pull request decides what is
checked: it can mark a broken join confirmed, drop a claim, or change the
settings until nothing can be measured. Review a change to
`context/snapshot.json` as you would a change to the code. dbtruth reads the
file as it reads any input it did not write: no larger than 10 MB, checked
against its schema before anything else, its names only looked up in the
database's own catalog, and its stored queries never run.

## CI

The GitHub Action
[FilipKalcic1/dbtruth-action](https://github.com/FilipKalcic1/dbtruth-action)
runs `dbtruth check` on every pull request, writes what moved into one comment
on it, updated in place, and by default fails the job on a regression or a
stale item. Add a workflow such as `.github/workflows/dbtruth.yml`:

```yaml
name: dbtruth
on: pull_request
permissions:
  contents: read
  pull-requests: write
concurrency:
  group: dbtruth-${{ github.event.pull_request.number }}
  cancel-in-progress: true
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: FilipKalcic1/dbtruth-action@v1
        with:
          database-url: ${{ secrets.DBTRUTH_DATABASE_URL }}
          dbtruth-version: 0.7.2
```

`dbtruth-version` is the dbtruth the job runs: name the one that writes your
`context/`, and raise both together. Without it the Action runs a default of
its own, which can be older, and an older dbtruth cannot always read a newer
one's snapshot: the job then fails with `is not a dbtruth snapshot`.

`pull-requests: write` lets the Action write its comment. `concurrency`
cancels a run still going when the next push starts one, so two runs never
race to create two comments. The Action's
[README](https://github.com/FilipKalcic1/dbtruth-action#readme) lists its
inputs and outputs and describes the comment.

The secret lets the job into your database, so:

- Connect as a role that can only read, on a replica or a staging copy, never
  as an owner role on production.
- Keep the URL in a secret. GitHub masks a secret in the log, and prints any
  other value a step is given in `with:` or `env:`.
- Run it on `pull_request`, never on `pull_request_target` with a checkout of
  the pull request's code, which hands your secrets to the code of whoever
  opened the pull request.
- A pull request from a fork gets no secrets, so the Action skips it with a
  notice and does not fail the job.

The database must hold the data the context describes: the one `npx dbtruth`
ran on, or a copy of it. On an empty database built from the migrations
alone, the claims have nothing to measure. Since the pull request decides what
is checked, review a change to `context/snapshot.json` as you would a change
to the code (previous section).

**Which database, in practice.** `check` answers one question: does the
context still hold on this database? Give it a copy of the data the context
was measured on, with the pull request's migrations applied, and it shows what
the pull request does to the claims: a migration that breaks a join fails the
job. Against a fixed copy without the migrations, it only says whether the
data drifted since the snapshot. The runner must reach that database, and
GitHub's own runners come from the internet, so there are two ways:

- A staging database they can reach, or a self-hosted runner
  (`runs-on: self-hosted`) inside the network that holds it.
- A Postgres service container in the job, filled from a dump you keep for
  CI and then migrated, as the Action's own
  [test workflow](https://github.com/FilipKalcic1/dbtruth-action/blob/main/.github/workflows/test.yml)
  does with its fixture. Measure that same copy with `npx dbtruth`, so
  `context/` and the database agree, and keep a dump of real data out of the
  repository. A URL to a container that lives only as long as the job needs
  no secret. In place of the job above:

```yaml
jobs:
  check:
    runs-on: ubuntu-latest
    services:
      db:
        image: postgres:16
        env:
          POSTGRES_PASSWORD: postgres
        ports:
          - 5432:5432
        options: >-
          --health-cmd "pg_isready -U postgres"
          --health-interval 2s
          --health-timeout 2s
          --health-retries 30
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Load the copy, then apply this pull request's migrations
        run: |
          psql -v ON_ERROR_STOP=1 postgres://postgres:postgres@localhost:5432/postgres -f ci-copy.sql
          # your migration command here
      - uses: FilipKalcic1/dbtruth-action@v1
        with:
          database-url: postgres://postgres:postgres@localhost:5432/postgres
          dbtruth-version: 0.7.2
```

## Team tier

The Team tier is the GitHub Action on private repositories. The Action (see
CI) runs `dbtruth check` on a pull request against the database the workflow
gives it, writes what moved into one comment on the pull request, updated in
place, and by default fails the job on a regression or a stale item.

These stay free forever: the CLI (`dbtruth`, `doctor`, `init`, `check`, and
`mcp`); the skill that tells an agent when to read the context and measure a
join; and the Action on public repositories.

No database content passes through a server of ours, on either tier. You
bring your own model access: a full run calls the Anthropic API with your
key, and `check` needs no model at all. The Action runs `check` in your own
CI job. On a private repository it will also check a license key, sending
the key and the repository's id and nothing else, and an outage of that
check will never fail the job.

The Team tier will cost $29 per team per month, or $290 per year (USD). A
team is one license key, for up to 10 private repositories and any number
of people. [Join the waitlist](https://github.com/FilipKalcic1/dbtruth/issues/14)
to hear when it opens: subscribe to that issue. Until it opens, the Action runs on private
repositories for free.

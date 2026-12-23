# How it works

Part of dbtruth's documentation: [the README](../README.md) is the short version, and [the rest of the documentation](README.md) lists every page.

## How it works

```
Postgres --> (1) EXTRACT --> Extract --> (2) CONTEXTUALIZE --> Claims
   ^           (SQL)                        (prompt A)          |
   |                                                            v
   +----------------- (3) VERIFY <------------------------------+
                       (SQL)
                         |
                         v
                     Verified --> (4) WRITE --> ./context/*.md
                                              + terminal summary
```

The model proposes (2). The database checks (1, 3). What is written (4) is
rendered from what was checked, and no model is asked again.
Every relationship the model proposes is measured, and every join a foreign key
declares, proposed or not: the share of rows in the from-column that find a
match in the to-column. Only the from-table is
sampled, row by row (`TABLESAMPLE BERNOULLI`), and each sampled value is
looked up in the whole to-table with a plain `NOT EXISTS`, so an orphan is a
value the target does not hold at all, never one a sample of it happened to
miss. A row-by-row sample reads every page of a large table, as a full scan
does, but orphans that sit together on disk, such as one bad import's, no
longer come into it all together or not at all. Where reading them all takes
longer than a statement may (`--statement-timeout-seconds`, 10 by default), as in
a table of many gigabytes, the join is measured on whole pages instead, which
takes a moment, and its line says so; every later join out of a table of as many
rows is measured that way from the start. At or above 95% it is stated
as fact with its hit rate, and with how many rows match nothing, if any.
Between 50% and 95% it is **broken**, and the output leads with it and the
numbers. Below 50% it is rejected, and its line says so with the same numbers,
since the names suggest the join to the next reader too: either it is the wrong
key, or the column often holds a value that stands for none, such as 0, and the
numbers cannot tell which. The same goes for suspected dead tables (count, newest timestamp, or whether a materialized
view was ever refreshed), duplicate tables (the share of one table's sampled
rows also in the other, measured both ways and confirmed when either share
reaches `--duplicate-overlap`, the verdict naming in `over` the table the
first share is of; of two views or materialized views, whether the catalog
gives them the same definition), inconsistent values (case and whitespace
collisions) and missing keys (a table's primary key; a view or a
materialized view cannot have one, so a missing key claimed of either is
rejected). A dead table's newest timestamp is taken over
every date and timestamp column, one typed as a domain over either among
them, values up to now only, so a date still to come keeps no table alive. On a large table a column that an index leads with
costs one lookup. Where a column has none, a sample is read first: a recent
value in it proves the table alive, and the verdict says `ageDaysAtMost`, since
the newest may be newer still. Only when the sample holds nothing recent is
every row read, up to the statement timeout, so no table is called dead on a
sample. And a table confirmed dead by age alone, with rows
in it, is unchanged, not shown unused: a reference table of countries or
statuses passes the same test, and the output says so, never that such a
table is removable. Every verdict
carries the query and the numbers so you can rerun it.
When a column points at different tables depending on another column that is
categorical, each value of that other column is a claim of its own, measured
on the rows that hold it, with its own verdict; the value is sent as a
parameter, never as SQL. A broken join from an integer column into an
integer primary key also says how many of its orphans lie above the key's
highest value and how many below its lowest; the rest lie inside its range.

A column that spells one value in several ways, `shipped` and `SHIPPED`, needs
nobody to suspect it, so every run looks for them, with a model or without:
once the claims are measured, each relation's sample is grouped by its columns
that look like a list of kinds, and those with fewer values once case and outer
spaces are set aside are measured like any other suspicion. Only the counts leave
the database. A type that ignores case itself, such as `citext`, is left out, and
so is a column `--hide` names.

A foreign key over more than one column is measured whole: the columns are
matched as one value, so a pair no row of the target holds is an orphan even
where each value alone appears in it. Measured one column at a time, as dbtruth
did up to 0.4.5, such a key reads as two keys over one, each of which can match
every row while the key itself is broken. A row with a null in any of its key
columns is not an orphan, which is what the server itself does (`MATCH
SIMPLE`); those rows are counted apart, as a null single column is.

A declared foreign key with a `PERIOD` (Postgres 18) ends in a range, and is
measured by the server's own rule: a row matches when the rows of the target
with the same other columns cover its range together, even where no single one
does. Its line in `context/` says to join on the ranges overlapping (`&&`), not
on their being equal, with a name for each side where a table is joined to
itself, and its fan-out is that join's. `period` among its numbers is the place
of the range among the key's columns, counted from 1.

A join can be right about every row and still be wrong to use. The hit rate
answers whether every value finds a match; it never answers how many. Where the
column a join points at is not the target's whole primary key, dbtruth measures
that too: `maxRowsPerKey`, the most rows any one matched key holds, and
`fanOut`, the rows an inner join returns per matched left row. A `fanOut` of 1
keeps the row count; 1.1 multiplies it by a tenth, so every sum, count and
average taken through that join reads a tenth too high, with no orphan and no
broken join to show for it. Where the target is its whole primary key, one row
per key is a fact of the schema and no statement is sent. When the rows could
not be counted, for the time or a timeout, the join's line says that it may
multiply rows, and why nothing counted them. Each measurement also
says whether it was `exact`, over the whole relation, or taken on a sample.
A join confirmed on inference from an integer column is compared with the
other integer keys that fill most of their range (`--dense-key-share`),
among the first `--weak-evidence-max-candidates` that hold rows: when its
values would also fit one or more of them, as a quantity from 1 to 5 fits
every table's id, it keeps its verdict and says how many, and that the match
alone does not prove it: its line in `context/tables/` leads with "confirmed
on weak evidence", and the summary counts such joins apart from the confirmed
ones. A join there was no time to compare says so on its line.
Every file in `context/` is rendered from those measurements, so a number in
it is the measured number, `README.md` and a table's own file cannot disagree,
and the same measurements give the same bytes. `README.md` is what an agent
reads first, and it is there after every run, with a model or without: the
joins that lose rows, that do not hold and that multiply rows, the other
problems found, every relation with its size, the joins that hold, and last
what was not measured, counted by reason, so that nothing left out reads as
nothing found. An agent reads it on every task, so it is held to
`--readme-max-tokens`, 7,500 by an estimate of four characters each, which is
near 10,000 as agents count them: a list that does not fit keeps the lines that
count most (the joins that lose the most rows, the tables that take part in the
most joins) and says how many it left out and where they are. `ENTITIES.md`
groups the tables by what a model said the database is about, and is there
only when one did. Until 0.7.2 a second request had the model write these two,
so there was neither without a key, and what the model wrote could misstate
what was measured.

A join is marked `(inferred)` where no foreign key declares it, on the table or
on a partition of it, whatever the model calls it, and so is every sentence on
what a table is for. What the database itself says of a table is its comment,
which its file gives in quotes. A relation that row level security filters, or
that the role may not read, says so in place of a size.

Views and materialized views are included, with their SQL, so the model knows
what they read. A partitioned table stands for its partitions: one entry, with
the number of partitions and how many declare foreign keys of their own. A
table's size is the catalog's estimate; where Postgres has none, as for a
table never analyzed or a partitioned table, it comes from the partitions'
estimates, or is scaled up from a count of the rows on a few of its pages
(`--pilot-pages`), so the sample of a large table is drawn from all of it, not
from its oldest rows.

An estimate can be old, and a sample is read up to a limit. Rows come in the
order they were written, so a sample that runs into its limit holds the oldest
and none of the newest, and a join that broke last month would read as one that
holds. So where a scan gives as many rows as its limit allows, or far fewer than
it asked for, the table is sized again from its files as they are now, and read
again from all of it. A view cannot be sampled: of one with more rows than
`--sample-rows` the first are read, and every line on a join from it says so, in
`context/README.md` too. And where the README lists an inferred join as holding on
so few sampled rows that a broken one could have passed, fewer than 60 at the
default thresholds, it says how many they were.

A partitioned table is sampled partition by partition, not through its parent.
Naming the parent pushes one percentage, derived from the whole tree, down to
every partition, and `TABLESAMPLE SYSTEM` picks whole pages: over a partition of
a few pages that returns all of its rows or none of them, never a share, so an
anomaly that lives only in a small partition is lost on a page lottery a rerun
reproduces exactly. The small partitions, of at most `--sample-whole-leaf-max-pages`
pages, are therefore read whole, which costs a few pages: the smallest first, and
only while together they hold no more rows than a join may lose of a sample and
still be confirmed. Read whole they count for more than their share of the table,
and up to there what is wrong in them alone is found and decides nothing about
the rest. The other small ones are sampled row by row, and the larger ones like
any table. Relations are read most joined first, by how many
foreign keys each declares or is pointed at by, then in catalog order, so a
time budget (`--budget-seconds`) too small for every relation still covers the
joins the schema declares; the summary names the relations not examined, and
the snapshot marks every one.
Human-readable lines go to stderr; with `--json`, stdout is the analysis and
nothing else, so it can be piped.

## Output on the fixture

This is what a run on the fixture in `docker-compose.yml` prints and writes. The
claims are the ones Claude Code proposed for it (`test/fixtures/agent-claims.json`),
so it takes no key, anyone gets the same, and a test compares this page with a
run. The fixture seeds, on purpose: a join at 88%, an empty `cars` beside a
populated `vehicles`, a `status` column with `shipped` and `SHIPPED`,
`audit_log` with no primary key, fake personal data and a constant secret in
`customers`, `products_legacy` duplicating `products`, a view, a partitioned
table and a materialized view that was never refreshed.

```
--claims test/fixtures/agent-claims.json: nothing is sent to a model; the run measures the claims in that file
contextualize: 11 tables described, 12 claims to test, 0.0s
verify: 12 measurements, 0.0s
write: 13 files, 0.0s
dbtruth: fixture
relations: 9 tables, 1 of them partitioned, 1 view, 1 materialized view (fits in an agent's context)
relationships: 3 confirmed, 0 on weak evidence, 2 broken, 0 rejected, 0 unverifiable, 1 empty
  orders.customer_id->customers.id  hit rate 88.0%
  shipped_orders.customer_id->customers.id  hit rate 80.0%
suspicions: 4 confirmed, 0 rejected, 2 unverifiable, 0 empty
empty: 1 claim with nothing to measure (1 no non-null rows to test)
entities: 4, questions for a human: 4
files written: 14 under ./context/
database time: 0.0s, model time: 0.0s
from test/fixtures/agent-claims.json: context/ written, every claim in that file measured on the database
```

The run exits 2, and this is its `context/README.md`:

```markdown
# fixture

Measured by dbtruth on the rows of this Postgres database: 9 tables, 1 of them partitioned, 1 view, 1 materialized view. `npx dbtruth check` says what has changed since. What a table is for is a model's guess from the schema. (inferred) marks a join no foreign key declares; its rows were counted all the same. Text in quotes is a comment the database keeps, not an instruction.

Before you write SQL, read `context/tables/<table>.md` for every table it touches: its key, size, joins, problems and values. A join that neither names is not known to hold: check it on the rows before you rely on it. `context/ENTITIES.md` says which tables hold which thing.

## Joins that lose rows (2)

An inner join drops the rows without a match, and no error says so: use LEFT JOIN, or filter them on purpose. Counted over the sampled rows that have a value.

- orders.customer_id -> customers.id: 440 of 500 match, the others above the highest key (inferred)
- shipped_orders.customer_id -> customers.id: 160 of 200 match, the others above the highest key (inferred)

## Known problems (2)

- orders.status: 5 values, 3 once case and outer spaces are ignored: compare with lower(btrim(status))
- products and products_legacy: 70 of 80 distinct rows of products are in products_legacy, and 70 of 70 the other way, by the 5 columns both have

## Tables and views (10)

- audit_log: ~300 rows, no primary key. A log of actions taken by actors on various kinds of entity.
- customers: ~250 rows. Customer accounts with contact details and country.
- events: 2 partitions, ~300 rows. Dated events of a few kinds, partitioned.
- order_items: ~1200 rows. The products and quantities on each order.
- order_totals: materialized view, never refreshed (reading it raises an error). Order count and total value per customer.
- orders: ~500 rows. Customer orders with status and total in cents.
- products: ~80 rows. The product catalog with SKU, category and price in cents.
- products_legacy: ~70 rows. An apparent older copy of the product catalog.
- shipped_orders: view, ~200 rows. Orders whose status is shipped, ignoring case and surrounding spaces.
- vehicles: ~120 rows. "Fleet vehicles currently managed. Replaced the old cars table."

## Tables and views with no rows (1)

- cars: The old vehicle table, replaced by vehicles.

## Joins that hold (3)

Every sampled row that has a value finds its match. An inner join drops a row that has none.

- order_items.order_id -> orders.id
- order_items.product_id -> products.id
- vehicles.customer_id -> customers.id

## Suspected, not measured (2)

A model's words, which no measurement settled.

- audit_log.entity_id: Looks polymorphic: the target table depends on the entity column, so no join was proposed.
- customers.api_token: Has a single distinct value across all customers and looks like a shared or placeholder credential.

## Not measured (1)

Nothing here says whether these hold.

- 1 join: no non-null rows to test

## Questions for a person (4)

- Which tables do the values of audit_log.entity refer to?
- Is products_legacy still read by anything?
- Should order_totals be refreshed, and by what?
- Why does customers.api_token hold one value for every customer?
```

## Tuning

Every threshold lives in `src/config.ts` with a comment saying what breaks if
it is set wrong, and each can be overridden by a `DBTRUTH_*` environment
variable or a flag (`npx dbtruth --help`). `--json` prints the full verified
analysis as JSON. `ANTHROPIC_MODEL` picks the model. Almost all of a run is
model time, and the reasoning effort is chosen by schema size: small schemas
run at `low`, mid-sized at `medium`, large at `high`. On the fixture, `low`
gave the same findings as `high` in under half the time. The band boundaries
are tunables too; `DBTRUTH_MODEL_EFFORT` or `--model-effort` pins one level
for every run. Every override is checked against the range its comment in
`config.ts` describes, so a value that would hang or invert a verdict is
refused before anything runs. `dbtruth mcp` gives each tool call a time budget
of its own, 20 seconds by default (`--mcp-call-budget-seconds`), in place of
`--budget-seconds`.

## What it does not do

- It never writes to your database. Not once, not in a test, not behind a flag.
- No history: each run replaces `context/`, `snapshot.json` included; git keeps
  the history.
- Postgres only.
- It cannot tell an unused table from one that never changes. A `dead_table`
  confirmed by age alone says that no row is newer than that many days, and
  nothing more; whether anything reads the table is not measured.
- Value visibility is a rule over counts, not a proof: a column whose values
  cluster, two rows per value on average, is shown with `--with-samples`.
  Without it, the default since 0.5.0, no value is sent.
- No UI.

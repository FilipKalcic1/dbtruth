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
                                 (prompt B)   + terminal summary
```

The model thinks (2, 4). The database checks (1, 3). Neither is trusted alone.
Every relationship the model proposes is measured: the share of rows in the
from-column that find a match in the to-column. Only the from-table is
sampled, row by row (`TABLESAMPLE BERNOULLI`), and each sampled value is
looked up in the whole to-table with a plain `NOT EXISTS`, so an orphan is a
value the target does not hold at all, never one a sample of it happened to
miss. A row-by-row sample reads every page of a large table, as a full scan
does, but orphans that sit together on disk, such as one bad import's, no
longer come into it all together or not at all. At or above 95% it is stated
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
per key is a fact of the schema and no statement is sent. Each measurement also
says whether it was `exact`, over the whole relation, or taken on a sample.
A join confirmed on inference from an integer column is compared with the
other integer keys that fill most of their range (`--dense-key-share`),
among the first `--weak-evidence-max-candidates` that hold rows: when its
values would also fit one or more of them, as a quantity from 1 to 5 fits
every table's id, it keeps its verdict and says how many, and that the match
alone does not prove it: its line in `context/tables/` leads with "confirmed
on weak evidence", and the summary counts such joins apart from the confirmed
ones.
Each table's file under `context/tables/` is rendered from those
measurements directly, so every number in it is the measured number; the
model writes `README.md` and `ENTITIES.md`, where the synthesis is.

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

A partitioned table is sampled partition by partition, not through its parent.
Naming the parent pushes one percentage, derived from the whole tree, down to
every partition, and `TABLESAMPLE SYSTEM` picks whole pages: over a partition of
a few pages that returns all of its rows or none of them, never a share, so an
anomaly that lives only in a small partition is lost on a page lottery a rerun
reproduces exactly. A partition of at most `sampleWholeLeafMaxPages` pages is
therefore read whole, which costs a few pages, and the larger ones are sampled
as before. Relations are read most joined first, by how many
foreign keys each declares or is pointed at by, then in catalog order, so a
time budget (`--budget-seconds`) too small for every relation still covers the
joins the schema declares; the summary names the relations not examined, and
the snapshot marks every one.
Human-readable lines go to stderr; with `--json`, stdout is the analysis and
nothing else, so it can be piped.

## Output on the fixture

This is the real `context/README.md` from one run against the fixture in
`docker-compose.yml`, unedited. The fixture seeds, on purpose: a join at 88%,
an empty `cars` beside a populated `vehicles`, a `status` column with `shipped`
and `SHIPPED`, `audit_log` with no primary key, fake personal data and a
constant secret in `customers`, `products_legacy` duplicating `products`, a
view, a partitioned table and a materialized view that was never refreshed.
It is one of four runs made for this release, three on the fixture and one on
Pagila, and `NOTES.md` records what the model got wrong in each, this one
included. It is 0.4.0's output: since 0.4.3 the `relationships:` line counts
joins on weak evidence apart from the confirmed ones, as `3 confirmed, 3 on
weak evidence, ...`, and such a join's line in `context/tables/` leads with
"confirmed on weak evidence"; and since 0.5.0 the sample rows this run sent
are sent only with `--with-samples`, without which the line that starts
`Sending to` says `no sample rows and no lists of values`. This run took 36 seconds, exited 2, wrote 14 files and printed this
on stderr:

```
reading settings from ..\.env
Sending to claude-sonnet-5 at effort low (by schema size, 1125 tokens): 11 relations (9 tables, 1 view, 1 materialized view, 1 partitioned), schema and per-column statistics, 15 sample rows per table with high-cardinality columns hidden (--no-samples off, --reveal: none). Nothing else leaves this machine.
contextualize: 11 tables described, 12 claims to test, 19.3s
verify: 12 measurements, 0.1s
write: 13 files, 15.2s
dbtruth: fixture
relations: 9 tables, 1 view, 1 materialized view, 1 partitioned (fits in an agent's context)
relationships: 6 confirmed (3 on weak evidence), 1 broken, 0 rejected, 0 unverifiable, 0 empty
  orders.customer_id->customers.id  hit rate 88.0%
suspicions: 4 confirmed, 0 rejected, 1 unverifiable, 0 empty
entities: 4, questions for a human: 5
files written: 14 under ./context/
database time: 0.1s, model time: 34.4s (contextualize 19.3s, write 15.2s)
tokens: 21502 in, 4006 out, 2 calls
```

```markdown
## Overview
This database (relations: 9 tables, 1 view, 1 materialized view, 1 partitioned) tracks customers, orders, order items, products, a fleet of vehicles, and an audit log. Per-table detail lives in context/tables/<table>.md.

## Broken relationships

**orders.customer_id -> customers.id** (inferred: no declared foreign key found): 500 sampled rows, 0 nulls, 440 hits, 60 orphans (hit rate 0.88). All 60 orphans fall above the highest customers.id, suggesting customers that were never loaded or ids from another sequence. LEFT JOIN customers from orders, or filter/handle unmatched customer_id.

## Confirmed suspicions

- **Dead table: cars** — 0 rows. Comment on vehicles confirms it replaced cars. Do not join to cars; treat as removable.
- **Dead table: order_totals** — a materialized view never refreshed (populated: false). Reading it, even in a join, raises an error until refreshed. Its row estimate of 0 is not a count.
- **Duplicate entity: products vs products_legacy** — share 5 columns (id, sku, name, category, price_cents). Of 80 distinct sampled rows of products, 70 also appear in products_legacy: 0.875 overlap. products_legacy looks like an older duplicate of products; prefer products in new queries.
- **Inconsistent values: orders.status** — 5 distinct values, 3 canonical forms once lowercased/trimmed (2 collisions): 'pending'/'Pending', 'shipped'/'SHIPPED' plus 'cancelled'. The view shipped_orders already normalizes this via lower(btrim(status)); use that view or apply the same normalization rather than matching status literally.

## Confirmed relationships (facts)

- order_items.order_id -> orders.id: hit rate 1.0, 0 nulls, 0 orphans.
- order_items.product_id -> products.id: hit rate 1.0, 0 nulls, 0 orphans.
- vehicles.customer_id -> customers.id: hit rate 1.0, 0 nulls, 0 orphans.

### Polymorphic audit_log.entity_id (inferred, each branch has alsoFits=3: 3 other integer keys with ranges that would also fit, so match alone does not prove it)

- when entity='customer' -> customers.id: 100 rows, hit rate 1.0, 0 nulls, 0 orphans.
- when entity='order' -> orders.id: 100 rows, hit rate 1.0, 0 nulls, 0 orphans.
- when entity='vehicle' -> vehicles.id: 100 rows, hit rate 1.0, 0 nulls, 0 orphans.

Treat these as likely but not certain; entity_id is polymorphic and only the entity column disambiguates branches (never merge across branches).

## Open questions for a human

- Is products_legacy still used anywhere, or can it be dropped in favor of products?
- Should cars be dropped now that vehicles fully replaces it?
- customers.api_token showed only 1 distinct value across the sample (unverifiable claim, no measurement possible) — check whether it's meant to be unique per customer.
- Should order_totals be scheduled for refresh, and why has it never been populated?
- Should orders.status be normalized in storage rather than in the shipped_orders view?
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

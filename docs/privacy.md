# What it sends, and what it never does

Part of dbtruth's documentation: [the README](../README.md) is the short version, and [the rest of the documentation](README.md) lists every page.

## What it sends, and what it never does

**Database.** `DATABASE_URL` comes from the environment, `.env`, or `--url`; it
is never printed and never written anywhere. Nothing is set on the session:
every statement runs in a transaction of its own, opened read-only with a
statement timeout and rolled back at once, so nothing dbtruth does stays on a
connection a pooler shares. The timeout bounds connecting too. Before doing
anything else, dbtruth attempts a trivial write inside such a transaction and
checks that the server refuses it; if the server does not, it warns loudly
and continues. Every query goes through one module, `safety.ts`, which only
issues `SELECT`, one statement at a time (a text with a semicolon in it is
never sent, so no statement can end the transaction it runs in), enforces a
time budget and a per-query timeout, and turns a timeout into a skipped
measurement rather than a crash. A statement that fails is reported by its
SQLSTATE alone, since the server's message can quote a value from a row, as
one does that a view's cast could not read. The server's words are kept only
where they cannot: a column, a table or an operator that dbtruth's own
statement names and the server does not have, a privilege the role lacks, a
timeout or a cancel, and a write refused in the read-only transaction. Nothing
else in the code can reach the database.

**What a run sends by default.** Since 0.5.0, a full run sends the schema and
per-column statistics, and no value from any row: no sample rows and no lists
of values. `--with-samples` also sends the values of categorical columns and a
few sample rows per table; which values it may send is decided by the rule
below.

**Value visibility with `--with-samples`, the mechanism that replaces PII
lists.** A column's values are shown to the model only if it is categorical, whatever its type: at most
50 distinct values, none longer than 30 characters, and values that repeat in
earnest, at least one of them more than once and at least two non-null rows
per distinct value on average (`--categorical-min-rows-per-value`), all
measured on a sample. The one exception is a declared key, a primary key or
foreign key column, which is an identifier by declaration, and only where its
type can hold no text: a number, a uuid, a date or time, a boolean, an enum, a
network address or a bit string, or a domain over one of these. A key of any
other type is judged by its values, as any column is: text under any name,
`citext` and a domain over text among them; `jsonb` and `bytea`; an array, a
range or a composite type; a type an extension adds. What is not shown is sent
as `"[hidden]"`, and the hidden values are never even read out of the
database: the sample rows shown to the model select only the visible columns.
The model keeps the column's name, type, null rate, distinct count, longest
value, and for dates, a domain over a date or a timestamp among them, the years
of its oldest and newest value. Names, emails,
addresses, tokens, free text, and also national ids stored as numbers, phone
numbers, birth dates and salaries, fall out of the gate when every value is
different, on a 40-row table as much as on a 40-million-row one, because a
column where every row is different is an identifier whatever its count; a
constant secret such as a shared password hash is low-cardinality but long,
and stays hidden too. There is no column-name matching anywhere in the code,
so it does not depend on anyone having guessed your naming convention.

**Small tables.** Repeating in earnest is what keeps a small table's per-row
values out. Until 0.4.3 one repeat was enough: in a table of 25 employees
where two shared a first name, every first name was shown, and every salary
if one salary repeated. Now a column needs at least two rows per distinct
value on average, so 25 names with one repeat stay hidden, and so do the
salaries, while a column of three statuses over those 25 rows is still shown.
The rule is an average, not a proof: a column whose values happen to cluster
can still pass it. On tables that hold personal data, leave `--with-samples`
off: the default sends no values at all.

Opting in, explicitly: `--with-samples` sends the visible values and sample
rows, and with it `--reveal table.column` shows one hidden column too. Without
them the model sees less: it cannot tell `'Pending'` from `'pending'`, or
which value of a type column selects which table, so it proposes less, and
verify measures what it proposes as before. `--no-samples`, which asked for
today's default before 0.5.0, is still accepted and changes nothing.

Hiding one column: `--hide table.column` (or `schema.table.column` outside
`public`, repeatable) keeps that column's values in the database whatever
else would show them, `--with-samples`, `--reveal` or a declared key alike:
no value list, no cell of a sample row (`"[hidden]"`), no year range, no
date it ages a table by, and no condition counted on it. Its name, type,
null rate and distinct count are still sent, as for any column. Use it for a
column with few values that are still nobody's business, such as a
diagnosis or a customer's status. The run says which columns it hid on the
line before the first request, warns of a name that matches no column, and
records them in `context/snapshot.json`, so that `check` hides them again;
`check` and `mcp` take `--hide` too.

**Without a key nothing is sent.** With no `ANTHROPIC_API_KEY`, a run makes
no request to the API at all. It reads the database as any run does,
measures the joins the schema's foreign keys declare, and writes
`context/tables/` and `context/snapshot.json`; what needs the model,
`context/README.md`, `context/ENTITIES.md`, what each table is for, the joins
no key declares and the suspicions, is not written, and the run says so.

**With `--claims` nothing is sent either.** A run given `--claims <file>`
reads what to measure from that file, written by your own coding agent from
what `--dry-run` writes, and makes no request to the API, with a key or
without. What the agent read went to its model through its own
subscription, under that service's terms; dbtruth sent nothing.
[No API key: your agent as the model](agents.md#no-api-key-your-agent-as-the-model)
has the steps.

**See it before it is sent.** `npx dbtruth --dry-run` does everything a run
does up to its first request, then writes that request's body to
`context/dry-run-payload.json` (or `--dry-run=<file>`) and sends nothing: no
request of any kind reaches the API, and no key is needed. The body is built
by the same function the real request is, so the file is exactly what the
Anthropic SDK is handed; the SDK adds `"stream": true`, and its headers carry
the key and its own version, the operating system, the CPU architecture and
the Node version. Add `--with-samples` to see what that flag adds. A run sends
a second request, to write `context/README.md` and `context/ENTITIES.md`,
which is made from the model's reply to the first and so cannot be shown
before it: it carries what the model claimed, each claim's verdict with its
numbers (counts, rates, and for a table suspected dead the age in days of its
newest row) and the query that measured it, and each relation's name, kind,
comment, size, primary key and the value lists the first request carried. No
sample row, and no value the first request did not carry.

**Disclosure.** Before the first API call the CLI prints one line stating what
is being sent: the model and effort, the number of relations, and whether any
value is sent: `no sample rows and no lists of values`, or, with
`--with-samples`, the sample rows per table, that high-cardinality columns are
hidden, and the `--reveal` columns. No telemetry, no other network.

**Agents (MCP).** `dbtruth mcp` connects to the database and to nothing else,
and calls no model: it answers the agent that started it, and the agent passes
the answers to its own model. An answer holds names, types, counts, rates and
queries, never a hidden value or a sample row; the values of categorical
columns only when the server was started with `--with-samples`, as for a full
run, and never those of a column `--hide` names, and a name the agent sends is only looked up in the catalog, never run as
SQL. `context` returns the files in `context/` as they are, so what a
`--reveal` run wrote there goes too. A condition on a categorical column
counts the rows that hold one of its values, and a value that one row alone
holds narrows a join to that row: give the server a role that reads only what
an agent may learn.

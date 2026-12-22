# Setup, commands and troubleshooting

Part of dbtruth's documentation: [the README](../README.md) is the short version, and [the rest of the documentation](README.md) lists every page.

## Quick start

You need Node 20 or newer, a Postgres 12 or newer database you can read, and
for all of `context/` an Anthropic API key (create one at
console.anthropic.com). Measured on schemas of up to 30 tables, one run costs
between $0.10 and $0.25 of that key and takes one to two minutes, almost all
of it waiting for the model. Without a key a run calls no model and writes
the rest: the per-table files and the snapshot, with the joins the schema's
foreign keys declare measured. **No key, but Claude Code on a Pro or Max
plan?** Your agent can propose what to measure in place of the API:
[No API key: your agent as the model](agents.md#no-api-key-your-agent-as-the-model).

Put two settings in a `.env` file at the root of your repository, and add
`.env` to `.gitignore` (create that file if the project has none): it holds a
password and a key. If the project is not a git repository, put the file in
the directory you run dbtruth from.

```
DATABASE_URL=postgres://user:password@host:5432/dbname
ANTHROPIC_API_KEY=sk-ant-...
```

Give it a role that can only read: [A role that can only read](#a-role-that-can-only-read)
has the SQL to paste.

**Encrypt a connection that leaves your machine.** dbtruth's driver encrypts
the connection only when the URL asks for it: to a server that is not on your
machine, end the URL with `?sslmode=verify-full`, or the password and the rows
dbtruth reads cross the network as plain text. dbtruth warns of such a
connection, and `doctor` fails it; end the URL with `?sslmode=disable` if a
plain connection is meant, on a private network you trust. A server on your
own machine (`localhost`, `127.0.0.1`, a Unix socket) needs neither.

**A pooler is fine, in session or transaction mode.** `DATABASE_URL` can
point at the database itself or at a pooler, in transaction mode too
(Supabase's port 6543, a Neon host ending in `-pooler`, PgBouncer with
`pool_mode = transaction`). dbtruth sets nothing on the session: each
statement runs in a read-only transaction of its own, with its timeout, and
is rolled back at once, so nothing it did stays on a pooled server connection
for your application. 0.4.3 and earlier set both on the session: never point
those at a pooler in transaction mode, where your application's writes then
failed for a while. A pooler in statement mode allows no transaction, and
dbtruth reads nothing outside one, so there it stops before reading.

**Row level security.** A role that row level security filters sees only the
rows its policies allow, so a full table can come out empty and a good join
rejected. dbtruth reads this from the catalog and refuses to measure such a
relation: every claim over it is `unverifiable` with the reason, never a
confirmed dead table or a rejected join. `doctor` counts them before a run and
the summary repeats the count. To measure them, run on a copy as a role that
bypasses the policies: a superuser, a role with `BYPASSRLS`, or the relations'
owner where they do not `FORCE ROW LEVEL SECURITY`. The owner, there, includes
a member of the owning role that inherits its privileges, as a role does
unless it was created `NOINHERIT`.

No key yet? Leave its line out: `doctor` checks everything else without one,
and a run writes what needs no model.
A third line, `ANTHROPIC_MODEL=<model id>`, picks the model; any Claude model
id works. The default, `claude-sonnet-5`, is the current Sonnet-class model; a
larger model costs more per run and, on the schemas measured so far, found the
same things. Each value runs to the end of its line, so a `#` comment goes on
a line of its own.

Or let `npx dbtruth init` write the file, at the repository root or, outside a
repository, in the current directory. It writes the three lines commented
out, so nothing in the file is read until you remove the `#` before a line and
fill in its value. It never changes an existing `.env` or `.gitignore`: it
leaves the `.env` as it is, and asks git whether `.gitignore` ignores `.env`,
printing the line to add when it does not. With `--skill` it also installs
the skill for Claude Code (see Giving it to your agent). Last, it prints the
next steps, leaving out those already done: `fill in .env` once that `.env`
sets both settings, and `run npx dbtruth` once `context/snapshot.json` is
beside it. `run npx dbtruth doctor` stays, since it checks the `.env` of
whoever runs `init`, a teammate's in a fresh clone too. On native Windows the last line gives the command that starts the
server through `cmd`, as under [Giving it to your agent](agents.md), for PowerShell and
cmd: `claude mcp add --transport stdio dbtruth -- cmd /c npx -y dbtruth mcp`.
In Git Bash it takes `//c`, as that section says. In a new project on any
other system, it prints:

```
next steps:
  fill in .env
  run npx dbtruth doctor
  run npx dbtruth
  add this line to CLAUDE.md: Before writing SQL against this database, read `context/README.md` and the file in `context/tables/` for every table you touch.
  add the MCP server to Claude Code: claude mcp add --transport stdio dbtruth -- npx -y dbtruth mcp
```

Then check the setup, and run it:

```bash
npx dbtruth doctor     # one line per check: ok, FAIL with what to fix, or note (worth knowing, not a failure);
                       # exits 1 when Node, the settings or the database need fixing
npx dbtruth            # writes ./context/ and prints a summary
```

You get `context/README.md`, `context/ENTITIES.md`, one file per table in
`context/tables/`, and `context/snapshot.json`, what was claimed and measured,
for `npx dbtruth check` to measure again. Exit code `2` means it found
something an agent must know before writing SQL, `1` means it could not run,
`0` means nothing found. The database URL can also be passed as `--url`, and
both settings can come from the environment instead of `.env`.

`context/README.md` and `context/ENTITIES.md` are the model's summary of the
verdicts, and can misstate what they summarize. What was measured is in the
numbers of the files in `context/tables/` and in each verdict's numbers and
query in `context/snapshot.json`: check a surprising statement there.

`doctor` checks, one line each, Node, where the settings came from, the
database URL, the connection, the Postgres version, the read-only proof, how
many relations the role can read, and the API key. It spends no tokens: the
API is asked only whether the model exists for this key. It exits `1` when
Node, the settings or the database need fixing, and `0` otherwise. Relations
the role cannot read and a missing key are notes, since a role may be meant to
read part of a database and only a full run needs a key; a key the API rejects
is a `FAIL` that leaves the exit code alone. The URL is never printed, not
even its host: a failed connection is told in one sentence of dbtruth's own,
in a full run too, never in the driver's words.

**Monorepos.** Run it from anywhere inside the repository. dbtruth reads the
`.env` nearest to the current directory, looking up to the repository root
(the first directory with a `.git`), and says which file it read when that is
not the one in the current directory. A `.env` it cannot read is named with
the reason and passed over. The nearest file is used whole; two files are
never merged. Outside a repository only the current directory is searched.
For a settings file anywhere else, pass `--dotenv <path>`. `context/` is
written in the directory you run from, wherever the `.env` was found: run
dbtruth from the directory whose `context/` your agent should read, usually
the repository root, and commit that one.

### A role that can only read

dbtruth only reads, and refuses to start a statement that is not a `SELECT`.
A role that can do nothing else makes the database refuse every write as
well, whatever a client sends. Run this as the owner of your tables, or a
superuser, after choosing a password and putting your database's name in
place of `mydb` and the role that creates your tables (the one your
migrations run as) in place of `app_owner`:

```sql
CREATE ROLE dbtruth_ro LOGIN PASSWORD 'choose-a-password';
GRANT CONNECT ON DATABASE mydb TO dbtruth_ro;
GRANT USAGE ON SCHEMA public TO dbtruth_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO dbtruth_ro;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA public GRANT SELECT ON TABLES TO dbtruth_ro;
```

`ON ALL TABLES` covers views and materialized views too, and the last line
gives the same to the tables `app_owner` creates later. For each schema other
than `public`, repeat the last three lines with its name. Then use
`DATABASE_URL=postgres://dbtruth_ro:choose-a-password@host:5432/mydb`, with
`?sslmode=verify-full` for a server that is not on your machine. On Postgres
14 and older every role may create tables in `public` unless that was
revoked (`REVOKE CREATE ON SCHEMA public FROM PUBLIC`, which Postgres 15 does
by default); dbtruth's transactions are read-only all the same.

Point it at a read replica or a staging copy when you can, rather than the
primary: it reads a sample of every table, and a replica takes that load and
refuses writes on its own. Under row level security, read the paragraph on it
above first.

## Troubleshooting

The first column holds every message dbtruth prints when something is wrong,
word for word, with `<...>` where a value goes: look up the line you got. In a
full run most of them follow `dbtruth: ` and stop the run, which then exits
`1`. `doctor` prints the problems it can find in the setup after `FAIL `,
without spending a token. From `mcp`, a message is most often the answer of a
tool call that failed, and the server goes on. A message after `dbtruth: `
that is not in the table comes from the system or from a library dbtruth uses,
in its own words.

| Message | Cause, and what to do |
|---|---|
| `could not read <path> (<error>)` | A `.env` on the way up to the repository root exists but cannot be read, usually because of its permissions. It is passed over, and the next `.env` up, if there is one, is read instead. Make it readable, or remove it. Printed for `context/snapshot.json` too, by `check`, which has no other file to read instead: make it readable. |
| `--dotenv <path>: no such file`<br>`--dotenv <path>: could not read it (<error>)` | The file given to `--dotenv` does not exist, relative to the current directory, or cannot be read. No other settings file is read in its place. Check the path. From `mcp`, the path is relative to the project directory (`--project`, else `CLAUDE_PROJECT_DIR`, else the directory the server starts in), and the line is the answer of the call that needed the database. |
| `no database URL: DATABASE_URL is not in the environment or in <file>`<br>`FAIL no database URL: set DATABASE_URL in <file>, in the environment, pass --url, or read a file elsewhere with --dotenv <path>` | No `--url`, and no `DATABASE_URL` in the environment or in the `.env` that was read. After the full run's line come the directories searched and the ways to set it. A `DATABASE_URL` that is set but empty in the environment counts as unset, and hides the one in the file. White space around a URL is left out, so one of nothing else counts as empty. Add `DATABASE_URL=postgres://user:password@host:5432/dbname` to the `.env` at the repository root. From `mcp`, these lines are the answer of the call that needed the database: fill in the `.env` and call again, with no restart; a variable set in the agent's settings for the server takes one. |
| `<VARIABLE> / --<flag>: "<value>" is not a number`<br>`<VARIABLE> / --<flag>: <n> is below the minimum <min>`<br>`<VARIABLE> / --<flag>: <n> is above the maximum <max>`<br>`<VARIABLE> / --<flag>: <n> must be a whole number`<br>`DBTRUTH_MODEL_EFFORT / --model-effort: "<value>" is not auto or one of low, medium, high, xhigh, max`<br>`join.broken (<n>) must not exceed join.confirmed (<n>)`<br>`sampleRowsShown (<n>) must not exceed sampleRows (<n>)`<br>`effortBands.low (<n>) must not exceed effortBands.medium (<n>)` | A tunable, set by a `DBTRUTH_*` variable in the environment or a `.env`, or by its flag, is outside the range its comment in `src/config.ts` gives, and the run does not start. The last three name pairs that must stay in order: `DBTRUTH_JOIN_BROKEN` at most `DBTRUTH_JOIN_CONFIRMED`, `DBTRUTH_SAMPLE_ROWS_SHOWN` at most `DBTRUTH_SAMPLE_ROWS`, `DBTRUTH_EFFORT_LOW_UP_TO_TOKENS` at most `DBTRUTH_EFFORT_MEDIUM_UP_TO_TOKENS`. Correct the value, or remove it to use the default. |
| `could not connect to the database: nothing is listening at the host and port in the URL; check them, and that the server is running` | The connection was refused: no server listens at that host and port. Start the server, or correct the host or the port. |
| `could not connect to the database: the host in the URL was not found; check its spelling` | The host name does not resolve. Check its spelling, and that this machine can reach that network. |
| `could not connect to the database: the server's access rules refused this connection; if the server requires SSL, add sslmode=verify-full to the URL` | No rule in the server's `pg_hba.conf` admits this connection. Most often the server requires SSL, as hosted Postgres usually does: end the URL with `?sslmode=verify-full`. Otherwise the server does not admit this host, user or database, which is for its administrator to change. |
| `could not connect to the database: authentication failed; check the user and password in the URL` | The server rejected the user or the password. A password that holds `@`, `:`, `/`, `#` or `%` must be percent-encoded in the URL: `@` is `%40`, `#` is `%23`. |
| `could not connect to the database: the database named in the URL does not exist on that server` | The name after the last `/` of the URL is not a database on that server. Check the name, and that the URL points at the right server. |
| `could not connect to the database: the server did not answer within <n>s; check the host and port in the URL, and any firewall on the way` | Nothing answered within the statement timeout, which bounds connecting too: a firewall that drops packets, a wrong address, or a server slow or far away. Check the host, the port and the network; for a slow server, raise `--statement-timeout-seconds`. |
| `could not connect to the database (<code>)`<br>`could not connect to the database` | A failure without a sentence of its own, named by its code or by none. `DEPTH_ZERO_SELF_SIGNED_CERT`, `SELF_SIGNED_CERT_IN_CHAIN` or another certificate code: the server's certificate cannot be verified; add `sslrootcert=<file>` with the server's CA certificate to the URL, or `sslmode=no-verify` to encrypt without verifying. `ERR_INVALID_URL`: the URL cannot be parsed, for example because of a `#` in the password. `ENOENT`: a file named by `sslrootcert`, `sslcert` or `sslkey` does not exist. No code: the server asks for a password the URL does not give, or `sslmode` is set for a server without SSL. |
| `the server accepted the connection but refused to set up a read-only session (<code>)` | The server would not open a read-only transaction with a statement timeout (`BEGIN READ ONLY`, then `SET LOCAL statement_timeout`); the code is its SQLSTATE, and `42704` means it does not know the setting. A server that speaks the Postgres protocol without being Postgres can do this. So can a pooler in statement mode (PgBouncer with `pool_mode = statement`), which allows no transaction and closes the connection; its code is `08P01`. dbtruth disconnects: it reads nothing outside a read-only transaction. Point it at Postgres itself, 12 or newer, or at a pooler in session or transaction mode. |
| `WARNING: the connection is not encrypted, and the server is not on this machine: the password and the rows dbtruth reads cross the network as plain text. End the URL with ?sslmode=verify-full, or with ?sslmode=disable if a plain connection is meant`<br>`FAIL the connection is not encrypted, ...` | The URL asks for no encryption, and the server is not `localhost`, an address in `127.0.0.0/8`, `::1` or a Unix socket. The run, `check` and `mcp` go on; `doctor` fails, since it is the check that says what to fix. End the URL with `?sslmode=verify-full` (with `sslrootcert=<file>` if the server's certificate is not signed by a public authority), or with `?sslmode=disable` if a plain connection is meant, on a private network you trust. `PGSSLMODE=disable` in the environment says the same. |
| `WARNING: the session asked for read-only mode but could not prove it: <detail>. dbtruth still issues only SELECT statements. Connect as a role that can only read: <link>` | The server accepted a `CREATE TABLE` inside what should have been a read-only transaction (dbtruth rolled it back at once), or did not report the transaction as read-only; the detail says which. A full run goes on, since it sends only `SELECT`; `doctor` counts it as a failure. Connect as a role that can only read (`GRANT SELECT` and nothing more), so the database refuses writes whatever the session says: the link is to [A role that can only read](#a-role-that-can-only-read), which has the SQL to paste. |
| `database connection lost: <message>` | The server or the network closed the connection in the middle of a run: a restart, an administrator ending the session, a dropped network, or a server that ends idle sessions while the model answers. `<message>` is the server's reason when it gave one, such as `terminating connection due to administrator command`. The run stops rather than report what it could not measure as nothing found. Run it again. From `mcp`, the call that lost it fails with this line and the next connects again; a connection closed while no call ran is replaced without a word. |
| `could not list relations: <message>`<br>`could not list columns: <message>`<br>`could not list constraints: <message>`<br>`could not read the server version: <message>`<br>`could not read the catalog: <message>` | Reading the schema from the catalog failed; the reason follows the colon, in the server's words or by its code alone (`the statement failed`, below). On a server older than Postgres 12 a catalog column the query reads does not exist; otherwise the statement timeout is shorter than the catalog read. `npx dbtruth doctor` prints the server's version; raise `--statement-timeout-seconds` for a slow server. |
| `dbtruth sends one statement at a time, and this text holds a semicolon` | A table or a column has a semicolon in its name, so no statement that names it is sent: dbtruth sends no text with a semicolon in it, which is what keeps a statement from ending the read-only transaction it runs in. The relation is described from the catalog and reported unmeasured, a join over it unverifiable, and the rest of the run is as ever. Rename it, or read that one by hand. |
| `the driver answered one statement with something other than one result` | A fault in dbtruth or in the database driver it uses, not in your database: nothing was written, and the run stops. Report it with the dbtruth version and the Postgres version. |
| `a value could not be read (SQLSTATE <code>)` | A statement over a relation failed on a value, so nothing was measured there: most often a view whose expression fails on some row, such as a cast of text to a number or a date, or a function it calls that raises an error; else a condition's value the server cannot take, such as one holding a NUL byte (`22021`). It follows `not measured: ` in `context/tables/`, is the reason in `check`'s report, and from `mcp` is a relation's `unmeasured` or a verdict's `skipped`. The code is the server's SQLSTATE: class `22` for a value that does not fit its type, `P0` for an error a function raised. The server's own message is left out, since it quotes the value. To read it, run the verdict's query, or select from the relation, as a user who may see the data; then fix the row or the expression. |
| `the statement failed (SQLSTATE <code>)` | A statement over a relation failed, and the server's own message is left out because it can quote a value from a row: text cast to `regclass` or `regtype` fails naming the text, and a function can raise any message under any code. Nothing was measured there; the rest of the run is as ever. It appears where the row above does. Appendix A of the PostgreSQL manual lists the codes: `08001` is a foreign table whose server is down, class `42` a name or a type the server could not find, class `53` a server out of memory, disk or connections. To read the message, run the verdict's query, or select from the relation, as a user who may see the data. The server's words are kept where they cannot quote a value: a column, a table or an operator that dbtruth's own statement names and the server does not have, a privilege the role lacks (`permission denied for table <table>`), a timeout or a cancel, a replica's conflict with recovery, and a view that writes (`cannot execute INSERT in a read-only transaction`). |
| `no ANTHROPIC_API_KEY: nothing is sent to a model; the run measures the joins the schema's foreign keys declare`<br>`without a model: context/tables/ and context/snapshot.json written, with the <n> joins the schema's foreign keys declare measured`<br>`not written: context/README.md and context/ENTITIES.md, what each table is for, the joins the schema does not declare, and the suspicions; each needs a model`<br>`to add them: set ANTHROPIC_API_KEY ...`<br>`or with no key: have your coding agent answer the request npx dbtruth --dry-run writes, ...` | `ANTHROPIC_API_KEY` is in neither the environment nor the `.env` that was read. Since 0.5.0 that is not an error: the run makes no request to the API, measures the joins the schema's foreign keys declare (the claims the model is told to make of them), and writes the per-table files and the snapshot as any run does, for `check`, the Action and the MCP server to use. What needs the model is not written: `context/README.md` and `context/ENTITIES.md` (a previous run's are removed, as for any file a run does not write again), what each table is for, the joins the schema does not declare, and the suspicions. The exit code means what it always does: 2 when a declared join is broken. For the rest, add the key to the `.env` and run again, or, with no key, let your coding agent propose it: [No API key: your agent as the model](agents.md#no-api-key-your-agent-as-the-model). `doctor` reports a missing key on a `note` line, not as a failure. |
| `no API key found. Set ANTHROPIC_API_KEY ...` | Before 0.5.0, what a run without a key printed; a run without one now goes on without a model (the row above). It is left for a failure the Anthropic SDK raises before sending without saying why: check that `ANTHROPIC_API_KEY` holds the whole key, and run `npx dbtruth doctor`. |
| `could not send a request to the Anthropic API: <reason>. Check the key in ANTHROPIC_API_KEY.` | Node refused to build the request. `Cannot convert argument to a ByteString` means the key holds a character an HTTP header cannot carry, such as a curly quote pasted with it: copy the key again. `Invalid URL` means `ANTHROPIC_BASE_URL` in the environment is not a URL. |
| `the Anthropic API's reply broke off: <reason>. Run again.` | The connection dropped during the model's reply, after the line that starts `Sending to`; the reason is the SDK's, such as `terminated`. Run again. |
| `the Anthropic API rejected the key. Set ANTHROPIC_API_KEY ...` | The key is wrong, revoked, or was cut short when it was copied. Copy it again, or create a new one at console.anthropic.com. |
| `this key is not allowed to use model "<model>". Check ANTHROPIC_MODEL or the key's permissions.`<br>`model "<model>" does not exist for this key. Check ANTHROPIC_MODEL.` | `ANTHROPIC_MODEL` names a model that does not exist, or one this key may not use. A `#` comment on the same line becomes part of the id. Correct it, or remove the line to use the default, `claude-sonnet-5`. |
| `the Anthropic API is rate-limiting this key (429). Wait a minute and run again.`<br>`the Anthropic API returned <status>: <message>` | Too many requests for this key, or another refusal, which the API explains after the colon; a status of 500 or above (529 when it is overloaded) is a failure on its side. Wait, and run again. |
| `the Anthropic API rejected the request (400): <message>` | The API refused the request itself, and says why after the colon; a credit balance too low is a common reason, settled at console.anthropic.com. During a run, a request refused this way is sent once more without the effort setting before this is printed. |
| `could not reach the Anthropic API: <message>` | No answer from the API: no network, a proxy or a firewall in the way, or `ANTHROPIC_BASE_URL` set to an address that does not answer. Check the connection. |
| `the model refused the request: <explanation>` | The model declined to answer; the explanation is there when the API gives one. Run again; if it repeats and the run had `--with-samples`, run without it, which leaves the sample rows and value lists out of what is sent. |
| `the model's reply was cut off at <n> output tokens; raise DBTRUTH_MODEL_MAX_OUTPUT_TOKENS` | The reply reached the output ceiling, which only a very large schema reaches. Raise `DBTRUTH_MODEL_MAX_OUTPUT_TOKENS` or `--model-max-output-tokens`, up to what the model can produce. |
| `the model's reply to "<prompt>" failed validation twice; raw replies saved to <path>` | The model answered twice with JSON that is not what dbtruth asked for. Both replies, and what was wrong with each, are in that file, `context/.raw-contextualize.json` or `context/.raw-write.json`; the next run that writes its files removes it. Run again: replies vary from run to run. |
| `note: <model> did not accept the effort parameter; the calls ran at its default effort` | The model refused the reasoning effort setting, and each call was sent again without it. The run finished and nothing needs fixing; to choose the effort, use a model that takes it. |
| `Would send to <model> at effort <effort> ...`<br>`dry run: nothing was sent; <file> holds the request a run sends first. The second is written from the model's reply to the first, so it cannot be shown without the model.` | Printed by `--dry-run`, the first in place of the line that starts `Sending to`. Nothing was sent, not even the key check, and no key is needed; dbtruth read the database as a run does and wrote the body of the request a run sends first, as JSON, to `context/dry-run-payload.json` or the file given as `--dry-run=<file>`. It is exactly what the Anthropic SDK is handed, which adds `"stream": true`: the model, the output ceiling, prompt A as `system`, and the database as dbtruth describes it in `messages`. Run it again with `--with-samples` and another file to see what that flag adds. The file holds what would be sent: do not commit it. |
| `--claims <file>: nothing is sent to a model; the run measures the claims in that file`<br>`from <file>: context/tables/ and context/snapshot.json written, every claim in it measured on the database`<br>`not written: context/README.md and context/ENTITIES.md, which a run writes from a second request to the model; ...` | Printed by a run with `--claims`, the first in place of the line that starts `Sending to`: the analysis came from the file, written by your coding agent from what `--dry-run` writes, and nothing was sent to a model, even with a key. Every claim in it was measured, and the files written as any run writes them, but for the two that need the model's second request. See [No API key: your agent as the model](agents.md#no-api-key-your-agent-as-the-model). |
| `--claims <file>: no such file`<br>`--claims <file>: not an answer to the request --dry-run writes: <what is wrong>`<br>`error: option '--claims <file>' cannot be used with option '--dry-run [file]'` | The file given to `--claims` is not there, relative to the current directory; or it holds no JSON object, or one that is not what prompt A asks for, which the rest of the line names field by field (a table the database does not have is not an error: its claims are measured as unverifiable); or `--dry-run` was given too, which writes the request rather than reading its answer. Nothing was measured or written. Give the path the agent wrote to, ask it to write only the JSON its instructions ask for, or run the two steps one after the other. A file that is a directory, cannot be read or is over 10 MB is named as for the snapshot (rows below and above). |
| `note: --no-samples is the default since 0.5.0 and changes nothing; --with-samples sends sample rows and value lists`<br>`error: option '--with-samples' cannot be used with option '--no-samples'` | Since 0.5.0 a run sends no sample rows and no value lists unless `--with-samples` is given, so `--no-samples` asks for what happens anyway; it is kept so that scripts that pass it still run, and can be removed. Given with `--with-samples` it contradicts it, and the run stops before it connects: keep the one you mean. |
| `WARNING: --hide <table.column>: no such column, nothing hidden; name it as table.column, or schema.table.column outside public` | The value of `--hide` names no column of a relation dbtruth read, often a typo or a table outside `public` written without its schema; the run goes on, and that column, if it is there under another name, is not hidden. Fix the name and run again: a column you meant to hide may have been sent as any other column is. |
| `--reveal <table.column>: no such column, nothing revealed` | The value of `--reveal` names no column of a relation dbtruth read, often a typo; the run goes on without revealing anything for it. Write it as `table.column`, or `schema.table.column`. |
| `(<n> skipped)`<br>`relations: <kinds>, <n> not examined`<br>`not examined: <names>, and <n> more` | The first is part of the line that starts `Sending to`, the second and third of the summary, the third naming the first ten relations left out and counting the rest; `snapshot.json` marks every one. Some relations were not read: sampling used up its share of the time budget (`--extract-budget-share` of `--budget-seconds`) before it reached them, or they were dropped to fit the model's input (next row). Nothing is measured on them, and a measurement the budget cut off is marked `not measured: time budget exhausted` in `context/tables/`. Raise `--budget-seconds`. |
| `sample rows dropped to fit the model's input limit`<br>`sample rows and value lists dropped to fit the model's input limit`<br>`sample rows, value lists and <n> tables dropped to fit the model's input limit` | Printed as part of the line that starts `Sending to`. The schema with its samples is larger than the model's input ceiling, `DBTRUTH_MODEL_MAX_INPUT_TOKENS`, so detail was dropped until it fit: sample rows first, then value lists, then whole tables, the least joined first (by how many foreign keys each declares or is pointed at by), so that what the model still sees is what the schema's keys tie together. The model sees less and proposes less; what it proposes is still measured on the database. Raise `--model-max-input-tokens` only for a model that takes more. |
| `the verdicts' queries dropped to fit the model's input limit`<br>`README.md and ENTITIES.md not written: over the model's input limit even without the verdicts' queries` | Printed as part of the line that starts `write:`. What the model is sent to write `README.md` and `ENTITIES.md`, every claim with its verdict, query and numbers, is larger than the model's input ceiling, `DBTRUTH_MODEL_MAX_INPUT_TOKENS`; a database with many joins compared with other keys (see [How it works](how-it-works.md#how-it-works)) reaches it first. So the queries were left out of it: the numbers were all sent, and every query is still in `context/snapshot.json` and in `--json`. When even that is too large, the model is not called: the per-table files and the snapshot are written, `README.md` and `ENTITIES.md` are not, and the last run's are removed. Raise `--model-max-input-tokens` only for a model that takes more; a lower `--weak-evidence-max-candidates` shortens the query of every join compared. |
| `could not write <path>: <error>` | A file under `context/` could not be written, or, when the error names `unlink` or `rm`, a file the last run wrote there for a table since renamed or dropped could not be removed. The cause is a directory this user cannot write (`EACCES`), a full disk, or on Windows another program that holds the file open (`EBUSY`). The other files were written, and a file that could not be removed stays as the last run left it. Close the program, or fix the cause, and run again. From `init`, the path is the `.env` it would have written, and `EEXIST` means a directory of that name is there, such as a Python virtualenv: dbtruth reads no directory as settings, so rename it, or keep the settings in a file of another name and pass `--dotenv <path>`; `init --skill` still installs the skill. With `--skill`, the path can be the skill's, `.claude/skills/dbtruth/SKILL.md`, where `EEXIST`, or `EISDIR` with `--force`, means a directory of that name is there: `init` removes no directory, so move it. From `check`, the path is the file `--markdown` names; check then exits 1 without printing its JSON. Give it a path to a file, in a directory that exists and this user can write. |
| `<path> already exists; left as it is` | `init` found a `.env` where it would write one. It never changes a `.env` that is there, so the file is as it was: check that it holds the settings the quick start shows, and follow the next steps printed after this line. |
| `<path> already exists; pass --force to replace it` | `init --skill` found a skill at `.claude/skills/dbtruth/SKILL.md`, left it as it is, since it may have been edited, and stopped: it exits `1` without the next steps. To install the skill of the dbtruth you run, after an upgrade for example, run `npx dbtruth init --skill --force`, which replaces that file and nothing else; the `.env` is never replaced. |
| `WARNING: <path> does not ignore <path>; add this line to it: .env` | Printed by `init`: no rule in the `.gitignore` at the repository root covers the `.env` there, so git would commit the password and the key in it on any machine without a rule of its own. Add the line `.env` to that `.gitignore`, and create the file if there is none; `init` never edits it. A rule in your own ignore file, `core.excludesFile`, does not count: it covers your machine alone. A rule for `.env/` covers only a directory, and a later `!.env` takes an earlier rule back. |
| `WARNING: git could not say whether <path> ignores <path>; if it does not, add this line to it: .env` | Printed by `init` when git gives no answer: outside a repository, before `git init`; when git is not installed or not on the `PATH`; or in a repository git refuses, as it does one owned by another user. Make sure the `.gitignore` at the repository root holds the line `.env`, once there is a repository; `git check-ignore -v .env`, run there, shows git's own words. |
| `no <path>: run npx dbtruth first` | There is no snapshot at that path, relative to the current directory. Every full run writes `context/snapshot.json`, and `check` measures the database against it; `--snapshot <path>` names another file. Run `npx dbtruth` in the directory that holds `context/`, and commit `context/` with the snapshot in it. The `mcp` tools `context` and `check` say it too, with the full path, when `context/` has no such file: run `npx dbtruth` in the project directory (see [Giving it to your agent](agents.md#measuring-while-it-writes-dbtruth-mcp)). A run over the model's input limit writes no `README.md`; ask `context` for a table instead. |
| `<path> is not a file`<br>`<path> is larger than 10 MB, the most dbtruth reads`<br>`<path> is not valid JSON: run npx dbtruth and commit context/`<br>`<path> is not a dbtruth snapshot: <where>: <problem>`<br>`<path> is not a dbtruth snapshot: measuredWith: <problem>` | The path holds something other than a snapshot dbtruth wrote: a directory, a file a merge left conflict markers in, or one edited by hand. `<where>` is the first value that is wrong, such as `verdicts.<claim>.status`, and `<problem>` says what is wrong with it; after `measuredWith`, it is a setting outside the range its flag allows, in that flag's words, or join bands out of order. Nothing else is read from the file. A snapshot takes about half a kilobyte per relation, so one larger than 10 MB is not dbtruth's, or is of a schema of some twenty thousand relations, which `check` cannot read. Run `npx dbtruth` and commit `context/` to write it again. From the `mcp` tool `context`, `<path>` is the full path of the entry in `context/` it was asked for, a link or a directory, which it never reads. |
| `<path> was written by a newer dbtruth (snapshot format <n>); upgrade dbtruth to check it` | A newer dbtruth wrote the snapshot, in a format this one does not read. Upgrade dbtruth where `check` runs, such as CI, to the version that wrote it or a later one. |
| `FAIL Node <version>: dbtruth needs Node 20 or newer` | Install Node 20 or newer. |
| `FAIL Postgres <n>: dbtruth needs Postgres 12 or newer` | The server is older than dbtruth supports: its queries read catalog columns and use SQL that Postgres 12 added. Point it at Postgres 12 or newer. |
| `error: option '--fail-on <when>' argument '<value>' is invalid. Allowed choices are regression, change, never.` | `check --fail-on` takes one of three values: `regression`, the default, fails the build on a regression or a stale item; `change` on any change; `never` reports and passes. |
| `error: too many arguments. Expected 0 arguments but got 1: <word>.`<br>`error: unknown option '<option>'`<br>`error: option '<option>' argument missing` | A command or an option this dbtruth does not have, or an option given without its value. A dbtruth older than 0.4.0, such as 0.1.8, has no `doctor`, no `init`, no `check`, no `--version`, no `mcp` and no `init --skill`. `npx dbtruth --help` lists what there is. |
| `unknown table <name>; the closest: <names>`<br>`unknown column <table>.<column>; the closest: <names>` | From the `mcp` tools. `describe_table` and `measure_join` did not find the name in the catalog, read again at every call, so a table added since the server started is found; `context` found no file in `context/tables/` whose first line is that name. `describe_table` and `measure_join` find a table by its name, or as `schema.table` outside `public` and for a table of `public` with a dot in its name, whatever the case, and a column only as spelled; `context` finds a table's file only by its name exactly as written. Nothing was measured. The closest names are those the fewest edits away, or `none` when there is nothing to compare with. |
| `<table> was not examined within this call's time budget; raise DBTRUTH_MCP_CALL_BUDGET_SECONDS` | From `mcp`: sampling the table used up its share (`--extract-budget-share`) of the call's time budget, 20 seconds by default, so nothing was measured. Set `DBTRUTH_MCP_CALL_BUDGET_SECONDS` in the server's environment, or `--mcp-call-budget-seconds` after `mcp` in the command that starts it, and restart the server. |
| `--project <dir>: no such directory` | `dbtruth mcp --project` names a directory that does not exist, relative to the one the server starts in. The server does not start, and exits `1`: correct the path in the agent's settings for the server. |
| `the server is closing` | From `mcp`: a tool call that had not yet used the database when the server shut down, because the client closed the server's input or the server got `SIGINT` or `SIGTERM`. The call ran nothing, and a connection it had just opened was closed. Start the server again and repeat the call. |
| `Input validation error: Invalid arguments for tool <tool>: <problem>`<br>`Input validation error: Invalid arguments for tool measure_join: when_column and when_equals go together: give both, or neither` | An `mcp` tool was called with arguments it does not take, in the MCP SDK's words: one missing, of the wrong type, or unknown, such as a misspelt name, which is refused rather than passed over. A condition is `when_column` and `when_equals` together: half of one would measure the whole join. Nothing was measured. |
| `mcp: <error>` | Printed on stderr by `dbtruth mcp` when the MCP SDK reports an error outside any tool call, such as a message from the client it could not read, in the SDK's words. The server goes on. |
| `row level security filters <relation> for this role: the rows it can read are not all of its rows`<br>`note row level security filters <n> of <n> relations for <role>: their measurements are not taken, since the rows read are not all the rows; run on a copy as a role that bypasses it (the relations' owner, where they do not force it, or a role with BYPASSRLS)`<br>`row level security filters <n> relations for this role: their measurements are not taken, since the rows read are not all the rows` | A policy on the relation shows the connected role only the rows it allows, so what dbtruth reads is a slice of the table. An empty table and a join with no match would then be facts about the role, not about the data: up to 0.4.5 they were reported as a confirmed dead table and a rejected join. Every measurement over such a relation is now `unverifiable` with this reason, `doctor` counts them before a run and the summary repeats the count. To measure them, run on a copy as a role that bypasses the policies: a superuser, a role with `BYPASSRLS`, or the relations' owner where they do not `FORCE ROW LEVEL SECURITY`. |
| `from_column and to_column each name at least one column`<br>`from_column names <n> columns and to_column <n> column: a key points at one over the same number of columns, in the same order` | A `measure_join` call named no column on a side, or a different number on each. A key over more than one column is matched whole, so each side names the same columns in its own order: given apart, a key over two columns reads as two keys over one, each of which can match every row while the key is broken. Name every column of the key on both sides, in the order the key declares them. |

## Commands

```bash
npx dbtruth              # writes ./context/ and prints a summary; sends no row values
npx dbtruth doctor       # checks the setup, one line per check, without spending a token
npx dbtruth init         # writes a .env with placeholders at the repository root, and prints the next steps
npx dbtruth init --skill # also installs the skill at .claude/skills/dbtruth/SKILL.md; --force replaces it
npx dbtruth check        # re-measures what context/ claims, without a model or an API key
npx dbtruth mcp          # serves context/ and measurements to an agent over MCP, without a model or an API key
npx dbtruth --version    # prints the version (also -v)
npx dbtruth --help       # lists the options, among them a flag for every tunable
npx dbtruth --with-samples # a run that also sends sample rows and the values of categorical columns
npx dbtruth --hide <table.column> # never reads or sends that column's values (repeatable; also for check and mcp)
npx dbtruth --dry-run    # writes the request a run sends first to context/dry-run-payload.json; sends nothing, needs no key
npx dbtruth --claims <file> # measures your coding agent's answer to that request in place of the API's; needs no key
```

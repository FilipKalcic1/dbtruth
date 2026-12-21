# ALGORITHM 01 · Read-only safety: how every statement is confined

> Every claim carries a `[VERIFY: path:line]` tag, relative to the repository root. A range `a-b` cites lines a to b.
> "Observed" results were produced in this session by driving `safety.connect()` itself against Postgres 16.

## Table of contents

1. [Purpose](#1-purpose)
2. [Overview](#2-overview)
3. [The defenses, layer by layer](#3-the-defenses-layer-by-layer)
4. [Step by step](#4-step-by-step)
5. [Implementation details](#5-implementation-details)
6. [Observed behavior](#6-observed-behavior)
7. [Performance](#7-performance)
8. [Design rationale](#8-design-rationale)
9. [Limits found in this session](#9-limits-found-in-this-session)

---

## 1. Purpose

dbtruth runs statements it builds from names a model proposed, on a production database it was pointed at. The module
that owns the connection promises seven things, in order of importance:

| # | Guarantee | Tag |
|---|---|---|
| 1 | Each statement in its own `READ ONLY` transaction, its timeout set `LOCAL`, always rolled back; read-only mode proven at connect time | [VERIFY: src/safety.ts:4-11] |
| 2 | Only `SELECT`/`WITH`, one statement to a call; a text with a semicolon is never sent | [VERIFY: src/safety.ts:12-14] |
| 3 | Every statement and the connect itself have a timeout; a timeout is a skipped measurement | [VERIFY: src/safety.ts:15] |
| 4 | A wall-clock budget; once spent, statements are skipped, not run | [VERIFY: src/safety.ts:16] |
| 5 | A lost connection stops the run, never reads as "nothing found" | [VERIFY: src/safety.ts:17-18] |
| 6 | The connection URL is never logged; connection failures are told in dbtruth's own words | [VERIFY: src/safety.ts:19-20] |
| 7 | A statement that failed on a value is told by its code alone | [VERIFY: src/safety.ts:21-22] |

It is the only module that imports `pg`, so no other path to the database exists. [VERIFY: src/safety.ts:1] [VERIFY: src/safety.ts:27]

## 2. Overview

```
connect(url)
  │  pg.Client(connectionTimeoutMillis = statement timeout)          ── refuse: one sentence, never the driver's words
  │  on('error') records the first reason a connection was lost
  │  plain text across a network? ── warn
  │  proveReadOnly(): BEGIN READ ONLY; SET LOCAL statement_timeout ─┐
  │      SELECT transaction_read_only, current_database(), version   │ one transaction,
  │      CREATE TABLE dbtruth_preflight_must_fail (x int)  ── must fail
  │      ROLLBACK                                                    ┘
  ▼
Connection { query (budgeted), catalog (not budgeted), budget, resetBudget, lost, close }

query(sql, params)
  ├─ not SELECT/WITH? ─────────────────────▶ { ok:false, reason:"refused" }
  ├─ holds ";"? ───────────────────────────▶ { ok:false, reason:"refused" }
  ├─ connection lost earlier? ─────────────▶ throw "database connection lost"
  ├─ budget spent? ────────────────────────▶ { ok:false, reason:"budget" }
  └─ inTurn(inOwnTransaction(sql))          one statement on the connection at a time
        ├─ PG 13+, no params: "BEGIN READ ONLY; SET LOCAL statement_timeout = N;\n<sql>\n; ROLLBACK"  (1 round trip)
        └─ otherwise:          BEGIN…SET │ <sql> │ ROLLBACK                                         (3 round trips)
        error?
          ├─ no SQLSTATE, class 08 or 57 (not 57014) ─▶ throw "database connection lost"
          ├─ 57014 ──────────────────────────────────▶ { ok:false, reason:"timeout" }
          ├─ class 22 or P0 ─────────────────────────▶ { ok:false, reason:"error", message: "a value could not be read (SQLSTATE …)" }
          └─ any other ──────────────────────────────▶ { ok:false, reason:"error", message: the server's }
```

[VERIFY: src/safety.ts:200-338]

## 3. The defenses, layer by layer

What would have to go wrong for a write to happen, and which layer stops it:

| Failure | First layer that stops it | Second layer | Tag |
|---|---|---|---|
| A built text starts with something other than `SELECT`/`WITH` | `isReadStatement` refuses it | `READ ONLY` transaction | [VERIFY: src/safety.ts:283-285] [VERIFY: src/safety.ts:458-460] |
| A text carries a second statement (`…; COMMIT; DELETE …`) | any `;` refuses the whole text | without a `;` a text is one statement, which cannot end its transaction | [VERIFY: src/safety.ts:286-291] |
| A `WITH` holds a data-modifying CTE | `READ ONLY`: SQLSTATE 25006 | | observed, section 6 |
| A function that writes (`nextval`, `SELECT INTO`) | `READ ONLY`: 25006 | | observed, section 6 |
| A setting changed on the session | `SET LOCAL` and the rollback undo it; nothing is ever set on the session | | [VERIFY: src/safety.ts:220-222] |
| The server ignores `READ ONLY` | `proveReadOnly` fails to prove it and the run warns loudly | the statement guard still holds | [VERIFY: src/safety.ts:232-234] |

Identifiers reach SQL only through `q()`, which doubles quotes, and values only as bind parameters, so a name or a
condition from a model cannot become SQL. [VERIFY: src/safety.ts:497-500] [VERIFY: src/verify.ts:498-501]

## 4. Step by step

### 4.1 Connecting

1. The connect timeout is the statement timeout, at least 1 ms, since `pg` sets none and a host that drops packets
   would otherwise hold the run for the system's TCP timeout. [VERIFY: src/safety.ts:201-207]
2. The `error` listener keeps the first reason the server or the network closed the connection. Without a listener,
   `pg`'s error event would end the process (an idle MCP server would die on `idle_session_timeout`).
   [VERIFY: src/safety.ts:208-212]
3. A failed connect becomes one of dbtruth's sentences: refused, host not found, `pg_hba` refusal (with the SSL hint),
   authentication, unknown database, timeout, or the code alone. [VERIFY: src/safety.ts:214-216] [VERIFY: src/safety.ts:391-410]
4. A connection without TLS to a host that is not this machine is warned of before anything is read: the password has
   crossed already, and rows would follow. `sslmode=disable` in the URL or `PGSSLMODE` says plain text is meant.
   [VERIFY: src/safety.ts:217-218] [VERIFY: src/safety.ts:430-449]

### 4.2 Proving read-only

```
inTransaction(begin):
   mode, db, version ← SELECT current_setting('transaction_read_only'), current_database(), server_version_num
   try CREATE TABLE dbtruth_preflight_must_fail (x int)
       accepted  ──────────────────────────▶ proven = false   ("the server accepted a CREATE TABLE …")
   refused, and mode = 'on' ──────────────▶ proven = true    (any SQLSTATE)
   refused with 25006 ────────────────────▶ proven = true
   refused otherwise (e.g. 42501 only) ───▶ proven = false   (mode is off; the refusal was about privileges)
ROLLBACK
```
[VERIFY: src/safety.ts:359-384]

The same read gives the database name and the server version, so the proof costs no extra round trip.
[VERIFY: src/safety.ts:367-373] An unproven session is not refused: the run goes on with a warning that links to the
SQL for a role that can only read. [VERIFY: src/safety.ts:66-67] [VERIFY: src/safety.ts:232-234]

### 4.3 Running one statement

`run()` applies its checks in this order, cheapest and most important first. [VERIFY: src/safety.ts:282-316]

| Order | Check | Answer | Tag |
|---|---|---|---|
| 1 | starts with `SELECT` or `WITH` | refused | [VERIFY: src/safety.ts:283-285] |
| 2 | no `;` anywhere | refused | [VERIFY: src/safety.ts:289-291] |
| 3 | connection not lost | throws | [VERIFY: src/safety.ts:292] |
| 4 | budget left (budgeted calls only) | `budget` | [VERIFY: src/safety.ts:293-295] |
| 5 | run in its own transaction, in turn | rows, or an error to classify | [VERIFY: src/safety.ts:296-312] |
| 6 | exactly one result came back | throws otherwise | [VERIFY: src/safety.ts:313-315] |

`query` is budgeted and `catalog` is not; both pass every other check. [VERIFY: src/safety.ts:321-322]

### 4.4 The transaction around it

On Postgres 13 and later, and when the statement has no bind parameters, the whole transaction travels as one
message. Before 13, the timer the first statement of a message started ran on over the rest, so a timeout set inside
the message would not bound the statement; there, and whenever there are parameters, three round trips are used.
[VERIFY: src/safety.ts:85-100] [VERIFY: src/safety.ts:269]

```
one message (13+, no params):   "BEGIN READ ONLY; SET LOCAL statement_timeout = 10000;\n<sql>\n; ROLLBACK"
                                 results[0]   results[1]                          results[2]   results[3]
                                                                                  ▲ STATEMENT_RESULT
three round trips:              "BEGIN READ ONLY; SET LOCAL …"  │  <sql> (with $1…)  │  "ROLLBACK"
```
[VERIFY: src/safety.ts:270-279] [VERIFY: src/safety.ts:87-88] [VERIFY: src/safety.ts:346-357]

The statement sits on lines of its own, so a statement that ends in a line comment cannot comment out the rollback.
[VERIFY: src/safety.ts:272-273] When the statement fails, the server skips the rest of the message, the rollback with
it, so the rollback is sent again, unless the error ended the session. [VERIFY: src/safety.ts:274-278] [VERIFY: src/safety.ts:412-421]

### 4.5 One at a time

Two statements started together (two MCP tool calls) would interleave on the one connection: the second could run
after the first's rollback, outside any transaction. `inTurn` chains every statement on one promise, whatever the
outcome of the one before. [VERIFY: src/safety.ts:241-253]

### 4.6 Classifying a failure

| SQLSTATE | Meaning | Becomes | Tag |
|---|---|---|---|
| none | a client-side failure | connection lost: throws | [VERIFY: src/safety.ts:451-456] |
| `08…` | connection exception | connection lost: throws | [VERIFY: src/safety.ts:70] |
| `57…` except `57014` | operator intervention (shutdown) | connection lost: throws | [VERIFY: src/safety.ts:73] |
| `57014` | statement timeout | `timeout` | [VERIFY: src/safety.ts:307] |
| `22…`, `P0…` | data exception, PL/pgSQL raise | `error`, message masked | [VERIFY: src/safety.ts:308-310] |
| any other | | `error`, the server's message | [VERIFY: src/safety.ts:311] |

## 5. Implementation details

- **Budget accounting.** Only the round trip that carries the statement is charged; the round trips that only open
  or close a transaction lengthen a run on a distant server but never cost a measurement. [VERIFY: src/safety.ts:255-268]
- **Per-call budgets.** `resetBudget` gives each MCP tool call a fresh budget with nothing spent. [VERIFY: src/safety.ts:326-329]
- **`lost()` is a function,** so a copy made with a spread still reads the live connection. [VERIFY: src/safety.ts:330-331]
- **`close()` does not wait its turn:** waiting would hold a SIGTERM for as long as a statement waits on a lock, and
  the server rolls back what a closed connection left open. [VERIFY: src/safety.ts:332-336]
- **Settings files.** `.env` is looked for from the working directory up to the repository root only, so an unrelated
  `~/.env` is never read, and values are never printed. [VERIFY: src/safety.ts:121-143]

## 6. Observed behavior

`safety.connect()` was driven directly against the scratch database `probe` (Postgres 16), with a 1 s statement
timeout. `readOnlyProven` came back `true`.

| Statement sent through `query()` | Answer |
|---|---|
| `SELECT count(*) AS n FROM payments` | ok `{"n":"5000"}` |
| `DELETE FROM payments` | refused: `dbtruth only issues SELECT statements` |
| `SELECT 1; COMMIT` | refused: `dbtruth sends one statement at a time, and this text holds a semicolon` |
| `WITH d AS (DELETE FROM payments RETURNING id) SELECT count(*) FROM d` | error 25006, read-only transaction |
| `SELECT * INTO stolen FROM payments` | error 25006 |
| `SELECT nextval(pg_get_serial_sequence('payments', 'id'))` | error 25006 |
| `SELECT set_config('application_name', 'tampered', false)` | ok `tampered`, then the next statement reads `dbtruth`: the rollback undid it |
| `SELECT pg_sleep(3)` | timeout 57014 |
| `SELECT 'canary-secret-value'::int` | error 22P02, message `a value could not be read (SQLSTATE 22P02)` |

Every guarantee in section 1 that a statement can exercise held.

## 7. Performance

| Server | Round trips per statement | Why |
|---|---|---|
| Postgres 13+, no bind parameters | 1 | the transaction is one message |
| Postgres 12, or with bind parameters | 3 | the timer, or the extended protocol, needs separate messages |

[VERIFY: src/safety.ts:4-9] [VERIFY: src/safety.ts:85-86] [VERIFY: src/safety.ts:269]

Catalog reads are written without bind parameters for this reason: "a statement without
bind parameters travels with its transaction in one round trip, and the catalog is read again by every MCP tool
call". [VERIFY: src/extract.ts:343-348]

## 8. Design rationale

| Decision | The alternative it avoids | Tag |
|---|---|---|
| `SET LOCAL` inside each transaction, nothing set on the session | behind a transaction-mode pooler, a session setting stays on a server connection for the pool's next client | [VERIFY: src/safety.ts:4-8] |
| Refuse any `;` without lexing | a lexer that misreads one quoted name could let a second statement through; the cost is that a relation whose name holds a `;` is reported unmeasured | [VERIFY: src/safety.ts:286-288] |
| Prove read-only with a write that must fail | trusting a setting the server may not enforce; any refusal proves it when the mode is on | [VERIFY: src/safety.ts:359-364] |
| Report a lost connection by the next statement | a crash on the `error` event of an idle connection | [VERIFY: src/safety.ts:208-212] |
| Mask data-exception messages | the server's words for a bad value quote the value | [VERIFY: src/safety.ts:308-310] |

## 9. Limits found in this session

1. **Masking covers classes 22 and P0 only** (`FINDINGS.md`, finding F5). A view that casts its text to `regclass`
   fails with SQLSTATE 42P01, whose message quotes the value: `relation "canary_secret_regvalue" does not exist`. That
   message became the relation's `unmeasured` reason, which prompt A carries, so the value reached the request body
   of a run without `--with-samples`. [VERIFY: src/safety.ts:309-311] [VERIFY: src/extract.ts:518-520]
2. **Read-only does not reach effects that escape the transaction**, such as a function that opens its own
   connection. dbtruth itself never builds such a call (every name goes through `q()`, every value is bound), so this
   only matters for a view a user defined that does it; the README's advice to connect as a role that can only read
   covers it. [VERIFY: README.md:37-39]

---

### Verification checklist

- [x] Each guarantee in section 1 is tagged at the comment that states it, and section 4 tags the code that keeps it.
- [x] The order of checks in 4.3 was read from `run()` line by line.
- [x] Section 6 is output from this session, not from the project's tests.
- [x] The limit in 9.1 was reproduced (`FINDINGS.md`, F5) before it was written here.

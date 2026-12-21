# Findings

> Every claim carries a `[VERIFY: path:line]` tag, relative to the repository root. A range `a-b` cites lines a to b.
> Every finding below was reproduced in this session, except where it says otherwise. Reproductions ran dbtruth 0.6.0
> (commit `c447934`) from source with Node v22.23.5, against a local Postgres 16 (`server_version_num` 160015) holding the
> project's fixture databases and a scratch database, `probe`. No file of the repository was changed; the fixes marked
> "tested" were applied to a scratch copy only.

## Table of contents

1. [Summary](#1-summary)
2. [F5 · A server message quotes a data value to the model, in the default mode](#f5)
3. [F1 · A foreign key to a partitioned table adds an unmeasurable join per partition](#f1)
4. [F2 · The stored query of a conditional join to a non-unique key cannot be rerun](#f2)
5. [F3 · A key typed as a domain over text is shown in sample rows](#f3)
6. [F4 · A member of the owning role is told row level security filters its tables](#f4)
7. [P1 · The dead-table age scans the whole table](#p1)
8. [F6 · Two relations with one file name: one file silently dropped](#f6)
9. [F7 · A rerun without a model drops what a model run wrote (documented)](#f7)
10. [Observations](#observations)
11. [Strengths](#strengths)
12. [How the fixes were tested](#how-the-fixes-were-tested)

---

## 1. Summary

Severity: **High**, a documented guarantee broken with no opt-in; **Medium**, wrong or missing output for a schema shape
that occurs in practice, or a guarantee broken only under an opt-in; **Low**, unusual names only.

| ID | Finding | Severity | Trigger | Against the project's own notes | Fix |
|---|---|---|---|---|---|
| F5 | a failed statement's server message quotes a value, and reaches prompt A with no `--with-samples` | High | a view whose rows fail with a SQLSTATE outside classes 22 and P0: a `reg*` cast, a `RAISE … USING ERRCODE` | the class-based masking is documented; its premise does not hold | suggested |
| F1 | a foreign key to a partitioned table also yields one join per partition, each "not measured" | Medium | any foreign key that references a partitioned table | new | one line, tested |
| F2 | the stored query of a conditional join to a key that is not the target's whole primary key is corrupted | Medium | `when` + a non-unique target (+ dense integer keys) | an interaction of three documented features | one line, tested |
| F3 | a declared key column typed as a domain over text (or `citext` from another schema) is shown | Medium | `--with-samples` | the `citext` case is recorded as not done; the domain case is not | suggested |
| F4 | a member of a table's owning role is told row level security filters the table; its measurements are skipped | Medium | tables owned by a group role, with row level security | the owner bypass is documented as `relowner = current_user` | one line, tested |
| P1 | the dead-table age reads every row, so it reaches the timeout on large tables | Medium | a large table with date or timestamp columns | new | suggested |
| F6 | two relations with the same file name: one file is silently dropped | Low | `a/b` beside `a_b`; `public."sales.orders"` beside `sales.orders` | the `~n` suffix covers case only | suggested |
| F7 | a keyless or `--claims` rerun removes `README.md`, `ENTITIES.md` and the model's claims from the snapshot | – | a rerun without a model | documented behaviour | none needed |

Related rules of the project (BUILD_PLAN.md section 3): R3 "hidden values never leave the database" (F5, F3), R7
"every verdict carries a query a human can rerun" (F2). [VERIFY: BUILD_PLAN.md:135-142] [VERIFY: BUILD_PLAN.md:150]

---

<a id="f5"></a>
## F5 · A server message quotes a data value to the model, in the default mode (High)

**What.** When the statement that profiles a relation fails, the server's message becomes the relation's `unmeasured`
reason, which prompt A receives. dbtruth replaces the message only for SQLSTATE classes 22 (data exception) and P0
(PL/pgSQL). Other classes can quote a value from the data too.

**Reproduce** (database `probe`):

```sql
CREATE TABLE regnames (id int, n text);
INSERT INTO regnames VALUES (1, 'payments'), (2, 'canary_secret_regvalue');
CREATE VIEW reg_view AS SELECT id, n::regclass AS r FROM regnames;

CREATE FUNCTION probe_check(v text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF v LIKE 'canary%' THEN RAISE EXCEPTION 'invalid code %', v USING ERRCODE = '23514'; END IF;
  RETURN v;
END $$;
CREATE VIEW raise_view AS SELECT id, probe_check(n) AS n FROM regnames;
```

```bash
npx dbtruth --dry-run payload.json        # no --with-samples: "no sample rows and no lists of values"
grep -o canary_secret_regvalue payload.json | wc -l
```

**Observed.** The dry run's request body, which a run sends to the model, holds the value twice:

```
{"name":"raise_view","unmeasured":"invalid code canary_secret_regvalue"}
{"name":"reg_view","unmeasured":"relation \"canary_secret_regvalue\" does not exist"}
```

Every `reg*` cast quotes its input, under classes 42 and 3F (`psql`, verbose errors):

| Cast | SQLSTATE | Message |
|---|---|---|
| `::regclass` | 42P01 | `relation "canary_value" does not exist` |
| `::regrole` | 42704 | `role "canary_value" does not exist` |
| `::regtype` | 42704 | `type "canary_value" does not exist` |
| `::regproc` | 42883 | `function "canary_value" does not exist` |
| `::regnamespace` | 3F000 | `schema "canary_value" does not exist` |
| `::regconfig` | 42704 | `text search configuration "canary_value" does not exist` |

**Why.** The mask is a list of two classes. [VERIFY: src/safety.ts:308-311] The message is stored as `unmeasured` by
the profile [VERIFY: src/extract.ts:515-520], and as a verdict's `skipped` reason by every measurement that fails
[VERIFY: src/verify.ts:132] [VERIFY: src/verify.ts:337], from where it reaches the table files, the snapshot, prompt B,
`check`'s stderr and the MCP answers. Only `check`'s pull request comment leaves reasons out, for this very reason.
[VERIFY: src/check.ts:131-135]

**Impact.** The README promises no values by default, and the module's guarantee 7 reads: "A statement that failed on
a value in the data is told by its code alone, never the server's message, which can quote the value."
[VERIFY: README.md:23-27] [VERIFY: src/safety.ts:21-22] The trigger is narrow (a view that fails on some row, with a
message that quotes it), but it needs no opt-in, and the value goes to a third party.

**Project context.** The notes record why classes 22 and P0 are masked, and keep the server's words for every other
error because they "name objects, such as `permission denied for table vehicles`". [VERIFY: NOTES.md:2032-2047] The
`reg*` casts name objects whose names are data, and `RAISE` is not limited to class P0.

**Suggested fix (not tested).** Invert the rule: replace every server message with `a value could not be read (SQLSTATE
<code>)`, except an allowlist of codes whose messages name only catalog objects, starting with 42501
(insufficient_privilege). Timeouts keep their own path. [VERIFY: src/safety.ts:307] The text fallback reads codes, not
messages, so it is unaffected. [VERIFY: src/safety.ts:81]

---

<a id="f1"></a>
## F1 · A foreign key to a partitioned table adds an unmeasurable join per partition (Medium)

**What.** Postgres enforces a foreign key that references a partitioned table with one constraint row per referenced
partition, besides the one the user declared. dbtruth reads all of them as declared keys.

**Reproduce** (database `probe`):

```sql
CREATE TABLE accounts (id int PRIMARY KEY, region text NOT NULL) PARTITION BY RANGE (id);
CREATE TABLE accounts_1 PARTITION OF accounts FOR VALUES FROM (1) TO (1001);
CREATE TABLE accounts_2 PARTITION OF accounts FOR VALUES FROM (1001) TO (2001);
INSERT INTO accounts SELECT i, (ARRAY['eu','us'])[1 + i % 2] FROM generate_series(1, 2000) i;
CREATE TABLE payments (id int PRIMARY KEY, account_id int NOT NULL REFERENCES accounts (id), amount int NOT NULL);
INSERT INTO payments SELECT i, 1 + (i % 2000), i FROM generate_series(1, 5000) i;
ANALYZE;
```

```bash
env -u ANTHROPIC_API_KEY npx dbtruth        # the keyless run measures the declared keys
```

**Observed.** The catalog holds three constraint rows for one declared key:

```
conname                   | on_table | refs       | has_parent | conislocal
payments_account_id_fkey  | payments | accounts   | f          | t
payments_account_id_fkey1 | payments | accounts_1 | t          | f
payments_account_id_fkey2 | payments | accounts_2 | t          | f
```

`context/tables/payments.md`:

```
- payments.account_id -> accounts.id: confirmed, 100.0% of 5000 sampled rows match.
- payments.account_id -> accounts_1.id (not measured: unknown table accounts_1)
- payments.account_id -> accounts_2.id (not measured: unknown table accounts_2)
```

and the summary counts them as declared joins measured:

```
relationships: 2 confirmed, 0 on weak evidence, 0 broken, 0 rejected, 2 unverifiable, 0 empty
without a model: context/tables/ and context/snapshot.json written, with the 4 joins the schema's foreign keys declare measured
```

**Why.** `listKeys` selects `conparentid = 0` as `local`, and uses it for the partition counts, but adds every key
whose referenced relation it can name, and partitions are among the relations it names.
[VERIFY: src/extract.ts:386-391] [VERIFY: src/extract.ts:411-418] `declaredClaims` claims each key
[VERIFY: src/contextualize.ts:20-26], and `verify` cannot find a partition, which the extract folds into its parent.
[VERIFY: src/extract.ts:72-73]

**Impact.** Two false "not measured" joins per partition, in the files and the snapshot; the model is sent keys to
relations it is never shown; the summary overstates what was measured. The fingerprint includes foreign keys, so the
clones are also part of the schema `check` compares. [VERIFY: src/schemas.ts:69-86]

**Project context.** BUILD_PLAN.md's partition task covers a key declared on the partitions of the referencing table;
this is the referenced side. [VERIFY: BUILD_PLAN.md:2385-2401]

**Fix (tested).** `src/extract.ts:412`:

```diff
-      if (key) keys.foreignKeys.push(key);
+      if (key && row.local) keys.foreignKeys.push(key);
```

With it, `payments.md` lists the one join, and the suite passed (see [How the fixes were tested](#how-the-fixes-were-tested)).
The fingerprint of an affected schema changes once, so its first `check` after the fix notes a schema change.

---

<a id="f2"></a>
## F2 · The stored query of a conditional join to a non-unique key cannot be rerun (Medium)

**What.** A conditional (`when`) relationship's stored query ends with a note that gives `$1`. Two later features
append statements to the query, and one of them assumes the note is still last.

**Reproduce** (database `probe`):

```sql
CREATE TABLE notes (id int PRIMARY KEY, subject_type text NOT NULL, subject_id int NOT NULL, body text);
INSERT INTO notes SELECT i, (ARRAY['payment','account','order'])[1 + i % 3], 1 + (i % 300), 'note ' || i FROM generate_series(1, 3000) i;
CREATE TABLE ledger (entry_id int PRIMARY KEY, account_no int NOT NULL);
INSERT INTO ledger SELECT i, 1 + (i % 400) FROM generate_series(1, 4000) i;
```

```json
{"relationships":[{"from":{"table":"notes","column":"subject_id"},"to":{"table":"ledger","column":"account_no"},
  "when":{"column":"subject_type","equals":"account"},"basis":"inferred","confidence":0.9,"reason":"probe"}]}
```

```bash
npx dbtruth --claims claims.json --json > verified.json
```

**Observed.** Numbers `total 1000, hits 1000, hit 1, maxRowsPerKey 10, fanOut 10, candidates 5, alsoFits 4`, and this
stored query (middle part):

```sql
  FROM f
-- $1 = 'account';
SELECT sum(l.lc) FILTER (WHERE r.rc > 0) AS matched_left, … max(r.rc) AS max_rows_per_key
  FROM (… GROUP BY 1) l
  CROSS JOIN LATERAL (SELECT count(*) AS rc FROM "public"."ledger" t WHERE t."acc;
SELECT count(*) AS candidates, …
-- $1 = 'account'
```

The `;` that should end the first statement sits inside the comment, and the fan-out statement is cut 18 characters
short (`ount_no" = l.k0) r`), the length of the note `\n-- $1 = 'account'`.

**Why.** The join's query is its statement plus the note [VERIFY: src/verify.ts:131]; the fan-out statement is appended
after it [VERIFY: src/verify.ts:154]; the weighing then removes `note.length` characters from the end, taking them to be
the note, and appends its statement and the note. [VERIFY: src/verify.ts:260-262] The note comes from `claimRows`.
[VERIFY: src/verify.ts:498-501]

**Impact.** R7 broken for these claims: the query a person is given cannot be rerun. It reaches `--json`, the snapshot,
prompt B and `measure_join`'s answer. The numbers are right, and `check` never runs a stored query, so no verdict is
wrong. [VERIFY: src/check.ts:3-5]

**Project context.** The note is meant to stay last, and the weighing keeps it last [VERIFY: NOTES.md:957-963]
[VERIFY: NOTES.md:1189-1194]; the fan-out measurement, added later, put a statement after it. [VERIFY: NOTES.md:4210-4214]

**Fix (tested).** `src/verify.ts:154`:

```diff
-    query: query + (fan?.query ? `;\n${fan.query}` : ""),
+    query: statement + (fan?.query ? `;\n${fan.query}` : "") + note,
```

With it, the stored query is three statements separated by `;` with the note once, last. A regression test in the
style the notes describe (split the query at `;`, rerun each statement with `$1` bound, compare the numbers) for a
conditional claim to a non-unique target would pin it.

---

<a id="f3"></a>
## F3 · A key typed as a domain over text is shown in sample rows (Medium)

**What.** Declared key columns are shown whatever their values, unless their type is text. Whether a type is text is
read from its printed name, so a domain over text, or `citext` installed in another schema, does not count as text.

**Reproduce** (database `probe`):

```sql
CREATE DOMAIN email_address AS text CHECK (VALUE LIKE '%@%');
CREATE TABLE subscribers (email email_address PRIMARY KEY, plan text NOT NULL);
INSERT INTO subscribers SELECT 'person' || i || '@canary-pii.example', (ARRAY['free','pro'])[1 + i % 2] FROM generate_series(1, 500) i;
CREATE TABLE sends (id int PRIMARY KEY, subscriber_email email_address NOT NULL REFERENCES subscribers (email), sent_on date NOT NULL);
INSERT INTO sends SELECT i, 'person' || (1 + i % 500) || '@canary-pii.example', date '2026-01-01' + (i % 300) FROM generate_series(1, 3000) i;
-- the control: the same key as plain text
CREATE TABLE subscribers_plain (email text PRIMARY KEY, plan text NOT NULL);
INSERT INTO subscribers_plain SELECT 'plain' || i || '@canary-pii.example', 'free' FROM generate_series(1, 500) i;
```

```bash
npx dbtruth --dry-run payload.json --with-samples
```

**Observed.**

```
subscribers.email        email_address  distinct=500  visible=true   samples: "person1@canary-pii.example", …
sends.subscriber_email   email_address  distinct=500  visible=true
subscribers_plain.email  text           distinct=500  visible=false  samples: "[hidden]"
```

`canary-pii` occurs 30 times in the request body with `--with-samples`, and 0 times without it.

**Why.** [VERIFY: src/extract.ts:541-550] `typeFamily` lowercases the printed type and compares it with a list, so
`email_address` and `extensions.citext` are "other". [VERIFY: src/safety.ts:477-488] The catalog knows better: a domain
carries its base type's `typcategory`, nested domains too, and `citext` has category `S` wherever it is installed:

```
declared               typtype  typcategory  base            typeFamily
email_address          d        S            text            other
work_email (on above)  d        S            email_address   other
extensions.citext      b        S            –               other
inet                   b        I            –               other
jsonb                  b        U            –               text
character varying(20)  b        S            –               text
```

**Impact.** R3's intent, that a high-cardinality text key stays hidden, fails for a common way of typing e-mail
addresses and other identifiers, in the opt-in samples mode. [VERIFY: BUILD_PLAN.md:135-142] [VERIFY: src/config.ts:70-72]

**Project context.** The notes record the `citext` case ("a `citext` key column would be shown to the model") and leave
it for later; the code still compares names. [VERIFY: NOTES.md:1460-1466] [VERIFY: src/safety.ts:485]

**Suggested fix (not tested).** Read each column's `typcategory` (and, for a domain, its base type) in `listColumns`,
and treat category `S` as text besides the current list, which `json`, `jsonb`, `xml` and `bytea` still need.

---

<a id="f4"></a>
## F4 · A member of the owning role is told row level security filters its tables (Medium)

**What.** Postgres lets a table's owner bypass row level security unless the table forces it, and "owner" includes any
role that has the owner role's privileges by membership. dbtruth compares `relowner` with `current_user` only.

**Reproduce** (database `probe`):

```sql
CREATE ROLE probe_owner NOLOGIN;
CREATE ROLE probe_alice LOGIN PASSWORD 'alice' IN ROLE probe_owner;
CREATE TABLE tickets (id int PRIMARY KEY, team text NOT NULL);
INSERT INTO tickets SELECT i, (ARRAY['red','blue'])[1 + i % 2] FROM generate_series(1, 100) i;
ALTER TABLE tickets OWNER TO probe_owner;
ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;
CREATE POLICY only_red ON tickets USING (team = 'red');
GRANT SELECT ON ALL TABLES IN SCHEMA public TO probe_alice;
```

```bash
npx dbtruth doctor --url postgresql://probe_alice:…@127.0.0.1:54329/probe
```

**Observed.**

```
note row level security filters 1 of 19 relations for probe_alice: their measurements are not taken, since the rows
read are not all the rows; run on a copy as a role that bypasses it (the relations' owner, where they do not force
it, or a role with BYPASSRLS)
```

As `probe_alice`, `tickets` reads all 100 rows, 50 of them `blue`, which the policy would hide:
`row_security_active('tickets')` is false and `pg_has_role('probe_owner', 'USAGE')` is true. A run skips the table's
measurements:

```
- dead_table (inferred, not measured: row level security filters tickets for this role: the rows it can read are not all of its rows): probe
```

**Why.** [VERIFY: src/safety.ts:518-529] The same clause decides the extract's `rowSecurity` and `doctor`'s count.
[VERIFY: src/doctor.ts:124] [VERIFY: src/verify.ts:321-325]

**Impact.** Measurements are lost, never wrong: the affected claims are `unverifiable`. Tables owned by a group role that
application roles belong to are a common setup.

**Project context.** The notes name the three bypasses and say the comparison is to `current_user`; the fixture tests
the owner by name, not by membership. [VERIFY: NOTES.md:4189-4198]

**Fix (tested).** `src/safety.ts:525-529`:

```diff
-export const FILTERED_BY_ROW_SECURITY =
-  `(c.relrowsecurity
-     AND NOT (SELECT r.rolsuper OR r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user)
-     AND NOT (c.relowner = (SELECT r.oid FROM pg_roles r WHERE r.rolname = current_user)
-              AND NOT c.relforcerowsecurity))`;
+export const FILTERED_BY_ROW_SECURITY = `row_security_active(c.oid)`;
```

`row_security_active` is the server's own answer for the current role, covering the superuser, `BYPASSRLS`, the owner
and its members, and `FORCE ROW LEVEL SECURITY`; it reads only flags and memberships, so R4 holds. With it, `doctor`
prints no note for `probe_alice`, and the project's three-role `rls` tests pass.

---

<a id="p1"></a>
## P1 · The dead-table age scans the whole table (Medium)

**What.** The age of a dead-table suspicion is taken over the whole table, not the sample, as
`max(c) FILTER (WHERE c <= now())`. Postgres does not answer that aggregate from an index.

**Reproduce** (database `probe`):

```sql
CREATE TABLE events_big (id bigint PRIMARY KEY, happened_at timestamptz NOT NULL);
INSERT INTO events_big SELECT i, timestamptz '2020-01-01 00:00+00' + i * interval '1 minute' FROM generate_series(1, 2000000) i;
CREATE INDEX ON events_big (happened_at);
ANALYZE events_big;
```

**Observed** (`EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF)`, 2,000,000 rows, 84 MB):

```
-- the statement as dbtruth builds it
Finalize Aggregate (actual rows=1 loops=1)
  ->  Gather (actual rows=3 loops=1)
        ->  Partial Aggregate (actual rows=1 loops=3)
              ->  Parallel Seq Scan on events_big (actual rows=666667 loops=3)
Execution Time: 82.633 ms

-- the same number as (SELECT max(happened_at) FROM events_big WHERE happened_at <= now())
  ->  Limit (actual rows=1 loops=1)
        ->  Index Only Scan Backward using events_big_happened_at_idx on events_big (actual rows=1 loops=1)
              Index Cond: ((happened_at IS NOT NULL) AND (happened_at <= now()))
Execution Time: 0.604 ms
```

Both forms return the same timestamp. Three runs in this session gave 72 to 123 ms for the first form and 0.045 to
0.604 ms for the second; the block shows one of them. The plans were the same each time.

**Why.** [VERIFY: src/verify.ts:293-294] [VERIFY: src/verify.ts:310]

**Impact.** The cost grows with the table. On a table large enough to need more than the statement timeout (10 s by
default) the claim is `unverifiable`, so the measurement fails on exactly the large tables it is asked about, and spends
the run's budget doing so. [VERIFY: src/config.ts:65-68]

**Suggested fix (not tested).** One scalar subquery per time column, `greatest((SELECT max(c) FROM t WHERE c <= now()),
…)`, which an index on `c` answers at once. Without such an index each subquery is a scan of its own, so a table with
several unindexed time columns is cheaper in the current single-scan form; choosing per column, from `pg_index`, keeps
the better of both.

---

<a id="f6"></a>
## F6 · Two relations with one file name: one file silently dropped (Low)

**What.** Each relation is written to `context/tables/<name>.md`, with `/` and `\` replaced by `_`. Two relations whose
names map to one path share one entry, and the second replaces the first before the step that keeps names unique.

**Reproduce** (database `probe`):

```sql
CREATE TABLE "a/b" (id int PRIMARY KEY, x int);  INSERT INTO "a/b" VALUES (1, 1);
CREATE TABLE a_b (id int PRIMARY KEY, y int);    INSERT INTO a_b VALUES (1, 1);
CREATE SCHEMA sales;
CREATE TABLE sales.orders (id int PRIMARY KEY, total int);  -- 50 rows
CREATE TABLE public."sales.orders" (id int PRIMARY KEY, note text);  -- 7 rows
```

**Observed.** 19 relations in the snapshot, 17 table files: none for `a/b` or for `public."sales.orders"`. `sales.orders.md`
describes the `sales` table (~50 rows). Over MCP, `context("a/b")` returns the file headed `# a_b`. `--json` lists both
relations named `sales.orders`.

**Why.** [VERIFY: src/write.ts:28] [VERIFY: src/write.ts:57-60] The `~n` loop that follows separates only distinct
paths that differ by case. [VERIFY: src/write.ts:34-38] A table in `public` is shown without its schema, so
`public."sales.orders"` and `sales.orders` have one display name, and a claim naming it resolves to whichever comes
first. [VERIFY: src/schemas.ts:181-186]

**Project context.** Case collisions are handled by design, and reaching a `~2` file over MCP is listed as not done.
[VERIFY: NOTES.md:262-266] [VERIFY: NOTES.md:2112-2117]

**Suggested fix (not tested).** Build the rendered files as a list, not an object keyed by path, so the `~n` loop sees
every relation; and spell a `public` relation whose name contains a dot with its schema.

---

<a id="f7"></a>
## F7 · A rerun without a model drops what a model run wrote (documented)

**What.** A run removes every file it wrote before and does not write again. A run without a key (or with `--claims`)
writes no `README.md` or `ENTITIES.md`, and its snapshot holds only the claims it measured.

**Observed** on the fixture: with `README.md`, `ENTITIES.md` and a snapshot of 1 inferred join and 4 suspicions in
`context/`, a keyless run left `snapshot.json` and `tables/` only; the new snapshot holds 3 stated joins and no
suspicion, so `check` no longer guards the other five claims. stderr says `not written: context/README.md and
context/ENTITIES.md, …`; it does not say they were removed.

**Status.** Documented: "a previous run's are removed, as for any file a run does not write again".
[VERIFY: docs/setup.md:196] [VERIFY: docs/agents.md:152-153] [VERIFY: src/write.ts:227-262] A one-line note on stderr
naming the files removed, and how many claims the new snapshot no longer holds, would make the trade-off visible
where it happens.

---

<a id="observations"></a>
## Observations

| ID | Observation | Tag |
|---|---|---|
| O1 | Prompt A says that when values are sent, declared primary and foreign key columns are always shown; the code shows only declared keys that are not text. | [VERIFY: src/prompts/contextualize.md:18-19] [VERIFY: src/extract.ts:549] |
| O2 | The skill says a full run sends sample rows; since 0.5.0 that takes `--with-samples`. The error is on the safe side. | [VERIFY: skills/dbtruth/SKILL.md:71-72] [VERIFY: README.md:23-27] |
| O3 | The README says a column with many distinct values stays `"[hidden]"`; a declared key that is not text is shown whatever its count, by design. Seen: an `inet` primary key sent as `10.1.0.1`, `10.1.0.2`, … with `--with-samples`. | [VERIFY: README.md:23-27] [VERIFY: src/config.ts:70-72] [VERIFY: BUILD_PLAN.md:140-142] |
| O4 | Any 400 with an effort set is retried once without the effort, not only a refusal of the effort itself, and the run then reports the effort as dropped. | [VERIFY: src/model.ts:193-202] [VERIFY: src/cli.ts:153] |
| O5 | `DEFAULT_MODEL` is `claude-sonnet-5`, which still works; the current Sonnet, `claude-sonnet-5-5`, has the same price but recalibrated effort levels, so moving needs the project's eval and a look at `effortBands`. | [VERIFY: src/model.ts:20] [VERIFY: src/config.ts:133] |
| O6 | A read-only transaction stops writes in this session, not effects through another connection a function opens (for example `dblink_exec`), and reading a view runs what the view calls. dbtruth builds no such call itself; the README's advice of a read-only role is the remedy. Not reproduced. | [VERIFY: src/safety.ts:3-22] [VERIFY: README.md:37-39] |

---

<a id="strengths"></a>
## Strengths

- **Read-only by construction and by proof**: one statement per read-only transaction, always rolled back, after a
  write attempt that must fail at connect. [VERIFY: src/safety.ts:4-9] [VERIFY: src/safety.ts:359-384] The probes in
  ALGORITHM_01 (section 6) could not write, commit or leave a session setting behind.
- **Measurements over trust**: every claim, the model's or the schema's, becomes numbers, a verdict and a query.
  [VERIFY: src/verdict.ts:9-14] [VERIFY: src/contextualize.ts:11-16] [VERIFY: BUILD_PLAN.md:150]
- **Untrusted input handled as such**: model replies, `--claims` files, snapshots and MCP arguments are validated
  against a schema before use; the two files are checked for kind and size before a byte is read; and a name from any
  of them is only a key to look up in the catalog (section 9 of ALGORITHM_05). [VERIFY: src/model.ts:143-160]
  [VERIFY: src/snapshot.ts:114-131] [VERIFY: src/mcp.ts:42-43] [VERIFY: BUILD_PLAN.md:151-155]
- **Deterministic output**: the same database gives the same snapshot bytes (two runs, one sha256: ALGORITHM_05,
  section 3). [VERIFY: src/snapshot.ts:3-5]
- **A large, honest test suite**: 457 tests; the project's notes record each decision with what was deliberately not
  done, which is what made the "project context" lines above possible.

---

<a id="how-the-fixes-were-tested"></a>
## How the fixes were tested

A copy of the repository with the three one-line patches (F1, F2, F4) ran:

| Suite | Original | Patched |
|---|---|---|
| `npm test` (all 457 tests; as root, 4 tests that need an unreadable `.env` fail in both) | 449 pass, 4 fail, 4 skipped | the same |
| `rls`, `fanout`, `joins`, `composite`, `extract`, `verify`, `sent` test files | 104 of 104 | 104 of 104 |
| the reproductions above | F1, F2, F4 reproduce | none reproduces |

That the original passes the same tests means no existing test covers these three cases; each fix wants a test
of its own, which the "Why" lines above describe.

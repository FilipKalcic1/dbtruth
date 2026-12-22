import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import pg from "pg";
import {
  connect,
  type Db,
  findDotEnv,
  isIntegerType,
  PLAIN_TEXT_ACROSS_NETWORK,
  plainTextAcrossNetwork,
  readDotEnv,
  resolveDatabaseUrl,
  sampleSource,
  wholeTransactionInOneMessage,
} from "../src/safety.js";
import { config } from "../src/config.js";
import { extract, readCatalog } from "../src/extract.js";
import { copyOfFixture } from "./copies.js";
import { writeUnreadable } from "./unreadable.js";
import { countingProxy, outwardAddress } from "./wire.js";

export const FIXTURE_URL = process.env.DATABASE_URL ?? "postgres://dbtruth:dbtruth@localhost:54329/fixture";

/** A temporary directory, by its real path, holding the given files; a null content makes a directory. */
function tree(entries: Record<string, string | null>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "dbtruth-env-")));
  for (const [path, content] of Object.entries(entries)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    if (content === null) mkdirSync(join(root, path));
    else writeFileSync(join(root, path), content);
  }
  return root;
}

test("a large table is sampled at the share of pages that holds the sample size, and the LIMIT only caps a stale estimate", () => {
  const big = { schema: "public", name: "big", rowEstimate: 1_000_000 };
  const sampled = sampleSource(big, config);
  const percent = (config.sampleRows / big.rowEstimate) * 100;
  assert.match(sampled, new RegExp(`TABLESAMPLE SYSTEM \\(${percent}\\) REPEATABLE \\(${config.sampleSeed}\\)`), "the share of pages that holds about sampleRows rows");
  assert.match(sampled, new RegExp(`LIMIT ${config.sampleRows * config.sampleOversample}\\)$`), "pages come in file order, so a LIMIT at the sample size would keep only the oldest");
  assert.match(sampleSource({ ...big, rowEstimate: 1e12 }, config), /SYSTEM \(0\.000005\)/, "a tiny share is not rounded away to nothing");
  assert.match(sampleSource({ ...big, rowEstimate: 3_000_000 }, config), /SYSTEM \(1\.667\)/, "four significant digits, no floating-point noise in a query a human reruns");
  assert.equal(sampleSource({ ...big, rowEstimate: config.sampleRows }, config), `(SELECT * FROM "public"."big" LIMIT ${config.sampleRows})`, "a table no larger than the sample is read whole");
  assert.equal(sampleSource(big, config, false), `(SELECT * FROM "public"."big" LIMIT ${config.sampleRows})`, "the plain form on request");
});

test("isIntegerType is smallint, integer and bigint, by declared type", () => {
  for (const type of ["smallint", "integer", "bigint", " Integer "]) assert.equal(isIntegerType(type), true, type);
  for (const type of ["numeric", "integer[]", "real", "text", "oid"]) assert.equal(isIntegerType(type), false, type);
});

test("the session is proven read-only and only SELECT statements get through", async () => {
  const db = await connect(FIXTURE_URL, config);
  try {
    assert.equal(db.readOnlyProven, true);
    assert.equal(db.database, "fixture");

    const refused = await db.query("INSERT INTO customers (id) VALUES (999999)");
    assert.equal(refused.ok, false);
    assert.equal(!refused.ok && refused.reason, "refused");

    const alsoRefused = await db.query("  DELETE FROM customers");
    assert.equal(!alsoRefused.ok && alsoRefused.reason, "refused");

    const ok = await db.query("SELECT count(*) AS n FROM customers");
    assert.equal(ok.ok, true);
    assert.equal(ok.ok && Number(ok.rows[0]?.n), 250);

    // The preflight rolled back: its table must not exist.
    const leftover = await db.query("SELECT to_regclass('dbtruth_preflight_must_fail') AS t");
    assert.equal(leftover.ok && leftover.rows[0]?.t, null);
  } finally {
    await db.close();
  }
});

test("a role without CREATE privilege is still proven read-only, with no warning", async () => {
  // The Postgres 15+ default for non-owners: no CREATE on public, so the write attempt fails with 42501, not 25006.
  const warnings: string[] = [];
  const db = await connect(FIXTURE_URL.replace("dbtruth:dbtruth@", "reader:reader@"), { ...config, warn: (m) => warnings.push(m) });
  try {
    assert.equal(db.readOnlyProven, true, "the server states the transaction is read-only; that is the proof");
    assert.deepEqual(warnings, []);
    const ok = await db.query("SELECT count(*) AS n FROM customers");
    assert.equal(ok.ok && Number(ok.rows[0]?.n), 250);
  } finally {
    await db.close();
  }
});

test("a statement timeout is a skipped measurement, and the connection stays usable", async () => {
  const db = await connect(FIXTURE_URL, { ...config, statementTimeoutSeconds: 0.2 });
  try {
    const slow = await db.query("SELECT pg_sleep(2)");
    assert.equal(slow.ok, false);
    assert.equal(!slow.ok && slow.reason, "timeout");

    const next = await db.query("SELECT 1 AS one");
    assert.equal(next.ok && Number(next.rows[0]?.one), 1);
  } finally {
    await db.close();
  }
});

test("a SQL error is a skipped measurement, not a crash", async () => {
  const db = await connect(FIXTURE_URL, config);
  try {
    const bad = await db.query("SELECT no_such_column FROM customers");
    assert.equal(bad.ok, false);
    assert.equal(!bad.ok && bad.reason, "error");
    assert.equal(!bad.ok && bad.sqlState, "42703", "the SQLSTATE travels with the error so callers can tell a datatype problem from a missing column");
    const next = await db.query("SELECT 1 AS one");
    assert.equal(next.ok, true);
  } finally {
    await db.close();
  }
});

test("every statement runs in a read-only transaction of its own, with the configured timeout, and nothing is set on the session", async () => {
  const db = await connect(FIXTURE_URL, { ...config, statementTimeoutSeconds: 7 });
  try {
    const r = await db.query(
      `SELECT current_setting('default_transaction_read_only') AS session_default,
              current_setting('transaction_read_only') AS read_only,
              current_setting('statement_timeout') AS timeout`,
    );
    assert.equal(r.ok, true);
    const row = r.ok ? r.rows[0] : undefined;
    assert.equal(row?.session_default, "off", "a setting on the session outlives dbtruth on a server connection a pooler hands on");
    assert.equal(row?.read_only, "on", "the statement's own transaction is read-only");
    assert.equal(row?.timeout, "7s", "and has the configured statement timeout");
  } finally {
    await db.close();
  }
});

test("a statement that timed out or failed leaves no transaction open: the connection rests idle and the next statement runs", async () => {
  const db = await connect(FIXTURE_URL, { ...config, statementTimeoutSeconds: 0.2 });
  const watcher = new pg.Client({ connectionString: FIXTURE_URL });
  await watcher.connect();
  try {
    const own = await db.query("SELECT pg_backend_pid() AS pid");
    const pid = own.ok ? Number(own.rows[0]?.pid) : NaN;
    const stateOf = async () => (await watcher.query("SELECT state FROM pg_stat_activity WHERE pid = $1", [pid])).rows[0]?.state;
    // With bind parameters a statement's transaction is opened and ended in messages of their own, on every version.
    for (const [what, sql, params] of [
      ["a timeout", "SELECT pg_sleep(2)", []],
      ["a value that fails", "SELECT 1 / (SELECT count(*) - count(*) FROM customers)", []],
      ["a missing column", "SELECT no_such_column FROM customers", []],
      ["a timeout with a bind parameter", "SELECT pg_sleep($1)", [2]],
      ["a bound value that fails", "SELECT 1 / ($1::int - 1)", [1]],
    ] as const) {
      const failed = await db.query(sql, [...params]);
      assert.equal(failed.ok, false, what);
      assert.equal(await stateOf(), "idle", `after ${what}, not idle in a transaction left open`);
      const next = await db.query("SELECT 1 AS one");
      assert.equal(next.ok && Number(next.rows[0]?.one), 1, `the statement after ${what} runs`);
    }
    assert.equal(await stateOf(), "idle", "and after a statement that succeeded");
    const bound = await db.query("SELECT $1::int AS n", [7]);
    assert.equal(bound.ok && Number(bound.rows[0]?.n), 7);
    assert.equal(await stateOf(), "idle", "and after one with a bind parameter that succeeded");
  } finally {
    await watcher.end();
    await db.close();
  }
});

const PROBE = "SELECT current_setting('transaction_read_only') AS read_only, current_setting('statement_timeout') AS timeout";

test("statements started together each run in a read-only transaction of their own, and one that fails fails alone", async () => {
  const db = await connect(FIXTURE_URL, { ...config, statementTimeoutSeconds: 7 });
  try {
    const [failed, ...probes] = await Promise.all([
      db.query("SELECT 1 / (SELECT count(*) - count(*) FROM customers)"),
      db.query(PROBE),
      db.query(PROBE),
    ]);
    assert.equal(!failed!.ok && failed!.sqlState, "22012", "the failing statement fails with its own error");
    for (const probe of probes) {
      assert.equal(probe.ok, true, "a statement started beside a failing one is not failed by its aborted transaction");
      assert.deepEqual(probe.ok ? { ...probe.rows[0] } : undefined, { read_only: "on", timeout: "7s" });
    }
  } finally {
    await db.close();
  }
});

test("a statement started while another runs still runs read-only with its timeout", async () => {
  const db = await connect(FIXTURE_URL, { ...config, statementTimeoutSeconds: 7 });
  try {
    // As two MCP tool calls can: the second starts while the first's statement is on the server.
    const slow = db.query("SELECT pg_sleep(0.3)");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const probe = await db.query(PROBE);
    assert.equal((await slow).ok, true);
    assert.deepEqual(probe.ok ? { ...probe.rows[0] } : undefined, { read_only: "on", timeout: "7s" }, "not run after the first one's rollback, outside any transaction");
  } finally {
    await db.close();
  }
});

test("the whole transaction goes in one message from Postgres 13, which times each statement of a message on its own, and not before", () => {
  assert.equal(wholeTransactionInOneMessage(120022), false, "Postgres 12 runs a message's statements under the timer of its first");
  assert.equal(wholeTransactionInOneMessage(130000), true);
  assert.equal(wholeTransactionInOneMessage(180001), true);
});

test("a statement costs one round trip from Postgres 13 and three before; with bind parameters three; a failed one the rollback more; connecting four", async (t) => {
  const wire = await countingProxy(t, FIXTURE_URL);
  const db = await connect(wire.url, config);
  try {
    assert.equal(wire.roundTrips(), 4, "connecting: the transaction opened, the mode read, the write refused, the rollback");
    const cost = async (statement: () => Promise<unknown>) => {
      const before = wire.roundTrips();
      await statement();
      return wire.roundTrips() - before;
    };
    const version = await db.catalog("SELECT current_setting('server_version_num')::int AS num");
    const oneMessage = wholeTransactionInOneMessage(version.ok ? Number(version.rows[0]?.num) : NaN);
    assert.equal(await cost(() => db.query("SELECT count(*) AS n FROM customers")), oneMessage ? 1 : 3, "a statement: its transaction opened, run and rolled back");
    assert.equal(await cost(() => db.catalog("SELECT 1 AS one")), oneMessage ? 1 : 3, "a catalog read costs the same");
    assert.equal(await cost(() => db.query("SELECT $1::int AS n", [1])), 3, "bind parameters go by the extended protocol, one statement to a message");
    assert.equal(await cost(() => db.query("SELECT no_such_column FROM customers")), oneMessage ? 2 : 3, "the server skips what follows a failed statement, so its rollback is sent after");
    assert.equal(await cost(() => db.query("DELETE FROM customers")), 0, "a statement refused here is never sent");
    assert.equal(await cost(() => readCatalog(db)), oneMessage ? 3 : 9, "the catalog is three reads, none with bind parameters: every MCP tool call makes them");
  } finally {
    await db.close();
  }
});

test("dbtruth's timeout bounds a statement whatever timeout the session came with, longer or shorter", async () => {
  const withSessionTimeout = (ms: number) => {
    const url = new URL(FIXTURE_URL);
    url.searchParams.set("options", `-c statement_timeout=${ms}`);
    return url.toString();
  };
  const longer = await connect(withSessionTimeout(30_000), { ...config, statementTimeoutSeconds: 0.3 });
  try {
    const began = performance.now();
    const slow = await longer.query("SELECT pg_sleep(3)");
    assert.equal(!slow.ok && slow.reason, "timeout", "stopped at dbtruth's 0.3 s, not left to the session's 30 s");
    assert.ok(performance.now() - began < 2_000, "and stopped then, not when the sleep ended");
    const session = await longer.query("SELECT current_setting('statement_timeout') AS inside, (SELECT setting FROM pg_settings WHERE name = 'statement_timeout') AS same");
    assert.equal(session.ok && session.rows[0]?.inside, "300ms");
  } finally {
    await longer.close();
  }
  const shorter = await connect(withSessionTimeout(100), { ...config, statementTimeoutSeconds: 5 });
  try {
    const ran = await shorter.query("SELECT pg_sleep(0.5)");
    assert.equal(ran.ok, true, "run under dbtruth's 5 s, not cut at the session's 100 ms");
  } finally {
    await shorter.close();
  }
});

test("a text with a semicolon in it is never sent, so nothing in a statement can end the read-only transaction it runs in", async (t) => {
  // A copy: were the guard gone, the second text would create its table.
  const copy = await copyOfFixture(t);
  const wire = await countingProxy(t, copy.url);
  const db = await connect(wire.url, config);
  const watcher = new pg.Client({ connectionString: copy.url });
  await watcher.connect();
  try {
    const sent = wire.roundTrips();
    for (const text of [
      "SELECT 1 AS a; SELECT 2 AS b",
      "SELECT 1; COMMIT; CREATE TABLE smuggled (x int)",
      "WITH w AS (SELECT 1) SELECT * FROM w; CREATE TABLE smuggled (x int)",
      "SELECT 1;",
    ]) {
      const refused = await db.query(text);
      assert.equal(refused.ok, false, text);
      assert.equal(!refused.ok && refused.reason, "refused", text);
      assert.equal(!refused.ok && refused.message, "dbtruth sends one statement at a time, and this text holds a semicolon", text);
      const asCatalog = await db.catalog(text);
      assert.equal(!asCatalog.ok && asCatalog.reason, "refused", `as a catalog read: ${text}`);
    }
    assert.equal(wire.roundTrips(), sent, "refused here, before anything is sent");
    assert.equal((await watcher.query("SELECT to_regclass('smuggled') AS t")).rows[0]?.t, null, "and so nothing was written");

    const own = await db.query("SELECT pg_backend_pid() AS pid");
    const commented = await db.query("SELECT 1 AS one -- how many");
    assert.equal(commented.ok && Number(commented.rows[0]?.one), 1, "a statement that ends in a line comment runs");
    // Looked at before another statement, whose own rollback would end a transaction this one left open.
    const state = await watcher.query("SELECT state FROM pg_stat_activity WHERE pid = $1", [own.ok ? Number(own.rows[0]?.pid) : NaN]);
    assert.equal(state.rows[0]?.state, "idle", "and its comment did not comment out the rollback that follows it");
  } finally {
    await watcher.end();
    await db.close();
  }
});

test("a relation whose name holds a semicolon is described from the catalog and reported unmeasured, with the reason", async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql('CREATE TABLE "odd;name" (id int PRIMARY KEY, label text)');
  await copy.sql(`INSERT INTO "odd;name" SELECT g, 'x' FROM generate_series(1, 20) g`);
  const db = await connect(copy.url, config);
  try {
    const catalog = (await readCatalog(db)).filter((r) => r.name === "odd;name" || r.name === "customers");
    const { tables, skipped } = await extract(db, config, catalog, { samples: true, reveal: new Set() });
    assert.deepEqual(skipped, []);
    const odd = tables.find((x) => x.name === "odd;name");
    assert.deepEqual(odd?.columns.map((c) => c.name), ["id", "label"], "its schema comes from the catalog, by oid");
    assert.equal(odd?.unmeasured, "dbtruth sends one statement at a time, and this text holds a semicolon");
    assert.deepEqual(odd?.samples, []);
    assert.equal(tables.find((x) => x.name === "customers")?.unmeasured, undefined, "the others are measured as ever");
  } finally {
    await db.close();
  }
});

test("a statement that fails on a value in the data is told by its code alone, and one whose own text is wrong in the server's words", { timeout: 60_000 }, async (t) => {
  const copy = await copyOfFixture(t);
  // As a function a view calls may: it raises an error that quotes the value it was given.
  await copy.sql("CREATE FUNCTION shout(v text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'cannot take %', v; END $$");
  const db = await connect(copy.url, config);
  try {
    const failed = async (sql: string) => {
      const r = await db.query(sql);
      if (r.ok) return assert.fail(`${sql} ran`);
      return [r.reason, r.sqlState, r.message];
    };
    // Postgres's own words for the first two name an address: invalid input syntax for type integer: "person1@...".
    assert.deepEqual(await failed("SELECT email::int FROM customers"), ["error", "22P02", "a value could not be read (SQLSTATE 22P02)"]);
    assert.deepEqual(await failed("SELECT shout(email) FROM customers"), ["error", "P0001", "a value could not be read (SQLSTATE P0001)"]);
    assert.deepEqual(await failed("SELECT no_such_column FROM customers"), ["error", "42703", 'column "no_such_column" does not exist'], "a name, not a value");
  } finally {
    await db.close();
  }
});

/** Text that holds the canary and reads as the name of a role, a schema, a function or a relation: an address up to its first dot. */
const NAMES = "CREATE VIEW names AS SELECT id, split_part(email, '.', 1) AS n FROM customers";
/** Raises an error that quotes the value it is given, under the code it is given: any message can come with any code. */
const REFUSE = "CREATE FUNCTION refuse(v text, code text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'cannot take %', v USING ERRCODE = code; END $$";

/** The code of a statement that fails, and all that is told of it. */
async function toldOf(db: Db, sql: string, params: unknown[] = []): Promise<[string | undefined, string]> {
  const r = await db.query(sql, params);
  if (r.ok) return assert.fail(`${sql} ran`);
  return [r.sqlState, r.message];
}

test("A1 a statement a row fails is told by its code, whatever the code: a cast to a name, a function's own error, a statement a function builds", { timeout: 60_000 }, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql(NAMES);
  await copy.sql(REFUSE);
  await copy.sql("CREATE FUNCTION column_named(v text) RETURNS text LANGUAGE plpgsql AS $$ DECLARE found text; BEGIN EXECUTE 'SELECT ' || quote_ident(v) INTO found; RETURN found; END $$");
  const failing: [expression: string, code: string][] = [
    ["n::regclass", "42P01"],
    ["n::regrole", "42704"],
    ["n::regproc", "42883"],
    ["n::regnamespace", "3F000"],
    // Read by the server's own parser, whose syntax error since Postgres 14 has a position: in the row's text.
    ["('type ' || quote_ident(n))::regtype", "42601"],
    ["refuse(n, '23514')", "23514"],
    // The code of a refused privilege, and of a cancelled statement, whose own words are kept.
    ["refuse(n, '42501')", "42501"],
    ["refuse(n, '57014')", "57014"],
    ["column_named(n)", "42703"],
  ];
  const db = await connect(copy.url, config);
  // Outside dbtruth: the premise is what the server itself says.
  const server = new pg.Client({ connectionString: copy.url });
  await server.connect();
  try {
    for (const [expression, code] of failing) {
      const sql = `SELECT ${expression} FROM names`;
      await assert.rejects(server.query(sql), { code, message: /canary-pii/ }, `the server's own words for ${expression} quote the value`);
      assert.deepEqual(await toldOf(db, sql), [code, `the statement failed (SQLSTATE ${code})`], expression);
      assert.doesNotMatch(JSON.stringify(await db.query(sql)), /canary-pii/, `nothing else in the result of ${expression} does`);
    }
  } finally {
    await server.end();
    await db.close();
  }
});

test("A2 the server's words are passed on where they cannot quote a value: a name in dbtruth's own text, a refused privilege, a write in a read-only transaction, a timeout", { timeout: 60_000 }, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql("CREATE TABLE seen (at timestamptz)");
  await copy.sql("CREATE FUNCTION note() RETURNS int LANGUAGE plpgsql AS $$ BEGIN INSERT INTO seen VALUES (now()); RETURN 1; END $$");
  // test/fixtures/roles.sql: partial may read customers and orders only.
  const partial = new URL(copy.url);
  partial.username = "partial";
  partial.password = encodeURIComponent("canary-pii :/?#[]@%&=+'");
  const db = await connect(copy.url, { ...config, statementTimeoutSeconds: 1 });
  const restricted = await connect(partial.href, config);
  try {
    assert.deepEqual(await toldOf(db, "SELECT no_such_column FROM customers"), ["42703", 'column "no_such_column" does not exist']);
    assert.deepEqual(await toldOf(db, "SELECT no_such_column FROM customers WHERE id = $1", [1]), ["42703", 'column "no_such_column" does not exist'], "with a bind parameter too");
    assert.deepEqual(await toldOf(db, "SELECT 1 FROM no_such_table"), ["42P01", 'relation "no_such_table" does not exist'], "under the code of a cast to regclass");
    assert.deepEqual(await toldOf(db, "SELECT count(*) FROM customers WHERE id = email"), ["42883", "operator does not exist: integer = text"]);
    assert.deepEqual(await toldOf(restricted, "SELECT count(*) FROM vehicles"), ["42501", "permission denied for table vehicles"]);
    assert.deepEqual(await toldOf(db, "SELECT note()"), ["25006", "cannot execute INSERT in a read-only transaction"], "run by hand, in a session that may write, the statement would write");
    assert.deepEqual(await toldOf(db, "SELECT pg_sleep(30)"), ["57014", "canceling statement due to statement timeout"]);
  } finally {
    await db.close();
    await restricted.close();
  }
});

test("A3 a statement that fails with the code of a lost connection, on a session that goes on, fails alone: the next one runs, read-only and under its timeout", { timeout: 60_000 }, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql(NAMES);
  await copy.sql(REFUSE);
  // A foreign table whose server is down: nothing listens on port 1.
  await copy.sql("CREATE EXTENSION postgres_fdw");
  await copy.sql("CREATE SERVER away FOREIGN DATA WRAPPER postgres_fdw OPTIONS (host '127.0.0.1', port '1', dbname 'away')");
  await copy.sql("CREATE USER MAPPING FOR PUBLIC SERVER away OPTIONS (user 'away', password 'away')");
  await copy.sql("CREATE FOREIGN TABLE far (id int) SERVER away");
  const db = await connect(copy.url, { ...config, statementTimeoutSeconds: 7 });
  try {
    const failing: [sql: string, params: unknown[], code: string][] = [
      ["SELECT refuse(n, '08006') FROM names", [], "08006"],
      ["SELECT refuse(n, '57P01') FROM names", [], "57P01"],
      // With a bind parameter the statement goes in a transaction of round trips, not in one message with it.
      ["SELECT refuse(n, $1) FROM names", ["57P01"], "57P01"],
      ["SELECT count(*) FROM far", [], "08001"],
    ];
    for (const [sql, params, code] of failing) {
      assert.deepEqual(await toldOf(db, sql, params), [code, `the statement failed (SQLSTATE ${code})`], sql);
      assert.equal(db.lost(), undefined, `no connection was lost over ${sql}`);
      const next = await db.query(PROBE);
      assert.deepEqual(next.ok ? { ...next.rows[0] } : next, { read_only: "on", timeout: "7s" }, `the statement after ${sql} runs in a transaction of its own`);
    }
  } finally {
    await db.close();
  }
});

test("an exhausted budget skips instead of querying, but catalog reads still run", async () => {
  const db = await connect(FIXTURE_URL, { ...config, budgetSeconds: 0 });
  try {
    const r = await db.query("SELECT 1");
    assert.equal(!r.ok && r.reason, "budget");
    assert.equal(db.budget().exhausted, true);
    const c = await db.catalog("SELECT count(*) AS n FROM pg_class");
    assert.equal(c.ok, true);
    const refused = await db.catalog("DELETE FROM customers");
    assert.equal(!refused.ok && refused.reason, "refused", "catalog reads are still read-only");
  } finally {
    await db.close();
  }
});

test("resetBudget starts a new budget with nothing spent", async () => {
  const db = await connect(FIXTURE_URL, { ...config, budgetSeconds: 0.001 });
  try {
    await db.query("SELECT pg_sleep(0.01)");
    const spent = await db.query("SELECT 1");
    assert.equal(!spent.ok && spent.reason, "budget");
    db.resetBudget(5);
    assert.deepEqual(db.budget(), { budgetMs: 5000, spentMs: 0, remainingMs: 5000, exhausted: false });
    const ran = await db.query("SELECT 1 AS one");
    assert.equal(ran.ok && Number(ran.rows[0]?.one), 1);
  } finally {
    await db.close();
  }
});

test("a connection the server closes while idle is reported by the next statement, and does not end the process", async () => {
  const db = await connect(FIXTURE_URL, config);
  const other = await connect(FIXTURE_URL, config);
  try {
    const own = await db.query("SELECT pg_backend_pid() AS pid");
    assert.equal(db.lost(), undefined);
    await other.query("SELECT pg_terminate_backend($1)", [own.ok && own.rows[0]!.pid]);
    // Unheard, the error pg reports for it would have ended this process by now.
    for (let waited = 0; db.lost() === undefined; waited += 50) {
      assert.ok(waited < 5_000, "the loss is seen within 5 s");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(db.lost(), "terminating connection due to administrator command");
    await assert.rejects(db.query("SELECT 1"), { message: "database connection lost: terminating connection due to administrator command" });
  } finally {
    await db.close();
    await other.close();
  }
});

test("a connection the server closes while a statement runs fails it with the server's reason, with or without a bind parameter, and lost() keeps it", { timeout: 60_000 }, async () => {
  // Without a parameter the statement goes in one message with its transaction; with one, in a transaction of round trips.
  for (const [sql, params] of [["SELECT pg_sleep(30)", []], ["SELECT pg_sleep($1::float8)", [30]]] as const) {
    const db = await connect(FIXTURE_URL, config);
    const other = await connect(FIXTURE_URL, config);
    try {
      const own = await db.query("SELECT pg_backend_pid() AS pid");
      const pid = own.ok && own.rows[0]!.pid;
      // Awaited from the start: the rejection comes while the loop below still looks for the statement.
      const failed = assert.rejects(db.query(sql, [...params]), { message: "database connection lost: terminating connection due to administrator command" }, sql);
      for (let waited = 0; ; waited += 20) {
        const seen = await other.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = $1 AND state = 'active' AND query LIKE '%pg_sleep%'", [pid]);
        if (seen.ok && seen.rows[0]!.n === 1) break;
        assert.ok(waited < 5_000, `the statement ${sql} is seen running within 5 s`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await other.query("SELECT pg_terminate_backend($1)", [pid]);
      await failed;
      assert.equal(db.lost(), "terminating connection due to administrator command", sql);
    } finally {
      await db.close();
      await other.close();
    }
  }
});

test("a connection failure rejects with a message that does not contain the password", async () => {
  await assert.rejects(
    connect("postgres://nobody:secret-password@localhost:1/none", config),
    (e: unknown) => e instanceof Error && !e.message.includes("secret-password"),
  );
});

test("DATABASE_URL resolves from flag, then env; .env is read as key=value pairs", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "dbtruth-"));
  writeFileSync(join(dir, ".env"), '# comment\nOTHER=1\nexport DATABASE_URL="postgres://from-dotenv"\nANTHROPIC_API_KEY=sk-test\n');

  assert.equal(resolveDatabaseUrl("postgres://flag", { DATABASE_URL: "postgres://env" }), "postgres://flag");
  assert.equal(resolveDatabaseUrl(undefined, { DATABASE_URL: "postgres://env" }), "postgres://env");
  assert.equal(resolveDatabaseUrl(undefined, {}), undefined);
  assert.deepEqual(readDotEnv(dir), { OTHER: "1", DATABASE_URL: "postgres://from-dotenv", ANTHROPIC_API_KEY: "sk-test" });
  assert.deepEqual(readDotEnv(tmpdir()), {});
  assert.equal(resolveDatabaseUrl(undefined, { ...readDotEnv(dir), DATABASE_URL: "" }), undefined, "an empty environment value wins over .env, meaning unset");
});

test("white space around a database URL is no part of it, and a URL of nothing else is not set", () => {
  const url = "postgres://reader:pa%20ss@db.example.com:5432/shop";
  for (const pasted of [` ${url}`, `${url} `, `\t${url}\r\n`, `\u00a0${url}\u00a0`]) {
    assert.equal(resolveDatabaseUrl(pasted, {}), url, `--url ${JSON.stringify(pasted)}`);
    assert.equal(resolveDatabaseUrl(undefined, { DATABASE_URL: pasted }), url, `DATABASE_URL ${JSON.stringify(pasted)}`);
  }
  for (const blank of [" ", " \t\n"]) {
    assert.equal(resolveDatabaseUrl(blank, { DATABASE_URL: url }), url, "a blank --url leaves it to the environment, as an empty one does");
    assert.equal(resolveDatabaseUrl(undefined, { DATABASE_URL: blank }), undefined);
  }
  assert.equal(resolveDatabaseUrl(" postgres://reader@db.example.com/my shop ", {}), "postgres://reader@db.example.com/my shop", "white space inside is part of it");
  // Quotes keep the spaces between them, so a .env can hold them too.
  const quoted = findDotEnv(tree({ ".git": null, ".env": `DATABASE_URL=" ${url} "\n` })).values;
  assert.equal(quoted.DATABASE_URL, ` ${url} `);
  assert.equal(resolveDatabaseUrl(undefined, quoted), url);
});

test("from a nested package, the .env at the repository root is found", () => {
  const root = tree({ ".git": null, ".env": "DATABASE_URL=postgres://root\n", "packages/api": null });
  const api = join(root, "packages", "api");
  assert.deepEqual(findDotEnv(api), {
    path: join(root, ".env"),
    values: { DATABASE_URL: "postgres://root" },
    searched: [{ dir: api }, { dir: join(root, "packages") }, { dir: root }],
  });
});

test("the nearest .env wins over one further up, and the two are never merged", () => {
  const root = tree({
    ".git": null,
    ".env": "DATABASE_URL=postgres://root\nANTHROPIC_MODEL=from-root\n",
    "packages/api/.env": "DATABASE_URL=postgres://api\n",
    "packages/api/src": null,
  });
  const api = join(root, "packages", "api");
  // From below the package, so the file that wins is one the walk reaches, not one in the start directory.
  const src = join(api, "src");
  assert.deepEqual(findDotEnv(src), { path: join(api, ".env"), values: { DATABASE_URL: "postgres://api" }, searched: [{ dir: src }, { dir: api }] });
});

test("outside a repository only the start directory is searched, and a .env above it is ignored", () => {
  // The temporary directory is in no repository, so the walk reaches the filesystem root ("/", or the drive root on
  // Windows) to learn so, and ends there.
  const parent = tree({ ".env": "DATABASE_URL=postgres://parent\n", child: null });
  const child = join(parent, "child");
  assert.deepEqual(findDotEnv(child), { values: {}, searched: [{ dir: child }] });
});

test("a .git file, as in a worktree or a submodule, marks the repository root", () => {
  const outer = tree({ ".git": null, ".env": "DATABASE_URL=postgres://outer\n", "sub/.git": "gitdir: ../.git/modules/sub\n", "sub/packages/api": null });
  const sub = join(outer, "sub");
  const api = join(sub, "packages", "api");
  assert.deepEqual(findDotEnv(api), { values: {}, searched: [{ dir: api }, { dir: join(sub, "packages") }, { dir: sub }] }, "the outer repository's .env is not read");
});

test("a .env that exists but cannot be read is listed with its error, and the search goes on", () => {
  const root = tree({ ".git": null, ".env": "DATABASE_URL=postgres://root\n", "packages/api": null });
  const api = join(root, "packages", "api");
  writeUnreadable(join(api, ".env"), "DATABASE_URL=postgres://api\n");
  const found = findDotEnv(api);
  assert.equal(found.path, join(root, ".env"));
  assert.deepEqual(found.values, { DATABASE_URL: "postgres://root" });
  assert.deepEqual(found.searched.map((s) => s.dir), [api, join(root, "packages"), root]);
  assert.match(found.searched[0]!.error ?? "", /^(EACCES|EPERM): /, "the reason, as the system gives it");
  assert.deepEqual(found.searched.slice(1).map((s) => s.error), [undefined, undefined]);
});

test("a directory named .env, such as a Python virtualenv, is passed over without a word", () => {
  const root = tree({ ".git": null, ".env": "DATABASE_URL=postgres://root\n", "packages/api/.env/bin": null });
  const api = join(root, "packages", "api");
  assert.deepEqual(findDotEnv(api), { path: join(root, ".env"), values: { DATABASE_URL: "postgres://root" }, searched: [{ dir: api }, { dir: join(root, "packages") }, { dir: root }] });
});

test("a symlinked working directory is walked from its real path", () => {
  const root = tree({ ".git": null, ".env": "DATABASE_URL=postgres://root\n", "packages/api": null });
  const link = join(tree({}), "api");
  // A junction needs no administrator rights on Windows; other systems ignore the type and make a symlink.
  symlinkSync(join(root, "packages", "api"), link, "junction");
  assert.equal(findDotEnv(link).path, join(root, ".env"), "walked from the link itself, the search would stop at the link");
});

test("a .env with CRLF line endings, export prefixes and quotes is read, and an empty DATABASE_URL= means unset", () => {
  const root = tree({ ".git": null, ".env": "# settings\r\nexport DATABASE_URL=\"postgres://root\"\r\nANTHROPIC_MODEL='claude-x'\r\n" });
  assert.deepEqual(findDotEnv(root).values, { DATABASE_URL: "postgres://root", ANTHROPIC_MODEL: "claude-x" });
  writeFileSync(join(root, ".env"), "DATABASE_URL=\r\n");
  assert.equal(resolveDatabaseUrl(undefined, findDotEnv(root).values), undefined);
});

test("a connection is plain text across a network when it is not encrypted, the server is not on this machine, and disable was not asked for", () => {
  assert.equal(
    PLAIN_TEXT_ACROSS_NETWORK,
    "the connection is not encrypted, and the server is not on this machine: the password and the rows dbtruth reads cross the network as plain text. End the URL with ?sslmode=verify-full, or with ?sslmode=disable if a plain connection is meant",
  );
  const remote = (host: string, query = "") => `postgres://u:p@${host.includes(":") ? `[${host}]` : host}:5432/db${query}`;
  const warns: [string, boolean, string, string | undefined][] = [
    ["db.example.com", false, remote("db.example.com"), undefined],
    ["192.0.2.10", false, remote("192.0.2.10"), undefined],
    ["128.0.0.1", false, remote("128.0.0.1"), undefined],
    ["127.0.0.1.example.com", false, remote("127.0.0.1.example.com"), undefined],
    ["2001:db8::1", false, remote("2001:db8::1"), undefined],
    ["db.example.com", false, remote("db.example.com", "?application_name=sslmode%3Ddisable"), undefined],
    ["db.example.com", false, remote("db.example.com"), "prefer"],
  ];
  for (const [host, encrypted, url, pgsslmode] of warns) {
    assert.equal(plainTextAcrossNetwork(host, encrypted, url, pgsslmode), true, `${host} ${url} PGSSLMODE=${pgsslmode}`);
  }
  const silent: [string, boolean, string, string | undefined][] = [
    ["localhost", false, remote("localhost"), undefined],
    ["127.0.0.1", false, remote("127.0.0.1"), undefined],
    ["127.8.9.10", false, remote("127.8.9.10"), undefined],
    ["::1", false, remote("::1"), undefined],
    ["[::1]", false, remote("::1"), undefined],
    ["/var/run/postgresql", false, "postgres:///db?host=/var/run/postgresql", undefined],
    ["db.example.com", true, remote("db.example.com"), undefined],
    ["db.example.com", false, remote("db.example.com", "?sslmode=disable"), undefined],
    ["db.example.com", false, remote("db.example.com", "?connect_timeout=5&sslmode=disable"), undefined],
    ["db.example.com", false, remote("db.example.com"), "disable"],
  ];
  for (const [host, encrypted, url, pgsslmode] of silent) {
    assert.equal(plainTextAcrossNetwork(host, encrypted, url, pgsslmode), false, `${host} ${url} PGSSLMODE=${pgsslmode}`);
  }
});

test("a plain connection to a server that is not on this machine warns once, names no part of the URL, and disable silences it", { timeout: 60_000 }, async (t) => {
  const host = outwardAddress();
  const reader = FIXTURE_URL.replace("dbtruth:dbtruth@", "reader:reader@");
  const through = await countingProxy(t, reader, host);
  const port = new URL(through.url).port;
  const warningsOf = async (url: string): Promise<string[]> => {
    const warnings: string[] = [];
    const db = await connect(url, { ...config, warn: (message) => warnings.push(message) });
    try {
      const one = await db.query("SELECT 1 AS one");
      assert.equal(one.ok && Number(one.rows[0]?.one), 1, "the connection works: nothing is refused");
    } finally {
      await db.close();
    }
    return warnings;
  };
  const warned = await warningsOf(through.url);
  assert.deepEqual(warned, [PLAIN_TEXT_ACROSS_NETWORK]);
  for (const part of [host, port, "reader", new URL(reader).pathname.slice(1)]) {
    assert.ok(!warned[0]!.includes(part), `the warning names ${part}`);
  }
  const disabled = new URL(through.url);
  disabled.searchParams.set("sslmode", "disable");
  assert.deepEqual(await warningsOf(disabled.toString()), [], "sslmode=disable says a plain connection is meant");
  assert.deepEqual(await warningsOf(reader), [], "a server on this machine");
});


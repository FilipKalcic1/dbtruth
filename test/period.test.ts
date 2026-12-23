// Foreign keys with a PERIOD (Postgres 18): the last column is a range, and a row is held when the target's rows with
// the same other columns cover that range together, not when one of them equals it. Each test makes its tables in a copy
// of the fixture, and is skipped on a server that has no such key.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { fails, remeasure, reportLines } from "../src/check.js";
import { config } from "../src/config.js";
import { readCatalog } from "../src/extract.js";
import { tools } from "../src/mcp.js";
import { connect } from "../src/safety.js";
import { parseSnapshot, schemaOf } from "../src/snapshot.js";
import type { CheckReport, Extract, Snapshot, Verdict } from "../src/schemas.js";
import { copyOfFixture, ONE_SPELLING } from "./copies.js";
import { command } from "./local.js";

const FIXTURE_URL = process.env.DATABASE_URL ?? "postgres://dbtruth:dbtruth@localhost:54329/fixture";
const LIMIT = { timeout: 60_000 };
/** server_version_num of Postgres 18.0, the first with PERIOD. */
const PERIOD_SINCE = 180000;

/**
 * rooms: 10 rooms, each with two periods that adjoin, 1 January to 10 April 2024 and 10 April to 19 July.
 * bookings: 105 rows whose key the server enforces. 90 lie in one period of their room, 10 run across both, so that no
 * single row of rooms covers them, and 5 have no room.
 * drafts: 100 rows whose key was added NOT VALID, so that rows before it are unchecked. 80 are covered, 10 run past the
 * end of their room's last period, and 10 name a room there is not: 20 orphans.
 */
const TABLES = `
  CREATE EXTENSION btree_gist;
  CREATE TABLE rooms (id integer, valid daterange, PRIMARY KEY (id, valid WITHOUT OVERLAPS));
  INSERT INTO rooms SELECT g, daterange(date '2024-01-01' + p * 100, date '2024-01-01' + (p + 1) * 100) FROM generate_series(1, 10) g, generate_series(0, 1) p;
  CREATE TABLE bookings (id integer PRIMARY KEY, room integer, during daterange,
    FOREIGN KEY (room, PERIOD during) REFERENCES rooms (id, PERIOD valid));
  INSERT INTO bookings SELECT g, 1 + g % 10, daterange(date '2024-01-01' + g % 80, date '2024-01-01' + g % 80 + 10) FROM generate_series(1, 90) g;
  INSERT INTO bookings SELECT 90 + g, g, daterange(date '2024-01-01' + 95, date '2024-01-01' + 105) FROM generate_series(1, 10) g;
  INSERT INTO bookings SELECT 100 + g, NULL, daterange(date '2030-01-01', date '2030-02-01') FROM generate_series(1, 5) g;
  CREATE TABLE drafts (id integer PRIMARY KEY, room integer, during daterange);
  INSERT INTO drafts SELECT g, 1 + g % 10, daterange(date '2024-01-01' + g, date '2024-01-01' + g + 10) FROM generate_series(1, 80) g;
  INSERT INTO drafts SELECT 80 + g, g, daterange(date '2024-01-01' + 195, date '2024-01-01' + 205) FROM generate_series(1, 10) g;
  INSERT INTO drafts SELECT 90 + g, 100 + g, daterange(date '2024-01-01', date '2024-01-11') FROM generate_series(1, 10) g;
  ALTER TABLE drafts ADD CONSTRAINT drafts_room_fkey FOREIGN KEY (room, PERIOD during) REFERENCES rooms (id, PERIOD valid) NOT VALID`;

const BOOKINGS = "relationship:bookings.(room,during)->rooms.(id,valid)";
const DRAFTS = "relationship:drafts.(room,during)->rooms.(id,valid)";

/** A copy of the fixture on a server that has PERIOD, or undefined and the test skipped. */
async function copyWithPeriods(t: TestContext) {
  const db = await connect(FIXTURE_URL, config);
  try {
    const version = await db.query("SELECT current_setting('server_version_num')::int AS version");
    if (version.ok && Number(version.rows[0]?.version) < PERIOD_SINCE) {
      t.skip("PERIOD needs Postgres 18");
      return undefined;
    }
  } finally {
    await db.close();
  }
  const copy = await copyOfFixture(t);
  await copy.sql(ONE_SPELLING);
  return copy;
}

/** A run without a model, which measures the declared keys: its verdicts, its snapshot and a table's file. */
async function declared(url: string) {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-period-"));
  const run = await command(["--url", url], {}, cwd);
  assert.notEqual(run.status, 1, run.stderr);
  const text = readFileSync(join(cwd, "context", "snapshot.json"), "utf8");
  const snapshot = parseSnapshot(text, "context/snapshot.json");
  if (typeof snapshot === "string") assert.fail(snapshot);
  const verdict = (id: string): Verdict => snapshot.verdicts[id] ?? assert.fail(`no verdict ${id} among ${Object.keys(snapshot.verdicts).join(", ")}`);
  return { snapshot, verdict, file: (table: string) => readFileSync(join(cwd, "context", "tables", `${table}.md`), "utf8") };
}

const result = ({ status, skipped, measurement: { numbers: n } }: Verdict) => ({ status, skipped, total: n.total, hits: n.hits, orphans: n.orphans, nulls: n.nulls });

/** The report of check on a snapshot, against the database as it is now. */
async function checked(url: string, snapshot: Snapshot): Promise<CheckReport> {
  const db = await connect(url, config);
  try {
    return await remeasure(db, config, snapshot);
  } finally {
    await db.close();
  }
}

test("A1 a foreign key with a PERIOD that the server enforces is confirmed: a range two rows cover together is held", LIMIT, async (t) => {
  const copy = await copyWithPeriods(t);
  if (!copy) return;
  await copy.sql(TABLES);
  const run = await declared(copy.url);
  assert.deepEqual(result(run.verdict(BOOKINGS)), { status: "confirmed", skipped: undefined, total: 100, hits: 100, orphans: 0, nulls: 5 });
});

test("A2 a range the target covers in part, or for no such key, is an orphan of a PERIOD key", LIMIT, async (t) => {
  const copy = await copyWithPeriods(t);
  if (!copy) return;
  await copy.sql(TABLES);
  const run = await declared(copy.url);
  assert.deepEqual(result(run.verdict(DRAFTS)), { status: "broken", skipped: undefined, total: 100, hits: 80, orphans: 20, nulls: 0 });
});

test("A3 the join a PERIOD key makes is told as an overlap, with its fan-out, and its query reruns to its numbers", LIMIT, async (t) => {
  const copy = await copyWithPeriods(t);
  if (!copy) return;
  await copy.sql(TABLES);
  const run = await declared(copy.url);
  const { query, numbers } = run.verdict(BOOKINGS).measurement;
  // 90 bookings overlap one period and 10 overlap two: 110 rows of 100.
  assert.deepEqual([numbers.period, numbers.maxRowsPerKey, numbers.fanOut], [2, 2, 1.1]);
  assert.match(run.file("bookings"), /bookings\.\(room, during\) -> rooms\.\(id, valid\): confirmed, 100\.0% of 100 sampled rows match\..* A PERIOD key: .*`bookings\.during && rooms\.valid`, not `=`/);
  assert.match(run.file("drafts"), /\*\*BROKEN\*\* .*20 orphans.*keeps one covered in part.*`drafts\.during && rooms\.valid`/i);

  const db = await connect(copy.url, config);
  try {
    const [join, fan, ...rest] = query.split(";\n");
    assert.deepEqual(rest, []);
    const [held, multiplied] = [await db.query(join!), await db.query(fan!)];
    assert.ok(held.ok && multiplied.ok, query);
    assert.deepEqual([Number(held.rows[0]!.total), Number(held.rows[0]!.orphans)], [100, 0]);
    assert.equal(Number(multiplied.rows[0]!.output_rows), 110);
  } finally {
    await db.close();
  }
});

test("A4 measure_join and describe_table know a PERIOD key, whichever of its columns is named first", LIMIT, async (t) => {
  const copy = await copyWithPeriods(t);
  if (!copy) return;
  await copy.sql(TABLES);
  const handlers = tools(mkdtempSync(join(tmpdir(), "dbtruth-period-mcp-")), async () => ({ db: await connect(copy.url, config), cfg: config }));
  try {
    for (const [from_column, to_column] of [[["room", "during"], ["id", "valid"]], [["during", "room"], ["valid", "id"]]] as [string[], string[]][]) {
      const reply = await handlers.measureJoin({ from_table: "bookings", from_column, to_table: "rooms", to_column });
      assert.match(reply.content[0]!.text, /: confirmed, 100\.0% of 100 sampled rows match.*`bookings\.during && rooms\.valid`/, reply.content[0]!.text);
    }
    const table = JSON.parse((await handlers.describeTable({ table: "bookings" })).content[0]!.text) as { foreignKeys: unknown };
    assert.deepEqual(table.foreignKeys, [{ columns: ["room", "during"], refTable: "rooms", refColumns: ["id", "valid"], period: true }]);
  } finally {
    await handlers.close();
  }
});

test("A5 a plain key replaced by one with a PERIOD on the same columns is a regression of check once its ranges differ, as its context/ joins them on equality", LIMIT, async (t) => {
  const copy = await copyWithPeriods(t);
  if (!copy) return;
  // The target holds a key of either kind, so either can point at the same two columns.
  await copy.sql(`
    CREATE EXTENSION btree_gist;
    CREATE TABLE halls (id integer, valid daterange, PRIMARY KEY (id, valid), UNIQUE (id, valid WITHOUT OVERLAPS));
    INSERT INTO halls SELECT g, '[2024-01-01,2025-01-01)' FROM generate_series(1, 100) g;
    CREATE TABLE shows (hall integer, during daterange, CONSTRAINT plain FOREIGN KEY (hall, during) REFERENCES halls (id, valid));
    INSERT INTO shows SELECT g, '[2024-01-01,2025-01-01)' FROM generate_series(1, 100) g`);
  const shows = "relationship:shows.(hall,during)->halls.(id,valid)";
  const plain = await declared(copy.url);
  assert.equal(plain.verdict(shows).measurement.numbers.period, undefined);
  const unchanged = [`check ${copy.name}: ${plain.snapshot.claims.relationships.length} unchanged`];

  await copy.sql("ALTER TABLE shows DROP CONSTRAINT plain, ADD CONSTRAINT periods FOREIGN KEY (hall, PERIOD during) REFERENCES halls (id, PERIOD valid)");
  assert.deepEqual(reportLines(await checked(copy.url, plain.snapshot)), unchanged, "every range still equals its hall's");
  await copy.sql("UPDATE shows SET during = '[2024-03-01,2024-04-01)' WHERE hall > 10");
  const report = await checked(copy.url, plain.snapshot);
  assert.equal(reportLines(report)[0], `regression ${shows}: confirmed 100.0% -> rejected 10.0%`);
  assert.equal(fails(report, "regression"), true);

  // The next run joins them on the overlap, and check then measures what that run did.
  const periods = await declared(copy.url);
  assert.deepEqual([periods.verdict(shows).status, periods.verdict(shows).measurement.numbers.period], ["confirmed", 2]);
  assert.deepEqual(reportLines(await checked(copy.url, periods.snapshot)), unchanged);

  // The other way round nothing it says is lost: a range that equals its hall's is covered by it.
  await copy.sql(`
    UPDATE shows SET during = '[2024-01-01,2025-01-01)';
    ALTER TABLE shows DROP CONSTRAINT periods, ADD CONSTRAINT plain FOREIGN KEY (hall, during) REFERENCES halls (id, valid)`);
  assert.deepEqual(reportLines(await checked(copy.url, periods.snapshot)), unchanged);
});

test("A6 the join a PERIOD key makes of a table to itself names its two rows apart, and finds each row's match and no other", LIMIT, async (t) => {
  const copy = await copyWithPeriods(t);
  if (!copy) return;
  // 10 managers with 10 periods each, and 90 people, each inside one period of a manager.
  await copy.sql(`
    CREATE EXTENSION btree_gist;
    CREATE TABLE staff (id integer, valid_at daterange, manager_id integer, PRIMARY KEY (id, valid_at WITHOUT OVERLAPS),
      FOREIGN KEY (manager_id, PERIOD valid_at) REFERENCES staff (id, PERIOD valid_at));
    INSERT INTO staff SELECT m, daterange(date '2024-01-01' + p * 30, date '2024-01-01' + (p + 1) * 30) FROM generate_series(1, 10) m, generate_series(0, 9) p;
    INSERT INTO staff SELECT 100 + g, daterange(date '2024-01-01' + g % 10 * 30, date '2024-01-11' + g % 10 * 30), 1 + g % 10 FROM generate_series(1, 90) g`);
  const run = await declared(copy.url);
  const file = run.file("staff");
  const [, from, to, overlap] = /join staff to itself, as `(\w+)` and `(\w+)`, on the other columns and `([^`]+)`, not `=`/.exec(file) ?? assert.fail(file);
  const statement = `SELECT count(*) AS rows FROM staff ${from} JOIN staff ${to} ON ${from}.manager_id = ${to}.id AND ${overlap}`;
  const db = await connect(copy.url, config);
  try {
    const joined = await db.query(statement);
    assert.ok(joined.ok, statement);
    assert.equal(Number(joined.rows[0]!.rows), 90, statement);
  } finally {
    await db.close();
  }
});

test("A7 a PERIOD key whose sides differ in type is looked up in the target's index by all its columns, and no value is rounded to the target's precision", LIMIT, async (t) => {
  const copy = await copyWithPeriods(t);
  if (!copy) return;
  // The target's type, the type that points at it, and the value of row g.
  const pairs = [
    ["integer", "smallint", "g"],
    ["bigint", "integer", "g"],
    ["big", "integer", "g"],
    ["bigint", "small", "g"],
    ["double precision", "real", "g"],
    ["timestamp", "date", "date '2024-01-01' + g"],
    ["timestamptz", "timestamp", "timestamp '2024-01-01' + g * interval '1 hour'"],
    ["text", "varchar(10)", "'n' || g"],
  ] as const;
  await copy.sql(`
    CREATE EXTENSION btree_gist;
    CREATE DOMAIN big AS bigint;
    CREATE DOMAIN small AS integer;
    ${pairs
      .map(
        ([to, from, value], i) => `
    CREATE TABLE to_${i} (id ${to}, valid daterange, PRIMARY KEY (id, valid WITHOUT OVERLAPS));
    INSERT INTO to_${i} SELECT ${value}, '[2024-01-01,2025-01-01)' FROM generate_series(1, 20) g;
    CREATE TABLE from_${i} (id ${from}, during daterange, FOREIGN KEY (id, PERIOD during) REFERENCES to_${i} (id, PERIOD valid));
    INSERT INTO from_${i} SELECT ${value}, '[2024-02-01,2024-02-05)' FROM generate_series(1, 20) g;`,
      )
      .join("")}
    CREATE TABLE rates (id numeric(6, 2), valid daterange, PRIMARY KEY (id, valid WITHOUT OVERLAPS));
    INSERT INTO rates VALUES (1.00, '[2024-01-01,2025-01-01)'), (1.01, '[2024-01-01,2025-01-01)');
    CREATE TABLE uses (id numeric, during daterange);
    INSERT INTO uses VALUES (1, '[2024-02-01,2024-02-05)'), (1.01, '[2024-02-01,2024-02-05)'), (1.005, '[2024-02-01,2024-02-05)'), (1.014, '[2024-02-01,2024-02-05)');
    ALTER TABLE uses ADD FOREIGN KEY (id, PERIOD during) REFERENCES rates (id, PERIOD valid) NOT VALID`);
  const run = await declared(copy.url);
  // A client of the test's own, as dbtruth's connection takes no EXPLAIN. Without sequential scans, a table this small is
  // read through its index too, and the plan shows by which columns.
  const client = new pg.Client({ connectionString: copy.url });
  await client.connect();
  try {
    await client.query("SET enable_seqscan = off");
    for (const [i, [to, from]] of pairs.entries()) {
      const verdict = run.verdict(`relationship:from_${i}.(id,during)->to_${i}.(id,valid)`);
      const pair = `${from} to ${to}`;
      assert.deepEqual(result(verdict), { status: "confirmed", skipped: undefined, total: 20, hits: 20, orphans: 0, nulls: 0 }, pair);
      const statements = verdict.measurement.query.split(";\n");
      assert.equal(statements.length, 2, "the join and its fan-out");
      for (const statement of statements) {
        const { rows } = await client.query<{ "QUERY PLAN": string }>(`EXPLAIN (COSTS off) ${statement}`);
        const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
        assert.match(plan, /Index Cond: \(\(id = .*\) AND \(valid && .*\)\)/, `${pair}\n${statement}\n${plan}`);
      }
    }
  } finally {
    await client.end();
  }
  assert.deepEqual(result(run.verdict("relationship:uses.(id,during)->rates.(id,valid)")), { status: "broken", skipped: undefined, total: 4, hits: 2, orphans: 2, nulls: 0 }, "1.005 and 1.014 are no rate");
});

test("a PERIOD key over a multirange, over a domain, to a unique key with nulls and declared by a partition alone is measured the same way", LIMIT, async (t) => {
  const copy = await copyWithPeriods(t);
  if (!copy) return;
  await copy.sql(`
    CREATE EXTENSION btree_gist;
    CREATE DOMAIN stay AS daterange;
    CREATE TABLE many (id integer, valid datemultirange, PRIMARY KEY (id, valid WITHOUT OVERLAPS));
    INSERT INTO many VALUES (1, '{[2024-01-01,2024-02-01),[2024-03-01,2024-04-01)}'), (1, '{[2024-02-01,2024-03-01)}');
    CREATE TABLE many_ref (id integer, during datemultirange, FOREIGN KEY (id, PERIOD during) REFERENCES many (id, PERIOD valid));
    INSERT INTO many_ref SELECT 1, datemultirange(daterange(date '2024-01-01' + g, date '2024-02-15')) FROM generate_series(1, 20) g;
    CREATE TABLE stays (id integer, valid stay, PRIMARY KEY (id, valid WITHOUT OVERLAPS));
    INSERT INTO stays VALUES (1, '[2024-01-01,2024-02-01)'), (1, '[2024-02-01,2024-03-01)');
    CREATE TABLE stays_ref (id integer, during stay, FOREIGN KEY (id, PERIOD during) REFERENCES stays (id, PERIOD valid));
    INSERT INTO stays_ref SELECT 1, daterange(date '2024-01-01' + g, date '2024-02-15') FROM generate_series(1, 20) g;
    CREATE TABLE loose (id integer, valid daterange, UNIQUE (id, valid WITHOUT OVERLAPS));
    INSERT INTO loose VALUES (1, '[2024-01-01,2024-02-01)'), (1, '[2024-02-01,2024-03-01)'), (1, NULL), (NULL, '[2024-01-01,2024-02-01)');
    CREATE TABLE loose_ref (id integer, during daterange, FOREIGN KEY (id, PERIOD during) REFERENCES loose (id, PERIOD valid));
    INSERT INTO loose_ref SELECT 1, daterange(date '2024-01-01' + g, date '2024-02-15') FROM generate_series(1, 20) g;
    CREATE TABLE parts_ref (id integer, during daterange) PARTITION BY LIST (id);
    CREATE TABLE parts_ref_1 PARTITION OF parts_ref FOR VALUES IN (1);
    ALTER TABLE parts_ref_1 ADD FOREIGN KEY (id, PERIOD during) REFERENCES loose (id, PERIOD valid);
    INSERT INTO parts_ref SELECT 1, daterange(date '2024-01-01' + g, date '2024-02-15') FROM generate_series(1, 20) g`);
  const run = await declared(copy.url);
  for (const [from, to] of [["many_ref", "many"], ["stays_ref", "stays"], ["loose_ref", "loose"], ["parts_ref", "loose"]]) {
    const id = `relationship:${from}.(id,during)->${to}.(id,valid)`;
    assert.deepEqual(result(run.verdict(id)), { status: "confirmed", skipped: undefined, total: 20, hits: 20, orphans: 0, nulls: 0 }, id);
  }
});

test("the mark on a PERIOD key is sent to the model and moves no fingerprint, and check leaves a key 0.6.0 rejected as it was", LIMIT, async (t) => {
  const copy = await copyWithPeriods(t);
  if (!copy) return;
  await copy.sql(TABLES);
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-period-sent-"));
  const dry = await command(["--url", copy.url, "--dry-run", "request.json"], {}, cwd);
  assert.equal(dry.status, 0, dry.stderr);
  const { messages } = JSON.parse(readFileSync(join(cwd, "request.json"), "utf8")) as { messages: { content: string }[] };
  const sent = JSON.parse(messages[0]!.content) as Extract;
  assert.deepEqual(sent.tables.find((s) => s.name === "bookings")?.foreignKeys, [{ columns: ["room", "during"], refTable: "rooms", refColumns: ["id", "valid"], period: true }]);

  const { snapshot } = await declared(copy.url);
  const db = await connect(copy.url, config);
  try {
    const catalog = await readCatalog(db);
    const unmarked = catalog.map((r) => ({ ...r, foreignKeys: r.foreignKeys.map(({ columns, refTable, refColumns }) => ({ columns, refTable, refColumns })) }));
    assert.equal(schemaOf(catalog).fingerprint, schemaOf(unmarked).fingerprint, "a snapshot from before the mark still has this schema's fingerprint");
  } finally {
    await db.close();
  }
  // As 0.6.0 wrote them: no range equals its room's, and nothing says which column is one.
  const equated = (nulls: number): Verdict => ({ status: "rejected", measurement: { query: "", numbers: { total: 100, hits: 0, orphans: 100, hit: 0, nulls, exact: 1 } } });
  const report = await checked(copy.url, { ...snapshot, verdicts: { ...snapshot.verdicts, [BOOKINGS]: equated(5), [DRAFTS]: equated(0) } });
  assert.deepEqual(reportLines(report), [`check ${copy.name}: ${snapshot.claims.relationships.length} unchanged`], "no note, and nothing that fails a build, under --fail-on change too");
  assert.deepEqual(report.claims.find((c) => c.id === BOOKINGS)?.after.measurement.numbers, equated(5).measurement.numbers);

  // One that run could not measure says nothing of how, so the key's own rule holds.
  const unmeasured: Verdict = { status: "unverifiable", skipped: "time budget exhausted", measurement: { query: "", numbers: {} } };
  const again = await checked(copy.url, { ...snapshot, verdicts: { ...snapshot.verdicts, [BOOKINGS]: unmeasured } });
  assert.equal(reportLines(again)[0], `not measured ${BOOKINGS}: unverifiable -> confirmed 100.0%, fans out 1.1x`);
});

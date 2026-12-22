// Foreign keys with a PERIOD (Postgres 18): the last column is a range, and a row is held when the target's rows with
// the same other columns cover that range together, not when one of them equals it. Each test makes its tables in a copy
// of the fixture, and is skipped on a server that has no such key.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remeasure } from "../src/check.js";
import { config } from "../src/config.js";
import { readCatalog } from "../src/extract.js";
import { tools } from "../src/mcp.js";
import { connect } from "../src/safety.js";
import { parseSnapshot, schemaOf } from "../src/snapshot.js";
import type { Extract, Verdict } from "../src/schemas.js";
import { copyOfFixture } from "./copies.js";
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
  return copyOfFixture(t);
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

test("the mark on a PERIOD key is sent to the model and moves no fingerprint, and check calls a key 0.6.0 rejected changed, not a regression", LIMIT, async (t) => {
  const copy = await copyWithPeriods(t);
  if (!copy) return;
  await copy.sql(TABLES);
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-period-sent-"));
  const dry = await command(["--url", copy.url, "--dry-run", "request.json"], {}, cwd);
  assert.equal(dry.status, 0, dry.stderr);
  const { messages } = JSON.parse(readFileSync(join(cwd, "request.json"), "utf8")) as { messages: { content: string }[] };
  const sent = JSON.parse(messages[0]!.content) as Extract;
  assert.deepEqual(sent.tables.find((s) => s.name === "bookings")?.foreignKeys, [{ columns: ["room", "during"], refTable: "rooms", refColumns: ["id", "valid"], period: true }]);

  const { snapshot, verdict } = await declared(copy.url);
  const before = { ...snapshot, verdicts: { ...snapshot.verdicts, [BOOKINGS]: { ...verdict(BOOKINGS), status: "rejected" as const } } };
  const db = await connect(copy.url, config);
  try {
    const catalog = await readCatalog(db);
    const unmarked = catalog.map((r) => ({ ...r, foreignKeys: r.foreignKeys.map(({ columns, refTable, refColumns }) => ({ columns, refTable, refColumns })) }));
    assert.equal(schemaOf(catalog).fingerprint, schemaOf(unmarked).fingerprint, "a snapshot from before the mark still has this schema's fingerprint");
    const report = await remeasure(db, config, before);
    assert.equal(report.schemaChanged, false);
    assert.equal(report.claims.find((c) => c.id === BOOKINGS)?.class, "changed");
  } finally {
    await db.close();
  }
});

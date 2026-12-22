// How the age of a table suspected dead is read, on a copy of the fixture with tables of more than sampleRows rows. An
// index that leads with a date or timestamp column gives the column's newest value in one lookup. A column without one is
// read from a sample first, and whole only when nothing recent is in the sample. The verdict is the one every row gives.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { config } from "../src/config.js";
import { extract, leafIndex, readCatalog } from "../src/extract.js";
import { connect } from "../src/safety.js";
import type { Table, Verdict } from "../src/schemas.js";
import { decide } from "../src/verdict.js";
import { deadTableQuery, verify } from "../src/verify.js";
import { copyOfFixture } from "./copies.js";

const LIMIT = { timeout: 120_000 };
const ROWS = config.sampleRows + 10_000;
/** Half a day off a whole one, so that no age is rounded across a day while the test runs. */
const daysAgo = (days: number) => `now() - interval '${days} days 12 hours'`;

type Node = { "Node Type": string; "Relation Name"?: string; Plans?: Node[] };
type Dead = { verdict: Verdict; table: Table; scans: string[]; scanForm: Record<string, unknown> };

/** Every relation a plan reads whole. */
function scansOf(node: Node): string[] {
  const own = node["Node Type"] === "Seq Scan" ? [node["Relation Name"]!] : [];
  return [...own, ...(node.Plans ?? []).flatMap(scansOf)];
}

/**
 * The suspicion that each table is dead, measured and decided as a run does; what the plan of the kept query reads whole;
 * and the row the statement gives that knows of no index, which reads every row.
 */
async function suspect(url: string, names: string[], cfg = config, earlier: Record<string, Verdict> = {}): Promise<Record<string, Dead>> {
  const db = await connect(url, cfg);
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    const catalog = await readCatalog(db);
    const e = await extract(db, cfg, catalog.filter((r) => names.includes(r.name)), { samples: false, reveal: new Set() });
    const suspicions = names.map((name) => ({ kind: "dead_table" as const, tables: [name], detail: "old" }));
    const measured = await verify(db, cfg, e, { entities: [], tables: [], questions: [], relationships: [], suspicions }, async () => [], leafIndex(catalog), earlier);
    const out: Record<string, Dead> = {};
    for (const [i, name] of names.entries()) {
      const table = e.tables.find((t) => t.name === name)!;
      assert.ok(table.rowEstimate > cfg.sampleRows, `${name} is large: ${table.rowEstimate}`);
      const m = measured[i]!;
      const plan = await admin.query(`EXPLAIN (FORMAT JSON) ${m.query}`);
      const whole = await admin.query(deadTableQuery(table, cfg).query);
      out[name] = { verdict: decide(m, cfg), table, scans: scansOf(plan.rows[0]["QUERY PLAN"][0].Plan), scanForm: whole.rows[0] };
    }
    return out;
  } finally {
    await admin.end();
    await db.close();
  }
}

/** A copy of the fixture with these statements run in it. */
async function database(t: TestContext, ...statements: string[]): Promise<string> {
  const copy = await copyOfFixture(t);
  for (const s of statements) await copy.sql(s);
  return copy.url;
}

test("A1 the age of a large table comes from the indexes that lead with its date and timestamp columns, and no row is scanned", LIMIT, async (t) => {
  const url = await database(
    t,
    `CREATE TABLE live AS SELECT i AS id, ${daysAgo(0)} - i * interval '1 minute' AS created_at, (${daysAgo(300)})::date AS billed_on FROM generate_series(0, ${ROWS}) i`,
    `CREATE TABLE old AS SELECT i AS id, ${daysAgo(200)} - i * interval '1 minute' AS created_at, (${daysAgo(300)})::date AS billed_on FROM generate_series(0, ${ROWS}) i`,
    "CREATE INDEX ON live (created_at)",
    "CREATE INDEX ON live (billed_on DESC, id)",
    "CREATE INDEX ON old (created_at DESC NULLS LAST)",
    "CREATE INDEX ON old (billed_on)",
    "ANALYZE",
  );
  const { live, old } = await suspect(url, ["live", "old"]);
  assert.deepEqual(live!.scans, [], live!.verdict.measurement.query);
  assert.deepEqual(old!.scans, [], old!.verdict.measurement.query);
  assert.equal(live!.verdict.status, "rejected");
  assert.equal(live!.verdict.measurement.numbers.ageDays, 1);
  assert.equal(old!.verdict.status, "confirmed");
  assert.equal(old!.verdict.measurement.numbers.ageDays, 201);
});

test("A2 the age read from indexes is the one a scan of every row gives: nulls, dates to come, infinity, a partitioned table, a materialized view", LIMIT, async (t) => {
  const mixed = `SELECT i AS id,
      CASE WHEN i % 3 = 0 THEN NULL WHEN i % 3 = 1 THEN now() + i * interval '1 day' ELSE ${daysAgo(150)} - i * interval '1 minute' END AS expires_at,
      CASE WHEN i % 2 = 0 THEN 'infinity'::timestamp WHEN i = 1 THEN '-infinity' ELSE (${daysAgo(120)})::timestamp - i * interval '1 minute' END AS ends_at,
      NULL::date AS closed_on
    FROM generate_series(0, ${ROWS}) i`;
  const index = (name: string) => ["expires_at", "ends_at", "closed_on"].map((c) => `CREATE INDEX ON ${name} (${c})`);
  const url = await database(
    t,
    `CREATE TABLE mixed AS ${mixed}`,
    ...index("mixed"),
    "CREATE MATERIALIZED VIEW mixed_view AS SELECT * FROM mixed",
    ...index("mixed_view"),
    "CREATE TABLE parted (id int, expires_at timestamptz, ends_at timestamp, closed_on date) PARTITION BY RANGE (id)",
    `CREATE TABLE parted_1 PARTITION OF parted FOR VALUES FROM (0) TO (${ROWS / 2})`,
    `CREATE TABLE parted_2 PARTITION OF parted FOR VALUES FROM (${ROWS / 2}) TO (${ROWS + 1})`,
    "INSERT INTO parted SELECT * FROM mixed",
    ...index("parted"),
    "CREATE TABLE undated AS SELECT id, closed_on FROM mixed",
    "CREATE INDEX ON undated (closed_on)",
    "ANALYZE",
  );
  const all = await suspect(url, ["mixed", "mixed_view", "parted", "undated"]);
  for (const [name, dead] of Object.entries(all)) {
    const { numbers, query } = dead.verdict.measurement;
    assert.deepEqual(dead.scans, [], `${name}: ${query}`);
    const age = dead.scanForm.age_days;
    assert.deepEqual(numbers, { exact: 0, count: dead.scanForm.count, ...(age === null ? {} : { ageDays: Number(age) }) }, name);
    assert.equal(numbers.ageDays, name === "undated" ? undefined : 121, name);
  }
});

test("A3 with nothing recent in a sample, the columns no index can answer for are read whole, in one scan, and only that calls a table dead", LIMIT, async (t) => {
  const url = await database(
    t,
    `CREATE TABLE logins AS SELECT i AS id, ${daysAgo(200)} AS indexed_at, ${daysAgo(200)} AS partial_at, ${daysAgo(200)} AS second_at, ${daysAgo(200)} AS hashed_at,
       ${daysAgo(200)} AS brin_at, ${daysAgo(200)} AS broken_at, (${daysAgo(200)})::timestamp AS expression_at, ${daysAgo(180)} AS plain_at FROM generate_series(0, ${ROWS}) i`,
    "CREATE INDEX ON logins (indexed_at)",
    "CREATE INDEX ON logins (partial_at) WHERE id > 10",
    "CREATE INDEX ON logins (id, second_at)",
    "CREATE INDEX ON logins USING hash (hashed_at)",
    "CREATE INDEX ON logins USING brin (brin_at)",
    "CREATE INDEX broken ON logins (broken_at)",
    // As a CREATE INDEX CONCURRENTLY that failed leaves one.
    "UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'broken'::regclass",
    "CREATE INDEX ON logins (date_trunc('day', expression_at))",
    "ANALYZE logins",
  );
  const { logins } = await suspect(url, ["logins"]);
  const { query, numbers } = logins!.verdict.measurement;
  assert.deepEqual(logins!.scans, ["logins"], `one scan for all of them: ${query}`);
  const lookups = [...query.matchAll(/\(SELECT max\("(\w+)"\)/g)].map((m) => m[1]);
  assert.deepEqual(lookups, ["indexed_at"], query);
  assert.equal(logins!.verdict.status, "confirmed");
  assert.equal(numbers.ageDays, 181, "the newest is in a column that has no index");
});

test("A4 a recent value in a sample keeps a large table alive without a scan of it, and one the sample missed is found by the scan", LIMIT, async (t) => {
  const rows = (newest: string) => `SELECT i AS id, ${newest} AS seen_at, ${daysAgo(200)} AS made_at FROM generate_series(0, ${ROWS}) i`;
  const url = await database(
    t,
    `CREATE TABLE busy AS ${rows(`${daysAgo(0)} - i * interval '1 minute'`)}`,
    `CREATE TABLE once AS ${rows(`CASE WHEN i = ${ROWS / 2} THEN ${daysAgo(3)} ELSE ${daysAgo(200)} END`)}`,
    "CREATE INDEX ON busy (made_at)",
    "CREATE TABLE parts (id int, seen_at timestamptz, made_at timestamptz) PARTITION BY RANGE (id)",
    `CREATE TABLE parts_1 PARTITION OF parts FOR VALUES FROM (0) TO (${ROWS / 2})`,
    `CREATE TABLE parts_2 PARTITION OF parts FOR VALUES FROM (${ROWS / 2}) TO (${ROWS + 1})`,
    "INSERT INTO parts SELECT * FROM busy",
    "ANALYZE",
  );
  const all = await suspect(url, ["busy", "parts"], { ...config, sampleRows: 10_000 });
  for (const name of ["busy", "parts"]) {
    const { verdict, scans, scanForm } = all[name]!;
    const { ageDays, ageDaysAtMost } = verdict.measurement.numbers;
    assert.equal(verdict.status, "rejected", name);
    assert.deepEqual(scans, [], `${name}: ${verdict.measurement.query}`);
    assert.equal(ageDays, undefined, `${name}: the newest value was not looked for`);
    assert.ok(ageDaysAtMost! >= Number(scanForm.age_days) && ageDaysAtMost! <= config.staleAfterDays, `${name}: ${ageDaysAtMost}, and the newest is ${scanForm.age_days}`);
  }
  // A small sample, so that the one recent row is not in it; the seed is fixed, so neither is it on a rerun.
  const once = (await suspect(url, ["once"], { ...config, sampleRows: 1_000 })).once!;
  assert.equal(once.verdict.status, "rejected", "alive by one row");
  assert.equal(once.verdict.measurement.numbers.ageDays, 4);
  assert.deepEqual(once.scans, ["once"], once.verdict.measurement.query);
});

test("a large table is dated by an indexed column typed as a domain, and check dates it so again where its snapshot kept the age as a bound", LIMIT, async (t) => {
  const url = await database(
    t,
    "CREATE DOMAIN moment AS timestamptz",
    `CREATE TABLE visits AS SELECT i AS id, (${daysAgo(0)} - i * interval '1 minute')::moment AS seen_at, ${daysAgo(200)} AS made_at FROM generate_series(0, ${ROWS}) i`,
    "CREATE INDEX ON visits (seen_at)",
    "CREATE INDEX ON visits (made_at)",
    "ANALYZE",
  );
  const { visits } = await suspect(url, ["visits"]);
  assert.deepEqual(visits!.scans, [], visits!.verdict.measurement.query);
  assert.deepEqual([visits!.verdict.status, visits!.verdict.measurement.numbers.ageDays], ["rejected", 1]);

  const again = async (numbers: Record<string, number>) => {
    const earlier = { "suspicion:dead_table:visits": { status: "rejected" as const, measurement: { query: "", numbers: { exact: 0, count: ROWS, ...numbers } } } };
    return (await suspect(url, ["visits"], config, earlier)).visits!.verdict;
  };
  assert.equal((await again({ ageDaysAtMost: 2 })).status, "rejected", "the snapshot dated it, so its domain still does");
  assert.equal((await again({ ageDays: 2 })).status, "rejected");
  assert.equal((await again({})).measurement.numbers.ageDays, 201, "a snapshot that could not date it is measured again without the domain");
});

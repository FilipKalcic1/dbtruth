// A sample that its LIMIT cuts holds the oldest rows and none of the newest, since rows come in the order of the file.
// Up to 0.7.2 nothing said so: on tables whose newest rows match nothing, dbtruth stated "100.0% of 150000 sampled rows
// match". Copies of the fixture hold the shapes that did it, small enough that a sample here is 2,000 rows.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, runCheck } from "../src/cli.js";
import { config, type Config } from "../src/config.js";
import { extract, leafIndex, readCatalog } from "../src/extract.js";
import { tools } from "../src/mcp.js";
import { connect, sampleSource, type Db } from "../src/safety.js";
import { relationshipId, type Relationship, type Verdict, type Verified } from "../src/schemas.js";
import { copyOfFixture } from "./copies.js";

const LIMIT = { timeout: 120_000 };
const SAMPLE = { sampleRows: 2_000 };
const SNAPSHOT = "context/snapshot.json";

// Whom every table below points at, by ids that no other key of the fixture holds, so that no match is one by chance.
const PEOPLE = "CREATE TABLE people (id integer PRIMARY KEY); INSERT INTO people SELECT generate_series(2001, 2250); ANALYZE people";
const person = (missing: string) => `CASE WHEN ${missing} THEN 900000 + i ELSE 2001 + i % 250 END`;

// 60 daily partitions of 400 rows on 3 pages each: 24,000 rows, of which every fourth has no person from day 40 on, so
// that 22,000 match (91.7%). From day 40 on the channel is spelled App.
const VISITS = `
  CREATE TABLE visits (id integer NOT NULL, day date NOT NULL, person_id integer, channel text) PARTITION BY RANGE (day);
  DO $$ BEGIN FOR d IN 0..59 LOOP
    EXECUTE format('CREATE TABLE visits_%s PARTITION OF visits FOR VALUES FROM (%L) TO (%L) WITH (autovacuum_enabled = false)', to_char(date '2026-01-01' + d, 'YYYYMMDD'), date '2026-01-01' + d, date '2026-01-02' + d);
  END LOOP; END $$;
  INSERT INTO visits SELECT i, date '2026-01-01' + d, ${person("d >= 40 AND i % 4 = 0")}, CASE WHEN d >= 40 THEN 'App' ELSE 'app' END FROM generate_series(0, 59) d, generate_series(1, 400) i;
  ANALYZE visits`;

/** A table of 30,000 rows, 21,000 of which match (70%), that held only so many when it was last analyzed. */
const grown = (name: string, analyzed: number) => `
  CREATE TABLE ${name} (id integer, person_id integer) WITH (autovacuum_enabled = false);
  INSERT INTO ${name} SELECT i, 2001 + i % 250 FROM generate_series(1, ${analyzed}) i;
  ANALYZE ${name};
  INSERT INTO ${name} SELECT i, ${person("i > 21000")} FROM generate_series(${analyzed + 1}, 30000) i`;

// 60,000 rows when it was last analyzed and 3,000 now, on the first pages of its file; 2,100 of them match.
const SHRUNK = `
  CREATE TABLE shrunk (id integer, person_id integer) WITH (autovacuum_enabled = false);
  INSERT INTO shrunk SELECT i, ${person("i > 2100")} FROM generate_series(1, 60000) i;
  ANALYZE shrunk;
  DELETE FROM shrunk WHERE id > 3000`;

const joinTo = (from: string, column = "person_id"): Relationship => ({
  from: { table: from, column },
  to: { table: "people", column: "id" },
  basis: "inferred",
  confidence: 0.9,
  reason: "the columns are named alike",
});

/** A run on a copy that holds what sql makes, over the claims given: its verdicts, its files and what it printed. */
async function measured(t: TestContext, sql: string, claims: Relationship[], more: { samples?: boolean; flags?: Record<string, number> } = {}) {
  const copy = await copyOfFixture(t);
  await copy.sql(`${PEOPLE}; ${sql}`);
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-cut-"));
  writeFileSync(join(cwd, "claims.json"), JSON.stringify({ relationships: claims }));
  const [out, err]: string[][] = [[], []];
  const code = await run({ url: copy.url, samples: more.samples ?? false, reveal: [], json: true, claims: "claims.json", flags: { ...SAMPLE, ...more.flags }, cwd, env: {}, out: (l) => out!.push(l), err: (l) => err!.push(l) });
  assert.notEqual(code, 1, err!.join("\n"));
  const verified = JSON.parse(out!.join("\n")) as Verified;
  return {
    copy,
    cwd,
    err: err!,
    verified,
    verdict: (r: Relationship): Verdict => verified.verdicts[relationshipId(r)]!,
    size: (name: string) => verified.tables.find((x) => x.name === name)!,
    file: (name: string) => readFileSync(join(cwd, "context", name), "utf8"),
  };
}

/** The lines under one heading of the README. */
function under(readme: string, title: string): string[] {
  const at = readme.indexOf(`\n## ${title} (`);
  return at < 0 ? [] : readme.slice(at + 1).split("\n## ")[0]!.split("\n").filter((l) => l.startsWith("- "));
}

/** Whether a share measured on a sample of about 2,000 rows is the true one, within five standard errors of it. */
function near(share: number, truth: number, what: string): void {
  const most = 5 * Math.sqrt((truth * (1 - truth)) / 2_000);
  assert.ok(Math.abs(share - truth) <= most, `${what}: ${(100 * share).toFixed(1)}% measured, ${(100 * truth).toFixed(1)}% in truth`);
}

test("A1 in a tree of many small partitions each is read, the newest too, and a join has the share of all its rows", LIMIT, async (t) => {
  const { verdict, file, size } = await measured(t, VISITS, [joinTo("visits")]);
  const { status, measurement } = verdict(joinTo("visits"));
  near(measurement.numbers.hit!, 22_000 / 24_000, "visits");
  assert.equal(status, "broken", "under 95%, as it is over all the rows");
  assert.equal(new Set(measurement.query.match(/"visits_\d{8}"/g)).size, 60, "every partition is in the statement");
  assert.equal(size("visits").rowEstimate, 24_000);
  const readme = file("README.md");
  assert.equal(under(readme, "Joins that lose rows").filter((l) => l.startsWith("- visits.person_id")).length, 1, readme);
  assert.ok(under(readme, "Known problems").some((l) => l.startsWith("- visits.channel: 2 values, 1 once case")), `a spelling only the newest partitions hold:\n${readme}`);
});

test("A2 a table that has grown past its estimate is sized again and read from all of it, whether the estimate was under a sample or over", LIMIT, async (t) => {
  const { verdict, size, file } = await measured(t, `${grown("a", 500)}; ${grown("b", 2_500)}`, [joinTo("a"), joinTo("b")]);
  for (const name of ["a", "b"]) {
    const { status, measurement } = verdict(joinTo(name));
    near(measurement.numbers.hit!, 0.7, name);
    assert.deepEqual([status, measurement.numbers.exact, measurement.numbers.firstRows], ["broken", 0, undefined], name);
    const { rowEstimate, estimateSource } = size(name);
    assert.ok(rowEstimate > 24_000 && rowEstimate < 36_000, `${name}: ${rowEstimate} rows`);
    assert.equal(estimateSource, "pilot");
    assert.match(file(`tables/${name}.md`), /^table, ~\d+ rows \(estimated from a sample\), /m);
  }
});

test("A2 a table that has shrunk far below its estimate is sized again, and as many rows are read as a sample asks for", LIMIT, async (t) => {
  const { verdict, size } = await measured(t, SHRUNK, [joinTo("shrunk")]);
  const { measurement } = verdict(joinTo("shrunk"));
  assert.ok(size("shrunk").rowEstimate < 6_000, `${size("shrunk").rowEstimate} rows`);
  assert.ok(measurement.numbers.total! > 1_000, `${measurement.numbers.total} rows read`);
  near(measurement.numbers.hit!, 0.7, "shrunk");
});

test("A2 a partition that has grown past its estimate counts for its own share of the tree, which is sized again with it", LIMIT, async (t) => {
  // Two partitions of so many rows, and one that held 10 when it was analyzed, half of whose rows since are orphans. The
  // rows are wide, so that a page more or less read whole would show.
  const tree = (name: string, each: number, rows: number) => `
    CREATE TABLE ${name} (id integer NOT NULL, person_id integer, pad text) PARTITION BY RANGE (id);
    CREATE TABLE ${name}_1 PARTITION OF ${name} FOR VALUES FROM (1) TO (${each + 1}) WITH (autovacuum_enabled = false);
    CREATE TABLE ${name}_2 PARTITION OF ${name} FOR VALUES FROM (${each + 1}) TO (${2 * each + 1}) WITH (autovacuum_enabled = false);
    CREATE TABLE ${name}_3 PARTITION OF ${name} FOR VALUES FROM (${2 * each + 1}) TO (1000001) WITH (autovacuum_enabled = false);
    INSERT INTO ${name} SELECT i, 2001 + i % 250, repeat('x', 500) FROM generate_series(1, ${2 * each + 10}) i;
    ANALYZE ${name};
    INSERT INTO ${name} SELECT i, ${person("i % 2 = 0")}, repeat('x', 500) FROM generate_series(${2 * each + 11}, ${rows}) i`;
  const { verdict, size } = await measured(t, `${tree("twice", 6_000, 24_000)}; ${tree("fivefold", 3_000, 30_000)}`, [joinTo("twice"), joinTo("fivefold")]);
  near(verdict(joinTo("twice")).measurement.numbers.hit!, 18_005 / 24_000, "twice");
  near(verdict(joinTo("fivefold")).measurement.numbers.hit!, 18_005 / 30_000, "fivefold");
  for (const [name, rows] of [["twice", 24_000], ["fivefold", 30_000]] as const) assert.ok(Math.abs(size(name).rowEstimate - rows) < rows / 5, `${name}: ${size(name).rowEstimate} rows`);
});

test("A2 a table whose rows are in the tables that inherit from it, as partitions were before Postgres 10, is sized and read with them", LIMIT, async (t) => {
  const family = `
    CREATE TABLE logs (id integer, person_id integer) WITH (autovacuum_enabled = false);
    CREATE TABLE logs_1 (CHECK (id <= 15000)) INHERITS (logs) WITH (autovacuum_enabled = false);
    CREATE TABLE logs_2 (CHECK (id > 15000)) INHERITS (logs) WITH (autovacuum_enabled = false);
    INSERT INTO logs_1 SELECT i, 2001 + i % 250 FROM generate_series(1, 15000) i;
    INSERT INTO logs_2 SELECT i, ${person("i > 21000")} FROM generate_series(15001, 30000) i;
    ANALYZE logs, logs_1, logs_2`;
  const { verdict, size } = await measured(t, family, [joinTo("logs"), joinTo("logs_1")]);
  near(verdict(joinTo("logs")).measurement.numbers.hit!, 0.7, "logs");
  assert.ok(Math.abs(size("logs").rowEstimate - 30_000) < 6_000, `${size("logs").rowEstimate} rows`);
  assert.equal(size("logs_1").rowEstimate, 15_000);
});

test("A3 a join from a view of more rows than a sample says that only its first rows were read; one of fewer is whole and says nothing", LIMIT, async (t) => {
  const views = `${grown("a", 500)}; CREATE VIEW many AS SELECT id, person_id FROM a; CREATE VIEW few AS SELECT id, person_id FROM a WHERE id <= 1500; CREATE VIEW late AS SELECT id, person_id FROM a WHERE id > 19500`;
  const branch: Relationship = { ...joinTo("sorted"), when: { column: "kind", equals: "x" } };
  const { verdict, file, copy, cwd } = await measured(t, `${views}; CREATE VIEW sorted AS SELECT person_id, CASE WHEN id % 2 = 0 THEN 'x' ELSE 'y' END AS kind FROM a`, [joinTo("many"), joinTo("few"), joinTo("late"), branch]);
  const marks = (r: Relationship) => [verdict(r).measurement.numbers.exact, verdict(r).measurement.numbers.firstRows];
  assert.deepEqual([marks(joinTo("many")), marks(joinTo("few")), marks(joinTo("late")), marks(branch)], [[0, 1], [1, undefined], [0, 1], [0, 1]]);
  const said = "Only the first rows many gives were read, since it cannot be sampled: later ones may differ, so count them before you rely on this.";
  for (const page of ["tables/many.md", "tables/people.md"]) {
    assert.match(file(page), /^- many\.person_id -> people\.id: confirmed, 100\.0% of 2000 rows read match \(inferred\)\. Only the first rows many gives were read, /m, file(page));
    assert.ok(file(page).includes(said), file(page));
  }
  assert.match(file("tables/few.md"), /^- few\.person_id -> people\.id: confirmed, 100\.0% of 1500 sampled rows match \(inferred\)\.$/m);
  const readme = file("README.md");
  assert.ok(under(readme, "Joins that hold").includes("- many.person_id -> people.id: only the first rows many gives were read, so later ones may differ (inferred)"), readme);
  assert.ok(under(readme, "Joins that hold").includes("- few.person_id -> people.id (inferred)"), readme);
  assert.match(under(readme, "Joins that lose rows").find((l) => l.startsWith("- late."))!, /^- late\.person_id -> people\.id: 1500 of 2000 match, the others above the highest key, among the first rows late gives \(inferred\)$/);

  // measure_join answers with the same line.
  const cfg = { ...config, ...SAMPLE };
  const handlers = tools(cwd, async () => ({ db: await connect(copy.url, cfg), cfg }));
  try {
    const reply = await handlers.measureJoin({ from_table: "many", from_column: "person_id", to_table: "people", to_column: "id" });
    assert.ok(JSON.stringify(reply).includes(said), JSON.stringify(reply));
  } finally {
    await handlers.close();
  }
});

test("A3 a table that nothing could size again is read from its start, and its joins say so", LIMIT, async (t) => {
  // A pilot of one page of 133 most often reads none, which sizes nothing.
  const { verdict, size, file } = await measured(t, grown("a", 500), [joinTo("a")], { flags: { pilotPages: 1 } });
  const { numbers } = verdict(joinTo("a")).measurement;
  assert.deepEqual([size("a").rowEstimate, numbers.exact, numbers.firstRows, numbers.total], [-1, 0, 1, 2_000]);
  assert.match(file("tables/a.md"), /Only the first rows a gives were read/);
});

test("A4 a join the README lists as holding says how many rows it was tested on where they are too few to tell, and only there", LIMIT, async (t) => {
  // One row in 500 has a value, which of a sample of the 40,000 rows is four or so. The declared key the server enforces, and
  // of a table read whole every row was tested.
  const sparse = `
    CREATE TABLE sparse (id integer, guessed integer, declared integer REFERENCES people (id), always integer NOT NULL, never integer) WITH (autovacuum_enabled = false);
    INSERT INTO sparse SELECT i, CASE WHEN i % 500 = 0 THEN 2001 + i % 250 END, CASE WHEN i % 500 = 0 THEN 2001 + i % 250 END, 2001 + i % 250, CASE WHEN i = 40000 THEN 2001 END FROM generate_series(1, 40000) i;
    CREATE TABLE tiny (id integer, person_id integer);
    INSERT INTO tiny VALUES (1, 2007), (2, 2008);
    ANALYZE sparse, tiny`;
  const { verdict, file } = await measured(t, sparse, [joinTo("sparse", "guessed"), joinTo("sparse", "always"), joinTo("sparse", "never"), joinTo("tiny")]);
  const { total } = verdict(joinTo("sparse", "guessed")).measurement.numbers;
  assert.ok(total! > 0 && total! < 60, `${total} rows tested`);
  const holds = under(file("README.md"), "Joins that hold");
  const line = (start: string) => holds.find((l) => l.startsWith(`- ${start} -> people.id`));
  assert.match(line("sparse.guessed")!, new RegExp(`tested on ${total} rows? only`), holds.join("\n"));
  for (const start of ["sparse.declared", "sparse.always", "tiny.person_id"]) assert.doesNotMatch(line(start) ?? assert.fail(`${start} is not there:\n${holds.join("\n")}`), /tested on/);
  // A column in which the sample found no value may have one all the same, as this one does.
  assert.equal(verdict(joinTo("sparse", "never")).skipped, "no sampled row has a value to test");
  assert.equal(verdict(joinTo("sparse", "never")).status, "empty");
});

test("a list of values taken from a sample says so, since a rare one may be missing, and one of a table read whole does not", LIMIT, async (t) => {
  const { file } = await measured(t, VISITS, [], { samples: true });
  // In the order of the server's collation, which puts either of the two first.
  assert.match(file("tables/visits.md"), /\n## Values\n\nSeen in a sample of the rows: a rare value may be missing\.\n\n(?:- .*\n)*- channel: (?:"App", "app"|"app", "App")\n$/);
  assert.match(file("tables/orders.md"), /\n## Values\n\n- status: /);
});

test("check measures such a table as the run did, and calls a snapshot of it unchanged", LIMIT, async (t) => {
  const { copy, cwd } = await measured(t, `${VISITS}; ${grown("a", 500)}; CREATE VIEW many AS SELECT id, person_id FROM a`, [joinTo("visits"), joinTo("a"), joinTo("many")]);
  const err: string[] = [];
  const code = await runCheck({ url: copy.url, snapshot: SNAPSHOT, failOn: "regression", json: false, flags: {}, cwd, env: {}, out: () => {}, err: (l) => err.push(l) });
  assert.equal(code, 0, err.join("\n"));
  assert.match(err.at(-1)!, /^check \S+: \d+ unchanged$/, err.join("\n"));
});

// ---------- the statements ----------

const parent = { schema: "public", name: "events", rowEstimate: 1_000_000 };
const leaf = (name: string, pages: number) => ({ schema: "public", name, pages });

test("A1 of a tree's small leaves the smallest are read whole while a join could lose all their rows and still hold, and the others are sampled row by row", () => {
  // 10,000 pages of 100 rows. A join may lose 5% of a sample of 50,000 rows: 2,500 rows, on 25 pages.
  const leaves = [leaf("big", 9_939), leaf("c", 20), leaf("b", 16), leaf("a", 16), leaf("d", 5), leaf("e", 4), leaf("f", 0)];
  const sql = sampleSource(parent, config, true, "system", leaves);
  const branches = sql.slice(sql.indexOf("FROM (") + 6, sql.indexOf(") s LIMIT")).split(/\s+UNION ALL /);
  const sampled = (name: string, method: string) => `SELECT * FROM "public"."${name}" TABLESAMPLE ${method} (5) REPEATABLE (${config.sampleSeed})`;
  assert.deepEqual(branches, [
    ...["b", "d", "e", "f"].map((name) => `SELECT * FROM "public"."${name}"`),
    sampled("big", "SYSTEM"),
    sampled("c", "BERNOULLI"),
    sampled("a", "BERNOULLI"),
  ], "0 + 4 + 5 + 16 pages fit, and of two leaves of one size the first; whole ones first, each group in the catalog's order");
  assert.ok(sql.endsWith(`LIMIT ${config.sampleRows * config.sampleOversample})`), sql);
  assert.equal(sampleSource(parent, config, true, "bernoulli", leaves), sql.replace("TABLESAMPLE SYSTEM", "TABLESAMPLE BERNOULLI"), "the same leaves whole, whichever way the big ones are sampled");
});

test("A5 a table whose estimate is right is read by the statement it was read by, once", LIMIT, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql(`CREATE TABLE steady (id integer PRIMARY KEY, person_id integer) WITH (autovacuum_enabled = false); INSERT INTO steady SELECT i, 1 + i % 250 FROM generate_series(1, 30000) i; ANALYZE steady`);
  const cfg: Config = { ...config, ...SAMPLE };
  const db = await connect(copy.url, cfg);
  const sent: string[] = [];
  const recording: Db = { ...db, query: (sql, params = []) => (sent.push(sql), db.query(sql, params)) };
  try {
    const catalog = (await readCatalog(db)).filter((r) => r.name === "steady" || r.name === "orders");
    const { tables } = await extract(recording, cfg, catalog, { samples: false, reveal: new Set(), hide: new Set() });
    assert.deepEqual(tables.map((x) => [x.name, x.rowEstimate, x.estimateSource]), [["orders", 500, undefined], ["steady", 30_000, "catalog"]]);
    assert.equal(sent.length, 2, sent.join("\n"));
    assert.ok(sent.some((sql) => sql.endsWith(` FROM (SELECT * FROM "public"."steady" TABLESAMPLE SYSTEM (6.667) REPEATABLE (${cfg.sampleSeed}) LIMIT 6000) s`)), sent.join("\n"));
    assert.equal(leafIndex(catalog)({ name: "steady" }), undefined);
  } finally {
    await db.close();
  }
});

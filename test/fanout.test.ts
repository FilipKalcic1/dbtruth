// A join that matches every row and still multiplies them, over test/fixtures/fanout.sql, whose header gives every
// number. The hit rate answers "does every value find a match"; it never answers "how many". A join to a key that is
// not unique therefore reads 100%, zero orphans and confirmed, while an inner join over it inflates every sum taken
// through it. Two readers of the Reddit thread asked for this independently.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fails, remeasure, reportLines } from "../src/check.js";
import { config, type Config } from "../src/config.js";
import { extract, integerKeys, leafIndex, readCatalog } from "../src/extract.js";
import { tools } from "../src/mcp.js";
import { connect, type Db } from "../src/safety.js";
import { relationshipId, type Relationship, type Verdict } from "../src/schemas.js";
import { parseSnapshot, serialize, toSnapshot } from "../src/snapshot.js";
import { assemble, decide } from "../src/verdict.js";
import { verify } from "../src/verify.js";
import { joinLine } from "../src/write.js";
import { copyOfFixture } from "./copies.js";

const FIXTURE_URL = process.env.DATABASE_URL ?? "postgres://dbtruth:dbtruth@localhost:54329/fixture";
const FANOUT_URL = FIXTURE_URL.replace(/\/[^/]+$/, "/fanout");
const LIMIT = { timeout: 120_000 };

const claim = (to: string, column = "customer_id"): Relationship => ({
  from: { table: "orders", column: "customer_id" },
  to: { table: to, column },
  basis: "inferred",
  confidence: 0.9,
  reason: "named alike",
});

/** One claim measured and decided as a full run does, with the statements it sent. */
async function measure(url: string, r: Relationship, cfg: Config = config): Promise<{ verdict: Verdict; statements: string[] }> {
  const db = await connect(url, cfg);
  const statements: string[] = [];
  const recording: Db = {
    ...db,
    query: async (sql, params = []) => {
      statements.push(sql);
      return db.query(sql, params);
    },
  };
  try {
    const catalog = await readCatalog(db);
    const e = await extract(recording, cfg, catalog, { samples: false, reveal: new Set() });
    const before = statements.length;
    const [m] = await verify(
      recording,
      cfg,
      e,
      { entities: [], tables: [], questions: [], relationships: [r], suspicions: [] },
      () => integerKeys(db, config, catalog),
      leafIndex(catalog),
    );
    return { verdict: decide(m!, config), statements: statements.slice(before) };
  } finally {
    await db.close();
  }
}

test("A1 a join to a non-unique key reports how far it fans out, beside a hit rate of 100%", LIMIT, async () => {
  const { verdict } = await measure(FANOUT_URL, claim("customer_emails"));
  const n = verdict.measurement.numbers;
  assert.equal(verdict.status, "confirmed", "the relationship holds: every order finds an email");
  assert.equal(n.hit, 1);
  assert.equal(n.orphans, 0);
  // 500 left rows, 550 rows out of the inner join, 10 of 100 keys holding two rows.
  assert.equal(n.maxRowsPerKey, 2, `the most rows any one key holds: ${JSON.stringify(n)}`);
  assert.equal(n.fanOut, 1.1, `output rows per matched left row: ${JSON.stringify(n)}`);
});

test("the rows of a key are counted where no index serves the column: the target is read once, not once for each key", LIMIT, async (t) => {
  // 40,000 keys of 5 rows each, and 20,000 sales of as many of them. Up to 0.7.2 each of the 20,000 was looked up on its
  // own, 200,000 rows a time, the timeout ended it, and the join read as confirmed with not a word on its five rows.
  const copy = await copyOfFixture(t, "fanout_template");
  await copy.sql(`CREATE TABLE prices (sku text NOT NULL, valid_from date NOT NULL);
    INSERT INTO prices SELECT 'SKU-' || (i % 40000), date '2020-01-01' + i % 900 FROM generate_series(1, 200000) AS i;
    CREATE TABLE sales (id integer PRIMARY KEY, sku text NOT NULL);
    INSERT INTO sales SELECT i, 'SKU-' || (i * 7 % 40000) FROM generate_series(1, 20000) AS i;
    ANALYZE prices; ANALYZE sales;`);
  const join = { ...claim("prices", "sku"), from: { table: "sales", column: "sku" } };
  const { verdict } = await measure(copy.url, join, { ...config, statementTimeoutSeconds: 5 });
  const n = verdict.measurement.numbers;
  assert.deepEqual([verdict.status, n.total, n.orphans, n.maxRowsPerKey, n.fanOut], ["confirmed", 20_000, 0, 5, 5], JSON.stringify(verdict));
});

test("the rows of a key are counted as SQL counts them: some keys without a match, a key over two columns, both sides compared as text", LIMIT, async (t) => {
  const copy = await copyOfFixture(t, "fanout_template");
  // region 1 to 4 and code 1 to 9; the target holds (r, c) as often as r, and only for a code up to 6. code_text is c as text.
  await copy.sql(`CREATE TABLE visits (id integer PRIMARY KEY, region integer, code integer);
    INSERT INTO visits SELECT i, nullif(1 + i % 4, CASE WHEN i % 50 = 0 THEN 1 + i % 4 END), 1 + i % 9 FROM generate_series(1, 900) AS i;
    CREATE TABLE places (region integer NOT NULL, code integer NOT NULL, code_text text NOT NULL);
    INSERT INTO places SELECT r, c, c::text FROM generate_series(1, 4) r, generate_series(1, 6) c, generate_series(1, r);
    ANALYZE visits; ANALYZE places;`);
  const shapes: [string | string[], string | string[], string][] = [
    ["code", "code", "v.code = p.code"],
    [["region", "code"], ["region", "code"], "v.region = p.region AND v.code = p.code"],
    ["code", "code_text", "v.code::text = p.code_text"],
  ];
  for (const [from, to, on] of shapes) {
    const { verdict } = await measure(copy.url, { ...claim("places"), from: { table: "visits", column: from }, to: { table: "places", column: to } });
    const n = verdict.measurement.numbers;
    const db = await connect(copy.url, config);
    try {
      const counted = await db.query(`SELECT max(found) AS most, sum(found) AS rows_out, count(*) FILTER (WHERE found > 0) AS matched FROM (SELECT (SELECT count(*) FROM places p WHERE ${on}) AS found FROM visits v) x`);
      assert.ok(counted.ok, counted.ok ? "" : counted.message);
      const { most, rows_out, matched } = counted.rows[0]!;
      assert.ok(Number(matched) > 0 && Number(matched) < 900, "some rows match and some do not");
      assert.deepEqual([n.maxRowsPerKey, n.fanOut, n.hits], [Number(most), Number((Number(rows_out) / Number(matched)).toPrecision(4)), Number(matched)], on);
    } finally {
      await db.close();
    }
  }
});

test("A2 the written line says an aggregate through it double-counts, and what to do instead", LIMIT, async () => {
  const r = claim("customer_emails");
  const { verdict } = await measure(FANOUT_URL, r);
  const line = joinLine(r, verdict);
  assert.match(line, /1\.1|10%/, `the multiplier is in the line: ${line}`);
  assert.match(line, /2 rows/, line);
  assert.match(line, /sum|aggregate|double/i, `it must say what goes wrong: ${line}`);
  assert.match(line, /distinct|deduplicat|before joining|aggregate first/i, `and what to do: ${line}`);
});

test("A3 a join to a primary key sends no fan-out statement and reports no fan-out", LIMIT, async () => {
  const { verdict, statements } = await measure(FANOUT_URL, claim("customers", "id"));
  const n = verdict.measurement.numbers;
  assert.equal(verdict.status, "confirmed");
  assert.equal(n.maxRowsPerKey, undefined, `one row per key is a fact of the schema: ${JSON.stringify(n)}`);
  assert.equal(n.fanOut, undefined, JSON.stringify(n));
  assert.equal(
    statements.filter((s) => /rows_per_key|max_rows/.test(s)).length,
    0,
    `no statement is sent for it:\n${statements.join("\n")}`,
  );
});

test("A3 a target with no rows has no fan-out to report", LIMIT, async () => {
  const { verdict } = await measure(FANOUT_URL, claim("late_emails"));
  const n = verdict.measurement.numbers;
  assert.equal(n.fanOut, undefined, `no matched row means no denominator: ${JSON.stringify(n)}`);
});

test("A4 every measurement says whether it was exact or sampled", LIMIT, async () => {
  // 500 rows is under sampleRows, so this one read the whole table.
  const { verdict } = await measure(FANOUT_URL, claim("customer_emails"));
  assert.equal(verdict.measurement.numbers.exact, 1, `a small table is measured whole: ${JSON.stringify(verdict.measurement.numbers)}`);
});

test("A5 check reports a key that becomes non-unique after the snapshot", LIMIT, async (t) => {
  const copy = await copyOfFixture(t, "fanout_template");
  await copy.sql("CREATE TABLE contacts (customer_id integer NOT NULL); INSERT INTO contacts SELECT i FROM generate_series(1, 100) AS i; ANALYZE contacts;");
  // A key by its values alone, a key by the schema, and one that holds two rows for some values already.
  const [byValue, bySchema, doubled] = [claim("contacts"), claim("customers", "id"), claim("customer_emails")];
  const db = await connect(copy.url, config);
  let snapshot;
  try {
    const catalog = await readCatalog(db);
    const e = await extract(db, config, catalog, { samples: false, reveal: new Set() });
    const claims = { entities: [], tables: [], questions: [], relationships: [byValue, bySchema, doubled], suspicions: [] };
    const verified = assemble(e, claims, await verify(db, config, e, claims, () => integerKeys(db, config, catalog), leafIndex(catalog)), config);
    const numbers = (r: Relationship) => verified.verdicts[relationshipId(r)]!.measurement.numbers;
    assert.deepEqual([numbers(byValue).maxRowsPerKey, numbers(bySchema).maxRowsPerKey, numbers(doubled).maxRowsPerKey], [1, undefined, 2], "a primary key needs no measuring");
    // As a file holds it, and check reads it back.
    snapshot = parseSnapshot(serialize(toSnapshot(verified, catalog, config, { toolVersion: "0.0.0", serverVersionNum: 160000 }, [])), "snapshot.json");
  } finally {
    await db.close();
  }
  assert.ok(typeof snapshot !== "string", String(snapshot));
  const report = async () => {
    const again = await connect(copy.url, config);
    try {
      return await remeasure(again, config, snapshot, []);
    } finally {
      await again.close();
    }
  };
  const classes = (found: Awaited<ReturnType<typeof report>>) => Object.fromEntries(found.claims.map((c) => [c.id, c.class]));
  const same = await report();
  assert.deepEqual([...new Set(Object.values(classes(same)))], ["unchanged"], reportLines(same).join("\n"));

  // A duplicate arrives in the first. Every order still finds its match, and every sum through the join is now wrong.
  await copy.sql("INSERT INTO contacts SELECT i FROM generate_series(1, 10) AS i");
  const once = await report();
  assert.equal(classes(once)[relationshipId(byValue)], "regression", reportLines(once).join("\n"));
  assert.ok(reportLines(once).includes(`regression ${relationshipId(byValue)}: confirmed 100.0% -> confirmed 100.0%, fans out 1.1x`), reportLines(once).join("\n"));
  assert.equal(fails(once, "regression"), true, "and it fails the default build");
  assert.equal(classes(once)[relationshipId(doubled)], "unchanged", "one that multiplied rows then as now is as it was");

  // The primary key goes and duplicates arrive there too; and the third table loses its own.
  await copy.sql(`ALTER TABLE orders DROP CONSTRAINT orders_customer_id_fkey; ALTER TABLE customers DROP CONSTRAINT customers_pkey;
    INSERT INTO customers (id, name) SELECT i, 'twin ' || i FROM generate_series(1, 10) AS i;
    DELETE FROM customer_emails WHERE email LIKE 'second-%';`);
  const twice = await report();
  assert.equal(classes(twice)[relationshipId(bySchema)], "changed", "the snapshot holds no count for it, so check says what it finds and calls it no regression");
  assert.ok(reportLines(twice).includes(`changed ${relationshipId(bySchema)}: confirmed 100.0% -> confirmed 100.0%, fans out 1.1x`), reportLines(twice).join("\n"));
  assert.equal(classes(twice)[relationshipId(doubled)], "improved");
  assert.ok(reportLines(twice).includes(`improved ${relationshipId(doubled)}: confirmed 100.0%, fans out 1.1x -> confirmed 100.0%`), reportLines(twice).join("\n"));
});

test("A1 measure_join answers with the fan-out too", LIMIT, async () => {
  const handlers = tools(mkdtempSync(join(tmpdir(), "dbtruth-fanout-")), async () => ({ db: await connect(FANOUT_URL, config), cfg: config }));
  try {
    const reply = await handlers.measureJoin({
      from_table: "orders",
      from_column: "customer_id",
      to_table: "customer_emails",
      to_column: "customer_id",
    } as never);
    const text = reply.content.map((c) => c.text).join("\n");
    assert.equal(reply.isError, undefined, text);
    assert.match(text, /"maxRowsPerKey": 2/, text);
    assert.match(text, /"fanOut": 1\.1/, text);
  } finally {
    await handlers.close();
  }
});

// One branch of a column that points at different tables, to a key that is not unique (T12.2). Of contacts' 300 rows,
// the 100 whose channel is 'email' hold each customer id once, and customer_emails holds two rows for the first ten.
const CONTACTS = `CREATE TABLE contacts (id integer PRIMARY KEY, channel text NOT NULL, customer_id integer NOT NULL);
  INSERT INTO contacts SELECT i, (ARRAY['email', 'phone', 'post'])[1 + i % 3], 1 + i % 100 FROM generate_series(1, 300) AS i;
  ANALYZE contacts;`;

const branch = (basis: Relationship["basis"]): Relationship => ({
  from: { table: "contacts", column: "customer_id" },
  to: { table: "customer_emails", column: "customer_id" },
  when: { column: "channel", equals: "email" },
  basis,
  confidence: 0.9,
  reason: "the email branch",
});

/**
 * The statements of a branch's query kept, after checking that the note which gives $1 closes it and is given once;
 * and that each of them is a statement the measurement sent, in the order sent.
 */
function keptStatements(query: string, sent: string[]): string[] {
  const lines = query.split("\n");
  assert.equal(lines.pop(), "-- $1 = 'email'", `the note that gives $1 closes the query:\n${query}`);
  assert.equal(query.split("-- $1 = ").length, 2, `and is given once:\n${query}`);
  const kept = lines.join("\n").split(";\n");
  assert.deepEqual(sent.filter((s) => kept.includes(s)), kept, `each statement kept was sent, as it was, in that order:\n${query}`);
  return kept;
}

test("A1 a weighed branch of a join to a non-unique key keeps three statements, each rerunning to its numbers, and the note once, last", LIMIT, async (t) => {
  const copy = await copyOfFixture(t, "fanout_template");
  await copy.sql(CONTACTS);
  const { verdict, statements } = await measure(copy.url, branch("inferred"));
  const { query, numbers: n } = verdict.measurement;
  assert.deepEqual([n.total, n.orphans, n.maxRowsPerKey, n.fanOut], [100, 0, 2, 1.1], JSON.stringify(n));
  assert.ok(n.candidates! > 0, `inferred over an integer column, so weighed: ${JSON.stringify(n)}`);
  const kept = keptStatements(query, statements);
  assert.equal(kept.length, 3, `the join's statement, the fan-out's and the weighing's:\n${query}`);
  const [joining, fanning, weighing] = kept;

  // Each reruns by hand as it is, with the value the note gives bound as $1, to the numbers the verdict holds.
  const db = await connect(copy.url, config);
  try {
    const rerun = async (sql: string) => {
      const result = await db.query(sql, ["email"]);
      assert.ok(result.ok, `${sql}\n${result.ok ? "" : result.message}`);
      return result.rows[0]!;
    };
    const joined = await rerun(joining!);
    assert.deepEqual([Number(joined.total), Number(joined.orphans)], [n.total, n.orphans]);
    const fanned = await rerun(fanning!);
    assert.deepEqual([Number(fanned.max_rows_per_key), Number((Number(fanned.output_rows) / Number(fanned.matched_left)).toPrecision(4))], [n.maxRowsPerKey, n.fanOut]);
    const weighed = await rerun(weighing!);
    assert.deepEqual([Number(weighed.candidates), Number(weighed.also_fits)], [n.candidates, n.alsoFits]);
  } finally {
    await db.close();
  }
});

test("A2 a branch of a join to a non-unique key that is not weighed keeps two statements, and the note once, last", LIMIT, async (t) => {
  const copy = await copyOfFixture(t, "fanout_template");
  await copy.sql(CONTACTS);
  const { verdict, statements } = await measure(copy.url, branch("stated"));
  const { query, numbers: n } = verdict.measurement;
  assert.deepEqual([n.total, n.maxRowsPerKey, n.fanOut, n.candidates], [100, 2, 1.1, undefined], `a stated claim is not weighed: ${JSON.stringify(n)}`);
  assert.equal(keptStatements(query, statements).length, 2, `the join's statement and the fan-out's:\n${query}`);
});

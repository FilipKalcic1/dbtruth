// A join that matches every row and still multiplies them, over test/fixtures/fanout.sql, whose header gives every
// number. The hit rate answers "does every value find a match"; it never answers "how many". A join to a key that is
// not unique therefore reads 100%, zero orphans and confirmed, while an inner join over it inflates every sum taken
// through it. Two readers of the Reddit thread asked for this independently.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remeasure } from "../src/check.js";
import { config } from "../src/config.js";
import { extract, integerKeys, leafIndex, readCatalog } from "../src/extract.js";
import { tools } from "../src/mcp.js";
import { connect, type Db } from "../src/safety.js";
import type { Relationship, Verdict } from "../src/schemas.js";
import { decide } from "../src/verdict.js";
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
async function measure(url: string, r: Relationship): Promise<{ verdict: Verdict; statements: string[] }> {
  const db = await connect(url, config);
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
    const e = await extract(recording, config, catalog, { samples: false, reveal: new Set() });
    const before = statements.length;
    const [m] = await verify(
      recording,
      config,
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
  const r = claim("customers", "id");
  const db = await connect(copy.url, config);
  try {
    const catalog = await readCatalog(db);
    const e = await extract(db, config, catalog, { samples: false, reveal: new Set() });
    const claims = { entities: [], tables: [], questions: [], relationships: [r], suspicions: [] };
    const [before] = await verify(db, config, e, claims, () => integerKeys(db, config, catalog), leafIndex(catalog));
    assert.equal(decide(before!, config).status, "confirmed");
    assert.equal(decide(before!, config).measurement.numbers.maxRowsPerKey, undefined, "a primary key needs no measuring");
  } finally {
    await db.close();
  }

  // The primary key goes and a duplicate arrives: the same claim now fans out, and check must show it.
  await copy.sql("ALTER TABLE orders DROP CONSTRAINT orders_customer_id_fkey");
  await copy.sql("ALTER TABLE customers DROP CONSTRAINT customers_pkey");
  await copy.sql("INSERT INTO customers (id, name) SELECT i, 'twin ' || i FROM generate_series(1, 10) AS i");

  const after = await measure(copy.url, r);
  assert.equal(after.verdict.measurement.numbers.maxRowsPerKey, 2, JSON.stringify(after.verdict.measurement.numbers));
  assert.equal(after.verdict.measurement.numbers.fanOut, 1.1, JSON.stringify(after.verdict.measurement.numbers));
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

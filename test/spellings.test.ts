// One value of a column spelled in several ways, found with no one to suspect it: a run without a model, and one whose
// model saw no values, which is every run by default, count each such column all the same. In a test with 30 questions
// on a shop's database all seven wrong answers an agent gave without dbtruth came from a status it had read one
// spelling of. Copies of the fixture hold the columns.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { run, runCheck } from "../src/cli.js";
import { config, type Config } from "../src/config.js";
import { extract, inconsistentColumns, readCatalog } from "../src/extract.js";
import { connect, type Db, type QueryResult } from "../src/safety.js";
import type { Verified } from "../src/schemas.js";
import { copyOfFixture } from "./copies.js";

const FIXTURE_URL = process.env.DATABASE_URL ?? "postgres://dbtruth:dbtruth@localhost:54329/fixture";
const LIMIT = { timeout: 120_000 };

/** The columns found on a database, as table.column, and every statement the search sent with its answer. */
async function searched(url: string, options: { hide?: string[]; samples?: boolean; cfg?: Partial<Config>; tables?: string[] } = {}) {
  const cfg = { ...config, warn: () => {}, ...options.cfg };
  const db = await connect(url, cfg);
  const sent: { sql: string; rows: Record<string, unknown>[] }[] = [];
  const recording: Db = {
    ...db,
    query: async (sql, params = []) => {
      const result = await db.query(sql, params);
      sent.push({ sql, rows: result.ok ? result.rows : [] });
      return result;
    },
  };
  try {
    const catalog = await readCatalog(db);
    const wanted = options.tables ? catalog.filter((r) => options.tables!.includes(r.name)) : catalog;
    const extracted = await extract(db, cfg, wanted, { samples: options.samples ?? false, reveal: new Set(), hide: new Set(options.hide ?? []) });
    const found = await inconsistentColumns(recording, cfg, catalog, extracted.tables);
    return { found: found.map((s) => `${s.tables[0]}.${s.column}`), suspicions: found, sent };
  } finally {
    await db.close();
  }
}

/** A full run without a key: its exit code, what it printed, what it measured, and the files it wrote. */
async function keyless(url: string, more: { claims?: string; cwd?: string; flags?: Record<string, number> } = {}) {
  const cwd = more.cwd ?? mkdtempSync(join(tmpdir(), "dbtruth-spellings-"));
  const [out, err]: string[][] = [[], []];
  const code = await run({ url, samples: false, reveal: [], json: true, flags: more.flags ?? {}, ...(more.claims ? { claims: more.claims } : {}), cwd, env: {}, out: (l) => out!.push(l), err: (l) => err!.push(l) });
  return { code, err: err!, cwd, verified: JSON.parse(out!.join("\n") || "null") as Verified, file: (name: string) => readFileSync(join(cwd, "context", name), "utf8") };
}

/** A copy of the fixture with the statement given run in it. */
async function copyWith(t: TestContext, statement: string) {
  const copy = await copyOfFixture(t);
  await copy.sql(statement);
  return copy;
}

test("A1 without a key the fixture's one column with several spellings is found, counted and written, and the run exits 2 for it", LIMIT, async () => {
  const { code, err, verified, file } = await keyless(FIXTURE_URL);
  assert.equal(code, 2, err.join("\n"));
  assert.deepEqual(verified.claims.suspicions, [{ kind: "inconsistent_values", tables: ["orders"], column: "status", detail: "" }], "and nothing else: no other suspicion has a measurement that finds it");
  const { status, measurement } = verified.verdicts["suspicion:inconsistent_values:orders.status"]!;
  assert.deepEqual([status, measurement.numbers], ["confirmed", { distinctValues: 5, canonicalForms: 3, collisions: 2 }]);
  assert.match(measurement.query, /^SELECT count\(DISTINCT "status"::text\) AS distinct_values/, "measured as a model's suspicion is, by a query of its own");
  assert.match(file("README.md"), /^- orders\.status: 5 values, 3 once case and outer spaces are ignored: compare with lower\(btrim\(status\)\)$/m);
  assert.match(file("tables/orders.md"), /^- \*\*inconsistent_values status\*\*: distinctValues 5, canonicalForms 3, collisions 2\. Compare with lower\(btrim\(status\)\)\.$/m, "with no model's words after the numbers, and no mark of a guess");
  assert.ok(err.includes("suspicions: 1 confirmed, 0 rejected, 0 unverifiable, 0 empty"), err.join("\n"));
  for (const line of [...err, file("README.md"), file("tables/orders.md"), file("snapshot.json")]) assert.doesNotMatch(line, /SHIPPED|canary-pii/, "a count, never a value");
});

test("A2 a column is found by its values alone, whatever it is called, and one whose values do not differ so is not", LIMIT, async (t) => {
  // Every column repeats its values, so each looks like a list of kinds; the comment says what it is here for.
  const { url } = await copyWith(
    t,
    `CREATE EXTENSION IF NOT EXISTS citext;
     CREATE TYPE mood AS ENUM ('ok', 'Ok', 'bad');
     CREATE DOMAIN kind AS varchar(20);
     CREATE TABLE "Mixed" (
       id integer PRIMARY KEY,
       "orderState" text,          -- case, spaces, and rows without a value
       spaces varchar(10),         -- outer spaces alone
       kinds kind,                 -- a domain over text
       clean text,                 -- three values, three forms
       one text,                   -- one value
       code integer,
       day date,
       yes boolean,
       feeling mood,               -- its labels are the schema's, not a slip in the rows
       ci citext,                  -- the type compares without case itself
       doc json,                   -- a type with no equality
       many text,                  -- 60 values
       long text,                  -- values of 40 characters
       secret text                 -- hidden by --hide
     );
     INSERT INTO "Mixed" SELECT g, (ARRAY['Open', 'open ', 'CLOSED', NULL])[1 + g % 4], (ARRAY['a', ' a'])[1 + g % 2], (ARRAY['Van', 'van', 'car'])[1 + g % 3],
       (ARRAY['x', 'y', 'z'])[1 + g % 3], 'same', g % 5, date '2024-01-01' + g % 3, g % 2 = 0, (ARRAY['ok', 'Ok', 'bad'])[1 + g % 3]::mood, (ARRAY['A', 'a'])[1 + g % 2],
       (ARRAY['{}', '[]'])[1 + g % 2]::json, (ARRAY['v', 'V'])[1 + g % 2] || g % 60, repeat((ARRAY['l', 'L'])[1 + g % 2], 40), (ARRAY['s', 'S'])[1 + g % 2]
     FROM generate_series(1, 600) AS g;
     ANALYZE "Mixed"`,
  );
  const { found, sent } = await searched(url, { hide: ["Mixed.secret"], tables: ["Mixed"] });
  assert.deepEqual(found, ["Mixed.orderState", "Mixed.spaces", "Mixed.kinds"]);
  assert.equal(sent.length, 1, "one statement for the table");
  for (const name of ["code", "day", "yes", "feeling", "ci", "many", "long", "secret", "one"]) assert.ok(!sent[0]!.sql.includes(`"${name}"`), `${name} is not read:\n${sent[0]!.sql}`);
  assert.ok(sent[0]!.rows.every((row) => Object.values(row).every((value) => /^\d+$/.test(String(value)))), "only counts leave the database");
});

test("the search reads a relation as its statistics were read, partition by partition, and none with nothing to read", LIMIT, async (t) => {
  const { url } = await copyWith(
    t,
    // One spelling lives in the smallest partition alone, which a sample taken through the parent can miss.
    `CREATE TABLE parts (id integer, y integer, state text) PARTITION BY RANGE (y);
     CREATE TABLE parts_1 PARTITION OF parts FOR VALUES FROM (1) TO (2);
     CREATE TABLE parts_2 PARTITION OF parts FOR VALUES FROM (2) TO (3);
     INSERT INTO parts SELECT g, 1, (ARRAY['new', 'old'])[1 + g % 2] FROM generate_series(1, 3000) g;
     INSERT INTO parts SELECT g, 2, 'New' FROM generate_series(1, 20) g;
     ANALYZE parts;
     CREATE VIEW parts_seen AS SELECT id, state FROM parts;
     CREATE MATERIALIZED VIEW parts_never AS SELECT id, state FROM parts WITH NO DATA;
     CREATE TABLE no_rows (state text);
     ANALYZE no_rows`,
  );
  // A seed whose sample of the table as one leaves the small partition's only page out, as two in three do.
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const missing = await client
    .query(Array.from({ length: 40 }, (_, i) => `SELECT ${i + 1} AS seed WHERE NOT EXISTS (SELECT 1 FROM parts TABLESAMPLE SYSTEM (33) REPEATABLE (${i + 1}) WHERE y = 2)`).join(" UNION ALL "))
    .finally(() => client.end());
  assert.ok(missing.rows.length > 0, "forty seeds and none leaves it out");
  const { found, sent } = await searched(url, { tables: ["parts", "parts_seen", "parts_never", "no_rows"], cfg: { sampleRows: 1010, sampleSeed: Number(missing.rows[0]!.seed) } });
  // Of the view only its first rows are read, as anywhere, and they hold two spellings of two values.
  assert.deepEqual(found, ["parts.state"], "in the partition, which a sample of the table reads whole");
  assert.ok(!sent.some(({ sql }) => /parts_never|no_rows/.test(sql)), "nothing to read, or nothing that can be");
});

test("the search claims nothing of a relation that row level security filters: the rows this role reads are not all its rows", LIMIT, async () => {
  // tickets holds 300 rows, of which the policy shows this role none; the owner sees them all.
  const url = FIXTURE_URL.replace(/\/\/[^@]*@/, "//tenant_blind:tenant_blind@").replace(/\/[^/]+$/, "/rls");
  const db = await connect(url, { ...config, warn: () => {} });
  try {
    const catalog = await readCatalog(db);
    const { tables } = await extract(db, config, catalog, { samples: false, reveal: new Set() });
    const filtered = tables.filter((r) => r.rowSecurity);
    assert.ok(filtered.length > 0, "the role is filtered");
    // As if a policy let it read some rows, and those spelled a value in two ways.
    const some = filtered.map((r) => ({ ...r, columns: r.columns.map((c) => ({ ...c, type: "text", visible: true, distinct: 2, maxLength: 5 })) }));
    const none: Db = { ...db, query: async (sql) => assert.fail(`nothing is read: ${sql}`) };
    assert.deepEqual(await inconsistentColumns(none, config, catalog, some), []);
  } finally {
    await db.close();
  }
});

test("the budget goes to the claims first, and a search it cuts short claims nothing", LIMIT, async () => {
  const spent = { ok: false as const, reason: "budget" as const, message: "time budget exhausted" };
  const db = await connect(FIXTURE_URL, { ...config, warn: () => {} });
  try {
    const catalog = await readCatalog(db);
    const { tables } = await extract(db, config, catalog, { samples: false, reveal: new Set() });
    /** The search with the answer given to the first statement, and the database's to any other: what it found, and how many it sent. */
    const search = async (first?: QueryResult) => {
      let asked = 0;
      const answering: Db = { ...db, query: async (sql, params) => ((asked += 1) === 1 && first ? first : db.query(sql, params)) };
      const found = await inconsistentColumns(answering, config, catalog, tables);
      return { asked, found: found.map((s) => s.column) };
    };
    const whole = await search();
    assert.ok(whole.asked > 2 && whole.found.includes("status"), JSON.stringify(whole));
    assert.deepEqual(await search(spent), { asked: 1, found: [] }, "once it is spent no other table is asked for");
    const denied = await search({ ok: false, reason: "error", message: "permission denied for table orders", sqlState: "42501" });
    assert.equal(denied.asked, whole.asked, "but one table that fails keeps no other from being searched");
  } finally {
    await db.close();
  }
});

test("a column a model named already is claimed once, with its words; and one it named that the search does not find stays rejected", LIMIT, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-spellings-"));
  const suspicion = (tables: string[], column: string, detail: string) => ({ kind: "inconsistent_values", tables, column, detail });
  writeFileSync(join(cwd, "claims.json"), JSON.stringify({ suspicions: [suspicion(["orders"], "status", "the view normalizes it"), suspicion(["customers"], "country", "perhaps")] }));
  const { verified, file } = await keyless(FIXTURE_URL, { claims: "claims.json", cwd });
  assert.deepEqual(verified.claims.suspicions.map((s) => [s.tables[0], s.column, s.detail]), [["orders", "status", "the view normalizes it"], ["customers", "country", "perhaps"]]);
  assert.equal(verified.verdicts["suspicion:inconsistent_values:customers.country"]!.status, "rejected");
  assert.match(file("tables/orders.md"), /collisions 2\. Compare with lower\(btrim\(status\)\)\. the view normalizes it \(inferred\)$/m);
});

test("A3 check measures a column found this way again, with no model, and calls it improved once its spellings are one", LIMIT, async (t) => {
  const copy = await copyOfFixture(t);
  const { cwd } = await keyless(copy.url);
  const check = async () => {
    const err: string[] = [];
    const code = await runCheck({ url: copy.url, snapshot: "context/snapshot.json", failOn: "regression", json: false, flags: {}, cwd, env: {}, out: () => {}, err: (l) => err.push(l) });
    return { code, err };
  };
  const same = await check();
  assert.equal(same.code, 0, same.err.join("\n"));
  assert.match(same.err.at(-1)!, /: 4 unchanged$/, "the three declared joins, and the column");
  await copy.sql("UPDATE orders SET status = lower(btrim(status))");
  const fixed = await check();
  assert.ok(fixed.err.includes("improved suspicion:inconsistent_values:orders.status: confirmed -> rejected"), fixed.err.join("\n"));
});

// Foreign keys over more than one column, measured whole, over test/fixtures/composite.sql, whose header gives every
// number. Up to 0.4.5 a key was a pair of single columns everywhere, so a broken two-column reference was measured as
// two confirmed joins and passed `check`; these tests pin the tuple, and that a single-column join did not move.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remeasure } from "../src/check.js";
import { run } from "../src/cli.js";
import { config } from "../src/config.js";
import { tools } from "../src/mcp.js";
import { connect } from "../src/safety.js";
import { parseSnapshot, readSnapshot } from "../src/snapshot.js";
import { relationshipId, type Relationship, type Snapshot, type Verified } from "../src/schemas.js";
import { fakeModel } from "./canned.js";
import { copyOfFixture } from "./copies.js";

const FIXTURE_URL = process.env.DATABASE_URL ?? "postgres://dbtruth:dbtruth@localhost:54329/fixture";
const urlOf = (database: string) => FIXTURE_URL.replace(/\/[^/]+$/, `/${database}`);
const COMPOSITE_URL = urlOf("composite");
const SNAPSHOT = "context/snapshot.json";
const CANARY = /canary-pii/i;
const LIMIT = { timeout: 60_000 };

/** A claim over one or more columns on each side, as prompt A may now word it. */
function claim(fromTable: string, from: string | string[], toTable: string, to: string | string[], basis: Relationship["basis"] = "inferred"): Relationship {
  return { from: { table: fromTable, column: from }, to: { table: toTable, column: to }, basis, confidence: 0.9, reason: "the columns are named alike" };
}

// The broken two-column reference, and the two single columns it is made of, each of which matches every row.
const pair = claim("visits", ["country", "region_code"], "regions", ["country", "code"]);
const country = claim("visits", "country", "regions", "country");
const code = claim("visits", "region_code", "regions", "code");
// The control: the server enforces this one, so it cannot be broken.
const declared = claim("offices", ["country", "region_code"], "regions", ["country", "code"], "stated");
const CLAIMS = { relationships: [pair, country, code, declared] };

/** An offline full run on url, the model replying claims: the analysis, what it printed and sent, and its snapshot. */
async function offline(url: string, claims: object) {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-composite-"));
  const out: string[] = [];
  const err: string[] = [];
  const { transport, requests } = fakeModel(claims);
  const code = await run({ url, samples: true, reveal: [], json: true, flags: {}, cwd, env: {}, out: (l) => out.push(l), err: (l) => err.push(l) }, { transport });
  assert.notEqual(code, 1, err.join("\n"));
  const snapshot = readSnapshot(cwd, SNAPSHOT);
  if (typeof snapshot === "string") assert.fail(snapshot);
  return { verified: JSON.parse(out.join("\n")) as Verified, err, requests, cwd, snapshot, file: (n: string) => readFileSync(join(cwd, "context", n), "utf8") };
}

/** The numbers named, and no others. */
const pick = (numbers: Record<string, number>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, numbers[k]]));
const NUMBERS = ["total", "hits", "orphans", "hit", "nulls"];

test("A1 a two-column reference is measured whole: broken where each column alone matches every row", LIMIT, async () => {
  const { verified } = await offline(COMPOSITE_URL, CLAIMS);
  const measured = (r: Relationship) => {
    const v = verified.verdicts[relationshipId(r)]!;
    return [v.status, pick(v.measurement.numbers, NUMBERS)];
  };

  // The whole key: 75 of the 100 rows with neither column null, 25 orphans, and the 10 null rows left out.
  assert.deepEqual(measured(pair), ["broken", { total: 100, hits: 75, orphans: 25, hit: 0.75, nulls: 10 }]);
  // Each column on its own matches every row, which is why measuring them apart hid the break.
  assert.deepEqual(measured(country), ["confirmed", { total: 110, hits: 110, orphans: 0, hit: 1, nulls: 0 }]);
  assert.deepEqual(measured(code), ["confirmed", { total: 100, hits: 100, orphans: 0, hit: 1, nulls: 10 }]);
  // A declared composite key cannot be broken while the server enforces it.
  assert.deepEqual(measured(declared), ["confirmed", { total: 40, hits: 40, orphans: 0, hit: 1, nulls: 0 }]);
});

test("A1 the composite id lists its columns, and the query it carries reruns to the same numbers (R7)", LIMIT, async () => {
  const { verified } = await offline(COMPOSITE_URL, CLAIMS);
  assert.equal(relationshipId(pair), "relationship:visits.(country,region_code)->regions.(country,code)");
  assert.equal(relationshipId(country), "relationship:visits.country->regions.country", "one column is spelled as it always was");

  const { query, numbers } = verified.verdicts[relationshipId(pair)]!.measurement;
  const db = await connect(COMPOSITE_URL, config);
  try {
    const again = await db.query(query);
    assert.ok(again.ok, `the query a human would rerun must run: ${again.ok ? "" : again.message}\n${query}`);
    const row = again.rows[0]!;
    assert.deepEqual(
      { total: Number(row.total), orphans: Number(row.orphans), nulls: Number(row.nulls) },
      { total: numbers.total, orphans: numbers.orphans, nulls: numbers.nulls },
      `rerunning the stored query gave other numbers:\n${query}`,
    );
  } finally {
    await db.close();
  }
});

test("A1 a row with a null in any key column is not an orphan, as a null single column is not", LIMIT, async () => {
  const { verified } = await offline(COMPOSITE_URL, CLAIMS);
  const n = verified.verdicts[relationshipId(pair)]!.measurement.numbers;
  assert.equal(n.nulls, 10, "the 10 rows with no region_code");
  assert.equal(n.total, 100, "and they are not among the rows tested");
  assert.equal(n.orphans, 25, "so they are not counted as orphans either (MATCH SIMPLE)");
});

test("A1 the written files and the model's input name the whole key, and carry no hidden value", LIMIT, async () => {
  const { file, requests, verified } = await offline(COMPOSITE_URL, CLAIMS);
  const visits = file("tables/visits.md");
  assert.match(visits, /visits\.\(country, region_code\) -> regions\.\(country, code\)/, visits);
  assert.match(visits, /\*\*BROKEN\*\*/, visits);
  // Prompt A is given the key whole, not one entry per column.
  const sent = JSON.parse(JSON.parse(requests[0]!).messages[0].content) as { tables: { name: string; foreignKeys: unknown[] }[] };
  const offices = sent.tables.find((t) => t.name === "offices")!;
  assert.deepEqual(offices.foreignKeys, [{ columns: ["country", "region_code"], refTable: "regions", refColumns: ["country", "code"] }]);
  for (const text of [...requests, JSON.stringify(verified), visits, file("README.md")]) assert.doesNotMatch(text, CANARY);
});

test("a declared key claimed with its columns in another order is that key: measured once, and not again beside the claim", LIMIT, async () => {
  const turned = claim("offices", ["region_code", "country"], "regions", ["code", "country"]);
  const { snapshot, err, file } = await offline(COMPOSITE_URL, { relationships: [turned] });
  assert.match(err.find((l) => l.startsWith("contextualize: "))!, / 1 claims to test/);
  assert.deepEqual(snapshot.claims.relationships.map((r) => [relationshipId(r), r.basis]), [[relationshipId(turned), "stated"]]);
  assert.equal(file("tables/offices.md").match(/ -> regions\./g)?.length, 1, file("tables/offices.md"));
  // Its columns crossed over, a claim is another join, which no key declares; the key is measured beside it.
  const crossed = claim("offices", ["country", "region_code"], "regions", ["code", "country"]);
  const both = await offline(COMPOSITE_URL, { relationships: [crossed] });
  assert.deepEqual(both.snapshot.claims.relationships.map((r) => [relationshipId(r), r.basis]).sort(), [[relationshipId(crossed), "inferred"], [relationshipId(declared), "stated"]].sort());
});

test("A2 check reports a two-column relationship that breaks after the snapshot", LIMIT, async (t) => {
  const copy = await copyOfFixture(t, "composite_template");
  // The snapshot is taken while the server still enforces the declared key, so it is confirmed at 40 of 40.
  const { snapshot } = await offline(copy.url, { relationships: [declared] });
  const id = relationshipId(declared);
  assert.equal(snapshot.verdicts[id]!.status, "confirmed");

  // Then the key goes and ten rows arrive whose country and code both exist, and whose pairs do not: 40 of 50 match,
  // which is under join.confirmed and over join.broken. Each column alone still matches every row.
  await copy.sql("ALTER TABLE offices DROP CONSTRAINT offices_country_region_code_fkey");
  await copy.sql("INSERT INTO offices (id, country, region_code) SELECT 900 + i, 'AT', 10 + i FROM generate_series(1, 10) AS i");

  const db = await connect(copy.url, config);
  try {
    const report = await remeasure(db, config, snapshot);
    const item = report.claims.find((c) => c.id === id)!;
    assert.deepEqual([item.before, item.after.status], ["confirmed", "broken"], JSON.stringify(item));
    assert.equal(item.class, "regression");
    assert.deepEqual(item.after.measurement.numbers.total, 50);
    assert.deepEqual(item.after.measurement.numbers.hits, 40);
    assert.deepEqual(
      report.claims.filter((c) => c.class === "regression").map((c) => c.id),
      [id],
      "and it is the only regression",
    );
  } finally {
    await db.close();
  }
});

test("A3 a single-column relationship's id, query and numbers did not move", LIMIT, async () => {
  // The fixture's own broken join, the one the README quotes, measured through the generalized code.
  const single = { from: { table: "orders", column: "customer_id" }, to: { table: "customers", column: "id" }, basis: "inferred", confidence: 0.8, reason: "name" } satisfies Relationship;
  const { verified } = await offline(FIXTURE_URL, { relationships: [single] });
  const id = relationshipId(single);
  assert.equal(id, "relationship:orders.customer_id->customers.id");
  const { status, measurement } = verified.verdicts[id]!;
  assert.equal(status, "broken");
  assert.deepEqual(pick(measurement.numbers, NUMBERS), { total: 500, hits: 440, orphans: 60, hit: 0.88, nulls: 0 });
  // The statement a single column produces, word for word what a single-column key produces without this task: one
  // value kept as v, counted by count(f.v), and looked up by the plain NOT EXISTS, with no FILTER over a column list
  // and no vN anywhere. Generalizing the key to a list of columns must leave a key of one exactly as it was.
  assert.match(
    measurement.query,
    /^WITH f AS MATERIALIZED \(SELECT s\."customer_id" AS v FROM .* s\)\nSELECT count\(f\.v\) AS total, count\(\*\) - count\(f\.v\) AS nulls,\n {7}\(SELECT count\(\*\) FROM f o WHERE o\.v IS NOT NULL AND NOT EXISTS \(SELECT 1 FROM "public"\."customers" t WHERE t\."id" = o\.v\)\) AS orphans/,
    measurement.query,
  );
  assert.doesNotMatch(measurement.query, /\bv0\b|FILTER \(WHERE f\.v0/, "a key of one column is not spelled as a list of one");
  assert.deepEqual(pick(measurement.numbers, ["orphansAbove", "orphansBelow"]), { orphansAbove: 60, orphansBelow: 0 }, "and it is still weighed by where its orphans fall");
});

test("A3 a snapshot written by 0.4.x checks unchanged, fingerprint included", LIMIT, async () => {
  const text = readFileSync(new URL("./fixtures/snapshot-0.4.json", import.meta.url), "utf8");
  const parsed = parseSnapshot(text, "test/fixtures/snapshot-0.4.json");
  if (typeof parsed === "string") assert.fail(`the 0.4 snapshot no longer parses: ${parsed}`);
  const before: Snapshot = parsed;
  assert.ok(
    before.claims.relationships.every((r) => typeof r.from.column === "string"),
    "the fixture file must hold the old spelling, one column as a bare string",
  );

  const db = await connect(FIXTURE_URL, config);
  try {
    const report = await remeasure(db, config, before);
    assert.equal(report.schemaChanged, false, "a schema with no composite key fingerprints as it did");
    assert.deepEqual(
      report.claims.filter((c) => c.class !== "unchanged").map((c) => [c.id, c.class]),
      [],
      "every claim the 0.4 snapshot holds measures to the status it stored",
    );
  } finally {
    await db.close();
  }
});

test("A4 measure_join measures a column list, and refuses one that does not line up", LIMIT, async () => {
  const handlers = tools(mkdtempSync(join(tmpdir(), "dbtruth-composite-mcp-")), async () => ({ db: await connect(COMPOSITE_URL, config), cfg: config }));
  const ask = async (join: Record<string, unknown>) => {
    const reply = await handlers.measureJoin(join as never);
    return { text: reply.content.map((c) => c.text).join("\n"), isError: reply.isError === true };
  };
  try {
    const whole = await ask({ from_table: "visits", from_column: ["country", "region_code"], to_table: "regions", to_column: ["country", "code"] });
    assert.equal(whole.isError, false, whole.text);
    assert.match(whole.text, /visits\.\(country, region_code\) -> regions\.\(country, code\)/, whole.text);
    assert.match(whole.text, /75\.0% match \(75 of 100 sampled\), 25 orphans/, whole.text);

    const uneven = await ask({ from_table: "visits", from_column: ["country", "region_code"], to_table: "regions", to_column: ["country"] });
    assert.equal(uneven.isError, true, uneven.text);
    assert.match(uneven.text, /from_column names 2 columns and to_column 1 column: a key points at one over the same number/, uneven.text);

    const nope = await ask({ from_table: "visits", from_column: ["country", "nope"], to_table: "regions", to_column: ["country", "code"] });
    assert.equal(nope.isError, true, nope.text);
    assert.match(nope.text, /visits\.nope/, nope.text);

    const empty = await ask({ from_table: "visits", from_column: [], to_table: "regions", to_column: [] });
    assert.equal(empty.isError, true, empty.text);
    assert.match(empty.text, /each name at least one column/, empty.text);

    // One column still answers exactly as it did, whether it is given bare or as a list of one.
    for (const one of ["country", ["country"]]) {
      const single = await ask({ from_table: "visits", from_column: one, to_table: "regions", to_column: one });
      assert.equal(single.isError, false, single.text);
      assert.match(single.text, /^visits\.country -> regions\.country: confirmed, 100\.0% of 110 sampled rows match \(inferred\)\./m, single.text);
    }
    for (const reply of [whole, uneven, nope, empty]) assert.doesNotMatch(reply.text, CANARY);
  } finally {
    await handlers.close();
  }
});

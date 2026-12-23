// A partition tree whose leaves differ wildly in size, over test/fixtures/skew.sql, whose header gives every number.
// One sampled percentage derived from the parent's total is pushed down to every leaf, and TABLESAMPLE SYSTEM picks
// whole pages, so a leaf of one page returns all of its rows or none. Before T8.8 seven of the seeds 1 to 10 returned
// none and the anomaly that lives only in that leaf was reported clean.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli.js";
import { config } from "../src/config.js";
import { extract, leafIndex, readCatalog } from "../src/extract.js";
import { connect, sampleSource } from "../src/safety.js";
import type { Column } from "../src/schemas.js";
import { fakeModel } from "./canned.js";

const FIXTURE_URL = process.env.DATABASE_URL ?? "postgres://dbtruth:dbtruth@localhost:54329/fixture";
const SKEW_URL = FIXTURE_URL.replace(/\/[^/]+$/, "/skew");
const LIMIT = { timeout: 120_000 };

/** The status column of the events tree, profiled with this seed. */
async function statusAtSeed(sampleSeed: number): Promise<Column> {
  const cfg = { ...config, sampleSeed };
  const db = await connect(SKEW_URL, cfg);
  try {
    const e = await extract(db, cfg, await readCatalog(db), { samples: true, reveal: new Set() });
    const events = e.tables.find((t) => t.name === "events");
    assert.ok(events, "the partitioned parent stands for its leaves");
    return events.columns.find((c) => c.name === "status")!;
  } finally {
    await db.close();
  }
}

test("A1 the anomaly in a one-page partition is seen at every seed, not won on a page lottery", LIMIT, async () => {
  const seen: number[] = [];
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    const status = await statusAtSeed(seed);
    seen.push(status.distinct);
    assert.deepEqual(
      [...(status.values ?? [])].sort(),
      ["SHIPPED", "shipped"],
      `seed ${seed}: the small leaf holds the only SHIPPED, and a sample that misses it reports the column clean`,
    );
  }
  assert.deepEqual(seen, Array(10).fill(2), `distinct values of status by seed: ${seen.join(" ")}`);
});

test("A1 the big leaf is still sampled rather than read whole, so the fix did not become a full scan", LIMIT, async () => {
  const cfg = { ...config, sampleSeed: 1 };
  const db = await connect(SKEW_URL, cfg);
  try {
    const catalog = await readCatalog(db);
    const e = await extract(db, cfg, catalog, { samples: true, reveal: new Set() });
    const events = e.tables.find((t) => t.name === "events")!;
    assert.equal(events.estimateSource, "partitions", "sized from its leaves, as before");
    assert.deepEqual(events.partitions, { count: 2, withLocalForeignKeys: 0 });

    // The statement the real catalog produces for this tree: the one-page leaf whole, the 1,274-page leaf sampled.
    const leaves = leafIndex(catalog)(events);
    assert.equal(leaves?.length, 2, "both leaves are in the catalog");
    const sql = sampleSource({ ...events }, cfg, true, "system", leaves);
    assert.match(sql, /SELECT \* FROM "public"\."events_2026"\s+UNION ALL/, sql);
    assert.match(sql, /"public"\."events_2025" TABLESAMPLE SYSTEM \(24\.99\)/, `the big leaf is sampled, not scanned:\n${sql}`);
    assert.doesNotMatch(sql, /"public"\."events_2025"\s+UNION ALL|"public"\."events_2025"\) s /, "and never read whole");
  } finally {
    await db.close();
  }
});

// ---------- the chosen statement, over leaf lists given by hand ----------

const parent = { schema: "public", name: "events", rowEstimate: 200_050 };
const leaf = (name: string, pages: number) => ({ schema: "public", name, pages });

test("A3 a leaf at or under the page threshold is read whole, and comes before the sampled leaves", () => {
  const sql = sampleSource(parent, config, true, "system", [leaf("events_2025", 1274), leaf("events_2026", 1)]);
  assert.match(sql, /SELECT \* FROM "public"\."events_2026"\s+UNION ALL/, `the small leaf is read whole and first:\n${sql}`);
  assert.match(sql, /"public"\."events_2025" TABLESAMPLE SYSTEM \(24\.99\) REPEATABLE \(1\)/, sql);
  assert.doesNotMatch(sql, /"public"\."events_2026" TABLESAMPLE/, "the small leaf is not sampled at all");
  assert.ok(sql.indexOf("events_2026") < sql.indexOf("events_2025"), `whole leaves first, so a LIMIT cuts the sampled share:\n${sql}`);
  assert.match(sql, new RegExp(`LIMIT ${config.sampleRows * config.sampleOversample}\\)$`), sql);
});

test("A3 the threshold is the leaf's own pages: one above it is sampled at the parent's percentage", () => {
  const just = config.sampleWholeLeafMaxPages;
  // Beside a leaf that holds nearly all of the tree, as the bound on what small leaves may hold together (T15.7) is of its rows.
  const sql = sampleSource(parent, config, true, "system", [leaf("small", just), leaf("big", just + 1), leaf("bulk", 5000)]);
  assert.doesNotMatch(sql, /"public"\."small" TABLESAMPLE/, `${just} pages is read whole:\n${sql}`);
  assert.match(sql, /"public"\."big" TABLESAMPLE SYSTEM/, `${just + 1} pages is sampled:\n${sql}`);
});

test("A3 a leaf the catalog could not size counts as small and is read whole", () => {
  const sql = sampleSource(parent, config, true, "system", [leaf("unsized", 0), leaf("big", 5000)]);
  assert.doesNotMatch(sql, /"public"\."unsized" TABLESAMPLE/, sql);
  assert.match(sql, /"public"\."big" TABLESAMPLE SYSTEM/, sql);
});

test("A4 a tree over the branch cap is sampled over the parent, as before", () => {
  const many = Array.from({ length: config.sampleMaxLeafBranches + 1 }, (_, i) => leaf(`p${i}`, 1));
  const sql = sampleSource(parent, config, true, "system", many);
  assert.equal(sql, sampleSource(parent, config), "one statement over the parent, not a thousand branches");
  assert.doesNotMatch(sql, /UNION ALL/, sql);
});

test("A2 a plain relation's statement is byte for byte what it was, with leaves or without", () => {
  const plain = { schema: "public", name: "big", rowEstimate: 200_000 };
  const expected = `(SELECT * FROM "public"."big" TABLESAMPLE SYSTEM (25) REPEATABLE (${config.sampleSeed}) LIMIT ${config.sampleRows * config.sampleOversample})`;
  assert.equal(sampleSource(plain, config), expected, "no leaves: unchanged");
  assert.equal(sampleSource(plain, config, true, "system", []), expected, "an empty leaf list is the same as none");
  assert.equal(sampleSource(plain, config, true, "system", undefined), expected, "and so is undefined");
  // A relation no larger than the sample is read whole, leaves or not: nothing is sampled, so nothing is gambled.
  const small = { ...plain, rowEstimate: config.sampleRows };
  const whole = `(SELECT * FROM "public"."big" LIMIT ${config.sampleRows})`;
  assert.equal(sampleSource(small, config, true, "system", [leaf("a", 1), leaf("b", 2)]), whole, "every leaf small means the tree is small");
  assert.equal(sampleSource(plain, config, false, "system", [leaf("a", 1)]), whole, "the plain form on request ignores leaves");
});

test("A5 no leaf is described as a relation, though the statement that sampled it names it", LIMIT, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-skew-"));
  const { transport, requests } = fakeModel({
    relationships: [],
    suspicions: [{ kind: "inconsistent_values", tables: ["events"], column: "status", detail: "shipped / SHIPPED" }],
  });
  const out: string[] = [];
  const code = await run(
    { url: SKEW_URL, samples: true, reveal: [], json: true, flags: {}, cwd, env: {}, out: (l) => out.push(l), err: () => {} },
    { transport },
  );
  assert.equal(code, 2, "the casing the small leaf holds is a confirmed finding");

  // The model is shown the tree as one relation, as it has been since 0.1.1: a leaf is not a table it can query.
  const sent = JSON.parse(JSON.parse(requests[0]!).messages[0].content) as { tables: { name: string }[] };
  assert.deepEqual(sent.tables.map((t) => t.name), ["events"], "one relation, not its leaves");
  for (const leaf of ["events_2025", "events_2026"]) assert.doesNotMatch(requests[0]!, new RegExp(leaf), `${leaf} must not reach the model`);

  // Nor is a leaf one of the relations the snapshot lists, which is what check compares and the fingerprint is taken over.
  const snapshot = JSON.parse(readFileSync(join(cwd, "context", "snapshot.json"), "utf8")) as {
    schema: { relations: { name: string }[] };
    verdicts: Record<string, { measurement: { query: string } }>;
  };
  assert.deepEqual(snapshot.schema.relations.map((r) => r.name), ["events"], "one relation in the snapshot too");

  // The query a verdict carries does name them: it is the statement that ran, and a human reruns it as it stands.
  const query = Object.values(snapshot.verdicts)[0]!.measurement.query;
  assert.match(query, /"public"\."events_2026"/, `the stored query is the one that was run:\n${query}`);
  assert.match(query, /UNION ALL/, query);
});

// How a join's orphans are counted on a sample: only the source is sampled, row by row, and each sampled value is looked
// up in the whole target with a plain NOT EXISTS. Measured on a copy of the fixture with tables of its own, larger than
// the sample, so that both TABLESAMPLE and the target's size matter.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { config, type Config } from "../src/config.js";
import { extract, readCatalog } from "../src/extract.js";
import { connect, type Db } from "../src/safety.js";
import type { Claims, Measurement, Relationship } from "../src/schemas.js";
import { verify } from "../src/verify.js";
import { copyOfFixture } from "./copies.js";

const LIMIT = { timeout: 120_000 };
const SAMPLE_ROWS = 2_000;
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

// 20,000 parents, keyed and as a plain column without an index. 200,000 children in file order: the first 180,000 point
// at a parent, the last 20,000, one bad import, all sit together on the table's last pages and point at none, so 90% of
// the children match. 50,000 kids all point at a parent.
const TABLES = `
CREATE TABLE o_parents (id integer PRIMARY KEY);
INSERT INTO o_parents SELECT g FROM generate_series(1, 20000) g;
CREATE TABLE o_parents_plain (id integer);
INSERT INTO o_parents_plain SELECT g FROM generate_series(1, 20000) g;
CREATE TABLE o_children (id integer, parent_id integer);
INSERT INTO o_children SELECT g, CASE WHEN g <= 180000 THEN 1 + g % 20000 ELSE 900000 + g END FROM generate_series(1, 200000) g;
CREATE TABLE o_kids (id integer, parent_id integer);
INSERT INTO o_kids SELECT g, 1 + (g * 7919) % 20000 FROM generate_series(1, 50000) g;
ANALYZE o_parents, o_parents_plain, o_children, o_kids;`;

function claim(table: string, to: string): Relationship {
  return { from: { table, column: "parent_id" }, to: { table: to, column: "id" }, basis: "inferred", confidence: 0.8, reason: "named like it" };
}

const claims = (...relationships: Relationship[]): Claims => ({ entities: [], tables: [], relationships, suspicions: [], questions: [] });

/** A copy of the fixture with the tables above, and a way to measure claims on it with a seed and a sample method. */
async function database(t: TestContext): Promise<(c: Claims, seed: number, method?: Config["joinSampleMethod"]) => Promise<Measurement[]>> {
  const copy = await copyOfFixture(t);
  await copy.sql(TABLES);
  return async (c, seed, method = config.joinSampleMethod) => {
    const cfg: Config = { ...config, sampleRows: SAMPLE_ROWS, sampleSeed: seed, joinSampleMethod: method };
    const db: Db = await connect(copy.url, cfg);
    try {
      const catalog = await readCatalog(db);
      const extracted = await extract(db, cfg, catalog, { samples: false, reveal: new Set() });
      return await verify(db, cfg, extracted, c, async () => [], () => undefined);
    } finally {
      await db.close();
    }
  };
}

test("orphans that sit together on disk give about the same hit rate under every seed, keyed target or not", LIMIT, async (t) => {
  const measure = await database(t);
  const keyed = claim("o_children", "o_parents");
  const plain = claim("o_children", "o_parents_plain");
  const rates: number[] = [];
  for (const seed of SEEDS) {
    const [a, b] = await measure(claims(keyed, plain), seed);
    assert.equal(a?.skipped, undefined, `skipped: ${a?.skipped}`);
    assert.match(a!.query, /TABLESAMPLE BERNOULLI \([\d.]+\) REPEATABLE \(\d+\)/, "each row is kept or not on its own");
    assert.deepEqual(pick(b!.numbers), pick(a!.numbers), "the same rows, and the same count with or without an index on the target");
    rates.push(a!.numbers.hit!);
  }
  const spread = Math.max(...rates) - Math.min(...rates);
  const far = rates.filter((rate) => Math.abs(rate - 0.9) > 0.05);
  assert.deepEqual(far, [], `every seed within 0.05 of the true 0.9; hit rates by seed: ${rates.map((r) => r.toFixed(3)).join(", ")}`);
  assert.ok(spread < 0.06, `the hit rate moved ${spread.toFixed(3)} between seeds: ${rates.map((r) => r.toFixed(3)).join(", ")}`);
});

test("only the source is sampled: a target larger than the sample still holds every value its rows point at", LIMIT, async (t) => {
  const measure = await database(t);
  const [keyed, plain] = await measure(claims(claim("o_kids", "o_parents"), claim("o_kids", "o_parents_plain")), 1);
  for (const m of [keyed!, plain!]) {
    assert.equal(m.skipped, undefined, `skipped: ${m.skipped}`);
    assert.ok(m.numbers.total! > 0 && m.numbers.total! < 50_000, `${m.numbers.total} kids sampled`);
    assert.equal(m.numbers.orphans, 0, `${m.numbers.orphans} of ${m.numbers.total} counted orphans: ${m.query}`);
    assert.equal(m.numbers.hit, 1);
    assert.match(m.query, /NOT EXISTS \(SELECT 1 FROM "public"\."o_parents(_plain)?" t WHERE t\."id" = o\.v\)/, "a plain NOT EXISTS against the whole target");
    assert.doesNotMatch(m.query, /"o_parents(_plain)?" (TABLESAMPLE|LIMIT)/, "the target is never sampled");
  }
});

/** Of a measurement's numbers, those every join has, so a keyed one compares with one that has no ends. */
function pick(n: Record<string, number>): Record<string, number> {
  const { total, hits, orphans, hit, nulls } = n;
  return { total: total!, hits: hits!, orphans: orphans!, hit: hit!, nulls: nulls! };
}

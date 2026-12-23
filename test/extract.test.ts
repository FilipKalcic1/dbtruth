import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../src/config.js";
import { estimateRows, extract, fitToContext, integerKeys, isCategorical, readCatalog, type Catalog, type Size } from "../src/extract.js";
import type { Db, QueryResult, Row } from "../src/safety.js";
import type { Extract, Table } from "../src/schemas.js";
import { deadTableQuery } from "../src/verify.js";

test("categorical means few, short, and repeating values, whatever the type", () => {
  assert.equal(isCategorical({ nonNull: 250, distinct: 4, maxLength: 2 }, config), true, "country codes");
  assert.equal(isCategorical({ nonNull: 40, distinct: 40, maxLength: 17 }, config), false, "40 emails in a 40-row table: every row distinct, an identifier");
  assert.equal(isCategorical({ nonNull: 40, distinct: 3, maxLength: 9 }, config), true, "three statuses in a 40-row table");
  assert.equal(isCategorical({ nonNull: 0, distinct: 0, maxLength: 0 }, config), false, "an empty sample proves nothing, so nothing is shown");
  assert.equal(isCategorical({ nonNull: 250, distinct: 1, maxLength: 32 }, config), false, "a constant 32-character value is a secret, not a category");
  assert.equal(isCategorical({ nonNull: 250, distinct: 51, maxLength: 5 }, config), false, "one over the distinct limit");
  assert.equal(isCategorical({ nonNull: 1, distinct: 1, maxLength: 5 }, config), false, "a single row repeats nothing");
});

test("values must repeat in earnest: at least categoricalMinRowsPerValue sampled rows per distinct value on average", () => {
  assert.equal(config.categoricalMinRowsPerValue, 2);
  assert.equal(isCategorical({ nonNull: 25, distinct: 24, maxLength: 10 }, config), false, "25 employees, two sharing a first name: one repeat does not make the names a category");
  assert.equal(isCategorical({ nonNull: 25, distinct: 13, maxLength: 10 }, config), false, "26 rows would be needed for 13 values");
  assert.equal(isCategorical({ nonNull: 25, distinct: 12, maxLength: 10 }, config), true, "12 values over 25 rows: each on two rows on average");
  assert.equal(isCategorical({ nonNull: 25, distinct: 3, maxLength: 9 }, config), true, "three statuses in a 25-row table");
  assert.equal(isCategorical({ nonNull: 25, distinct: 24, maxLength: 10 }, { ...config, categoricalMinRowsPerValue: 1 }), true, "at 1 the rule is the old one: a single repeat is enough");
  assert.equal(isCategorical({ nonNull: 25, distinct: 5, maxLength: 10 }, { ...config, categoricalMinRowsPerValue: 6 }), false, "30 rows would be needed at 6 per value");
});

test("a column shown for its key, or revealed, lists its values only when they repeat as the rule asks, by its own non-null count", async () => {
  // The catalog: one table of 100 rows keyed by id, whose 40 non-null ids are all different (the other rows hold null).
  const replies: Row[][] = [
    [relation(1, "t", 100, 1)],
    [{ oid: 1, attnum: 1, name: "id", type: "integer", nullable: true, comment: null, non_text: true }],
    [{ oid: 1, contype: "p", conkey: [1], refoid: 0, confkey: null, local: true }],
  ];
  const asked: string[] = [];
  const db: Db = {
    database: "x",
    readOnlyProven: true,
    catalog: async () => ({ ok: true, rows: replies.shift()! }),
    query: async (sql) => {
      asked.push(sql);
      return sql.startsWith("WITH s AS MATERIALIZED") ? { ok: true, rows: [{ shown: [{ id: 1 }] }] } : { ok: true, rows: [{ n: 100, nn0: 40, d0: 40, l0: 2 }] };
    },
    budget: () => ({ budgetMs: 1000, spentMs: 0, remainingMs: 1000, exhausted: false }),
    close: async () => {},
  };
  const [t] = (await extract(db, config, await readCatalog(db), { samples: true, reveal: new Set() })).tables;
  const id = t!.columns[0]!;
  assert.equal(id.visible, true, "a key column is shown by declaration");
  assert.equal(id.values, undefined, "40 values on 40 rows repeat nothing, whatever the 60 null rows add to the count: no list");
  assert.ok(asked.every((sql) => !sql.includes("array_agg(DISTINCT")), asked.join("\n"));
  assert.deepEqual(t!.samples, [{ id: 1 }], "the sample rows still show the key");
});

function table(name: string, rowEstimate: number, columns: { name: string; type: string }[]): Table {
  return {
    name,
    schema: "public",
    kind: "table",
    rowEstimate,
    primaryKey: null,
    foreignKeys: [],
    columns: columns.map((c) => ({ ...c, nullable: true, nullRate: 0, distinct: 0, maxLength: 0, visible: false })),
    samples: [],
  };
}

test("the dead-table statement is always an aggregate, or no statement at all", () => {
  const small = deadTableQuery(table("t", 200, [{ name: "id", type: "integer" }]), config);
  assert.match(small.query, /count\(\*\)::float8 AS count/);
  assert.equal(small.exact, true);

  const big = deadTableQuery(table("t", 2_000_000, [{ name: "id", type: "integer" }]), config);
  assert.deepEqual(big.fromSchema, { count: 2_000_000, exact: 0 }, "no timestamp column and too big to count: the estimate answers, no query runs");

  const unknown = deadTableQuery(table("t", -1, [{ name: "id", type: "integer" }]), config);
  assert.deepEqual(unknown.fromSchema, { exact: 0 }, "unknown size and nothing to date it by: nothing to decide on");

  const dated = deadTableQuery(table("t", 2_000_000, [{ name: "created_at", type: "timestamp with time zone" }]), config);
  assert.equal(dated.fromSchema, undefined);
  assert.match(dated.query, /2000000::float8 AS count/);
  assert.match(dated.query, /max\("created_at"\)/, "an aggregate, so one row comes back however big the table is");
  assert.doesNotMatch(dated.query, /count\(\*\)/);

  const arrays = deadTableQuery(table("t", 10, [{ name: "dates", type: "date[]" }]), config);
  assert.doesNotMatch(arrays.query, /max\("dates"\)/, "an array of dates is not a date column");
});

/** A database with one integer-column relation at the given catalog estimate, answering every statement over it the same way. */
function oneTable(estimate: number, stats: QueryResult): Db {
  const catalog: Row[][] = [
    [{ oid: 1, schema: "public", table: "t", relkind: "r", is_partition: false, parent: null, populated: true, estimate, comment: null, definition: null }],
    [{ oid: 1, attnum: 1, name: "id", type: "integer", nullable: false, comment: null }],
    [],
  ];
  return {
    database: "x",
    readOnlyProven: true,
    catalog: async () => ({ ok: true, rows: catalog.shift()! }),
    query: async () => stats,
    budget: () => ({ budgetMs: 1000, spentMs: 0, remainingMs: 1000, exhausted: false }),
    close: async () => {},
  };
}
const counted = (n: number): QueryResult => ({ ok: true, rows: [{ n, nn0: n, d0: n, l0: 5 }] });
const failed: QueryResult = { ok: false, reason: "timeout", message: "canceling statement due to statement timeout" };
const sized = async (estimate: number, stats: QueryResult) => {
  const db = oneTable(estimate, stats);
  return (await extract(db, config, await readCatalog(db), { samples: false, reveal: new Set() })).tables[0]!.rowEstimate;
};

test("the row estimate after the scan: a short plain scan counts, a full one proves at least the sample size, a random sample keeps the catalog's word", async () => {
  assert.equal(await sized(0, counted(7)), 7, "a plain scan that came back short counted the relation");
  assert.equal(await sized(0, counted(config.sampleRows)), -1, "a stale catalog 0 does not survive a scan that filled the sample");
  assert.equal(await sized(-1, counted(config.sampleRows)), -1, "never analyzed, at least the sample size");
  assert.equal(await sized(config.sampleRows, counted(config.sampleRows)), config.sampleRows, "an estimate the scan agrees with stands");
  assert.equal(await sized(60_000, counted(60_001)), 60_000, "a random sample larger than its estimate is sampling variance, not a count");
  assert.equal(await sized(60_000, counted(0)), 0, "an empty random sample is settled by the plain form");
  assert.equal(await sized(0, failed), -1, "statistics unavailable: a catalog 0 that nothing confirmed is not a count");
  assert.equal(await sized(500, failed), 500, "statistics unavailable: a positive estimate stands");
});

test("a relation whose sample could not be read says why, and one that was read says nothing of the kind", async () => {
  const profiled = async (stats: QueryResult) => {
    const db = oneTable(500, stats);
    return (await extract(db, config, await readCatalog(db), { samples: false, reveal: new Set() })).tables[0]!;
  };
  const unread = await profiled(failed);
  assert.equal(unread.unmeasured, "canceling statement due to statement timeout");
  assert.deepEqual([unread.columns[0]!.nullRate, unread.columns[0]!.distinct], [0, 0], "nothing was measured");
  assert.equal((await profiled(counted(7))).unmeasured, undefined);
});

test("fitToContext drops sample rows, then value lists, then tables, until the extract fits", () => {
  const wide = (name: string): Table => ({
    ...table(name, 100, [{ name: "id", type: "integer" }, { name: "kind", type: "text" }]),
    columns: [
      { name: "id", type: "integer", nullable: false, nullRate: 0, distinct: 100, maxLength: 3, visible: true },
      { name: "kind", type: "text", nullable: false, nullRate: 0, distinct: 3, maxLength: 5, visible: true, values: ["a", "b", "c"] },
    ],
    samples: Array.from({ length: 15 }, (_, i) => ({ id: i, kind: "x".repeat(200) })),
  });
  const extract: Extract = { database: "d", tables: [wide("a"), wide("b"), wide("c")], skipped: [], schemaTokens: 100, unmatchedReveal: [] };
  const size = (e: Extract) => JSON.stringify(e).length / config.charsPerToken;

  assert.equal(fitToContext(extract, config).reduced, undefined, "fits: untouched");

  const noSamples = fitToContext(extract, { ...config, modelMaxInputTokens: Math.ceil(size(extract)) - 1 });
  assert.match(noSamples.reduced!, /sample rows dropped/);
  assert.ok(noSamples.extract.tables.every((t) => t.samples.length === 0));
  assert.ok(noSamples.extract.tables.every((t) => t.columns[1]!.values !== undefined), "value lists survive the first tier");

  const noValues = fitToContext(extract, { ...config, modelMaxInputTokens: Math.ceil(size(noSamples.extract)) - 1 });
  assert.match(noValues.reduced!, /value lists dropped/);
  assert.ok(noValues.extract.tables.every((t) => t.columns[1]!.values === undefined));

  const fewer = fitToContext(extract, { ...config, modelMaxInputTokens: Math.ceil(size(noValues.extract)) - 1 });
  assert.match(fewer.reduced!, /1 tables dropped/);
  assert.deepEqual(fewer.extract.skipped, ["c"], "tables go from the end of the list into skipped");
  assert.equal(fewer.extract.tables.length, 2);
});

/** A table of two columns and no rows shown, joined to the tables named by a foreign key to each. */
function plain(name: string, references: string[] = []): Table {
  return {
    ...table(name, 100, [{ name: "id", type: "integer" }, { name: "ref", type: "integer" }]),
    foreignKeys: references.map((refTable) => ({ columns: ["ref"], refTable, refColumns: ["id"] })),
  };
}

/** An extract of the tables, and a ceiling of tokens that holds it less the given number of characters. */
function over(tables: Table[], by: number): { extract: Extract; cfg: typeof config } {
  const extract: Extract = { database: "d", tables, skipped: ["budget"], schemaTokens: 100, unmatchedReveal: [] };
  return { extract, cfg: { ...config, charsPerToken: 1, modelMaxInputTokens: JSON.stringify(extract).length - by } };
}

test("fitToContext drops the least joined tables first, the last in catalog order among equals, and keeps catalog order", () => {
  // b and c are joined; a, d and e are not, and e is the last of them.
  const tables = [plain("a"), plain("b", ["c"]), plain("c"), plain("d"), plain("e")];
  const one = JSON.stringify(plain("a")).length;
  const { extract, cfg } = over(tables, one * 2);
  const fit = fitToContext(extract, cfg);
  assert.deepEqual(fit.extract.skipped, ["budget", "e", "d", "a"], "after what the budget skipped: the unjoined, from the end");
  assert.deepEqual(fit.extract.tables.map((t) => t.name), ["b", "c"], "the joined pair is what the model still sees");
  assert.match(fit.reduced!, /3 tables dropped/);

  // One more goes only when it must, and then the one a single key touches before the one two do.
  const chain = [plain("m", ["n"]), plain("n", ["o"]), plain("o")];
  // Over by ten characters: one table less is enough, whichever it is.
  const less = fitToContext(...Object.values(over(chain, 10)) as [Extract, typeof config]);
  assert.deepEqual(less.extract.tables.map((t) => t.name), ["m", "n"], "n is touched by two keys, m and o by one each: o, the last, goes");
});

test("what fitToContext keeps fits the ceiling, and the last table it dropped would not have", () => {
  const tables = Array.from({ length: 40 }, (_, i) => plain(`t${String(i).padStart(2, "0")}_${"x".repeat(i % 7)}`, i % 3 === 0 && i > 0 ? [`t${String(i - 1).padStart(2, "0")}_${"x".repeat((i - 1) % 7)}`] : []));
  for (const by of [1, 250, 1_000, 3_333, 6_000]) {
    const { extract, cfg } = over(tables, by);
    const fit = fitToContext(extract, cfg);
    const size = (e: Extract) => JSON.stringify(e).length;
    assert.ok(size(fit.extract) <= cfg.modelMaxInputTokens, `over by ${by}: what is kept is ${size(fit.extract)} characters, the ceiling ${cfg.modelMaxInputTokens}`);
    const last = fit.extract.skipped.at(-1)!;
    const kept = new Set(fit.extract.tables.map((t) => t.name));
    assert.deepEqual(fit.extract.tables, tables.filter((t) => kept.has(t.name)), "these tables have no rows or value lists to lose, so what is kept is as it was");
    const back: Extract = { ...fit.extract, tables: tables.filter((t) => t.name === last || kept.has(t.name)), skipped: fit.extract.skipped.slice(0, -1) };
    assert.ok(size(back) > cfg.modelMaxInputTokens, `over by ${by}: with ${last} back it is ${size(back)} characters, so it had to go`);
    assert.equal(fit.extract.tables.length + fit.extract.skipped.length - 1, tables.length, "every table is kept or named");
  }
});

test("fitToContext serializes a few times the extract's size, however many tables it drops", () => {
  const tables = Array.from({ length: 400 }, (_, i) => plain(`t${i}`));
  const { extract, cfg } = over(tables, JSON.stringify(tables.slice(0, 300)).length);
  const whole = JSON.stringify(extract).length;
  const stringify = JSON.stringify;
  let serialized = 0;
  JSON.stringify = ((...args: Parameters<typeof stringify>) => {
    const text = stringify(...args);
    serialized += text?.length ?? 0;
    return text;
  }) as typeof stringify;
  let fit: ReturnType<typeof fitToContext>;
  try {
    fit = fitToContext(extract, cfg);
  } finally {
    JSON.stringify = stringify;
  }
  assert.ok(fit.extract.skipped.length > 250, `the case: ${fit.extract.skipped.length - 1} of 400 tables dropped`);
  // The three tiers serialize the whole three times and each table once more. Once per table dropped would be hundreds.
  assert.ok(serialized <= whole * 6, `serialized ${serialized} characters to fit an extract of ${whole}: ${(serialized / whole).toFixed(1)} times its size`);
});

/** estimateRows at 100 pilot pages, with a pilot that counts n rows, or fails when n is undefined; and the percents it was asked for. */
async function estimate(size: Size & { leaves?: Size[] }, n?: number) {
  const asked: number[] = [];
  const sized = await estimateRows(size, 100, async (percent) => {
    asked.push(percent);
    return n;
  });
  return { ...sized, asked };
}

test("a table or materialized view whose estimate is known keeps the catalog's, and no pilot runs", async () => {
  assert.deepEqual(await estimate({ estimate: 500_000, pages: 3_000 }), { rowEstimate: 500_000, estimateSource: "catalog", asked: [] });
  assert.deepEqual(await estimate({ estimate: 0, pages: 0 }), { rowEstimate: 0, estimateSource: "catalog", asked: [] }, "0 with nothing on disk is an empty table, not an unknown one");
});

test("a partitioned table whose leaves all have an estimate is their sum, whatever its own reltuples says", async () => {
  const leaves = [{ estimate: 100_000, pages: 541 }, { estimate: 100_000, pages: 541 }, { estimate: 100_000, pages: 565 }];
  const partitions = { rowEstimate: 300_000, estimateSource: "partitions", asked: [] };
  assert.deepEqual(await estimate({ estimate: -1, pages: 0, leaves }), partitions, "never analyzed, Postgres 14 and later");
  assert.deepEqual(await estimate({ estimate: 0, pages: 0, leaves }), partitions, "never analyzed, Postgres 12 and 13");
  assert.deepEqual(await estimate({ estimate: 1_234, pages: 0, leaves }), partitions, "analyzed once, long ago");
  assert.deepEqual(await estimate({ estimate: -1, pages: 0, leaves: [] }), { rowEstimate: 0, estimateSource: "partitions", asked: [] }, "no partitions, no rows");
});

test("leaves without an estimate take the known leaves' rows per page, or a pilot over every leaf's pages when no known leaf has one", async () => {
  const analyzed = { estimate: 100_000, pages: 500 };
  assert.deepEqual(await estimate({ estimate: -1, pages: 0, leaves: [analyzed, { estimate: -1, pages: 250 }] }), { rowEstimate: 150_000, estimateSource: "partitions", asked: [] });
  assert.deepEqual(await estimate({ estimate: -1, pages: 0, leaves: [analyzed, { estimate: 0, pages: 250 }] }), { rowEstimate: 150_000, estimateSource: "partitions", asked: [] }, "0 over pages on disk is unknown too");
  assert.deepEqual(
    await estimate({ estimate: -1, pages: 0, leaves: [{ estimate: -1, pages: 300 }, { estimate: 0, pages: 200 }] }, 20_000),
    { rowEstimate: 100_000, estimateSource: "pilot", asked: [20] },
    "no known leaf: the parent's pages are its leaves'",
  );
  assert.deepEqual(
    await estimate({ estimate: -1, pages: 0, leaves: [{ estimate: 0, pages: 0 }, { estimate: -1, pages: 400 }] }, 10_000),
    { rowEstimate: 40_000, estimateSource: "pilot", asked: [25] },
    "an empty leaf has no rows per page to lend",
  );
});

test("a relation without an estimate is sized by a pilot over about pilotPages pages: rows per page on the pages read, times the pages", async () => {
  assert.deepEqual(await estimate({ estimate: -1, pages: 1_000 }, 5_000), { rowEstimate: 50_000, estimateSource: "pilot", asked: [10] }, "never analyzed, Postgres 14 and later");
  assert.deepEqual(await estimate({ estimate: 0, pages: 1_000 }, 5_000), { rowEstimate: 50_000, estimateSource: "pilot", asked: [10] }, "never analyzed on 12 and 13, or analyzed empty and loaded since");
  assert.deepEqual(await estimate({ estimate: -1, pages: 40 }, 7_000), { rowEstimate: 7_000, estimateSource: "pilot", asked: [100] }, "fewer pages than the pilot reads: all of them");
  assert.deepEqual(await estimate({ estimate: -1, pages: 100_000 }, 5), { rowEstimate: 5_000, estimateSource: "pilot", asked: [0.1] }, "a file left large by a mass delete: the rows are counted, not assumed from the pages");
  assert.deepEqual(await estimate({ estimate: -1, pages: 1_000 }, 0), { rowEstimate: 0, estimateSource: "pilot", asked: [10] }, "no rows on the pages read");
});

test("no pages, or a pilot that failed, leaves the size unknown", async () => {
  assert.deepEqual(await estimate({ estimate: -1, pages: 0 }), { rowEstimate: -1, asked: [] }, "a view, an empty table never analyzed, or a partitioned table the listing gave no leaves for a foreign partition: nothing to read");
  assert.deepEqual(await estimate({ estimate: -1, pages: 1_000 }), { rowEstimate: -1, asked: [10] });
  assert.deepEqual(await estimate({ estimate: -1, pages: 0, leaves: [{ estimate: -1, pages: 0 }] }), { rowEstimate: -1, asked: [] });
});

/** A database listing the given relations, each with one integer column and no keys; answer replies to every statement, and asked collects them. */
function listing(relations: Row[], answer: (sql: string) => QueryResult): { db: Db; asked: string[] } {
  const asked: string[] = [];
  const catalog: Row[][] = [relations, relations.map((r) => ({ oid: r.oid, attnum: 1, name: "id", type: "integer", nullable: false, comment: null })), []];
  const db: Db = {
    database: "x",
    readOnlyProven: true,
    catalog: async () => ({ ok: true, rows: catalog.shift()! }),
    query: async (sql) => {
      asked.push(sql);
      return answer(sql);
    },
    budget: () => ({ budgetMs: 1000, spentMs: 0, remainingMs: 1000, exhausted: false }),
    close: async () => {},
  };
  return { db, asked };
}
const relation = (oid: number, name: string, estimate: number, pages: number, extra: Row = {}): Row =>
  ({ oid, schema: "public", table: name, relkind: "r", is_partition: false, parent: null, populated: true, estimate, pages, leaves: null, comment: null, definition: null, ...extra });
const isPilot = (sql: string) => /^SELECT count\(\*\) AS n FROM "public"\."\w+" TABLESAMPLE/.test(sql);
const tablesOf = async (db: Db) => (await extract(db, config, await readCatalog(db), { samples: false, reveal: new Set() })).tables;
const plainForm = new RegExp(`FROM \\(SELECT \\* FROM "public"\\."\\w+" LIMIT ${config.sampleRows}\\) s$`);

test("a size the plain scan counted is a count, not an estimate: it drops the pilot's source, which a random sample keeps", async () => {
  // small fits in the pilot's 100 pages, so the pilot counts all of it; the plain scan then counts it again.
  const { db } = listing([relation(1, "large", -1, 1_000), relation(2, "small", -1, 40)], (sql) =>
    isPilot(sql) ? { ok: true, rows: [{ n: sql.includes('"large"') ? 6_000 : 7_000 }] } : counted(7_000),
  );
  const [large, small] = await tablesOf(db);
  assert.equal(large!.rowEstimate, 60_000);
  assert.equal(large!.estimateSource, "pilot", "sampled at random, the size is still the pilot's");
  assert.equal(small!.rowEstimate, 7_000);
  assert.equal(small!.estimateSource, undefined, "counted, even though the pilot had the same number");
});

test("with the budget spent before the pilot, the size stays unknown and the sample takes the plain form, as before", async () => {
  const { db, asked } = listing([relation(1, "t", -1, 1_000)], () => ({ ok: false, reason: "budget", message: "time budget exhausted" }));
  const [t] = await tablesOf(db);
  assert.equal(t!.rowEstimate, -1);
  assert.equal(t!.estimateSource, undefined);
  assert.equal(asked.length, 2, "the pilot, then the statistics");
  assert.ok(isPilot(asked[0]!), asked[0]!);
  assert.match(asked[1]!, plainForm);
});

test("a pilot that finds no rows leaves the size to the plain scan, which counts it", async () => {
  const { db, asked } = listing([relation(1, "t", -1, 1_000)], (sql) => (isPilot(sql) ? { ok: true, rows: [{ n: 0 }] } : counted(1_234)));
  const [t] = await tablesOf(db);
  assert.equal(t!.rowEstimate, 1_234);
  assert.equal(t!.estimateSource, undefined);
  assert.match(asked[1]!, plainForm, "an estimate of 0 reads the plain form, which counts the relation");
});

test("a scan that fills its limit has the table sized again and read again, once: a second one that fills it too leaves no size to go by", async () => {
  const limit = config.sampleRows * config.sampleOversample;
  const isPages = (sql: string) => /pg_relation_size/.test(sql);
  // Analyzed at 1,000 rows. The 5,000 pages it has now hold 2,000 rows on the 100 the pilot reads: 100,000 in all.
  const answers = (second: number) => (sql: string) =>
    isPages(sql) ? { ok: true as const, rows: [{ pages: "5000" }] } : isPilot(sql) ? { ok: true as const, rows: [{ n: 2_000 }] } : counted(plainForm.test(sql) ? config.sampleRows : second);
  const { db, asked } = listing([relation(7, "t", 1_000, 10)], answers(50_000));
  const [t] = await tablesOf(db);
  assert.deepEqual([t!.rowEstimate, t!.estimateSource], [100_000, "pilot"]);
  assert.deepEqual(asked.map((sql) => (isPages(sql) ? "pages" : isPilot(sql) ? "pilot" : plainForm.test(sql) ? "plain" : "sample")), ["plain", "pages", "pilot", "sample"]);
  assert.match(asked[1]!, /unnest\('\{7\}'::oid\[\]\)/);
  assert.match(asked[3]!, /TABLESAMPLE SYSTEM \(50\)/);

  const again = listing([relation(7, "t", 1_000, 10)], answers(limit));
  const [cut] = await tablesOf(again.db);
  assert.deepEqual([cut!.rowEstimate, cut!.estimateSource], [-1, undefined], "the pilot's pages were not like the rest: what is read of it is its first rows, and nothing says how many there are");
  assert.equal(again.asked.length, 4, "and it is not sized a third time");
});

test("when the sampled form is refused, the plain form measures the table, and an estimate the scan fills up under keeps its source", async () => {
  const leaves = [
    { schema: "public", name: "p_1", estimate: 40_000, pages: 200 },
    { schema: "public", name: "p_2", estimate: 30_000, pages: 150 },
  ];
  const { db, asked } = listing([relation(1, "p", -1, 0, { relkind: "p", leaves })], (sql) =>
    /TABLESAMPLE/.test(sql) ? { ok: false, reason: "error", message: "this relation does not support TABLESAMPLE", sqlState: "0A000" } : counted(config.sampleRows),
  );
  const [p] = await tablesOf(db);
  assert.equal(p!.rowEstimate, 70_000);
  assert.equal(p!.estimateSource, "partitions");
  assert.deepEqual(asked.map((sql) => /TABLESAMPLE/.test(sql)), [true, false], "the sampled form, then the plain one");
  assert.match(asked[1]!, plainForm);
});

test("a dead-table count taken from the row estimate says where the estimate came from, or that there is none", () => {
  const big = (rowEstimate: number, estimateSource?: Table["estimateSource"]) =>
    deadTableQuery({ ...table("big", rowEstimate, [{ name: "id", type: "integer" }]), ...(estimateSource ? { estimateSource } : {}) }, config);
  assert.deepEqual(big(279_812, "pilot").fromSchema, { count: 279_812, exact: 0 });
  const undated = "; no date or timestamp column to date it by";
  assert.equal(big(279_812, "catalog").query, `-- from the schema: pg_class.reltuples for big${undated}`);
  assert.equal(big(279_812, "partitions").query, `-- from the schema: pg_class.reltuples of the leaf partitions of big${undated}`);
  assert.equal(big(279_812, "pilot").query, `-- from a pilot sample: count(*) over TABLESAMPLE SYSTEM on a few of the pages of big, scaled to all of them${undated}`);
  assert.equal(big(-1).query, `-- no row estimate for big${undated}`);
});

test("readCatalog reads three catalog statements and nothing inside the budget", async () => {
  const statements: string[] = [];
  const replies: Row[][] = [
    [relation(1, "events", 300, 0, { relkind: "p", leaves: [{ oid: 2, schema: "public", name: "leaf1", estimate: 300, pages: 3 }] }), relation(2, "events_2025", 300, 3, { is_partition: true, parent: 1 })],
    [1, 2].map((oid) => ({ oid, attnum: 1, name: "id", type: "integer", nullable: false, comment: null })),
    [{ oid: 1, contype: "p", conkey: [1], refoid: 0, confkey: null, local: true }],
  ];
  const db: Db = {
    database: "x",
    readOnlyProven: true,
    catalog: async (sql) => {
      statements.push(sql);
      return { ok: true, rows: replies.shift()! };
    },
    query: async (sql) => assert.fail(`a statement inside the budget: ${sql}`),
    budget: () => ({ budgetMs: 0, spentMs: 0, remainingMs: 0, exhausted: true }),
    close: async () => {},
  };
  assert.deepEqual(
    await readCatalog(db),
    [
      {
        name: "events",
        schema: "public",
        kind: "table",
        partitions: { count: 1, withLocalForeignKeys: 0 },
        primaryKey: ["id"],
        foreignKeys: [],
        columns: [{ name: "id", type: "integer", nullable: false }],
        size: { oid: 1, estimate: 300, pages: 0, leaves: [{ oid: 2, schema: "public", name: "leaf1", estimate: 300, pages: 3 }] },
      },
    ],
    "the partition folded into its parent, the columns and keys as the catalog has them, and the size not yet estimated",
  );
  assert.equal(statements.length, 3);
});

test("extract profiles the relations most joined first, so a budget too small for every relation still covers what the schema declares, and lists them in catalog order", async () => {
  // a, b and c, in catalog order; c declares a foreign key to a, b takes part in none. The budget takes two of the three.
  const replies: Row[][] = [
    [relation(1, "a", 10, 1), relation(2, "b", 10, 1), relation(3, "c", 10, 1)],
    [1, 2, 3].map((oid) => ({ oid, attnum: 1, name: "id", type: "integer", nullable: false, comment: null })),
    [{ oid: 3, contype: "f", conkey: [1], refoid: 1, confkey: [1], local: true }],
  ];
  let spentMs = 0;
  const asked: string[] = [];
  const db: Db = {
    database: "x",
    readOnlyProven: true,
    catalog: async () => ({ ok: true, rows: replies.shift()! }),
    query: async (sql) => {
      asked.push(sql);
      spentMs += 40;
      return counted(10);
    },
    budget: () => ({ budgetMs: 100, spentMs, remainingMs: Math.max(0, 100 - spentMs), exhausted: spentMs >= 100 }),
    close: async () => {},
  };
  const extracted = await extract(db, config, await readCatalog(db), { samples: false, reveal: new Set() });
  assert.deepEqual(asked.map((sql) => /"public"\."(\w+)"/.exec(sql)?.[1]), ["a", "c"], "the two the key joins are read first, and the budget is spent before b");
  assert.deepEqual(extracted.tables.map((t) => t.name), ["a", "c"], "in catalog order, whatever order they were read in");
  assert.deepEqual(extracted.skipped, ["b"]);
});

test("extract profiles only the relations of the catalog it is given", async () => {
  const { db, asked } = listing([relation(1, "a", 10, 1), relation(2, "b", 10, 1), relation(3, "c", 10, 1)], () => counted(10));
  const catalog = await readCatalog(db);
  const extracted = await extract(db, config, catalog.filter((r) => r.name === "b"), { samples: false, reveal: new Set() });
  assert.deepEqual(extracted.tables.map((t) => t.name), ["b"]);
  assert.deepEqual(extracted.skipped, [], "a relation left out of the catalog is not skipped: it was never asked for");
  assert.ok(asked.length > 0 && asked.every((sql) => sql.includes('"public"."b"')), asked.join("\n"));
});

test("integerKeys takes, up to the cap and in catalog order, the relations keyed by one integer column that hold rows, sized as extract sizes them", async () => {
  const keyed = (name: string, type: string, size: Catalog[number]["size"], primaryKey: string[] | null = ["id"]): Catalog[number] => ({
    name,
    schema: "public",
    kind: "table",
    primaryKey,
    foreignKeys: [],
    columns: [{ name: "id", type, nullable: false }, { name: "tenant", type: "integer", nullable: false }],
    size,
  });
  const catalog: Catalog = [
    keyed("ints", "integer", { oid: 1, estimate: 100, pages: 1 }),
    keyed("bigs", "bigint", { oid: 1, estimate: 50, pages: 1 }),
    keyed("smalls", "smallint", { oid: 1, estimate: 5, pages: 1 }),
    keyed("composite", "integer", { oid: 1, estimate: 100, pages: 1 }, ["tenant", "id"]),
    keyed("texts", "text", { oid: 1, estimate: 100, pages: 1 }),
    keyed("numerics", "numeric", { oid: 1, estimate: 100, pages: 1 }),
    keyed("never_analyzed", "integer", { oid: 1, estimate: -1, pages: 10 }),
    keyed("loaded_since", "integer", { oid: 1, estimate: 0, pages: 3 }),
    keyed("unreadable", "integer", { oid: 1, estimate: -1, pages: 2 }),
    keyed("empty", "integer", { oid: 1, estimate: 0, pages: 0 }),
    keyed("partitioned", "integer", { oid: 1, estimate: -1, pages: 0, leaves: [{ oid: 11, schema: "public", name: "leaf1", estimate: 30, pages: 1 }, { oid: 12, schema: "public", name: "leaf2", estimate: 20, pages: 1 }] }),
    keyed("half_known", "integer", { oid: 1, estimate: -1, pages: 0, leaves: [{ oid: 11, schema: "public", name: "leaf1", estimate: 30, pages: 1 }, { oid: 12, schema: "public", name: "leaf2", estimate: -1, pages: 4 }] }),
    // On Postgres 14 and later a partition never analyzed reads -1 even when empty; no pages means it holds nothing.
    keyed("empty_leaf", "integer", { oid: 1, estimate: -1, pages: 0, leaves: [{ oid: 11, schema: "public", name: "leaf1", estimate: 1000, pages: 5 }, { oid: 12, schema: "public", name: "leaf2", estimate: -1, pages: 0 }] }),
    keyed("no_partitions", "integer", { oid: 1, estimate: -1, pages: 0, leaves: [] }),
    { ...keyed("a_view", "integer", { oid: 1, estimate: -1, pages: 0 }, null), kind: "view" },
  ];
  // Each pilot reads every page of so small a table; it counts 40 rows of never_analyzed and 12 of loaded_since, and cannot read unreadable.
  const piloted: string[] = [];
  const db: Db = {
    database: "x",
    readOnlyProven: true,
    catalog: async () => ({ ok: true, rows: [] }),
    async query(sql) {
      const name = /^SELECT count\(\*\) AS n FROM "public"\."(\w+)" TABLESAMPLE SYSTEM \(100\) REPEATABLE \(1\)$/.exec(sql)?.[1] ?? sql;
      piloted.push(name);
      const n = ({ never_analyzed: 40, loaded_since: 12 } as Record<string, number>)[name];
      return n === undefined ? failed : counted(n);
    },
    budget: () => ({ budgetMs: 1000, spentMs: 0, remainingMs: 1000, exhausted: false }),
    close: async () => {},
  };
  const key = (name: string, rowEstimate: number) => ({ schema: "public", name, column: "id", rowEstimate });
  assert.deepEqual(await integerKeys(db, config, catalog), [
    key("ints", 100),
    key("bigs", 50),
    key("smalls", 5),
    key("never_analyzed", 40),
    key("loaded_since", 12),
    key("partitioned", 50),
    key("half_known", 150),
    key("empty_leaf", 1000),
  ]);
  assert.deepEqual(piloted, ["never_analyzed", "loaded_since", "unreadable"], "a pilot only where the catalog cannot size the key");

  piloted.length = 0;
  assert.deepEqual(await integerKeys(db, { ...config, weakEvidenceMaxCandidates: 4 }, catalog), [key("ints", 100), key("bigs", 50), key("smalls", 5), key("never_analyzed", 40)]);
  assert.deepEqual(piloted, ["never_analyzed"], "nothing past the cap is sized");
  assert.deepEqual(await integerKeys(db, { ...config, weakEvidenceMaxCandidates: 0 }, catalog), []);
  assert.deepEqual(piloted, ["never_analyzed"]);
});

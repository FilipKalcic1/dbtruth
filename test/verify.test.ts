import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../src/config.js";
import { decide } from "../src/verdict.js";
import { verify, verifyFound } from "../src/verify.js";
import type { Db, QueryResult, Row } from "../src/safety.js";
import { relationshipId, type Claims, type Extract, type IntegerKey, type Table } from "../src/schemas.js";
import { joinLine } from "../src/write.js";

const table = (name: string, rowEstimate: number, extra: Partial<Table> = {}): Table => ({
  name,
  schema: "public",
  kind: "table",
  rowEstimate,
  primaryKey: ["id"],
  foreignKeys: [],
  columns: ["id", "customer_id", "make"].map((c) => ({ name: c, type: c === "make" ? "text" : "integer", nullable: c !== "id", nullRate: 0, distinct: 0, maxLength: 0, visible: true })),
  samples: [],
  ...extra,
});

const extractOf = (...tables: Table[]): Extract => ({ database: "fixture", tables, skipped: [], schemaTokens: 0, unmatchedReveal: [] });

const relationship = (from: string, to: string, column = "customer_id"): Claims["relationships"][number] => ({
  from: { table: from, column },
  to: { table: to, column: "id" },
  basis: "inferred",
  confidence: 1,
  reason: "name",
});

const claims = (c: Partial<Claims>): Claims => ({ entities: [], tables: [], relationships: [], suspicions: [], questions: [], ...c });

const answer = (row: Row): QueryResult => ({ ok: true, rows: [row] });
const mismatch: QueryResult = { ok: false, reason: "error", message: "operator does not exist: integer = text", sqlState: "42883" };
/** No integer key to weigh a join against, for the tests of what comes before the weighing. */
const noKeys = async (): Promise<IntegerKey[]> => [];
/** No relation here is partitioned, so no measurement has a tree to sample leaf by leaf. */
const noLeaves = () => undefined;

/** A database that answers statements from a script, one each, inside the budget or outside it, and refuses any statement beyond it. */
function fakeDb(...replies: QueryResult[]): Db & { queries: string[]; params: unknown[][] } {
  const queries: string[] = [];
  const params: unknown[][] = [];
  async function query(sql: string, values: unknown[] = []): Promise<QueryResult> {
    queries.push(sql);
    params.push(values);
    const reply = replies.shift();
    if (!reply) throw new Error("nothing here should be queried");
    return reply;
  }
  return {
    database: "fixture",
    readOnlyProven: true,
    queries,
    params,
    query,
    catalog: query,
    budget: () => ({ budgetMs: 1000, spentMs: 0, remainingMs: 1000, exhausted: false }),
    close: async () => {},
  };
}

test("a relationship from an empty table is empty without a query, with the evidence", async () => {
  const db = fakeDb();
  const [m] = await verify(db, config, extractOf(table("orders", 0), table("customers", 10)), claims({ relationships: [relationship("orders", "customers")] }), noKeys, noLeaves);
  assert.deepEqual(db.queries, []);
  assert.equal(m?.empty, true);
  assert.equal(m?.skipped, "no non-null rows to test");
  assert.deepEqual(m?.numbers, {}, "nothing was measured");
  assert.match(m?.query ?? "", /orders has no rows/);
});

test("a relationship into an empty table is empty too, not rejected: an empty target disproves nothing", async () => {
  const db = fakeDb();
  const [m] = await verify(db, config, extractOf(table("orders", 500), table("customers", 0)), claims({ relationships: [relationship("orders", "customers")] }), noKeys, noLeaves);
  assert.deepEqual(db.queries, []);
  assert.equal(m?.empty, true);
  assert.equal(m?.skipped, "no rows to match against", "a reason that is true of the target, not one about the source's nulls");
  assert.match(m?.query ?? "", /customers has no rows/);
});

test("a materialized view that was never refreshed cannot be read from either side", async () => {
  const db = fakeDb();
  const never = table("order_totals", 0, { kind: "materialized view", populated: false });
  const relationships = [relationship("orders", "order_totals"), relationship("order_totals", "orders")];
  const measurements = await verify(db, config, extractOf(table("orders", 500), never), claims({ relationships }), noKeys, noLeaves);
  assert.deepEqual(db.queries, []);
  for (const m of measurements) {
    assert.equal(m.empty, true);
    assert.match(m.skipped ?? "", /never been refreshed/);
    assert.match(m.query, /relispopulated is false for order_totals/);
  }
});

test("a dead materialized view that was never refreshed is not counted: its numbers are what the schema says", async () => {
  const db = fakeDb();
  const never = table("order_totals", 0, { kind: "materialized view", populated: false });
  const dead = claims({ suspicions: [{ kind: "dead_table", tables: ["order_totals"], detail: "never refreshed" }] });
  const [m] = await verify(db, config, extractOf(never), dead, noKeys, noLeaves);
  assert.deepEqual(db.queries, [], "reading it raises an error, so nothing runs");
  assert.deepEqual(m?.numbers, { populated: 0 }, "no count of 0 and no exact: no row was counted");
  assert.match(m?.query ?? "", /relispopulated is false for order_totals/);
  assert.equal(decide(m!, config).status, "confirmed");
});

test("inconsistent_values and duplicate_entity over an empty relation never query", async () => {
  const db = fakeDb();
  const suspicions: Claims["suspicions"] = [
    { kind: "inconsistent_values", tables: ["cars"], column: "make", detail: "check" },
    { kind: "duplicate_entity", tables: ["vehicles", "cars"], detail: "same columns" },
  ];
  const measurements = await verify(db, config, extractOf(table("vehicles", 120), table("cars", 0)), claims({ suspicions }), noKeys, noLeaves);
  assert.deepEqual(db.queries, []);
  assert.deepEqual(measurements.map((m) => [m.empty, m.skipped]), [[true, "no non-null rows to test"], [true, "no rows to match against"]]);
});

test("a claim that names a column the table does not have is wrong whatever the row count", async () => {
  const [m] = await verify(fakeDb(), config, extractOf(table("orders", 0), table("customers", 10)), claims({ relationships: [relationship("orders", "customers", "nope")] }), noKeys, noLeaves);
  assert.equal(m?.empty, undefined);
  assert.match(m?.skipped ?? "", /unknown column orders\.nope/);
});

test("one statement measures the hit rate over non-null references and counts the null ones", async () => {
  const db = fakeDb(answer({ total: "400", nulls: "100", orphans: "48" }));
  const [m] = await verify(db, config, extractOf(table("orders", 500), table("customers", 250)), claims({ relationships: [relationship("orders", "customers")] }), noKeys, noLeaves);
  assert.equal(db.queries.length, 1, "the target column is its whole key, so one row per key is a fact of the schema and no fan-out is measured");
  assert.deepEqual(m?.numbers, { total: 400, hits: 352, orphans: 48, hit: 0.88, nulls: 100, exact: 1 });
  assert.match(m?.query ?? "", /^WITH f AS MATERIALIZED \(SELECT s\."customer_id" AS v FROM \(SELECT \* FROM "public"\."orders" LIMIT 50000\) s\)/, "only the source is sampled, and kept once");
  assert.match(m?.query ?? "", /count\(f\.v\) AS total, count\(\*\) - count\(f\.v\) AS nulls/);
  assert.match(
    m?.query ?? "",
    /\(SELECT count\(\*\) FROM f o WHERE o\.v IS NOT NULL AND NOT EXISTS \(SELECT 1 FROM "public"\."customers" t WHERE t\."id" = o\.v\)\) AS orphans/,
    "each sampled value is looked up in the whole target, by a plain NOT EXISTS in a WHERE, which plans as an anti join",
  );
});

test("a target column that does not lead the primary key is looked up by the same NOT EXISTS, and its fan-out is measured", async () => {
  // id alone is not the whole primary key, so it is not unique either: the join is measured, and then T8.10 measures
  // how far it fans out. Two statements, in that order.
  const db = fakeDb(answer({ total: "400", nulls: "100", orphans: "48" }), answer({ matched_left: "352", output_rows: "352", max_rows_per_key: "1" }));
  const composite = table("customers", 250, { primaryKey: ["tenant_id", "id"] });
  const [m] = await verify(db, config, extractOf(table("orders", 500), composite), claims({ relationships: [relationship("orders", "customers")] }), noKeys, noLeaves);
  assert.deepEqual(m?.numbers, { total: 400, hits: 352, orphans: 48, hit: 0.88, nulls: 100, exact: 1, maxRowsPerKey: 1, fanOut: 1 });
  assert.match(db.queries[0]!, /NOT EXISTS \(SELECT 1 FROM "public"\."customers" t WHERE t\."id" = o\.v\)\) AS orphans\n/, "no ends: an index on (tenant_id, id) cannot give them by id alone");
  assert.doesNotMatch(db.queries[0]!, /TABLESAMPLE[^)]*"customers"|"customers" (LIMIT|TABLESAMPLE)/, "the target is never sampled");
  assert.match(db.queries[1]!, /\) l\n +JOIN "public"\."customers" t ON t\."id" = l\.k0 GROUP BY l\.k0, l\.lc\) r$/, "the target joined to the keys once and grouped by them, never counted for each on its own");
});

test("a join whose rows for one key could not be counted keeps its hit rate, and says why it has no count", async () => {
  const counted = answer({ total: "400", nulls: "100", orphans: "48" });
  const composite = table("customers", 250, { primaryKey: ["tenant_id", "id"] });
  const canceled: QueryResult = { ok: false, reason: "timeout", message: "canceling statement due to statement timeout", sqlState: "57014" };
  const measured = async (...replies: QueryResult[]) => (await verify(fakeDb(...replies), config, extractOf(table("orders", 500), composite), claims({ relationships: [relationship("orders", "customers")] }), noKeys, noLeaves))[0]!;
  const failed = await measured(counted, canceled);
  assert.deepEqual(failed.numbers, { total: 400, hits: 352, orphans: 48, hit: 0.88, nulls: 100, exact: 1 });
  assert.equal(failed.fanOutSkipped, "canceling statement due to statement timeout");
  assert.equal(failed.skipped, undefined, "the join itself was measured");
  assert.doesNotMatch(failed.query, /max_rows_per_key/, "a statement that gave no number is not kept as one that did");
  // None where it was counted, and none where the schema answers.
  const known = await measured(counted, answer({ matched_left: "352", output_rows: "352", max_rows_per_key: "1" }));
  assert.ok(!("fanOutSkipped" in known), JSON.stringify(known));
  const [keyed] = await verify(fakeDb(counted), config, extractOf(table("orders", 500), table("customers", 250)), claims({ relationships: [relationship("orders", "customers")] }), noKeys, noLeaves);
  assert.ok(!("fanOutSkipped" in keyed!), JSON.stringify(keyed));
});

test("a datatype mismatch is compared as text once, on both sides of the NOT EXISTS", async () => {
  const db = fakeDb(mismatch, answer({ total: "400", nulls: "0", orphans: "0" }));
  const [m] = await verify(db, config, extractOf(table("orders", 500), table("customers", 250)), claims({ relationships: [relationship("orders", "customers")] }), noKeys, noLeaves);
  assert.equal(db.queries.length, 2);
  assert.match(db.queries[0]!, /NOT EXISTS \(SELECT 1 FROM "public"\."customers" t WHERE t\."id" = o\.v\)/, "the key is compared natively first");
  assert.match(m?.query ?? "", /NOT EXISTS \(SELECT 1 FROM "public"\."customers" t WHERE t\."id"::text = o\.v::text\)\) AS orphans\n/, "as text, and without the ends");
  assert.equal(m?.numbers.hit, 1);
});

test("duplicate rows are counted as distinct tuples on the shared columns, intersected with the other table, and then the other way round", async () => {
  const suspicion: Claims["suspicions"][number] = { kind: "duplicate_entity", tables: ["products", "products_legacy"], detail: "same rows" };
  const pair = extractOf(table("products", 80), table("products_legacy", 70));
  const db = fakeDb(answer({ total: "80", matched: "70" }), answer({ total: "70", matched: "70" }));
  const [m] = await verify(db, config, pair, claims({ suspicions: [suspicion] }), noKeys, noLeaves);
  assert.deepEqual(m?.numbers, { total: 80, matched: 70, sharedColumns: 3, overlap: 0.875, totalReverse: 70, matchedReverse: 70, overlapReverse: 1 });
  const [forward, back] = (m?.query ?? "").split(";\n");
  assert.match(forward ?? "", /SELECT DISTINCT a\."id", a\."customer_id", a\."make" FROM \(SELECT \* FROM "public"\."products" LIMIT \d+\) a/);
  assert.match(forward ?? "", /INTERSECT SELECT b\."id", b\."customer_id", b\."make" FROM "public"\."products_legacy" b/);
  assert.match(back ?? "", /SELECT DISTINCT a\."id", a\."customer_id", a\."make" FROM \(SELECT \* FROM "public"\."products_legacy" LIMIT \d+\) a/, "the other way: products_legacy's sampled rows");
  assert.match(back ?? "", /INTERSECT SELECT b\."id", b\."customer_id", b\."make" FROM "public"\."products" b/, "against all of products");
  assert.deepEqual(db.queries, [forward, back], "the two statements kept are the two that ran");

  const text = fakeDb(mismatch, answer({ total: "80", matched: "70" }), answer({ total: "70", matched: "70" }));
  const [asText] = await verify(text, config, pair, claims({ suspicions: [suspicion] }), noKeys, noLeaves);
  assert.match(asText?.query ?? "", /SELECT DISTINCT a\."id"::text, a\."customer_id"::text, a\."make"::text FROM/, "a datatype mismatch casts every shared column, on both sides");
  assert.match(asText?.query ?? "", /INTERSECT SELECT b\."id"::text, b\."customer_id"::text, b\."make"::text FROM/);
  assert.equal(text.queries.length, 3, "the other way starts from the cast the first way needed");
  assert.match(text.queries[2] ?? "", /a\."id"::text.*"public"\."products_legacy" LIMIT[\s\S]*b\."id"::text/, "the other way, as text from the start");
  assert.equal(asText?.numbers.overlapReverse, 1);
});

test("a duplicate whose other way could not be measured keeps the first way's numbers and statement alone", async () => {
  const suspicion: Claims["suspicions"][number] = { kind: "duplicate_entity", tables: ["products", "products_legacy"], detail: "same rows" };
  const pair = extractOf(table("products", 80), table("products_legacy", 70));
  const spent: QueryResult = { ok: false, reason: "budget", message: "time budget exhausted" };
  const [m] = await verify(fakeDb(answer({ total: "80", matched: "70" }), spent), config, pair, claims({ suspicions: [suspicion] }), noKeys, noLeaves);
  assert.deepEqual(m?.numbers, { total: 80, matched: 70, sharedColumns: 3, overlap: 0.875 });
  assert.equal(m?.skipped, undefined, "measured, one way");
  assert.ok(!(m?.query ?? "").includes(";\n"), "one statement kept: the one that ran");
});

test("a duplicate between two views is measured by comparing their definitions in the catalog, a materialized view never refreshed among them, with the names bound", async () => {
  const never = table("rental_by_category", 0, { kind: "materialized view", populated: false });
  const views = extractOf(never, table("sales_by_film_category", -1, { kind: "view" }), table("sales_by_store", -1, { kind: "view" }));
  const suspicions: Claims["suspicions"] = [
    { kind: "duplicate_entity", tables: ["rental_by_category", "sales_by_film_category"], detail: "identical SQL" },
    { kind: "duplicate_entity", tables: ["rental_by_category", "sales_by_store"], detail: "identical SQL" },
  ];
  const db = fakeDb(answer({ same_definition: 1 }), answer({ same_definition: 0 }));
  const [same, other] = await verify(db, config, views, claims({ suspicions }), noKeys, noLeaves);
  assert.deepEqual([same?.numbers, other?.numbers], [{ sameDefinition: 1 }, { sameDefinition: 0 }], "the definitions, which the catalog holds even for a materialized view no one can read, and no rows");
  assert.deepEqual([decide(same!, config).status, decide(other!, config).status], ["confirmed", "rejected"], "the same definition confirms the pair, and a different one rejects it, so a wrong pair never appears");
  assert.equal(same?.over, "rental_by_category", "the numbers name the first table, as those of every suspicion over two tables do");
  const statement = "SELECT (pg_get_viewdef($1::regclass, true) = pg_get_viewdef($2::regclass, true))::int AS same_definition";
  assert.deepEqual(db.queries, [statement, statement], "the statement run holds no name");
  assert.deepEqual(db.params, [['"public"."rental_by_category"', '"public"."sales_by_film_category"'], ['"public"."rental_by_category"', '"public"."sales_by_store"']], "each name is bound, quoted as an identifier");
  assert.equal(same?.query, `${statement}\n-- $1 = '"public"."rental_by_category"', $2 = '"public"."sales_by_film_category"'`, "the query kept ends with the note that gives $1 and $2, so that a person can rerun it");
});

test("two views are compared by their definitions whatever would stop a comparison of rows: no column name in common, or a budget the joins spent", async () => {
  const staff = table("staff_list", -1, { kind: "view", columns: [{ name: "staff", type: "text", nullable: true, nullRate: 0, distinct: 0, maxLength: 0, visible: true }] });
  const views = extractOf(table("sales_by_store", -1, { kind: "view" }), staff);
  const suspicions: Claims["suspicions"] = [{ kind: "duplicate_entity", tables: ["sales_by_store", "staff_list"], detail: "same rows" }];

  const [apart] = await verify(fakeDb(answer({ same_definition: 0 })), config, views, claims({ suspicions }), noKeys, noLeaves);
  assert.deepEqual(apart?.numbers, { sameDefinition: 0 }, "asked before the shared columns, so a wrong pair is rejected, not left unverifiable for want of one");

  const spent: QueryResult = { ok: false, reason: "budget", message: "time budget exhausted" };
  const [late] = await verify({ ...fakeDb(answer({ same_definition: 0 })), query: async () => spent }, config, views, claims({ suspicions }), noKeys, noLeaves);
  assert.deepEqual(late?.numbers, { sameDefinition: 0 }, "read from the catalog outside the budget, as the extract is, since it reads no rows");
});

test("a duplicate between a table and a view is still measured by its rows, and one beside a materialized view never refreshed is still empty", async () => {
  const suspicions: Claims["suspicions"] = [
    { kind: "duplicate_entity", tables: ["orders", "shipped_orders"], detail: "same rows" },
    { kind: "duplicate_entity", tables: ["orders", "order_totals"], detail: "same rows" },
  ];
  const tables = extractOf(table("orders", 500), table("shipped_orders", -1, { kind: "view" }), table("order_totals", 0, { kind: "materialized view", populated: false }));
  const db = fakeDb(answer({ total: "500", matched: "200" }), answer({ total: "200", matched: "200" }));
  const [view, never] = await verify(db, config, tables, claims({ suspicions }), noKeys, noLeaves);
  assert.deepEqual(view?.numbers, { total: 500, matched: 200, sharedColumns: 3, overlap: 0.4, totalReverse: 200, matchedReverse: 200, overlapReverse: 1 }, "the table's sampled rows, intersected with the view's, then the view's with the table's");
  assert.match(db.queries[0] ?? "", /INTERSECT SELECT b\."id", b\."customer_id", b\."make" FROM "public"\."shipped_orders" b/);
  assert.match(db.queries[1] ?? "", /FROM \(SELECT \* FROM "public"\."shipped_orders" LIMIT \d+\) a\)[\s\S]*INTERSECT SELECT b\."id", b\."customer_id", b\."make" FROM "public"\."orders" b/, "a view has no size, so its rows are read in the plain form, never with TABLESAMPLE");
  assert.deepEqual([never?.empty, never?.skipped], [true, "a materialized view that has never been refreshed cannot be read"], "no rows can be read on one side, and a table has no definition to compare");
});

test("a suspicion that names more than one table says which one its numbers are over, even from a sample that held no rows, and one over its only table, or with no numbers, names none", async () => {
  const suspicions: Claims["suspicions"] = [
    { kind: "duplicate_entity", tables: ["products", "products_legacy"], detail: "same rows" },
    { kind: "missing_key", tables: ["products", "products_legacy"], detail: "no keys" },
    { kind: "missing_key", tables: ["products"], detail: "no key" },
    { kind: "other", tables: ["products", "products_legacy"], detail: "cannot be measured" },
    { kind: "duplicate_entity", tables: ["drafts", "products"], detail: "same rows" },
  ];
  // drafts has no row estimate, so it is sampled, and the sample holds no rows.
  const tables = extractOf(table("products", 80), table("products_legacy", 70), table("drafts", -1));
  const db = fakeDb(answer({ total: "80", matched: "70" }), answer({ total: "70", matched: "70" }), answer({ total: "0", matched: "0" }));
  const [duplicate, keys, key, other, drafts] = await verify(db, config, tables, claims({ suspicions }), noKeys, noLeaves);
  assert.equal(duplicate?.over, "products", "the overlap is a share of products' rows, and the measurement says so by name");
  assert.equal(keys?.over, "products", "the key is looked up on the first table alone");
  assert.equal(key?.over, undefined, "a suspicion that names one table needs no name beside its numbers");
  assert.equal(other?.over, undefined, "nothing was measured, so over no table");
  assert.deepEqual([drafts?.skipped, drafts?.over], ["no non-null rows to test", "drafts"], "an empty sample still has numbers, total 0 of drafts' rows, and they say whose");
});

test("a missing key of a view or a materialized view, refreshed or never, is rejected from the catalog: neither can have a primary key, and nothing runs", async () => {
  const db = fakeDb();
  const relations = extractOf(
    table("shipped_orders", -1, { kind: "view", primaryKey: null }),
    table("order_totals", 0, { kind: "materialized view", populated: false, primaryKey: null }),
    table("monthly_totals", 12, { kind: "materialized view", populated: true, primaryKey: null }),
  );
  const suspicions: Claims["suspicions"] = ["shipped_orders", "order_totals", "monthly_totals"].map((name) => ({ kind: "missing_key", tables: [name], detail: "no primary key" }));
  const measurements = await verify(db, config, relations, claims({ suspicions }), noKeys, noLeaves);
  assert.deepEqual(db.queries, [], "the catalog answers, even of a materialized view no one can read");
  assert.deepEqual(
    measurements.map((m) => m.numbers),
    [{ canHavePrimaryKey: 0 }, { canHavePrimaryKey: 0 }, { canHavePrimaryKey: 0 }],
    "not hasPrimaryKey 0, which reads as a key that is missing: none can be there",
  );
  assert.deepEqual(measurements.map((m) => m.query), [
    "-- from the schema: pg_class.relkind is 'v' for shipped_orders, a view, which cannot have a primary key",
    "-- from the schema: pg_class.relkind is 'm' for order_totals, a materialized view, which cannot have a primary key",
    "-- from the schema: pg_class.relkind is 'm' for monthly_totals, a materialized view, which cannot have a primary key",
  ]);
  assert.deepEqual(
    measurements.map((m) => [m.skipped, m.empty]),
    [[undefined, undefined], [undefined, undefined], [undefined, undefined]],
    "measured, not skipped, and not empty: whether it can be read or not, the relation is what the catalog says",
  );
  assert.deepEqual(measurements.map((m) => decide(m, config).status), ["rejected", "rejected", "rejected"], "a finding, and exit 2, for a key that cannot exist would be false");
});

test("a missing key of a table, partitioned or not, is measured by its primary key as before, and one that names a view first is measured over the view", async () => {
  const relations = extractOf(
    table("audit_log", 300, { primaryKey: null }),
    table("events", 1000, { primaryKey: null, partitions: { count: 3, withLocalForeignKeys: 0 } }),
    table("orders", 500),
    table("shipped_orders", -1, { kind: "view", primaryKey: null }),
  );
  const suspicions: Claims["suspicions"] = [
    { kind: "missing_key", tables: ["audit_log"], detail: "no primary key" },
    { kind: "missing_key", tables: ["events"], detail: "no primary key" },
    { kind: "missing_key", tables: ["orders"], detail: "no primary key" },
    { kind: "missing_key", tables: ["shipped_orders", "orders"], detail: "no keys" },
  ];
  const db = fakeDb();
  const [noKey, partitioned, keyed, viewFirst] = await verify(db, config, relations, claims({ suspicions }), noKeys, noLeaves);
  assert.deepEqual(db.queries, []);
  assert.deepEqual([noKey?.numbers, decide(noKey!, config).status], [{ hasPrimaryKey: 0 }, "confirmed"], "a table with no key is the finding it was");
  assert.deepEqual([partitioned?.numbers, decide(partitioned!, config).status], [{ hasPrimaryKey: 0 }, "confirmed"], "a partitioned table can have a key, so it is measured as a table");
  assert.deepEqual([keyed?.numbers, decide(keyed!, config).status], [{ hasPrimaryKey: 1 }, "rejected"]);
  assert.deepEqual(
    [viewFirst?.numbers, viewFirst?.over, decide(viewFirst!, config).status],
    [{ canHavePrimaryKey: 0 }, "shipped_orders", "rejected"],
    "over the first table it names, as every suspicion is, and it says which",
  );
});

test("a reference that is null on every sampled row is empty, and says how many rows it looked at", async () => {
  const db = fakeDb(answer({ total: "0", nulls: "50", orphans: "0" }));
  const [m] = await verify(db, config, extractOf(table("orders", 50), table("customers", 250)), claims({ relationships: [relationship("orders", "customers")] }), noKeys, noLeaves);
  assert.equal(m?.empty, true);
  assert.equal(m?.skipped, "no non-null rows to test");
  assert.deepEqual(m?.numbers, { total: 0, nulls: 50 });
});

const column = (name: string, type: string, distinct: number, visible: boolean) => ({ name, type, nullable: false, nullRate: 0, distinct, maxLength: 5, visible });

/**
 * comments, whose commentable_id points at photos where commentable_type is photo, as 480 sampled rows show it: a key,
 * which is visible, a categorical type, and an id and a note whose values are hidden.
 */
const comments = (rowEstimate: number) =>
  table("comments", rowEstimate, {
    columns: [column("id", "integer", 480, true), column("commentable_type", "text", 2, true), column("commentable_id", "integer", 100, false), column("note", "text", 480, false)],
  });
const photoBranch = (on = "commentable_type"): Claims => claims({ relationships: [{ ...relationship("comments", "photos", "commentable_id"), when: { column: on, equals: "photo" } }] });

test("a condition filters the sampled rows by a bound value, shown only in a note after the statement", async () => {
  const db = fakeDb(answer({ total: "180", nulls: "0", orphans: "60" }));
  const [m] = await verify(db, config, extractOf(comments(480), table("photos", 40)), photoBranch(), noKeys, noLeaves);
  assert.equal(db.queries.length, 1);
  assert.ok(db.queries[0]!.includes(`FROM (SELECT * FROM (SELECT * FROM "public"."comments" LIMIT 50000) w WHERE w."commentable_type"::text = $1) s)`), db.queries[0]!);
  assert.deepEqual(db.params[0], ["photo"], "the value travels as a parameter");
  assert.doesNotMatch(db.queries[0]!, /photo'/, "and never as text in the statement");
  assert.equal(m?.query, db.queries[0] + "\n-- $1 = 'photo'", "the query kept is the one run, before a note that gives $1");
  assert.deepEqual(m?.numbers, { total: 180, hits: 120, orphans: 60, hit: 120 / 180, nulls: 0, exact: 1 });
});

test("the plain-form retry and the text fallback send the condition's value too", async () => {
  const refused: QueryResult = { ok: false, reason: "error", message: "TABLESAMPLE is not supported here", sqlState: "0A000" };
  const db = fakeDb(refused, mismatch, refused, answer({ total: "18000", nulls: "0", orphans: "6000" }));
  const [m] = await verify(db, config, extractOf(comments(500_000), table("photos", 40)), photoBranch(), noKeys, noLeaves);
  assert.equal(db.queries.length, 4, "sampled, plain, then both again as text");
  assert.match(db.queries[0]!, /TABLESAMPLE BERNOULLI/);
  assert.match(db.queries[3]!, /t\."id"::text = o\.v::text/);
  assert.deepEqual(db.params, [["photo"], ["photo"], ["photo"], ["photo"]]);
  assert.equal(m?.query, db.queries[3] + "\n-- $1 = 'photo'");
});

test("a condition on a column the table lacks, or on one that is not categorical, is unverifiable and nothing runs", async () => {
  const db = fakeDb();
  const tables = extractOf(comments(480), table("photos", 40));
  const [unknown] = await verify(db, config, tables, photoBranch("kind"), noKeys, noLeaves);
  const [hidden] = await verify(db, config, tables, photoBranch("note"), noKeys, noLeaves);
  const [key] = await verify(db, config, tables, photoBranch("id"), noKeys, noLeaves);
  assert.deepEqual([unknown?.skipped, unknown?.empty], ["unknown column comments.kind", undefined]);
  assert.deepEqual([hidden?.skipped, hidden?.empty], ["comments.note is not categorical, so no condition on it is measured", undefined]);
  assert.deepEqual([key?.skipped, key?.empty], ["comments.id is not categorical, so no condition on it is measured", undefined], "a key is visible, and has a value per row");
  // An empty table shows no column's values, so it is empty before its condition is judged.
  const [empty] = await verify(db, config, extractOf(comments(0), table("photos", 40)), photoBranch("note"), noKeys, noLeaves);
  assert.deepEqual([empty?.skipped, empty?.empty], ["no non-null rows to test", true]);
  assert.deepEqual(db.queries, []);
});

test("against an integer key it leads, the join also counts the orphans past either end of it", async () => {
  const db = fakeDb(answer({ total: "500", nulls: "0", orphans: "60", orphans_above: "60", orphans_below: "0" }));
  const [m] = await verify(db, config, extractOf(table("orders", 500), table("customers", 250)), claims({ relationships: [relationship("orders", "customers")] }), noKeys, noLeaves);
  const ends =
    ', count(*) FILTER (WHERE f.v > (SELECT max(t."id") FROM "public"."customers" t)) AS orphans_above' +
    ', count(*) FILTER (WHERE f.v < (SELECT min(t."id") FROM "public"."customers" t)) AS orphans_below';
  assert.ok(db.queries[0]!.includes(`AS orphans${ends}\n`), db.queries[0]!);
  assert.deepEqual(m?.numbers, { total: 500, hits: 440, orphans: 60, hit: 0.88, nulls: 0, exact: 1, orphansAbove: 60, orphansBelow: 0 });
});

test("no orphan ends where a column is not an integer or the column does not lead the key", async () => {
  const counted = { total: "400", nulls: "0", orphans: "48" };
  const numbers = { total: 400, hits: 352, orphans: 48, hit: 0.88, nulls: 0, exact: 1 };
  const join = claims({ relationships: [relationship("orders", "customers")] });
  // The third target is only part of its key, so it is not unique and T8.10 measures its fan-out as well: that case
  // answers two statements and carries the two numbers more.
  const fan = answer({ matched_left: "352", output_rows: "352", max_rows_per_key: "1" });
  const cases: [string, Extract, QueryResult[], Record<string, number>][] = [
    ["a numeric from-column", extractOf(table("orders", 500, { columns: [column("customer_id", "numeric", 250, false)] }), table("customers", 250)), [], numbers],
    ["a numeric key", extractOf(table("orders", 500), table("customers", 250, { columns: [column("id", "numeric", 250, true)] })), [], numbers],
    [
      "a column second in the key",
      extractOf(table("orders", 500), table("customers", 250, { primaryKey: ["tenant_id", "id"] })),
      [fan],
      { ...numbers, maxRowsPerKey: 1, fanOut: 1 },
    ],
  ];
  for (const [label, extract, more, expected] of cases) {
    const db = fakeDb(answer(counted), ...more);
    const [m] = await verify(db, config, extract, join, noKeys, noLeaves);
    assert.doesNotMatch(db.queries[0]!, /orphans_/, label);
    assert.deepEqual(m?.numbers, expected, label);
  }
});

const key = (name: string, rowEstimate: number): IntegerKey => ({ schema: "public", name, column: "id", rowEstimate });
/** A probe's answer: how many values a key spans, as node-postgres returns a numeric, or none for an empty key. */
const span = (n: number | null) => answer({ span: n === null ? null : String(n) });
const weighed = (candidates: number, alsoFits: number) => answer({ candidates: String(candidates), also_fits: String(alsoFits) });
const allMatch = (n: number) => answer({ total: String(n), nulls: "0", orphans: "0" });
/** The relations a weighing compared a join with, in the order its statement names them. */
const arms = (sql: string) => [...sql.matchAll(/max\("id"\) AS hi FROM "public"\."(\w+)"/g)].map((m) => m[1]);

test("a join confirmed on inference from an integer column is weighed last, against the other dense keys, in one statement over its own sampled rows that returns two counts", async () => {
  const keys = async () => [key("customers", 250), key("orders", 500), key("products", 80)];
  const suspicion: Claims["suspicions"][number] = { kind: "inconsistent_values", tables: ["orders"], column: "make", detail: "Ford / ford" };
  const run = async (orders: number) => {
    const db = fakeDb(allMatch(500), answer({ distinct_values: "3", canonical_forms: "3" }), span(250), span(500), span(80), weighed(2, 2));
    const tables = extractOf(table("orders", orders), table("customers", 250), table("products", 80));
    const measurements = await verify(db, config, tables, claims({ relationships: [relationship("orders", "customers")], suspicions: [suspicion] }), keys, noLeaves);
    return { db, measurements };
  };
  const { db, measurements } = await run(500);
  const [m, s] = measurements;
  assert.equal(s?.claimId, "suspicion:inconsistent_values:orders.make", "the measurements keep the order of the claims");
  assert.match(db.queries[1]!, /distinct_values/, "every claim is measured before a join is weighed");
  assert.equal(db.queries[2], 'SELECT max("id")::numeric - min("id") + 1 AS span FROM "public"."customers"', "a probe returns how many values the key spans, never an end of it");
  assert.equal(
    db.queries[5],
    `SELECT count(*) AS candidates, count(*) FILTER (WHERE k.lo <= v.lo AND k.hi >= v.hi) AS also_fits
  FROM (SELECT min(f."customer_id") AS lo, max(f."customer_id") AS hi FROM (SELECT * FROM "public"."orders" LIMIT 50000) f) v,
       (SELECT min("id") AS lo, max("id") AS hi FROM "public"."orders"
        UNION ALL SELECT min("id") AS lo, max("id") AS hi FROM "public"."products") k`,
    "over the rows the join was measured on, against every dense key but the target",
  );
  assert.equal(m?.query, `${db.queries[0]};\n${db.queries[5]}`, "the query kept is the join's statement, then this one");
  assert.deepEqual(m?.numbers, { total: 500, hits: 500, orphans: 0, hit: 1, nulls: 0, exact: 1, candidates: 2, alsoFits: 2 });

  const sampled = await run(500_000);
  const source = "(SELECT * FROM \"public\".\"orders\" TABLESAMPLE BERNOULLI (10) REPEATABLE (1) LIMIT 150000)";
  assert.ok(sampled.db.queries[0]!.includes(source) && sampled.db.queries[5]!.includes(source), "both statements read the same rows");
});

test("a branch is weighed on its own rows with its value bound, and its query ends with the one note that gives $1 for both statements", async () => {
  const branch = claims({ relationships: [{ ...relationship("comments", "posts", "commentable_id"), when: { column: "commentable_type", equals: "post" } }] });
  const db = fakeDb(allMatch(300), span(480), span(40), span(100), weighed(2, 1));
  const tables = extractOf(comments(480), table("photos", 40), table("posts", 100));
  const [m] = await verify(db, config, tables, branch, async () => [key("comments", 480), key("photos", 40), key("posts", 100)], noLeaves);
  const rows = '(SELECT * FROM (SELECT * FROM "public"."comments" LIMIT 50000) w WHERE w."commentable_type"::text = $1) f';
  assert.ok(db.queries[4]!.includes(`FROM (SELECT min(f."commentable_id") AS lo, max(f."commentable_id") AS hi FROM ${rows}) v`), db.queries[4]!);
  assert.deepEqual(arms(db.queries[4]!), ["comments", "photos"]);
  assert.deepEqual(db.params, [["post"], [], [], [], ["post"]], "the value is bound to both statements, and to no probe");
  assert.equal(m?.query, `${db.queries[0]};\n${db.queries[4]}\n-- $1 = 'post'`);
  assert.deepEqual([m?.numbers.candidates, m?.numbers.alsoFits], [2, 1]);
});

const timeout: QueryResult = { ok: false, reason: "timeout", message: "canceling statement due to statement timeout", sqlState: "57014" };
/** How each statement picks the rows of its source: one by one, by whole pages, or all of them up to a limit. */
const picked = (queries: string[]) => queries.map((sql) => /TABLESAMPLE (\w+)/.exec(sql)?.[1] ?? (/ LIMIT /.test(sql) ? "LIMIT" : "none"));

test("A1 a join whose rows cannot be read one by one in time is measured on whole pages, with its fan-out and its weighing, and says so", async () => {
  const fanned = answer({ matched_left: "500", output_rows: "1000", max_rows_per_key: "2" });
  const db = fakeDb(timeout, allMatch(500), fanned, span(250), weighed(1, 1));
  const tables = extractOf(table("events", 12_000_000), table("customers", 250, { primaryKey: ["tenant"] }), table("products", 80));
  const join = relationship("events", "customers");
  const [m] = await verify(db, config, tables, claims({ relationships: [join] }), async () => [key("products", 250)], noLeaves);
  assert.deepEqual(picked(db.queries), ["BERNOULLI", "SYSTEM", "SYSTEM", "none", "SYSTEM"], "the join, then again, its fan-out, the probe of a key and the weighing");
  assert.equal(m!.skipped, undefined);
  assert.deepEqual(m!.numbers, { total: 500, hits: 500, orphans: 0, hit: 1, nulls: 0, exact: 0, byPage: 1, maxRowsPerKey: 2, fanOut: 2, candidates: 1, alsoFits: 1 });
  assert.doesNotMatch(m!.query, /BERNOULLI/, "the query kept is the one that gave the numbers");
  assert.match(joinLine(join, { status: "confirmed", measurement: m! }), /events was sampled by whole pages, since reading its rows one by one took too long: rows written together are in the sample together or not at all, so the share may be further off\./);
});

test("A2 the time is lost once: a later join out of as many rows goes straight to pages, one out of fewer does not", async () => {
  const db = fakeDb(timeout, allMatch(500), allMatch(500), allMatch(500), allMatch(500));
  const tables = extractOf(table("events", 12_000_000), table("visits", 30_000_000), table("orders", 400_000), table("customers", 250), table("products", 80));
  const joins = ["events", "visits", "orders"].map((from) => relationship(from, "customers"));
  const measurements = await verify(db, config, tables, claims({ relationships: [...joins, relationship("events", "products")] }), noKeys, noLeaves);
  assert.deepEqual(picked(db.queries), ["BERNOULLI", "SYSTEM", "SYSTEM", "BERNOULLI", "SYSTEM"], "events, twice; visits; orders; events again");
  assert.deepEqual(measurements.map((m) => m.numbers.byPage), [1, 1, undefined, 1]);
});

test("A2 where pages take too long too the target is what does: the join is not measured, and the next one out of the table is read row by row", async () => {
  const db = fakeDb(timeout, timeout, allMatch(500));
  const tables = extractOf(table("events", 12_000_000), table("logs", 90_000_000, { primaryKey: null }), table("customers", 250));
  const [first, second] = await verify(db, config, tables, claims({ relationships: [relationship("events", "logs"), relationship("events", "customers")] }), noKeys, noLeaves);
  assert.deepEqual(picked(db.queries), ["BERNOULLI", "SYSTEM", "BERNOULLI"]);
  assert.deepEqual([first!.skipped, second!.numbers.hit, second!.numbers.byPage], ["canceling statement due to statement timeout", 1, undefined]);
  // Nor is a table read whole tried a second time: there is no other way to pick its rows.
  const small = fakeDb(timeout);
  const [m] = await verify(small, config, extractOf(table("orders", 500), table("customers", 250)), claims({ relationships: [relationship("orders", "customers")] }), noKeys, noLeaves);
  assert.deepEqual([picked(small.queries), m!.skipped], [["LIMIT"], "canceling statement due to statement timeout"]);
  // And a join that failed for another reason than the time its statement had would fail by pages too.
  const spent = fakeDb({ ok: false, reason: "budget", message: "time budget exhausted" });
  const [none] = await verify(spent, config, tables, claims({ relationships: [relationship("events", "customers")] }), noKeys, noLeaves);
  assert.deepEqual([picked(spent.queries), none!.skipped], [["BERNOULLI"], "time budget exhausted"]);
});

test("A3 check measures a join by the way its snapshot was measured: by pages where the run had to, and row by row where it did not", async () => {
  const join = relationship("events", "customers");
  const tables = extractOf(table("events", 12_000_000), table("customers", 250));
  const earlier = (numbers: Record<string, number>) => ({ [relationshipId(join)]: { status: "confirmed" as const, measurement: { claimId: relationshipId(join), kind: "relationship" as const, query: "", numbers } } });
  for (const [numbers, way] of [[{ hit: 1, byPage: 1 }, "SYSTEM"], [{ hit: 1 }, "BERNOULLI"]] as const) {
    const db = fakeDb(allMatch(500));
    const [m] = await verify(db, config, tables, claims({ relationships: [join] }), noKeys, noLeaves, earlier(numbers));
    assert.deepEqual([picked(db.queries), m!.numbers.byPage], [[way], way === "SYSTEM" ? 1 : undefined]);
  }
  // A snapshot of before 0.5.2 sampled every join by pages, and so does check of it: nothing took too long there.
  const old = fakeDb(allMatch(500));
  const [m] = await verify(old, { ...config, joinSampleMethod: "system" }, tables, claims({ relationships: [join] }), noKeys, noLeaves, earlier({ hit: 1 }));
  assert.deepEqual([picked(old.queries), m!.numbers.byPage], [["SYSTEM"], undefined]);
});

test("a join stated, declared, broken, empty or unmeasured, or from a column that is not an integer, is not weighed", async () => {
  const keys = async () => [key("customers", 250), key("orders", 500), key("products", 80)];
  const join = claims({ relationships: [relationship("orders", "customers")] });
  const tables = extractOf(table("orders", 500), table("customers", 250));
  const declared = table("orders", 500, { foreignKeys: [{ columns: ["customer_id"], refTable: "customers", refColumns: ["id"] }] });
  const numeric = table("orders", 500, { columns: [column("customer_id", "numeric", 250, false)] });
  const cases: [string, Claims, Extract, QueryResult][] = [
    ["stated", claims({ relationships: [{ ...relationship("orders", "customers"), basis: "stated" }] }), tables, allMatch(500)],
    ["declared, though the claim says inferred", join, extractOf(declared, table("customers", 250)), allMatch(500)],
    ["broken", join, tables, answer({ total: "500", nulls: "0", orphans: "60" })],
    ["empty", join, tables, answer({ total: "0", nulls: "500", orphans: "0" })],
    ["unmeasured", join, tables, { ok: false, reason: "timeout", message: "canceling statement due to statement timeout" }],
    ["from a numeric column", join, extractOf(numeric, table("customers", 250)), allMatch(500)],
  ];
  for (const [label, c, extract, reply] of cases) {
    // Answers for the probes and the weighing too, so that a join weighed by mistake is counted, not refused.
    const db = fakeDb(reply, span(250), span(500), span(80), weighed(2, 2));
    const [m] = await verify(db, config, extract, c, keys, noLeaves);
    assert.equal(db.queries.length, 1, label);
    assert.equal(m?.numbers.alsoFits, undefined, label);
  }
  // With the same answers, the join inferred from an integer column and confirmed is weighed.
  const db = fakeDb(allMatch(500), span(250), span(500), span(80), weighed(2, 2));
  const [m] = await verify(db, config, tables, join, keys, noLeaves);
  assert.deepEqual([db.queries.length, m?.numbers.candidates, m?.numbers.alsoFits], [5, 2, 2]);
});

test("the weighing leaves out the target, the from-column's own key, and a key that is empty, sparse or unreadable, and probes the keys once for every join", async () => {
  const keys = [key("customers", 250), key("vehicles", 120), key("audit", 300), key("cars", 10), key("sparse", 100), key("products", 80)];
  // vehicles.id is vehicles' own key, so the key that holds exactly its values is no evidence against it.
  const joins = claims({ relationships: [relationship("orders", "customers"), relationship("vehicles", "customers", "id")] });
  const tables = extractOf(table("orders", 500), table("vehicles", 120), table("customers", 250));
  const unreadable: QueryResult = { ok: false, reason: "error", message: "permission denied for table audit", sqlState: "42501" };

  const db = fakeDb(allMatch(500), allMatch(120), span(250), span(120), unreadable, span(null), span(991), span(80), weighed(2, 2), weighed(1, 1));
  const [orders, vehicles] = await verify(db, config, tables, joins, async () => keys, noLeaves);
  const probed = db.queries.slice(2, 8).map((sql) => /FROM "public"\."(\w+)"$/.exec(sql)?.[1]);
  assert.deepEqual(probed, ["customers", "vehicles", "audit", "cars", "sparse", "products"], "in the order given, once for both joins");
  assert.deepEqual(arms(db.queries[8]!), ["vehicles", "products"], "orders: not its target customers, nor audit, cars or sparse");
  assert.deepEqual(arms(db.queries[9]!), ["products"], "vehicles.id: not vehicles' own key either");
  assert.deepEqual([orders?.numbers.candidates, orders?.numbers.alsoFits, vehicles?.numbers.candidates, vehicles?.numbers.alsoFits], [2, 2, 1, 1]);

  const two = fakeDb(allMatch(500), allMatch(120), span(250), span(120), weighed(1, 1));
  const [twoOrders, twoVehicles] = await verify(two, config, tables, joins, async () => keys.slice(0, 2), noLeaves);
  assert.equal(two.queries.length, 5, "two probes, and one weighing: vehicles has no key left to be weighed against");
  assert.deepEqual(arms(two.queries[4]!), ["vehicles"]);
  assert.deepEqual([twoOrders?.numbers.alsoFits, twoVehicles?.numbers.alsoFits], [1, undefined]);
});

test("out of budget, the weighing claims nothing either way, and the measurement says why", async () => {
  const spent: QueryResult = { ok: false, reason: "budget", message: "time budget exhausted" };
  const keys = async () => [key("customers", 250), key("orders", 500)];
  const join = claims({ relationships: [relationship("orders", "customers")] });
  const tables = extractOf(table("orders", 500), table("customers", 250));

  const db = fakeDb(allMatch(500), span(250), span(500), spent);
  const [m] = await verify(db, config, tables, join, keys, noLeaves);
  assert.equal(db.queries.length, 4, "the weighing was tried");
  assert.deepEqual(m?.numbers, { total: 500, hits: 500, orphans: 0, hit: 1, nulls: 0, exact: 1 }, "the join's own numbers: an alsoFits of 0 would say that no other key holds its values");
  assert.equal(m?.query, db.queries[0]);
  assert.equal(m?.skipped, undefined, "the join itself was measured");
  assert.equal(m?.weighingSkipped, "time budget exhausted", "or the join would read like one that fits no other key");
  assert.equal(decide(m!, config).status, "confirmed");

  const probes = fakeDb(allMatch(500), spent, spent);
  const [n] = await verify(probes, config, tables, join, keys, noLeaves);
  assert.equal(probes.queries.length, 3, "no key was found dense, so there is nothing to weigh against");
  assert.equal(n?.numbers.alsoFits, undefined);
  assert.equal(n?.weighingSkipped, "time budget exhausted", "not because there is none");

  // With a key that could not be probed beside one it was weighed against, it was weighed; and with no other key there
  // is nothing it would fit.
  const beside = fakeDb(allMatch(500), span(250), span(500), spent, weighed(1, 1));
  const [w] = await verify(beside, config, tables, join, async () => [...(await keys()), key("products", 80)], noLeaves);
  assert.deepEqual([w?.numbers.candidates, w?.weighingSkipped], [1, undefined]);
  const alone = fakeDb(allMatch(500), span(250));
  const [a] = await verify(alone, config, tables, join, async () => [key("customers", 250)], noLeaves);
  assert.deepEqual([a?.numbers.candidates, a?.weighingSkipped], [undefined, undefined]);
});

/** vehicles, dated by one timestamp column, and the suspicion that it is dead. */
const vehicles = table("vehicles", 120, {
  columns: [{ name: "registered_at", type: "timestamp with time zone", nullable: false, nullRate: 0, distinct: 0, maxLength: 0, visible: false }],
});
const deadVehicles = claims({ suspicions: [{ kind: "dead_table", tables: ["vehicles"], detail: "replaced by a newer table" }] });

test("what a run found on its own is measured like a claim, once, and is dropped when it cannot be", async () => {
  const on = (column: string, detail = ""): Claims["suspicions"][number] => ({ kind: "inconsistent_values", tables: ["orders"], column, detail });
  const tables = extractOf(table("orders", 500));
  const claimed = claims({ suspicions: [on("make", "Ford / ford")] });
  const spent: QueryResult = { ok: false, reason: "budget", message: "time budget exhausted" };
  const db = fakeDb(answer({ distinct_values: "5", canonical_forms: "3" }), spent);
  const { suspicions, measurements } = await verifyFound(db, config, tables, claimed, [on("make"), on("id"), on("customer_id")], noLeaves);
  assert.equal(db.queries.length, 2, "the one a model claimed is measured already");
  assert.deepEqual(suspicions, [on("id")], "one with no measurement would read as a model's guess");
  assert.deepEqual(measurements.map((m) => [m.claimId, m.numbers]), [["suspicion:inconsistent_values:orders.id", { distinctValues: 5, canonicalForms: 3, collisions: 2 }]]);
  assert.deepEqual(await verifyFound(fakeDb(), config, tables, claimed, [], noLeaves), { suspicions: [], measurements: [] });
});

test("the dead-table age is counted in whole days by the statement, so the number kept is the number it reruns to", async () => {
  const db = fakeDb(answer({ count: 120, age_days: "3" }));
  const [m] = await verify(db, config, extractOf(vehicles), deadVehicles, noKeys, noLeaves);
  // Rounded up: a whole number over staleAfterDays exactly when the age is, so a table 90 days and an hour old is dead at 90.
  assert.equal(m?.query, 'SELECT count(*)::float8 AS count, ceil(EXTRACT(EPOCH FROM (now() - greatest(max("registered_at") FILTER (WHERE "registered_at" <= now())))) / 86400) AS age_days FROM "public"."vehicles"');
  assert.deepEqual(m?.numbers, { exact: 1, count: 120, ageDays: 3 });
});

test("the dead-table age is the newest value up to now over every date and timestamp column: a date still to come, such as an expiry, keeps no table alive", async () => {
  const dated = table("passes", 120, {
    columns: [
      { name: "issued_on", type: "date", nullable: false, nullRate: 0, distinct: 0, maxLength: 0, visible: false },
      { name: "expires_at", type: "timestamp without time zone", nullable: true, nullRate: 0, distinct: 0, maxLength: 0, visible: false },
      { name: "note", type: "text", nullable: true, nullRate: 0, distinct: 0, maxLength: 0, visible: false },
    ],
  });
  const db = fakeDb(answer({ count: 120, age_days: "400" }));
  const [m] = await verify(db, config, extractOf(dated), claims({ suspicions: [{ kind: "dead_table", tables: ["passes"], detail: "old" }] }), noKeys, noLeaves);
  assert.equal(
    m?.query,
    'SELECT count(*)::float8 AS count, ceil(EXTRACT(EPOCH FROM (now() - greatest(max("issued_on") FILTER (WHERE "issued_on" <= now()), max("expires_at") FILTER (WHERE "expires_at" <= now())))) / 86400) AS age_days FROM "public"."passes"',
  );
  assert.deepEqual(m?.numbers, { exact: 1, count: 120, ageDays: 400 });
});

test("a column --hide names dates no table: its newest value is a value, so the age is read from the other columns, or not at all", async () => {
  const columns = [
    { name: "issued_on", type: "date", nullable: false, nullRate: 0, distinct: 0, maxLength: 0, visible: false },
    { name: "seen_at", type: "timestamp with time zone", nullable: false, nullRate: 0, distinct: 0, maxLength: 0, visible: false, hidden: true as const },
  ];
  const suspicion = claims({ suspicions: [{ kind: "dead_table", tables: ["visits"], detail: "old" }] });
  const [one] = await verify(fakeDb(answer({ count: 120, age_days: "4" })), config, extractOf(table("visits", 120, { columns })), suspicion, noKeys, noLeaves);
  assert.equal(one?.query, 'SELECT count(*)::float8 AS count, ceil(EXTRACT(EPOCH FROM (now() - greatest(max("issued_on") FILTER (WHERE "issued_on" <= now())))) / 86400) AS age_days FROM "public"."visits"');
  const [none] = await verify(fakeDb(answer({ count: 120, age_days: null })), config, extractOf(table("visits", 120, { columns: [columns[1]!] })), suspicion, noKeys, noLeaves);
  assert.doesNotMatch(none?.query ?? "", /seen_at/);
});

test("a dead-table age asks for a table's indexes only when the table is large, and reads every row when the catalog does not answer", async () => {
  const small = fakeDb(answer({ count: 120, age_days: "3" }));
  await verify(small, config, extractOf(vehicles), deadVehicles, noKeys, noLeaves);
  assert.equal(small.queries.length, 1, "a small table is counted, and so read whole whatever its indexes");

  const large = extractOf({ ...vehicles, rowEstimate: 2_000_000 });
  const indexed = fakeDb(answer({ name: "registered_at" }), answer({ count: 2_000_000, age_days: "3" }));
  const [m] = await verify(indexed, config, large, deadVehicles, noKeys, noLeaves);
  assert.deepEqual(indexed.params, [['"public"."vehicles"'], []], "the name is bound, and is quoted as the catalog reads it");
  assert.equal(
    m?.query,
    'SELECT 2000000::float8 AS count, ceil(EXTRACT(EPOCH FROM (now() - greatest((SELECT max("registered_at") FROM "public"."vehicles" WHERE "registered_at" <= now())))) / 86400) AS age_days',
  );
  assert.deepEqual(m?.numbers, { exact: 0, count: 2_000_000, ageDays: 3 });

  const timedOut: QueryResult = { ok: false, reason: "timeout", message: "canceling statement due to statement timeout", sqlState: "57014" };
  const silent = fakeDb(timedOut, answer({ count: 2_000_000, age_days: "200" }), answer({ count: 2_000_000, age_days: "199" }));
  const [n] = await verify(silent, config, large, deadVehicles, noKeys, noLeaves);
  assert.match(n?.query ?? "", /max\("registered_at"\) FILTER .* FROM "public"."vehicles"$/);
  assert.deepEqual(n?.numbers, { exact: 0, count: 2_000_000, ageDays: 199 });
});

test("a sample's age settles a dead-table suspicion only up to staleAfterDays; over it, with none, or with no sample, every row is read", async () => {
  const large = extractOf({ ...vehicles, rowEstimate: 2_000_000 });
  const measure = async (...sampled: QueryResult[]) => {
    const db = fakeDb({ ok: true, rows: [] }, ...sampled, answer({ count: 2_000_000, age_days: "7" }));
    const [m] = await verify(db, config, large, deadVehicles, noKeys, noLeaves);
    return { m, last: db.queries.at(-1)! };
  };
  const limit = await measure(answer({ count: 2_000_000, age_days: String(config.staleAfterDays) }));
  assert.deepEqual(limit.m?.numbers, { exact: 0, count: 2_000_000, ageDaysAtMost: config.staleAfterDays });
  assert.equal(limit.m?.query, limit.last, "the query kept is the one over the sample");
  assert.match(limit.last, /TABLESAMPLE SYSTEM/);

  const failed: QueryResult = { ok: false, reason: "timeout", message: "canceling statement due to statement timeout", sqlState: "57014" };
  for (const sampled of [answer({ count: 2_000_000, age_days: String(config.staleAfterDays + 1) }), answer({ count: 2_000_000, age_days: null }), failed]) {
    const { m, last } = await measure(sampled);
    assert.deepEqual(m?.numbers, { exact: 0, count: 2_000_000, ageDays: 7 }, "the newest value of all, not the sample's");
    assert.equal(m?.query, last);
    assert.doesNotMatch(last, /TABLESAMPLE/);
  }
});

test("a dead-table age that is not a finite number is left out", async () => {
  // On Postgres 17 and later, now() less an infinite timestamp is an infinite interval, and its age -Infinity, which
  // JSON writes as null.
  const [m] = await verify(fakeDb(answer({ count: 120, age_days: "-Infinity" })), config, extractOf(vehicles), deadVehicles, noKeys, noLeaves);
  assert.deepEqual(m?.numbers, { exact: 1, count: 120 });
});

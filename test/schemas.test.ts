import { test } from "node:test";
import assert from "node:assert/strict";
import { claimsSchema, findTable, relationshipId, sqlString } from "../src/schemas.js";

const tables = [
  { name: "orders", schema: "public" },
  { name: "Orders", schema: "public" },
  { name: "app.events", schema: "app" },
];

test("a claim's table name is matched exactly first, then regardless of case, by display or qualified name", () => {
  assert.equal(findTable(tables, "Orders")?.name, "Orders", "an exact match wins over a case-insensitive one");
  assert.equal(findTable(tables, "ORDERS")?.name, "orders", "the first case-insensitive match otherwise");
  assert.equal(findTable(tables, "public.orders")?.name, "orders", "the qualified spelling of a public table");
  assert.equal(findTable(tables, " app.events ")?.name, "app.events");
  assert.equal(findTable(tables, "APP.EVENTS")?.name, "app.events");
  assert.equal(findTable(tables, "events"), undefined, "a bare name outside public is not guessed");
  assert.equal(findTable(tables, undefined), undefined);
});

test("a table of public with a dot in its name is found by its name alone, unless another relation is called that", () => {
  const dotted = { name: "public.sales.orders", schema: "public" };
  assert.equal(findTable([dotted], "public.sales.orders"), dotted);
  assert.equal(findTable([dotted], "sales.orders"), dotted, "as every version up to 0.6.0 spelled it, so a snapshot from then still names it");
  const inSales = { name: "sales.orders", schema: "sales" };
  assert.equal(findTable([dotted, inSales], "sales.orders"), inSales, "a relation's own name wins over another's second spelling, whichever comes first");
  assert.equal(findTable([dotted, inSales], "Sales.Orders"), inSales, "regardless of case too");
  assert.equal(findTable([dotted, inSales], "public.sales.orders"), dotted);
});

test("validated claims spell every table as the extract does, and are deduplicated after that", () => {
  const relationship = (from: string, basis: "stated" | "inferred") => ({ from: { table: from, column: "customer_id" }, to: { table: "public.orders", column: "id" }, basis, confidence: 0.5, reason: "x" });
  const claims = claimsSchema(tables).parse({
    entities: [{ name: "order", primaryTable: "ORDERS", referencedIn: ["App.Events", "nowhere"], basis: "inferred", confidence: 1, reason: "x" }],
    tables: [{ name: "public.orders", purpose: "p", grain: "g", basis: "inferred", confidence: 1 }],
    relationships: [relationship("app.events", "inferred"), relationship("APP.EVENTS", "stated"), relationship("Orders", "inferred")],
    suspicions: [
      { kind: "dead_table", tables: ["Public.Orders"], detail: "a" },
      { kind: "dead_table", tables: ["orders"], detail: "b" },
    ],
  });
  assert.deepEqual(claims.entities[0], { name: "order", primaryTable: "orders", referencedIn: ["app.events", "nowhere"], basis: "inferred", confidence: 1, reason: "x" }, "an unknown name is kept as spelled");
  assert.equal(claims.tables[0]!.name, "orders");
  assert.deepEqual(
    claims.relationships.map((r) => [r.from.table, r.basis]),
    [["app.events", "stated"], ["Orders", "inferred"]],
    "two spellings of one relationship are one claim, and the stated copy wins; a table that differs only by case is another table",
  );
  assert.deepEqual(claims.suspicions, [{ kind: "dead_table", tables: ["orders"], detail: "a; b" }], "suspicions on one table merge their details");
});

test("copies of one claim come to the same claim whatever order the reply gives them in", () => {
  const join = (confidence: number, reason: string) => ({ from: { table: "orders", column: "customer_id" }, to: { table: "customers", column: "id" }, basis: "inferred", confidence, reason });
  const dead = (detail: string) => ({ kind: "dead_table", tables: ["cars"], detail });
  const reply = { relationships: [join(0.8, "named like it"), join(0.9, "orders belong to customers")], suspicions: [dead("empty beside vehicles"), dead("empty"), dead("empty")] };
  const reversed = { relationships: [...reply.relationships].reverse(), suspicions: [...reply.suspicions].reverse() };
  const [forward, backward] = [reply, reversed].map((r) => claimsSchema([]).parse(r));

  assert.deepEqual(backward, forward);
  assert.deepEqual(forward!.relationships.map((r) => r.reason), ["named like it"], "of two copies with one basis, the one whose text sorts first");
  assert.deepEqual(forward!.suspicions.map((s) => s.detail), ["empty; empty beside vehicles"], "each detail once, in code-unit order, one inside another or not");
});

test("a join's basis is the catalog's, whatever the answer says: stated where a foreign key declares it, on the relation or on a partition of it, and inferred everywhere else", () => {
  const key = (columns: string[], refTable: string, refColumns: string[]) => ({ columns, refTable, refColumns });
  const catalog = [
    { name: "orders", schema: "public", foreignKeys: [key(["customer_id"], "customers", ["id"])] },
    { name: "payments", schema: "public", foreignKeys: [], partitionForeignKeys: [{ ...key(["order_id"], "orders", ["id"]), partitions: 2 }] },
    { name: "lines", schema: "public", foreignKeys: [key(["tenant", "order_id"], "orders", ["tenant", "id"])] },
    { name: "customers", schema: "public", foreignKeys: [] },
  ];
  type Side = string | string[];
  const join = (table: string, column: Side, to: string, toColumn: Side, basis: "stated" | "inferred") => ({ from: { table, column }, to: { table: to, column: toColumn }, basis, confidence: 0.9, reason: "x" });
  const cases: [string, ReturnType<typeof join>, "stated" | "inferred"][] = [
    ["declared, and called inferred", join("ORDERS", "customer_id", "customers", "id", "inferred"), "stated"],
    ["declared on partitions only", join("payments", "order_id", "orders", "id", "inferred"), "stated"],
    ["a key's pairs in another order", join("lines", ["order_id", "tenant"], "orders", ["id", "tenant"], "inferred"), "stated"],
    ["a key's columns paired otherwise", join("lines", ["order_id", "tenant"], "orders", ["tenant", "id"], "stated"), "inferred"],
    ["one column of a key over two", join("lines", "order_id", "orders", "id", "stated"), "inferred"],
    ["named like a key, and declared nowhere", join("customers", "id", "orders", "customer_id", "stated"), "inferred"],
    ["a table the database does not have", join("invoices", "order_id", "orders", "id", "stated"), "inferred"],
  ];
  for (const [what, given, basis] of cases) assert.equal(claimsSchema(catalog).parse({ relationships: [given] }).relationships[0]!.basis, basis, what);
  // A snapshot is read with no catalog beside it: its bases were settled by the run that wrote it.
  assert.equal(claimsSchema([]).parse({ relationships: [cases[5]![1]] }).relationships[0]!.basis, "stated");
});

test("a condition is part of a claim's id: each branch is a claim of its own, and one branch given twice is one", () => {
  const branch = (to: string, equals?: string) => ({
    from: { table: "comments", column: "commentable_id" },
    to: { table: to, column: "id" },
    ...(equals === undefined ? {} : { when: { column: "commentable_type", equals } }),
    basis: "inferred",
    confidence: 0.8,
    reason: "commentable_type selects the table",
  });
  const claims = claimsSchema([]).parse({ relationships: [branch("posts", "post"), branch("photos", "photo"), branch("posts"), branch("photos", "photo")] });
  assert.deepEqual(claims.relationships.map(relationshipId), [
    "relationship:comments.commentable_id->posts.id[commentable_type=post]",
    "relationship:comments.commentable_id->photos.id[commentable_type=photo]",
    "relationship:comments.commentable_id->posts.id",
  ]);
  assert.deepEqual(claims.relationships[1]!.when, { column: "commentable_type", equals: "photo" });
  assert.equal(claimsSchema([]).safeParse({ relationships: [{ ...branch("posts"), when: null }] }).success, false, "a null condition goes back to the model like any other invalid reply");
});

test("sqlString writes a value as SQL does, on one line", () => {
  assert.equal(sqlString("photo"), "'photo'");
  assert.equal(sqlString("x'; DROP"), "'x''; DROP'", "a quote is doubled");
  assert.equal(sqlString("a\\b"), "'a\\b'", "a backslash is itself in a standard string");
  assert.equal(sqlString("a\nb\\c"), "E'a\\nb\\\\c'", "a line break takes the E'' form, which escapes it and the backslash");
  assert.equal(sqlString("it's\r\n"), "E'it''s\\r\\n'");
});

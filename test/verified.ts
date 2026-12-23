// What a run measured, made by hand for the tests of what write.ts renders from it: a relation's facts, a verdict, a
// Verified with nothing in it, and the shop, the fixture's findings in small.

import type { TableFacts, Verdict, Verified } from "../src/schemas.js";

export const facts = (name: string, extra: Partial<TableFacts> = {}): TableFacts => ({ name, kind: "table", rowEstimate: 500, primaryKey: ["id"], categorical: {}, ...extra });
export const verdict = (status: Verdict["status"], numbers: Record<string, number> = {}, skipped?: string): Verdict => ({ status, measurement: { query: "SELECT 1", numbers }, ...(skipped ? { skipped } : {}) });
export const nothing: Verified = { version: 1, database: "x", relations: "1 table", claims: { entities: [], tables: [], relationships: [], suspicions: [], questions: [] }, verdicts: {}, fitsInContext: true, tables: [] };

/** The fixture's shop as the writer sees it: a broken join, a confirmed one with nulls, a rejected one, an empty one, and three suspicions. */
export const shop: Verified = {
  ...nothing,
  tables: [facts("orders", { categorical: { status: ["pending", "SHIPPED", "shipped"] } }), facts("customers", { rowEstimate: 250 }), facts("cars", { rowEstimate: 0 })],
  claims: {
    ...nothing.claims,
    tables: [{ name: "orders", purpose: "One row per customer order.", grain: "order", basis: "inferred", confidence: 0.9, notes: ["status is free text"] }],
    relationships: [
      { from: { table: "orders", column: "customer_id" }, to: { table: "customers", column: "id" }, basis: "inferred", confidence: 0.8, reason: "name" },
      { from: { table: "order_items", column: "order_id" }, to: { table: "orders", column: "id" }, basis: "stated", confidence: 1, reason: "fk" },
      { from: { table: "vehicles", column: "model_year" }, to: { table: "customers", column: "id" }, basis: "inferred", confidence: 0.2, reason: "guess" },
      { from: { table: "cars", column: "customer_id" }, to: { table: "customers", column: "id" }, basis: "inferred", confidence: 0.5, reason: "name" },
    ],
    suspicions: [
      { kind: "inconsistent_values", tables: ["orders"], column: "status", detail: "shipped / SHIPPED" },
      { kind: "other", tables: ["customers"], detail: "api_token is constant" },
      { kind: "dead_table", tables: ["cars"], detail: "empty beside vehicles" },
    ],
  },
  verdicts: {
    "relationship:orders.customer_id->customers.id": verdict("broken", { total: 500, hits: 440, orphans: 60, hit: 0.88, nulls: 0 }),
    "relationship:order_items.order_id->orders.id": verdict("confirmed", { total: 1080, hits: 1080, orphans: 0, hit: 1, nulls: 120 }),
    "relationship:vehicles.model_year->customers.id": verdict("rejected", { total: 120, hits: 0, orphans: 120, hit: 0, nulls: 0 }),
    "relationship:cars.customer_id->customers.id": verdict("empty", {}, "no non-null rows to test"),
    "suspicion:inconsistent_values:orders.status": verdict("confirmed", { distinctValues: 5, canonicalForms: 3, collisions: 2 }),
    "suspicion:other:customers": verdict("unverifiable", {}, "no measurement exists for this kind of suspicion"),
    "suspicion:dead_table:cars": verdict("confirmed", { count: 0, exact: 1 }),
  },
};

// What pg_get_viewdef printed for the same views on Postgres 12, 14, 16 and 18, fresh and restored into 16 from a
// dump of 12 and of 14: test/fixtures/viewdefs.json, whose "about" says how it was measured (T9.4).

import { readFileSync } from "node:fs";
import type { CatalogRelation } from "../src/schemas.js";

export const PRINTED_BY = ["12", "14", "16", "18", "12 restored into 16", "14 restored into 16"] as const;
export type PrintedBy = (typeof PRINTED_BY)[number];

/** One view of the measurement: its SQL and what each server printed for it; the fixture's two views were not restored. */
export type Shape = { name: string; sql: string; printed: Partial<Record<PrintedBy, string>> };

export const SHAPES: Shape[] = JSON.parse(readFileSync(new URL("./fixtures/viewdefs.json", import.meta.url), "utf8")).shapes;

/** The fixture's two views as the catalog describes them, each definition as the server named printed it, trimmed as extract trims it. */
export function fixtureViews(by: PrintedBy, edit = (definition: string) => definition): CatalogRelation[] {
  const definition = (name: string) => {
    const text = SHAPES.find((s) => s.name === `fixture ${name}`)?.printed[by];
    if (text === undefined) throw new Error(`no text of fixture ${name} printed by ${by}`);
    return edit(text.trim());
  };
  const columns = (list: [string, string][]) => list.map(([name, type]) => ({ name, type, nullable: true }));
  return [
    {
      name: "order_totals",
      schema: "public",
      kind: "materialized view",
      populated: false,
      definition: definition("order_totals"),
      primaryKey: null,
      foreignKeys: [],
      columns: columns([["customer_id", "integer"], ["orders", "bigint"], ["total_cents", "bigint"]]),
    },
    {
      name: "shipped_orders",
      schema: "public",
      kind: "view",
      definition: definition("shipped_orders"),
      primaryKey: null,
      foreignKeys: [],
      columns: columns([["id", "integer"], ["customer_id", "integer"], ["total_cents", "integer"], ["created_at", "timestamp with time zone"]]),
    },
  ];
}

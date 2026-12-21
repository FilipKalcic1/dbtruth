// contextualize.ts: Extract -> Claims. One call, prompt A, validated, with every table name spelled as the extract spells it;
// without a model, the claims the schema states itself.

import type { AskOptions, Model } from "./model.js";
import { claimsSchema, type Claims, type Extract } from "./schemas.js";

export function contextualize(model: Model, extract: Extract, options?: AskOptions): Promise<Claims> {
  return model.ask("contextualize", extract, claimsSchema(extract.tables), options);
}

/**
 * The claims a run without a model measures: every join a declared foreign key makes, basis "stated", as prompt A is
 * told to propose them, a key its partitions declare among them, measured over the whole partitioned table. A join no
 * key declares, a suspicion, and what a table is for need the model.
 */
export function declaredClaims(extract: Extract): Claims {
  const relationships = extract.tables.flatMap((t) => [
    // One column keeps the bare spelling a ColumnRef has always had; a composite key is passed as the list, which
    // columnsOf reads either way, so a declared key of two columns is measured as one key and not as two.
    ...t.foreignKeys.map((k) => ({
      from: { table: t.name, column: k.columns.length === 1 ? k.columns[0]! : k.columns },
      to: { table: k.refTable, column: k.refColumns.length === 1 ? k.refColumns[0]! : k.refColumns },
      basis: "stated",
      confidence: 1,
      reason: k.columns.length === 1 ? "a declared foreign key" : `a declared foreign key over ${k.columns.length} columns`,
    })),
    ...(t.partitionForeignKeys ?? []).map((k) => ({
      from: { table: t.name, column: k.columns.length === 1 ? k.columns[0]! : k.columns },
      to: { table: k.refTable, column: k.refColumns.length === 1 ? k.refColumns[0]! : k.refColumns },
      basis: "stated",
      confidence: 1,
      reason: `a foreign key declared on ${k.partitions} of the partitions of ${t.name}, not on ${t.name} itself`,
    })),
  ]);
  return claimsSchema(extract.tables).parse({ relationships });
}

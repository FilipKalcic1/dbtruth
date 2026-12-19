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
    ...t.foreignKeys.map((k) => ({ from: { table: t.name, column: k.column }, to: { table: k.refTable, column: k.refColumn }, basis: "stated", confidence: 1, reason: "a declared foreign key" })),
    ...(t.partitionForeignKeys ?? []).map((k) => ({
      from: { table: t.name, column: k.column },
      to: { table: k.refTable, column: k.refColumn },
      basis: "stated",
      confidence: 1,
      reason: `a foreign key declared on ${k.partitions} of the partitions of ${t.name}, not on ${t.name} itself`,
    })),
  ]);
  return claimsSchema(extract.tables).parse({ relationships });
}

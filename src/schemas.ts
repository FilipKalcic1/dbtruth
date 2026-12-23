// schemas.ts: the four objects that flow through the loop, the zod schema for
// the one the model produces (Claims), the one for the snapshot, which
// dbtruth reads back, and the one for what check reports, which --json
// prints.

import { z } from "zod";

// ---------- Extract: what the database looks like (facts) ----------

export type Column = {
  name: string;
  type: string;
  dated?: true; // typed as a domain over a date or a timestamp, which the type's name does not say
  nullable: boolean;
  comment?: string;
  nullRate: number; // on sample, 0..1
  distinct: number; // on sample
  maxLength: number; // characters in the longest value on the sample
  visible: boolean; // categorical, a declared key whose type can hold no text, or revealed: values shown to the model
  values?: unknown[]; // every distinct value on the sample, only when visible and categorical
  years?: [number, number]; // hidden date or timestamp columns: the years of the oldest and newest value
  hidden?: true; // named by --hide: never visible, no year range, and no value of it leaves the database
};

const RelationKindSchema = z.enum(["table", "view", "materialized view"]);
export type RelationKind = z.infer<typeof RelationKindSchema>;

/**
 * A declared foreign key. With period (Postgres 18), its last column is a range or a multirange, and the server holds a
 * row to be matched when the target's rows with the same other columns cover that range together.
 */
export type ForeignKey = { columns: string[]; refTable: string; refColumns: string[]; period?: true };

export type Table = {
  name: string; // displayName's: "table" in schema public, "schema.table" otherwise and for a table with a dot in its name
  schema: string;
  kind: RelationKind;
  comment?: string;
  definition?: string; // the SQL of a view or materialized view
  populated?: boolean; // materialized view: false when it has never been refreshed
  partitions?: { count: number; withLocalForeignKeys: number }; // a partitioned table stands for its partitions
  rowEstimate: number; // -1 when unknown: a view, or a table nothing could size, holding at least the sample size of rows
  estimateSource?: "catalog" | "partitions" | "pilot"; // where rowEstimate came from; none when it is a count, or unknown
  unmeasured?: string; // why the sample could not be read; null rates and distinct counts are then 0, since nothing was measured
  /** row level security filters this relation for the connected role: the rows read are not all of its rows (T8.3). */
  rowSecurity?: true;
  primaryKey: string[] | null;
  /** One entry per declared foreign key, its columns kept together in the catalog's order; one column is a list of one. */
  foreignKeys: ForeignKey[];
  // a partitioned table: the foreign keys its partitions declare and it does not, each with how many partitions declare
  // it. One column per entry: a partition's key is read to be proposed as the parent's, not measured through, so it
  // never reaches the tuple matching that a composite foreignKeys entry does.
  partitionForeignKeys?: (ForeignKey & { partitions: number })[];
  columns: Column[];
  samples: Record<string, unknown>[]; // cells hidden per column.visible
};

export type Extract = {
  database: string; // name only, never the URL
  tables: Table[];
  skipped: string[]; // over budget, and in what a model is sent also those dropped to fit its input
  schemaTokens: number; // size of the schema-only serialization
  unmatchedReveal: string[]; // --reveal entries that named no column
  unmatchedHide?: string[]; // --hide entries that named no column
};

/** A relation keyed by one integer column, with its row estimate: what verify weighs a join confirmed on inference against. */
export type IntegerKey = { schema: string; name: string; column: string; rowEstimate: number };

/** A relation as the catalog alone describes it, before it is sized or sampled. */
export type CatalogRelation = Omit<Table, "rowEstimate" | "estimateSource" | "unmeasured" | "columns" | "samples"> & {
  columns: Pick<Column, "name" | "type" | "dated" | "nullable" | "comment">[];
};

/** The schema-only view: what sizes the schema against an agent's context, and what the snapshot's fingerprint is taken over. */
export function schemaOnly(relations: CatalogRelation[]) {
  return relations.map((t) => ({
    name: t.name,
    kind: t.kind,
    comment: t.comment,
    definition: t.definition,
    populated: t.populated,
    partitions: t.partitions,
    primaryKey: t.primaryKey,
    // A key over one column is spelled as every 0.4.x spelled it, so the fingerprint of a schema that has no
    // composite key does not move and its snapshot still checks unchanged. A composite key's does move, once: up to
    // 0.4.5 it was serialized as one entry per column, which is the description this task corrects. The mark on a key
    // with a PERIOD stays out, so that a snapshot from before it still has the schema's fingerprint. A plain key replaced
    // by one with a PERIOD on the same columns therefore moves nothing here: check sees it in the join, which it measures
    // as the snapshot's run did.
    foreignKeys: t.foreignKeys.map(({ period: _period, ...k }) =>
      k.columns.length === 1 ? { column: k.columns[0]!, refTable: k.refTable, refColumn: k.refColumns[0]! } : k,
    ),
    columns: t.columns.map((c) => ({ name: c.name, type: c.type, nullable: c.nullable, comment: c.comment })),
  }));
}

// ---------- Claims: what the model thinks it means (hypotheses) ----------

const Basis = z.enum(["stated", "inferred"]);
const Confidence = z.number().min(0).max(1);
/**
 * One side of a relationship: a table and either one column or, for a key over more than one, its columns in the
 * catalog's order. One column stays a bare string, as every 0.4.x wrote it, so a snapshot from then parses and keys
 * the same claim.
 */
const ColumnRef = z.object({ table: z.string(), column: z.union([z.string(), z.array(z.string()).min(1)]) });

/** The columns of one side, always as a list. */
export function columnsOf(ref: { column: string | string[] }): string[] {
  return typeof ref.column === "string" ? [ref.column] : ref.column;
}

/** How a side is written for a reader and in an id: the column alone, or its columns in parentheses. */
export function spellColumns(columns: string[], separator = ","): string {
  return columns.length === 1 ? columns[0]! : `(${columns.join(separator)})`;
}

export const EntitySchema = z.object({
  name: z.string(),
  primaryTable: z.string(),
  referencedIn: z.array(z.string()).default([]),
  basis: Basis,
  confidence: Confidence,
  reason: z.string(),
});

export const TableMeaningSchema = z.object({
  name: z.string(),
  purpose: z.string(),
  grain: z.string(),
  basis: Basis,
  confidence: Confidence,
  notes: z.array(z.string()).default([]),
});

export const RelationshipSchema = z.object({
  from: ColumnRef,
  to: ColumnRef,
  // Only on the from-table's rows where this column holds this value, as text: one branch of a polymorphic reference.
  when: z.object({ column: z.string(), equals: z.string() }).optional(),
  basis: Basis,
  confidence: Confidence,
  reason: z.string(),
});

export const SuspicionKind = z.enum(["duplicate_entity", "dead_table", "inconsistent_values", "missing_key", "other"]);

export const SuspicionSchema = z.object({
  kind: SuspicionKind,
  tables: z.array(z.string()).min(1),
  column: z.string().optional(),
  detail: z.string(),
});

export type Relationship = z.infer<typeof RelationshipSchema>;
export type Suspicion = z.infer<typeof SuspicionSchema>;

/**
 * Stable, readable id for a claim. The writer sees these keys next to the verdicts. A condition is part of it, so each
 * branch is a claim. One column is spelled bare, as every 0.4.x spelled it, so a snapshot from then keys the same
 * claim; a key over more than one lists its columns in parentheses.
 */
export function relationshipId(r: Relationship): string {
  const side = (ref: Relationship["from"]) => `${ref.table}.${spellColumns(columnsOf(ref))}`;
  return `relationship:${side(r.from)}->${side(r.to)}${r.when ? `[${r.when.column}=${r.when.equals}]` : ""}`;
}

export function suspicionId(s: Suspicion): string {
  return `suspicion:${s.kind}:${s.tables.join("+")}${s.column ? "." + s.column : ""}`;
}

/** A value as SQL writes a string, on one line wherever it is shown: quotes doubled; a value with a line break in E'' form, backslashes, CR and LF escaped. */
export function sqlString(value: string): string {
  const quoted = value.replace(/'/g, "''");
  return /[\r\n]/.test(value) ? `E'${quoted.replace(/\\/g, "\\\\").replace(/\r/g, "\\r").replace(/\n/g, "\\n")}'` : `'${quoted}'`;
}

/** A column's name as SQL takes it: in quotes where the server would read another without them, as of one with a capital letter. */
export function sqlName(name: string): string {
  return /^[a-z_][a-z0-9_$]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

const ClaimsShape = z.object({
  entities: z.array(EntitySchema).default([]),
  tables: z.array(TableMeaningSchema).default([]),
  relationships: z.array(RelationshipSchema).default([]),
  suspicions: z.array(SuspicionSchema).default([]),
  questions: z.array(z.string()).default([]),
});

/**
 * The relation a claim names, by the display name or, in public, the other spelling of it: with its schema, or without
 * the one a dot in the table's name puts there. An exact match first, then regardless of case, and in each a display
 * name before another relation's second spelling. Undefined when the claim names nothing the extract has.
 */
export function findTable<T extends { name: string; schema: string }>(tables: T[], name: string | undefined): T | undefined {
  if (name === undefined) return undefined;
  const wanted = name.trim();
  const folded = wanted.toLowerCase();
  const other = (t: T) => (t.schema !== "public" ? t.name : t.name.startsWith("public.") ? t.name.slice("public.".length) : `public.${t.name}`);
  return (
    tables.find((t) => t.name === wanted) ??
    tables.find((t) => other(t) === wanted) ??
    tables.find((t) => t.name.toLowerCase() === folded) ??
    tables.find((t) => other(t).toLowerCase() === folded)
  );
}

/**
 * Whether the catalog declares the join r, on the relation from or on a partition of it: a foreign key over exactly its
 * pairs of columns, in whatever order it gives them. A key over two columns is not declared by a join over one of them.
 */
function isDeclared(from: Partial<Pick<Table, "foreignKeys" | "partitionForeignKeys">>, r: Relationship): boolean {
  const [columns, toColumns] = [columnsOf(r.from), columnsOf(r.to)];
  return [...(from.foreignKeys ?? []), ...(from.partitionForeignKeys ?? [])].some(
    (k) => k.refTable === r.to.table && k.columns.length === columns.length && toColumns.length === columns.length && k.columns.every((c, i) => columns.some((x, j) => x === c && toColumns[j] === k.refColumns[i])),
  );
}

/**
 * Whether the relation from declares a foreign key from exactly these columns to exactly those of the relation to, in
 * the same order. A key over two columns is not declared by two keys over one, which is the distinction this task
 * exists for: the server enforces the tuple, never the columns apart.
 */
export function declares(from: Pick<Table, "foreignKeys">, columns: string[], to: Pick<Table, "name">, toColumns: string[]): boolean {
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  return from.foreignKeys.some((k) => same(k.columns, columns) && k.refTable === to.name && same(k.refColumns, toColumns));
}

/**
 * Where among columns the range of a declared key with a PERIOD stands, when from, or a partition of it, declares one
 * that pairs exactly these columns with toColumns, in any order; otherwise undefined.
 */
export function periodIndex(from: Pick<Table, "foreignKeys" | "partitionForeignKeys">, columns: string[], to: Pick<Table, "name">, toColumns: string[]): number | undefined {
  for (const k of [...from.foreignKeys, ...(from.partitionForeignKeys ?? [])]) {
    if (!k.period || k.refTable !== to.name || k.columns.length !== columns.length) continue;
    const at = k.columns.map((c, i) => columns.findIndex((x, j) => x === c && toColumns[j] === k.refColumns[i]));
    if (at.every((i) => i >= 0)) return at.at(-1);
  }
  return undefined;
}

/**
 * Claims are validated, every table they name is spelled as the extract spells it (a name the
 * extract does not have is kept, and verify reports it), and then they are deduplicated by id,
 * so each identity is measured exactly once and every verdict maps back to one claim. A
 * relationship stated twice keeps the "stated" copy, and of two with one basis the one whose text
 * sorts first; suspicions with the same id merge their details, each once, in code-unit order. So
 * the order of the copies never decides what is kept.
 *
 * With relations that carry their foreign keys, as an extract's do, a relationship is stated where one declares it and
 * inferred everywhere else, whatever the answer calls it: the files mark what no key declares, and take no word for it.
 */
export function claimsSchema(tables: (Pick<Table, "name" | "schema"> & Partial<Pick<Table, "foreignKeys" | "partitionForeignKeys">>)[]) {
  const spell = (name: string) => findTable(tables, name)?.name ?? name;
  const known = tables.some((t) => t.foreignKeys !== undefined);
  const basisOf = (r: Relationship) => (known ? (isDeclared(tables.find((t) => t.name === r.from.table) ?? {}, r) ? "stated" : "inferred") : r.basis);
  return ClaimsShape.transform((c) => {
    const relationships = new Map<string, Relationship>();
    for (const r of c.relationships) {
      const spelled = { ...r, from: { ...r.from, table: spell(r.from.table) }, to: { ...r.to, table: spell(r.to.table) } };
      const named = { ...spelled, basis: basisOf(spelled) };
      const id = relationshipId(named);
      const prev = relationships.get(id);
      if (!prev || supersedes(named, prev)) relationships.set(id, named);
    }
    // Gathered, then joined once: time in proportion to the copies, however many a hand-edited snapshot holds.
    const suspicions = new Map<string, { claim: Suspicion; details: Set<string> }>();
    for (const s of c.suspicions) {
      const named = { ...s, tables: s.tables.map(spell) };
      const id = suspicionId(named);
      const prev = suspicions.get(id);
      if (prev) prev.details.add(s.detail);
      else suspicions.set(id, { claim: named, details: new Set([s.detail]) });
    }
    return {
      ...c,
      entities: c.entities.map((e) => ({ ...e, primaryTable: spell(e.primaryTable), referencedIn: e.referencedIn.map(spell) })),
      tables: c.tables.map((t) => ({ ...t, name: spell(t.name) })),
      relationships: [...relationships.values()],
      suspicions: [...suspicions.values()].map(({ claim, details }) => ({ ...claim, detail: [...details].sort().join("; ") })),
    };
  });
}

export type Claims = z.output<ReturnType<typeof claimsSchema>>;

/** Of two copies of one relationship, whether the new one replaces the kept one: a stated copy over an inferred one, and of two with one basis the one whose text sorts first. */
function supersedes(candidate: Relationship, kept: Relationship): boolean {
  if (candidate.basis !== kept.basis) return candidate.basis === "stated";
  return JSON.stringify(candidate) < JSON.stringify(kept);
}

// ---------- Verified: claims + verdicts + evidence (tested) ----------

export type Measurement = {
  claimId: string;
  kind: "relationship" | Suspicion["kind"];
  query: string;
  numbers: Record<string, number>;
  /** the table the numbers were measured over, when there are numbers and the claim names more than one table */
  over?: string;
  /** of a join that was measured itself: why the rows one key of its target holds could not be counted, when they were to be */
  fanOutSkipped?: string;
  /** and why it could not be weighed against other keys, when it was to be */
  weighingSkipped?: string;
  /** set when the measurement could not be taken: timeout, budget, error, or no way to measure */
  skipped?: string;
  /** a relation the claim names held no rows to measure. Only ever set alongside `skipped`. */
  empty?: boolean;
};

const VerdictSchema = z.object({
  status: z.enum(["confirmed", "broken", "rejected", "unverifiable", "empty"]),
  // A snapshot written before the last three existed has none, and is checked alike: check reads none of them there.
  measurement: z.object({ query: z.string(), numbers: z.record(z.string(), z.number()), over: z.string().optional(), fanOutSkipped: z.string().optional(), weighingSkipped: z.string().optional() }),
  skipped: z.string().optional(),
});
export type Verdict = z.infer<typeof VerdictSchema>;

/** Per-relation facts the writer needs that claims do not carry: kind, comment, key, size or why there is none, categorical values. */
export type TableFacts = Pick<Table, "name" | "kind" | "comment" | "partitions" | "populated" | "rowEstimate" | "estimateSource" | "unmeasured" | "rowSecurity" | "primaryKey"> & {
  categorical: Record<string, unknown[]>;
};

export type Verified = {
  version: 1;
  database: string;
  /** the relations examined, by kind: "9 tables, 1 view" */
  relations: string;
  claims: Claims;
  verdicts: Record<string, Verdict>;
  fitsInContext: boolean;
  tables: TableFacts[];
  /** the relations not examined, over the budget; absent when none was */
  skipped?: string[];
};

// ---------- Files: markdown for the agent ----------

/** What write.ts renders from Verified: each file's text by its path. */
export type Files = Record<string, string>;

// ---------- Snapshot: Verified as check reads it back (untrusted: a pull request can edit it) ----------

/**
 * Raised whenever a reader of an older format would misread the file. A key an older reader can ignore does not
 * raise it: unknown keys are dropped when the file is read.
 */
export const SNAPSHOT_FORMAT = 1;

export const SnapshotSchema = z.object({
  snapshot: z.literal(SNAPSHOT_FORMAT),
  tool: z.literal("dbtruth"),
  toolVersion: z.string(),
  database: z.string(),
  serverVersionNum: z.number().int(),
  // The settings a measurement depends on, so check measures as the run that wrote the file did. parseSnapshot holds
  // each one a flag sets to that flag's range; of the two no flag sets, the seed can be any number, and an oversampling
  // below 1 would cut every sample short, at 0 to nothing.
  measuredWith: z.object({
    sampleRows: z.number(),
    sampleOversample: z.number().min(1),
    sampleSeed: z.number(),
    pilotPages: z.number(),
    join: z.object({ confirmed: z.number(), broken: z.number() }),
    staleAfterDays: z.number(),
    duplicateOverlap: z.number(),
    categoricalMaxDistinct: z.number(),
    categoricalMaxValueLength: z.number(),
    // A snapshot written before this existed, when one repeated value was enough, has none, and check then judges
    // visibility with this run's rule.
    categoricalMinRowsPerValue: z.number().optional(),
    // A snapshot written before these two existed has neither, and check then weighs joins with this run's.
    denseKeyShare: z.number().optional(),
    weakEvidenceMaxCandidates: z.number().optional(),
    // A snapshot written before this existed sampled a join's rows by whole pages, and check then samples them so again,
    // so that the same rows are measured.
    joinSampleMethod: z.enum(["system", "bernoulli"]).optional(),
  }),
  schema: z.object({
    fingerprint: z.string(),
    relations: z.array(
      z.object({
        name: z.string(),
        schema: z.string(),
        kind: RelationKindSchema,
        columns: z.array(z.tuple([z.string(), z.string()])), // [name, type], in the table's order
        examined: z.literal(false).optional(), // skipped over budget; up to 0.7.2 also dropped to fit the model's input
      }),
    ),
  }),
  // The --hide entries of the run that wrote it, as given, so that check hides the same columns. An older reader drops
  // the key; a snapshot without it hid nothing. A pull request can remove it, so check also takes --hide of its own.
  hidden: z.array(z.string()).optional(),
  // The model reply's own schema: with no tables to spell against, names stay as written, and a claim stated twice is one.
  claims: claimsSchema([]),
  verdicts: z.record(z.string(), VerdictSchema),
});

export type Snapshot = z.output<typeof SnapshotSchema>;

// ---------- CheckReport: the snapshot measured again (check) ----------

/** What happened to a claim between the snapshot and now, as check.ts classifies it, in the report's order: what fails a build first. */
export const CHECK_CLASSES = ["regression", "stale", "drift", "improved", "changed", "not measured", "unchanged"] as const;
export type CheckClass = (typeof CHECK_CLASSES)[number];

/** Raised whenever a reader of an older format would misread the report --json prints. */
export const CHECK_REPORT_FORMAT = 1;

export const CheckReportSchema = z.object({
  report: z.literal(CHECK_REPORT_FORMAT),
  database: z.object({ snapshot: z.string(), now: z.string() }),
  /** the fingerprints differ */
  schemaChanged: z.boolean(),
  /** the settings the snapshot was measured with, and measured with again, that differ from this run's */
  settings: z.array(z.object({ name: z.string(), snapshot: z.number(), now: z.number() })),
  claims: z.array(
    z.object({
      id: z.string(),
      class: z.enum(CHECK_CLASSES),
      /** the snapshot's status: unverifiable when it holds no verdict for the claim */
      before: VerdictSchema.shape.status,
      hitBefore: z.number().optional(),
      /** the most rows one key held, and how far the join multiplied its rows, where the snapshot holds a count */
      maxRowsPerKeyBefore: z.number().optional(),
      fanOutBefore: z.number().optional(),
      /** measured now, with the statement verify builds, never the one the snapshot stores */
      after: VerdictSchema,
      /** stale only: the "table" or "table.column" the database no longer has */
      missing: z.string().optional(),
    }),
  ),
  /** relations in the database and not in the snapshot, or the other way round: stale */
  relations: z.array(z.object({ name: z.string(), in: z.enum(["database", "context"]) })),
});

export type CheckReport = z.infer<typeof CheckReportSchema>;
export type ClaimCheck = CheckReport["claims"][number];

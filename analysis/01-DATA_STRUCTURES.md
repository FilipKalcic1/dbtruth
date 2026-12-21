# 01 · Data Structures

> Every claim carries a `[VERIFY: path:line]` tag, relative to the repository root. A range `a-b` cites lines a to b.
> The types are quoted from the source with their own comments shortened; field names and types are exact.

## Table of contents

- [Part 1: Concept layer](#part-1-concept-layer)
- [Part 2: Structure layer](#part-2-structure-layer)
- [Part 3: Operation layer](#part-3-operation-layer)
- [Part 4: Integration layer](#part-4-integration-layer)
- [Part 5: Summary](#part-5-summary)
- [Verification checklist](#verification-checklist)

---

# Part 1: Concept layer

## 1.1 The objects of the loop

`schemas.ts` defines the objects that pass between the stages, and labels each section with how far it can be trusted:

| Section header in `schemas.ts` | Label | Tag |
|---|---|---|
| Extract: what the database looks like | facts | [VERIFY: src/schemas.ts:8] |
| Claims: what the model thinks it means | hypotheses | [VERIFY: src/schemas.ts:88] |
| Verified: claims + verdicts + evidence | tested | [VERIFY: src/schemas.ts:243] |
| Files: markdown for the agent | trusted | [VERIFY: src/schemas.ts:282] |
| Snapshot: Verified as check reads it back | untrusted: a pull request can edit it | [VERIFY: src/schemas.ts:288] |
| CheckReport: the snapshot measured again | | [VERIFY: src/schemas.ts:347] |

Only what comes from outside the process has a zod schema to be checked against: the two objects a model writes
(Claims and Files), the snapshot, which dbtruth reads back from disk, and the check report, which `--json` prints.
[VERIFY: src/schemas.ts:1-4]

## 1.2 How they connect

```
 pg_catalog ──readCatalog()──▶ Catalog ──extract()──▶ Extract ──fitToContext()──▶ Extract (trimmed for the model)
                                  │                      │
                                  │                      ├──prompt A / --claims file / declaredClaims()──▶ Claims
                                  │                      │                                                  │
                                  │                      └──────────────────verify()◀───────────────────────┘
                                  │                                            │
                                  │                                   Measurement[] ──decide()──▶ Verdict
                                  │                                                                  │
                                  │                     assemble(extract, claims, measurements) ◀────┘
                                  │                                   │
                                  │                                Verified ──write()──▶ Files ──persist()──▶ context/*.md
                                  │                                   │
                                  └──schemaOf()──────────────▶ toSnapshot() ──serialize()──▶ context/snapshot.json
                                                                                                   │
                                            CheckReport ◀──diff()── remeasure() ◀──parseSnapshot()─┘
```

- The run builds them in this order. [VERIFY: src/cli.ts:94-147]
- A check starts from the snapshot instead of a model. [VERIFY: src/check.ts:58-76]

---

# Part 2: Structure layer

## 2.1 Config: every number

```ts
// src/config.ts
export type Config = {
  sampleRows: number;              sampleRowsShown: number;          budgetSeconds: number;
  mcpCallBudgetSeconds: number;    extractBudgetShare: number;       statementTimeoutSeconds: number;
  categoricalMaxDistinct: number;  categoricalMaxValueLength: number; categoricalMinRowsPerValue: number;
  join: { confirmed: number; broken: number };
  denseKeyShare: number;           weakEvidenceMaxCandidates: number; staleAfterDays: number;
  duplicateOverlap: number;        checkHitRateTolerance: number;    fitsInContextTokens: number;
  modelMaxOutputTokens: number;    modelMaxInputTokens: number;      modelEffort: Effort | "auto";
  effortBands: { low: number; medium: number };                       charsPerToken: number;
  sampleOversample: number;        sampleSeed: number;               sampleWholeLeafMaxPages: number;
  sampleMaxLeafBranches: number;   joinSampleMethod: "system" | "bernoulli";  pilotPages: number;
};
```
[VERIFY: src/config.ts:13-41]

The defaults, grouped by what they govern. Each default has a comment that says what breaks when it is set too low or
too high.

| Group | Setting | Default | Tag |
|---|---|---|---|
| Sampling | `sampleRows` | 50,000 | [VERIFY: src/config.ts:46] |
| | `sampleRowsShown` | 15 | [VERIFY: src/config.ts:50] |
| | `sampleOversample` | 3 | [VERIFY: src/config.ts:143] |
| | `sampleSeed` | 1 | [VERIFY: src/config.ts:147] |
| | `sampleWholeLeafMaxPages` | 32 | [VERIFY: src/config.ts:154] |
| | `sampleMaxLeafBranches` | 200 | [VERIFY: src/config.ts:159] |
| | `joinSampleMethod` | `"bernoulli"` | [VERIFY: src/config.ts:165] |
| | `pilotPages` | 100 | [VERIFY: src/config.ts:169] |
| Time | `budgetSeconds` | 90 | [VERIFY: src/config.ts:54] |
| | `mcpCallBudgetSeconds` | 20 | [VERIFY: src/config.ts:59] |
| | `extractBudgetShare` | 0.6 | [VERIFY: src/config.ts:63] |
| | `statementTimeoutSeconds` | 10 | [VERIFY: src/config.ts:68] |
| What a model sees | `categoricalMaxDistinct` | 50 | [VERIFY: src/config.ts:73] |
| | `categoricalMaxValueLength` | 30 | [VERIFY: src/config.ts:77] |
| | `categoricalMinRowsPerValue` | 2 | [VERIFY: src/config.ts:83] |
| Verdicts | `join` | confirmed 0.95, broken 0.5 | [VERIFY: src/config.ts:88] |
| | `denseKeyShare` | 0.9 | [VERIFY: src/config.ts:93] |
| | `weakEvidenceMaxCandidates` | 50 | [VERIFY: src/config.ts:98] |
| | `staleAfterDays` | 90 | [VERIFY: src/config.ts:102] |
| | `duplicateOverlap` | 0.7 | [VERIFY: src/config.ts:106] |
| | `checkHitRateTolerance` | 0.01 | [VERIFY: src/config.ts:110] |
| Model | `fitsInContextTokens` | 20,000 | [VERIFY: src/config.ts:114] |
| | `modelMaxOutputTokens` | 64,000 | [VERIFY: src/config.ts:118] |
| | `modelMaxInputTokens` | 200,000 | [VERIFY: src/config.ts:123] |
| | `modelEffort` | `"auto"` | [VERIFY: src/config.ts:128] |
| | `effortBands` | low up to 4,000 tokens, medium up to 12,000 | [VERIFY: src/config.ts:133] |
| | `charsPerToken` | 4 | [VERIFY: src/config.ts:137] |

How a value is chosen:

```
 default (config) ──▶ DBTRUTH_* environment ──▶ --flag        the later one wins
                              │                     │
                              └──── Number(raw), checked: finite, ≥ min, ≤ max, whole where integer
                                                    │
                     invariants: join.broken ≤ join.confirmed, sampleRowsShown ≤ sampleRows,
                                 effortBands.low ≤ effortBands.medium
```

- Flag over environment over default. [VERIFY: src/config.ts:4-5] [VERIFY: src/config.ts:218]
- Each override is range-checked, and refused with a sentence naming both the variable and the flag. [VERIFY: src/config.ts:220-225]
- The three invariants. [VERIFY: src/config.ts:235-237]
- `joinSampleMethod` has no flag, since it is not a number; a snapshot records it. [VERIFY: src/config.ts:161-165]
- `effortFor` turns `"auto"` into low, medium or high by the schema's size. [VERIFY: src/config.ts:173-178]

## 2.2 The database handle

```ts
// src/safety.ts
export type QueryResult =
  | { ok: true; rows: Row[] }
  | { ok: false; reason: "timeout" | "budget" | "refused" | "error"; message: string; sqlState?: string };

export type Db = {
  readonly database: string;          // current_database(), safe to print
  readonly readOnlyProven: boolean;
  query(sql: string, params?: unknown[]): Promise<QueryResult>;    // inside the budget
  catalog(sql: string, params?: unknown[]): Promise<QueryResult>;  // outside it: catalog reads
  budget(): { budgetMs: number; spentMs: number; remainingMs: number; exhausted: boolean };
  close(): Promise<void>;
};

export type Connection = Db & { resetBudget(seconds: number): void; lost(): string | undefined };
```
[VERIFY: src/safety.ts:31-56]

A failed statement is a value, not an exception: a timeout, a spent budget, a refused text or a server error comes
back as `ok: false`, and the measurement that sent it is marked `skipped`, which `decide` turns into `unverifiable`.
Inside `run()` only a lost connection throws (or a driver answer that is not one result), so that it stops the run
instead of reading as "nothing found". [VERIFY: src/safety.ts:15-18] [VERIFY: src/safety.ts:292] [VERIFY: src/safety.ts:301-306] [VERIFY: src/safety.ts:314] [VERIFY: src/verify.ts:132] [VERIFY: src/verdict.ts:14]

## 2.3 Catalog: the schema before any row is read

```ts
// src/schemas.ts: a relation as the catalog alone describes it
export type CatalogRelation = Omit<Table, "rowEstimate" | "estimateSource" | "unmeasured" | "columns" | "samples"> & {
  columns: Pick<Column, "name" | "type" | "nullable" | "comment">[];
};

// src/extract.ts: what readCatalog returns
export type Catalog = (CatalogRelation & { size: Size & { leaves?: LeafSize[] }; nondeterministic?: string[] })[];
export type Size = { estimate: number; pages: number };                 // reltuples and relpages
export type LeafSize = Size & { schema: string; name: string };         // one leaf of a partition tree
```
[VERIFY: src/schemas.ts:64-66] [VERIFY: src/extract.ts:53] [VERIFY: src/extract.ts:194] [VERIFY: src/extract.ts:197]

- Partitions are folded into their parent: only relations that are not partitions are returned. [VERIFY: src/extract.ts:72-73]
- A partition tree's leaves are kept on the catalog entry only; the comment explains that anything about a leaf on a
  `Table` would reach the model's input and the snapshot. [VERIFY: src/extract.ts:55-58]
- `nondeterministic` names the columns whose collation calls byte-different values equal; statistics keep their own
  collation for them. [VERIFY: src/extract.ts:49-53] [VERIFY: src/extract.ts:580]

## 2.4 Column and Table: the facts

```ts
export type Column = {
  name: string;  type: string;  nullable: boolean;  comment?: string;
  nullRate: number;          // on sample, 0..1
  distinct: number;          // on sample
  maxLength: number;         // characters in the longest value on the sample
  visible: boolean;          // categorical, a declared non-text key, or revealed
  values?: unknown[];        // every distinct value on the sample, only when visible and categorical
  years?: [number, number];  // hidden date or timestamp columns: oldest and newest year
  hidden?: true;             // named by --hide: never visible, no year range, no value leaves the database
};
```
[VERIFY: src/schemas.ts:10-22]

```ts
export type Table = {
  name: string;              // "table" in schema public, otherwise "schema.table"
  schema: string;  kind: RelationKind;  comment?: string;
  definition?: string;       // the SQL of a view or materialized view
  populated?: boolean;       // materialized view: false when never refreshed
  partitions?: { count: number; withLocalForeignKeys: number };
  rowEstimate: number;       // -1 when unknown
  estimateSource?: "catalog" | "partitions" | "pilot";
  unmeasured?: string;       // why the sample could not be read
  rowSecurity?: true;        // row level security filters this relation for the connected role
  primaryKey: string[] | null;
  foreignKeys: { columns: string[]; refTable: string; refColumns: string[] }[];
  partitionForeignKeys?: { columns: string[]; refTable: string; refColumns: string[]; partitions: number }[];
  columns: Column[];
  samples: Record<string, unknown>[];   // cells hidden per column.visible
};
```
[VERIFY: src/schemas.ts:27-49]

```
Table
├── identity ......... name (display name), schema, kind, comment, definition
├── size ............. rowEstimate, estimateSource, populated, partitions
├── why not measured . unmeasured, rowSecurity
├── keys ............. primaryKey, foreignKeys (one entry per constraint), partitionForeignKeys
├── columns[] ........ Column: type facts + sample statistics + visibility
└── samples[] ........ up to sampleRowsShown rows, "[hidden]" in every cell not visible
```

Three details carry weight later:

1. **Display names.** A relation in `public` is named bare, any other as `schema.table`.
   [VERIFY: src/extract.ts:637-639] `findTable` accepts either spelling, exact first, then case-insensitive.
   [VERIFY: src/schemas.ts:181-186]
2. **One foreign key entry per constraint.** A key over two columns is one entry with two columns, never two
   entries: two single-column keys would each match rows the tuple does not. [VERIFY: src/schemas.ts:41-42] [VERIFY: src/extract.ts:409-411]
3. **`rowEstimate` of -1 means unknown, not empty.** [VERIFY: src/schemas.ts:35]

## 2.5 Extract

```ts
export type Extract = {
  database: string;          // name only, never the URL
  tables: Table[];
  skipped: string[];         // over budget, or dropped to fit the model's input
  schemaTokens: number;      // size of the schema-only serialization
  unmatchedReveal: string[]; // --reveal entries that named no column
  unmatchedHide?: string[];  // --hide entries that named no column
};

/** A relation keyed by one integer column: what verify weighs a join confirmed on inference against. */
export type IntegerKey = { schema: string; name: string; column: string; rowEstimate: number };
```
[VERIFY: src/schemas.ts:51-58] [VERIFY: src/schemas.ts:61]

`schemaOnly()` is the projection of the relations used for two things: sizing the schema in tokens, and the
snapshot's fingerprint. It keeps names, kinds, comments, definitions, keys and column types, and no statistic.
[VERIFY: src/schemas.ts:68-86] [VERIFY: src/extract.ts:127] [VERIFY: src/snapshot.ts:28-30] A single-column foreign
key keeps the spelling every 0.4.x release wrote, `{ column, refTable, refColumn }`, so that the fingerprint of a
schema without composite keys did not move when composite keys were introduced. [VERIFY: src/schemas.ts:78-83]

## 2.6 Claims: what a model proposes

```ts
const ColumnRef = z.object({ table: z.string(), column: z.union([z.string(), z.array(z.string()).min(1)]) });

export const EntitySchema = z.object({ name, primaryTable, referencedIn: string[] = [], basis, confidence, reason });
export const TableMeaningSchema = z.object({ name, purpose, grain, basis, confidence, notes: string[] = [] });
export const RelationshipSchema = z.object({
  from: ColumnRef,  to: ColumnRef,
  when: z.object({ column: z.string(), equals: z.string() }).optional(),   // one branch of a polymorphic reference
  basis: "stated" | "inferred",  confidence: 0..1,  reason: z.string(),
});
export const SuspicionKind = z.enum(["duplicate_entity", "dead_table", "inconsistent_values", "missing_key", "other"]);
export const SuspicionSchema = z.object({ kind: SuspicionKind, tables: z.array(z.string()).min(1), column: z.string().optional(), detail: z.string() });
```
[VERIFY: src/schemas.ts:97] [VERIFY: src/schemas.ts:109-144] (abbreviated: `basis` and `confidence` are the shared
`Basis` and `Confidence` schemas) [VERIFY: src/schemas.ts:90-91]

Each claim has a readable, stable id. The verdicts are keyed by it, and so are the snapshot and the check report:

```
relationship:<from.table>.<col or (a,b)>-><to.table>.<col or (a,b)>[<when.column>=<when.equals>]
suspicion:<kind>:<table1>+<table2>.<column>
```
[VERIFY: src/schemas.ts:154-161] [VERIFY: src/schemas.ts:105-107]

Parsing does more than validate. `claimsSchema(tables)` returns a schema whose transform:

```
for each relationship:  spell both table names as the extract does ─▶ id ─▶ keep one per id
                        (a "stated" copy beats an "inferred" one; between equals, the JSON text that sorts first)
for each suspicion:     spell its tables ─▶ id ─▶ one per id, details merged, each once, sorted
entities, tables:       names spelled as the extract does
```
[VERIFY: src/schemas.ts:198-233] [VERIFY: src/schemas.ts:237-241]

So the order a model lists its claims in never decides what is kept, and each id is measured exactly once.
[VERIFY: src/schemas.ts:199-204] A snapshot's claims are parsed with `claimsSchema([])`: no table to spell against, so
names stay as written. [VERIFY: src/schemas.ts:340-341]

## 2.7 Measurement: numbers, never a verdict

```ts
export type Measurement = {
  claimId: string;
  kind: "relationship" | Suspicion["kind"];
  query: string;                       // the statement(s) that produced the numbers
  numbers: Record<string, number>;
  over?: string;                       // the table the numbers are over, when the claim names more than one
  skipped?: string;                    // why the measurement could not be taken
  empty?: boolean;                     // a relation named held no rows; only ever set alongside skipped
};
```
[VERIFY: src/schemas.ts:245-256]

The keys of `numbers` by kind of claim:

| Kind | Keys | Where they are set |
|---|---|---|
| relationship | `total`, `hits`, `orphans`, `hit`, `nulls`, `exact` | [VERIFY: src/verify.ts:155] |
| | `orphansAbove`, `orphansBelow`: integer key targets only | [VERIFY: src/verify.ts:140] |
| | `maxRowsPerKey`, `fanOut`: target columns not its whole primary key | [VERIFY: src/verify.ts:197-199] |
| | `candidates`, `alsoFits`: inferred integer joins at or above `join.confirmed` | [VERIFY: src/verify.ts:262] |
| dead_table | `count`, `exact`, `ageDays` | [VERIFY: src/verify.ts:340-343] |
| | `count`, `exact` from the catalog, when no statement can date the table | [VERIFY: src/verify.ts:296] |
| | `populated: 0` for a materialized view never refreshed | [VERIFY: src/verify.ts:331] |
| inconsistent_values | `distinctValues`, `canonicalForms`, `collisions` | [VERIFY: src/verify.ts:364] |
| duplicate_entity | `total`, `matched`, `sharedColumns`, `overlap` | [VERIFY: src/verify.ts:405] [VERIFY: src/verify.ts:411] |
| | `totalReverse`, `matchedReverse`, `overlapReverse`: the other way | [VERIFY: src/verify.ts:415] |
| | `sameDefinition`: two views or materialized views | [VERIFY: src/verify.ts:388] |
| missing_key | `hasPrimaryKey`, or `canHavePrimaryKey: 0` for a view | [VERIFY: src/verify.ts:428-430] |

`over` is set when a suspicion names more than one table and was measured. [VERIFY: src/verify.ts:51-56]

## 2.8 Verdict, TableFacts, Verified

```ts
const VerdictSchema = z.object({
  status: z.enum(["confirmed", "broken", "rejected", "unverifiable", "empty"]),
  measurement: z.object({ query: z.string(), numbers: z.record(z.string(), z.number()), over: z.string().optional() }),
  skipped: z.string().optional(),
});

export type TableFacts = Pick<Table, "name" | "kind" | "comment" | "partitions" | "populated" | "rowEstimate"
                                   | "estimateSource" | "primaryKey"> & { categorical: Record<string, unknown[]> };

export type Verified = {
  version: 1;  database: string;
  relations: string;                   // "9 tables, 1 view"
  claims: Claims;  verdicts: Record<string, Verdict>;
  fitsInContext: boolean;  tables: TableFacts[];
};
```
[VERIFY: src/schemas.ts:258-263] [VERIFY: src/schemas.ts:267-269] [VERIFY: src/schemas.ts:271-280]

`TableFacts.categorical` holds the value lists of categorical columns, which exist only when the run read values
(`--with-samples`). They leave the process in the per-table files, in prompt B's input and in `--json`, and never in
the snapshot. [VERIFY: src/verdict.ts:90] [VERIFY: src/extract.ts:536] [VERIFY: src/write.ts:68] [VERIFY: src/cli.ts:149] [VERIFY: src/snapshot.ts:5]

## 2.9 Files

```ts
/** The two files the model writes. The per-table files are rendered from Verified, not asked of it. */
export const FilesSchema = z.object({ "context/README.md": z.string(), "context/ENTITIES.md": z.string() });
export type Files = Record<string, string>;
```
[VERIFY: src/schemas.ts:284-286]

## 2.10 Snapshot: what `check` reads back

```
Snapshot
├── snapshot: 1 ...................... format; a newer one is refused with "upgrade dbtruth"
├── tool: "dbtruth", toolVersion, database, serverVersionNum
├── measuredWith ..................... the settings a measurement depends on
│   ├── sampleRows, sampleOversample (≥ 1), sampleSeed, pilotPages, join{confirmed, broken}
│   ├── staleAfterDays, duplicateOverlap, categoricalMaxDistinct, categoricalMaxValueLength
│   └── optional, for older files: categoricalMinRowsPerValue, denseKeyShare,
│       weakEvidenceMaxCandidates, joinSampleMethod
├── schema
│   ├── fingerprint: "sha256:<hex>"
│   └── relations[]: { name, schema, kind, columns: [name, type][], examined?: false }
├── hidden?: string[] ................ the --hide entries of the run
├── claims ........................... Claims, parsed with claimsSchema([])
└── verdicts: Record<id, Verdict>
```
[VERIFY: src/schemas.ts:294-343] [VERIFY: src/snapshot.ts:84]

Two things are deliberately missing: any timestamp, and `Verified.tables`, so no value a model was shown reaches the
file. [VERIFY: src/snapshot.ts:3-5]

## 2.11 CheckReport

```ts
export const CHECK_CLASSES = ["regression", "stale", "drift", "improved", "changed", "not measured", "unchanged"] as const;

export const CheckReportSchema = z.object({
  report: z.literal(1),
  database: z.object({ snapshot: z.string(), now: z.string() }),
  schemaChanged: z.boolean(),
  settings: z.array(z.object({ name: z.string(), snapshot: z.number(), now: z.number() })),
  claims: z.array(z.object({ id, class: z.enum(CHECK_CLASSES), before: status, hitBefore?: number,
                             after: VerdictSchema, missing?: string })),
  relations: z.array(z.object({ name: z.string(), in: z.enum(["database", "context"]) })),
});
```
[VERIFY: src/schemas.ts:350] [VERIFY: src/schemas.ts:356-378]

The class order is the report's order: what fails a build first. [VERIFY: src/schemas.ts:349]

## 2.12 MCP and model types

```ts
// src/mcp.ts
export type Exposure = { samples: boolean; hide: string[] };   // set by whoever starts the server, never the agent
const JoinSchema = z.strictObject({ from_table, from_column: string | string[], to_table, to_column: string | string[],
                                    when_column?: string, when_equals?: string })
  .refine((j) => (j.when_column === undefined) === (j.when_equals === undefined), ...);

// src/model.ts
export type Transport = (system: string, messages: Anthropic.MessageParam[], effort?: Effort) => Promise<string | Reply>;
export type Usage = { calls: number; inputTokens: number; outputTokens: number; effortDropped: boolean };
```
[VERIFY: src/mcp.ts:34-38] [VERIFY: src/mcp.ts:46-56] [VERIFY: src/model.ts:25] [VERIFY: src/model.ts:32-38]

- `strictObject` refuses a key the tool does not take, and the refinement refuses half a condition: either would
  otherwise measure the whole join in place of the branch asked for. [VERIFY: src/mcp.ts:42-43]
- `Transport` is injectable so tests run the loop without a network. [VERIFY: src/model.ts:11-12]

---

# Part 3: Operation layer

## 3.1 How a Column gets its values

```
catalog row ──▶ { name, type, nullable, comment }                          extract.ts:112 sets nullRate 0, distinct 0,
                                                                            maxLength 0, visible false
       │
       ▼ statistics(): one aggregate over the sample, inside the database
{ nonNull, distinct, maxLength } per column, and the years of a time column
       │
       ▼ visible = not hidden AND (isCategorical(stats) OR a declared non-text key OR --reveal)
       │
       ▼ with --with-samples only: valuesAndRows()
values = every distinct value, only for visible columns that are categorical
samples = up to sampleRowsShown rows, "[hidden]" in every cell whose column is not visible
```

- Initial values. [VERIFY: src/extract.ts:112]
- The measured fields and the visibility rule. [VERIFY: src/extract.ts:526-534]
- `isCategorical`: at least one value, at most `categoricalMaxDistinct`, none longer than
  `categoricalMaxValueLength`, a value that repeats, and at least `categoricalMinRowsPerValue` rows per value.
  [VERIFY: src/extract.ts:487-495]
- A key or revealed column is shown, but its values are listed only when it is categorical itself. [VERIFY: src/extract.ts:612-619]
- Every cell of a hidden column is the string `"[hidden]"`. [VERIFY: src/extract.ts:47] [VERIFY: src/extract.ts:632]
- Without `--with-samples` no `values` and no `samples` are read at all. [VERIFY: src/extract.ts:536]

## 3.2 Three ways to get Claims

| Source | How it is validated | Tag |
|---|---|---|
| prompt A, through the API | `model.ask("contextualize", extract, claimsSchema(extract.tables))`, retried once on a validation error | [VERIFY: src/contextualize.ts:7-9] [VERIFY: src/model.ts:94-109] |
| `--claims <file>`, a user's own agent | the same `validate()` against the same schema, not retried | [VERIFY: src/cli.ts:126-133] |
| no key: declared foreign keys | `claimsSchema(extract.tables).parse(...)` over every key, basis "stated", confidence 1 | [VERIFY: src/contextualize.ts:16-35] |

## 3.3 Measurement to Verdict

`decide()` is pure: no database, no model, every threshold from config. [VERIFY: src/verdict.ts:1-4]

| Kind | confirmed | broken | rejected | unverifiable | Tag |
|---|---|---|---|---|---|
| any | | | | `skipped` set (or `empty` when `empty` is set) | [VERIFY: src/verdict.ts:14] |
| relationship | `hit ≥ join.confirmed` | `hit ≥ join.broken` | below that | no `hit` | [VERIFY: src/verdict.ts:17-23] |
| dead_table | `populated = 0`, `count = 0`, or `ageDays > staleAfterDays` | | otherwise | neither number | [VERIFY: src/verdict.ts:24-31] |
| inconsistent_values | `collisions > 0` | | `collisions = 0` | no number | [VERIFY: src/verdict.ts:32-34] |
| duplicate_entity | `sameDefinition = 1`, or the larger overlap `≥ duplicateOverlap` | | otherwise | no overlap | [VERIFY: src/verdict.ts:35-40] |
| missing_key | `hasPrimaryKey = 0` | | a key, or a view | no number | [VERIFY: src/verdict.ts:41-45] |
| other | | | | always | [VERIFY: src/verdict.ts:46-47] |

## 3.4 Verified, and what it becomes

`assemble()` adds the description of the relations, the verdicts, `fitsInContext` and one `TableFacts` per relation.
[VERIFY: src/verdict.ts:73-93]

```
Verified ──▶ tableFile() per relation ─────────────┐
         ──▶ prompt B (fitForWriter) ──▶ README.md, ENTITIES.md ─┼──▶ write(): confine, de-duplicate by case ──▶ persist()
         ──▶ toSnapshot() ──▶ serialize() ─────────────────────────────────────────────────────────────────▶ persist()
         ──▶ --json on stdout
```
[VERIFY: src/write.ts:24-41] [VERIFY: src/cli.ts:141-149]

## 3.5 Snapshot from Verified

- `measuredWith` is taken by parsing the config with the snapshot's own sub-schema, which drops every key it does not
  list. [VERIFY: src/snapshot.ts:48-49]
- The schema comes from the catalog, not the extract, so a relation skipped over budget is listed with
  `examined: false`. [VERIFY: src/snapshot.ts:36-42] [VERIFY: src/snapshot.ts:50]
- `hidden` is written only when something was hidden, so a run without `--hide` writes the bytes it wrote before.
  [VERIFY: src/snapshot.ts:51-52]

---

# Part 4: Integration layer

## 4.1 Who builds and who reads each object

| Object | Built by | Read by | Leaves the process as |
|---|---|---|---|
| Config | `resolveConfig` | every module | `measuredWith` in the snapshot |
| Catalog | `readCatalog` | `extract`, `integerKeys`, `schemaOf`, MCP `lookUp` | the snapshot's `schema` |
| Extract | `extract`, `fitToContext` | `contextualize`, `verify`, `assemble` | prompt A's input; `--dry-run` |
| Claims | `model.ask`, `validate`, `declaredClaims` | `verify`, `write`, `toSnapshot` | snapshot, `--json`, prompt B |
| Measurement | `verify` | `decide` | inside each Verdict |
| Verified | `assemble` | `write`, `toSnapshot`, `summary`, `exitCode` | `--json`; prompt B |
| Files | `write` | `persist` | `context/*.md` |
| Snapshot | `toSnapshot`; `parseSnapshot` on read | `remeasure`, `diff` | `context/snapshot.json` |
| CheckReport | `diff` | `reportLines`, `reportMarkdown` | stderr, `--markdown`, `--json`, MCP `check` |

Evidence: [VERIFY: src/cli.ts:94-150] [VERIFY: src/check.ts:58-76] [VERIFY: src/cli.ts:237-249] [VERIFY: src/mcp.ts:126-134]

## 4.2 Invariants the code relies on

| Invariant | Why it matters | Tag |
|---|---|---|
| `verify` returns the joins first, in the order measured | `weigh` replaces `out[i]` by index | [VERIFY: src/verify.ts:57-63] |
| `empty` is only set together with `skipped` | `decide` reads `empty` only after `skipped` | [VERIFY: src/schemas.ts:254] [VERIFY: src/verify.ts:465-467] |
| `hidden` wins over `--reveal` and over a declared key | a `--hide` entry is never undone by another rule | [VERIFY: src/extract.ts:40-44] [VERIFY: src/extract.ts:549] |
| `Extract.tables` is in catalog order whatever order the budget read them in | the model, the files and the snapshot see one order | [VERIFY: src/extract.ts:118-122] |
| A claim id is a function of its content | the snapshot and check key claims across runs | [VERIFY: src/schemas.ts:149-157] |

---

# Part 5: Summary

| Object | Validated by a schema | Trust | Deterministic bytes |
|---|---|---|---|
| Config | range checks in `resolveConfig` | user input | n/a |
| Extract | no: built from the catalog | facts | catalog order |
| Claims | `claimsSchema` (zod + transform) | hypotheses | de-duplicated by id |
| Measurement / Verdict | `VerdictSchema` when read back | numbers | n/a |
| Files | `FilesSchema` for the model's two | output | n/a |
| Snapshot | `SnapshotSchema`, then the settings' ranges | untrusted on read | yes: sorted keys, no timestamp |
| CheckReport | `CheckReportSchema` | derived | class order |

Snapshot ranges are checked on read: [VERIFY: src/snapshot.ts:90-96]. Determinism: [VERIFY: src/snapshot.ts:58-72].

---

## Verification checklist

- [x] Every type quoted was read from its definition, and its tag points at it.
- [x] Every default in 2.1 was read from `config.ts`, not from the README.
- [x] The `numbers` keys in 2.7 were read where verify sets them, and match the keys prompt B is told about
      ([VERIFY: src/prompts/write.md:4-34]).
- [x] The verdict rules in 3.3 were read from `decide`, line by line.

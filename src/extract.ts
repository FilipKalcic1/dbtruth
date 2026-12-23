// extract.ts: Postgres -> Extract. Facts only, through safety.query.
//
// Per relation (table, view, materialized view): schema, row estimate, one bounded
// sample from which null rate, distinct count and longest value are computed inside
// the database (the sample never leaves it), a few rows shown with only the visible
// columns selected, and the full list of distinct values for categorical columns.
//
// Visibility is one rule for every type. A column's values are shown when it is
// categorical: few distinct values, none long, and at least one value that repeats,
// so a small table's per-row identifiers stay hidden too. Declared primary and foreign
// key columns, identifiers by declaration, are shown too, unless their type can hold
// text, which the catalog says and the type's name does not. Everything else is
// "[hidden]"; the model keeps the name, type, null rate, distinct count, longest value,
// and for dates and timestamps the year range.
//
// A partitioned table stands for its partitions: one logical table, with the number
// of partitions, how many carry foreign keys of their own, and those keys, each with
// how many partitions declare it.
//
// The sample is sized from the row estimate. Where the catalog has none, as for a
// table never analyzed or a partitioned table, which autovacuum never analyzes, the
// estimate comes from the leaf partitions' estimates or from a pilot sample, so the
// sample is spread over the whole file instead of read from the oldest pages or the
// first partition.
//
// readCatalog makes the three catalog reads (relations, columns, keys) outside the time
// budget, so a tiny budget still yields a complete schema. extract profiles the relations
// of the catalog it is given, and stops at its share of the budget so that verifying
// claims keeps the rest. Once the claims are measured, inconsistentColumns looks for the
// one problem that needs nobody to suspect it: a column that spells a value in several ways.

import type { Config } from "./config.js";
import { FILTERED_BY_ROW_SECURITY, type Leaf, bareName, DESCRIBED_RELATIONS, displayName, DOMAIN_OVER_TIME, HOLDS_NO_TEXT, isCaselessType, isIntegerType, isTimeColumn, q, qualified, querySampled, sampleSource, type Db, type QueryResult, type Row } from "./safety.js";
import { schemaOnly, type CatalogRelation, type Column, type Extract, type IntegerKey, type RelationKind, type Suspicion, type Table } from "./schemas.js";


export type ExtractOptions = {
  /** false: send schema and statistics only, no sample rows and no value lists. */
  samples: boolean;
  /** "table.column" or "schema.table.column" entries whose values are shown even when they would be hidden. */
  reveal: Set<string>;
  /**
   * "table.column" or "schema.table.column" entries never shown, whatever else would show them: no value list, no cell
   * of a sample row, no year range, and no condition counted on them. Wins over --reveal and over a declared key.
   */
  hide?: Set<string>;
};

export const HIDDEN = "[hidden]";

/**
 * The relations dbtruth describes, each with what the catalog says of its size, which extract turns into a row estimate,
 * and with the columns whose collation is nondeterministic and those whose type can hold no text, if it has any:
 * extract's own, in nothing it returns.
 */
export type Catalog = (CatalogRelation & { size: RelationSize; nondeterministic?: string[]; nonText?: string[] })[];

/**
 * The leaves of each partitioned relation, by the display name a Table carries. A tree is sampled leaf by leaf (T8.8),
 * and nothing about a leaf belongs on a Table: it would reach the model's input and the snapshot for nothing.
 */
export function leafIndex(catalog: Catalog): (t: { name: string }) => Leaf[] | undefined {
  const byName = new Map<string, Leaf[]>();
  for (const r of catalog) if (r.size.leaves) byName.set(r.name, r.size.leaves);
  return (t) => byName.get(t.name);
}

/** Every relation dbtruth describes, partitions folded into their parent: the three catalog statements, outside the budget. */
export async function readCatalog(db: Db): Promise<Catalog> {
  const all = await listRelations(db);
  const columnsByOid = await listColumns(db);
  const keysByOid = await listKeys(db, all, columnsByOid);
  const partitionsByParent = summarizePartitions(all, keysByOid);
  const partitionKeysByParent = keysOfPartitions(all, keysByOid);
  return all
    .filter((rel) => !rel.isPartition)
    .map((rel) => {
      const partitions = partitionsByParent.get(rel.oid);
      const partitionForeignKeys = partitionKeysByParent.get(rel.oid);
      const columns = columnsByOid.get(rel.oid) ?? [];
      const nondeterministic = columns.filter((c) => c.nondeterministic).map((c) => c.name);
      const nonText = columns.filter((c) => c.nonText).map((c) => c.name);
      return {
        name: displayName(rel.schema, rel.table),
        schema: rel.schema,
        kind: rel.kind,
        ...(rel.comment ? { comment: rel.comment } : {}),
        ...(rel.definition ? { definition: rel.definition } : {}),
        ...(rel.populated !== undefined ? { populated: rel.populated } : {}),
        ...(rel.rowSecurity ? { rowSecurity: rel.rowSecurity } : {}),
        ...(partitions ? { partitions } : {}),
        primaryKey: keysByOid.get(rel.oid)?.primaryKey ?? null,
        foreignKeys: keysByOid.get(rel.oid)?.foreignKeys ?? [],
        ...(partitionForeignKeys ? { partitionForeignKeys } : {}),
        columns: columns.map(({ attnum: _attnum, nondeterministic: _nondeterministic, nonText: _nonText, ...c }) => c),
        size: { oid: rel.oid, estimate: rel.estimate, pages: rel.pages, ...(rel.leaves ? { leaves: rel.leaves } : {}) },
        ...(nondeterministic.length > 0 ? { nondeterministic } : {}),
        ...(nonText.length > 0 ? { nonText } : {}),
      };
    });
}

export async function extract(db: Db, cfg: Config, catalog: Catalog, opts: ExtractOptions): Promise<Extract> {
  const extractBudgetMs = db.budget().budgetMs * cfg.extractBudgetShare;
  const matchedReveal = new Set<string>();
  const matchedHide = new Set<string>();
  const hide = opts.hide ?? new Set<string>();
  const profiled = new Map<Catalog[number], Table>();

  for (const entry of mostJoinedFirst(catalog)) {
    if (db.budget().spentMs >= extractBudgetMs) continue;
    const { size, columns, nondeterministic, nonText, ...relation } = entry;
    const estimate = await estimateRows(size, cfg.pilotPages, pilot(db, cfg, relation));
    const base: Table = {
      ...relation,
      ...estimate,
      columns: columns.map((c) => ({ ...c, nullRate: 0, distinct: 0, maxLength: 0, visible: false })),
      samples: [],
    };
    const marked = { nondeterministic: new Set(nondeterministic), nonText: new Set(nonText) };
    const read = await profile(db, cfg, opts, base, { reveal: matchedReveal, hide: matchedHide }, marked, size);
    profiled.set(entry, read.table);
    // What verify samples the leaves by, and sizes a key by.
    if (read.size) entry.size = read.size;
  }

  // In catalog order, whatever order they were read in: the model, the files and the snapshot see the one order.
  const tables = catalog.flatMap((entry) => {
    const table = profiled.get(entry);
    return table ? [table] : [];
  });
  return {
    database: db.database,
    tables,
    skipped: catalog.filter((entry) => !profiled.has(entry)).map((entry) => entry.name),
    schemaTokens: Math.ceil(JSON.stringify(schemaOnly(tables)).length / cfg.charsPerToken),
    unmatchedReveal: [...opts.reveal].filter((r) => !matchedReveal.has(r)),
    ...(hide.size > 0 ? { unmatchedHide: [...hide].filter((h) => !matchedHide.has(h)) } : {}),
  };
}

/**
 * The relations most joined first: by how many foreign keys each declares or is pointed at by, then in the order
 * given, the catalog's. A budget too small for every relation is spent on the joins the schema declares, and a relation
 * no key touches is the first left out; read from the end, it is the order tables are dropped in to fit the model.
 */
function mostJoinedFirst<R extends Pick<Table, "name" | "foreignKeys">>(relations: R[]): R[] {
  const joins = new Map<string, number>();
  const count = (name: string) => joins.set(name, (joins.get(name) ?? 0) + 1);
  for (const r of relations) {
    for (const k of r.foreignKeys) {
      count(r.name);
      count(k.refTable);
    }
  }
  const degree = (r: R) => joins.get(r.name) ?? 0;
  return relations.map((r, i) => ({ r, i })).sort((x, y) => degree(y.r) - degree(x.r) || x.i - y.i).map(({ r }) => r);
}

/**
 * The extract, reduced until it fits the model's input ceiling: first sample rows go, then value lists, then whole
 * tables into `skipped`, the least joined first and among equals the last in catalog order, so that what the model
 * still sees is what the schema's keys tie together. What is kept stays in catalog order. The note says what was
 * dropped.
 */
export function fitToContext(extract: Extract, cfg: Config): { extract: Extract; reduced?: string } {
  const tokens = (e: Extract) => Math.ceil(JSON.stringify(e).length / cfg.charsPerToken);
  if (tokens(extract) <= cfg.modelMaxInputTokens) return { extract };

  let e: Extract = { ...extract, tables: extract.tables.map((t) => ({ ...t, samples: [] })) };
  if (tokens(e) <= cfg.modelMaxInputTokens) return { extract: e, reduced: "sample rows dropped to fit the model's input limit" };

  e = { ...e, tables: e.tables.map((t) => ({ ...t, columns: t.columns.map(({ values: _values, ...c }) => c) })) };
  if (tokens(e) <= cfg.modelMaxInputTokens) return { extract: e, reduced: "sample rows and value lists dropped to fit the model's input limit" };

  // Each table is sized once. Serializing what is left again for every table dropped took 21.9 s on 3,001 relations.
  // The JSON of the whole is the rest of the extract, each list's items and the commas between them.
  const size = (value: unknown) => JSON.stringify(value).length;
  const between = (items: number) => Math.max(0, items - 1);
  const rest = size({ ...e, tables: [], skipped: [] });
  const kept = new Set(e.tables);
  const skipped = [...e.skipped];
  let tableChars = e.tables.reduce((sum, t) => sum + size(t), 0);
  let skippedChars = skipped.reduce((sum, name) => sum + size(name), 0);
  const fits = () => Math.ceil((rest + tableChars + between(kept.size) + skippedChars + between(skipped.length)) / cfg.charsPerToken) <= cfg.modelMaxInputTokens;
  for (const table of mostJoinedFirst(e.tables).reverse()) {
    if (kept.size === 1 || fits()) break;
    kept.delete(table);
    skipped.push(table.name);
    tableChars -= size(table);
    skippedChars += size(table.name);
  }
  const dropped = skipped.length - e.skipped.length;
  return {
    extract: { ...e, tables: e.tables.filter((t) => kept.has(t)), skipped },
    reduced: `sample rows, value lists and ${dropped} tables dropped to fit the model's input limit`,
  };
}

// ---------- catalog queries ----------

/** A relation's size as the catalog has it: reltuples, and relpages from the same ANALYZE, or with no estimate the pages its file holds now. */
export type Size = { estimate: number; pages: number };

/** A leaf of a partition tree: its size, and the name T8.8 samples it by. Catalog only: no leaf reaches a Table. */
export type LeafSize = Size & { oid: number; schema: string; name: string };

/** What the catalog says of a relation's size, and of its leaves' when it is partitioned: a scan can show it to be old, and extract then puts the size it found in its place. */
export type RelationSize = Size & { oid: number; leaves?: LeafSize[] };

type Relation = Size & {
  oid: number;
  schema: string;
  table: string;
  kind: RelationKind;
  isPartition: boolean;
  parent?: number;
  comment?: string;
  definition?: string;
  populated?: boolean;
  rowSecurity?: true;
  /** A partitioned table's leaf tables, at every level of sub-partitioning: it has no storage of its own. */
  leaves?: LeafSize[];
};

async function listRelations(db: Db): Promise<Relation[]> {
  // Pages are relpages, counted by the ANALYZE that gave reltuples. With no estimate relpages is 0 too, and only then is
  // the file read: pg_relation_size waits on a lock another session holds, and the listing would wait with it. A view or
  // a partitioned table has no file.
  // A partitioned table's leaves are the ordinary tables in its tree, at any depth, since only a partitioned table has
  // partitions. A tree with a foreign table in it gets none: TABLESAMPLE reads a foreign partition whole, so a pilot
  // or a sample over it is not what it says, and the parent is sized and sampled as a plain relation, as before.
  const r = await db.catalog(
    `SELECT c.oid::bigint AS oid, n.nspname AS schema, c.relname AS "table", c.relkind::text AS relkind,
            c.relispartition AS is_partition, i.inhparent::bigint AS parent, c.relispopulated AS populated,
            ${FILTERED_BY_ROW_SECURITY} AS filtered,
            c.reltuples::float8 AS estimate,
            CASE WHEN c.relkind IN ('r', 'm') AND c.reltuples <= 0 THEN pg_relation_size(c.oid) / current_setting('block_size')::int
                 ELSE c.relpages END AS pages,
            obj_description(c.oid, 'pg_class') AS comment,
            CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid, true) END AS definition,
            CASE WHEN c.relkind = 'p' AND NOT EXISTS (
              SELECT FROM pg_partition_tree(c.oid) t JOIN pg_class f ON f.oid = t.relid WHERE f.relkind = 'f'
            ) THEN (
              SELECT coalesce(json_agg(json_build_object('oid', l.oid::bigint, 'schema', ln.nspname, 'name', l.relname,
                       'estimate', l.reltuples::float8, 'pages',
                       CASE WHEN l.reltuples <= 0 THEN pg_relation_size(l.oid) / current_setting('block_size')::int
                            ELSE l.relpages END) ORDER BY ln.nspname, l.relname), '[]')
                FROM pg_partition_tree(c.oid) t
                JOIN pg_class l ON l.oid = t.relid
                JOIN pg_namespace ln ON ln.oid = l.relnamespace
               WHERE l.relkind = 'r'
            ) END AS leaves
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_inherits i ON i.inhrelid = c.oid AND c.relispartition
      WHERE ${DESCRIBED_RELATIONS}
      ORDER BY n.nspname, c.relname`,
  );
  if (!r.ok) throw new Error(`could not list relations: ${r.message}`);
  return r.rows.map((row) => {
    const relkind = String(row.relkind);
    const kind: RelationKind = relkind === "v" ? "view" : relkind === "m" ? "materialized view" : "table";
    return {
      oid: Number(row.oid),
      schema: String(row.schema),
      table: String(row.table),
      kind,
      isPartition: Boolean(row.is_partition),
      ...(row.filtered ? { rowSecurity: true as const } : {}),
      ...(row.parent !== null && row.parent !== undefined ? { parent: Number(row.parent) } : {}),
      ...(row.comment ? { comment: String(row.comment) } : {}),
      ...(row.definition ? { definition: String(row.definition).trim() } : {}),
      ...(kind === "materialized view" ? { populated: Boolean(row.populated) } : {}),
      // A plain view has no rows of its own; the sample decides.
      estimate: kind === "view" ? -1 : Number(row.estimate),
      pages: Number(row.pages),
      ...(row.leaves ? { leaves: row.leaves as LeafSize[] } : {}),
    };
  });
}

/**
 * The row estimate of a relation, and where it came from, by the first of these rules that applies:
 *   1. a table or materialized view whose estimate is known: the catalog's;
 *   2. a partitioned table whose leaf tables all have one: their sum, whatever its own reltuples says;
 *   3. one whose leaves do not: the known leaves' sum, plus the other leaves' pages at the known leaves' rows per
 *      page; with no known leaf that has pages to give that, the parent is piloted over all of its leaves' pages;
 *   4. an unknown estimate over pages on disk: a pilot, a count of the rows on about pilotPages of those pages, scaled to all;
 *   5. no pages, or a pilot that failed: -1, and the sample takes the plain form, as it always has for an unknown size.
 * The pilot's statement is handed in, so the rules run without a database.
 */
export async function estimateRows(
  rel: Size & { leaves?: Size[] },
  pilotPages: number,
  pilot: (percent: number) => Promise<number | undefined>,
): Promise<Pick<Table, "rowEstimate" | "estimateSource">> {
  let pages = rel.pages;
  if (rel.leaves) {
    const total = (list: Size[], key: keyof Size) => list.reduce((sum, leaf) => sum + leaf[key], 0);
    const known = rel.leaves.filter((leaf) => !isUnknown(leaf));
    const rows = total(known, "estimate");
    const knownPages = total(known, "pages");
    pages = total(rel.leaves, "pages");
    if (known.length === rel.leaves.length) return { rowEstimate: rows, estimateSource: "partitions" };
    if (knownPages > 0) return { rowEstimate: Math.round(rows + (pages - knownPages) * (rows / knownPages)), estimateSource: "partitions" };
  } else if (!isUnknown(rel)) {
    return { rowEstimate: rel.estimate, estimateSource: "catalog" };
  }
  if (pages > 0) {
    const percent = Math.min(100, (100 * pilotPages) / pages);
    const n = await pilot(percent);
    // The pilot read about percent of the pages, so it saw about percent of the rows.
    if (n !== undefined) return { rowEstimate: Math.round((n * 100) / percent), estimateSource: "pilot" };
  }
  return { rowEstimate: -1 };
}

/**
 * No estimate: reltuples is -1 before the first ANALYZE on Postgres 14 and later, and 0 on 12 and 13, as on any version
 * for a table analyzed while empty and loaded since. Pages on disk tell that 0 from an empty table.
 */
function isUnknown(s: Size): boolean {
  return s.estimate < 0 || (s.estimate === 0 && s.pages > 0);
}

/**
 * Whether the n rows a scan gave contradict the estimate it was made from. As many as its LIMIT allows are the oldest of
 * more, since rows come in the order of the file; and of a sample, fewer than one part in sampleOversample of what it
 * asked for means that there are far fewer than the estimate says.
 */
function contradicts(table: Table, cfg: Config, source: string, n: number): boolean {
  if (source === sampleSource(table, cfg, false)) return n >= cfg.sampleRows && table.rowEstimate < n;
  return n >= cfg.sampleRows * cfg.sampleOversample || n * cfg.sampleOversample < cfg.sampleRows;
}

/**
 * The size of a relation whose catalog numbers a scan has contradicted: the pages its file, or each leaf's, holds now, and
 * a pilot over them, as for one never analyzed. The files of the tables that inherit from it count too: a scan of it reads
 * their rows, and the catalog's estimate leaves them out. Its lock is free, or the scan would have waited. Undefined for a
 * view, which has no file, for a tree with a foreign partition, which has no leaves here, and where nothing came of it.
 */
async function sizeAgain(db: Db, cfg: Config, table: Table, old: RelationSize): Promise<{ estimate: Pick<Table, "rowEstimate" | "estimateSource">; size: RelationSize } | undefined> {
  if (table.kind === "view" || (table.partitions && !old.leaves)) return undefined;
  const oids = (old.leaves ?? [old]).map(({ oid }) => oid);
  const read = await db.query(
    `WITH RECURSIVE f AS (
       SELECT u.oid, u.i FROM unnest('{${oids.join(",")}}'::oid[]) WITH ORDINALITY AS u(oid, i)
       UNION ALL SELECT h.inhrelid, f.i FROM f JOIN pg_inherits h ON h.inhparent = f.oid)
     SELECT sum(pg_relation_size(f.oid)) / current_setting('block_size')::int AS pages FROM f GROUP BY f.i ORDER BY f.i`,
  );
  if (!read.ok) return undefined;
  const pages = read.rows.map((row) => Number(row.pages));
  const leaves = old.leaves?.map((leaf, i) => ({ ...leaf, estimate: -1, pages: pages[i]! }));
  const now = { oid: old.oid, estimate: -1, pages: pages.reduce((sum, p) => sum + p, 0), ...(leaves ? { leaves } : {}) };
  const estimate = await estimateRows(now, cfg.pilotPages, pilot(db, cfg, table));
  return estimate.rowEstimate > 0 ? { estimate, size: { ...now, estimate: estimate.rowEstimate } } : undefined;
}

/** estimateRows' pilot: a measurement like any other, inside the budget, and any failure leaves the size unknown. */
function pilot(db: Db, cfg: Config, relation: { schema: string; name: string }): (percent: number) => Promise<number | undefined> {
  return async (percent) => {
    const counted = await db.query(`SELECT count(*) AS n FROM ${qualified(relation)} TABLESAMPLE SYSTEM (${percent}) REPEATABLE (${cfg.sampleSeed})`);
    return counted.ok ? Number(counted.rows[0]!.n) : undefined;
  };
}

/**
 * The columns that hold fewer values once case and outer spaces are set aside, each as the suspicion a model would make
 * of it, for verify to measure. A model is shown no values by default, and a run without one has nobody to ask, but the
 * rows tell. Only the columns a condition is measured on are searched: those that look like a list of kinds, of a type
 * that can hold text and tells cases apart, and never one --hide names. One statement for each relation, over the sample
 * its statistics came from: it groups by all the columns in one pass, so that only their few values are normalized, and
 * returns counts alone. The most joined relations come first, and once the budget is spent the search is over.
 */
export async function inconsistentColumns(db: Db, cfg: Config, catalog: Catalog, tables: Table[]): Promise<Suspicion[]> {
  const leaves = leafIndex(catalog);
  const noText = new Map(catalog.map((r) => [r.name, new Set(r.nonText)]));
  const found: Suspicion[] = [];
  for (const t of mostJoinedFirst(tables)) {
    if (t.rowSecurity) continue;
    const columns = t.columns.filter(
      (c) => c.visible && c.distinct > 1 && c.distinct <= cfg.categoricalMaxDistinct && c.maxLength <= cfg.categoricalMaxValueLength && !noText.get(t.name)?.has(c.name) && !isCaselessType(c.type),
    );
    if (columns.length === 0) continue;
    const counts = columns.map((_, i) => `count(c${i}) AS d${i}, count(DISTINCT lower(btrim(c${i}))) AS f${i}`).join(", ");
    const values = columns.map((c, i) => `${q(c.name)}::text AS c${i}`).join(", ");
    const each = columns.map((_, i) => `(${i + 1})`).join(", ");
    const { result } = await querySampled(db, t, cfg, (source) => `SELECT ${counts} FROM (SELECT ${values} FROM ${source} s GROUP BY GROUPING SETS (${each})) v`, [], "system", leaves(t));
    if (!result.ok && result.reason === "budget") break;
    if (!result.ok) continue;
    const row = result.rows[0] ?? {};
    for (const [i, c] of columns.entries()) if (Number(row[`f${i}`]) < Number(row[`d${i}`])) found.push({ kind: "inconsistent_values", tables: [t.name], column: c.name, detail: "" });
  }
  return found;
}

/**
 * The first weakEvidenceMaxCandidates relations, in catalog order, that are keyed by one integer column and hold rows,
 * sized as extract sizes them. From the catalog, not the extract, since check profiles only the relations its claims
 * name; a key the catalog cannot size is piloted here, with the same seed, so a run and check size it alike.
 */
export async function integerKeys(db: Db, cfg: Config, catalog: Catalog): Promise<IntegerKey[]> {
  const keys: IntegerKey[] = [];
  for (const { schema, name, primaryKey, columns, size } of catalog) {
    if (keys.length === cfg.weakEvidenceMaxCandidates) break;
    const key = primaryKey?.length === 1 ? columns.find((c) => c.name === primaryKey[0]) : undefined;
    if (!key || !isIntegerType(key.type)) continue;
    const { rowEstimate } = await estimateRows(size, cfg.pilotPages, pilot(db, cfg, { schema, name }));
    if (rowEstimate > 0) keys.push({ schema, name, column: key.name, rowEstimate });
  }
  return keys;
}

/**
 * A column as the catalog lists it, whether its collation calls values equal that differ byte for byte (Postgres 12 and
 * later), and whether its type can hold no text.
 */
type ColumnBase = Pick<Column, "name" | "type" | "dated" | "nullable" | "comment"> & { attnum: number; nondeterministic: boolean; nonText: boolean };

/**
 * The relations listRelations lists, as a subquery of their oids. The columns and the keys are read of these, not of a
 * list of oids handed back to the server: a statement without bind parameters travels with its transaction in one
 * round trip, and the catalog is read again by every MCP tool call.
 */
const DESCRIBED_OIDS = `(SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${DESCRIBED_RELATIONS})`;

async function listColumns(db: Db): Promise<Map<number, ColumnBase[]>> {
  const r = await db.catalog(
    `SELECT a.attrelid::bigint AS oid, a.attnum::int AS attnum, a.attname AS name,
            format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable,
            col_description(a.attrelid, a.attnum) AS comment,
            coalesce((SELECT NOT o.collisdeterministic FROM pg_collation o WHERE o.oid = a.attcollation), false) AS nondeterministic,
            ${HOLDS_NO_TEXT} AS non_text, ${DOMAIN_OVER_TIME} AS dated
       FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
      WHERE a.attrelid IN ${DESCRIBED_OIDS} AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attrelid, a.attnum`,
  );
  if (!r.ok) throw new Error(`could not list columns: ${r.message}`);
  const out = new Map<number, ColumnBase[]>();
  for (const row of r.rows) {
    const list = out.get(Number(row.oid)) ?? [];
    list.push({
      attnum: Number(row.attnum),
      name: String(row.name),
      type: String(row.type),
      ...(row.dated ? { dated: true as const } : {}),
      nullable: Boolean(row.nullable),
      ...(row.comment ? { comment: String(row.comment) } : {}),
      nondeterministic: Boolean(row.nondeterministic),
      nonText: Boolean(row.non_text),
    });
    out.set(Number(row.oid), list);
  }
  return out;
}

/**
 * A relation's keys: every foreign key declared on it, one per column pair; how many foreign key constraints are
 * declared on it rather than inherited from a partitioned parent; and the column pairs of those.
 */
type Keys = { primaryKey: string[] | null; foreignKeys: Table["foreignKeys"]; localForeignKeys: number; localPairs: Table["foreignKeys"] };

/**
 * Whether the foreign key k ends in a PERIOD. pg_constraint has conperiod since Postgres 18; read from the row as JSON,
 * a server without the column answers null instead of refusing the statement.
 */
const HAS_PERIOD = "contype = 'f' AND coalesce((to_jsonb(k) ->> 'conperiod')::boolean, false)";

async function listKeys(db: Db, relations: Relation[], columnsByOid: Map<number, ColumnBase[]>): Promise<Map<number, Keys>> {
  // By name, not in the order the rows lie in, which a key dropped and added again changes: the snapshot's fingerprint reads the keys.
  const r = await db.catalog(
    `SELECT conrelid::bigint AS oid, contype::text AS contype, conkey, confrelid::bigint AS refoid, confkey,
            (conparentid = 0) AS local, ${HAS_PERIOD} AS period
       FROM pg_constraint k
      WHERE contype IN ('p', 'f') AND conrelid IN ${DESCRIBED_OIDS}
      ORDER BY conrelid, conname`,
  );
  if (!r.ok) throw new Error(`could not list constraints: ${r.message}`);
  const nameByOid = new Map(relations.map((rel) => [rel.oid, displayName(rel.schema, rel.table)]));
  const columnNames = new Map<number, Map<number, string>>();
  for (const [oid, cols] of columnsByOid) columnNames.set(oid, new Map(cols.map((c) => [c.attnum, c.name])));
  const nameOf = (oid: number, attnum: number) => columnNames.get(oid)?.get(attnum) ?? "?";

  const out = new Map<number, Keys>();
  for (const row of r.rows) {
    const oid = Number(row.oid);
    const keys = out.get(oid) ?? { primaryKey: null, foreignKeys: [], localForeignKeys: 0, localPairs: [] };
    const conkey = (row.conkey as number[]).map((n) => nameOf(oid, Number(n)));
    if (row.contype === "p") {
      keys.primaryKey = conkey;
    } else {
      const refoid = Number(row.refoid);
      const refTable = nameByOid.get(refoid);
      const confkey = (row.confkey as number[]).map((n) => Number(n));
      // One entry per constraint, its columns together in the catalog's order. Split into one entry per column, as it
      // was up to 0.4.5, a key over two columns reads as two keys over one, and the server enforces neither of those.
      const key = refTable ? { columns: conkey, refTable, refColumns: confkey.map((attnum) => nameOf(refoid, attnum)), ...(row.period ? { period: true as const } : {}) } : undefined;
      // Only a key declared on this relation. A row with conparentid set is one Postgres adds: one for every partition
      // under a partitioned target, and on a partition the key it inherits. The extract folds partitions into their
      // parent, so claimed, the first kind is a join to a relation no claim can name (T12.1).
      if (key && row.local) keys.foreignKeys.push(key);
      if (row.local) {
        // Counted even when the referenced relation is outside what is described: the count says how many keys the
        // partition declares itself, and that is true whether or not the other end could be named.
        keys.localForeignKeys += 1;
        if (key) keys.localPairs.push(key);
      }
    }
    out.set(oid, keys);
  }
  return out;
}

/** For each partitioned parent: how many partitions, and how many declare foreign keys of their own. */
function summarizePartitions(relations: Relation[], keysByOid: Map<number, Keys>): Map<number, NonNullable<Table["partitions"]>> {
  const out = new Map<number, NonNullable<Table["partitions"]>>();
  for (const rel of relations) {
    if (!rel.isPartition || rel.parent === undefined) continue;
    const summary = out.get(rel.parent) ?? { count: 0, withLocalForeignKeys: 0 };
    summary.count += 1;
    if ((keysByOid.get(rel.oid)?.localForeignKeys ?? 0) > 0) summary.withLocalForeignKeys += 1;
    out.set(rel.parent, summary);
  }
  return out;
}

/**
 * For each partitioned table dbtruth describes: the foreign keys its leaf partitions declare of their own, at any depth,
 * one per column pair, each with how many partitions declare it, in the order first met. A key the parent declares is
 * inherited by every partition and listed with the parent's own; a key that points at a partition, which dbtruth folds
 * into its parent, is left out, as no claim can name it. None when no partition declares one.
 */
function keysOfPartitions(relations: Relation[], keysByOid: Map<number, Keys>): Map<number, NonNullable<Table["partitionForeignKeys"]>> {
  const byOid = new Map(relations.map((rel) => [rel.oid, rel]));
  const described = new Set(relations.filter((rel) => !rel.isPartition).map((rel) => displayName(rel.schema, rel.table)));
  const topOf = (rel: Relation): number | undefined => {
    let at = rel;
    while (at.isPartition && at.parent !== undefined) {
      const up = byOid.get(at.parent);
      if (!up) return undefined;
      at = up;
    }
    return at.isPartition ? undefined : at.oid;
  };
  const out = new Map<number, NonNullable<Table["partitionForeignKeys"]>>();
  for (const rel of relations) {
    if (!rel.isPartition) continue;
    const top = topOf(rel);
    if (top === undefined) continue;
    const own = keysByOid.get(top)?.foreignKeys ?? [];
    const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
    const same = (a: Table["foreignKeys"][number], b: Table["foreignKeys"][number]) =>
      sameList(a.columns, b.columns) && a.refTable === b.refTable && sameList(a.refColumns, b.refColumns);
    const list = out.get(top) ?? [];
    const seen: Table["foreignKeys"] = [];
    for (const key of keysByOid.get(rel.oid)?.localPairs ?? []) {
      if (!described.has(key.refTable) || own.some((k) => same(k, key)) || seen.some((k) => same(k, key))) continue;
      seen.push(key);
      const entry = list.find((k) => same(k, key));
      if (entry) entry.partitions += 1;
      else list.push({ ...key, partitions: 1 });
    }
    if (list.length > 0) out.set(top, list);
  }
  return out;
}

// ---------- per-relation profiling ----------

export type ColumnStats = { nonNull: number; distinct: number; maxLength: number };

/**
 * Few distinct values, none long, and values that repeat in earnest: at least one repeats, and the non-null rows are at
 * least categoricalMinRowsPerValue per distinct value on average. The one rule, for every type.
 */
export function isCategorical(s: ColumnStats, cfg: Pick<Config, "categoricalMaxDistinct" | "categoricalMaxValueLength" | "categoricalMinRowsPerValue">): boolean {
  return (
    s.distinct >= 1 &&
    s.distinct <= cfg.categoricalMaxDistinct &&
    s.maxLength <= cfg.categoricalMaxValueLength &&
    s.distinct < s.nonNull &&
    s.nonNull >= s.distinct * cfg.categoricalMinRowsPerValue
  );
}

async function profile(
  db: Db,
  cfg: Config,
  opts: ExtractOptions,
  table: Table,
  matched: { reveal: Set<string>; hide: Set<string> },
  marked: { nondeterministic: Set<string>; nonText: Set<string> },
  catalogSize: RelationSize,
): Promise<{ table: Table; size?: RelationSize }> {
  const hidden = named(table, opts.hide ?? new Set(), matched.hide);
  const cols = table.columns.map((c) => (hidden.has(c.name) ? { ...c, hidden: true as const } : c));
  if (cols.length === 0) return { table };
  const shownRegardless = shownWhateverTheValues({ ...table, columns: cols }, marked.nonText, opts.reveal, matched.reveal);
  const keysOnly = () => ({ ...table, columns: cols.map((c) => ({ ...c, visible: shownRegardless(c) })) });

  // A materialized view that was never refreshed cannot be read at all: schema only, nothing shown.
  if (table.populated === false) return { table: { ...keysOnly(), rowEstimate: 0, unmeasured: "a materialized view that has never been refreshed cannot be read" } };

  const { source, stats, sized, again } = await statistics(db, cfg, { ...table, columns: cols }, marked.nondeterministic, catalogSize);
  // Statistics unavailable: keep the schema, show only declared keys, sample nothing, and say why. The estimate stands,
  // except a 0 that nothing confirmed, which becomes unknown and so has no source.
  if (!stats.ok) {
    const unread = { ...keysOnly(), unmeasured: stats.message };
    return { table: table.rowEstimate === 0 ? { ...unread, rowEstimate: -1, estimateSource: undefined } : unread };
  }

  const row = stats.rows[0] as Row;
  const n = Number(row.n);
  const size = sizeAfterScan(sized, cfg, source, n);
  const measured: ColumnStats[] = cols.map((_, i) => ({ nonNull: Number(row[`nn${i}`]), distinct: Number(row[`d${i}`]), maxLength: Number(row[`l${i}`] ?? 0) }));
  const columns: Column[] = cols.map((c, i) => {
    const s = measured[i]!;
    const visible = c.hidden !== true && (isCategorical(s, cfg) || shownRegardless(c));
    const y0 = Number(row[`y0${i}`]);
    const y1 = Number(row[`y1${i}`]);
    const years = !visible && c.hidden !== true && row[`y0${i}`] !== null && row[`y0${i}`] !== undefined && Number.isFinite(y0) && Number.isFinite(y1);
    return { ...c, nullRate: n === 0 ? 0 : 1 - s.nonNull / n, distinct: s.distinct, maxLength: s.maxLength, visible, ...(years ? { years: [y0, y1] as [number, number] } : {}) };
  });

  const samples = !opts.samples || n === 0 ? [] : await valuesAndRows(db, cfg, source, columns, measured);
  return { table: { ...table, ...size, columns, samples }, ...(again ? { size: again } : {}) };
}

/**
 * Whether a column is shown whatever its values: a declared primary or foreign key column, an identifier by declaration,
 * whose type can hold no text, or one named by --reveal; never one named by --hide. Every reveal entry that names one of
 * the relation's columns is matched up front, whatever else decides visibility.
 */
function shownWhateverTheValues(table: Table, nonText: Set<string>, reveal: Set<string>, matchedReveal: Set<string>): (c: Column) => boolean {
  const keyColumns = new Set([...(table.primaryKey ?? []), ...table.foreignKeys.flatMap((f) => f.columns)]);
  const revealed = named(table, reveal, matchedReveal);
  return (c: Column) => c.hidden !== true && ((keyColumns.has(c.name) && nonText.has(c.name)) || revealed.has(c.name));
}

/** The relation's columns that entries name, as table.column, schema.table.column or under the display name, each entry that names one added to matched. */
function named(table: Table, entries: Set<string>, matched: Set<string>): Set<string> {
  const out = new Set<string>();
  if (entries.size === 0) return out;
  for (const c of table.columns) {
    for (const key of [`${bareName(table)}.${c.name}`, `${table.schema}.${bareName(table)}.${c.name}`, `${table.name}.${c.name}`]) {
      if (entries.has(key)) {
        matched.add(key);
        out.add(c.name);
      }
    }
  }
  return out;
}

/**
 * Null rate, distinct count, longest value, and for dates the year range, inside the database over the bounded sample:
 * one statement, the source it ran over, and the relation as it was sized for it. A scan that contradicts the size is
 * made once more, by the size the files give now, which is handed back; and a random page sample that still comes back
 * empty is settled by the plain form.
 *
 * Counting distinct values sorts them, and is most of the statement's time; under the database's collation the sort
 * compares by a language's rules, under "C" by bytes, a third faster on a large table. The count is the same: a
 * deterministic collation calls two values equal only when their bytes are. A column whose own collation is
 * nondeterministic keeps it, since there the collation decides what is one value, and its value list is drawn so too.
 */
async function statistics(
  db: Db,
  cfg: Config,
  table: Table,
  nondeterministic: Set<string>,
  size: RelationSize,
): Promise<{ source: string; stats: QueryResult; sized: Table; again?: RelationSize }> {
  const aggregates = table.columns
    .map((c, i) => {
      const byBytes = nondeterministic.has(c.name) ? "" : ' COLLATE "C"';
      const base = `count(${q(c.name)}) AS nn${i}, count(DISTINCT ${q(c.name)}::text${byBytes}) AS d${i}, max(length(${q(c.name)}::text)) AS l${i}`;
      const years = `, date_part('year', min(${q(c.name)}))::float8 AS y0${i}, date_part('year', max(${q(c.name)}))::float8 AS y1${i}`;
      // A hidden column's oldest and newest are values: not even read.
      return isTimeColumn(c) && c.hidden !== true ? base + years : base;
    })
    .join(", ");
  const statsQuery = (source: string) => `SELECT count(*) AS n, ${aggregates} FROM ${source} s`;
  // Whole pages: a column's statistics are taken over the sample the value list is drawn from, and reading every page
  // to take them would cost what the sample exists to avoid. The leaves carry what SYSTEM alone would lose.
  let sized = table;
  let { source, result: stats } = await querySampled(db, sized, cfg, statsQuery, [], "system", size.leaves);
  const again = stats.ok && contradicts(sized, cfg, source, Number(stats.rows[0]?.n)) ? await sizeAgain(db, cfg, table, size) : undefined;
  if (again) {
    sized = { ...table, ...again.estimate };
    ({ source, result: stats } = await querySampled(db, sized, cfg, statsQuery, [], "system", again.size.leaves));
  }
  if (stats.ok && Number(stats.rows[0]?.n) === 0 && source !== sampleSource(sized, cfg, false)) {
    source = sampleSource(sized, cfg, false);
    stats = await db.query(statsQuery(source));
  }
  return { source, stats, sized, ...(again ? { again: again.size } : {}) };
}

/**
 * The size once the sample of n rows was read from source. A random sample keeps the estimate, unless its LIMIT cut it. A
 * plain LIMIT that came back short counted the whole relation; one that filled up proves at least n rows, so an estimate
 * below that (stale, or unknown) is "at least the sample size". Only an estimate that stands keeps its source: a count is
 * not an estimate, even one that agrees with it.
 */
function sizeAfterScan(table: Table, cfg: Config, source: string, n: number): Pick<Table, "rowEstimate" | "estimateSource"> {
  const plain = source === sampleSource(table, cfg, false);
  const stands = plain ? n >= cfg.sampleRows && table.rowEstimate >= n : n < cfg.sampleRows * cfg.sampleOversample;
  if (stands) return { rowEstimate: table.rowEstimate, estimateSource: table.estimateSource };
  if (n < cfg.sampleRows) return { rowEstimate: n, estimateSource: undefined };
  return { rowEstimate: -1, estimateSource: undefined };
}

/**
 * One statement over the same sample: every distinct value of each categorical column, judged by its own counts, so a
 * key or a revealed column, shown whatever its values, is listed only when they repeat as the rule asks; and a few rows
 * with only the visible columns selected. Hidden values never leave the database. The value lists are written into the
 * columns; the rows are returned.
 */
async function valuesAndRows(db: Db, cfg: Config, source: string, columns: Column[], measured: ColumnStats[]): Promise<Record<string, unknown>[]> {
  const listed = columns.filter((c, i) => c.visible && isCategorical(measured[i]!, cfg));
  const shown = columns.filter((c) => c.visible);
  const parts = listed.map((c, i) => `(SELECT array_agg(DISTINCT ${q(c.name)}::text) FROM s) AS v${i}`);
  if (shown.length > 0) parts.push(`(SELECT json_agg(r) FROM (SELECT ${shown.map((c) => q(c.name)).join(", ")} FROM s LIMIT ${cfg.sampleRowsShown}) r) AS shown`);
  if (parts.length === 0) return [];
  const detail = await db.query(`WITH s AS MATERIALIZED (SELECT * FROM ${source} src) SELECT ${parts.join(", ")}`);
  if (!detail.ok) return [];
  const drow = detail.rows[0] as Row;
  listed.forEach((c, i) => {
    const v = drow[`v${i}`];
    if (Array.isArray(v)) c.values = v.filter((x) => x !== null);
  });
  const rows = Array.isArray(drow.shown) ? (drow.shown as Record<string, unknown>[]) : [];
  return rows.map((r) => Object.fromEntries(columns.map((c) => [c.name, c.visible ? r[c.name] : HIDDEN])));
}

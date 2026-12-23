// verify.ts: Claims -> Measurements. One bounded query per claim, numbers only.
//
// This module decides no verdict. It runs the query, returns the numbers and
// the query text, and marks a measurement `skipped` when it could not be taken
// (timeout, budget, unknown table, no way to measure), and also `empty` when a
// relation the claim names held no rows to measure. Claims are measured
// strongest first, so when the budget runs out it is the weakest that go
// unverified.
//
// Then a join that reaches join.confirmed on inference, from an integer column,
// is weighed with one statement more: how many other integer keys that fill
// their range would hold every value it holds, since a small number such as a
// quantity matches any of them. join.confirmed only picks the joins worth
// weighing. The keys are asked for, and each probed, once per run and only when
// a join is weighed, and the weighing comes after every claim, so that it never
// costs a claim its own measurement.

import type { Config } from "./config.js";
import { type Leaf, DATATYPE_MISMATCH_STATES, isIntegerType, isTimeColumn, q, qualified, querySampled, sampleSource, type Db, type QueryResult, type Row, type SampleMethod } from "./safety.js";
import {
  columnsOf,
  declares,
  findTable,
  periodIndex,
  relationshipId,
  sqlString,
  suspicionId,
  type Claims,
  type Column,
  type Extract,
  type IntegerKey,
  type Measurement,
  type RelationKind,
  type Relationship,
  type Suspicion,
  type Table,
  type Verdict,
} from "./schemas.js";

/** The leaves of a partitioned relation, so a measurement samples a tree the way its statistics were taken (T8.8). */
export type LeafLookup = (t: { name: string }) => Leaf[] | undefined;

const SECONDS_PER_DAY = 86_400;

/** "1 column" or "2 columns", for the message a key that does not line up is skipped with. */
function plural(n: number): string {
  return `${n} column${n === 1 ? "" : "s"}`;
}

/**
 * Measures every claim. earlier, which only check gives, is its snapshot's verdicts by claim id. Their numbers show by
 * which rule that run measured a claim, and the claim is measured by the same rule again: what context/ says is then what
 * is tested, even where this version has another rule or the key is declared otherwise since.
 */
export async function verify(
  db: Db,
  cfg: Config,
  extract: Extract,
  claims: Claims,
  keys: () => Promise<IntegerKey[]>,
  leaves: LeafLookup,
  earlier: Record<string, Verdict> = {},
): Promise<Measurement[]> {
  const out: Measurement[] = [];
  const byConfidence = [...claims.relationships].sort((a, b) => b.confidence - a.confidence);
  const picking = pickingOf(cfg);
  for (const r of byConfidence) {
    const id = relationshipId(r);
    out.push(await measureRelationship(db, cfg, extract, id, r, leaves, earlier[id]?.measurement.numbers, picking));
  }
  // A suspicion is measured over the first table it names. One that names more says which beside its numbers, so that no
  // reader has to tell it from the order of the names.
  for (const s of claims.suspicions) {
    const id = suspicionId(s);
    const m = await measureSuspicion(db, cfg, extract, id, s, leaves, earlier[id]?.measurement.numbers);
    out.push(s.tables.length > 1 && Object.keys(m.numbers).length > 0 ? { ...m, over: s.tables[0]! } : m);
  }
  // The joins come first, in the order measured, so out[i] is the measurement of byConfidence[i].
  let dense: DenseKeys | undefined;
  for (const [i, r] of byConfidence.entries()) {
    if (!worthWeighing(cfg, extract, r, out[i]!)) continue;
    dense ??= await denseKeys(db, cfg, await keys());
    out[i] = await weigh(db, cfg, extract, r, out[i]!, dense, leaves);
  }
  return out;
}

/**
 * What a run found with no one to claim it, measured as a claim is and kept beside the claims, so that check measures it
 * again. One that was claimed is measured already, and one whose own measurement could not be taken is nobody's word.
 */
export async function verifyFound(db: Db, cfg: Config, extract: Extract, claims: Claims, found: Suspicion[], leaves: LeafLookup): Promise<{ suspicions: Suspicion[]; measurements: Measurement[] }> {
  const claimed = new Set(claims.suspicions.map(suspicionId));
  const suspicions = found.filter((s) => !claimed.has(suspicionId(s)));
  const all = await verify(db, cfg, extract, { entities: [], tables: [], relationships: [], suspicions, questions: [] }, async () => [], leaves);
  const taken = (i: number) => all[i]!.skipped === undefined;
  return { suspicions: suspicions.filter((_, i) => taken(i)), measurements: all.filter((_, i) => taken(i)) };
}

// ---------- relationship: hit rate of from.column in to.column on a sample ----------

/** How the rows of the joins of one run are picked: cfg.joinSampleMethod, until a table proves too large for it. */
type Picking = {
  method(from: Table): SampleMethod;
  /** Reading this table's rows one by one took longer than a statement may: it, and any of as many rows, goes by pages from here on. */
  tooLarge(from: Table): void;
};

function pickingOf(cfg: Config): Picking {
  let most = Infinity;
  return {
    method: (from) => (from.rowEstimate >= most ? "system" : cfg.joinSampleMethod),
    tooLarge: (from) => {
      most = Math.min(most, from.rowEstimate);
    },
  };
}

async function measureRelationship(
  db: Db,
  cfg: Config,
  extract: Extract,
  claimId: string,
  r: Relationship,
  leaves: LeafLookup,
  earlier: Record<string, number> | undefined,
  picking: Picking,
): Promise<Measurement> {
  const kind = "relationship";
  const from = findTable(extract.tables, r.from.table);
  const to = findTable(extract.tables, r.to.table);
  if (!from) return skip(claimId, kind, `unknown table ${r.from.table}`);
  if (!to) return skip(claimId, kind, `unknown table ${r.to.table}`);
  // Every column of either side is looked up in the extract before any of them is written into SQL (R8).
  const fromColumns = columnsOf(r.from);
  const toColumns = columnsOf(r.to);
  const unknownFrom = fromColumns.find((c) => !hasColumn(from, c));
  if (unknownFrom !== undefined) return skip(claimId, kind, `unknown column ${r.from.table}.${unknownFrom}`);
  const unknownTo = toColumns.find((c) => !hasColumn(to, c));
  if (unknownTo !== undefined) return skip(claimId, kind, `unknown column ${r.to.table}.${unknownTo}`);
  if (fromColumns.length !== toColumns.length) {
    return skip(claimId, kind, `a key over ${plural(fromColumns.length)} cannot point at one over ${plural(toColumns.length)}`);
  }
  const { when } = r;
  const on = when && from.columns.find((c) => c.name === when.column);
  if (when && !on) return skip(claimId, kind, `unknown column ${r.from.table}.${when.column}`);
  const empty = nothingToMeasure(claimId, kind, from, to);
  if (empty) return empty;
  // After emptiness, since an empty table shows no column's values. A count under a guessed value of a hidden column
  // would tell whether that value exists, and one under a key's value would narrow the join to a row, so a condition is
  // measured only on a categorical column, the kind the model is shown the values of: visible, with few values, none long.
  if (on && !(on.visible && on.distinct <= cfg.categoricalMaxDistinct && on.maxLength <= cfg.categoricalMaxValueLength)) {
    return skip(claimId, kind, `${r.from.table}.${on.name} is not categorical, so no condition on it is measured`);
  }

  // Only the source is sampled; each sampled row is then looked up in the whole target, so an orphan is a value no row
  // of the target holds, never one that only fell outside a sample of it. The sample is kept once (MATERIALIZED), and
  // the orphans are counted by a plain NOT EXISTS in the WHERE of a statement over it, which the planner makes an anti
  // join: a hash of the target, or a probe of its index, but never a scan of the target per row. The sample's rows are
  // picked one by one (joinSampleMethod), so orphans that sit together on disk do not come into it all together or not
  // at all. Once a datatype mismatch forces it, both sides are compared as text.
  //
  // The whole key is matched at once: a pair of values no row of the target holds is an orphan even where each value
  // alone is held by some row. A row with a null in any of its key columns is not an orphan, as a null single column is
  // not: Postgres's default MATCH SIMPLE takes such a key for satisfied, so those rows leave total and are counted as
  // nulls instead. With one column every expression below is what a single-column key has always sent, word for word.
  const single = fromColumns.length === 1;
  const vs = fromColumns.map((_, i) => (single ? "v" : `v${i}`));
  const { rows, params, note } = claimRows(r);
  const kept = fromColumns.map((c, i) => `s.${q(c)} AS ${vs[i]}`).join(", ");
  const counts = single
    ? "count(f.v) AS total, count(*) - count(f.v) AS nulls"
    : `count(*) FILTER (WHERE ${vs.map((v) => `f.${v} IS NOT NULL`).join(" AND ")}) AS total` +
      `, count(*) FILTER (WHERE ${vs.map((v) => `f.${v} IS NULL`).join(" OR ")}) AS nulls`;
  // Where the target column leads its primary key and both columns are integers, compared as they are, the orphans past
  // the key's highest and past its lowest value are counted too: a value past either end matches nothing, and each end
  // is one lookup in the key's index. The ends themselves never leave the database. A key over more than one column has
  // no one range to fall outside of.
  const keyed = single && to.primaryKey?.[0] === toColumns[0] && isIntegerColumn(from, fromColumns[0]!) && isIntegerColumn(to, toColumns[0]!);
  const ends = (cast: string) =>
    keyed && !cast
      ? `, count(*) FILTER (WHERE f.v > (SELECT max(t.${q(toColumns[0]!)}) FROM ${qualified(to)} t)) AS orphans_above` +
        `, count(*) FILTER (WHERE f.v < (SELECT min(t.${q(toColumns[0]!)}) FROM ${qualified(to)} t)) AS orphans_below`
      : "";
  // A declared key with a PERIOD is held as the server holds it: the target's rows with the same other columns that
  // overlap the range must cover it together. That takes an aggregate per sampled row, which no anti join does, so each
  // row is looked up in the index of the target's WITHOUT OVERLAPS key (inTargetTypes). But a join that an earlier run
  // compared for equality, whose numbers give a hit rate and no period, is compared so again: its context/ says to join
  // on `=`, which a PERIOD given to the key since makes wrong as soon as two ranges differ.
  const equated = earlier?.hit !== undefined && earlier.period === undefined;
  const period = equated ? undefined : periodIndex(from, fromColumns, to, toColumns);
  const covered = period === undefined ? "" : ` HAVING o.${vs[period]} <@ range_agg(t.${q(toColumns[period]!)})`;
  const sql = (source: string, cast: string) => `WITH f AS MATERIALIZED (${inTargetTypes(to, toColumns, vs, cast, period)}SELECT ${kept} FROM ${rows(source)} s)
SELECT ${counts},
       (SELECT count(*) FROM f o WHERE ${vs.map((v) => `o.${v} IS NOT NULL`).join(" AND ")} AND NOT EXISTS (SELECT 1 FROM ${qualified(to)} t WHERE ${matches(toColumns, cast, period, (i) => `o.${vs[i]}${i === period ? "" : cast}`)}${covered})) AS orphans${ends(cast)}
  FROM f`;
  // Row by row reads every page of the source, as a full scan does, which of a table of many gigabytes takes longer than
  // a statement may. Whole pages take a moment, and a share that may be further off is worth more than none. One that
  // the run an earlier snapshot is from measured by pages is measured so again, for the numbers to be of one kind.
  let method = earlier?.byPage ? "system" : picking.method(from);
  let read = await runWithTextFallback(db, cfg, from, sql, params, "", method, leaves(from));
  if (method === "bernoulli" && !read.result.ok && read.result.reason === "timeout" && from.rowEstimate > cfg.sampleRows) {
    method = "system";
    read = await runWithTextFallback(db, cfg, from, sql, params, "", method, leaves(from));
    // Where that takes too long as well it is the target that does, and nothing is learned of this table.
    if (read.result.ok) picking.tooLarge(from);
  }
  const { query: statement, source, result, cast } = read;
  const query = statement + note;
  if (!result.ok) return skip(claimId, kind, result.message, query);
  const row = result.rows[0];
  const total = Number(row?.total);
  const orphans = Number(row?.orphans);
  const hits = total - orphans;
  const nulls = Number(row?.nulls);
  // Whether the rows tested are all the rows there are: the sampled source is the plain whole-relation read exactly
  // when the estimate is at or under the sample, so an agent can tell a clean check on a small table from a sampled
  // one on a large table without reading the statement. And whether they are only the first it gives, read to a limit
  // because it could not be sampled, as a view cannot: those that came later are in no number here.
  const plain = source === sampleSource(from, cfg, false);
  const exact = plain && ((from.rowEstimate >= 0 && from.rowEstimate <= cfg.sampleRows) || (!when && total + nulls < cfg.sampleRows));
  if (total === 0) return skipEmpty(claimId, kind, exact ? EMPTY_SOURCE : EMPTY_SAMPLE, statement + note, { total, nulls });
  // Only where the statement counted them. The other orphans lie inside the key's range, and are not a number of their own.
  const split: Record<string, number> = row && "orphans_above" in row ? { orphansAbove: Number(row.orphans_above), orphansBelow: Number(row.orphans_below) } : {};

  // How far the join fans out, where it can. The hit rate answers "does every value find a match" and never "how
  // many": a target whose key is not unique matches every row and still multiplies them, so an aggregate through the
  // join double-counts with no orphan to show for it. Where the target columns ARE its whole primary key, one row per
  // key is a fact of the schema and no statement is sent (T8.10).
  // A key with a PERIOD is joined on the overlap, and a range can overlap several rows of a key that is unique.
  const fan = period === undefined && unique(to, toColumns) ? undefined : await measureFanOut(db, cfg, from, to, fromColumns, toColumns, r, cast, period, leaves(from), method);
  return {
    claimId,
    kind,
    // The note, which gives $1 for every statement, stays last, where the weighing looks for it (T12.2).
    query: statement + (fan && "query" in fan ? `;\n${fan.query}` : "") + note,
    numbers: { total, hits, orphans, hit: hits / total, nulls, exact: exact ? 1 : 0, ...(plain && !exact ? { firstRows: 1 } : {}), ...(!plain && method !== cfg.joinSampleMethod ? { byPage: 1 } : {}), ...(period === undefined ? {} : { period: period + 1 }), ...split, ...(fan && "query" in fan ? fan.numbers : {}) },
    ...(fan && "skipped" in fan ? { fanOutSkipped: fan.skipped } : {}),
  };
}

/**
 * The condition that matches a row t of the target with one key, whose i-th value is value(i), cast already: each column
 * equal, and the one at period, a key's range, overlapping. A range is never cast: its text says nothing of an overlap.
 */
function matches(toColumns: string[], cast: string, period: number | undefined, value: (i: number) => string): string {
  return toColumns.map((c, i) => (i === period ? `t.${q(c)} && ${value(i)}` : `t.${q(c)}${cast} = ${value(i)}`)).join(" AND ");
}

/**
 * The start of a union that gives the sampled keys the types of the target's columns, by an arm without a row. A key with
 * a PERIOD is looked up in a GiST index, which compares a column with its own type only: an integer that points at a
 * bigint would be looked up by its range alone, and compared with every row that overlaps it. The server casts the value
 * when it checks the key. A cast here would have to name the type, and one to numeric(6,2) would round it. Empty for any
 * other key, and where both sides are compared as text.
 */
function inTargetTypes(to: Table, toColumns: string[], names: string[], cast: string, period: number | undefined, more = ""): string {
  const columns = toColumns.map((c, i) => `t.${q(c)} AS ${names[i]}`).join(", ");
  return period === undefined || cast ? "" : `SELECT ${columns}${more} FROM ${qualified(to)} t WHERE false UNION ALL `;
}

/** Whether these columns are the relation's whole primary key, in its order: then each value names at most one row. */
function unique(to: Table, columns: string[]): boolean {
  const pk = to.primaryKey;
  return pk !== null && pk.length === columns.length && columns.every((c, i) => pk[i] === c);
}

/**
 * One statement more: the sampled left rows grouped by their key, and for each distinct key the rows the target holds
 * for it. They are joined and then grouped, not counted for each key on its own: the server then reads the target once
 * where no index serves the column, as it did to find the orphans, and looks each key up where one does. A row of the
 * target matches one key at most, so no more rows come out of the join than it holds. Only a PERIOD key's are looked up
 * one by one: its ranges can overlap, and the index that serves the lookup is there, since the key it points at is one.
 * Returns maxRowsPerKey, the most rows any one sampled key holds, and fanOut, the rows an inner join returns per
 * matched left row: 1 keeps the row count, 1.1 multiplies it by a tenth. A failure leaves the hit rate as it stands,
 * and gives its reason, since a join that may multiply rows must not read like one that does not.
 */
async function measureFanOut(
  db: Db,
  cfg: Config,
  from: Table,
  to: Table,
  fromColumns: string[],
  toColumns: string[],
  r: Relationship,
  cast: string,
  period: number | undefined,
  leaves: Leaf[] | undefined,
  method: SampleMethod,
): Promise<{ query: string; numbers: Record<string, number> } | { skipped: string }> {
  const { rows, params } = claimRows(r);
  const typed = inTargetTypes(to, toColumns, fromColumns.map((_, i) => `k${i}`), cast, period, ", 0::bigint AS lc");
  const keys = fromColumns.map((c, i) => `${q(c)}${i === period ? "" : cast} AS k${i}`).join(", ");
  const notNull = fromColumns.map((c) => `${q(c)} IS NOT NULL`).join(" AND ");
  const match = matches(toColumns, cast, period, (i) => `l.k${i}`);
  const [counted, joined] =
    period === undefined
      ? ["count(*)", `JOIN ${qualified(to)} t ON ${match} GROUP BY ${fromColumns.map((_, i) => `l.k${i}`).join(", ")}, l.lc`]
      : ["c.rc", `CROSS JOIN LATERAL (SELECT count(*) AS rc FROM ${qualified(to)} t WHERE ${match}) c`];
  const sql = (source: string) =>
    `SELECT coalesce(sum(r.lc) FILTER (WHERE r.rc > 0), 0) AS matched_left, coalesce(sum(r.lc * r.rc), 0) AS output_rows, coalesce(max(r.rc), 0) AS max_rows_per_key
  FROM (SELECT l.lc, ${counted} AS rc
          FROM (${typed}SELECT ${keys}, count(*) AS lc FROM ${rows(source)} f WHERE ${notNull} GROUP BY ${fromColumns.map((_, i) => i + 1).join(", ")}) l
          ${joined}) r`;
  const { source, result } = await querySampled(db, from, cfg, sql, params, method, leaves);
  if (!result.ok) return { skipped: result.message };
  const row = result.rows[0];
  const matchedLeft = Number(row?.matched_left);
  const outputRows = Number(row?.output_rows);
  const maxRowsPerKey = Number(row?.max_rows_per_key);
  const numbers: Record<string, number> = { maxRowsPerKey };
  // No matched row leaves fanOut without a denominator, and a number it cannot stand behind is worse than none.
  if (matchedLeft > 0) numbers.fanOut = Number((outputRows / matchedLeft).toPrecision(4));
  return { query: sql(source), numbers };
}

// ---------- weighing: would the same values match other keys too? ----------

/**
 * A join a coincidence could confirm: measured at join.confirmed or above, on inference, from an integer column, and
 * not a declared foreign key, which Postgres enforces whatever basis the claim gives it.
 */
function worthWeighing(cfg: Config, extract: Extract, r: Relationship, m: Measurement): boolean {
  if (m.skipped !== undefined || m.numbers.hit! < cfg.join.confirmed || r.basis !== "inferred") return false;
  const from = findTable(extract.tables, r.from.table)!;
  const to = findTable(extract.tables, r.to.table)!;
  const columns = columnsOf(r.from);
  // One integer column only: weighing compares the column's lowest and highest value with another key's range, and a
  // key over more than one column has no one range. A coincidence there needs every column of the tuple to land
  // inside the other key at once, which is what makes the tuple worth measuring in the first place.
  if (columns.length !== 1) return false;
  return isIntegerColumn(from, columns[0]!) && !declares(from, columns, to, columnsOf(r.to));
}

/** The keys to weigh a join against, and why the first that could not be probed was not, when one could not. */
type DenseKeys = { keys: IntegerKey[]; failed?: string };

/**
 * The keys whose rows fill at least denseKeyShare of the values from their lowest to their highest. One probe each,
 * which returns the span, how many values that is, and never an end; the span is taken in numeric, which holds any
 * bigint key's, and the share is applied here, so no setting becomes SQL text. A key that is empty, cannot be read or
 * is past the budget has no span, and is left out.
 */
async function denseKeys(db: Db, cfg: Config, keys: IntegerKey[]): Promise<DenseKeys> {
  const dense: DenseKeys = { keys: [] };
  for (const k of keys) {
    const probe = await db.query(`SELECT max(${q(k.column)})::numeric - min(${q(k.column)}) + 1 AS span FROM ${qualified(k)}`);
    if (!probe.ok) dense.failed ??= probe.message;
    const span = probe.ok ? probe.rows[0]?.span : null;
    if (span !== null && span !== undefined && k.rowEstimate >= cfg.denseKeyShare * Number(span)) dense.keys.push(k);
  }
  return dense;
}

/**
 * The join's measurement with two numbers more: how many dense keys it was compared with, all but its target and its
 * from-column's own key (candidates), and how many of those have its rows' lowest and highest value within their range
 * (alsoFits). One statement over the rows the join was measured on, which compares the ends in the database; the query
 * kept is the join's statement, then this one. With no key to compare the measurement is as it was. Where one could not
 * be probed, or the statement did not run, nothing is claimed either way, and the measurement says why.
 */
async function weigh(db: Db, cfg: Config, extract: Extract, r: Relationship, m: Measurement, dense: DenseKeys, leaves: LeafLookup): Promise<Measurement> {
  const from = findTable(extract.tables, r.from.table)!;
  const to = findTable(extract.tables, r.to.table)!;
  // Only a join over one column is weighed (worthWeighing), so the column is that one.
  const column = columnsOf(r.from)[0]!;
  const others = dense.keys.filter((k) => k.name !== to.name && !(k.name === from.name && k.column === column));
  if (others.length === 0) return dense.failed === undefined ? m : { ...m, weighingSkipped: dense.failed };
  const { rows, params, note } = claimRows(r);
  const col = `f.${q(column)}`;
  const arms = others.map((k) => `SELECT min(${q(k.column)}) AS lo, max(${q(k.column)}) AS hi FROM ${qualified(k)}`);
  const sql = (source: string) => `SELECT count(*) AS candidates, count(*) FILTER (WHERE k.lo <= v.lo AND k.hi >= v.hi) AS also_fits
  FROM (SELECT min(${col}) AS lo, max(${col}) AS hi FROM ${rows(source)} f) v,
       (${arms.join("\n        UNION ALL ")}) k`;
  const { source, result } = await querySampled(db, from, cfg, sql, params, m.numbers.byPage ? "system" : cfg.joinSampleMethod, leaves(from));
  if (!result.ok) return { ...m, weighingSkipped: result.message };
  const row = result.rows[0];
  // The note, which gives $1 for both statements, stays last.
  const join = m.query.slice(0, m.query.length - note.length);
  return { ...m, query: `${join};\n${sql(source)}${note}`, numbers: { ...m.numbers, candidates: Number(row?.candidates), alsoFits: Number(row?.also_fits) } };
}

// ---------- suspicions ----------

async function measureSuspicion(
  db: Db,
  cfg: Config,
  extract: Extract,
  claimId: string,
  s: Suspicion,
  leaves: LeafLookup,
  earlier: Record<string, number> | undefined,
): Promise<Measurement> {
  switch (s.kind) {
    case "dead_table":
      return measureDeadTable(db, cfg, extract, claimId, s, leaves, earlier);
    case "inconsistent_values":
      return measureInconsistentValues(db, cfg, extract, claimId, s, leaves);
    case "duplicate_entity":
      return measureDuplicateEntity(db, cfg, extract, claimId, s, leaves);
    case "missing_key":
      return measureMissingKey(extract, claimId, s);
    default:
      return skip(claimId, s.kind, "no measurement exists for this kind of suspicion");
  }
}

/**
 * The statement that measures a dead-table suspicion, or undefined when the schema alone answers.
 * Always an aggregate, or a row of subqueries that each are one, so it returns exactly one row whatever the table's size.
 *
 * indexed names the columns an index leads with. Postgres answers max(c) from such an index, but not where an aggregate
 * has a FILTER, so of a large table each of these is a subquery of its own, one lookup however many rows there are. The
 * others share one read of source, as they would cost one each apart: every row, which gives the same newest value, or a
 * sample, which gives one no newer. readsRows says whether there are any.
 */
export function deadTableQuery(
  table: Table,
  cfg: Pick<Config, "sampleRows">,
  indexed: ReadonlySet<string> = new Set(),
  source = qualified(table),
): { query: string; exact: boolean; readsRows: boolean; fromSchema?: Record<string, number> } {
  // A hidden column's newest value is a value (--hide): it dates nothing.
  const timeColumns = table.columns.filter((c) => isTimeColumn(c) && c.hidden !== true);
  const exact = table.rowEstimate >= 0 && table.rowEstimate <= cfg.sampleRows;
  // Whole days, so the number kept is the one the statement reruns to on the same day, and a snapshot of an unchanged
  // database stays the same until the data is a day older. Rounded up, so it is over a whole staleAfterDays exactly when
  // the age is. Only values up to now: a date still to come, such as an expiry, would otherwise keep any table alive.
  // A small table is counted, which reads it whole already.
  const lookedUp = (c: Column) => !exact && indexed.has(c.name);
  const newest = timeColumns
    .map((c) => (lookedUp(c) ? `(SELECT max(${q(c.name)}) FROM ${qualified(table)} WHERE ${q(c.name)} <= now())` : `max(${q(c.name)}) FILTER (WHERE ${q(c.name)} <= now())`))
    .join(", ");
  const age = timeColumns.length > 0 ? `ceil(EXTRACT(EPOCH FROM (now() - greatest(${newest}))) / ${SECONDS_PER_DAY})` : null;
  if (!exact && age === null) {
    const numbers: Record<string, number> = table.rowEstimate >= 0 ? { count: table.rowEstimate, exact: 0 } : { exact: 0 };
    // No statement reruns an estimate, so the label says where to look it up.
    const from = {
      catalog: `from the schema: pg_class.reltuples for ${table.name}`,
      partitions: `from the schema: pg_class.reltuples of the leaf partitions of ${table.name}`,
      pilot: `from a pilot sample: count(*) over TABLESAMPLE SYSTEM on a few of the pages of ${table.name}, scaled to all of them`,
    };
    const label = table.estimateSource ? from[table.estimateSource] : `no row estimate for ${table.name}`;
    return { query: `-- ${label}; no date or timestamp column to date it by`, exact, readsRows: false, fromSchema: numbers };
  }
  // Counted when the table is small; otherwise the estimate, as a number the statement reruns to, or null without one.
  let count = "NULL::float8";
  if (exact) count = "count(*)::float8";
  else if (table.rowEstimate >= 0) count = `${Math.round(table.rowEstimate)}::float8`;
  // With every column looked up nothing is left to read the table for, and naming it would give a row for each of its own.
  const readsRows = timeColumns.length === 0 || !timeColumns.every(lookedUp);
  return { query: `SELECT ${count} AS count, ${age ?? "NULL::float8"} AS age_days${readsRows ? ` FROM ${source}` : ""}`, exact, readsRows };
}

/**
 * The columns whose newest value one lookup in an index gives: those a valid B-tree index over every row leads with, in
 * the type's own order. Of a partitioned table, an index on the parent, which every partition has. Outside the budget
 * like the extract's catalog reads, since it reads no rows. It only chooses how the age is read, never what it is, so
 * with no answer from the catalog the columns are read as if none had an index.
 */
async function indexLeads(db: Db, table: Table): Promise<ReadonlySet<string>> {
  const result = await db.catalog(
    `SELECT a.attname AS name
       FROM pg_index i
       JOIN pg_class x ON x.oid = i.indexrelid
       JOIN pg_am m ON m.oid = x.relam
       JOIN pg_opclass o ON o.oid = i.indclass[0]
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
      WHERE i.indrelid = $1::regclass AND m.amname = 'btree' AND o.opcdefault AND i.indisvalid AND i.indpred IS NULL`,
    [qualified(table)],
  );
  return new Set(result.ok ? result.rows.map((row) => String(row.name)) : []);
}

/**
 * count (exact when the table is small) and the age in days of the newest timestamp; for a materialized view never
 * refreshed, which raises an error when read, populated 0 from the schema and nothing counted.
 *
 * A large table is not read whole to learn that it is alive. Where a column has no index, its age is read from a sample
 * first: one value within staleAfterDays there proves the newest is no older, so the verdict is the one every row would
 * give, and the number is kept as ageDaysAtMost, since the newest value itself was not looked for. A sample proves no
 * table dead: one with nothing recent in it, or that could not be read, is followed by the read of every row.
 */
async function measureDeadTable(
  db: Db,
  cfg: Config,
  extract: Extract,
  claimId: string,
  s: Suspicion,
  leaves: LeafLookup,
  earlier: Record<string, number> | undefined,
): Promise<Measurement> {
  const kind = s.kind;
  const table = findTable(extract.tables, s.tables[0]);
  if (!table) return skip(claimId, kind, `unknown table ${s.tables[0]}`);
  // A table row level security filters counts 0 rows for this role and holds however many it holds: not a dead table,
  // and not measurable from here (T8.3).
  if (table.rowSecurity) {
    return skip(claimId, kind, filteredBy(table), `-- from the schema: pg_class.relrowsecurity is true for ${table.name} and this role does not bypass it`);
  }
  if (table.populated === false) {
    return {
      claimId,
      kind,
      query: `-- from the schema: pg_class.relispopulated is false for ${table.name}, the materialized view has never been refreshed`,
      numbers: { populated: 0 },
    };
  }
  // Up to 0.6.0 a domain over a date was taken for one only when its name began like a timestamp. A table that an earlier
  // run found rows in and could not date is not dated by a domain now either: the suspicion that run rejected would
  // come true with no row changed.
  const undated = earlier?.count !== undefined && earlier.count > 0 && earlier.ageDays === undefined && earlier.ageDaysAtMost === undefined;
  const dating: Table = undated ? { ...table, columns: table.columns.filter((c) => c.dated !== true) } : table;
  const { query: scan, exact, fromSchema } = deadTableQuery(dating, cfg);
  if (fromSchema) return { claimId, kind, query: scan, numbers: fromSchema };
  // Only a large table's indexes are asked for: a small one is counted, and so read whole.
  const indexed: ReadonlySet<string> = exact ? new Set() : await indexLeads(db, table);
  const { query, readsRows } = exact ? { query: scan, readsRows: false } : deadTableQuery(dating, cfg, indexed);
  if (readsRows) {
    const overSample = (source: string) => deadTableQuery(dating, cfg, indexed, `${source} s`).query;
    const { source, result: sampled } = await querySampled(db, table, cfg, overSample, [], "system", leaves(table));
    const found = sampled.ok ? sampled.rows[0] : undefined;
    const { ageDays, ...counted } = found ? deadTableNumbers(found, exact) : {};
    if (ageDays !== undefined && ageDays <= cfg.staleAfterDays) return { claimId, kind, query: overSample(source), numbers: { ...counted, ageDaysAtMost: ageDays } };
  }
  const result = await db.query(query);
  if (!result.ok) return skip(claimId, kind, result.message, query);
  const row = result.rows[0];
  if (!row) return skip(claimId, kind, "the measurement returned no row", query);
  return { claimId, kind, query, numbers: deadTableNumbers(row, exact) };
}

/** The numbers of the one row a dead-table statement returns. */
function deadTableNumbers(row: Row, exact: boolean): Record<string, number> {
  const numbers: Record<string, number> = { exact: exact ? 1 : 0 };
  if (row.count !== null && row.count !== undefined) numbers.count = Number(row.count);
  // On Postgres 17 and later an infinite timestamp gives an infinite age, which JSON cannot carry: left out, as a missing one is.
  if (row.age_days !== null && Number.isFinite(Number(row.age_days))) numbers.ageDays = Number(row.age_days);
  return numbers;
}

/** distinct values vs distinct canonical forms; canonical = lower(btrim(value)). */
async function measureInconsistentValues(db: Db, cfg: Config, extract: Extract, claimId: string, s: Suspicion, leaves: LeafLookup): Promise<Measurement> {
  const kind = s.kind;
  const table = findTable(extract.tables, s.tables[0]);
  if (!table) return skip(claimId, kind, `unknown table ${s.tables[0]}`);
  if (!s.column) return skip(claimId, kind, "no column named");
  if (!hasColumn(table, s.column)) return skip(claimId, kind, `unknown column ${table.name}.${s.column}`);
  const empty = nothingToMeasure(claimId, kind, table);
  if (empty) return empty;

  const col = `${q(s.column)}::text`;
  const sql = (src: string) => `SELECT count(DISTINCT ${col}) AS distinct_values, count(DISTINCT lower(btrim(${col}))) AS canonical_forms FROM ${src} s`;
  const { result, source } = await querySampled(db, table, cfg, sql, [], "system", leaves(table));
  const query = sql(source);
  if (!result.ok) return skip(claimId, kind, result.message, query);
  const distinctValues = Number(result.rows[0]?.distinct_values);
  const canonicalForms = Number(result.rows[0]?.canonical_forms);
  const numbers = { distinctValues, canonicalForms, collisions: distinctValues - canonicalForms };
  if (distinctValues === 0) return skipEmpty(claimId, kind, EMPTY_SOURCE, query, numbers);
  if (distinctValues > cfg.categoricalMaxDistinct) return skip(claimId, kind, `not categorical: ${distinctValues} distinct values`, query, numbers);
  return { claimId, kind, query, numbers };
}

/**
 * share of A's distinct sampled tuples on the shared columns that exist in B; of two views or materialized views,
 * whether the catalog gives them the same definition.
 */
async function measureDuplicateEntity(db: Db, cfg: Config, extract: Extract, claimId: string, s: Suspicion, leaves: LeafLookup): Promise<Measurement> {
  const kind = s.kind;
  const a = findTable(extract.tables, s.tables[0]);
  const b = findTable(extract.tables, s.tables[1]);
  if (!a || !b) return skip(claimId, kind, `needs two known tables, got ${s.tables.join(", ")}`);
  // Two views are the same relation when they are the same query. The catalog answers that even of a materialized view
  // never refreshed, which cannot be read, so it is asked first, and outside the budget like the extract's catalog
  // reads, since it reads no rows. The names are bound, and the note gives them.
  if (a.kind !== "table" && b.kind !== "table") {
    const names = [qualified(a), qualified(b)];
    const statement = "SELECT (pg_get_viewdef($1::regclass, true) = pg_get_viewdef($2::regclass, true))::int AS same_definition";
    const query = `${statement}\n-- $1 = ${sqlString(names[0]!)}, $2 = ${sqlString(names[1]!)}`;
    const result = await db.catalog(statement, names);
    if (!result.ok) return skip(claimId, kind, result.message, query);
    return { claimId, kind, query, numbers: { sameDefinition: Number(result.rows[0]?.same_definition) } };
  }
  const shared = a.columns.map((c) => c.name).filter((name) => hasColumn(b, name));
  if (shared.length === 0) return skip(claimId, kind, "no shared column names");
  const empty = nothingToMeasure(claimId, kind, a, b);
  if (empty) return empty;

  // A set operation treats nulls as equal and hashes each side once, so the cost is one read of each table.
  const cols = (alias: string, cast: string) => shared.map((c) => `${alias}.${q(c)}${cast}`).join(", ");
  const intersect = (other: Table) => (source: string, cast: string) =>
    `WITH a AS MATERIALIZED (SELECT DISTINCT ${cols("a", cast)} FROM ${source} a)
SELECT (SELECT count(*) FROM a) AS total,
       (SELECT count(*) FROM (SELECT * FROM a INTERSECT SELECT ${cols("b", cast)} FROM ${qualified(other)} b) i) AS matched`;
  const { query, result, cast } = await runWithTextFallback(db, cfg, a, intersect(b), [], "", "system", leaves(a));
  if (!result.ok) return skip(claimId, kind, result.message, query);
  const total = Number(result.rows[0]?.total);
  const matched = Number(result.rows[0]?.matched);
  const numbers = { total, matched, sharedColumns: shared.length };
  if (total === 0) return skipEmpty(claimId, kind, EMPTY_SOURCE, query, numbers);
  // The other way too, over b's sampled rows against all of a, from the cast the first way needed: a table that holds a
  // copy of a smaller one is its duplicate from the smaller one's side, whichever the claim named first. One that cannot
  // be measured leaves the first way's numbers and statement as they are.
  const back = await runWithTextFallback(db, cfg, b, intersect(a), [], cast, "system", leaves(b));
  if (!back.result.ok) return { claimId, kind, query, numbers: { ...numbers, overlap: matched / total } };
  const totalReverse = Number(back.result.rows[0]?.total);
  const matchedReverse = Number(back.result.rows[0]?.matched);
  const overlapReverse = totalReverse === 0 ? 0 : matchedReverse / totalReverse;
  return { claimId, kind, query: `${query};\n${back.query}`, numbers: { ...numbers, overlap: matched / total, totalReverse, matchedReverse, overlapReverse } };
}

/**
 * From the schema: is there a primary key? Of a view or a materialized view, which Postgres refuses one, whether it can
 * have one, and it cannot: answered by the catalog, even of a materialized view never refreshed, which cannot be read.
 */
function measureMissingKey(extract: Extract, claimId: string, s: Suspicion): Measurement {
  const kind = s.kind;
  const table = findTable(extract.tables, s.tables[0]);
  if (!table) return skip(claimId, kind, `unknown table ${s.tables[0]}`);
  if (table.kind !== "table") {
    const query = `-- from the schema: pg_class.relkind is '${KEYLESS_RELKIND[table.kind]}' for ${table.name}, a ${table.kind}, which cannot have a primary key`;
    return { claimId, kind, query, numbers: { canHavePrimaryKey: 0 } };
  }
  return { claimId, kind, query: `-- from the schema: pg_constraint with contype = 'p' on ${table.name}`, numbers: { hasPrimaryKey: table.primaryKey ? 1 : 0 } };
}

/** The pg_class.relkind of each kind of relation that cannot have a primary key; a table, partitioned or not, can. */
const KEYLESS_RELKIND: Record<Exclude<RelationKind, "table">, string> = { view: "v", "materialized view": "m" };

// ---------- helpers ----------

/**
 * Runs the native comparison over a source sampled by method, or from startCast the comparison as text; if the server reports a
 * datatype mismatch on the native one, compares as text once. Returns the cast the statement ran with.
 */
async function runWithTextFallback(
  db: Db,
  cfg: Config,
  from: Table,
  sql: (source: string, cast: string) => string,
  params: unknown[] = [],
  startCast = "",
  method: SampleMethod = "system",
  leaves: Leaf[] | undefined = undefined,
): Promise<{ query: string; source: string; result: QueryResult; cast: string }> {
  let cast = startCast;
  let { source, result } = await querySampled(db, from, cfg, (src) => sql(src, cast), params, method, leaves);
  if (cast === "" && !result.ok && result.reason === "error" && result.sqlState !== undefined && DATATYPE_MISMATCH_STATES.includes(result.sqlState)) {
    cast = "::text";
    ({ source, result } = await querySampled(db, from, cfg, (src) => sql(src, cast), params, method, leaves));
  }
  return { query: sql(source, cast), source, result, cast };
}

function skip(claimId: string, kind: Measurement["kind"], reason: string, query = "", numbers: Record<string, number> = {}): Measurement {
  return { claimId, kind, query, numbers, skipped: reason };
}

function skipEmpty(claimId: string, kind: Measurement["kind"], reason: string, query = "", numbers: Record<string, number> = {}): Measurement {
  return { ...skip(claimId, kind, reason, query, numbers), empty: true };
}

/**
 * The empty measurement for a claim whose source or target the extract already knows holds nothing:
 * a materialized view that was never refreshed (Postgres refuses to read it) or a relation whose scan
 * counted no rows. Nothing can be measured, so the claim is empty rather than rejected, and no
 * statement runs. Undefined when every relation named can be read.
 */
function nothingToMeasure(claimId: string, kind: Measurement["kind"], source: Table, target?: Table): Measurement | undefined {
  const empty = (t: Table, noRows: string): Measurement | undefined => {
    // Row level security comes first: a relation it filters shows this role only the rows its policies allow, so an
    // empty table and a join with no match are facts about the role and not about the data. Neither can be measured
    // here, and saying so is the only honest answer (T8.3).
    if (t.rowSecurity) return skip(claimId, kind, filteredBy(t), `-- from the schema: pg_class.relrowsecurity is true for ${t.name} and this role does not bypass it`);
    if (t.populated === false) return skipEmpty(claimId, kind, NEVER_REFRESHED, `-- from the schema: pg_class.relispopulated is false for ${t.name}`);
    if (t.rowEstimate === 0) return skipEmpty(claimId, kind, noRows, `-- from the extract: ${t.name} has no rows`);
    return undefined;
  };
  return empty(source, EMPTY_SOURCE) ?? (target && empty(target, EMPTY_TARGET));
}

/** Why a relation row level security filters cannot be measured, in the words doctor and the summary use. */
export function filteredBy(t: Pick<Table, "name">): string {
  return `row level security filters ${t.name} for this role: the rows it can read are not all of its rows`;
}

/**
 * The sampled rows a claim is about, their bind parameters, and the note that ends its query: every row, or with a
 * condition those whose column reads as the value, as text, the form the model saw values in. The statements run hold
 * $1 and never the value; the note gives it, so that a person can rerun them.
 */
function claimRows({ when }: Relationship): { rows: (source: string) => string; params: string[]; note: string } {
  if (!when) return { rows: (source) => source, params: [], note: "" };
  return { rows: (source) => `(SELECT * FROM ${source} w WHERE w.${q(when.column)}::text = $1)`, params: [when.equals], note: `\n-- $1 = ${sqlString(when.equals)}` };
}

function hasColumn(table: Table, column: string): boolean {
  return table.columns.some((c) => c.name === column);
}

/** smallint, integer or bigint, as the catalog gives the column's type. */
function isIntegerColumn(table: Table, column: string): boolean {
  return table.columns.some((c) => c.name === column && isIntegerType(c.type));
}

const NEVER_REFRESHED = "a materialized view that has never been refreshed cannot be read";

const EMPTY_SOURCE = "no non-null rows to test";

const EMPTY_SAMPLE = "no sampled row has a value to test";

const EMPTY_TARGET = "no rows to match against";

// snapshot.ts: Verified -> context/snapshot.json, and back. What was claimed and measured, for check to measure again.
//
// Written so that a rerun on an unchanged database gives the same bytes, and git shows only real changes: keys sorted
// at every level, claims by id or name and relations by name, in UTF-16 code-unit order, never a locale's, and no
// timestamp. Nothing from Verified.tables goes in, so no value the model was shown does either.
//
// Read as untrusted input, since a pull request can edit it: its kind and size are checked before a byte is read, and
// it is parsed against SnapshotSchema, its settings held to their flags' ranges, before anything uses it.

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { resolveConfig, type Config } from "./config.js";
import { relationshipId, schemaOnly, SNAPSHOT_FORMAT, SnapshotSchema, suspicionId, type CatalogRelation, type Snapshot, type Verified } from "./schemas.js";

// Part of the format, not a tunable: the file is written on one machine and read on another, and a limit set on one
// would refuse there what the other wrote. A relation of five columns takes about half a kilobyte, so it is reached at
// some twenty thousand relations.
const SNAPSHOT_MAX_MB = 10;
const BYTES_PER_MB = 1024 * 1024;

/**
 * Every relation of the catalog with its columns, and a fingerprint of the schema that no size, budget or claim moves,
 * nor the major version of Postgres that printed its views.
 */
export function schemaOf(catalog: CatalogRelation[]): Snapshot["schema"] {
  const sorted = sortedBy(catalog, (r) => r.name);
  const schema = schemaOnly(sorted).map((r) => (r.definition === undefined ? r : { ...r, definition: printedSince16(r.definition) }));
  return {
    fingerprint: `sha256:${createHash("sha256").update(JSON.stringify(canonical(schema))).digest("hex")}`,
    // The schema with each name, so check can look a claim's table up as verify does.
    relations: sorted.map((r) => ({ name: r.name, schema: r.schema, kind: r.kind, columns: r.columns.map((c): [string, string] => [c.name, c.type]) })),
  };
}

/**
 * The snapshot of a run. The catalog, not the extract, gives the schema: a relation skipped over budget or dropped to
 * fit the model has no columns in the extract, and is listed all the same, marked as not examined.
 */
export function toSnapshot(verified: Verified, catalog: CatalogRelation[], cfg: Config, meta: { toolVersion: string; serverVersionNum: number }, hide: string[] = []): Snapshot {
  const examined = new Set(verified.tables.map((t) => t.name));
  const { fingerprint, relations } = schemaOf(catalog);
  return {
    snapshot: SNAPSHOT_FORMAT,
    tool: "dbtruth",
    ...meta,
    database: verified.database,
    // The schema lists the settings a measurement depends on; parsing keeps just those.
    measuredWith: SnapshotSchema.shape.measuredWith.parse(cfg),
    schema: { fingerprint, relations: relations.map((r) => (examined.has(r.name) ? r : { ...r, examined: false as const })) },
    // Only when something was hidden, so that a run without --hide writes the file it wrote before.
    ...(hide.length > 0 ? { hidden: [...new Set(hide)].sort() } : {}),
    claims: verified.claims,
    verdicts: verified.verdicts,
  };
}

/**
 * Two-space JSON with a final newline. The claims are sorted by id or name; an array inside a claim keeps its order,
 * since a suspicion's tables are part of its id and a key's columns, like a table's notes, mean something in order.
 */
export function serialize(s: Snapshot): string {
  const claims = {
    ...s.claims,
    entities: sortedBy(s.claims.entities, (e) => e.name),
    tables: sortedBy(s.claims.tables, (t) => t.name),
    relationships: sortedBy(s.claims.relationships, relationshipId),
    suspicions: sortedBy(s.claims.suspicions, suspicionId),
    questions: sortedBy(s.claims.questions, (q) => q),
  };
  return JSON.stringify(canonical({ ...s, claims }), null, 2) + "\n";
}

/** The snapshot in text, or the sentence that says why it is not one. */
export function parseSnapshot(text: string, file: string): Snapshot | string {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // Not the parser's message: it quotes the text, and a snapshot that is a symbolic link can point at any file.
    return `${file} is not valid JSON: run npx dbtruth and commit context/`;
  }
  const format = (json as { snapshot?: unknown } | null)?.snapshot;
  if (typeof format === "number" && format > SNAPSHOT_FORMAT) return `${file} was written by a newer dbtruth (snapshot format ${format}); upgrade dbtruth to check it`;
  const parsed = SnapshotSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return `${file} is not a dbtruth snapshot: ${issue.path.length > 0 ? issue.path.join(".") : "the top level"}: ${issue.message}`;
  }
  // check measures with these, so they are held to the ranges a flag is. It shows no sample rows, which the snapshot
  // does not record, so their rule against sampleRows does not apply.
  try {
    resolveConfig({}, { ...settingsOf(parsed.data.measuredWith), sampleRowsShown: 0 });
  } catch (e) {
    return `${file} is not a dbtruth snapshot: measuredWith: ${e instanceof Error ? e.message : String(e)}`;
  }
  return parsed.data;
}

/**
 * The settings one level flat, join.confirmed beside sampleRows, as the flags name them. joinSampleMethod is not among
 * them: no flag sets it, so a run's is always the default, and check measures with the snapshot's.
 */
export function settingsOf({ join, joinSampleMethod: _method, ...settings }: Snapshot["measuredWith"]) {
  return { ...settings, "join.confirmed": join.confirmed, "join.broken": join.broken };
}

/** The snapshot at file, relative to cwd, or the sentence that says why there is none. Only a file of a sane size is read. */
export function readSnapshot(cwd: string, file: string): Snapshot | string {
  const text = readInputFile(cwd, file, `no ${file}: run npx dbtruth first`);
  if (typeof text !== "string") return text.error;
  return parseSnapshot(text, file);
}

/**
 * The text of a file dbtruth reads as untrusted input, at file relative to cwd, or the sentence that says why not, with
 * missing when there is no such file. Its kind and size are checked before a byte is read: a directory, or a device a
 * symbolic link points at, is never read, and nor is a file larger than a snapshot may be.
 */
export function readInputFile(cwd: string, file: string, missing: string): string | { error: string } {
  const path = resolve(cwd, file);
  try {
    const found = statSync(path, { throwIfNoEntry: false });
    if (!found) return { error: missing };
    if (!found.isFile()) return { error: `${file} is not a file` };
    if (found.size > SNAPSHOT_MAX_MB * BYTES_PER_MB) return { error: `${file} is larger than ${SNAPSHOT_MAX_MB} MB, the most dbtruth reads` };
    return readFileSync(path, "utf8");
  } catch (e) {
    return { error: `could not read ${file} (${e instanceof Error ? e.message : String(e)})` };
  }
}

/**
 * A view's definition as Postgres 16 and later print it, so that the same view has the same fingerprint on every
 * version, and an upgrade is not a change of schema. Before 16 a view's stored query held two placeholder relations,
 * OLD and NEW, beside what it reads, and pg_get_viewdef qualified every column at its top level, even where it reads
 * one relation: `SELECT orders.id FROM orders`, where 16 prints `SELECT id FROM orders`. Only that is undone: where the
 * top level reads one relation (a table, a view, a subquery, a function, a VALUES list or a common table expression)
 * and is no set operation, that relation's name, or its alias, is dropped before each column at the top level. A
 * nested query is left alone, as every version qualifies inside one, and so is a name before a function, a type or a
 * collation, and anything inside a literal or a quoted name. What 16 and later print comes back as it is.
 */
export function printedSince16(definition: string): string {
  const tokens = tokenize(definition);
  const s = tokens.filter((t) => t.kind !== "space");
  const word = (k: number) => (s[k]?.kind === "word" ? s[k].text.toUpperCase() : "");
  const name = (k: number) => s[k]?.kind === "word" || s[k]?.kind === "quoted";
  // Before each token, how many parentheses are open, and how many of those hold a query; and each one's closing match.
  const depth: number[] = [];
  const nested: number[] = [];
  const closing = new Map<number, number>();
  const open: { at: number; query: boolean }[] = [];
  let queries = 0;
  for (let k = 0; k < s.length; k++) {
    depth.push(open.length);
    nested.push(queries);
    if (s[k]!.text === "(") {
      const query = QUERY_STARTS.has(word(k + 1));
      open.push({ at: k, query });
      if (query) queries += 1;
    } else if (s[k]!.text === ")") {
      const o = open.pop();
      if (o === undefined) return definition;
      closing.set(o.at, k);
      if (o.query) queries -= 1;
    }
  }
  const top = (k: number) => depth[k] === 0;
  const after = (k: number) => (closing.has(k) ? closing.get(k)! + 1 : undefined);

  // The top level's FROM list, not a `x IS DISTINCT FROM y` before it, up to the next clause; a set operation keeps the
  // qualification on every version, as do two relations or more.
  if (open.length > 0 || s.some((_, k) => top(k) && SET_OPERATIONS.has(word(k)))) return definition;
  const from = s.findIndex((_, k) => top(k) && word(k) === "FROM" && word(k - 1) !== "DISTINCT");
  if (from < 0) return definition;
  let end = from + 1;
  while (end < s.length && !(top(end) && (CLAUSES.has(word(end)) || s[end]!.text === ";"))) end += 1;
  for (let k = from + 1; k < end; k++) if (top(k) && (s[k]!.text === "," || word(k) === "JOIN")) return definition;

  // Its one relation's name as the columns are qualified with it: the alias, or else the relation's own name.
  let p: number | undefined = from + 1;
  while (word(p) === "LATERAL" || word(p) === "ONLY") p += 1;
  let refname: string | undefined;
  if (s[p]?.text === "(") {
    // A join in parentheses reads two relations.
    if (!QUERY_STARTS.has(word(p + 1))) return definition;
    p = after(p);
  } else if (word(p) === "ROWS" && word(p + 1) === "FROM" && s[p + 2]?.text === "(") {
    p = after(p + 2);
  } else if (name(p)) {
    while (s[p + 1]?.text === "." && name(p + 2)) p += 2;
    refname = s[p]!.text;
    p += 1;
    // A function, whose alias Postgres always prints.
    if (s[p]?.text === "(") {
      refname = undefined;
      p = after(p);
    }
  } else return definition;
  if (p === undefined) return definition;
  if (word(p) === "WITH" && word(p + 1) === "ORDINALITY") p += 2;
  if (p < end && name(p) && !NOT_ALIASES.has(word(p))) refname = s[p]!.text;
  if (refname === undefined) return definition;

  const dropped = new Set<Token>();
  for (let k = 0; k < s.length; k++) {
    if ((k >= from && k < end) || nested[k] !== 0) continue;
    if (s[k]!.text !== refname || s[k + 1]?.text !== "." || !name(k + 2) || s[k + 3]?.text === "(") continue;
    if (s[k - 1]?.text === "." || s[k - 1]?.text === ":" || word(k - 1) === "COLLATE") continue;
    dropped.add(s[k]!);
    dropped.add(s[k + 1]!);
  }
  return tokens
    .filter((t) => !dropped.has(t))
    .map((t) => t.text)
    .join("");
}

// The words printedSince16 reads a definition by: the clauses that end a FROM list, the set operations, what opens a
// query in parentheses, and what follows a relation and is not its alias. Postgres quotes any name that is one of them.
const CLAUSES = new Set(["WHERE", "GROUP", "HAVING", "WINDOW", "ORDER", "LIMIT", "OFFSET", "FETCH", "FOR"]);
const SET_OPERATIONS = new Set(["UNION", "INTERSECT", "EXCEPT"]);
const QUERY_STARTS = new Set(["SELECT", "VALUES", "WITH"]);
const NOT_ALIASES = new Set([...CLAUSES, ...SET_OPERATIONS, "TABLESAMPLE", "WITH"]);

type Token = { text: string; kind: "space" | "word" | "quoted" | "literal" | "other" };

/** The text of a definition as pg_get_viewdef prints it, cut into tokens that join back into it exactly. */
function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < sql.length; ) {
    const c = sql[i]!;
    let j = i + 1;
    let kind: Token["kind"];
    if (/\s/.test(c)) {
      while (j < sql.length && /\s/.test(sql[j]!)) j += 1;
      kind = "space";
    } else if (c === "'" || c === '"') {
      // A literal or a quoted name, its quote doubled inside: the only forms pg_get_viewdef prints.
      while (j < sql.length && !(sql[j] === c && sql[j + 1] !== c)) j += sql[j] === c ? 2 : 1;
      j += 1;
      kind = c === "'" ? "literal" : "quoted";
    } else if (/[A-Za-z_\u0080-\uffff]/.test(c)) {
      while (j < sql.length && /[A-Za-z0-9_$\u0080-\uffff]/.test(sql[j]!)) j += 1;
      kind = "word";
    } else kind = "other";
    tokens.push({ text: sql.slice(i, Math.min(j, sql.length)), kind });
    i = j;
  }
  return tokens;
}

/** The value with every object's keys in code-unit order, so the same data always has the same text. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  const object = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(object).sort().map((key) => [key, canonical(object[key])]));
}

/** A copy of list in the code-unit order of key, two items with one key in the order of their whole text. */
function sortedBy<T>(list: T[], key: (item: T) => string): T[] {
  const text = (item: T) => JSON.stringify(canonical(item));
  return [...list].sort((a, b) => byCodeUnits(key(a), key(b)) || byCodeUnits(text(a), text(b)));
}

function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

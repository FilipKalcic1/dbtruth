// write.ts: Verified -> Files, and Files -> disk. README and ENTITIES from one call, prompt B,
// validated, and sent no more than the model's input ceiling, and not at all without a model; one
// file per relation rendered from the measurements, no call at all.
//
// This module owns the output directory. Paths are confined to context/ and made
// safe for every filesystem, files from a previous run that this one does not write
// again are cleared so a renamed or dropped table leaves nothing stale behind, and one
// file that cannot be removed or written is reported instead of aborting the rest.

import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { AskOptions, Model } from "./model.js";
import { columnsOf, spellColumns, FilesSchema, relationshipId, sqlString, suspicionId, type Claims, type Files, type Relationship, type Suspicion, type TableFacts, type Verdict, type Verified } from "./schemas.js";

export const OUTPUT_DIR = "context";
/** cli.ts adds the snapshot to the files it hands persist, so this module need not know what it holds. */
export const SNAPSHOT_FILE = "snapshot.json";

/**
 * The files of a run: README and ENTITIES from prompt B, sent Verified as fitForWriter holds it, when there is a model,
 * and one file per relation rendered from Verified whole, whatever the relations are called. The note says what prompt B
 * was not sent.
 */
export async function write(model: Model | undefined, verified: Verified, limits: { modelMaxInputTokens: number; charsPerToken: number }, options?: AskOptions): Promise<{ files: Files; reduced?: string }> {
  const fit: ReturnType<typeof fitForWriter> = model ? fitForWriter(verified, limits) : {};
  const { verified: sent, reduced } = fit;
  const written: Files = model && sent ? await model.ask("write", sent, FilesSchema, options) : {};
  const paths = tablePaths(verified.tables.map((t) => t.name));
  // FilesSchema takes README and ENTITIES alone, so nothing the model sent is at a table's path.
  const rendered = Object.fromEntries(verified.tables.map((t, i) => [paths[i]!, tableFile(verified, t)]));
  return { files: { ...written, ...rendered }, reduced };
}

/**
 * A path for each relation, in the order given and no two the same, also where the filesystem ignores case or how an
 * accent is encoded: the second relation of one path gets ~2, the third ~3. The names that are a file name as they are
 * choose first, so a_b keeps a_b.md whatever else would be written there, and no other table's file is found under it.
 */
function tablePaths(names: string[]): string[] {
  const plain = names.map(tableFileName);
  const paths: string[] = [];
  const taken = new Set<string>();
  const asIs = (i: number) => plain[i] === `${OUTPUT_DIR}/tables/${names[i]}.md`;
  const order = [...names.keys()];
  for (const i of [...order.filter(asIs), ...order.filter((i) => !asIs(i))]) {
    const key = (path: string) => path.normalize("NFC").toLowerCase();
    let path = plain[i]!;
    for (let n = 2; taken.has(key(path)); n++) path = plain[i]!.replace(/\.md$/, `~${n}.md`);
    taken.add(key(path));
    paths[i] = path;
  }
  return paths;
}

/**
 * What prompt B is sent: Verified, held to the model's input ceiling as fitToContext holds prompt A's input. Over it,
 * every verdict's query is left out, which --json and the snapshot keep and no per-table file shows; if that is still
 * over it, nothing is sent. The note says which.
 */
export function fitForWriter(verified: Verified, cfg: { modelMaxInputTokens: number; charsPerToken: number }): { verified?: Verified; reduced?: string } {
  const tokens = (v: Verified) => Math.ceil(JSON.stringify(v).length / cfg.charsPerToken);
  if (tokens(verified) <= cfg.modelMaxInputTokens) return { verified };
  const verdicts = Object.fromEntries(Object.entries(verified.verdicts).map(([id, v]) => [id, { ...v, measurement: { ...v.measurement, query: "" } }]));
  const shorter = { ...verified, verdicts };
  if (tokens(shorter) <= cfg.modelMaxInputTokens) return { verified: shorter, reduced: "the verdicts' queries dropped to fit the model's input limit" };
  return { reduced: "README.md and ENTITIES.md not written: over the model's input limit even without the verdicts' queries" };
}

/**
 * A relation's file, unless another relation has it (tablePaths): one flat file, so a name with a path separator in it
 * still lands under tables/, and confine, which refuses only a path that leaves context/, never refuses it.
 */
export function tableFileName(name: string): string {
  return confine(`${OUTPUT_DIR}/tables/${name.replace(/[\\/]/g, "_")}.md`)!;
}

/** The relation a file that tableFile rendered is about: its title, since two names can come to one file name. */
export function tableNameIn(markdown: string): string {
  return markdown.slice("# ".length, markdown.indexOf("\n\n"));
}

/**
 * context/tables/<table>.md from Verified rather than from the model: the purpose and grain the model
 * gave in contextualize, and the key, size, comment, joins, problems and values the database gave in
 * extract and verify. A rejected suspicion is left out, and nothing unconfirmed passes as a fact.
 */
export function tableFile(v: Verified, t: TableFacts): string {
  const values = Object.entries(t.categorical).map(([column, list]) => `- ${column}: ${list.map((x) => JSON.stringify(x)).join(", ")}`);
  const facts = `${t.kind}${t.partitions ? `, ${t.partitions.count} partitions` : ""}, ${sizeOf(t)}, primary key: ${t.primaryKey?.join(", ") ?? "none"}`;
  const section = (title: string, lines: string[]) => (lines.length ? ["", `## ${title}`, "", ...lines] : []);
  return [
    `# ${t.name}`,
    "",
    ...meaningLines(v.claims.tables.find((m) => m.name === t.name)),
    facts,
    ...(t.comment ? [`comment: ${JSON.stringify(inline(t.comment))}`] : []),
    ...section("Joins", joinLines(v, t.name)),
    ...section("Known problems", problemLines(v, t.name)),
    ...section("Values", values),
  ].join("\n") + "\n";
}

/**
 * The purpose, grain and notes the model gave the relation, when it described it, with a blank line after. The purpose
 * is marked whatever basis the model gives it: what the database itself says of the relation is its comment.
 */
function meaningLines(meaning: Claims["tables"][number] | undefined): string[] {
  if (!meaning) return [];
  return [`${inline(meaning.purpose)} (inferred)`, `Grain: ${inline(meaning.grain)}`, ...meaning.notes.map((note) => `- ${inline(note)}`), ""];
}

const SIZE_NEVER_REFRESHED = "never refreshed (reading it raises an error)";
const SIZE_FILTERED = "size unknown (row level security hides rows from the role that measured)";
const SIZE_UNKNOWN = "size unknown";
const SIZE_NO_ROWS = "no rows";

/**
 * The size as the facts line gives it, with why the relation could not be read, if it could not. A 0 is a count only
 * where every row was there to count: nothing counted the rows of a materialized view never refreshed, since reading it
 * raises an error, and a sample of a relation that row level security filters holds the rows this role may see.
 */
function sizeOf(t: TableFacts): string {
  if (t.populated === false) return SIZE_NEVER_REFRESHED;
  if (t.rowSecurity) return SIZE_FILTERED;
  const unread = t.unmeasured === undefined ? "" : `, could not be read (${inline(t.unmeasured)})`;
  if (t.rowEstimate < 0) return SIZE_UNKNOWN + unread;
  if (t.rowEstimate === 0) return SIZE_NO_ROWS + unread;
  return `~${plural(Math.round(t.rowEstimate), "row")}${t.estimateSource === "pilot" ? " (estimated from a sample)" : ""}${unread}`;
}

/** One line per join the relation takes part in, from either side, with its verdict. */
function joinLines(v: Verified, name: string): string[] {
  return v.claims.relationships
    .filter((r) => r.from.table === name || r.to.table === name)
    .flatMap((r) => {
      const verdict = v.verdicts[relationshipId(r)];
      return verdict ? [`- ${joinLine(r, verdict)}`] : [];
    });
}

/** One line per suspicion that names the relation: a confirmed one with its numbers in bold, any other as the analysis's words; a rejected one is left out. */
function problemLines(v: Verified, name: string): string[] {
  return v.claims.suspicions
    .filter((s) => s.tables.includes(name))
    .flatMap((s) => {
      const verdict = v.verdicts[suspicionId(s)];
      if (!verdict || verdict.status === "rejected") return [];
      const subject = [...s.tables.filter((other) => other !== name), ...(s.column ? [s.column] : [])].join(", ");
      const head = `${s.kind}${subject ? ` ${subject}` : ""}`;
      if (verdict.status !== "confirmed") return [`- ${head} (inferred${verdict.skipped ? `, not measured: ${verdict.skipped}` : ""}): ${inline(s.detail)}`];
      // A verdict confirms the numbers, and not the detail's words. Of a suspicion that names more than one table, it
      // names the table they were measured over.
      const numbers = Object.entries(verdict.measurement.numbers).map(([k, x]) => `${k} ${x}`).join(", ");
      return [`- **${head}**: ${numbers}${measuredOver(s, verdict.measurement)}.${confirmedHint(s, verdict.measurement.numbers)} ${inline(s.detail)} (inferred)`];
    });
}

/**
 * Which table a suspicion's numbers are over, when its verdict names one: with a measurement the other way too, which
 * numbers are the other table's.
 */
function measuredOver(s: Suspicion, m: Verdict["measurement"]): string {
  if (!m.over) return "";
  const other = s.tables.find((name) => name !== m.over);
  const bothWays = m.numbers.overlapReverse !== undefined && other !== undefined;
  return bothWays ? ` (total, matched and overlap over ${m.over}; the Reverse ones over ${other})` : ` (measured over ${m.over})`;
}

/** What a reader needs beside a confirmed suspicion's numbers, where the numbers alone would be read as more than they show. */
function confirmedHint(s: Suspicion, n: Record<string, number>): string {
  const compare = s.kind === "inconsistent_values" && s.column ? ` Compare with lower(btrim(${s.column})).` : "";
  // Confirmed by age alone, with rows in it or a count nothing took: a reference table is unchanged too, and not unused.
  const byAge = s.kind === "dead_table" && n.ageDays !== undefined && n.count !== 0;
  const unchanged = byAge ? ` No row is newer than ${n.ageDays} days: the table is unchanged, as a reference table is too; nothing here shows it unused.` : "";
  return compare + unchanged;
}

/** One join and its verdict in a sentence: a table's file shows it as a line, and measure_join answers with it. */
export function joinLine(r: Relationship, verdict: Verdict): string {
  const n = verdict.measurement.numbers;
  // A key over more than one column is written with its columns in parentheses, on both sides and wherever the line
  // names them, so a reader never takes a tuple for a single column. A branch's condition is a SQL literal, which an
  // agent can paste into a WHERE.
  const fromColumns = columnsOf(r.from);
  const side = (ref: Relationship["from"]) => `${ref.table}.${spellColumns(columnsOf(ref), ", ")}`;
  const edge = `${side(r.from)} -> ${side(r.to)}${r.when ? ` when ${r.when.column} = ${sqlString(r.when.equals)}` : ""}`;
  if (n.hit === undefined) {
    const status = verdict.skipped ? `not measured: ${verdict.skipped}` : verdict.status;
    return `${edge} (${r.basis === "stated" ? status : `inferred, ${status}`})`;
  }
  const inferred = r.basis === "stated" ? "" : " (inferred)";
  // A row with a null in any column of the key is not an orphan, so the sentence says which columns were needed whole.
  const missing = fromColumns.length === 1 ? `no ${fromColumns[0]}` : `no complete ${spellColumns(fromColumns, ", ")}`;
  const nulls = n.nulls ? ` ${n.nulls} sampled rows (${percent(n.nulls / (n.total! + n.nulls))}) have ${missing}; an inner join drops them too.` : "";
  const orphans = `${plural(n.orphans!, "orphan")}${orphanShape(n, side(r.to))}`;
  const counted = `${percent(n.hit)} match (${n.hits} of ${n.total} sampled), ${orphans}${inferred}.`;
  // The names suggested it and the rows refute it, but not why: a key that holds 0 for none reads like a wrong one.
  if (verdict.status === "rejected") {
    return `${edge}: rejected, ${counted} Too few rows match for the join to hold: either it is the wrong key, or the column often holds a value that stands for none, such as 0. An inner join drops the orphans.${nulls}`;
  }
  const period = overlapHint(r, n);
  const dropped = period ? "drops the orphans whose range overlaps none and keeps one covered in part" : "drops the orphans";
  const drops = `An inner join ${dropped}: use LEFT JOIN, or filter them on purpose.`;
  if (verdict.status === "broken") return `**BROKEN** ${edge}: ${counted} ${drops}${period}${nulls}${fanOut(n)}`;
  const match = `${percent(n.hit)} of ${n.total} sampled rows match`;
  const lost = n.orphans ? ` ${orphans}. ${drops}` : "";
  // A join confirmed on inference whose values other keys would hold too is not stated as a fact: the line leads with
  // the weak evidence, and the summary counts it apart.
  if (n.alsoFits) {
    return `${edge}: confirmed on weak evidence, ${match}, but the same values would also match ${plural(n.alsoFits, "other key")}, so the match alone does not prove this join (inferred).${lost}${nulls}${fanOut(n)}`;
  }
  return `${edge}: confirmed, ${match}${inferred}.${lost}${period}${nulls}${fanOut(n)}`;
}

/**
 * How to join on a declared key with a PERIOD, whose place among the columns verify gives: a row is matched by the rows
 * that cover its range together, so an equality of the two ranges, how any other key reads, would find next to nothing.
 * A table joined to itself gets a name for each side: with its own on both, the condition would ask whether a row
 * overlaps itself, which every row does.
 */
function overlapHint(r: Relationship, n: Record<string, number>): string {
  const [from, to] = [columnsOf(r.from)[(n.period ?? 0) - 1], columnsOf(r.to)[(n.period ?? 0) - 1]];
  if (from === undefined || to === undefined) return "";
  const itself = r.from.table === r.to.table;
  const [left, right] = itself ? ["referencing", "referenced"] : [r.from.table, r.to.table];
  const named = itself ? ` ${r.to.table} to itself, as \`${left}\` and \`${right}\`,` : "";
  return (
    ` A PERIOD key: rows of ${r.to.table} together cover the whole ${from} of a row that matches, so join${named} on the other columns` +
    ` and \`${left}.${from} && ${right}.${to}\`, not \`=\`.`
  );
}

/**
 * How far a join multiplies its rows, when verify measured it: a target whose key is not unique matches every row and
 * still fans it out, so a sum taken through the join double-counts with no orphan to show for it. Said only when it
 * does multiply; a key that holds one row per value is the ordinary case and needs no sentence.
 */
function fanOut(n: Record<string, number>): string {
  if (!n.maxRowsPerKey || n.maxRowsPerKey <= 1) return "";
  const times = n.fanOut === undefined ? "" : ` ${n.fanOut}x`;
  return (
    ` **Fans out${times}**: one key holds up to ${n.maxRowsPerKey} rows there, so an inner join returns more rows than it reads` +
    " and any sum, count or average taken through it double-counts. Aggregate the other side first, or join on a distinct set of keys."
  );
}

/** Where a join's orphans fall against the key it points at, when verify counted them: the place, never a cause. */
function orphanShape(n: Record<string, number>, key: string): string {
  if (n.orphansAbove === undefined || n.orphansBelow === undefined) return "";
  const places: [number, string][] = [
    [n.orphansAbove, `above the highest ${key}`],
    [n.orphansBelow, `below the lowest ${key}`],
    [n.orphans! - n.orphansAbove - n.orphansBelow, `inside the ${key} range`],
  ];
  const found = places.filter(([count]) => count > 0).map(([count, place]) => `${count === n.orphans ? "all" : count} ${place}`);
  return `, ${new Intl.ListFormat("en").format(found)}`;
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** Text on one line: a line break in a comment, a model's words or a message would start a list or a heading of its own. */
function inline(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Control characters and the set Windows refuses in file names, built without escape sequences. */
const UNSAFE_CHARACTERS = new RegExp("[<>:" + String.fromCharCode(34) + "|?*" + String.fromCharCode(0) + "-" + String.fromCharCode(31) + "]", "g");

/** Names Windows refuses as files, with or without an extension. */
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * "context/tables/orders.md" style path inside OUTPUT_DIR, or undefined if it escapes.
 * Characters no filesystem should be handed (control characters and Windows' reserved set)
 * become underscores, trailing dots and spaces go, and reserved device names get a prefix.
 */
export function confine(path: string): string | undefined {
  const raw = path.replace(/\\/g, "/").split("/").filter((p) => p !== "" && p !== ".");
  if (raw.some((p) => p === "..")) return undefined;
  const parts = raw
    .map((p) => p.replace(UNSAFE_CHARACTERS, "_").replace(/[. ]+$/, ""))
    .filter((p) => p !== "")
    .map((p) => (RESERVED_NAMES.test(p) ? `_${p}` : p));
  if (parts[0] !== OUTPUT_DIR) parts.unshift(OUTPUT_DIR);
  return parts.length > 1 ? parts.join("/") : undefined;
}

export type Persisted = { written: string[]; failed: { path: string; error: string }[] };

/** Clears what a previous run wrote under cwd/context and this one does not write again, then writes every file, collecting failures. */
export function persist(cwd: string, files: Files): Persisted {
  const out: Persisted = { written: [], failed: [] };
  // A file written again is replaced by the write, which reports it if it cannot be. Any other, held open on Windows or
  // in a directory this user cannot write, stays, and is named as found on disk.
  const rewritten = new Set(Object.keys(files).map((path) => join(cwd, path)));
  for (const stale of previousOutputs(join(cwd, OUTPUT_DIR)).filter((path) => !rewritten.has(path))) {
    try {
      rmSync(stale, { force: true });
    } catch (e) {
      out.failed.push({ path: relative(cwd, stale), error: e instanceof Error ? e.message : String(e) });
    }
  }
  for (const [path, markdown] of Object.entries(files)) {
    const full = join(cwd, path);
    try {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, markdown);
      out.written.push(path);
    } catch (e) {
      out.failed.push({ path, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/** Only the files this tool writes: the two top-level files, the snapshot, per-table files, and raw-reply dumps. */
function previousOutputs(dir: string): string[] {
  if (!isDirectory(dir)) return [];
  const top = readdirSync(dir).filter((f) => f === "README.md" || f === "ENTITIES.md" || f === SNAPSHOT_FILE || /^\.raw-.*\.json$/.test(f)).map((f) => join(dir, f));
  const tables = join(dir, "tables");
  const perTable = isDirectory(tables) ? readdirSync(tables).filter((f) => f.endsWith(".md")).map((f) => join(tables, f)) : [];
  return [...top, ...perTable];
}

function isDirectory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

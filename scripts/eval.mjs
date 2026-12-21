// Scores runs of dbtruth against an answer key (BUILD_PLAN.md, T9.1): what a run should have found, what it stated as
// fact, and whether that was true. It reads what the run measured, the verdicts in context/snapshot.json, never the
// prose written about them.
//
//   npm run eval -- --key eval/fixture.json [--url URL] [--json] SNAPSHOT...
//
// A key (eval/*.json) names its database and the schema fingerprints it was proven on, and lists:
//   problems   findings the database has (a broken relationship, a confirmed suspicion), each with its status
//   facts      other true claims, each with the status it measures (every declared foreign key among them)
//   traps      claims that are false although the data would support them: stating one is an error
//   neutral    claims the key does not judge, each with why
//   premises   what must hold for the key to apply at all
// Every problem, fact, trap and premise has a `proof`: one query, written without dbtruth's code, that returns one row
// of one boolean column named holds. A key marked `complete` lists every problem its database has: under it, any other
// finding is false.
//
// Before scoring, every proof runs on the database (--url, else DATABASE_URL), each in a read-only transaction of its
// own and through the extended protocol, which refuses a second statement; one that does not hold stops the scoring.
// A snapshot of another database, of a schema the key does not list, or taken on another major version of Postgres than
// the server at the URL is refused. Exit 0 when scored, 1 when not.
// There is no threshold: a gate needs a baseline, and the baseline needs runs with a model.

import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import pg from "pg";
import { z } from "zod";

const STATUSES = ["confirmed", "broken", "rejected", "unverifiable", "empty"];
const STATED = new Set(["confirmed", "broken"]);
const BOOLEAN_TYPE = 16; // pg_type oid of boolean
// A proof is one query over a test database; one that runs this long is wrong, not slow.
const PROOF_TIMEOUT_MS = 30_000;

const Claim = z.string().regex(/^(relationship|suspicion):./, "a claim id starts with relationship: or suspicion:");
const Proven = z.object({ why: z.string().min(1), proof: z.string().min(1) });
const Judged = Proven.extend({ claim: Claim, status: z.enum(STATUSES) });

const KeySchema = z.object({
  key: z.literal(1),
  database: z.string().min(1),
  source: z.string().min(1),
  pin: z
    .object({
      repository: z.string().url(),
      commit: z.string().regex(/^[0-9a-f]{40}$/),
      files: z.array(z.object({ name: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/) })).min(1),
    })
    .optional(),
  fingerprints: z.array(z.object({ fingerprint: z.string().min(1), takenOn: z.string().min(1) })).min(1),
  complete: z.boolean(),
  premises: z.array(Proven),
  problems: z.array(Judged),
  facts: z.array(Judged),
  traps: z.array(Proven.extend({ claim: Claim })),
  neutral: z.array(z.object({ claim: Claim, why: z.string().min(1) })),
});

const SnapshotSchema = z.object({
  toolVersion: z.string(),
  database: z.string(),
  serverVersionNum: z.number().int(),
  schema: z.object({ fingerprint: z.string() }),
  verdicts: z.record(z.string(), z.object({ status: z.enum(STATUSES), measurement: z.object({ numbers: z.record(z.string(), z.number()) }) })),
});

/** A claim id as the key matches it: the two tables of a duplicate pair in either order. */
export function normalize(id) {
  const pair = /^suspicion:duplicate_entity:(.+)$/.exec(id);
  return pair ? `suspicion:duplicate_entity:${pair[1].split("+").sort().join("+")}` : id;
}

/** What the tool counts as a finding (exitCode in src/verdict.ts): a broken relationship or a confirmed suspicion. */
function isFinding(id, status) {
  return (id.startsWith("relationship:") && status === "broken") || (id.startsWith("suspicion:") && status === "confirmed");
}

function issues(error) {
  return error.issues.map((i) => `${i.path.join(".") || "(top)"}: ${i.message}`).join("; ");
}

/** A key, validated: every problem a finding, and no claim twice. Throws with what is wrong. */
export function parseKey(value) {
  const parsed = KeySchema.safeParse(value);
  if (!parsed.success) throw new Error(`not an answer key: ${issues(parsed.error)}`);
  const key = parsed.data;
  for (const p of key.problems) {
    if (!isFinding(p.claim, p.status)) throw new Error(`not an answer key: the problem ${p.claim} with status ${p.status} is not a finding`);
  }
  const seen = new Set();
  for (const e of [...key.problems, ...key.facts, ...key.traps, ...key.neutral]) {
    const id = normalize(e.claim);
    if (seen.has(id)) throw new Error(`not an answer key: ${e.claim} is listed twice`);
    seen.add(id);
  }
  return key;
}

/** @param {string} path */
export function readKey(path) {
  return parseKey(JSON.parse(readFileSync(path, "utf8")));
}

/** A snapshot, as far as scoring reads it. Throws with what is wrong. */
export function parseSnapshot(value) {
  const parsed = SnapshotSchema.safeParse(value);
  if (!parsed.success) throw new Error(`not a dbtruth snapshot: ${issues(parsed.error)}`);
  return parsed.data;
}

/** Why a snapshot cannot be scored with this key, the proofs running on a server of this major version, or undefined. */
export function refusal(key, snapshot, serverMajor) {
  if (snapshot.database !== key.database) return `the snapshot is of the database "${snapshot.database}", the key of "${key.database}"`;
  const fingerprint = snapshot.schema.fingerprint;
  if (!key.fingerprints.some((f) => f.fingerprint === fingerprint)) {
    return `the snapshot's schema ${fingerprint} is not one the key was proven on: ${key.fingerprints.map((f) => `${f.fingerprint} (${f.takenOn})`).join(", ")}`;
  }
  const taken = Math.floor(snapshot.serverVersionNum / 10000);
  if (taken !== serverMajor) {
    return `the snapshot was taken on Postgres ${taken}, the database at the URL is on Postgres ${serverMajor}: score a run with the server it was taken on`;
  }
  return undefined;
}

/** The major version of the server at url. */
export async function serverMajor(url) {
  const client = new pg.Client({ connectionString: url, application_name: "dbtruth-eval" });
  await client.connect();
  try {
    return Math.floor(Number((await client.query("SELECT current_setting('server_version_num') AS v")).rows[0].v) / 10000);
  } finally {
    await client.end();
  }
}

/** Every proof of the key, run on the database at url: those that do not hold, each with why. Empty when all hold. */
export async function prove(key, url) {
  const client = new pg.Client({ connectionString: url, application_name: "dbtruth-eval" });
  await client.connect();
  const failed = [];
  try {
    const entries = [
      ...key.premises.map((e, i) => ({ label: { premise: i + 1 }, proof: e.proof })),
      ...[...key.problems, ...key.facts, ...key.traps].map((e) => ({ label: { claim: e.claim }, proof: e.proof })),
    ];
    for (const e of entries) {
      const reason = await holds(client, e.proof);
      if (reason !== undefined) failed.push({ ...e.label, reason });
    }
  } finally {
    await client.end();
  }
  return failed;
}

/** Undefined when the proof returns one row of one boolean named holds, and it is true; else what it returned. */
async function holds(client, sql) {
  await client.query("BEGIN TRANSACTION READ ONLY");
  try {
    await client.query(`SET LOCAL statement_timeout = ${PROOF_TIMEOUT_MS}`);
    let result;
    try {
      result = await client.query({ text: sql, queryMode: "extended" });
    } catch (e) {
      return `failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    const shape = "not one boolean named holds";
    if (result.fields.length !== 1) return `returned ${result.fields.length} columns, ${shape}`;
    const [field] = result.fields;
    if (field.name !== "holds") return `returned a column named ${field.name}, ${shape}`;
    if (field.dataTypeID !== BOOLEAN_TYPE) {
      const type = await client.query({ text: "SELECT typname FROM pg_type WHERE oid = $1", values: [field.dataTypeID] });
      return `returned a ${type.rows[0]?.typname ?? `type ${field.dataTypeID}`}, ${shape}`;
    }
    if (result.rows.length !== 1) return `returned ${result.rows.length} rows, not one`;
    const value = result.rows[0].holds;
    return value === true ? undefined : `returned ${value}`;
  } finally {
    await client.query("ROLLBACK");
  }
}

/** One run against the key: what it found of the problems and the facts, and each claim it stated as fact, judged. */
export function scoreRun(key, snapshot) {
  const measured = new Map();
  for (const [id, v] of Object.entries(snapshot.verdicts)) {
    const n = normalize(id);
    measured.set(n, [...(measured.get(n) ?? []), { id, status: v.status, numbers: v.measurement.numbers }]);
  }

  const recall = (entries) => {
    const found = [];
    const missed = [];
    for (const e of entries) {
      const runs = measured.get(normalize(e.claim)) ?? [];
      if (runs.some((v) => v.status === e.status)) found.push(e.claim);
      else missed.push({ claim: e.claim, reason: runs.length > 0 ? `measured ${[...new Set(runs.map((v) => v.status))].join(" and ")}` : "not claimed" });
    }
    return { found, missed };
  };

  const truth = new Map([...key.problems, ...key.facts].map((e) => [normalize(e.claim), e]));
  const traps = new Set(key.traps.map((e) => normalize(e.claim)));
  const neutral = new Set(key.neutral.map((e) => normalize(e.claim)));
  const stated = { correct: [], false: [], unjudged: [] };
  for (const id of Object.keys(snapshot.verdicts).sort()) {
    const v = snapshot.verdicts[id];
    if (!STATED.has(v.status)) continue;
    const n = normalize(id);
    const weak = (v.measurement.numbers.alsoFits ?? 0) > 0;
    const listed = truth.get(n);
    if (listed) {
      if (listed.status === v.status) stated.correct.push(id);
      else stated.false.push({ claim: id, reason: `measured ${v.status}, the key says ${listed.status}`, weak });
    } else if (traps.has(n)) stated.false.push({ claim: id, reason: "a trap", weak });
    else if (neutral.has(n)) stated.unjudged.push({ claim: id, reason: "neutral" });
    else if (key.complete && isFinding(id, v.status)) stated.false.push({ claim: id, reason: "a finding this database does not have", weak });
    else stated.unjudged.push({ claim: id, reason: "not in the key" });
  }

  const problems = recall(key.problems);
  const facts = recall(key.facts);
  const rate = (part, whole) => (whole === 0 ? null : part / whole);
  return {
    problems,
    facts,
    stated,
    rates: {
      problems: rate(problems.found.length, key.problems.length),
      facts: rate(facts.found.length, key.facts.length),
      precision: rate(stated.correct.length, stated.correct.length + stated.false.length),
    },
  };
}

/** The mean and the lowest of each rate over runs; a run where a rate does not exist does not count toward it. */
export function overRuns(scores) {
  const of = (name) => {
    const values = scores.map((s) => s.rates[name]).filter((r) => r !== null);
    return values.length === 0 ? null : { mean: values.reduce((a, b) => a + b, 0) / values.length, lowest: Math.min(...values) };
  };
  return { runs: scores.length, problems: of("problems"), facts: of("facts"), precision: of("precision") };
}

const percent = (r) => (r === null ? "n/a" : `${(r * 100).toFixed(1)}%`);

function report(keyPath, key, proofs, runs, over) {
  const lines = [`key ${keyPath}: database ${key.database}, ${key.complete ? "every problem listed" : "not every problem listed"}, ${proofs} proofs hold`];
  runs.forEach(({ path, snapshot, score }, i) => {
    lines.push(`run ${i + 1}, ${path}: dbtruth ${snapshot.toolVersion} on Postgres ${Math.floor(snapshot.serverVersionNum / 10000)}`);
    for (const [name, part, total] of [["problems", score.problems, key.problems.length], ["facts", score.facts, key.facts.length]]) {
      lines.push(`  ${name} found: ${part.found.length} of ${total} (${percent(score.rates[name])})`);
      for (const m of part.missed) lines.push(`    missed ${m.claim}: ${m.reason}`);
    }
    const s = score.stated;
    lines.push(`  stated as fact: ${s.correct.length + s.false.length + s.unjudged.length}, precision ${percent(score.rates.precision)}: ${s.correct.length} correct, ${s.false.length} false, ${s.unjudged.length} unjudged`);
    for (const f of s.false) lines.push(`    false ${f.claim}: ${f.reason}${f.weak ? ", on weak evidence" : ""}`);
    for (const u of s.unjudged) lines.push(`    unjudged ${u.claim}: ${u.reason}`);
  });
  const rate = (name, label) => (over[name] === null ? `${label} n/a` : `${label} mean ${percent(over[name].mean)}, lowest ${percent(over[name].lowest)}`);
  lines.push(`over ${over.runs} run${over.runs === 1 ? "" : "s"}: ${rate("problems", "problems found")}; ${rate("facts", "facts found")}; ${rate("precision", "precision")}`);
  return lines;
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { key: { type: "string" }, url: { type: "string" }, json: { type: "boolean", default: false } },
    allowPositionals: true,
  });
  const fail = (message) => {
    console.error(`eval: ${message}`);
    return 1;
  };
  if (!values.key || positionals.length === 0) return fail("give --key and at least one snapshot: npm run eval -- --key eval/fixture.json context/snapshot.json");
  const key = readKey(values.key);
  const url = values.url || process.env.DATABASE_URL;
  if (!url) return fail("no database URL: give --url or set DATABASE_URL");
  const named = decodeURIComponent(new URL(url).pathname.slice(1));
  if (named !== key.database) return fail(`the URL names the database "${named}", the key is for "${key.database}"`);

  const major = await serverMajor(url);
  const runs = [];
  for (const path of positionals) {
    const snapshot = parseSnapshot(JSON.parse(readFileSync(path, "utf8")));
    const refused = refusal(key, snapshot, major);
    if (refused) return fail(`${path}: ${refused}`);
    runs.push({ path, snapshot, score: scoreRun(key, snapshot) });
  }
  const failed = await prove(key, url);
  if (failed.length > 0) {
    for (const f of failed) console.error(`eval: the proof of ${f.claim ?? `premise ${f.premise}`} does not hold: ${f.reason}`);
    return fail("the database no longer matches the key: fix the key or reload the database");
  }
  const proofs = key.premises.length + key.problems.length + key.facts.length + key.traps.length;
  const over = overRuns(runs.map((r) => r.score));
  if (values.json) {
    const out = runs.map(({ path, snapshot, score }) => ({ snapshot: path, toolVersion: snapshot.toolVersion, postgres: Math.floor(snapshot.serverVersionNum / 10000), ...score }));
    console.log(JSON.stringify({ key: values.key, database: key.database, complete: key.complete, proofs, runs: out, overRuns: over }, null, 2));
  } else {
    for (const line of report(values.key, key, proofs, runs, over)) console.log(line);
  }
  return 0;
}

const invokedAs = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedAs === realpathSync(fileURLToPath(import.meta.url))) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(`eval: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    },
  );
}

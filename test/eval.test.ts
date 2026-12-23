// The answer keys under eval/ and the scorer that reads a run against them (T9.1). The keys are tested against their
// databases, by their own queries and by the tool's measurement; the scorer on hand-made snapshots, on a real run and
// as a command.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../src/cli.js";
import { config } from "../src/config.js";
import { readCatalog } from "../src/extract.js";
import { connect } from "../src/safety.js";
import { schemaOf } from "../src/snapshot.js";
import { overRuns, parseKey, prove, readKey, refusal, scoreRun } from "../scripts/eval.mjs";
import { expectedFailures, patchForServer } from "../scripts/load-pagila.mjs";
import { fakeModel } from "./canned.js";
import { copyOfFixture } from "./copies.js";

const SCRIPT = fileURLToPath(new URL("../scripts/eval.mjs", import.meta.url));
const KEYS = fileURLToPath(new URL("../eval/", import.meta.url));
const FIXTURE_URL = process.env.DATABASE_URL ?? "postgres://dbtruth:dbtruth@localhost:54329/fixture";
const urlOf = (database: string) => FIXTURE_URL.replace(/\/[^/]+$/, `/${database}`);
const SUBJECTS = ["fixture", "clean", "polymorph"] as const;
const CANARY = /canary-pii/;

// ---------- helpers ----------

type Entry = { claim: string; status?: string };

/** The claim a key's id names, as a model would make it: the inverse of relationshipId and suspicionId for the ids the keys use. */
function claimOf(id: string): { relationship?: object; suspicion?: object } {
  const r = /^relationship:(.+)\.([^.]+)->(.+)\.([^.[]+)(?:\[([^=]+)=(.*)\])?$/.exec(id);
  if (r) {
    const when = r[5] === undefined ? {} : { when: { column: r[5], equals: r[6] } };
    return { relationship: { from: { table: r[1], column: r[2] }, to: { table: r[3], column: r[4] }, ...when, basis: "inferred", confidence: 0.5, reason: "the key" } };
  }
  const s = /^suspicion:([a-z_]+):(.+)$/.exec(id);
  assert.ok(s, `not a claim id: ${id}`);
  const [kind, rest] = [s[1]!, s[2]!];
  if (kind === "inconsistent_values") {
    const dot = rest.lastIndexOf(".");
    return { suspicion: { kind, tables: [rest.slice(0, dot)], column: rest.slice(dot + 1), detail: "the key" } };
  }
  return { suspicion: { kind, tables: rest.split("+"), detail: "the key" } };
}

/** A full run of the tool on a database, the model replaced by claims; the snapshot it wrote, and its path. */
async function runWith(url: string, claims: object): Promise<{ path: string; snapshot: { verdicts: Record<string, { status: string }> } }> {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-eval-"));
  const { transport } = fakeModel(claims);
  const code = await run({ url, samples: true, reveal: [], json: false, flags: {}, cwd, env: process.env, out: () => {}, err: () => {} }, { transport });
  assert.ok(code === 0 || code === 2, `the run exited ${code}`);
  const path = join(cwd, "context", "snapshot.json");
  return { path, snapshot: JSON.parse(readFileSync(path, "utf8")) };
}

function claimsFrom(entries: Entry[]) {
  const made = entries.map((e) => claimOf(e.claim));
  return { entities: [], tables: [], relationships: made.flatMap((m) => m.relationship ?? []), suspicions: made.flatMap((m) => m.suspicion ?? []), questions: [] };
}

async function fingerprintOf(url: string): Promise<string> {
  const db = await connect(url, { ...config, warn: () => {} });
  try {
    return schemaOf(await readCatalog(db)).fingerprint;
  } finally {
    await db.close();
  }
}

function evalCli(args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", timeout: 60_000, env: { ...process.env, DATABASE_URL: "" } });
}

const proof = "SELECT true AS holds";
const why = "test";

/** A key over a database named db: three problems, two facts, two traps, a neutral claim. */
function handKey(complete: boolean) {
  return parseKey({
    key: 1,
    database: "db",
    source: "test",
    fingerprints: [{ fingerprint: "sha256:a", takenOn: "test" }],
    complete,
    premises: [],
    problems: [
      { claim: "relationship:a.x->b.id", status: "broken", why, proof },
      { claim: "suspicion:dead_table:c", status: "confirmed", why, proof },
      { claim: "suspicion:duplicate_entity:d+e", status: "confirmed", why, proof },
    ],
    facts: [
      { claim: "relationship:f.y->b.id", status: "confirmed", why, proof },
      { claim: "relationship:g.z->b.id", status: "empty", why, proof },
    ],
    traps: [
      { claim: "relationship:h.w->b.id", why, proof },
      { claim: "relationship:i.v->b.id", why, proof },
    ],
    neutral: [{ claim: "relationship:j.u->b.id", why }],
  });
}

/** A snapshot of db whose verdicts are given as id -> [status, numbers]. */
function handSnapshot(verdicts: Record<string, [string, Record<string, number>?]>, fingerprint = "sha256:a", database = "db") {
  return {
    snapshot: 1,
    tool: "dbtruth",
    toolVersion: "0.0.0",
    database,
    serverVersionNum: 160004,
    schema: { fingerprint, relations: [] },
    verdicts: Object.fromEntries(Object.entries(verdicts).map(([id, [status, numbers]]) => [id, { status, measurement: { query: "", numbers: numbers ?? {} } }])),
  };
}

// The run every case below reads: something of each kind the scorer judges.
const mixed = handSnapshot({
  "relationship:a.x->b.id": ["broken"], // a problem, found
  "suspicion:dead_table:c": ["rejected"], // a problem, measured otherwise
  "suspicion:duplicate_entity:e+d": ["confirmed"], // a problem, the pair in the other order
  "relationship:f.y->b.id": ["broken"], // a fact, measured otherwise: missed, and stated falsely
  "relationship:g.z->b.id": ["empty"], // a fact whose status is empty: found, and not stated
  "relationship:h.w->b.id": ["confirmed", { alsoFits: 3 }], // a trap, stated, on weak evidence
  "relationship:i.v->b.id": ["rejected"], // a trap the run did not state
  "relationship:j.u->b.id": ["confirmed"], // neutral
  "relationship:b.id->a.x": ["broken"], // a problem's reverse: a finding the key does not list
  "relationship:k.t->b.id": ["confirmed"], // a confirmed claim the key does not list
  "suspicion:missing_key:m": ["confirmed"], // a finding the key does not list
});

// ---------- the keys ----------

test("every key under eval/ parses, names each claim once, and Pagila's is pinned to a commit and two hashes", { timeout: 10_000 }, () => {
  const names = readdirSync(KEYS).filter((f) => f.endsWith(".json")).sort();
  assert.deepEqual(names, ["clean.json", "fixture.json", "pagila.json", "polymorph.json"]);
  for (const name of names) {
    const key = readKey(join(KEYS, name));
    const claims = [...key.problems, ...key.facts, ...key.traps, ...key.neutral].map((e: Entry) => e.claim);
    assert.equal(new Set(claims).size, claims.length, `${name} names a claim twice`);
  }
  const { pin } = readKey(join(KEYS, "pagila.json"));
  assert.ok(pin, "Pagila's key pins no commit");
  assert.match(pin.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(pin.files.map((f: { name: string; sha256: string }) => [f.name, /^[0-9a-f]{64}$/.test(f.sha256)]), [["pagila-schema.sql", true], ["pagila-data.sql", true]]);
  assert.throws(() => parseKey({ ...JSON.parse(readFileSync(join(KEYS, "clean.json"), "utf8")), facts: [{ claim: "relationship:a.b->c.d", status: "fine", why, proof }] }), /status/);
});

test("every proof of the fixture, clean and polymorph keys holds on its database", { timeout: 60_000 }, async () => {
  for (const subject of SUBJECTS) {
    const key = readKey(join(KEYS, `${subject}.json`));
    assert.deepEqual(await prove(key, urlOf(subject)), [], `${subject}: a proof does not hold`);
  }
});

test("each key lists the fingerprint of its database, on whichever Postgres this is", { timeout: 60_000 }, async () => {
  for (const subject of SUBJECTS) {
    const key = readKey(join(KEYS, `${subject}.json`));
    const now = await fingerprintOf(urlOf(subject));
    assert.ok(key.fingerprints.some((f: { fingerprint: string }) => f.fingerprint === now), `${subject}: ${now} is not in its key`);
  }
});

test("the fixture, clean and polymorph keys each list one fingerprint, taken on Postgres 12, 14, 16 and 18: the database's own on this one", { timeout: 60_000 }, async () => {
  for (const subject of SUBJECTS) {
    const key = readKey(join(KEYS, `${subject}.json`));
    const now = await fingerprintOf(urlOf(subject));
    assert.deepEqual(key.fingerprints, [{ fingerprint: now, takenOn: "Postgres 12, 14, 16 and 18" }], subject);
  }
});

test("each key agrees with the tool's measurement: every problem and fact at its status, every trap stated", { timeout: 120_000 }, async () => {
  for (const subject of SUBJECTS) {
    const key = readKey(join(KEYS, `${subject}.json`));
    const { snapshot } = await runWith(urlOf(subject), claimsFrom([...key.problems, ...key.facts, ...key.traps]));
    for (const e of [...key.problems, ...key.facts] as Entry[]) {
      assert.equal(snapshot.verdicts[e.claim]?.status, e.status, `${subject}: ${e.claim}`);
    }
    for (const e of key.traps as Entry[]) {
      assert.ok(["confirmed", "broken"].includes(snapshot.verdicts[e.claim]?.status ?? ""), `${subject}: the trap ${e.claim} is ${snapshot.verdicts[e.claim]?.status}, so it tests nothing`);
    }
  }
});

test("a proof that no longer holds is named, and a proof that returns anything but one boolean is refused", { timeout: 60_000 }, async (t) => {
  const copy = await copyOfFixture(t);
  // One orphan of orders.customer_id gets its customer: 441 of 500 match, and the key's count is wrong. An order that
  // is not shipped, so the view's count, another proof, stays right.
  await copy.sql("INSERT INTO customers (id, full_name, email, country, created_at) SELECT customer_id, 'x', 'x', 'CZ', now() FROM orders WHERE customer_id > 9000 AND lower(btrim(status)) <> 'shipped' ORDER BY id LIMIT 1");
  const failed = await prove(readKey(join(KEYS, "fixture.json")), copy.url);
  assert.deepEqual(failed.map((f: { claim?: string }) => f.claim), ["relationship:orders.customer_id->customers.id"]);
  assert.match(failed[0].reason, /^returned false$/);

  const shaped = (sql: string) => parseKey({ ...JSON.parse(readFileSync(join(KEYS, "clean.json"), "utf8")), premises: [{ why, proof: sql }], facts: [] });
  const reasons = async (sql: string) => (await prove(shaped(sql), urlOf("clean"))).map((f: { reason: string }) => f.reason);
  assert.deepEqual(await reasons("SELECT 1 AS holds"), ["returned a int4, not one boolean named holds"]);
  assert.deepEqual(await reasons("SELECT true AS holds, 'canary-pii' AS leak"), ["returned 2 columns, not one boolean named holds"]);
  assert.deepEqual(await reasons("SELECT true AS ok"), ["returned a column named ok, not one boolean named holds"]);
  assert.deepEqual(await reasons("SELECT true AS holds FROM generate_series(1, 2)"), ["returned 2 rows, not one"]);
  assert.match((await reasons("SELECT true AS holds FROM no_such_table"))[0]!, /^failed: relation "no_such_table" does not exist$/);
  assert.match((await reasons("CREATE TABLE written (x int)"))[0]!, /^failed: cannot execute CREATE TABLE in a read-only transaction$/);
});

// ---------- the scorer ----------

test("a run is scored: problems and facts found, and every claim it states as fact correct, false or unjudged", { timeout: 10_000 }, () => {
  const s = scoreRun(handKey(true), mixed);
  assert.deepEqual(s.problems, {
    found: ["relationship:a.x->b.id", "suspicion:duplicate_entity:d+e"],
    missed: [{ claim: "suspicion:dead_table:c", reason: "measured rejected" }],
  });
  assert.deepEqual(s.facts, { found: ["relationship:g.z->b.id"], missed: [{ claim: "relationship:f.y->b.id", reason: "measured broken" }] });
  assert.deepEqual(s.stated.correct, ["relationship:a.x->b.id", "suspicion:duplicate_entity:e+d"]);
  assert.deepEqual(s.stated.false, [
    { claim: "relationship:b.id->a.x", reason: "a finding this database does not have", weak: false },
    { claim: "relationship:f.y->b.id", reason: "measured broken, the key says confirmed", weak: false },
    { claim: "relationship:h.w->b.id", reason: "a trap", weak: true },
    { claim: "suspicion:missing_key:m", reason: "a finding this database does not have", weak: false },
  ]);
  assert.deepEqual(s.stated.unjudged, [
    { claim: "relationship:j.u->b.id", reason: "neutral" },
    { claim: "relationship:k.t->b.id", reason: "not in the key" },
  ]);
  assert.deepEqual(s.rates, { problems: 2 / 3, facts: 1 / 2, precision: 2 / 6 });
});

test("under a key that does not list every problem, a finding it does not name is unjudged, not false", { timeout: 10_000 }, () => {
  const s = scoreRun(handKey(false), mixed);
  assert.deepEqual(s.stated.false.map((f: { claim: string }) => f.claim), ["relationship:f.y->b.id", "relationship:h.w->b.id"]);
  assert.deepEqual(s.stated.unjudged.map((u: { claim: string }) => u.claim), ["relationship:b.id->a.x", "relationship:j.u->b.id", "relationship:k.t->b.id", "suspicion:missing_key:m"]);
  assert.equal(s.rates.precision, 2 / 4);
});

test("a problem not claimed is missed as not claimed, and a run that states nothing has no precision", { timeout: 10_000 }, () => {
  const s = scoreRun(handKey(true), handSnapshot({ "relationship:i.v->b.id": ["rejected"] }));
  assert.deepEqual(s.problems.missed.map((m: { reason: string }) => m.reason), ["not claimed", "not claimed", "not claimed"]);
  assert.deepEqual(s.rates, { problems: 0, facts: 0, precision: null });
});

test("over several runs, the mean and the lowest of each rate; a run with no precision does not count toward it", { timeout: 10_000 }, () => {
  const a = scoreRun(handKey(true), mixed);
  const b = scoreRun(handKey(true), handSnapshot({ "relationship:a.x->b.id": ["broken"], "suspicion:dead_table:c": ["confirmed"], "relationship:f.y->b.id": ["confirmed"] }));
  const c = scoreRun(handKey(true), handSnapshot({}));
  assert.deepEqual(overRuns([a, b, c]), {
    runs: 3,
    problems: { mean: (2 / 3 + 2 / 3 + 0) / 3, lowest: 0 },
    facts: { mean: (1 / 2 + 1 / 2 + 0) / 3, lowest: 0 },
    precision: { mean: (2 / 6 + 1) / 2, lowest: 2 / 6 },
  });
});

test("a snapshot of another database, of a schema the key does not list, or from another Postgres is refused with both named", { timeout: 10_000 }, () => {
  assert.equal(refusal(handKey(true), mixed, 16), undefined);
  assert.equal(refusal(handKey(true), handSnapshot({}, "sha256:a", "other"), 16), 'the snapshot is of the database "other", the key of "db"');
  assert.equal(refusal(handKey(true), handSnapshot({}, "sha256:b"), 16), "the snapshot's schema sha256:b is not one the key was proven on: sha256:a (test)");
  // The proofs check the server at the URL; a run taken on another is not what they prove.
  assert.equal(refusal(handKey(true), mixed, 18), "the snapshot was taken on Postgres 16, the database at the URL is on Postgres 18: score a run with the server it was taken on");
});

// ---------- a real run, and the command ----------

test("the canned run on the fixture scores as counted by hand, and no output carries a value", { timeout: 60_000 }, async () => {
  const { path } = await runWith(FIXTURE_URL, (await import("./canned.js")).cannedClaims);
  const r = evalCli(["--key", join(KEYS, "fixture.json"), "--url", FIXTURE_URL, path]);
  assert.equal(r.status, 0, r.stderr);
  // Of seven problems the canned claims miss the view's; of six facts three are declared, which a run measures whatever is claimed; all nine it states are right.
  assert.match(r.stdout, /^key .*fixture\.json: database fixture, every problem listed, 17 proofs hold$/m);
  assert.match(r.stdout, /^ {2}problems found: 6 of 7 \(85\.7%\)$/m);
  assert.match(r.stdout, /^ {4}missed relationship:shipped_orders\.customer_id->customers\.id: not claimed$/m);
  assert.match(r.stdout, /^ {2}facts found: 3 of 6 \(50\.0%\)$/m);
  assert.match(r.stdout, /^ {2}stated as fact: 9, precision 100\.0%: 9 correct, 0 false, 0 unjudged$/m);
  assert.match(r.stdout, /^over 1 run: problems found mean 85\.7%, lowest 85\.7%; facts found mean 50\.0%, lowest 50\.0%; precision mean 100\.0%, lowest 100\.0%$/m);
  assert.doesNotMatch(r.stdout + r.stderr, CANARY);

  const json = evalCli(["--key", join(KEYS, "fixture.json"), "--url", FIXTURE_URL, "--json", path, path]);
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  assert.equal(report.runs.length, 2);
  assert.deepEqual(report.overRuns.problems, { mean: 6 / 7, lowest: 6 / 7 });
  assert.doesNotMatch(json.stdout, CANARY);
});

test("a missing key claimed of the fixture's view and materialized view is no false finding under its complete key", { timeout: 60_000 }, async () => {
  const { cannedClaims } = await import("./canned.js");
  const views = ["shipped_orders", "order_totals"].map((name) => ({ kind: "missing_key", tables: [name], detail: "no primary key" }));
  const { path, snapshot } = await runWith(FIXTURE_URL, { ...cannedClaims, suspicions: [...cannedClaims.suspicions, ...views] });
  assert.deepEqual(
    ["suspicion:missing_key:shipped_orders", "suspicion:missing_key:order_totals"].map((id) => snapshot.verdicts[id]?.status),
    ["rejected", "rejected"],
  );
  const r = evalCli(["--key", join(KEYS, "fixture.json"), "--url", FIXTURE_URL, path]);
  assert.equal(r.status, 0, r.stderr);
  // The canned run's nine, all right, and neither claim of a view: a rejected suspicion is not stated as fact.
  assert.match(r.stdout, /^ {2}stated as fact: 9, precision 100\.0%: 9 correct, 0 false, 0 unjudged$/m);
  assert.doesNotMatch(r.stdout, /^ {4}false /m, "the fixture's key lists every problem, so any finding it does not name would be false");
  assert.doesNotMatch(r.stdout + r.stderr, CANARY);
});

test("the command refuses another database's URL or snapshot, an unknown schema, a run from another Postgres and a missing URL, each with its reason", { timeout: 60_000 }, async () => {
  const { path } = await runWith(urlOf("clean"), claimsFrom(readKey(join(KEYS, "clean.json")).facts));
  const wrongUrl = evalCli(["--key", join(KEYS, "fixture.json"), "--url", urlOf("clean"), path]);
  assert.equal(wrongUrl.status, 1);
  assert.match(wrongUrl.stderr, /^eval: the URL names the database "clean", the key is for "fixture"$/m);

  const wrongSnapshot = evalCli(["--key", join(KEYS, "fixture.json"), "--url", FIXTURE_URL, path]);
  assert.equal(wrongSnapshot.status, 1);
  assert.match(wrongSnapshot.stderr, /^eval: .*snapshot\.json: the snapshot is of the database "clean", the key of "fixture"$/m);

  const noUrl = evalCli(["--key", join(KEYS, "clean.json"), path]);
  assert.equal(noUrl.status, 1);
  assert.match(noUrl.stderr, /^eval: no database URL: give --url or set DATABASE_URL$/m);

  const edited = join(mkdtempSync(join(tmpdir(), "dbtruth-eval-")), "snapshot.json");
  writeFileSync(edited, readFileSync(path, "utf8").replace(/"fingerprint": "sha256:[0-9a-f]+"/, '"fingerprint": "sha256:0"'));
  const unknown = evalCli(["--key", join(KEYS, "clean.json"), "--url", urlOf("clean"), edited]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /the snapshot's schema sha256:0 is not one the key was proven on: sha256:acb49c1f/);

  writeFileSync(edited, readFileSync(path, "utf8").replace(/"serverVersionNum": \d+/, '"serverVersionNum": 990000'));
  const otherServer = evalCli(["--key", join(KEYS, "clean.json"), "--url", urlOf("clean"), edited]);
  assert.equal(otherServer.status, 1);
  assert.match(otherServer.stderr, /^eval: .*snapshot\.json: the snapshot was taken on Postgres 99, the database at the URL is on Postgres \d+: score a run with the server it was taken on$/m);

  const clean = evalCli(["--key", join(KEYS, "clean.json"), "--url", urlOf("clean"), path]);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /^ {2}problems found: 0 of 0 \(n\/a\)$/m);
  assert.match(clean.stdout, /^ {2}facts found: 11 of 11 \(100\.0%\)$/m);
  assert.match(clean.stdout, /^ {2}stated as fact: 11, precision 100\.0%: 11 correct, 0 false, 0 unjudged$/m);
});

// ---------- loading Pagila ----------

test("Pagila's dump is patched only before Postgres 18, and only the failures known on such a server are expected", { timeout: 10_000 }, () => {
  const line = "    rentals_to_breakeven smallint GENERATED ALWAYS AS (ceil((replacement_cost / rental_rate))),\n";
  const dump = `CREATE TABLE public.film (\n${line});\n`;
  assert.equal(patchForServer(dump, 18), dump);
  assert.equal(patchForServer(dump, 16), dump.replace("))),\n", "))) STORED,\n"));
  assert.throws(() => patchForServer("CREATE TABLE x ();\n", 16), /the generated column to patch is not in the dump/);
  assert.deepEqual(expectedFailures(18), []);
  const ownerRefused = 'psql:pagila-schema.sql:2170: ERROR:  permission denied to change owner of event trigger "welcome_message"';
  assert.ok(expectedFailures(18, false).some((f: RegExp) => f.test(ownerRefused)), "a postgres that is not a superuser cannot own it");
  assert.ok(!expectedFailures(16, false).some((f: RegExp) => f.test(ownerRefused)), "before 17 the trigger is never created");
  assert.ok(expectedFailures(16).some((f: RegExp) => f.test('ERROR:  unrecognized configuration parameter "transaction_timeout"')));
  assert.ok(!expectedFailures(16).some((f: RegExp) => f.test('ERROR:  relation "public.film" does not exist')));
});

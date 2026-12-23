// What a full run sends to the Anthropic API, read where it arrives: the CLI run as a user runs it, against a stand-in
// for the API on a local port that records every request. Needs the fixture database.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { copyOfFixture, ONE_SPELLING } from "./copies.js";
import { command, fakeApi, type ApiRequest } from "./local.js";
import { tools } from "../src/mcp.js";
import type { Extract } from "../src/schemas.js";

const FIXTURE_URL = process.env.DATABASE_URL ?? "postgres://dbtruth:dbtruth@localhost:54329/fixture";
const CANARY = /canary-pii/;
const DEFAULT_LINE = "schema and per-column statistics; no sample rows and no lists of values (--with-samples off, --reveal ignored). Nothing else leaves this machine.";
const SAMPLES_LINE = "schema, per-column statistics, the values of categorical columns and 15 sample rows per table with high-cardinality columns hidden (--with-samples on, --reveal: none). Nothing else leaves this machine.";
const NO_SAMPLES_NOTE = "note: --no-samples is the default since 0.5.0 and changes nothing; --with-samples sends sample rows and value lists";

/** A run on the fixture with a key, against the stand-in API: what it printed, and every request it made. */
async function runAgainstApi(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string; requests: ApiRequest[] }> {
  const api = await fakeApi();
  try {
    const result = await command(["--url", FIXTURE_URL, ...args], { ANTHROPIC_API_KEY: "sk-test", ANTHROPIC_BASE_URL: api.baseUrl });
    return { ...result, requests: api.requests };
  } finally {
    api.stop();
  }
}

/** The extract a request to prompt A carries: its one user message. */
function extractOf(request: ApiRequest): Extract {
  const body = JSON.parse(request.body) as { messages: { content: string }[] };
  return JSON.parse(body.messages[0]!.content) as Extract;
}

/** The first message request a run made: prompt A's. */
function firstMessage(requests: ApiRequest[]): ApiRequest {
  const found = requests.find((r) => r.method === "POST" && r.url === "/v1/messages");
  assert.ok(found, `no message request among ${requests.map((r) => `${r.method} ${r.url}`).join(", ")}`);
  return found;
}

/** The line printed before the first request. */
function disclosure(stderr: string): string {
  const line = stderr.split("\n").find((l) => l.startsWith("Sending to "));
  assert.ok(line, stderr);
  return line;
}

const sampleRows = (e: Extract) => e.tables.reduce((n, t) => n + t.samples.length, 0);
const valueLists = (e: Extract) => e.tables.flatMap((t) => t.columns.filter((c) => c.values !== undefined));

test("by default a run sends no sample row and no value list, and the line before the first request says so", { timeout: 60_000 }, async () => {
  const run = await runAgainstApi([]);
  assert.match(disclosure(run.stderr), /^Sending to claude-sonnet-5 at effort \w+.*: 11 relations /);
  assert.ok(disclosure(run.stderr).endsWith(`, ${DEFAULT_LINE}`), run.stderr);
  const sent = extractOf(firstMessage(run.requests));
  assert.equal(sent.tables.length, 11, "every relation of the fixture is described");
  assert.equal(sampleRows(sent), 0, "no sample row");
  assert.deepEqual(valueLists(sent), [], "no value list");
  assert.ok(run.requests.every((r) => !CANARY.test(r.body)));
});

test("--with-samples sends sample rows and value lists, with hidden columns still hidden", { timeout: 60_000 }, async () => {
  const run = await runAgainstApi(["--with-samples"]);
  assert.ok(disclosure(run.stderr).endsWith(`, ${SAMPLES_LINE}`), run.stderr);
  const sent = extractOf(firstMessage(run.requests));
  assert.ok(sampleRows(sent) > 0, "sample rows are sent");
  assert.ok(valueLists(sent).length > 0, "value lists are sent");
  assert.ok(run.requests.every((r) => !CANARY.test(r.body)), "a hidden value is never sent");
});

test("--no-samples is accepted, changes nothing, and says so; with --with-samples it is refused before any request", { timeout: 60_000 }, async () => {
  const run = await runAgainstApi(["--no-samples"]);
  assert.equal(run.stderr.split("\n")[0], NO_SAMPLES_NOTE);
  assert.ok(disclosure(run.stderr).endsWith(`, ${DEFAULT_LINE}`), run.stderr);
  const sent = extractOf(firstMessage(run.requests));
  assert.equal(sampleRows(sent), 0);
  assert.deepEqual(valueLists(sent), []);

  const both = await runAgainstApi(["--no-samples", "--with-samples"]);
  assert.equal(both.status, 1);
  assert.match(both.stderr, /--with-samples.*--no-samples|--no-samples.*--with-samples/);
  assert.deepEqual(both.requests, [], "nothing is sent");
});

const DRY_RUN_FILE = "context/dry-run-payload.json";
const dryRunLine = (file: string) => `dry run: nothing was sent; ${file} holds the request a run sends`;

/** The body a dry run wrote, from cwd. */
const written = (cwd: string, file: string) => JSON.parse(readFileSync(join(cwd, file), "utf8")) as { model: string; max_tokens: number; system: string; messages: { role: string; content: string }[] };

test("--dry-run writes the first request's body and makes no request to the API, with a key or without one", { timeout: 60_000 }, async () => {
  const api = await fakeApi();
  try {
    for (const key of ["sk-test", ""]) {
      const cwd = mkdtempSync(join(tmpdir(), "dbtruth-dry-"));
      const run = await command(["--url", FIXTURE_URL, "--dry-run"], { ANTHROPIC_API_KEY: key, ANTHROPIC_BASE_URL: api.baseUrl }, cwd);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "");
      const lines = run.stderr.trimEnd().split("\n");
      assert.ok(lines.at(-2)!.startsWith("Would send to claude-sonnet-5 at effort "), run.stderr);
      assert.ok(lines.at(-2)!.endsWith(`, ${DEFAULT_LINE}`), run.stderr);
      assert.equal(lines.at(-1), dryRunLine(DRY_RUN_FILE));
      const body = written(cwd, DRY_RUN_FILE);
      assert.equal(body.model, "claude-sonnet-5");
      assert.match(body.system, /^You are analyzing a Postgres database/);
      const sent = JSON.parse(body.messages[0]!.content) as Extract;
      assert.equal(sent.tables.length, 11);
      assert.equal(sampleRows(sent), 0);
      assert.deepEqual(valueLists(sent), []);
      assert.deepEqual(readdirSync(join(cwd, "context")), ["dry-run-payload.json"], "nothing else is written");
      assert.deepEqual(api.requests, [], `key ${key ? "set" : "unset"}: no request of any kind`);
    }
  } finally {
    api.stop();
  }
});

test("the body --dry-run writes is the one a run sends, but for the SDK's stream flag", { timeout: 60_000 }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-dry-"));
  const dry = await command(["--url", FIXTURE_URL, "--with-samples", "--dry-run"], {}, cwd);
  assert.equal(dry.status, 0, dry.stderr);
  const real = await runAgainstApi(["--with-samples"]);
  const { stream, ...sent } = JSON.parse(firstMessage(real.requests).body) as Record<string, unknown>;
  assert.equal(stream, true);
  assert.deepEqual(written(cwd, DRY_RUN_FILE), sent);
});

test("--dry-run=<file> writes there, and with --with-samples the file holds the values the default's does not", { timeout: 60_000 }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-dry-"));
  const run = await command(["--url", FIXTURE_URL, "--with-samples", "--dry-run=out/payload.json"], {}, cwd);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr.trimEnd().split("\n").at(-1), dryRunLine("out/payload.json"));
  assert.equal(existsSync(join(cwd, "context")), false, "the default file is not written");
  const text = readFileSync(join(cwd, "out/payload.json"), "utf8");
  const sent = JSON.parse(written(cwd, "out/payload.json").messages[0]!.content) as Extract;
  assert.ok(sampleRows(sent) > 0 && valueLists(sent).length > 0);
  assert.doesNotMatch(text, CANARY);
});

test("--hide keeps a column's values out of the request whatever would show them, says so before it, warns of a name that matches nothing, and the snapshot records what it hid", { timeout: 60_000 }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-hide-"));
  const hide = ["orders.status", "public.orders.customer_id", "customers.created_at", "orders.statuss"];
  const args = ["--url", FIXTURE_URL, "--with-samples", "--reveal", "orders.status", ...hide.flatMap((h) => ["--hide", h])];
  const run = await command([...args, "--dry-run"], {}, cwd);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.stderr.includes("WARNING: --hide orders.statuss: no such column, nothing hidden; name it as table.column, or schema.table.column outside public"), run.stderr);
  assert.match(run.stderr, /; never the values of orders\.status, public\.orders\.customer_id, customers\.created_at, orders\.statuss \(--hide\)\. Nothing else leaves this machine\./);
  const sent = JSON.parse(written(cwd, DRY_RUN_FILE).messages[0]!.content) as Extract;
  const table = (name: string) => sent.tables.find((t) => t.name === name)!;
  const column = (t: string, c: string) => table(t).columns.find((x) => x.name === c)!;
  // status would be shown as categorical, and is revealed too; customer_id is a declared non-text key; created_at has a year range.
  for (const [t, c] of [["orders", "status"], ["orders", "customer_id"], ["customers", "created_at"]] as const) {
    const col = column(t, c);
    assert.deepEqual([col.hidden, col.visible, col.values, col.years], [true, false, undefined, undefined], `${t}.${c}`);
  }
  assert.ok(table("orders").samples.length > 0, "sample rows are still sent");
  for (const row of table("orders").samples) assert.deepEqual([row.status, row.customer_id], ["[hidden]", "[hidden]"]);
  assert.ok(column("orders", "total_cents").visible === false && column("products", "category").values !== undefined, "other columns as before");

  // A run without a key writes the snapshot: it names what was hidden, sorted, for check.
  const keyless = await command(hide.flatMap((h) => ["--hide", h]).concat(["--url", FIXTURE_URL]), {}, cwd);
  assert.notEqual(keyless.status, 1, keyless.stderr);
  const snapshot = JSON.parse(readFileSync(join(cwd, "context", "snapshot.json"), "utf8")) as { hidden?: string[] };
  assert.deepEqual(snapshot.hidden, [...hide].sort());
});

const CLEAN_URL = FIXTURE_URL.replace(/\/fixture$/, "/clean");
const NO_KEY_LINE = "no ANTHROPIC_API_KEY: nothing is sent to a model; the run measures the joins the schema's foreign keys declare, and looks for values spelled in several ways";
const noKeyLines = (joins: number) => [
  `without a model: context/ written, with the ${joins} joins the schema's foreign keys declare measured`,
  "not in it: what each table is for, the joins the schema does not declare, and which tables look dead or doubled; each needs a model",
  "to add them: set ANTHROPIC_API_KEY (a key from console.anthropic.com) in .env or the environment and run again; npx dbtruth --dry-run first shows what would be sent",
  "or with no key: have your coding agent answer the request npx dbtruth --dry-run writes, and run npx dbtruth --claims <file> with its answer; see https://github.com/FilipKalcic1/dbtruth/blob/main/docs/agents.md#no-api-key-your-agent-as-the-model",
];

/** Every join the catalog's foreign keys declare, one per column pair, as a relationship's id spells it. */
async function declaredJoins(url: string): Promise<string[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT format('relationship:%s.%s->%s.%s', c.conrelid::regclass, a.attname, c.confrelid::regclass, b.attname) AS id
         FROM pg_constraint c, unnest(c.conkey, c.confkey) AS k(f, t), pg_attribute a, pg_attribute b
        WHERE c.contype = 'f' AND a.attrelid = c.conrelid AND a.attnum = k.f AND b.attrelid = c.confrelid AND b.attnum = k.t`,
    );
    return rows.map((r) => r.id).sort();
  } finally {
    await client.end();
  }
}

test("without a key a run makes no request, measures every declared join, writes the per-table files and the snapshot, and exits 0 when nothing is found", { timeout: 60_000 }, async () => {
  const api = await fakeApi();
  try {
    const cwd = mkdtempSync(join(tmpdir(), "dbtruth-nokey-"));
    const run = await command(["--url", CLEAN_URL], { ANTHROPIC_BASE_URL: api.baseUrl }, cwd);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(api.requests, [], "no request of any kind");
    const joins = await declaredJoins(CLEAN_URL);
    assert.ok(joins.length > 0);
    const lines = run.stderr.trimEnd().split("\n");
    assert.ok(lines.includes(NO_KEY_LINE), run.stderr);
    assert.deepEqual(lines.slice(-4), noKeyLines(joins.length));
    assert.equal(run.stdout, "");
    const snapshot = JSON.parse(readFileSync(join(cwd, "context", "snapshot.json"), "utf8")) as { verdicts: Record<string, { status: string }> };
    assert.deepEqual(Object.keys(snapshot.verdicts).sort(), joins);
    assert.ok(Object.values(snapshot.verdicts).every((v) => v.status === "confirmed"), JSON.stringify(snapshot.verdicts));
    assert.deepEqual(readdirSync(join(cwd, "context")).sort(), ["README.md", "snapshot.json", "tables"]);
    assert.equal(readdirSync(join(cwd, "context", "tables")).length, 10, "one file per relation of clean");
    // The file an agent is told to read first is there, and says what it is made of.
    const readme = readFileSync(join(cwd, "context", "README.md"), "utf8");
    assert.match(readme, /^Only joins the schema declares were measured, and in the rows read each finds one match for every value\.$/m);
    for (const id of joins) assert.match(readme, new RegExp(`^- ${id.slice("relationship:".length).replace("->", " -> ").replaceAll(".", "\\.")}(?:: [\\d.]+% of the rows have no \\w+)?$`, "m"), id);
    assert.doesNotMatch(readme, /model|inferred/);
  } finally {
    api.stop();
  }
});

test("without a key a declared join with orphans is broken, and the run exits 2, never 1", { timeout: 60_000 }, async (t) => {
  const copy = await copyOfFixture(t);
  // The fixture's undeclared join that misses 12% of its rows, now declared, and not checked against the rows there.
  await copy.sql("ALTER TABLE orders ADD CONSTRAINT orders_customer_fk FOREIGN KEY (customer_id) REFERENCES customers (id) NOT VALID");
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-nokey-"));
  const run = await command(["--url", copy.url], {}, cwd);
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /^  orders\.customer_id->customers\.id  hit rate 88\.0%$/m);
  assert.deepEqual(run.stderr.trimEnd().split("\n").slice(-4), noKeyLines((await declaredJoins(copy.url)).length));
});

// --claims: the answer to the request --dry-run writes, from the user's own coding agent, measured as the API's would be.
const AGENT_ANSWER = {
  tables: [{ name: "orders", purpose: "One row per order a customer placed.", grain: "one row per order", basis: "inferred", confidence: 0.8, notes: [] }],
  relationships: [
    { from: { table: "orders", column: "customer_id" }, to: { table: "customers", column: "id" }, basis: "inferred", confidence: 0.8, reason: "orders belong to customers" },
  ],
};
const claimsLine = (file: string) => `--claims ${file}: nothing is sent to a model; the run measures the claims in that file`;
const fromAgentLine = (file: string) => `from ${file}: context/ written, every claim in that file measured on the database`;

test("--claims measures the joins an agent's answer proposes, one no foreign key declares among them, and makes no request even with a key", { timeout: 60_000 }, async () => {
  const api = await fakeApi();
  try {
    const cwd = mkdtempSync(join(tmpdir(), "dbtruth-claims-"));
    // Prose and a code fence around the JSON, as an agent may write it, are read past as the API's reply is.
    writeFileSync(join(cwd, "answer.md"), "Here is the analysis:\n```json\n" + JSON.stringify(AGENT_ANSWER) + "\n```\n");
    const run = await command(["--url", FIXTURE_URL, "--claims", "answer.md"], { ANTHROPIC_API_KEY: "sk-test", ANTHROPIC_BASE_URL: api.baseUrl }, cwd);
    assert.deepEqual(api.requests, [], "no request of any kind, the key check included");
    // The fixture's undeclared join misses 12% of its rows: broken, which is what exit 2 means.
    assert.equal(run.status, 2, run.stderr);
    const lines = run.stderr.trimEnd().split("\n");
    assert.ok(lines.includes(claimsLine("answer.md")), run.stderr);
    assert.ok(!lines.some((l) => l.startsWith("Sending to ")), run.stderr);
    assert.match(run.stderr, /^  orders\.customer_id->customers\.id  hit rate 88\.0%$/m);
    assert.equal(lines.at(-1), fromAgentLine("answer.md"));
    assert.equal(run.stdout, "");
    const snapshot = JSON.parse(readFileSync(join(cwd, "context", "snapshot.json"), "utf8")) as { verdicts: Record<string, { status: string }> };
    assert.deepEqual(
      Object.keys(snapshot.verdicts).sort(),
      [...(await declaredJoins(FIXTURE_URL)), "relationship:orders.customer_id->customers.id", "suspicion:inconsistent_values:orders.status"].sort(),
      "the answer's claim, and what a run measures with nobody to propose it: the declared joins, and the one column with several spellings",
    );
    assert.equal(snapshot.verdicts["relationship:orders.customer_id->customers.id"]!.status, "broken");
    assert.match(readFileSync(join(cwd, "context", "tables", "orders.md"), "utf8"), /^One row per order a customer placed\. \(inferred\)$/m);
    assert.deepEqual(readdirSync(join(cwd, "context")).sort(), ["README.md", "snapshot.json", "tables"], "no ENTITIES.md, since the answer names none");
    assert.match(readFileSync(join(cwd, "context", "README.md"), "utf8"), /^- orders\.customer_id -> customers\.id: 440 of 500 match, the others above the highest key \(inferred\)$/m);
  } finally {
    api.stop();
  }
});

test("--claims takes no word for what the schema declares: a join called stated that no foreign key declares is inferred, and a declared one is not", { timeout: 60_000 }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-claims-"));
  const [inferred] = AGENT_ANSWER.relationships;
  const declared = { from: { table: "order_items", column: "order_id" }, to: { table: "orders", column: "id" }, basis: "inferred", confidence: 0.6, reason: "named like it" };
  writeFileSync(join(cwd, "claims.json"), JSON.stringify({ ...AGENT_ANSWER, relationships: [{ ...inferred, basis: "stated" }, declared] }));
  const run = await command(["--url", FIXTURE_URL, "--claims", "claims.json"], {}, cwd);
  assert.equal(run.status, 2, run.stderr);
  const orders = readFileSync(join(cwd, "context", "tables", "orders.md"), "utf8");
  assert.match(orders, /^- \*\*BROKEN\*\* orders\.customer_id -> customers\.id: 88\.0% match \(440 of 500 sampled\), 60 orphans, all above the highest customers\.id \(inferred\)\. /m);
  assert.match(orders, /^- order_items\.order_id -> orders\.id: confirmed, 100\.0% of 1200 sampled rows match\.$/m);
});

test("--claims refuses a file that is not an answer, naming what is wrong, and one that is not there before it connects", { timeout: 60_000 }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-claims-"));
  writeFileSync(join(cwd, "bad.json"), JSON.stringify({ relationships: [{ from: { table: "orders" } }] }));
  const bad = await command(["--url", FIXTURE_URL, "--claims", "bad.json"], {}, cwd);
  assert.equal(bad.status, 1, bad.stderr);
  assert.match(bad.stderr, /^--claims bad\.json: not an answer to the request --dry-run writes: [\s\S]*at relationships\[0\]\.to/m);
  assert.ok(!existsSync(join(cwd, "context")), "nothing written");
  // Nothing listens there: had it connected, the line would be the connection's.
  const missing = await command(["--url", "postgres://u:p@127.0.0.1:1/none", "--claims", "nowhere.json"], {}, cwd);
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr, "--claims nowhere.json: no such file\n");
  const both = await command(["--url", FIXTURE_URL, "--claims", "bad.json", "--dry-run"], {}, cwd);
  assert.equal(both.status, 1);
  assert.match(both.stderr, /cannot be used with option '--dry-run/);
});

test("what --dry-run writes, answered and given to --claims, is measured: the round trip an agent makes", { timeout: 60_000 }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-claims-"));
  const dry = await command(["--url", CLEAN_URL, "--dry-run"], {}, cwd);
  assert.equal(dry.status, 0, dry.stderr);
  const body = JSON.parse(readFileSync(join(cwd, DRY_RUN_FILE), "utf8")) as { system: string; messages: { content: string }[] };
  assert.match(body.system, /relationships/, "the instructions an agent follows are in the file");
  // An answer as an agent would write it from the input: every declared key, which prompt A asks for.
  const input = JSON.parse(body.messages[0]!.content) as Extract;
  const relationships = input.tables.flatMap((t) =>
    t.foreignKeys.map((k) => ({
      from: { table: t.name, column: k.columns.length === 1 ? k.columns[0]! : k.columns },
      to: { table: k.refTable, column: k.refColumns.length === 1 ? k.refColumns[0]! : k.refColumns },
      basis: "stated",
      confidence: 1,
      reason: "declared",
    })),
  );
  assert.ok(relationships.length > 0);
  // And what only a model gives: what a table is for, which a run without one never writes.
  const first = input.tables[0]!.name;
  const tables = [{ name: first, purpose: "Written by the agent.", grain: "one row per thing", basis: "inferred", confidence: 0.5 }];
  writeFileSync(join(cwd, "context", "claims.json"), JSON.stringify({ tables, relationships }));
  const run = await command(["--url", CLEAN_URL, "--claims", "context/claims.json"], {}, cwd);
  assert.equal(run.status, 0, run.stderr);
  const snapshot = JSON.parse(readFileSync(join(cwd, "context", "snapshot.json"), "utf8")) as { verdicts: Record<string, { status: string }> };
  assert.deepEqual(Object.keys(snapshot.verdicts).sort(), await declaredJoins(CLEAN_URL));
  assert.match(readFileSync(join(cwd, "context", "tables", `${first}.md`), "utf8"), /^Written by the agent\. \(inferred\)$/m);
  assert.ok(existsSync(join(cwd, "context", "claims.json")), "the answer is left where the agent wrote it");
});

test("without a key a foreign key declared on partitions only is a stated join of the partitioned table, measured over every partition", { timeout: 60_000 }, async (t) => {
  const copy = await copyOfFixture(t);
  // As Pagila's payment: the key is declared on some partitions and not on the table, so the parent's own list has none.
  await copy.sql(`CREATE TABLE visits (customer_id integer NOT NULL, visited_on date NOT NULL) PARTITION BY RANGE (visited_on);
    CREATE TABLE visits_2024 PARTITION OF visits FOR VALUES FROM ('2024-01-01') TO ('2025-01-01');
    CREATE TABLE visits_2025 PARTITION OF visits FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');
    CREATE TABLE visits_2026 PARTITION OF visits FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
    ALTER TABLE visits_2024 ADD FOREIGN KEY (customer_id) REFERENCES customers (id);
    ALTER TABLE visits_2025 ADD FOREIGN KEY (customer_id) REFERENCES customers (id);
    INSERT INTO visits SELECT c.id, d FROM customers c, (VALUES (date '2024-06-01'), (date '2025-06-01'), (date '2026-06-01')) v(d);`);
  await copy.sql(ONE_SPELLING);
  const id = "relationship:visits.customer_id->customers.id";
  const run1 = mkdtempSync(join(tmpdir(), "dbtruth-nokey-"));
  const first = await command(["--url", copy.url], {}, run1);
  const snapshot = JSON.parse(readFileSync(join(run1, "context", "snapshot.json"), "utf8")) as {
    claims: { relationships: { from: { table: string; column: string }; basis: string; reason: string }[] };
    verdicts: Record<string, { status: string }>;
  };
  const claim = snapshot.claims.relationships.find((r) => r.from.table === "visits");
  assert.ok(claim, `no claim of visits among ${Object.keys(snapshot.verdicts).join(", ")}`);
  assert.equal(claim.basis, "stated");
  assert.equal(claim.reason, "a foreign key declared on 2 of the partitions of visits, not on visits itself");
  assert.equal(snapshot.verdicts[id]?.status, "confirmed", first.stderr);
  assert.equal(first.status, 0, first.stderr);
  // Orphans only in the partition that declares no key: the join is measured over the whole table, so it breaks.
  await copy.sql("INSERT INTO visits SELECT 900000 + g, date '2026-07-01' FROM generate_series(1, 400) g");
  const second = await command(["--url", copy.url], {}, mkdtempSync(join(tmpdir(), "dbtruth-nokey-")));
  assert.equal(second.status, 2, second.stderr);
  assert.match(second.stderr, /^  visits\.customer_id->customers\.id  hit rate \d+\.\d%$/m);
});

// A key to a table partitioned two levels deep. Postgres enforces it with a constraint row of its own for each of the
// four partitions under accounts, beside the one declared; the extract folds every partition into accounts (T12.1).
const PARTITIONED_TARGET = `CREATE TABLE accounts (id integer PRIMARY KEY) PARTITION BY RANGE (id);
  CREATE TABLE accounts_1 PARTITION OF accounts FOR VALUES FROM (1) TO (1001);
  CREATE TABLE accounts_2 PARTITION OF accounts FOR VALUES FROM (1001) TO (2001) PARTITION BY RANGE (id);
  CREATE TABLE accounts_2a PARTITION OF accounts_2 FOR VALUES FROM (1001) TO (1501);
  CREATE TABLE accounts_2b PARTITION OF accounts_2 FOR VALUES FROM (1501) TO (2001);
  INSERT INTO accounts SELECT g FROM generate_series(1, 2000) g;
  CREATE TABLE payments (id integer PRIMARY KEY, account_id integer NOT NULL REFERENCES accounts (id));
  INSERT INTO payments SELECT g, 1 + g % 2000 FROM generate_series(1, 3000) g;`;

test("A1 without a key a foreign key to a partitioned table is one join, to that table, and no join names a partition", { timeout: 60_000 }, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql(PARTITIONED_TARGET);
  await copy.sql(ONE_SPELLING);
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-nokey-"));
  const run = await command(["--url", copy.url], {}, cwd);
  assert.equal(run.status, 0, run.stderr);
  const snapshot = JSON.parse(readFileSync(join(cwd, "context", "snapshot.json"), "utf8")) as { verdicts: Record<string, { status: string }> };
  const ids = Object.keys(snapshot.verdicts);
  const id = "relationship:payments.account_id->accounts.id";
  assert.deepEqual(ids.filter((i) => i.startsWith("relationship:payments.")), [id], `one join of payments, to accounts:\n${ids.join("\n")}`);
  assert.deepEqual(ids.filter((i) => /accounts_/.test(i)), [], "no join names a partition, which the extract folds into accounts and no claim can measure");
  assert.equal(snapshot.verdicts[id]?.status, "confirmed", run.stderr);
  assert.doesNotMatch(readFileSync(join(cwd, "context", "tables", "payments.md"), "utf8"), /accounts_|unknown table/);
  assert.match(run.stderr, /^relationships: .* 0 unverifiable, /m, "no declared join is left unmeasured");
  assert.deepEqual(run.stderr.trimEnd().split("\n").slice(-4), noKeyLines((await declaredJoins(FIXTURE_URL)).length + 1), "the fixture's joins and this one, each once");
});

test("A2 the request for prompt A carries a foreign key to a partitioned table once, to that table", { timeout: 60_000 }, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql(PARTITIONED_TARGET);
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-nokey-"));
  const run = await command(["--url", copy.url, "--dry-run"], {}, cwd);
  assert.equal(run.status, 0, run.stderr);
  const sent = extractOf({ method: "POST", url: "/v1/messages", body: readFileSync(join(cwd, DRY_RUN_FILE), "utf8") });
  const payments = sent.tables.find((table) => table.name === "payments");
  assert.ok(payments, `payments is described: ${sent.tables.map((table) => table.name).join(", ")}`);
  assert.deepEqual(payments.foreignKeys, [{ columns: ["account_id"], refTable: "accounts", refColumns: ["id"] }], "the key as declared, and none to a relation the model is never shown");
  assert.deepEqual(sent.tables.map((table) => table.name).filter((name) => name.startsWith("accounts_")), [], "the partitions are folded into accounts, as before");
});

// Pairs of relations that one spelling, or one file name, would make one: a separator beside an underscore, a dot in a
// table's name beside a schema, a dot in a schema's name beside a dot in a table's. Every id of receipts is an order of
// sales.orders alone, and every id of invoices one of the table in public alone.
const SHARED_NAMES = `
  CREATE TABLE "a/b" (id integer PRIMARY KEY);
  CREATE TABLE a_b (id integer PRIMARY KEY);
  CREATE SCHEMA sales;
  CREATE TABLE sales.orders (id integer PRIMARY KEY);
  INSERT INTO sales.orders SELECT generate_series(1, 50);
  CREATE TABLE public."sales.orders" (id integer PRIMARY KEY, note text);
  INSERT INTO public."sales.orders" SELECT g, 'a note' FROM generate_series(101, 107) g;
  CREATE TABLE receipts (id integer PRIMARY KEY, order_id integer NOT NULL REFERENCES sales.orders (id));
  INSERT INTO receipts SELECT g, g FROM generate_series(1, 50) g;
  CREATE TABLE invoices (id integer PRIMARY KEY, order_id integer NOT NULL REFERENCES public."sales.orders" (id));
  INSERT INTO invoices SELECT g, 100 + g FROM generate_series(1, 7) g;
  CREATE SCHEMA a;
  CREATE SCHEMA "a.b";
  CREATE TABLE a."b.c" (id integer PRIMARY KEY);
  CREATE TABLE "a.b".c (id integer PRIMARY KEY, x integer);
  CREATE TABLE public."public.orders" (id integer PRIMARY KEY, only_here integer);`;
const SHARED = ["a/b", "a_b", "sales.orders", "public.sales.orders", "receipts", "invoices", "a.b.c", '"a.b".c', "public.public.orders"];

/** The files a run on a copy of the fixture with SHARED_NAMES wrote, by name, with the run and the directory it ran in. */
async function runOnSharedNames(t: TestContext, ...args: string[]) {
  const copy = await copyOfFixture(t);
  await copy.sql(SHARED_NAMES);
  await copy.sql(ONE_SPELLING);
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-names-"));
  const run = await command(["--url", copy.url, ...args], {}, cwd);
  const dir = join(cwd, "context", "tables");
  const files = new Map((existsSync(dir) ? readdirSync(dir) : []).map((file) => [file, readFileSync(join(dir, file), "utf8")]));
  return { copy, cwd, run, files };
}

test("A1 every relation gets a file of its own, under a name no other has", { timeout: 60_000 }, async (t) => {
  const { cwd, run, files } = await runOnSharedNames(t);
  assert.equal(run.status, 0, run.stderr);
  const snapshot = JSON.parse(readFileSync(join(cwd, "context", "snapshot.json"), "utf8")) as { schema: { relations: { name: string }[] } };
  const names = snapshot.schema.relations.map((r) => r.name).sort();
  assert.deepEqual(names.filter((name, i) => names.indexOf(name) !== i), [], "no two relations are called the same");
  assert.deepEqual(SHARED.filter((name) => !names.includes(name)), [], "each under the name that tells it from the other");
  const titled = [...files.values()].map((markdown) => markdown.split("\n")[0]!.replace(/^# /, "")).sort();
  assert.deepEqual(titled, names, "one file for each relation of the snapshot");
  assert.match(files.get("a_b.md")!, /^# a_b\n/, "the table named a_b keeps a_b.md");
  assert.match(files.get("a_b~2.md")!, /^# a\/b\n/);
});

test("A2 a declared key to one of two relations that would share a name is measured against that one, and is in its file alone", { timeout: 60_000 }, async (t) => {
  const { cwd, run, files } = await runOnSharedNames(t);
  assert.equal(run.status, 0, run.stderr);
  const { verdicts } = JSON.parse(readFileSync(join(cwd, "context", "snapshot.json"), "utf8")) as { verdicts: Record<string, { status: string }> };
  assert.equal(verdicts["relationship:receipts.order_id->sales.orders.id"]?.status, "confirmed", Object.keys(verdicts).join("\n"));
  assert.equal(verdicts["relationship:invoices.order_id->public.sales.orders.id"]?.status, "confirmed", Object.keys(verdicts).join("\n"));
  assert.match(files.get("sales.orders.md")!, /receipts\.order_id/);
  assert.doesNotMatch(files.get("sales.orders.md")!, /invoices/);
  assert.match(files.get("public.sales.orders.md")!, /invoices\.order_id/);
  assert.doesNotMatch(files.get("public.sales.orders.md")!, /receipts/);
  // public."public.orders" is read itself, not the fixture's orders, whose qualified name it spells.
  assert.match(files.get("public.public.orders.md")!, /^# public\.public\.orders\n\ntable, no rows, /);
});

test("A3 the context tool answers each relation's name with its own file, and never with another's", { timeout: 60_000 }, async (t) => {
  const { cwd, files } = await runOnSharedNames(t);
  const { context } = tools(cwd, () => Promise.reject(new Error("context never connects")));
  for (const name of SHARED) {
    const reply = await context({ table: name });
    const [text] = reply.content.map((block) => block.text);
    assert.ok(text !== undefined);
    assert.equal(reply.isError, undefined, text);
    assert.equal(text.split("\n")[0], `# ${name}`);
    assert.ok([...files.values()].includes(text), "the file as it is on disk");
  }
  // a\b would be written to a_b.md too, and there is no such table.
  const none = await context({ table: "a\\b" });
  assert.deepEqual([none.isError, none.content[0]!.text], [true, "unknown table a\\b; the closest: a_b, a/b"]);
});

test("--hide names a column by the name context/ gives its relation, whatever is in that name", { timeout: 60_000 }, async (t) => {
  const { cwd, run } = await runOnSharedNames(t, "--dry-run", "--hide", '"a.b".c.x', "--hide", "public.sales.orders.note", "--hide", "public.public.orders.only_here");
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stderr, /no such column/);
  const sent = extractOf({ method: "POST", url: "/v1/messages", body: readFileSync(join(cwd, DRY_RUN_FILE), "utf8") });
  const hidden = sent.tables.flatMap((table) => table.columns.filter((c) => c.hidden).map((c) => `${table.name}.${c.name}`));
  assert.deepEqual(hidden.sort(), ['"a.b".c.x', "public.public.orders.only_here", "public.sales.orders.note"]);
  const unread = sent.tables.filter((table) => SHARED.includes(table.name) && table.unmeasured !== undefined).map((table) => `${table.name}: ${table.unmeasured}`);
  assert.deepEqual(unread, [], "and each was read under the name the database gives it");
});

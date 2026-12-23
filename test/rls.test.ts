// Row level security, over test/fixtures/rls.sql, whose header gives every number. A role a policy filters sees only
// the rows it allows, so a full table comes out empty and a good join is rejected: up to 0.4.5 both were reported as
// findings about the data, when they are findings about the connected role.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remeasure } from "../src/check.js";
import { run } from "../src/cli.js";
import { config } from "../src/config.js";
import { doctor } from "../src/doctor.js";
import { tools } from "../src/mcp.js";
import { connect } from "../src/safety.js";
import { readSnapshot } from "../src/snapshot.js";
import type { Verified } from "../src/schemas.js";
import { fakeModel } from "./canned.js";

const FIXTURE_URL = process.env.DATABASE_URL ?? "postgres://dbtruth:dbtruth@localhost:54329/fixture";
const asRole = (role: string) => FIXTURE_URL.replace(/\/\/[^@]*@/, `//${role}:${role}@`).replace(/\/[^/]+$/, "/rls");
const BYPASSES = FIXTURE_URL.replace(/\/[^/]+$/, "/rls"); // the fixture's superuser
const FILTERED = asRole("tenant_blind"); // every policy filters it
const OWNER = asRole("tickets_owner"); // owns tickets, which does not FORCE, so it bypasses that one
const TEAM = asRole("tickets_team"); // a member of tickets_owner that inherits its privileges: the owner, to Postgres
const AUDITOR = asRole("tickets_auditor"); // a member of tickets_owner that does not inherit them: filtered, as any role
const BYPASSER = asRole("rls_bypasser"); // has BYPASSRLS, so every policy passes over it
const CANARY = /canary-pii/i;
const LIMIT = { timeout: 120_000 };

/** A dead-table suspicion on tickets and a join from tickets into agents: both wrong when the rows are merely hidden. */
const CLAIMS = {
  entities: [],
  tables: [],
  questions: [],
  relationships: [
    { from: { table: "tickets", column: "agent_id" }, to: { table: "agents", column: "id" }, basis: "stated", confidence: 1, reason: "declared" },
  ],
  // forced is the same shape as tickets but forces the policy on its owner too: the suspicion over it tells the owner
  // bypass from the owner of a relation that forces it, which is the case the predicate is easiest to get wrong on.
  suspicions: [
    { kind: "dead_table", tables: ["tickets"], detail: "looks empty" },
    { kind: "dead_table", tables: ["forced"], detail: "looks empty too" },
  ],
};

async function offline(url: string) {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-rls-"));
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(
    { url, samples: true, reveal: [], json: true, flags: {}, cwd, env: {}, out: (l) => out.push(l), err: (l) => err.push(l) },
    { transport: fakeModel(CLAIMS).transport },
  );
  assert.notEqual(code, 1, err.join("\n"));
  return { verified: JSON.parse(out.join("\n")) as Verified, err, cwd, code };
}

const lines = async (url: string) => {
  const said: string[] = [];
  await doctor({ url, flags: {}, cwd: mkdtempSync(join(tmpdir(), "dbtruth-rls-")), env: {}, node: process.version, err: (l) => said.push(l) });
  return said;
};

test("A1 doctor names the relations row level security filters for this role", LIMIT, async () => {
  const filtered = await lines(FILTERED);
  const line = filtered.find((l) => /row level security/.test(l));
  assert.ok(line, `no row level security line:\n${filtered.join("\n")}`);
  assert.match(line, /^note row level security filters 2 of 3 relations for tenant_blind: /, line);
  assert.match(line, /BYPASSRLS/, "and says how to measure them");
  for (const l of filtered) assert.doesNotMatch(l, CANARY);

  // The owner bypasses tickets, which does not force it, and is filtered by forced, which does.
  const owner = (await lines(OWNER)).find((l) => /row level security/.test(l));
  assert.match(owner ?? "", /^note row level security filters 1 of 3 relations for tickets_owner: /, owner ?? "(no line)");

  // A superuser bypasses everything, so there is nothing to say and doctor says nothing.
  assert.equal((await lines(BYPASSES)).find((l) => /row level security/.test(l)), undefined, "no line when nothing is filtered");
});

test("A2 a measurement over a filtered relation is unverifiable with the reason, in a full run", LIMIT, async () => {
  const { verified, err, cwd, code } = await offline(FILTERED);
  const dead = verified.verdicts["suspicion:dead_table:tickets"]!;
  const joined = verified.verdicts["relationship:tickets.agent_id->agents.id"]!;

  assert.equal(dead.status, "unverifiable", `a table whose rows are hidden is not a dead table: ${JSON.stringify(dead)}`);
  assert.match(dead.skipped!, /row level security/, dead.skipped!);
  assert.equal(joined.status, "unverifiable", `a join out of a filtered table is not rejected: ${JSON.stringify(joined)}`);
  assert.match(joined.skipped!, /row level security/, joined.skipped!);
  assert.equal(code, 0, "nothing was confirmed, so there is no finding to exit 2 for");
  // Up to 0.7.2 the file of either read "no rows": the rows a policy hides are not no rows.
  for (const name of ["tickets", "forced"]) {
    assert.match(readFileSync(join(cwd, "context", "tables", `${name}.md`), "utf8"), /^table, size unknown \(row level security hides rows from the role that measured\), primary key: id$/m, name);
  }
  assert.ok(
    err.some((l) => /row level security filters 2 relations/.test(l)),
    `the summary says how many were filtered:\n${err.join("\n")}`,
  );
});

test("A2 check and measure_join say the same", LIMIT, async () => {
  // The snapshot is taken by a role that sees every row, so both claims are measured.
  const { verified, cwd } = await offline(BYPASSES);
  assert.equal(verified.verdicts["relationship:tickets.agent_id->agents.id"]!.status, "confirmed");
  const snapshot = readSnapshot(cwd, "context/snapshot.json");
  if (typeof snapshot === "string") assert.fail(snapshot);

  const db = await connect(FILTERED, config);
  try {
    const report = await remeasure(db, config, snapshot);
    const item = report.claims.find((c) => c.id === "relationship:tickets.agent_id->agents.id")!;
    assert.equal(item.after.status, "unverifiable", JSON.stringify(item));
    assert.match(item.after.skipped!, /row level security/, item.after.skipped!);
    assert.notEqual(item.class, "regression", "a role that cannot see the rows has not broken the join");
  } finally {
    await db.close();
  }

  const handlers = tools(mkdtempSync(join(tmpdir(), "dbtruth-rls-mcp-")), async () => ({ db: await connect(FILTERED, config), cfg: config }));
  try {
    const reply = await handlers.measureJoin({ from_table: "tickets", from_column: "agent_id", to_table: "agents", to_column: "id" } as never);
    const text = reply.content.map((c) => c.text).join("\n");
    assert.match(text, /row level security/, text);
    assert.doesNotMatch(text, /rejected|broken/, text);
    assert.doesNotMatch(text, CANARY);
  } finally {
    await handlers.close();
  }
});

test("A3 a role that bypasses row level security gets what it got before", LIMIT, async () => {
  for (const [role, url] of [["superuser", BYPASSES], ["owner of tickets", OWNER]] as const) {
    const { verified } = await offline(url);
    const dead = verified.verdicts["suspicion:dead_table:tickets"]!;
    const joined = verified.verdicts["relationship:tickets.agent_id->agents.id"]!;
    assert.equal(joined.status, "confirmed", `${role}: ${JSON.stringify(joined)}`);
    assert.equal(joined.measurement.numbers.total, 300, `${role} sees all 300 rows`);
    assert.equal(dead.status, "rejected", `${role}: tickets holds rows, so it is not dead`);
    assert.equal(dead.measurement.numbers.count, 300, role);
  }
});

test("A3 the owner of a relation that forces the policy is filtered by it, and measures nothing over it", LIMIT, async () => {
  // tickets_owner owns both. tickets does not force the policy, so the owner bypasses it and measures all 300 rows;
  // forced does, so the same role is filtered there and the same claim cannot be measured at all.
  const { verified } = await offline(OWNER);
  const bypassed = verified.verdicts["suspicion:dead_table:tickets"]!;
  const filtered = verified.verdicts["suspicion:dead_table:forced"]!;
  assert.equal(bypassed.status, "rejected", `owner bypasses a relation that does not force it: ${JSON.stringify(bypassed)}`);
  assert.equal(filtered.status, "unverifiable", `and is filtered by one that does: ${JSON.stringify(filtered)}`);
  assert.match(filtered.skipped!, /row level security filters forced for this role/, filtered.skipped!);

  // A superuser bypasses both, so neither is filtered for it.
  const { verified: superuser } = await offline(BYPASSES);
  assert.equal(superuser.verdicts["suspicion:dead_table:forced"]!.status, "rejected", "50 rows, so not dead");
});

// T12.3: Postgres counts a role with the owner's privileges as the owner, so a member of the owning role that inherits
// them bypasses the policy where the owner does. Up to 0.6.0 the owner was compared with the connected role alone.

test("A1 doctor counts a member of the owning role as the owner: only the relation that forces the policy is filtered", LIMIT, async () => {
  const team = (await lines(TEAM)).find((l) => /row level security/.test(l));
  assert.match(team ?? "", /^note row level security filters 1 of 3 relations for tickets_team: /, team ?? "(no line)");
});

test("A2 a member of the owning role measures a relation that does not force the policy over all its rows, and nothing over one that does", LIMIT, async () => {
  const { verified } = await offline(TEAM);
  const joined = verified.verdicts["relationship:tickets.agent_id->agents.id"]!;
  const dead = verified.verdicts["suspicion:dead_table:tickets"]!;
  const forced = verified.verdicts["suspicion:dead_table:forced"]!;
  assert.equal(joined.status, "confirmed", `the member reads tickets as its owner does: ${JSON.stringify(joined)}`);
  assert.equal(joined.measurement.numbers.total, 300, "all 300 rows");
  assert.equal(dead.status, "rejected", `tickets holds rows, so it is not dead: ${JSON.stringify(dead)}`);
  assert.equal(dead.measurement.numbers.count, 300);
  assert.equal(forced.status, "unverifiable", `forced forces the policy on its owner, so on the member too: ${JSON.stringify(forced)}`);
  assert.match(forced.skipped!, /row level security filters forced for this role/, forced.skipped!);
});

test("a member of the owning role that does not inherit its privileges is filtered by every policy, as any other role is", LIMIT, async () => {
  const auditor = (await lines(AUDITOR)).find((l) => /row level security/.test(l));
  assert.match(auditor ?? "", /^note row level security filters 2 of 3 relations for tickets_auditor: /, auditor ?? "(no line)");
  const { verified } = await offline(AUDITOR);
  for (const id of ["suspicion:dead_table:tickets", "suspicion:dead_table:forced", "relationship:tickets.agent_id->agents.id"]) {
    const verdict = verified.verdicts[id]!;
    assert.equal(verdict.status, "unverifiable", `${id}: without SET ROLE it is not the owner: ${JSON.stringify(verdict)}`);
    assert.match(verdict.skipped!, /row level security/, verdict.skipped!);
  }
});

test("a role with BYPASSRLS measures every relation, the one that forces the policy on its owner included", LIMIT, async () => {
  assert.equal((await lines(BYPASSER)).find((l) => /row level security/.test(l)), undefined, "no line when nothing is filtered");
  const { verified } = await offline(BYPASSER);
  assert.equal(verified.verdicts["relationship:tickets.agent_id->agents.id"]!.measurement.numbers.total, 300);
  assert.deepEqual(
    ["tickets", "forced"].map((t) => [verified.verdicts[`suspicion:dead_table:${t}`]!.status, verified.verdicts[`suspicion:dead_table:${t}`]!.measurement.numbers.count]),
    [["rejected", 300], ["rejected", 50]],
  );
});

// What the README shows is what dbtruth writes. The claims are the ones Claude Code wrote to context/claims.json on this
// database on 2026-12-22, asked the sentence the README gives for a reader with no API key; a run with --claims measures
// them, so anyone gets the same files, with no key and no agent.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { command } from "./local.js";

const FIXTURE_URL = process.env.DATABASE_URL ?? "postgres://dbtruth:dbtruth@localhost:54329/fixture";
const README = readFileSync(new URL("../README.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const CLAIMS = fileURLToPath(new URL("fixtures/agent-claims.json", import.meta.url));

type Snapshot = { verdicts: Record<string, { status: string; measurement: { query: string; numbers: Record<string, number> } }> };

/** A run on the fixture with the claims of the session the README's example comes from: its output directory. */
async function shownRun(): Promise<{ cwd: string; snapshot: Snapshot }> {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-shown-"));
  const run = await command(["--url", FIXTURE_URL, "--claims", CLAIMS], {}, cwd);
  assert.equal(run.status, 2, run.stderr);
  return { cwd, snapshot: JSON.parse(readFileSync(join(cwd, "context", "snapshot.json"), "utf8")) as Snapshot };
}

test("the table's file the README shows is the file a run writes, whole", { timeout: 60_000 }, async () => {
  const { cwd } = await shownRun();
  const quote = /^This is `context\/tables\/orders\.md`, .*\n\n((?:>.*\n)+)/m.exec(README)?.[1];
  assert.ok(quote, "the README shows no file");
  // Quoted, so that a long line wraps, and its headings in bold, so that they are not sections of the README.
  const written = readFileSync(join(cwd, "context", "tables", "orders.md"), "utf8").replace(/^#+ (.+)$/gm, "**$1**");
  assert.equal(quote.replace(/^> ?/gm, ""), written);
});

test("the query the README tells the reader to run by hand is in the snapshot, and answers what the README shows", { timeout: 60_000 }, async () => {
  const { snapshot } = await shownRun();
  const [, id, shown] = /^jq -r '\.verdicts\["([^"]+)"\]\.measurement\.query' context\/snapshot\.json \|\n  psql "\$DATABASE_URL"\n```\n\n```\n([\s\S]*?)^```$/m.exec(README) ?? [];
  assert.ok(id && shown, "the README shows no query to run by hand");
  const verdict = snapshot.verdicts[id];
  assert.ok(verdict, `no verdict ${id} in the snapshot`);
  const client = new pg.Client({ connectionString: FIXTURE_URL });
  await client.connect();
  try {
    const { fields, rows } = await client.query<Record<string, string>>(verdict.measurement.query);
    // As psql prints one row: the names, a rule, the values.
    const cells = (line: string) => line.split("|").map((cell) => cell.trim());
    const [names, , values] = shown.trimEnd().split("\n");
    assert.deepEqual(cells(names!), fields.map((field) => field.name));
    assert.deepEqual(cells(values!), fields.map((field) => String(rows[0]![field.name])));
    // And they are the verdict's own numbers, which the file above states.
    const { total, orphans, hits } = verdict.measurement.numbers;
    assert.deepEqual([rows[0]!.total, rows[0]!.orphans, String(hits)], [String(total), String(orphans), String(total! - orphans!)]);
  } finally {
    await client.end();
  }
});

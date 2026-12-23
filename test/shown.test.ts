// What the README and docs/how-it-works.md show is what dbtruth writes. The claims are the ones Claude Code wrote to context/claims.json on this
// database on 2026-12-22, asked the sentence the README gives for a reader with no API key; a run with --claims measures
// them, so anyone gets the same files, with no key and no agent.

import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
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

test("the lines and the README that docs/how-it-works.md shows are what a run prints and writes", { timeout: 60_000 }, async () => {
  const page = readFileSync(new URL("../docs/how-it-works.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const [, lines, readme] = /^## Output on the fixture$[\s\S]*?^```\n([\s\S]*?)^```$[\s\S]*?^```markdown\n([\s\S]*?)^```$/m.exec(page) ?? [];
  assert.ok(lines && readme, "the page shows no run");
  // The page names the claims as a clone of the repository holds them, so the run is started beside them.
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-shown-"));
  mkdirSync(join(cwd, "test", "fixtures"), { recursive: true });
  copyFileSync(CLAIMS, join(cwd, "test", "fixtures", "agent-claims.json"));
  const run = await command(["--url", FIXTURE_URL, "--claims", "test/fixtures/agent-claims.json"], {}, cwd);
  assert.equal(run.status, 2, run.stderr);
  const timeless = (text: string) => text.replace(/\b\d+\.\ds\b/g, "<time>");
  assert.equal(timeless(run.stderr), timeless(lines));
  assert.equal(readFileSync(join(cwd, "context", "README.md"), "utf8"), readme);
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

// ---------- without dbtruth, and with it (T12.12) ----------

/**
 * The questions of the comparison: the query each side of the table gives in short, whole, and the one change that a file
 * of the run makes in it. Neither the numbers nor the file's words are here: the page has them, and is compared with a run.
 */
const ASKED: Record<string, { sql: (words: string) => string; file: string; change: [from: string, to: string] }> = {
  "How many orders came from each country?": {
    sql: (join) => `SELECT sum(orders) FROM (SELECT c.country, count(*) AS orders FROM orders o ${join} c ON c.id = o.customer_id GROUP BY c.country) per_country`,
    file: "orders.md",
    change: ["JOIN", "LEFT JOIN"],
  },
  "How many orders are pending?": { sql: (where) => `SELECT count(*) FROM orders ${where}`, file: "orders.md", change: ["status", "lower(btrim(status))"] },
  "How many cars are in the fleet?": { sql: (from) => `SELECT count(*) ${from}`, file: "cars.md", change: ["cars", "vehicles"] },
};

test("each side of the README's comparison is what its query returns, and the two differ only by what a file of the run says", { timeout: 60_000 }, async () => {
  const table = /^## Without dbtruth, and with it$[\s\S]*?\n\n((?:\|.*\n)+)/m.exec(README)?.[1];
  assert.ok(table, "the README has no comparison");
  const rows = table.trimEnd().split("\n").slice(2).map((row) => {
    const [question = "", without = "", withIt = ""] = row.slice(2, -2).split(" | ");
    return { question, without, withIt };
  });
  const asked = rows.filter(({ question }) => question in ASKED);
  assert.deepEqual(asked.map(({ question }) => question), Object.keys(ASKED), "the page asks each question once");
  const { cwd } = await shownRun();
  const client = new pg.Client({ connectionString: FIXTURE_URL });
  await client.connect();
  try {
    const answer = async (query: string) => Number(Object.values((await client.query<Record<string, string>>(query)).rows[0]!)[0]);
    for (const { question, without, withIt } of asked) {
      const { sql, file, change: [from, to] } = ASKED[question]!;
      // The words of the query in a code span, and the number it answers with in bold.
      const [, words = ""] = /`([^`]+)`/.exec(without) ?? [];
      assert.ok(words.includes(from), `${question}: no query without dbtruth in "${without}"`);
      const [wrong, right] = [await answer(sql(words)), await answer(sql(words.replace(from, to)))];
      const shown = [without, withIt].map((cell) => Number(/\*\*(\d+)\*\*/.exec(cell)?.[1]));
      assert.deepEqual(shown, [wrong, right], question);
      assert.notEqual(wrong, right, `${question}: the two sides are the same`);
      // The file by its name in a code span, and what it says in italics: words the run wrote, which name the change.
      const [, named, quote = ""] = /^`([^`]+)` says \*([^*]+)\*/.exec(withIt) ?? [];
      assert.equal(named, file, question);
      assert.ok(quote.includes(to), `${question}: "${quote}" does not name ${to}`);
      assert.ok(readFileSync(join(cwd, "context", "tables", file), "utf8").includes(quote), `${file} does not say "${quote}"`);
      // Any other number in a cell is how many rows the two sides differ by.
      for (const cell of [without, withIt]) {
        const others = [...cell.replace(/`[^`]*`/g, "").matchAll(/(?<!\*)\b(\d+)\b(?!\*)/g)].map((m) => Number(m[1]));
        assert.deepEqual(others, others.map(() => right - wrong), `${question}: ${cell}`);
      }
    }
  } finally {
    await client.end();
  }
});

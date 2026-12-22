// Which columns are dates and timestamps: those whose type is one or is a domain over one, whatever the domain is called.
// Each test makes its types and tables in a copy of the fixture and runs the command line as a user does.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Extract, Verdict } from "../src/schemas.js";
import { copyOfFixture } from "./copies.js";
import { command } from "./local.js";

const LIMIT = { timeout: 60_000 };
/** More rows than a categorical column has values, so that every column below is hidden. */
const ROWS = 60;

/**
 * readings: domains named like a time that are none. visits: domains over dates and timestamps, named like one or not;
 * its rows are of 2019 and 2020, so it is dead by age.
 */
const TABLES = `
  CREATE SCHEMA timestamps;
  CREATE DOMAIN timestamp_ms AS bigint;
  CREATE DOMAIN timestamp_text AS text;
  CREATE DOMAIN timestamp_days AS date[];
  CREATE DOMAIN timestamps.code AS integer;
  CREATE DOMAIN timestamp_utc AS timestamp with time zone;
  CREATE DOMAIN moment AS timestamp_utc CHECK (VALUE > '1970-01-01');
  CREATE DOMAIN day AS date;
  CREATE TABLE readings (at timestamp_ms, label timestamp_text, days timestamp_days, code timestamps.code, moments moment[]);
  INSERT INTO readings SELECT 1546300800000 + g, 'reading ' || g, ARRAY[date '2019-01-01' + g], g, ARRAY[timestamp '2019-01-01' + g * interval '1 day']::moment[] FROM generate_series(1, ${ROWS}) g;
  CREATE TABLE visits (utc timestamp_utc, seen moment, born day, plain timestamp(3) without time zone);
  INSERT INTO visits SELECT t, t, t, t FROM (SELECT timestamp '2019-06-01 12:00' + g * interval '7 days' AS t FROM generate_series(1, ${ROWS}) g) s`;

const dead = (table: string) => ({ kind: "dead_table", tables: [table], detail: "old" });

/** What a run sends of a table, in the request the command line writes. */
async function sentOf(url: string, table: string, args: string[] = []) {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-times-"));
  const run = await command(["--url", url, "--dry-run", "request.json", ...args], {}, cwd);
  assert.equal(run.status, 0, run.stderr);
  const { messages } = JSON.parse(readFileSync(join(cwd, "request.json"), "utf8")) as { messages: { content: string }[] };
  return (JSON.parse(messages[0]!.content) as Extract).tables.find((t) => t.name === table) ?? assert.fail(`${table} was not sent`);
}

/** The verdict on the suspicion that a table is dead. */
async function deadVerdict(url: string, table: string, args: string[] = []): Promise<Verdict> {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-times-"));
  writeFileSync(join(cwd, "claims.json"), JSON.stringify({ suspicions: [dead(table)] }));
  const run = await command(["--url", url, "--claims", "claims.json", ...args], {}, cwd);
  assert.notEqual(run.status, 1, run.stderr);
  const { verdicts } = JSON.parse(readFileSync(join(cwd, "context", "snapshot.json"), "utf8")) as { verdicts: Record<string, Verdict> };
  return verdicts[`suspicion:dead_table:${table}`] ?? assert.fail("no verdict");
}

test("A1 a domain named like a timestamp over another type is measured as that type, and its table with it", LIMIT, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql(TABLES);
  const readings = await sentOf(copy.url, "readings");
  assert.equal(readings.unmeasured, undefined);
  assert.deepEqual(
    readings.columns.map((c) => [c.name, c.type, c.distinct, c.years, c.dated]),
    [["at", "timestamp_ms"], ["label", "timestamp_text"], ["days", "timestamp_days"], ["code", "timestamps.code"], ["moments", "moment[]"]].map(([name, type]) => [name, type, ROWS, undefined, undefined]),
  );
  const { status, skipped, measurement } = await deadVerdict(copy.url, "readings");
  assert.deepEqual([status, skipped, measurement.numbers], ["rejected", undefined, { exact: 1, count: ROWS }], "counted, and dated by nothing");
});

test("A2 a domain over a date or a timestamp is one, whatever it is called: it has a year range and ages its table", LIMIT, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql(TABLES);
  const visits = await sentOf(copy.url, "visits");
  assert.deepEqual(
    visits.columns.map((c) => [c.name, c.type, c.years, c.dated]),
    [
      ["utc", "timestamp_utc", [2019, 2020], true],
      ["seen", "moment", [2019, 2020], true],
      ["born", "day", [2019, 2020], true],
      ["plain", "timestamp(3) without time zone", [2019, 2020], undefined],
    ],
  );
  // By the domains alone, each on its own.
  for (const column of ["utc", "seen", "born"]) {
    const others = ["utc", "seen", "born", "plain"].filter((c) => c !== column).flatMap((c) => ["--hide", `visits.${c}`]);
    const { status, measurement } = await deadVerdict(copy.url, "visits", others);
    assert.equal(status, "confirmed", column);
    assert.ok(measurement.numbers.ageDays! > 365, `${column}: ${JSON.stringify(measurement.numbers)}`);
    assert.ok(measurement.query.includes(`max("${column}")`), measurement.query);
  }
});

test("a column --hide names has no year range and dates no table, though its type is a domain over a timestamp", LIMIT, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql(TABLES);
  const hide = ["utc", "seen", "born", "plain"].flatMap((c) => ["--hide", `visits.${c}`]);
  const visits = await sentOf(copy.url, "visits", hide);
  assert.deepEqual(visits.columns.map((c) => c.years), [undefined, undefined, undefined, undefined]);
  const { measurement } = await deadVerdict(copy.url, "visits", hide);
  assert.deepEqual(measurement.numbers, { exact: 1, count: ROWS });
});

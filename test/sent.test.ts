// What a full run sends to the Anthropic API, read where it arrives: the CLI run as a user runs it, against a stand-in
// for the API on a local port that records every request. Needs the fixture database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { command, fakeApi, type ApiRequest } from "./local.js";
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

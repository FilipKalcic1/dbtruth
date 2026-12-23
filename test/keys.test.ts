// Which declared keys a run may show: those whose type can hold no text, whatever the type is called. Each test makes its
// types and tables in a copy of the fixture, runs the command line as a user does, and reads what it wrote.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Extract, Verdict } from "../src/schemas.js";
import { copyOfFixture, ONE_SPELLING } from "./copies.js";
import { command } from "./local.js";

const LIMIT = { timeout: 60_000 };
/** The canary, as an ltree label may spell it, and in hex, as bytea is printed. */
const CANARY = /canary[-_]pii|63616e6172792d706969/i;
/** What extract calls a column whose type can hold no text, in its own code only. */
const MARK = /non_?text/i;
/** More rows than a categorical column has values, so that only the rule on declared keys can show these. */
const ROWS = 60;

/** The types the tables below are keyed by, besides Postgres's own; citext outside the search path, as Supabase installs it. */
const TYPES = `
  CREATE SCHEMA extensions;
  CREATE EXTENSION citext SCHEMA extensions;
  CREATE EXTENSION hstore;
  CREATE EXTENSION ltree;
  CREATE DOMAIN email_address AS text CHECK (VALUE <> '');
  CREATE DOMAIN work_email AS email_address;
  CREATE DOMAIN short_name AS character varying(80);
  CREATE DOMAIN handle AS extensions.citext;
  CREATE DOMAIN profile AS jsonb;
  CREATE DOMAIN digest AS bytea;
  CREATE DOMAIN labels AS text[];
  CREATE TYPE person AS (name text, born date);
  CREATE TYPE textrange AS RANGE (subtype = text);
  CREATE TYPE plan AS ENUM ('free', 'pro');
  CREATE DOMAIN paid_plan AS plan;
  CREATE DOMAIN order_number AS bigint;
  CREATE DOMAIN user_id AS uuid;
  CREATE DOMAIN admin_id AS user_id;
  CREATE DOMAIN birthday AS date`;

/** A type a key can have, as the catalog prints it, and its g-th value. */
type Keyed = [type: string, value: string];

/** Types that can hold text, each value holding the canary where there is room for it. */
const HOLD_TEXT: Keyed[] = [
  ["text", "'canary-pii-' || g"],
  ["character varying(40)", "'canary-pii-' || g"],
  ["character(40)", "'canary-pii-' || g"],
  ["name", "('canary-pii-' || g)::name"],
  ['"char"', 'chr(32 + g)::"char"'],
  ["email_address", "'canary-pii-' || g"],
  ["work_email", "'canary-pii-' || g"],
  ["short_name", "'canary-pii-' || g"],
  ["extensions.citext", "('canary-pii-' || g)::extensions.citext"],
  ["handle", "('canary-pii-' || g)::extensions.citext"],
  ["jsonb", "to_jsonb('canary-pii-' || g)"],
  ["profile", "to_jsonb('canary-pii-' || g)"],
  ["bytea", "convert_to('canary-pii-' || g, 'UTF8')"],
  ["digest", "convert_to('canary-pii-' || g, 'UTF8')"],
  ["hstore", "hstore('email', 'canary-pii-' || g)"],
  ["ltree", "('canary_pii_' || g)::ltree"],
  ["tsvector", "('canary_pii_' || g)::tsvector"],
  ["text[]", "ARRAY['canary-pii-' || g]"],
  ["email_address[]", "ARRAY['canary-pii-' || g]::email_address[]"],
  ["labels", "ARRAY['canary-pii-' || g]"],
  ["person", "ROW('canary-pii-' || g, NULL)::person"],
  // A number that prints as the name of a relation, where it has one.
  ["regclass", "(1000000 + g)::regclass"],
  ["textrange", "textrange('canary-pii-' || g, NULL)"],
  // These two hold none, but an array's or a range's own entry in the catalog does not say what it is of.
  ["integer[]", "ARRAY[g]"],
  ["daterange", "daterange(date '2024-01-01' + g, NULL)"],
];

/** Types that can hold no text, and domains over them. */
const HOLD_NONE: Keyed[] = [
  ["smallint", "g::smallint"],
  ["integer", "g"],
  ["bigint", "g::bigint"],
  ["numeric(10,2)", "g + 0.5"],
  ["real", "g::real"],
  ["double precision", "g::double precision"],
  ["money", "g::money"],
  ["oid", "g::oid"],
  ["uuid", "md5(g::text)::uuid"],
  ["date", "date '2024-01-01' + g"],
  ["time without time zone", "time '00:00' + g * interval '1 minute'"],
  ["time with time zone", "time with time zone '00:00+00' + g * interval '1 minute'"],
  ["timestamp without time zone", "timestamp '2024-01-01' + g * interval '1 day'"],
  ["timestamp with time zone", "timestamp with time zone '2024-01-01 00:00+00' + g * interval '1 day'"],
  ["interval", "g * interval '1 day'"],
  ["boolean", "g % 2 = 0"],
  ["plan", "(ARRAY['free', 'pro'])[1 + g % 2]::plan"],
  ["inet", "inet '10.0.0.0' + g"],
  ["cidr", "('10.0.' || g || '.0/24')::cidr"],
  ["macaddr", "('08:00:2b:01:02:' || lpad(to_hex(g), 2, '0'))::macaddr"],
  ["macaddr8", "('08:00:2b:01:02:03:04:' || lpad(to_hex(g), 2, '0'))::macaddr8"],
  ["bit(8)", "g::bit(8)"],
  ["bit varying(8)", "g::bit(8)::bit varying(8)"],
  ["order_number", "g::bigint"],
  ["admin_id", "md5(g::text)::uuid"],
  ["birthday", "date '2024-01-01' + g"],
];

/**
 * For each type a table keyed by it, k0, k1, ..., and one whose declared foreign key of that type points at it, k0_ref,
 * ... Each table here has a column of ones, which is shown: of a table with none that is, no sample row is sent.
 */
const keyedBy = (types: Keyed[]) =>
  types
    .map(
      ([type, value], i) => `
        CREATE TABLE k${i} (key ${type} PRIMARY KEY, one integer NOT NULL DEFAULT 1);
        INSERT INTO k${i} SELECT DISTINCT ${value} FROM generate_series(1, ${ROWS}) g;
        CREATE TABLE k${i}_ref (id integer PRIMARY KEY, key ${type} NOT NULL REFERENCES k${i}, one integer NOT NULL DEFAULT 1);
        INSERT INTO k${i}_ref SELECT g, ${value} FROM generate_series(1, ${ROWS}) g`,
    )
    .join(";");

/** What a run of the command line on url would send first, with the arguments given: the request's body, and the extract in it. */
async function request(url: string, args: string[]): Promise<{ body: string; column: (table: string, name: string) => { facts: Extract["tables"][number]["columns"][number]; cells: unknown[] } }> {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-keys-"));
  const run = await command(["--url", url, "--dry-run", ...args], {}, cwd);
  assert.equal(run.status, 0, run.stderr);
  const body = readFileSync(join(cwd, "context", "dry-run-payload.json"), "utf8");
  const { tables } = JSON.parse((JSON.parse(body) as { messages: { content: string }[] }).messages[0]!.content) as Extract;
  const column = (name: string, columnName: string) => {
    const table = tables.find((t) => t.name === name)!;
    assert.ok(table.samples.length > 0, `${name} has no sample row: ${table.unmeasured ?? "no column of it is shown"}`);
    return { facts: table.columns.find((c) => c.name === columnName)!, cells: table.samples.map((row) => row[columnName]) };
  };
  return { body, column };
}

test("A1 with --with-samples no value of a declared key whose type can hold text is sent, whatever the type is called", LIMIT, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql(TYPES);
  await copy.sql(keyedBy(HOLD_TEXT));
  const sent = await request(copy.url, ["--with-samples"]);
  const keys = HOLD_TEXT.flatMap(([type], i) => [`k${i}`, `k${i}_ref`].map((table) => ({ table, type, ...sent.column(table, "key") })));
  const shown = keys.filter(({ facts, cells }) => facts.visible || cells.some((cell) => cell !== "[hidden]"));
  assert.deepEqual(shown.map(({ table, type, cells }) => `${table}, keyed by ${type}: ${JSON.stringify(cells[0])}`), [], "no such key is shown");
  assert.doesNotMatch(sent.body, CANARY);
  for (const { table, type, facts } of keys) {
    assert.deepEqual([facts.type, facts.nullRate, facts.distinct, facts.maxLength > 0, facts.values], [type, 0, ROWS, true, undefined], `${table}: what is not a value is told as before`);
  }
});

test("A2 with --with-samples a declared key whose type can hold no text is shown, and so is one typed as a domain over such a type", LIMIT, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql(TYPES);
  await copy.sql(keyedBy(HOLD_NONE));
  // A primary key only: Postgres takes no foreign key typed as a domain over an enum.
  await copy.sql("CREATE TABLE prices (key paid_plan PRIMARY KEY, one integer NOT NULL DEFAULT 1); INSERT INTO prices VALUES ('free'), ('pro')");
  const sent = await request(copy.url, ["--with-samples"]);
  const tables = HOLD_NONE.flatMap(([type], i) => [[`k${i}`, type], [`k${i}_ref`, type]]);
  const keys = ([...tables, ["prices", "paid_plan"]] as [string, string][]).map(([table, type]) => ({ table, type, ...sent.column(table, "key") }));
  const hidden = keys.filter(({ facts, cells }) => !facts.visible || cells.some((cell) => cell === null || cell === "[hidden]"));
  assert.deepEqual(hidden.map(({ table, type }) => `${table}, keyed by ${type}`), [], "every such key is shown");
  assert.deepEqual(keys.map(({ facts }) => facts.type), keys.map(({ type }) => type), "each table is keyed by the type it stands for");
  assert.doesNotMatch(sent.body, MARK, "extract's own mark on a column is not sent");
});

test("a key over two columns is judged column by column, one hidden for its type by its values as any column is, and --hide wins over --reveal", LIMIT, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql(TYPES);
  await copy.sql(`
    CREATE TABLE visits (visitor email_address, day date, one integer NOT NULL DEFAULT 1, PRIMARY KEY (visitor, day));
    INSERT INTO visits SELECT 'canary-pii-' || g, date '2024-01-01' + g FROM generate_series(1, ${ROWS}) g;
    CREATE TABLE regions (code short_name PRIMARY KEY, one integer NOT NULL DEFAULT 1);
    INSERT INTO regions VALUES ('north'), ('south'), ('east');
    CREATE TABLE shops (id integer PRIMARY KEY, region short_name NOT NULL REFERENCES regions);
    INSERT INTO shops SELECT g, (ARRAY['north', 'south', 'east'])[1 + g % 3] FROM generate_series(1, ${ROWS}) g`);
  const sent = await request(copy.url, ["--with-samples"]);
  assert.deepEqual([sent.column("visits", "visitor").facts.visible, sent.column("visits", "day").facts.visible], [false, true], "each column of the key by its own type");
  assert.equal(sent.column("regions", "code").facts.visible, false, "three codes on three rows: nothing repeats");
  const region = sent.column("shops", "region").facts;
  assert.deepEqual([region.visible, [...(region.values ?? [])].sort()], [true, ["east", "north", "south"]], "the same three over 60 rows: categorical by its values, as any column");
  assert.doesNotMatch(sent.body, CANARY);

  const revealed = (await request(copy.url, ["--with-samples", "--reveal", "visits.visitor"])).column("visits", "visitor");
  assert.equal(revealed.facts.visible, true);
  assert.ok(revealed.cells.every((cell) => /^canary-pii-\d+$/.test(String(cell))), "--reveal shows it");
  const both = await request(copy.url, ["--with-samples", "--reveal", "visits.visitor", "--hide", "visits.visitor"]);
  assert.equal(both.column("visits", "visitor").facts.visible, false);
  assert.doesNotMatch(both.body, CANARY, "--hide wins");
});

test("A3 a run given guesses at the value of a key whose type can hold text measures none, and says the same of one that exists and one that does not", LIMIT, async (t) => {
  const copy = await copyOfFixture(t);
  await copy.sql(TYPES);
  // Few and short, as the values of a column a condition may name are; each on one row, so not categorical.
  await copy.sql(`
    CREATE TABLE teams (id integer PRIMARY KEY);
    INSERT INTO teams SELECT generate_series(1, 5);
    CREATE TABLE members (email email_address PRIMARY KEY, team integer NOT NULL REFERENCES teams);
    INSERT INTO members SELECT 'person' || g || '@canary-pii.example', 1 + g % 5 FROM generate_series(1, 20) g`);
  await copy.sql(ONE_SPELLING);
  const guesses = ["person7@canary-pii.example", "nobody@canary-pii.example"];
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-keys-"));
  const guessed = guesses.map((equals) => ({
    from: { table: "members", column: "team" },
    to: { table: "teams", column: "id" },
    when: { column: "email", equals },
    basis: "inferred",
    confidence: 0.5,
    reason: "a guess",
  }));
  writeFileSync(join(cwd, "guesses.json"), JSON.stringify({ relationships: guessed }));
  const run = await command(["--url", copy.url, "--claims", "guesses.json"], {}, cwd);
  assert.equal(run.status, 0, run.stderr);
  const snapshot = readFileSync(join(cwd, "context", "snapshot.json"), "utf8");
  const { verdicts } = JSON.parse(snapshot) as { verdicts: Record<string, Verdict> };
  const [exists, invented] = guesses.map((guess) => verdicts[`relationship:members.team->teams.id[email=${guess}]`]);
  assert.deepEqual([exists?.status, exists?.skipped, exists?.measurement.numbers], ["unverifiable", "members.email is not categorical, so no condition on it is measured", {}]);
  assert.deepEqual(exists, invented, "the answer does not tell which address a member has");
  assert.doesNotMatch(snapshot, MARK, "extract's own mark on a column is not written");
});

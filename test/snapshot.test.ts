import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../src/config.js";
import type { Catalog } from "../src/extract.js";
import { relationshipId, suspicionId, type CatalogRelation, type Claims, type Snapshot, type TableFacts, type Verdict, type Verified } from "../src/schemas.js";
import { parseSnapshot, printedSince16, readSnapshot, schemaOf, serialize, toSnapshot } from "../src/snapshot.js";
import { fixtureViews, SHAPES, type PrintedBy } from "./viewdefs.js";

const FILE = "context/snapshot.json";
const meta = { toolVersion: "0.2.0", serverVersionNum: 160004 };

const relation = (name: string, columns: [string, string][] = [["id", "integer"]]): CatalogRelation => ({
  name,
  schema: "public",
  kind: "table",
  primaryKey: ["id"],
  foreignKeys: [],
  columns: columns.map(([column, type]) => ({ name: column, type, nullable: false })),
});

const verdict = (status: Verdict["status"]): Verdict => ({ status, measurement: { query: "SELECT 1", numbers: { hit: 1 } } });

/** Verified over the given claims, each with a verdict, and the given relations examined. */
function verifiedOf(claims: Partial<Claims>, tables: TableFacts[] = []): Verified {
  const all: Claims = { entities: [], tables: [], relationships: [], suspicions: [], questions: [], ...claims };
  const ids = [...all.relationships.map(relationshipId), ...all.suspicions.map(suspicionId)];
  return { version: 1, database: "shop", relations: "", claims: all, verdicts: Object.fromEntries(ids.map((id) => [id, verdict("confirmed")])), fitsInContext: true, tables };
}

const facts = (name: string, categorical: Record<string, unknown[]> = {}): TableFacts => ({ name, kind: "table", rowEstimate: 10, primaryKey: ["id"], categorical });

const joins = (...pairs: [string, string][]): Claims["relationships"] =>
  pairs.map(([from, to]) => ({ from: { table: from, column: `${to}_id` }, to: { table: to, column: "id" }, basis: "inferred", confidence: 0.5, reason: "name" }));

/** A snapshot as the full run writes it, read back as plain JSON so a test can spoil one value of a copy. */
const valid = JSON.parse(serialize(toSnapshot(verifiedOf({ relationships: joins(["orders", "customers"]) }), [relation("orders")], config, meta))) as Snapshot;
const JOIN = "relationship:orders.customers_id->customers.id";

test("serialize writes sorted keys at every level, two-space indent and a final newline", () => {
  // Keys in no particular order at every level: the file has one spelling whatever order they were built in.
  const snapshot: Snapshot = {
    verdicts: { "suspicion:dead_table:cars": { skipped: "no rows", measurement: { numbers: { exact: 1, count: 0 }, query: "SELECT count(*) FROM cars" }, status: "confirmed" } },
    tool: "dbtruth",
    snapshot: 1,
    schema: { relations: [{ schema: "public", name: "cars", kind: "table", columns: [["id", "integer"]], examined: false }], fingerprint: "sha256:00" },
    serverVersionNum: 160004,
    toolVersion: "0.2.0",
    measuredWith: {
      staleAfterDays: 90,
      sampleSeed: 1,
      sampleRows: 50000,
      sampleOversample: 3,
      pilotPages: 100,
      join: { confirmed: 0.95, broken: 0.5 },
      duplicateOverlap: 0.7,
      categoricalMaxValueLength: 30,
      categoricalMaxDistinct: 50,
    },
    database: "shop",
    claims: { tables: [], suspicions: [{ tables: ["cars"], kind: "dead_table", detail: "empty" }], relationships: [], questions: [], entities: [] },
  };
  assert.equal(
    serialize(snapshot),
    `{
  "claims": {
    "entities": [],
    "questions": [],
    "relationships": [],
    "suspicions": [
      {
        "detail": "empty",
        "kind": "dead_table",
        "tables": [
          "cars"
        ]
      }
    ],
    "tables": []
  },
  "database": "shop",
  "measuredWith": {
    "categoricalMaxDistinct": 50,
    "categoricalMaxValueLength": 30,
    "duplicateOverlap": 0.7,
    "join": {
      "broken": 0.5,
      "confirmed": 0.95
    },
    "pilotPages": 100,
    "sampleOversample": 3,
    "sampleRows": 50000,
    "sampleSeed": 1,
    "staleAfterDays": 90
  },
  "schema": {
    "fingerprint": "sha256:00",
    "relations": [
      {
        "columns": [
          [
            "id",
            "integer"
          ]
        ],
        "examined": false,
        "kind": "table",
        "name": "cars",
        "schema": "public"
      }
    ]
  },
  "serverVersionNum": 160004,
  "snapshot": 1,
  "tool": "dbtruth",
  "toolVersion": "0.2.0",
  "verdicts": {
    "suspicion:dead_table:cars": {
      "measurement": {
        "numbers": {
          "count": 0,
          "exact": 1
        },
        "query": "SELECT count(*) FROM cars"
      },
      "skipped": "no rows",
      "status": "confirmed"
    }
  }
}
`,
  );
});

test("claims and relations are ordered by code units, whatever their order", () => {
  // Upper case before lower, and a letter with a diacritic after both: the order of UTF-16 code units, never a locale's.
  const names = ["b", "ä", "B", "a", "Z"];
  const inOrder = ["B", "Z", "a", "b", "ä"];
  const claims: Claims = {
    entities: [
      ...names.map((name) => ({ name, primaryTable: name, referencedIn: [], basis: "inferred" as const, confidence: 0.5, reason: "r" })),
      // Two entities of one name: the tie goes by their whole text.
      { name: "a", primaryTable: "Z", referencedIn: [], basis: "inferred", confidence: 0.5, reason: "r" },
    ],
    tables: names.map((name) => ({ name, purpose: "p", grain: "g", basis: "inferred", confidence: 0.5, notes: ["second", "first"] })),
    relationships: joins(["b", "a"], ["ä", "a"], ["B", "a"], ["a", "b"], ["Z", "a"]),
    suspicions: names.map((name) => ({ kind: "dead_table", tables: [name, "a"], detail: "d" })),
    questions: names,
  };
  const reversed = Object.fromEntries(Object.entries(claims).map(([key, list]) => [key, [...list].reverse()])) as Claims;
  const text = serialize(toSnapshot(verifiedOf(claims), names.map((name) => relation(name)), config, meta));
  const parsed = JSON.parse(text) as Snapshot;

  assert.deepEqual(parsed.schema.relations.map((r) => r.name), inOrder);
  assert.deepEqual(parsed.claims.entities.map((e) => e.name), ["B", "Z", "a", "a", "b", "ä"]);
  assert.deepEqual(parsed.claims.tables.map((t) => t.name), inOrder);
  assert.deepEqual(parsed.claims.relationships.map((r) => r.from.table), inOrder);
  assert.deepEqual(parsed.claims.suspicions.map((s) => s.tables[0]), inOrder);
  assert.deepEqual(parsed.claims.questions, inOrder);
  assert.deepEqual(parsed.claims.tables[0]!.notes, ["second", "first"], "an array inside a claim keeps its order");
  assert.deepEqual(parsed.claims.suspicions[0]!.tables, ["B", "a"]);
  assert.equal(serialize(toSnapshot(verifiedOf(reversed), [...names].reverse().map((name) => relation(name)), config, meta)), text, "the same claims and relations in reverse give the same bytes");
});

test("claim text with newlines, quotes and non-ASCII characters survives serialize and parse", () => {
  const detail = 'first line\nsecond "quoted" \\ line\ttabbed — žluťoučký kůň \u{1F40E}';
  const text = serialize(toSnapshot(verifiedOf({ suspicions: [{ kind: "other", tables: ["orders"], detail }] }), [relation("orders")], config, meta));
  const parsed = parseSnapshot(text, FILE);
  if (typeof parsed === "string") assert.fail(parsed);
  assert.equal(parsed.claims.suspicions[0]!.detail, detail);
  assert.equal(serialize(parsed), text);
});

test("a condition survives serialize and parse, and branches are ordered by their ids", () => {
  const [unconditional] = joins(["orders", "customers"]);
  const branch = (equals: string) => ({ ...unconditional!, when: { column: "status", equals } });
  const written = (relationships: Claims["relationships"]) => serialize(toSnapshot(verifiedOf({ relationships }), [relation("orders")], config, meta));
  const text = written([branch("shipped"), unconditional!, branch("pending")]);
  const parsed = parseSnapshot(text, FILE);
  if (typeof parsed === "string") assert.fail(parsed);
  assert.deepEqual(parsed.claims.relationships.map(relationshipId), [JOIN, `${JOIN}[status=pending]`, `${JOIN}[status=shipped]`]);
  assert.deepEqual(parsed.claims.relationships.map((r) => r.when), [undefined, { column: "status", equals: "pending" }, { column: "status", equals: "shipped" }]);
  assert.equal(serialize(parsed), text);
  assert.equal(written([branch("pending"), branch("shipped"), unconditional!]), text, "in any order, the same bytes");
});

test("the table a verdict's numbers were measured over survives serialize and parse, and a verdict without one reads as before", () => {
  const duplicate = { kind: "duplicate_entity" as const, tables: ["products", "products_legacy"], detail: "same rows" };
  const id = suspicionId(duplicate);
  const written = (measurement: Verdict["measurement"]) => {
    const verified = { ...verifiedOf({ suspicions: [duplicate] }), verdicts: { [id]: { status: "confirmed" as const, measurement } } };
    const parsed = parseSnapshot(serialize(toSnapshot(verified, [relation("products"), relation("products_legacy")], config, meta)), FILE);
    if (typeof parsed === "string") assert.fail(parsed);
    return parsed.verdicts[id]!.measurement;
  };
  const numbers = { total: 80, matched: 70, sharedColumns: 5, overlap: 0.875 };
  assert.deepEqual(written({ query: "SELECT 1", numbers, over: "products" }), { query: "SELECT 1", numbers, over: "products" }, "the snapshot keeps whose rows the overlap is a share of");
  assert.deepEqual(written({ query: "SELECT 1", numbers }), { query: "SELECT 1", numbers }, "one written before the field existed parses, without it");
  // And why a part of a join's measurement is not there, so that whoever reads the file does not take it for clean.
  const partly = { query: "SELECT 1", numbers: { hit: 1 }, fanOutSkipped: "canceling statement due to statement timeout", weighingSkipped: "time budget exhausted" };
  assert.deepEqual(written(partly), partly);
});

test("the fingerprint is sha256 of the schema only", () => {
  const catalog: Catalog = [
    { ...relation("orders", [["id", "integer"], ["customer_id", "integer"]]), size: { oid: 1, estimate: 500, pages: 4 } },
    { ...relation("customers"), comment: "people", size: { oid: 2, estimate: 250, pages: 2 } },
  ];
  const { fingerprint } = schemaOf(catalog);
  assert.match(fingerprint, /^sha256:[0-9a-f]{64}$/);
  assert.equal(schemaOf([...catalog].reverse()).fingerprint, fingerprint, "any relation order");
  assert.equal(schemaOf(catalog.map((r) => ({ ...r, size: { estimate: -1, pages: 900 } }))).fingerprint, fingerprint, "any size");

  const [orders, customers] = catalog as [Catalog[number], Catalog[number]];
  const changed = {
    "a column added": [{ ...orders, columns: [...orders.columns, { name: "note", type: "text", nullable: true }] }, customers],
    "a type changed": [{ ...orders, columns: orders.columns.map((c) => (c.name === "customer_id" ? { ...c, type: "bigint" } : c)) }, customers],
    "a comment changed": [orders, { ...customers, comment: "customers" }],
  };
  for (const [what, relations] of Object.entries(changed)) assert.notEqual(schemaOf(relations).fingerprint, fingerprint, what);
});

/** The shapes whose definition as `from` printed it, rewritten, is not what `to` printed for the same view. */
const unlike = (from: PrintedBy, to: PrintedBy) =>
  SHAPES.filter(({ printed }) => printed[from] !== undefined && printed[to] !== undefined && printedSince16(printed[from]) !== printed[to]).map((s) => s.name);

test("a definition printed by Postgres 16 or later is not rewritten", () => {
  for (const by of ["16", "18", "12 restored into 16", "14 restored into 16"] as const) assert.deepEqual(unlike(by, by), [], `printed by ${by}`);
});

test("a definition printed before Postgres 16 is rewritten as 16 prints the view: always after an upgrade, and built apart but for two differences", () => {
  // The measurement itself: every view whose top level reads one relation printed otherwise on 14 than on 16, and
  // 16 and 18 printed every view alike.
  const differ = SHAPES.filter(({ printed }) => printed["14"] !== printed["16"]).map((s) => s.name);
  assert.equal(differ.length, 42, "the fixture's two views and 40 of the 49 shapes");
  assert.deepEqual(SHAPES.filter(({ printed }) => printed["16"] !== printed["18"]), []);

  // A view carried over by a dump of 12 or 14, as pg_upgrade carries it: what 16 prints.
  assert.deepEqual(unlike("14", "14 restored into 16"), [], "upgraded from 14");
  assert.deepEqual(unlike("12", "12 restored into 16"), [], "upgraded from 12");
  // Built apart from the same SQL, two differences stay. A view made before 16 reads a table named old or new under
  // the alias old_1 or new_1, since its stored query holds placeholders of those names; and 14 keeps the SQL-standard
  // syntax of TRIM, SUBSTRING, POSITION, OVERLAY, AT TIME ZONE and EXTRACT, where 12 prints the function each calls
  // (for EXTRACT another function, of another type), and 12 calls another function for SIMILAR TO.
  assert.deepEqual(unlike("14", "16"), ["v24_new", "v25_old"], "built apart on 14 and on 16");
  assert.deepEqual(unlike("14", "18"), ["v24_new", "v25_old"], "built apart on 14 and on 18");
  assert.deepEqual(unlike("12", "16"), ["v18_sql_syntax", "v19_extract", "v20_operators", "v24_new", "v25_old"], "built apart on 12 and on 16");
});

test("the fixture's views give one fingerprint whichever Postgres printed them, and another once a filter changes", () => {
  const as16 = schemaOf(fixtureViews("16")).fingerprint;
  for (const by of ["12", "14", "18"] as const) assert.equal(schemaOf(fixtureViews(by)).fingerprint, as16, `printed by ${by}`);
  // The same columns, another meaning: the definition is part of the schema.
  const pending = (definition: string) => definition.replace("'shipped'", "'pending'");
  for (const by of ["14", "16"] as const) assert.notEqual(schemaOf(fixtureViews(by, pending)).fingerprint, as16, `redefined, printed by ${by}`);
});

test("toSnapshot lists every catalog relation, marks those not examined, and carries no categorical value", () => {
  const claims = { relationships: joins(["orders", "customers"]), suspicions: [{ kind: "dead_table" as const, tables: ["events"], detail: "old" }] };
  const verified = verifiedOf(claims, [facts("orders", { status: ["canary-pii-shipped"] }), facts("customers")]);
  const snapshot = toSnapshot(verified, ["orders", "customers", "events", "audit"].map((name) => relation(name)), { ...config, sampleRows: 1234 }, meta);

  assert.deepEqual(
    snapshot.schema.relations.map((r) => [r.name, r.examined]),
    [["audit", false], ["customers", undefined], ["events", false], ["orders", undefined]],
    "skipped over budget or dropped to fit the model: in the catalog, not in Verified",
  );
  assert.deepEqual(snapshot.schema.relations[0], { name: "audit", schema: "public", kind: "table", columns: [["id", "integer"]], examined: false });
  assert.doesNotMatch(serialize(snapshot), /canary-pii/);
  assert.deepEqual(snapshot.claims, verified.claims);
  assert.deepEqual(snapshot.verdicts, verified.verdicts);
  assert.deepEqual(
    [snapshot.snapshot, snapshot.tool, snapshot.toolVersion, snapshot.database, snapshot.serverVersionNum],
    [1, "dbtruth", "0.2.0", "shop", 160004],
  );
  assert.deepEqual(snapshot.measuredWith, {
    sampleRows: 1234,
    sampleOversample: config.sampleOversample,
    sampleSeed: config.sampleSeed,
    pilotPages: config.pilotPages,
    join: config.join,
    staleAfterDays: config.staleAfterDays,
    duplicateOverlap: config.duplicateOverlap,
    categoricalMaxDistinct: config.categoricalMaxDistinct,
    categoricalMaxValueLength: config.categoricalMaxValueLength,
    categoricalMinRowsPerValue: config.categoricalMinRowsPerValue,
    denseKeyShare: config.denseKeyShare,
    weakEvidenceMaxCandidates: config.weakEvidenceMaxCandidates,
    joinSampleMethod: "bernoulli",
  });
});

test("the snapshot records how a join's rows were sampled, refuses any other method, and reads one without it", () => {
  assert.equal(valid.measuredWith.joinSampleMethod, "bernoulli");
  const settings = (method: unknown) => parseSnapshot(JSON.stringify({ ...valid, measuredWith: { ...valid.measuredWith, joinSampleMethod: method } }), FILE);
  const system = settings("system");
  if (typeof system === "string") assert.fail(system);
  assert.equal(system.measuredWith.joinSampleMethod, "system");
  // The method becomes a word of SQL, and a pull request can edit the file.
  for (const method of ["SYSTEM (100); DROP TABLE orders; --", "BERNOULLI", 1]) {
    assert.match(String(settings(method)), new RegExp(`^${FILE} is not a dbtruth snapshot: measuredWith\\.joinSampleMethod: `), String(method));
  }
  // Written before it existed: check then samples a join's rows by whole pages, as that run did.
  const { joinSampleMethod: _method, ...before } = valid.measuredWith;
  const older = parseSnapshot(JSON.stringify({ ...valid, measuredWith: before }), FILE);
  if (typeof older === "string") assert.fail(older);
  assert.equal(older.measuredWith.joinSampleMethod, undefined);
});

test("the snapshot records denseKeyShare and weakEvidenceMaxCandidates, held to their flags' ranges, and reads one without them", () => {
  assert.deepEqual([valid.measuredWith.denseKeyShare, valid.measuredWith.weakEvidenceMaxCandidates], [0.9, 50]);
  const settings = (changed: Partial<Snapshot["measuredWith"]>) => parseSnapshot(JSON.stringify({ ...valid, measuredWith: { ...valid.measuredWith, ...changed } }), FILE);
  assert.equal(settings({ denseKeyShare: 1.5 }), `${FILE} is not a dbtruth snapshot: measuredWith: DBTRUTH_DENSE_KEY_SHARE / --dense-key-share: 1.5 is above the maximum 1`);
  assert.equal(settings({ weakEvidenceMaxCandidates: 2.5 }), `${FILE} is not a dbtruth snapshot: measuredWith: DBTRUTH_WEAK_EVIDENCE_MAX_CANDIDATES / --weak-evidence-max-candidates: 2.5 must be a whole number`);
  // Written before either existed: check then weighs with this run's.
  const { denseKeyShare: _share, weakEvidenceMaxCandidates: _cap, ...before } = valid.measuredWith;
  const older = parseSnapshot(JSON.stringify({ ...valid, measuredWith: before }), FILE);
  if (typeof older === "string") assert.fail(older);
  assert.deepEqual(older.measuredWith, before);
});

test("the snapshot records categoricalMinRowsPerValue, held to its flag's range, and reads one without it", () => {
  assert.equal(valid.measuredWith.categoricalMinRowsPerValue, 2);
  const settings = (changed: Partial<Snapshot["measuredWith"]>) => parseSnapshot(JSON.stringify({ ...valid, measuredWith: { ...valid.measuredWith, ...changed } }), FILE);
  assert.equal(settings({ categoricalMinRowsPerValue: 0.5 }), `${FILE} is not a dbtruth snapshot: measuredWith: DBTRUTH_CATEGORICAL_MIN_ROWS_PER_VALUE / --categorical-min-rows-per-value: 0.5 is below the minimum 1`);
  // Written before it existed, when one repeated value was enough: check then judges visibility with this run's rule.
  const { categoricalMinRowsPerValue: _rows, ...before } = valid.measuredWith;
  const older = parseSnapshot(JSON.stringify({ ...valid, measuredWith: before }), FILE);
  if (typeof older === "string") assert.fail(older);
  assert.deepEqual(older.measuredWith, before);
});

test("parseSnapshot refuses what is not a snapshot, each with its own sentence", () => {
  const refused = (value: unknown) => parseSnapshot(JSON.stringify(value), FILE);
  const { schema: _schema, ...withoutSchema } = valid;
  assert.equal(typeof refused(valid), "object", "unspoiled, it parses");
  assert.equal(
    parseSnapshot('{ "database": "canary-pii', FILE),
    `${FILE} is not valid JSON: run npx dbtruth and commit context/`,
    "the parser's message, which quotes the input, is left out",
  );
  assert.equal(refused({ ...valid, snapshot: 99 }), `${FILE} was written by a newer dbtruth (snapshot format 99); upgrade dbtruth to check it`);
  assert.equal(refused({ ...valid, snapshot: 0 }), `${FILE} is not a dbtruth snapshot: snapshot: Invalid input: expected 1`);
  assert.equal(refused({ ...valid, snapshot: "1" }), `${FILE} is not a dbtruth snapshot: snapshot: Invalid input: expected 1`);
  assert.equal(refused(withoutSchema), `${FILE} is not a dbtruth snapshot: schema: Invalid input: expected object, received undefined`);
  assert.match(
    String(refused({ ...valid, verdicts: { [JOIN]: { ...valid.verdicts[JOIN]!, status: "maybe" } } })),
    /^context\/snapshot\.json is not a dbtruth snapshot: verdicts\.relationship:orders\.customers_id->customers\.id\.status: /,
  );
  assert.match(
    String(refused({ ...valid, schema: { ...valid.schema, relations: [{ ...valid.schema.relations[0]!, columns: [["id"]] }] } })),
    /^context\/snapshot\.json is not a dbtruth snapshot: schema\.relations\.0\.columns\.0: /,
  );
  assert.equal(
    refused({ ...valid, measuredWith: { ...valid.measuredWith, sampleRows: "50000" } }),
    `${FILE} is not a dbtruth snapshot: measuredWith.sampleRows: Invalid input: expected number, received string`,
  );
  assert.equal(parseSnapshot("[]", FILE), `${FILE} is not a dbtruth snapshot: the top level: Invalid input: expected object, received array`);

  // A setting check would measure with is held to the range its flag is, and the join bands to their order.
  const settings = (changed: Partial<Snapshot["measuredWith"]>) => refused({ ...valid, measuredWith: { ...valid.measuredWith, ...changed } });
  assert.equal(settings({ sampleRows: 0 }), `${FILE} is not a dbtruth snapshot: measuredWith: DBTRUTH_SAMPLE_ROWS / --sample-rows: 0 is below the minimum 1`);
  assert.equal(settings({ pilotPages: 1.5 }), `${FILE} is not a dbtruth snapshot: measuredWith: DBTRUTH_PILOT_PAGES / --pilot-pages: 1.5 must be a whole number`);
  assert.equal(settings({ join: { confirmed: 0.5, broken: 0.9 } }), `${FILE} is not a dbtruth snapshot: measuredWith: join.broken (0.9) must not exceed join.confirmed (0.5)`);
  // No flag sets the oversampling; at 0 every sample would be LIMIT 0, and every claim on a sampled table empty.
  assert.equal(settings({ sampleOversample: 0 }), `${FILE} is not a dbtruth snapshot: measuredWith.sampleOversample: Too small: expected number to be >=1`);
  assert.equal(typeof settings({ sampleRows: 10 }), "object", "a sample smaller than the rows a run shows by default: check shows none");
});

test("forty thousand copies of one suspicion parse in under two seconds", () => {
  // Only a hand-edited file holds copies of one claim; their details are merged into one.
  const suspicions = Array.from({ length: 40_000 }, (_, i) => ({ kind: "other", tables: ["orders"], detail: `detail number ${i}` }));
  const text = JSON.stringify({ ...valid, claims: { ...valid.claims, suspicions } });
  const started = performance.now();
  const parsed = parseSnapshot(text, FILE);
  const ms = performance.now() - started;
  if (typeof parsed === "string") assert.fail(parsed);
  assert.equal(parsed.claims.suspicions.length, 1);
  assert.ok(ms < 2_000, `${Math.round(ms)} ms`);
});

test("readSnapshot refuses a missing file, a directory and a file over 10 MB before parsing", () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-snapshot-"));
  assert.equal(readSnapshot(cwd, FILE), `no ${FILE}: run npx dbtruth first`);
  mkdirSync(join(cwd, FILE), { recursive: true });
  assert.equal(readSnapshot(cwd, FILE), `${FILE} is not a file`);

  // A snapshot that parses, padded past the limit: only a check made before reading refuses it.
  const large = join("context", "large.json");
  const text = serialize(toSnapshot(verifiedOf({}), [relation("orders")], config, meta));
  writeFileSync(join(cwd, large), text + " ".repeat(11 * 1024 * 1024));
  assert.equal(readSnapshot(cwd, large), `${large} is larger than 10 MB, the most dbtruth reads`);
  writeFileSync(join(cwd, large), text);
  assert.equal(typeof readSnapshot(cwd, large), "object");
});

test("a claim stated twice in a snapshot parses to one claim", () => {
  const { claims } = valid;
  const twice = { ...valid, claims: { ...claims, relationships: [...claims.relationships, { ...claims.relationships[0]!, basis: "stated" }] } };
  const parsed = parseSnapshot(JSON.stringify(twice), FILE);
  if (typeof parsed === "string") assert.fail(parsed);
  assert.deepEqual(parsed.claims.relationships.map((r) => [relationshipId(r), r.basis]), [[JOIN, "stated"]]);
});

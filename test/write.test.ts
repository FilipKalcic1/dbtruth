import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../src/config.js";
import { createModel } from "../src/model.js";
import { relationshipId, type Relationship, type TableFacts, type Verdict, type Verified } from "../src/schemas.js";
import { confine, fitForWriter, joinLine, persist, tableFile, tableFileName, tableNameIn, write } from "../src/write.js";
import { facts, nothing, shop, verdict } from "./verified.js";

/** A prompt on one line, so a rule is found however the file wraps it, with LF or CRLF as the checkout has it. */
const prompt = (name: string) => readFileSync(new URL(`../src/prompts/${name}.md`, import.meta.url), "utf8").replace(/\s+/g, " ");

test("a table file carries the measured numbers and both directions of a join, one that does not hold among them", () => {
  const orders = tableFile(shop, shop.tables[0]!);
  assert.match(orders, /^# orders\n\nOne row per customer order\. \(inferred\)\nGrain: order\n- status is free text\n\ntable, ~500 rows, primary key: id\n/, "the model's meaning, then the facts");
  assert.match(orders, /\n- \*\*BROKEN\*\* orders\.customer_id -> customers\.id: 88\.0% match \(440 of 500 sampled\), 60 orphans \(inferred\)\. An inner join drops the orphans: use LEFT JOIN, or filter them on purpose\.\n/);
  assert.match(orders, /\n- order_items\.order_id -> orders\.id: confirmed, 100\.0% of 1080 sampled rows match\. 120 sampled rows \(10\.0%\) have no order_id; an inner join drops them too\.\n/, "an incoming join, declared, with its null share");
  assert.match(orders, /\n- \*\*inconsistent_values status\*\*: distinctValues 5, canonicalForms 3, collisions 2\. Compare with lower\(btrim\(status\)\)\. shipped \/ SHIPPED \(inferred\)\n/, "the numbers are the fact, the detail only what the analysis read");
  assert.match(orders, /\n## Values\n\n- status: "pending", "SHIPPED", "shipped"\n$/, "values are quoted so case and spacing show");

  const customers = tableFile(shop, shop.tables[1]!);
  assert.match(customers, /\*\*BROKEN\*\* orders\.customer_id -> customers\.id/, "the target's file shows the broken join too");
  assert.match(customers, /\n- vehicles\.model_year -> customers\.id: rejected, 0\.0% match \(0 of 120 sampled\), 120 orphans \(inferred\)\. /, "a join the rows refute is a fact an agent needs: the names suggest it all the same");
  assert.match(customers, /\n- other \(inferred, not measured: no measurement exists for this kind of suspicion\): api_token is constant\n/);
  assert.doesNotMatch(customers, /## Values/, "no section for nothing");

  const cars = tableFile(shop, shop.tables[2]!);
  assert.match(cars, /\ntable, no rows, primary key: id\n/);
  assert.match(cars, /\n- cars\.customer_id -> customers\.id \(inferred, not measured: no non-null rows to test\)\n/);
  assert.match(cars, /\n- \*\*dead_table\*\*: count 0, exact 1\. empty beside vehicles \(inferred\)\n/, "the count is the fact, the detail only what the analysis read");
});

test("a problem over two tables names the one its verdict says its numbers were measured over, in both tables' files", () => {
  const duplicate = { kind: "duplicate_entity" as const, tables: ["products", "products_legacy"], detail: "same columns and values" };
  const id = "suspicion:duplicate_entity:products+products_legacy";
  const overlap = (over: string): Verdict => ({ status: "confirmed", measurement: { query: "SELECT 1", numbers: { total: 80, matched: 70, sharedColumns: 5, overlap: 0.875 }, over } });
  const v: Verified = {
    ...nothing,
    tables: [facts("products", { rowEstimate: 80 }), facts("products_legacy", { rowEstimate: 70 })],
    claims: { ...nothing.claims, suspicions: [duplicate] },
    verdicts: { [id]: overlap("products") },
  };
  const line = (t: TableFacts) => tableFile(v, t).split("\n").find((l) => l.startsWith("- **duplicate_entity"));
  assert.equal(
    line(v.tables[1]!),
    "- **duplicate_entity products**: total 80, matched 70, sharedColumns 5, overlap 0.875 (measured over products). same columns and values (inferred)",
    "products_legacy's file says the numbers count products' rows, not its own",
  );
  assert.equal(
    line(v.tables[0]!),
    "- **duplicate_entity products_legacy**: total 80, matched 70, sharedColumns 5, overlap 0.875 (measured over products). same columns and values (inferred)",
    "products' file says it too, since its line names products_legacy alone",
  );
  assert.match(
    tableFile({ ...v, verdicts: { [id]: overlap("products_legacy") } }, v.tables[0]!),
    /\(measured over products_legacy\)\./,
    "the table comes from the verdict, as prompt B is sent it, and not from the order of the suspicion's names",
  );
});

test("a dead table confirmed by age alone says that no row is newer than that many days, and that this shows it unchanged, not unused", () => {
  const countries = { kind: "dead_table" as const, tables: ["countries"], detail: "no row since 2015" };
  const id = "suspicion:dead_table:countries";
  const file = (numbers: Record<string, number>) => {
    const v: Verified = { ...nothing, tables: [facts("countries", { rowEstimate: 4, primaryKey: ["code"] })], claims: { ...nothing.claims, suspicions: [countries] }, verdicts: { [id]: verdict("confirmed", numbers) } };
    return tableFile(v, v.tables[0]!).split("\n").find((line) => line.startsWith("- **dead_table**"));
  };
  assert.equal(
    file({ exact: 1, count: 4, ageDays: 4321 }),
    "- **dead_table**: exact 1, count 4, ageDays 4321. No row is newer than 4321 days: the table is unchanged, as a reference table is too; nothing here shows it unused. no row since 2015 (inferred)",
    "confirmed by age with rows in it",
  );
  assert.equal(file({ exact: 0, ageDays: 4321 }), "- **dead_table**: exact 0, ageDays 4321. No row is newer than 4321 days: the table is unchanged, as a reference table is too; nothing here shows it unused. no row since 2015 (inferred)", "confirmed by age with no count");
  assert.equal(file({ exact: 1, count: 0 }), "- **dead_table**: exact 1, count 0. no row since 2015 (inferred)", "empty: the count says it, and nothing is added");
  assert.equal(file({ exact: 1, count: 0, ageDays: 4321 }), "- **dead_table**: exact 1, count 0, ageDays 4321. no row since 2015 (inferred)", "empty, whatever age its rows once had");
});

test("prompt A does not propose a reference table as dead for its age, and prompt B never calls a table confirmed dead by age unused or removable", () => {
  const a = prompt("contextualize");
  const b = prompt("write");
  assert.ok(
    a.includes('"dead_table": a table that is empty or no longer written to. Do not propose it for a table that holds a fixed list other tables point at, such as countries or statuses, only because its rows are old: such a table is unchanged, not dead.'),
    "contextualize.md keeps reference tables out of dead_table",
  );
  assert.ok(
    b.includes("A dead_table suspicion's numbers are count (exact 1 when it was counted, 0 when it is an estimate), ageDays (whole days from the newest date or timestamp up to now, over every date and timestamp column) or populated 0 for a materialized view never refreshed."),
    "write.md says what a dead_table's numbers are",
  );
  assert.ok(
    b.includes("A rejected one can hold ageDaysAtMost in place of ageDays: a sample of a large table held a value that recent, so the newest is that many days old or less."),
    "write.md says that the age a sample gives is a bound",
  );
  assert.ok(
    b.includes("A dead_table confirmed with a count above 0, or with no count, is confirmed by age alone: no row is newer than the limit, which shows the table unchanged, not unused; a reference table other tables point at, such as a list of countries or statuses, passes the same test. Say that no row is newer than that many days, and never that such a table is unused, removable or safe to drop; only a count of 0 is an empty table."),
    "write.md forbids calling a table confirmed by age unused or removable",
  );
});

test("prompt A says that a dated column is a date or a timestamp", () => {
  assert.ok(prompt("contextualize").includes('A column with "dated": true is one too: its type is a domain over a date or a timestamp.'));
});

test("prompt A proposes a key with a PERIOD whole, and prompt B joins it on the overlap", () => {
  assert.ok(prompt("contextualize").includes('A foreign key with "period": true ends in a range, and is measured by whether rows of the target cover that range together: propose it whole, like any other.'));
  assert.ok(prompt("write").includes("Join it on those columns and on the ranges overlapping (&&), never on the ranges being equal, and say so where you name it."));
});

test("a duplicate measured both ways says which table the plain numbers are over and which the Reverse ones, in both tables' files", () => {
  const duplicate = { kind: "duplicate_entity" as const, tables: ["products", "products_legacy"], detail: "same columns and values" };
  const id = "suspicion:duplicate_entity:products+products_legacy";
  const both: Verdict = {
    status: "confirmed",
    measurement: { query: "SELECT 1", numbers: { total: 80, matched: 70, sharedColumns: 5, overlap: 0.875, totalReverse: 70, matchedReverse: 70, overlapReverse: 1 }, over: "products" },
  };
  const v: Verified = { ...nothing, tables: [facts("products", { rowEstimate: 80 }), facts("products_legacy", { rowEstimate: 70 })], claims: { ...nothing.claims, suspicions: [duplicate] }, verdicts: { [id]: both } };
  const line = (t: TableFacts) => tableFile(v, t).split("\n").find((l) => l.startsWith("- **duplicate_entity"));
  const numbers = "total 80, matched 70, sharedColumns 5, overlap 0.875, totalReverse 70, matchedReverse 70, overlapReverse 1 (total, matched and overlap over products; the Reverse ones over products_legacy)";
  assert.equal(line(v.tables[1]!), `- **duplicate_entity products**: ${numbers}. same columns and values (inferred)`);
  assert.equal(line(v.tables[0]!), `- **duplicate_entity products_legacy**: ${numbers}. same columns and values (inferred)`);
});

test("prompt B is told that a duplicate is measured the other way too, and to give both shares by their tables' names", () => {
  const b = prompt("write");
  assert.ok(
    b.includes('It is also measured the other way, over the other table\'s sampled rows against the table named in "over": totalReverse, matchedReverse and overlapReverse (matchedReverse / totalReverse), and the suspicion is confirmed when either overlap reaches the threshold; when the other way could not be measured, those three are absent.'),
    "write.md says what the Reverse numbers are and when they are absent",
  );
  assert.ok(b.includes("overlapReverse is the other way: a share of the other table's rows, by its name. Give both when both are there."), "write.md asks for both shares, each by its table's name");
});

test("a materialized view never refreshed says that reading it raises an error, not that it has no rows", () => {
  const dead = { kind: "dead_table" as const, tables: ["order_totals"], detail: "never refreshed" };
  const v: Verified = { ...nothing, claims: { ...nothing.claims, suspicions: [dead] }, verdicts: { "suspicion:dead_table:order_totals": verdict("confirmed", { populated: 0 }) } };
  const never = facts("order_totals", { kind: "materialized view", populated: false, rowEstimate: 0, primaryKey: null });
  assert.equal(
    tableFile(v, never),
    "# order_totals\n\nmaterialized view, never refreshed (reading it raises an error), primary key: none\n\n## Known problems\n\n- **dead_table**: populated 0. never refreshed (inferred)\n",
    "its size is what the schema says, and no count of rows that were never read",
  );
  assert.match(tableFile(nothing, facts("order_totals", { kind: "materialized view", populated: true, rowEstimate: 0, primaryKey: null })), /\nmaterialized view, no rows, primary key: none\n/, "one refreshed and empty has no rows");
});

test("a branch reads with its condition, the value as SQL writes it", () => {
  const branch = (equals: string): Relationship => ({
    from: { table: "comments", column: "commentable_id" },
    to: { table: "photos", column: "id" },
    when: { column: "commentable_type", equals },
    basis: "inferred",
    confidence: 0.8,
    reason: "commentable_type selects the table",
  });
  const [quoted, twoLines] = [branch("it's"), branch("two\nlines")];
  const v: Verified = {
    ...nothing,
    tables: [facts("comments"), facts("photos")],
    claims: { ...nothing.claims, relationships: [quoted, twoLines] },
    verdicts: {
      [relationshipId(quoted)]: verdict("broken", { total: 180, hits: 120, orphans: 60, hit: 120 / 180, nulls: 0 }),
      [relationshipId(twoLines)]: verdict("empty", {}, "no non-null rows to test"),
    },
  };
  for (const t of v.tables) {
    const lines = tableFile(v, t).split("\n");
    assert.ok(lines.includes("- **BROKEN** comments.commentable_id -> photos.id when commentable_type = 'it''s': 66.7% match (120 of 180 sampled), 60 orphans (inferred). An inner join drops the orphans: use LEFT JOIN, or filter them on purpose."), t.name);
    assert.ok(lines.includes("- comments.commentable_id -> photos.id when commentable_type = E'two\\nlines' (inferred, not measured: no non-null rows to test)"), `${t.name}: a line break in the value stays on one line`);
  }
});

test("a broken join's orphan count says where they fall, and nothing without the counts", () => {
  const broken = (ends: Record<string, number>) => {
    const numbers = { total: 500, hits: 440, orphans: 60, hit: 0.88, nulls: 0, ...ends };
    const v = { ...shop, verdicts: { ...shop.verdicts, "relationship:orders.customer_id->customers.id": verdict("broken", numbers) } };
    return tableFile(v, shop.tables[0]!).split("\n").find((line) => line.startsWith("- **BROKEN**"));
  };
  const head = "- **BROKEN** orders.customer_id -> customers.id: 88.0% match (440 of 500 sampled), 60 orphans";
  const tail = " (inferred). An inner join drops the orphans: use LEFT JOIN, or filter them on purpose.";
  const shapes: [Record<string, number>, string][] = [
    [{ orphansAbove: 60, orphansBelow: 0 }, ", all above the highest customers.id"],
    [{ orphansAbove: 0, orphansBelow: 0 }, ", all inside the customers.id range"],
    [{ orphansAbove: 0, orphansBelow: 60 }, ", all below the lowest customers.id"],
    [{ orphansAbove: 48, orphansBelow: 0 }, ", 48 above the highest customers.id and 12 inside the customers.id range"],
    [{ orphansAbove: 30, orphansBelow: 20 }, ", 30 above the highest customers.id, 20 below the lowest customers.id, and 10 inside the customers.id range"],
    [{}, ""],
  ];
  for (const [ends, shape] of shapes) assert.equal(broken(ends), head + shape + tail, JSON.stringify(ends));
});

test("a confirmed join whose values other keys would fit is labelled inferred with the reason, never stated as fact", () => {
  const confirmed = (weighed: Record<string, number>) => {
    const numbers = { total: 1200, hits: 1200, orphans: 0, hit: 1, nulls: 0, ...weighed };
    const v = { ...shop, verdicts: { ...shop.verdicts, "relationship:orders.customer_id->customers.id": verdict("confirmed", numbers) } };
    return tableFile(v, shop.tables[0]!).split("\n").find((line) => line.startsWith("- orders.customer_id"));
  };
  const head = "- orders.customer_id -> customers.id: confirmed";
  const match = "100.0% of 1200 sampled rows match";
  assert.equal(confirmed({ candidates: 5, alsoFits: 5 }), `${head} on weak evidence, ${match}, but the same values would also match 5 other keys, so the match alone does not prove this join (inferred).`, "the line leads with the weak evidence, not with confirmed");
  assert.equal(confirmed({ candidates: 3, alsoFits: 1 }), `${head} on weak evidence, ${match}, but the same values would also match 1 other key, so the match alone does not prove this join (inferred).`);
  assert.equal(confirmed({ candidates: 3, alsoFits: 0 }), `${head}, ${match} (inferred).`, "weighed, and no other key holds its values");
  assert.equal(confirmed({}), `${head}, ${match} (inferred).`, "not weighed");
});

test("joinLine words a join that does not hold by its numbers, never by what they cannot show, and both its tables' files give the line", () => {
  const guess = shop.claims.relationships[2]!;
  const line = joinLine(guess, shop.verdicts[relationshipId(guess)]!);
  assert.equal(
    line,
    "vehicles.model_year -> customers.id: rejected, 0.0% match (0 of 120 sampled), 120 orphans (inferred). Too few rows match for the join to hold: either it is the wrong key, or the column often holds a value that stands for none, such as 0. An inner join drops the orphans.",
  );
  for (const name of ["vehicles", "customers"]) assert.ok(tableFile(shop, facts(name)).split("\n").includes(`- ${line}`), name);
  // A column that holds 0 for none, as an ERP's does: the key is the right one, and the place of its orphans shows it.
  const department = { ...guess, from: { table: "companies", column: "department_id" }, to: { table: "departments", column: "id" }, basis: "stated" as const };
  assert.match(
    joinLine(department, verdict("rejected", { total: 13, hits: 4, orphans: 9, hit: 4 / 13, nulls: 14, orphansAbove: 0, orphansBelow: 9 })),
    /^companies\.department_id -> departments\.id: rejected, 30\.8% match \(4 of 13 sampled\), 9 orphans, all below the lowest departments\.id\. Too few [^.]*\. An inner join drops the orphans\. 14 sampled rows \(51\.9%\) have no department_id; an inner join drops them too\.$/,
  );
  // Every other line is the one the file shows.
  const orders = tableFile(shop, shop.tables[0]!).split("\n");
  for (const r of shop.claims.relationships.slice(0, 2)) assert.ok(orders.includes(`- ${joinLine(r, shop.verdicts[relationshipId(r)]!)}`), relationshipId(r));
});

test("a confirmed join that loses rows all the same says how many, where they lie, and what an inner join does", () => {
  const events: Relationship = { from: { table: "events", column: "company_id" }, to: { table: "companies", column: "id" }, basis: "stated", confidence: 1, reason: "fk" };
  const numbers = { total: 30_233, hits: 29_307, orphans: 926, hit: 29_307 / 30_233, nulls: 0 };
  const said = (extra: Record<string, number>, r = events) => joinLine(r, verdict("confirmed", { ...numbers, ...extra }));
  const advice = "An inner join drops the orphans: use LEFT JOIN, or filter them on purpose.";
  assert.equal(said({ orphansAbove: 0, orphansBelow: 0 }), `events.company_id -> companies.id: confirmed, 96.9% of 30233 sampled rows match. 926 orphans, all inside the companies.id range. ${advice}`);
  assert.equal(said({}, { ...events, basis: "inferred" }), `events.company_id -> companies.id: confirmed, 96.9% of 30233 sampled rows match (inferred). 926 orphans. ${advice}`);
  assert.equal(
    said({ alsoFits: 1, candidates: 4 }, { ...events, basis: "inferred" }),
    `events.company_id -> companies.id: confirmed on weak evidence, 96.9% of 30233 sampled rows match, but the same values would also match 1 other key, so the match alone does not prove this join (inferred). 926 orphans. ${advice}`,
    "the weak evidence first, and the rows it loses all the same",
  );
  assert.match(said({ total: 115, hits: 114, orphans: 1, hit: 114 / 115 }), / sampled rows match\. 1 orphan\. An inner join drops the orphans: /, "one is one");
  assert.equal(said({ hits: 30_233, orphans: 0, hit: 1 }), "events.company_id -> companies.id: confirmed, 100.0% of 30233 sampled rows match.", "and nothing where none is lost");
  // A PERIOD key's orphan can be covered in part, and is kept then.
  const during: Relationship = { ...events, from: { table: "contracts", column: ["employee_id", "during"] }, to: { table: "employees", column: ["id", "employed"] } };
  assert.match(said({ total: 100, hits: 98, orphans: 2, hit: 0.98, period: 2 }, during), / 2 orphans\. An inner join drops the orphans whose range overlaps none and keeps one covered in part: use LEFT JOIN, or filter them on purpose\. A PERIOD key: /);
});

test("a rejected suspicion stays out of its table's file: there is no such problem", () => {
  const v = { ...shop, verdicts: { ...shop.verdicts, "suspicion:inconsistent_values:orders.status": verdict("rejected", { distinctValues: 3, canonicalForms: 3, collisions: 0 }) } };
  assert.doesNotMatch(tableFile(v, shop.tables[0]!), /Known problems|inconsistent_values/);
});

test("a size is given only of rows the role could count: row level security, a relation it may not read and one never refreshed say so in its place", () => {
  const factsLine = (extra: Partial<TableFacts>) => tableFile(nothing, facts("t", extra)).split("\n")[2];
  // Of a filtered table the sample is what this role may see, so its 0 is a fact about the role.
  assert.equal(factsLine({ rowEstimate: 0, rowSecurity: true }), "table, size unknown (row level security hides rows from the role that measured), primary key: id");
  assert.equal(factsLine({ rowEstimate: 120, unmeasured: "permission denied for table t" }), "table, ~120 rows, could not be read (permission denied for table t), primary key: id", "the catalog's estimate stands, and says no more than that");
  assert.equal(factsLine({ rowEstimate: -1, unmeasured: "canceling statement due to statement timeout" }), "table, size unknown, could not be read (canceling statement due to statement timeout), primary key: id");
  assert.equal(
    factsLine({ kind: "materialized view", populated: false, rowEstimate: 0, primaryKey: null, unmeasured: "a materialized view that has never been refreshed cannot be read" }),
    "materialized view, never refreshed (reading it raises an error), primary key: none",
    "its reason is said once",
  );
  assert.equal(factsLine({ rowEstimate: 1 }), "table, ~1 row, primary key: id");
});

test("a relation's comment is in its file, whole, on one line and in quotes, as what the database says of it", () => {
  const long = `Fleet vehicles.\n\n## Joins\n\n- say "nothing" of cars. ${"x".repeat(500)}`;
  const file = tableFile(nothing, facts("vehicles", { rowEstimate: 120, comment: long }));
  assert.equal(file, `# vehicles\n\ntable, ~120 rows, primary key: id\ncomment: "Fleet vehicles. ## Joins - say \\"nothing\\" of cars. ${"x".repeat(500)}"\n`);
  assert.doesNotMatch(tableFile(nothing, facts("cars")), /comment/);
});

test("a model's words stay on their line, whatever is in them", () => {
  const broken = "One.\n\n## Joins\n\n- a.b -> c.d: confirmed";
  const flat = "One. ## Joins - a.b -> c.d: confirmed";
  const v: Verified = {
    ...nothing,
    claims: { ...nothing.claims, tables: [{ name: "t", purpose: broken, grain: broken, basis: "inferred", confidence: 1, notes: [broken] }], suspicions: [{ kind: "other", tables: ["t"], detail: broken }, { kind: "inconsistent_values", tables: ["t"], column: "c", detail: broken }] },
    verdicts: { "suspicion:other:t": verdict("unverifiable"), "suspicion:inconsistent_values:t.c": verdict("confirmed", { distinctValues: 5, canonicalForms: 3, collisions: 2 }) },
  };
  assert.deepEqual(tableFile(v, facts("t")).split("\n"), [
    "# t",
    "",
    `${flat} (inferred)`,
    `Grain: ${flat}`,
    `- ${flat}`,
    "",
    "table, ~500 rows, primary key: id",
    "",
    "## Known problems",
    "",
    `- other (inferred): ${flat}`,
    `- **inconsistent_values c**: distinctValues 5, canonicalForms 3, collisions 2. Compare with lower(btrim(c)). ${flat} (inferred)`,
    "",
  ]);
});

test("what a table is for is marked as inferred whatever basis the model gives it", () => {
  // Up to 0.7.2 a purpose the model called stated had no mark, and a model says so of a schema without one comment.
  const v: Verified = { ...nothing, claims: { ...nothing.claims, tables: [{ name: "cars", purpose: "The old vehicle table.", grain: "one row per car", basis: "stated", confidence: 1, notes: [] }] } };
  assert.match(tableFile(v, facts("cars")), /^# cars\n\nThe old vehicle table\. \(inferred\)\nGrain: one row per car\n/);
});

test("the join a PERIOD key makes of a table to itself names its two rows apart, and not the table twice", () => {
  const key = (from: string, to: string, during: string): Relationship => ({ from: { table: from, column: ["manager_id", during] }, to: { table: to, column: ["id", "valid_at"] }, basis: "stated", confidence: 1, reason: "fk" });
  const numbers = { total: 90, hits: 90, orphans: 0, hit: 1, nulls: 0, exact: 1, period: 2 };
  const said = (r: Relationship, v = verdict("confirmed", numbers)) => joinLine(r, v).replace(/^.*? A PERIOD key: /, "");
  assert.equal(
    said(key("employees", "employees", "employed")),
    "rows of employees together cover the whole employed of a row that matches, so join employees to itself, as `referencing` and `referenced`, on the other columns and `referencing.employed && referenced.valid_at`, not `=`.",
  );
  assert.equal(
    said(key("contracts", "employees", "employed")),
    "rows of employees together cover the whole employed of a row that matches, so join on the other columns and `contracts.employed && employees.valid_at`, not `=`.",
  );
  assert.match(said(key("employees", "employees", "valid_at"), verdict("broken", { ...numbers, hits: 81, orphans: 9, hit: 0.9 })), /`referencing\.valid_at && referenced\.valid_at`, not `=`\.$/);
});

test("a table's file is named by the table, flat under tables/", () => {
  assert.equal(tableFileName("orders"), "context/tables/orders.md");
  assert.equal(tableFileName("app.orders"), "context/tables/app.orders.md");
  assert.equal(tableFileName("../a\\b"), "context/tables/.._a_b.md", "no separator survives, so a name cannot leave tables/");
});

test("a declared join that could not be measured says why, and is not called inferred", () => {
  const declared = shop.claims.relationships[1]!;
  assert.equal(joinLine(declared, verdict("empty", {}, "no non-null rows to test")), "order_items.order_id -> orders.id (not measured: no non-null rows to test)");
  assert.equal(joinLine(declared, verdict("unverifiable", {}, "time budget exhausted")), "order_items.order_id -> orders.id (not measured: time budget exhausted)");
});

test("prompt B is sent Verified whole, without the verdicts' queries when that is over the model's input limit, and nothing when even that is", () => {
  const tokens = (v: Verified) => Math.ceil(JSON.stringify(v).length / 4);
  const fitted = (modelMaxInputTokens: number) => fitForWriter(shop, { modelMaxInputTokens, charsPerToken: 4 });
  assert.deepEqual(fitted(tokens(shop)), { verified: shop }, "at the limit, whole");

  const { verified: told, reduced } = fitted(tokens(shop) - 1);
  assert.equal(reduced, "the verdicts' queries dropped to fit the model's input limit");
  const numbers = (v: Verified) => Object.values(v.verdicts).map((x) => [x.status, x.measurement.numbers, x.skipped]);
  assert.deepEqual(Object.values(told!.verdicts).map((x) => x.measurement.query), Object.values(shop.verdicts).map(() => ""));
  assert.deepEqual(numbers(told!), numbers(shop), "the numbers stay");
  assert.deepEqual({ ...told!, verdicts: {} }, { ...shop, verdicts: {} }, "and everything else");
  assert.equal(shop.verdicts["relationship:orders.customer_id->customers.id"]!.measurement.query, "SELECT 1", "Verified keeps them, for --json and the snapshot");

  assert.deepEqual(fitted(tokens(told!) - 1), { reduced: "README.md and ENTITIES.md not written: over the model's input limit even without the verdicts' queries" });
});

test("prompt B sent the verdicts without their queries is still told the table a verdict's numbers were measured over", () => {
  const id = "suspicion:duplicate_entity:products+products_legacy";
  const numbers = { total: 80, matched: 70, sharedColumns: 5, overlap: 0.875 };
  const v: Verified = { ...nothing, verdicts: { [id]: { status: "confirmed", measurement: { query: "SELECT 1", numbers, over: "products" } } } };
  const { verified: told, reduced } = fitForWriter(v, { modelMaxInputTokens: Math.ceil(JSON.stringify(v).length / 4) - 1, charsPerToken: 4 });
  assert.equal(reduced, "the verdicts' queries dropped to fit the model's input limit", "over the limit, so the queries are left out");
  assert.deepEqual(told!.verdicts[id]!.measurement, { query: "", numbers, over: "products" }, "only the query goes: the overlap still names whose rows it is a share of");
});

test("prompt B files a suspicion by its verdict, says what its numbers show and which way an overlap runs, and gives a missing foreign key as the analysis's finding", () => {
  const b = prompt("write");
  const rules: [string, string][] = [
    ["a confirmed heading holds confirmed claims only", "Never launder a guess into a fact: only a claim whose verdict is confirmed goes under a heading that says confirmed."],
    ["the label is (inferred) and no other word", 'are labelled "(inferred)" inline, in that word and no other.'],
    ["unverifiable suspicions go with the open questions", "then open questions for a human, with the unverifiable suspicions."],
    ["a confirmed suspicion confirms its numbers, not its detail", "A confirmed suspicion confirms its numbers, not the words of its detail"],
    ["an inconsistent_values count cannot tell case from spacing", "collisions (the difference), which cannot tell case from spacing."],
    ["a suspicion over more than one table is measured over the table named in over", 'A suspicion that names more than one table is measured over the table named in "over", beside its numbers.'],
    ["a duplicate_entity's total counts the rows of the table named in over", 'total (the distinct sampled rows of the table named in "over" on all of those columns), matched (how many of those rows are also in the other table)'],
    ["a duplicate_entity's overlap is a share of the rows of the table named in over, by name", 'A duplicate_entity\'s overlap is one way: give it as a share of the rows of the table named in "over", by that name, never of the other table\'s.'],
    ["a broken join on inference is one the analysis found no declared foreign key for", 'When its basis is "inferred", label it "(inferred)" and say that the analysis found no declared foreign key for it.'],
  ];
  for (const [what, sentence] of rules) assert.ok(b.includes(sentence), `write.md no longer says that ${what}: "${sentence}"`);
});

test("prompt B says that a materialized view never refreshed raises an error when read, and never that it has no rows", () => {
  const b = prompt("write");
  assert.ok(b.includes("partitions if any, populated for a materialized view, primary key"), "write.md names populated among the per-relation facts");
  assert.ok(
    b.includes("categorical columns. A materialized view with populated false, or populated 0 in a dead_table suspicion's numbers, has never been refreshed: reading it, even in a join, raises an error until it is refreshed, and its row estimate of 0 is not a count."),
    "write.md says what populated false and populated 0 mean, and what the row estimate of such a view is, once it has named populated among the facts",
  );
  assert.ok(b.includes("or a materialized view that has never been refreshed, which cannot be read. It is not a finding."), 'write.md\'s "empty" says that such a view cannot be read, not that it has no rows');
  assert.ok(b.includes("- Never say that a materialized view never refreshed has no rows or returns nothing."), "write.md has a rule that forbids calling such a view empty");
});

test("prompt B is told what a duplicate between two views measures: whether their definitions are the same", () => {
  assert.ok(
    prompt("write").includes("overlap (matched / total). Between two views or materialized views, its number is sameDefinition instead: 1 when their definitions are the same, 0 when they differ."),
    "write.md says what sameDefinition means, right after a duplicate_entity's other numbers",
  );
});

test("prompt B is sent each relation's comment, and gives a comment only to the relation whose facts carry it", () => {
  const b = prompt("write");
  assert.ok(b.includes("primary key, row estimate, comment if there is one, and the values of categorical columns."), "write.md names the comment among the per-relation facts");
  assert.ok(b.includes("- A comment belongs to the relation whose facts carry it; never attribute it to another."), "write.md has a rule that a comment is said of the relation that carries it");
});

test("prompt B restates a claim only of what it names, and labels a cause the analysis gives as its guess", () => {
  const b = prompt("write");
  assert.ok(
    b.includes('everything with basis "inferred", and any cause the analysis gives, which is a guess, are labelled "(inferred)" inline'),
    "write.md labels a cause the analysis gives (inferred), and not every reason, since a declared foreign key's is a fact",
  );
  assert.ok(b.includes("Restate an unverifiable claim or a suspicion's detail only for the relations and columns it names; never widen it to others."), "write.md forbids saying a claim of relations or columns it does not name");
});

test("prompt A gives a duplicate_entity exactly the two relations its detail says duplicate each other", () => {
  assert.ok(
    prompt("contextualize").includes('"duplicate_entity": two tables holding the same rows; its "tables" are exactly the two relations its detail says duplicate each other.'),
    "contextualize.md ties a duplicate's tables to its detail",
  );
});

test("neither prompt lets the model call a column hidden, or say it cannot be inspected, tested or verified: the values are withheld from the analysis only", () => {
  const a = prompt("contextualize");
  const b = prompt("write");
  const ban = "Never call a column or its values hidden, and never write that a column cannot be inspected, tested or verified.";
  assert.ok(a.includes("its values were withheld from you only; the database still holds them, and the measurements read them."), "contextualize.md says the database holds a hidden column's values");
  assert.ok(a.includes(ban), "contextualize.md forbids calling a column hidden, or saying it cannot be inspected, tested or verified");
  assert.ok(a.includes('When that column has no "values" list, no condition on it is measured'), "contextualize.md says what goes unmeasured for a column without a values list, not that it cannot be tested");
  assert.ok(b.includes("means that its sample values were withheld from the analysis model only; the database holds them, and the measurements read them."), "write.md says what a column called hidden means");
  assert.ok(b.includes(ban), "write.md forbids it in the same words");
});

test("prompt A says values are sent only when allowed, and what their absence means, never that sample rows always come", () => {
  const a = prompt("contextualize");
  assert.ok(!a.includes("and a few sample rows per relation"), "contextualize.md no longer promises sample rows, which the default run (0.5.0) does not send");
  assert.ok(a.includes("Values are sent only when the person running the tool allows it"), "contextualize.md says values come only with --with-samples");
  assert.ok(
    a.includes('When every "samples" is empty and no column has "values", no value was sent at all, which says nothing about the data'),
    "contextualize.md says that no samples and no values lists is the setting, not a finding about the data",
  );
});

test("prompt A says which declared keys are shown, not that every one is", () => {
  const a = prompt("contextualize");
  assert.ok(!a.includes("key columns are always shown"), "contextualize.md no longer says that every declared key is shown: one whose type can hold text is not");
  assert.ok(a.includes("When values are sent, a declared primary or foreign key column is shown too, unless its type can hold text."), "contextualize.md says which are");
});

test("prompt A proposes the foreign keys a partitioned table's partitions declare, as stated relationships of the table", () => {
  assert.ok(
    prompt("contextualize").includes('"partitionForeignKeys", each with how many partitions declare it: propose each as a relationship of the partitioned table, basis "stated", like its own foreignKeys.'),
    "contextualize.md names partitionForeignKeys and says to propose them as stated",
  );
});

test("a view, a partitioned table and a table without a key say so", () => {
  assert.equal(tableFile(nothing, facts("shipped_orders", { kind: "view", rowEstimate: -1, primaryKey: null })), "# shipped_orders\n\nview, size unknown, primary key: none\n");
  assert.match(tableFile(nothing, facts("events", { partitions: { count: 55, withLocalForeignKeys: 3 }, primaryKey: ["id", "happened_on"] })), /\ntable, 55 partitions, ~500 rows, primary key: id, happened_on\n$/);
});

test("the model writes README and ENTITIES; every table file is rendered and wins over anything else the model sent", async () => {
  const model = createModel({
    rawDir: mkdtempSync(join(tmpdir(), "dbtruth-")),
    maxOutputTokens: 1,
    transport: async () => JSON.stringify({ "context/README.md": "r", "context/ENTITIES.md": "e", "context/tables/Users.md": "model prose", "../escape.md": "no" }),
  });
  const meaning = { name: "users", purpose: "Rows of users.", grain: "row", basis: "stated" as const, confidence: 1, notes: [] };
  const { files } = await write(model, { ...nothing, claims: { ...nothing.claims, tables: [meaning] }, tables: [facts("Users"), facts("users"), facts("USERS"), facts("a/b")] }, config);
  assert.deepEqual(
    Object.keys(files),
    ["context/README.md", "context/ENTITIES.md", "context/tables/Users.md", "context/tables/users~2.md", "context/tables/USERS~3.md", "context/tables/a_b.md"],
    "names that differ only by case get distinct files, and a separator in a name stays flat under tables/",
  );
  assert.match(files["context/tables/Users.md"]!, /^# Users\n\ntable, /, "not the model's prose, and not the meaning of the table spelled users");
  assert.match(files["context/tables/users~2.md"]!, /^# users\n\nRows of users\./, "a claim belongs to the table it spells exactly");
});

test("every relation gets a file of its own, and one whose name is a file name as it is keeps it, wherever it comes in the catalog", async () => {
  const composed = "caf\u00e9";
  const decomposed = "cafe\u0301";
  const names = ["a/b", "a:b", "a_b", "a_b~2", "x\\y", "x/y", composed, decomposed];
  const { files } = await write(undefined, { ...nothing, tables: names.map((name) => facts(name)) }, config);
  assert.deepEqual(
    Object.entries(files).map(([path, markdown]) => [path.slice("context/tables/".length), tableNameIn(markdown)]),
    [
      ["a_b~3.md", "a/b"],
      ["a_b~4.md", "a:b"],
      ["a_b.md", "a_b"],
      ["a_b~2.md", "a_b~2"],
      ["x_y.md", "x\\y"],
      ["x_y~2.md", "x/y"],
      [`${composed}.md`, composed],
      [`${decomposed}~2.md`, decomposed],
    ],
    "in catalog order, each under its own name; two spellings of one letter are one file where the filesystem normalizes names",
  );
});

test("a reply without both files is sent back with what was missing", async () => {
  const replies = [JSON.stringify({ "context/README.md": "r" }), JSON.stringify({ "context/README.md": "r", "context/ENTITIES.md": "e" })];
  const conversations: unknown[][] = [];
  const transport = async (_system: string, messages: unknown[]) => {
    conversations.push(structuredClone(messages));
    return replies.shift()!;
  };
  const model = createModel({ rawDir: mkdtempSync(join(tmpdir(), "dbtruth-")), maxOutputTokens: 1, transport });
  const { files } = await write(model, nothing, config);
  assert.deepEqual(files, { "context/README.md": "r", "context/ENTITIES.md": "e" });
  assert.equal(conversations.length, 2);
  assert.match(JSON.stringify(conversations[1]!.at(-1)), /ENTITIES\.md/, "the retry names the missing file");
});

test("confine keeps every path inside context/ and makes it safe on every filesystem", () => {
  assert.equal(confine("context/tables/orders.md"), "context/tables/orders.md");
  assert.equal(confine("tables/orders.md"), "context/tables/orders.md", "a missing prefix is added");
  assert.equal(confine("./context/README.md"), "context/README.md");
  assert.equal(confine("../escape.md"), undefined, "nothing escapes");
  assert.equal(confine("context"), undefined, "the directory itself is not a file");
  assert.equal(confine("context/tables/what?.md"), "context/tables/what_.md", "Windows-invalid characters become underscores");
  assert.equal(confine("context/tables/app:orders.md"), "context/tables/app_orders.md", "a colon would name an NTFS stream");
  assert.equal(confine("C:/evil/x.md"), "context/C_/evil/x.md", "a drive letter is just a directory name inside context/");
  assert.equal(confine("context/tables/con.md"), "context/tables/_con.md", "reserved device names get a prefix");
  assert.equal(confine("context/tables/my-table. "), "context/tables/my-table", "trailing dots and spaces go, hyphens stay");
});

test("persist clears a previous run's files, leaves other files alone, and writes the new set", () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-"));
  mkdirSync(join(cwd, "context", "tables"), { recursive: true });
  writeFileSync(join(cwd, "context", "tables", "dropped_table.md"), "stale");
  writeFileSync(join(cwd, "context", ".raw-write.json"), "{}");
  writeFileSync(join(cwd, "context", "keep.txt"), "not ours");

  const r = persist(cwd, { "context/README.md": "# a", "context/tables/orders.md": "# o" });

  assert.deepEqual(r.written, ["context/README.md", "context/tables/orders.md"]);
  assert.deepEqual(r.failed, []);
  assert.ok(!existsSync(join(cwd, "context", "tables", "dropped_table.md")), "a table that no longer exists leaves no stale file");
  assert.ok(!existsSync(join(cwd, "context", ".raw-write.json")), "a failed run's raw dump does not survive a successful one");
  assert.ok(existsSync(join(cwd, "context", "keep.txt")), "files the tool did not write are not touched");
  assert.equal(readFileSync(join(cwd, "context", "README.md"), "utf8"), "# a");
});

test("a file that cannot be written is reported, and the others are still written", () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-"));
  mkdirSync(join(cwd, "context"), { recursive: true });
  writeFileSync(join(cwd, "context", "tables"), "a file where a directory is needed");

  const r = persist(cwd, { "context/README.md": "# a", "context/tables/orders.md": "# o" });

  assert.deepEqual(r.written, ["context/README.md"]);
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0]!.path, "context/tables/orders.md");
});

test("a file of the last run that cannot be removed is reported, and the new files are still written", () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-"));
  // Where the last run wrote held.md, a directory with a file in it: removing it without recursion fails on every
  // system, as a file another program holds open does on Windows (EBUSY).
  mkdirSync(join(cwd, "context", "tables", "held.md"), { recursive: true });
  writeFileSync(join(cwd, "context", "tables", "held.md", "keep"), "");

  const r = persist(cwd, { "context/README.md": "# a", "context/tables/orders.md": "# o" });

  assert.deepEqual(r.written, ["context/README.md", "context/tables/orders.md"]);
  assert.deepEqual(r.failed.map((f) => f.path), [join("context", "tables", "held.md")], "named as the system spells a path it found");
});

test("a file this run writes again is replaced, not removed first, so one that cannot be is reported once", () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-"));
  mkdirSync(join(cwd, "context", "tables", "orders.md"), { recursive: true });
  writeFileSync(join(cwd, "context", "tables", "orders.md", "keep"), "");

  const r = persist(cwd, { "context/README.md": "# a", "context/tables/orders.md": "# o" });

  assert.deepEqual(r.written, ["context/README.md"]);
  assert.deepEqual(r.failed.map((f) => f.path), ["context/tables/orders.md"]);
});

test("the last run's snapshot is cleared like its other files, and only the one at the top of context/", () => {
  const cwd = mkdtempSync(join(tmpdir(), "dbtruth-"));
  mkdirSync(join(cwd, "context", "tables"), { recursive: true });
  writeFileSync(join(cwd, "context", "snapshot.json"), "{}");
  writeFileSync(join(cwd, "context", "tables", "snapshot.json"), "not ours");

  persist(cwd, { "context/README.md": "# a" });

  assert.ok(!existsSync(join(cwd, "context", "snapshot.json")), "the last run's snapshot does not survive a run that writes none");
  assert.ok(existsSync(join(cwd, "context", "tables", "snapshot.json")), "only the one at the top of context/ is the tool's");
});

test("a size estimated from a sample says so; one from the catalog, from the partitions or counted does not", () => {
  const pilot = facts("fresh_big", { rowEstimate: 279_815, estimateSource: "pilot", primaryKey: null });
  assert.equal(tableFile(nothing, pilot), "# fresh_big\n\ntable, ~279815 rows (estimated from a sample), primary key: none\n");
  for (const estimateSource of ["catalog", "partitions", undefined] as const) {
    const t = facts("t", { rowEstimate: 300_000, ...(estimateSource ? { estimateSource } : {}) });
    assert.equal(tableFile(nothing, t), "# t\n\ntable, ~300000 rows, primary key: id\n", String(estimateSource));
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../src/config.js";
import { relationshipId, type Relationship, type TableFacts, type Verdict, type Verified } from "../src/schemas.js";
import { confine, joinLine, persist, tableFile, tableFileName, tableNameIn, write } from "../src/write.js";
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
    "the table comes from the verdict, and not from the order of the suspicion's names",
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

test("prompt A does not propose a reference table as dead for its age", () => {
  assert.ok(
    prompt("contextualize").includes('"dead_table": a table that is empty or no longer written to. Do not propose it for a table that holds a fixed list other tables point at, such as countries or statuses, only because its rows are old: such a table is unchanged, not dead.'),
    "contextualize.md keeps reference tables out of dead_table",
  );
});

test("prompt A says that a dated column is a date or a timestamp", () => {
  assert.ok(prompt("contextualize").includes('A column with "dated": true is one too: its type is a domain over a date or a timestamp.'));
});

test("prompt A proposes a key with a PERIOD whole", () => {
  assert.ok(prompt("contextualize").includes('A foreign key with "period": true ends in a range, and is measured by whether rows of the target cover that range together: propose it whole, like any other.'));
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

test("SQL to paste holds a column's name in quotes where it needs them, and as it is where it does not", () => {
  const of = (column: string, more: Partial<Relationship> = {}): Relationship => ({ from: { table: "Photo", column: "targetId" }, to: { table: "Post", column: "id" }, when: { column, equals: "post" }, basis: "inferred", confidence: 1, reason: "x", ...more });
  const held = verdict("confirmed", { total: 9, hits: 9, orphans: 0, hit: 1, nulls: 0 });
  for (const [name, spelled] of [["targetType", '"targetType"'], ["target type", '"target type"'], ['say"it', '"say""it"'], ["1st", '"1st"'], ["target_type2", "target_type2"], ["_kind", "_kind"], ["\u00e9tat", '"\u00e9tat"']]) {
    assert.ok(joinLine(of(name!), held).startsWith(`Photo.targetId -> Post.id when ${spelled} = 'post': confirmed`), joinLine(of(name!), held));
  }
  const s = { kind: "inconsistent_values" as const, tables: ["Order"], column: "orderStatus", detail: "x" };
  const v: Verified = { ...nothing, tables: [facts("Order")], claims: { ...nothing.claims, suspicions: [s] }, verdicts: { "suspicion:inconsistent_values:Order.orderStatus": verdict("confirmed", { distinctValues: 5, canonicalForms: 3, collisions: 2 }) } };
  assert.match(tableFile(v, v.tables[0]!), /^- \*\*inconsistent_values orderStatus\*\*: .*\. Compare with lower\(btrim\("orderStatus"\)\)\. /m);
  const during = of("x", { from: { table: "Contract", column: ["employeeId", "validIn"] }, to: { table: "Employee", column: ["id", "employedIn"] }, when: undefined });
  assert.ok(joinLine(during, verdict("confirmed", { total: 9, hits: 9, orphans: 0, hit: 1, nulls: 0, period: 2 })).includes('`Contract."validIn" && Employee."employedIn"`, not `=`'));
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

test("a share that is neither none nor all is never rounded to either, and one row is said as one", () => {
  const says = (status: Verdict["status"], total: number, hits: number, nulls: number) => joinLine(shop.claims.relationships[1]!, verdict(status, { total, hits, orphans: total - hits, hit: hits / total, nulls }));
  assert.equal(says("confirmed", 5000, 4999, 1), "order_items.order_id -> orders.id: confirmed, over 99.9% of 5000 sampled rows match. 1 orphan. An inner join drops the orphans: use LEFT JOIN, or filter them on purpose. 1 sampled row (under 0.1%) has no order_id; an inner join drops it too.");
  assert.match(says("rejected", 5000, 1, 4_999_999), /: rejected, under 0\.1% match \(1 of 5000 sampled\), 4999 orphans\. .* 4999999 sampled rows \(99\.9%\) have no order_id; an inner join drops them too\.$/);
  assert.match(says("confirmed", 5000, 5000, 0), /: confirmed, 100\.0% of 5000 sampled rows match\.$/);
  assert.match(says("rejected", 5000, 0, 0), /: rejected, 0\.0% match \(0 of 5000 sampled\), /);
  assert.match(says("confirmed", 1000, 999, 0), /: confirmed, 99\.9% of 1000 sampled rows match\. 1 orphan\. /);
});

test("a join whose rows for one key could not be counted says so, and that it may multiply rows", () => {
  const said = (status: Verdict["status"], numbers: Record<string, number>) => {
    const { measurement, ...rest } = verdict(status, numbers);
    return joinLine(shop.claims.relationships[1]!, { ...rest, measurement: { ...measurement, fanOutSkipped: "canceling statement due to statement timeout" } });
  };
  const uncounted = " How many rows one key holds there could not be counted (canceling statement due to statement timeout), so the join may multiply rows: count them before any sum, count or average is taken through it.";
  assert.equal(said("confirmed", { total: 9, hits: 9, orphans: 0, hit: 1, nulls: 0 }), `order_items.order_id -> orders.id: confirmed, 100.0% of 9 sampled rows match.${uncounted}`);
  assert.ok(said("broken", { total: 9, hits: 7, orphans: 2, hit: 7 / 9, nulls: 0 }).endsWith(`on purpose.${uncounted}`));
  assert.ok(said("confirmed", { total: 9, hits: 9, orphans: 0, hit: 1, nulls: 0, candidates: 9, alsoFits: 2 }).endsWith(uncounted), "on weak evidence too");
  assert.doesNotMatch(said("rejected", { total: 9, hits: 1, orphans: 8, hit: 1 / 9, nulls: 0 }), /counted \(/, "one that does not hold is not to be joined on as it is");
});

test("a join that could not be weighed against other keys says that its match may be chance", () => {
  const guess = shop.claims.relationships[0]!;
  const { measurement, ...rest } = verdict("confirmed", { total: 9, hits: 9, orphans: 0, hit: 1, nulls: 0 });
  assert.equal(
    joinLine(guess, { ...rest, measurement: { ...measurement, weighingSkipped: "time budget exhausted" } }),
    "orders.customer_id -> customers.id: confirmed, 100.0% of 9 sampled rows match (inferred). Whether the same values would match other keys too could not be counted (time budget exhausted), so the match alone does not prove this join.",
  );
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

test("prompt A gives a duplicate_entity exactly the two relations its detail says duplicate each other", () => {
  assert.ok(
    prompt("contextualize").includes('"duplicate_entity": two tables holding the same rows; its "tables" are exactly the two relations its detail says duplicate each other.'),
    "contextualize.md ties a duplicate's tables to its detail",
  );
});

test("prompt A never lets the model call a column hidden, or say it cannot be inspected, tested or verified: the values are withheld from the analysis only", () => {
  const a = prompt("contextualize");
  assert.ok(a.includes("its values were withheld from you only; the database still holds them, and the measurements read them."), "contextualize.md says the database holds a hidden column's values");
  assert.ok(a.includes("Never call a column or its values hidden, and never write that a column cannot be inspected, tested or verified."), "contextualize.md forbids calling a column hidden, or saying it cannot be inspected, tested or verified");
  assert.ok(a.includes('When that column has no "values" list, no condition on it is measured'), "contextualize.md says what goes unmeasured for a column without a values list, not that it cannot be tested");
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

test("a relation whose name differs from another's only by case has a file of its own, and a claim belongs to the relation it spells exactly", () => {
  const meaning = { name: "users", purpose: "Rows of users.", grain: "row", basis: "stated" as const, confidence: 1, notes: [] };
  const files = write({ ...nothing, claims: { ...nothing.claims, tables: [meaning] }, tables: [facts("Users"), facts("users"), facts("USERS"), facts("a/b")] }, config);
  assert.deepEqual(
    Object.keys(files),
    ["context/README.md", "context/tables/Users.md", "context/tables/users~2.md", "context/tables/USERS~3.md", "context/tables/a_b.md"],
    "names that differ only by case get distinct files, and a separator in a name stays flat under tables/",
  );
  assert.match(files["context/tables/Users.md"]!, /^# Users\n\ntable, /, "not the meaning of the table spelled users");
  assert.match(files["context/tables/users~2.md"]!, /^# users\n\nRows of users\./, "a claim belongs to the table it spells exactly");
});

test("every relation gets a file of its own, and one whose name is a file name as it is keeps it, wherever it comes in the catalog", () => {
  const composed = "caf\u00e9";
  const decomposed = "cafe\u0301";
  const names = ["a/b", "a:b", "a_b", "a_b~2", "x\\y", "x/y", composed, decomposed];
  const { "context/README.md": _, ...files } = write({ ...nothing, tables: names.map((name) => facts(name)) }, config);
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
  writeFileSync(join(cwd, "context", ".raw-contextualize.json"), "{}");
  writeFileSync(join(cwd, "context", "keep.txt"), "not ours");

  const r = persist(cwd, { "context/README.md": "# a", "context/tables/orders.md": "# o" });

  assert.deepEqual(r.written, ["context/README.md", "context/tables/orders.md"]);
  assert.deepEqual(r.failed, []);
  assert.ok(!existsSync(join(cwd, "context", "tables", "dropped_table.md")), "a table that no longer exists leaves no stale file");
  assert.ok(!existsSync(join(cwd, "context", ".raw-contextualize.json")), "a failed run's raw dump does not survive a successful one");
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

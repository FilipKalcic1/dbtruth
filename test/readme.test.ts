import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { readEnvFile } from "../src/safety.js";
import { config } from "../src/config.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** The README and every page of the documentation, by their path from the repository root. */
const PAGES = ["README.md", "CONTRIBUTING.md", "SECURITY.md", ...readdirSync(new URL("../docs/", import.meta.url)).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)];
/** Where the README's links to the rest of the documentation point: npm shows the README without docs/. */
const REPOSITORY = "https://github.com/FilipKalcic1/dbtruth";

/** A section of a page, from its heading to the next of the same level or the end of the page. */
function section(page: string, heading: string): string {
  const text = read(page);
  const start = text.split(/\r?\n/).findIndex((line) => line === heading);
  if (start < 0) return "";
  const level = /^#+ /.exec(heading)![0];
  const lines = text.split(/\r?\n/).slice(start + 1);
  const end = lines.findIndex((line) => line.startsWith(level));
  return (end < 0 ? lines : lines.slice(0, end)).join("\n") + "\n";
}
const sources = readdirSync(new URL("../src/", import.meta.url))
  .filter((f) => f.endsWith(".ts"))
  .map((f) => read(`src/${f}`));

// A string or template literal, its text captured. A template nested in a placeholder ends the capture at its backtick,
// which keeps the words before it.
const LITERAL = String.raw`(?:\x60((?:[^\x60\\]|\\.)*)\x60|"((?:[^"\\]|\\.)*)")`;

/**
 * The ways src/ hands a message to the user, each followed by the literal that holds its words: thrown (new Error),
 * printed (err), warned (warn), a connection failure's cause (because), a sentence a function returns for its
 * caller to throw or print (return), the note on what was dropped to fit the model's input (reduced:), and an MCP tool's
 * answer that it could not do what it was asked (refuse).
 */
const WAYS = ["Error", "err", "warn", "because", "return", "reduced", "refuse"];
const MESSAGE = new RegExp(String.raw`\b(${WAYS.join("|")})(?:\?\.)?[(:\s]\s*${LITERAL}`, "g");

/** A placeholder, or the start of one that a nested template cut short. */
const PLACEHOLDER = /\$\{[^}]*\}?/;

/**
 * What a run that goes well prints: doctor's ok and note lines, the full run's progress, and a join's line, which a
 * table's file shows and measure_join answers. Not errors, so no rows.
 */
const REPORT = /^(ok |note |reading settings from |Sending to |contextualize: |verify: |write: |tokens: |(\*\*BROKEN\*\* )?\$\{edge\})/;

/** Printed as part of a longer line, or as one of a list of lines, where MESSAGE cannot see them. */
const UNSEEN = ["no database URL: DATABASE_URL is not in the environment or in", "not examined", "when_column and when_equals go together: give both, or neither"];

test("every error the CLI can print has a row in the troubleshooting table of docs/setup.md", () => {
  const table = section("docs/setup.md", "## Troubleshooting");
  // The messages as the table shows them: the code spans in the first cell of each row.
  const shown = [...table.matchAll(/^\| (.+?) \| /gm)].flatMap((row) => [...row[1]!.matchAll(/\x60([^\x60]+)\x60/g)].map((span) => span[1]!));
  const ways = new Set<string>();
  for (const m of sources.flatMap((source) => [...source.matchAll(MESSAGE)])) {
    const literal = m[2] ?? m[3]!;
    const pieces = literal.split(PLACEHOLDER);
    // A literal without two words in a row is punctuation, a prefix such as FAIL, or SQL.
    if (REPORT.test(literal) || !pieces.some((piece) => /[A-Za-z] [a-z]/.test(piece))) continue;
    ways.add(m[1]!);
    // The whole message, each placeholder standing for any value, so words shared with another row do not count. A
    // cause is printed after "could not connect to the database: ", and the read-only warning after "WARNING: ".
    const shape = pieces.map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
    const printed = new RegExp(m[1] === "because" ? `${shape}$` : `^(?:WARNING: )?${shape}$`);
    assert.ok(shown.some((span) => printed.test(span)), `no troubleshooting row for "${literal}"`);
  }
  // A pattern that stopped matching one of the ways would let every new message of that way slip past.
  assert.deepEqual(ways, new Set(WAYS));
  for (const words of UNSEEN) {
    assert.ok(sources.some((source) => source.includes(words)), `"${words}" is no longer in src/`);
    assert.ok(shown.some((span) => span.includes(words)), `no troubleshooting row for "${words}"`);
  }
});

test("the quick start's .env, copied as shown, is read as its two settings, each value alone, in the README and in docs/setup.md", () => {
  for (const page of ["README.md", "docs/setup.md"]) {
    const example = /^```\r?\n([\s\S]*?)^```/m.exec(section(page, "## Quick start"))?.[1] ?? "";
    const file = join(mkdtempSync(join(tmpdir(), "dbtruth-readme-")), ".env");
    writeFileSync(file, example);
    const settings = readEnvFile(file);
    // A URL, a key, a model id and a number hold no spaces, so a value read with one has taken in the rest of its line,
    // such as a comment, which dbtruth keeps as part of the value.
    for (const [name, value] of Object.entries(settings)) assert.doesNotMatch(value, /\s/, `${page}: ${name} is read as "${value}"`);
    assert.deepEqual(Object.keys(settings), ["DATABASE_URL", "ANTHROPIC_API_KEY"], page);
  }
});

test("the quick start says that the model's summary can misstate the verdicts, and where what was measured is", () => {
  const start = section("README.md", "## Quick start").replace(/\s+/g, " ");
  assert.ok(
    start.includes("`context/README.md` and `context/ENTITIES.md` are the model's summary of the verdicts, and can misstate what they summarize."),
    "the quick start says that the two files the model writes can misstate the verdicts they summarize",
  );
  assert.ok(
    start.includes("What was measured is in the numbers of the files in `context/tables/` and in each verdict's numbers and query in `context/snapshot.json`: check a surprising statement there."),
    "and names the files that hold what was measured, to check a surprising statement against",
  );
});

test("the Team tier section has a price and a waitlist link, placeholders until a person sets them", () => {
  const team = section("docs/check-and-ci.md", "## Team tier") || undefined;
  assert.ok(team, "no Team tier section");
  // A person decides the price and makes the waitlist form (T6.1 in BUILD_PLAN.md), then replaces the placeholders.
  assert.match(team, /(?:PRICE_TBD|\d[^\n]*?) per team per month/);
  assert.match(team, /\[[^\]]+\]\((?:WAITLIST_URL|https:\/\/[^)\s]+)\)/);
});

test("the Team tier section names every command, and only those not built yet as coming", () => {
  const team = section("docs/check-and-ci.md", "## Team tier");
  const commands = section("docs/setup.md", "## Commands");
  // Built is what cli.ts defines, with the full run; coming is what the Commands list says is.
  const built = ["dbtruth", ...[...read("src/cli.ts").matchAll(/\.command\("(\w+)"\)/g)].map((m) => m[1]!)];
  const coming = [...commands.matchAll(/^npx dbtruth (\w+) +# coming in /gm)].map((m) => m[1]!);
  const span = /`(?:npx )?(?:dbtruth )?([a-z]+)(?: [^`]*)?`/g;
  const named = new Set<string>();
  for (const clause of team.split(/[.;:]\s/)) {
    // A command in a code span, alone or as the README writes it elsewhere (`npx dbtruth mcp`, with options), is called
    // coming by that word before it in its clause, as in "the coming `init`".
    for (const m of clause.matchAll(span)) {
      const name = m[1]!;
      named.add(name);
      const notBuilt = coming.includes(name);
      assert.equal(/\bcoming\b/.test(clause.slice(0, m.index)), notBuilt, `"${clause}" names ${name}, which is ${notBuilt ? "not built yet" : "built"}`);
    }
  }
  assert.deepEqual(named, new Set([...built, ...coming]));
  // Every command stays free forever (T6.1 in BUILD_PLAN.md), so the sentence that says so names each, even `check`,
  // which other sentences name too.
  const free = /free forever[^.]*/.exec(team)?.[0] ?? "";
  const listed = [...free.matchAll(span)].map((m) => m[1]);
  for (const name of named) assert.ok(listed.includes(name), `"${free}" leaves out ${name}`);
});

test("How it works says that a duplicate between two views is decided by their definitions", () => {
  const how = section("docs/how-it-works.md", "## How it works").replace(/\s+/g, " ");
  assert.ok(
    how.includes("of two views or materialized views, whether the catalog gives them the same definition"),
    "How it works says what measures a duplicate between two views or materialized views",
  );
});

test("no page promises anything for a release it does not name, or for one already out", () => {
  // "Until the next release" outlived the release it meant: 0.4.3 shipped with three of them and fixed none.
  for (const page of PAGES) {
    const text = read(page);
    assert.doesNotMatch(text, /\bnext\s+release\b/i, page);
    // What T3.2, T5.1 and T7.1 checked of the README alone, before it was split into pages.
    // Case aside: a sentence may start with it.
    assert.doesNotMatch(text, /coming in 0\.[34]\.0|the coming `mcp`/i, page);
    assert.doesNotMatch(text, /\b0\.[23]\.0\b/, page);
  }
});

// ---------- the short README, and the pages it points to (T9.2) ----------

test("the README is the short version, and says in bold before its first section that the rest is in docs/, linked", () => {
  const readme = read("README.md");
  assert.ok(readme.split("\n").length < 200, `the README has ${readme.split("\n").length} lines`);
  const head = readme.slice(0, readme.search(/^## /m));
  const bold = [...head.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1]!);
  assert.ok(
    bold.some((b) => b.includes("docs/") && b.includes(`](${REPOSITORY}/tree/main/docs`)),
    `no bold sentence before the first section links docs/: ${JSON.stringify(bold)}`,
  );
});

/** GitHub's anchor for a heading: lower case, punctuation dropped, spaces as hyphens; a repeat gets -1, -2. */
function anchors(markdown: string): Set<string> {
  const seen = new Map<string, number>();
  const out = new Set<string>();
  for (const m of withoutCode(markdown).matchAll(/^#{1,6} (.+)$/gm)) {
    const slug = m[1]!.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    out.add(n === 0 ? slug : `${slug}-${n}`);
  }
  return out;
}

/** A page without its fenced code blocks, where a bracket is code, not a link. */
const withoutCode = (markdown: string) => markdown.replace(/^```[\s\S]*?^```/gm, "");

test("every link from the README and the pages to the repository resolves, to the section it names", () => {
  const local = new RegExp(`^(?:${REPOSITORY}/(?:blob|tree)/main/|https://raw\\.githubusercontent\\.com/FilipKalcic1/dbtruth/main/)(.*)$`);
  let checked = 0;
  for (const page of PAGES) {
    for (const m of withoutCode(read(page)).matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1]!;
      const [path, anchor] = target.split("#") as [string, string | undefined];
      let file: string;
      if (path === "") file = page;
      else if (local.test(path)) file = local.exec(path)![1]!.replace(/\/$/, "");
      else if (/^[a-z]+:/i.test(path)) continue; // another site
      else {
        // npm shows the README without the rest of the repository, so it links the repository's pages in full.
        assert.notEqual(page, "README.md", `the README links ${target} by a relative path`);
        file = normalize(join(dirname(page), path)).replace(/\\/g, "/");
      }
      assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), `${page} links ${target}: there is no ${file}`);
      if (anchor !== undefined) {
        const into = existsSync(new URL(`../${file}/README.md`, import.meta.url)) ? `${file}/README.md` : file;
        assert.ok(anchors(read(into)).has(anchor), `${page} links ${target}: ${into} has no section #${anchor}`);
      }
      checked += 1;
    }
  }
  assert.ok(checked > 20, `only ${checked} links checked`);
});

test("every link to the documentation that src/ prints resolves, to the section it names", () => {
  const links = sources.flatMap((source) => [...source.matchAll(new RegExp(`${REPOSITORY}/blob/main/([^\\s#"\x60]+)#([\\w-]+)`, "g"))]);
  assert.ok(links.length > 0, "src/ prints no link to the documentation");
  for (const [link, file, anchor] of links) assert.ok(anchors(read(file!)).has(anchor!), `src/ prints ${link}: ${file} has no section #${anchor}`);
});

test("docs/README.md and the README's table link every page of the documentation", () => {
  const index = read("docs/README.md");
  const readme = section("README.md", "## Documentation");
  // A release's notes are a draft for GitHub's release page, not a page of the documentation to look up.
  for (const page of PAGES.filter((p) => p !== "README.md" && p !== "docs/README.md" && !p.startsWith("docs/release-"))) {
    const fromDocs = page.startsWith("docs/") ? page.slice("docs/".length) : `../${page}`;
    assert.ok(index.includes(`](${fromDocs})`), `docs/README.md does not link ${page}`);
    assert.ok(readme.includes(`](${REPOSITORY}/blob/main/${page})`), `the README's Documentation section does not link ${page}`);
  }
});

// ---------- SECURITY.md (T10.5) ----------

test("SECURITY.md gives the runtime dependencies, the packages they install and the limits as the package and config.ts have them", () => {
  const security = read("SECURITY.md").replace(/\s+/g, " ");
  const lock = JSON.parse(read("package-lock.json")) as { packages: Record<string, { dev?: boolean; devOptional?: boolean; hasInstallScript?: boolean }> };
  const installed = Object.entries(lock.packages).filter(([path, p]) => path !== "" && !p.dev && !p.devOptional);
  for (const name of Object.keys(JSON.parse(read("package.json")).dependencies)) assert.ok(security.includes(`\`${name}\``), name);
  assert.ok(security.includes(`; ${installed.length} packages with theirs`), `${installed.length} packages`);
  assert.deepEqual(installed.filter(([, p]) => p.hasInstallScript).map(([path]) => path), [], "no install script");
  assert.ok(security.includes(`at most ${config.categoricalMaxDistinct} distinct values, none longer than ${config.categoricalMaxValueLength} characters`));
  assert.ok(security.includes(`and ${config.sampleRowsShown} sample rows per relation`));
});

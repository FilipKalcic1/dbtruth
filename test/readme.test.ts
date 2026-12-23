import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { readEnvFile } from "../src/safety.js";
import { config } from "../src/config.js";
import { pictures } from "../scripts/readme-images.mjs";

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
/** The fenced code blocks of a page, in order, each with the language after its opening fence, or "". */
const fences = (markdown: string) => [...markdown.matchAll(/^```(\w*)\r?\n([\s\S]*?)^```\r?$/gm)].map((m) => ({ language: m[1]!, text: m[2]! }));
/** The modules a message to the user can come from: all but write.ts, whose words are those of the files it renders. */
const sources = readdirSync(new URL("../src/", import.meta.url))
  .filter((f) => f.endsWith(".ts") && f !== "write.ts")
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

/** What a run that goes well prints: doctor's ok and note lines, and the full run's progress. Not errors, so no rows. */
const REPORT = /^(ok |note |reading settings from |Sending to |contextualize: |verify: |write: |tokens: )/;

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
    const example = fences(section(page, "## Quick start")).find((fence) => fence.language === "")?.text ?? "";
    const file = join(mkdtempSync(join(tmpdir(), "dbtruth-readme-")), ".env");
    writeFileSync(file, example);
    const settings = readEnvFile(file);
    // A URL, a key, a model id and a number hold no spaces, so a value read with one has taken in the rest of its line,
    // such as a comment, which dbtruth keeps as part of the value.
    for (const [name, value] of Object.entries(settings)) assert.doesNotMatch(value, /\s/, `${page}: ${name} is read as "${value}"`);
    assert.deepEqual(Object.keys(settings), ["DATABASE_URL", "ANTHROPIC_API_KEY"], page);
  }
});

test("the quick start says which file an agent reads first, that dbtruth writes every one from the measurements, with a model or without, and where each query is", () => {
  const start = section("README.md", "## Quick start").replace(/\s+/g, " ");
  assert.ok(start.includes("Your agent reads `context/README.md` first: the joins that lose or multiply rows, every table with its size, the joins that hold, and what was not measured."), "what the file read first holds");
  assert.ok(start.includes("dbtruth writes them all from the measurements, with a model or without, so no two of them disagree."), "and that it is there on every run");
  assert.ok(start.includes("Each verdict's numbers and query are in `context/snapshot.json`."), "and where to check a surprising statement");
  // Up to 0.7.2 a second request had the model write it, and a run without a key wrote none.
  for (const page of PAGES) assert.doesNotMatch(read(page).replace(/\s+/g, " "), /model's summary of the verdicts|second request (?:to the model|, to write)|README\.md` and `(?:context\/)?ENTITIES\.md` (?:are|is) not written/, page);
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
  // Lines to read: a picture's own markup, six lines each, is none.
  const lines = readme.replace(/^<p align="center"><picture>\r?\n[\s\S]*?^<\/picture><\/p>\r?\n/gm, "").split("\n").length;
  assert.ok(lines < 200, `the README has ${lines} lines beside its pictures`);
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
    const text = withoutCode(read(page));
    for (const m of [...text.matchAll(/\]\(([^)\s]+)\)/g), ...text.matchAll(/ (?:href|src|srcset)="([^"\s]+)"/g)]) {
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

// ---------- what the README shows, and what it promises (T12.10) ----------

const RAW = "https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/";

/** The README's pictures: the sources of each in order, by their media, and its image. */
const shownPictures = () =>
  [...read("README.md").matchAll(/^<p align="center"><picture>\r?\n([\s\S]*?)^<\/picture><\/p>\r?$/gm)].map((m) => ({
    sources: [...m[1]!.matchAll(/<source media="([^"]+)" srcset="([^"]+)">/g)].map((source) => ({ media: source[1]!, file: source[2]! })),
    file: /<img [^>]*src="([^"]+)"/.exec(m[1]!)?.[1] ?? "",
    alt: /<img [^>]*alt="([^"]+)"/.exec(m[1]!)?.[1] ?? "",
  }));

test("each picture of the README is there for light and dark and for a wide and a narrow screen, and its text says what it shows", () => {
  const shown = shownPictures();
  assert.deepEqual(shown.map(({ file }) => /(\w+)-wide-light\.svg$/.exec(file)?.[1]), ["join", "answers", "steps", "agent", "check", "flow"]);
  for (const { sources, file, alt } of shown) {
    const name = /\/docs\/images\/(\w+)-wide-light\.svg$/.exec(file)?.[1];
    assert.ok(name, `the picture for a page that knows no <picture> is the wide, light one: ${file}`);
    // In the order a browser tries them: the first whose condition holds is shown.
    assert.deepEqual(sources, [
      { media: "(max-width: 640px) and (prefers-color-scheme: dark)", file: `${RAW}docs/images/${name}-narrow-dark.svg` },
      { media: "(max-width: 640px)", file: `${RAW}docs/images/${name}-narrow-light.svg` },
      { media: "(prefers-color-scheme: dark)", file: `${RAW}docs/images/${name}-wide-dark.svg` },
    ]);
    assert.ok(alt.length > 100, `${name}: "${alt}"`);
  }
  // No other image but the badges, so nothing old or drawn by hand is left on the page.
  const images = [...read("README.md").matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]!);
  assert.ok(images.every((url) => url.endsWith("/badge.svg") || url.startsWith("https://img.shields.io/")), images.join("\n"));
});

test("the pictures are what scripts/readme-images.mjs draws from the README, and docs/images/ holds no others", () => {
  const drawn = pictures(read("README.md"));
  const shown = shownPictures().flatMap(({ sources, file }) => [...sources.map((source) => source.file), file]);
  assert.deepEqual(Object.keys(drawn).sort(), shown.map((url) => url.slice(RAW.length)).sort());
  assert.deepEqual(readdirSync(new URL("../docs/images/", import.meta.url)).map((file) => `docs/images/${file}`).sort(), Object.keys(drawn).sort());
  for (const [path, picture] of Object.entries(drawn)) assert.equal(read(path).replace(/\r\n/g, "\n"), picture, `${path}: run node scripts/readme-images.mjs`);
});

test("the picture's words and numbers are the ones of the broken join in the file the README shows", () => {
  const readme = read("README.md");
  const line = /^> - \*\*BROKEN\*\* (.+)$/m.exec(readme)![1]!;
  const words = (path: string) => [...pictures(readme)[path]!.matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!.replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&"));
  for (const path of ["docs/images/join-wide-light.svg", "docs/images/join-narrow-dark.svg"]) {
    assert.ok(words(path).join(" ").endsWith(`BROKEN ${line}`), `${path}: ${words(path).join(" ")}`);
    for (const number of ["88.0%", "440 match", "60 do not", "60 of 500 orders point at"]) assert.ok(words(path).includes(number), `${path}: no "${number}"`);
  }
  // A number changed in the README changes the picture, so the files above no longer match it.
  assert.notDeepEqual(pictures(readme.replace("88.0% match (440 of 500 sampled), 60 orphans", "90.0% match (450 of 500 sampled), 50 orphans")), pictures(readme));
  assert.throws(() => pictures("no join"), /README\.md shows no broken join/);
});

test("the README's other pictures show the numbers of the table and of the comment beside them", () => {
  const readme = read("README.md");
  const words = (page: string, path: string) => [...pictures(page)[path]!.matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!);
  for (const screen of ["wide-light", "narrow-dark"]) {
    const answers = words(readme, `docs/images/answers-${screen}.svg`);
    assert.deepEqual(answers.filter((word) => /^\d+$/.test(word)), ["440", "500", "100", "200", "0", "120"], screen);
    for (const missing of ["60 orders missing, and no error", "100 orders missing, and no error", "120 cars missing, and no error"]) assert.ok(answers.includes(missing), `${screen}: no "${missing}"`);
    const check = words(readme, `docs/images/check-${screen}.svg`);
    for (const word of ["100.0%", "80.0%", "dbtruth: 1 regression, 11 unchanged", "confirmed 100.0%", "broken 80.0%"]) assert.ok(check.includes(word), `${screen}: no "${word}"`);
  }
  // A number changed in the README changes the picture; one that is gone stops the script.
  assert.notDeepEqual(pictures(readme.replace("finds **100**", "finds **90**")), pictures(readme));
  assert.throws(() => pictures(readme.replace("finds **100**", "finds some")), /README\.md's comparison/);
  assert.throws(() => pictures(readme.replace("| broken 80.0% |", "| broken |")), /README\.md's comment/);
});

test("the README says in plain words, before its first section, what goes wrong and what dbtruth does about it", () => {
  const head = read("README.md").slice(0, read("README.md").search(/^## /m));
  const plain = /^\*\*In plain words:\*\* (.+)$/m.exec(head)?.[1];
  assert.ok(plain, "no paragraph in plain words");
  // For a reader who writes no SQL: none of its words, and no code.
  assert.doesNotMatch(plain, /`|\b(?:SQL|JOIN|joins?|schema|foreign key|orphans?|MCP|CI)\b/i);
});

test("the pull request comment the README quotes is the one docs/check-and-ci.md shows, which a test compares with a real one", () => {
  const comment = fences(read("docs/check-and-ci.md")).find((fence) => fence.language === "markdown")!.text.replace(/\r\n/g, "\n");
  const quoted = section("README.md", "## Keep it true on every pull request").split(/\r?\n/).filter((line) => line.startsWith(">")).map((line) => line.replace(/^> ?/, "") + "\n").join("");
  assert.equal(quoted, comment.replace("<!-- dbtruth-check -->\n", ""));
});

test("the README links the Action where it first names it, for npm shows the workflow step as code alone", () => {
  const text = section("README.md", "## Keep it true on every pull request").replace(/^```[\s\S]*?^```\r?$/gm, "");
  const first = /\[?GitHub Action\b(?:\]\([^)]*\))?/.exec(text)?.[0];
  assert.equal(first, "[GitHub Action](https://github.com/FilipKalcic1/dbtruth-action)");
});

test("every workflow step that runs the Action names the version of dbtruth this is", () => {
  const { version } = JSON.parse(read("package.json")) as { version: string };
  for (const [page, steps] of [["README.md", 1], ["docs/check-and-ci.md", 2]] as const) {
    const named = fences(read(page)).filter((fence) => fence.language === "yaml").flatMap((fence) => fence.text.split(/^(?=\s*- )/m)).filter((step) => step.includes("uses: FilipKalcic1/dbtruth-action@"));
    assert.equal(named.length, steps, page);
    // Without it the Action runs a default of its own, which can be too old to read the snapshot this version writes.
    for (const step of named) assert.match(step, new RegExp(`^ +dbtruth-version: ${version.replace(/\./g, "\\.")}$`, "m"), page);
  }
});

test("every promise of the README has a way to check it, and its numbers are the package's", () => {
  const trust = section("README.md", "## Don't trust it, check it");
  const rows = [...trust.matchAll(/^\| (\*\*.+?) \| (.+?) \|$/gm)].map((m) => ({ promise: m[1]!, check: m[2]! }));
  assert.ok(rows.length >= 6, `${rows.length} promises`);
  // Something to run, or a file to read: not another sentence.
  for (const { promise, check } of rows) assert.match(check, /`[^`]+`|\]\(https:/, promise);
  // Its own are the packages src/ imports. package.json names theirs too, which fixes how many an install brings.
  const imports = readdirSync(new URL("../src/", import.meta.url)).filter((file) => file.endsWith(".ts")).flatMap((file) => [...read(`src/${file}`).matchAll(/^(?:import|\}) .*?["']((?:@[^/"']+\/)?[^."'/@:]+)(?:\/[^"']*)?["'];$/gm)].map((m) => m[1]!));
  assert.equal(new Set(imports).size, 5, [...new Set(imports)].join(", "));
  const { packages } = JSON.parse(read("package-lock.json")) as { packages: Record<string, { dev?: boolean; hasInstallScript?: boolean }> };
  assert.deepEqual(Object.entries(packages).filter(([path, p]) => path !== "" && !p.dev && p.hasInstallScript), []);
  assert.ok(trust.includes("Five dependencies, and no install script in them or in theirs."), "the package's own dependencies");
  const brought = Object.keys((JSON.parse(read("package.json")) as { dependencies: Record<string, string> }).dependencies).length;
  assert.ok(trust.includes(`All ${brought} packages an install brings are fixed at one version each`), `${brought} packages, each at one version`);
  assert.ok(trust.includes(`each is stopped after ${config.statementTimeoutSeconds} seconds, and no measurement starts once ${config.budgetSeconds} seconds are spent`), "the limits of config.ts");
  assert.ok(trust.includes("`pg_stat_activity`, where its connection is named `dbtruth`") && read("src/safety.ts").includes('application_name: "dbtruth"'), "the connection's name");
  // The line under the picture makes the same promises, and leads here.
  const head = read("README.md").slice(0, read("README.md").search(/^## /m));
  assert.match(head, /^\*\*Read-only\. [^*]*No account, no telemetry, no server of ours\.\*\*.*\]\(#dont-trust-it-check-it\)/m);
});

test("SECURITY.md gives an address to write to, and no page leaves one for later", () => {
  assert.match(read("SECURITY.md"), /^Write to `[^\s`@]+@[^\s`@]+\.[a-z]+` with what you found/m);
  for (const page of PAGES) assert.doesNotMatch(read(page), /\b(?:to be replaced|TODO|TBD)\b/, page);
});

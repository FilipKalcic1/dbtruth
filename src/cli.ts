#!/usr/bin/env node
// cli.ts: orchestrates one run, or one check, in order, writes the .env and the skill `init` starts a project with,
// hands `doctor` to doctor.ts, and `mcp` to mcp.ts with the settings it opens a connection with. Nothing else.

import { Command, Option, type OptionValues } from "commander";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { FAIL_ON, fails, remeasure, reportLines, reportMarkdown, type FailOn } from "./check.js";
import { EFFORT_ENV, EFFORT_FLAG, effortFor, resolveConfig, overridable, type Config, type Overrides } from "./config.js";
import { contextualize, declaredClaims } from "./contextualize.js";
import { doctor } from "./doctor.js";
import { leafIndex, extract, fitToContext, integerKeys, readCatalog } from "./extract.js";
import { serve } from "./mcp.js";
import { createModel, DEFAULT_MODEL, requestBody, validate, type Transport } from "./model.js";
import { connect, errorMessage, readDotEnv, readSettings, repositoryRoot, resolveDatabaseUrl } from "./safety.js";
import { claimsSchema, type Claims, type Verified } from "./schemas.js";
import { readInputFile, readSnapshot, serialize, toSnapshot } from "./snapshot.js";
import { assemble, describeKinds, EXIT_FAILURE, EXIT_FINDINGS, EXIT_OK, exitCode } from "./verdict.js";
import { verify } from "./verify.js";
import { OUTPUT_DIR, persist, SNAPSHOT_FILE, write } from "./write.js";

// package.json is one level up from both src/ under tsx and dist/ once installed.
const VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
const SNAPSHOT = `${OUTPUT_DIR}/${SNAPSHOT_FILE}`;
const DRY_RUN = `${OUTPUT_DIR}/dry-run-payload.json`;
// The skill, beside package.json in the package, and in .claude/ at the repository root once init --skill installs it.
const SKILL = "skills/dbtruth/SKILL.md";

export type RunOptions = {
  url?: string;
  /** The settings file to read instead of looking for .env, relative to cwd. */
  dotenv?: string;
  samples: boolean;
  reveal: string[];
  /** "table.column" entries whose values never leave the database (--hide), recorded in the snapshot for check. */
  hide?: string[];
  json: boolean;
  /** The file, relative to cwd, to write the first request's body to in place of sending anything. */
  dryRun?: string;
  /**
   * The file, relative to cwd, that holds the answer to the request --dry-run writes, from a model the user runs
   * themselves (their coding agent), read in place of asking the API.
   */
  claims?: string;
  flags: Overrides;
  cwd: string;
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
};

export type RunDeps = {
  /** Test hook: replaces the API transport so the loop runs without the network. */
  transport?: Transport;
};

export async function run(opts: RunOptions, deps: RunDeps = {}): Promise<number> {
  // 1. The settings, the tunables and the database URL.
  const found = setup(opts);
  if (!found) return EXIT_FAILURE;
  const { env, cfg, url } = found;

  // 2. Prove the API is reachable with this key and model before touching the database. Sends only the model id. A dry
  // run sends nothing at all, and nor does a run without a key: it measures what the schema declares.
  // An answer from a file is read, kind and size checked, before anything connects; it is validated once the tables are
  // known. A run with one sends nothing to a model, with a key or without.
  const model = env.ANTHROPIC_MODEL || DEFAULT_MODEL;
  const answer = opts.claims === undefined ? undefined : readInputFile(opts.cwd, opts.claims, `--claims ${opts.claims}: no such file`);
  if (typeof answer === "object") {
    opts.err(answer.error);
    return EXIT_FAILURE;
  }
  const keyless = opts.dryRun === undefined && answer === undefined && !env.ANTHROPIC_API_KEY && !deps.transport;
  const ai =
    opts.dryRun === undefined && answer === undefined && !keyless
      ? createModel({
          rawDir: join(opts.cwd, OUTPUT_DIR),
          model,
          maxOutputTokens: cfg.modelMaxOutputTokens,
          ...(env.ANTHROPIC_API_KEY ? { apiKey: env.ANTHROPIC_API_KEY } : {}),
          ...(deps.transport ? { transport: deps.transport } : {}),
        })
      : undefined;
  await ai?.preflight();

  // 3. Connect through safety, prove read-only.
  const db = await connect(url, { ...cfg, warn: (message) => opts.err(`WARNING: ${message}`) });
  try {
    // 4. The catalog and the server's version, outside the budget; then extract, and trim to what the model can take.
    const catalog = await readCatalog(db);
    const version = await db.catalog("SELECT current_setting('server_version_num')::int AS num");
    if (!version.ok) throw new Error(`could not read the server version: ${version.message}`);
    const serverVersionNum = Number(version.rows[0]!.num);
    const hide = opts.hide ?? [];
    const raw = await extract(db, cfg, catalog, { samples: opts.samples, reveal: new Set(opts.reveal), hide: new Set(hide) });
    for (const miss of raw.unmatchedReveal) opts.err(`--reveal ${miss}: no such column, nothing revealed`);
    for (const miss of raw.unmatchedHide ?? []) opts.err(unmatchedHide(miss));
    // Trimmed to the model's input only where there is one to send it to.
    const { extract: extracted, reduced } = keyless || answer !== undefined ? { extract: raw, reduced: undefined } : fitToContext(raw, cfg);
    const effort = effortFor(extracted.schemaTokens, cfg);

    // 5. Disclosure, before the first call that carries data. Human-facing lines go to stderr so --json stays clean.
    if (keyless) opts.err("no ANTHROPIC_API_KEY: nothing is sent to a model; the run measures the joins the schema's foreign keys declare");
    else if (opts.claims !== undefined) opts.err(`--claims ${opts.claims}: nothing is sent to a model; the run measures the claims in that file`);
    else opts.err(
      `${ai ? "Sending" : "Would send"} to ${model} at effort ${effort}${cfg.modelEffort === "auto" ? ` (by schema size, ${extracted.schemaTokens} tokens)` : ""}: ` +
        `${extracted.tables.length} relations (${describeKinds(extracted.tables)})` +
        (extracted.skipped.length ? ` (${extracted.skipped.length} skipped)` : "") +
        (opts.samples
          ? `, schema, per-column statistics, the values of categorical columns and ${cfg.sampleRowsShown} sample rows per table with high-cardinality columns hidden (--with-samples on, --reveal: ${opts.reveal.length ? opts.reveal.join(", ") : "none"})`
          : `, schema and per-column statistics; no sample rows and no lists of values (--with-samples off, --reveal ignored)`) +
        (hide.length ? `; never the values of ${hide.join(", ")} (--hide)` : "") +
        (reduced ? `; ${reduced}` : "") +
        `. Nothing else leaves this machine.`,
    );
    if (opts.dryRun !== undefined) return dryRun(opts, opts.dryRun, requestBody(model, cfg.modelMaxOutputTokens, "contextualize", extracted, effort));

    // 7. Contextualize. 8. Verify. 9. Write. One progress line each, so a person can see it working.
    const t0 = performance.now();
    let claims: Claims;
    if (ai) claims = await contextualize(ai, extracted, { effort });
    else if (answer !== undefined) {
      // Checked as the API's reply is, against this database's tables. Unlike the API, a file is not asked twice.
      const read = validate(answer, claimsSchema(extracted.tables));
      if (!read.ok) {
        opts.err(`--claims ${opts.claims}: not an answer to the request --dry-run writes: ${read.error}`);
        return EXIT_FAILURE;
      }
      claims = read.value;
    } else claims = declaredClaims(extracted);
    const t1 = performance.now();
    opts.err(`contextualize: ${claims.tables.length} tables described, ${claims.relationships.length + claims.suspicions.length} claims to test, ${seconds(t1 - t0)}`);
    const measurements = await verify(db, cfg, extracted, claims, () => integerKeys(db, cfg, catalog), leafIndex(catalog));
    const verified = assemble(extracted, claims, measurements, cfg);
    const t2 = performance.now();
    opts.err(`verify: ${measurements.length} measurements, ${seconds(t2 - t1)}`);
    const { files, reduced: withheld } = await write(ai, verified, cfg, { effort });
    const modelMs = { contextualize: t1 - t0, write: performance.now() - t2 };
    opts.err(`write: ${Object.keys(files).length} files, ${seconds(modelMs.write)}${withheld ? `; ${withheld}` : ""}`);

    // 9. Write the files and the snapshot, print the summary, exit. The snapshot lists every relation of the catalog.
    const snapshot = serialize(toSnapshot(verified, catalog, cfg, { toolVersion: VERSION, serverVersionNum }, hide));
    const saved = persist(opts.cwd, { ...files, [SNAPSHOT]: snapshot });
    for (const f of saved.failed) opts.err(`could not write ${f.path}: ${f.error}`);
    if (opts.json) opts.out(JSON.stringify(verified, null, 2));
    for (const line of summary(verified, saved.written.length, db.budget().spentMs, modelMs, extracted.skipped, extracted.tables.filter((t) => t.rowSecurity).length)) opts.err(line);
    const used = ai?.usage();
    if (used && used.inputTokens > 0) opts.err(`tokens: ${used.inputTokens} in, ${used.outputTokens} out, ${used.calls} calls`);
    if (used?.effortDropped) opts.err(`note: ${model} did not accept the effort parameter; the calls ran at its default effort`);
    if (keyless) for (const line of withoutModel(claims.relationships.length)) opts.err(line);
    if (opts.claims !== undefined) for (const line of fromAgent(opts.claims)) opts.err(line);
    return exitCode(verified);
  } finally {
    await db.close();
  }
}

/** A --hide entry that named no column: said loudly, since the user meant something to stay hidden and nothing was. */
function unmatchedHide(entry: string): string {
  return `WARNING: --hide ${entry}: no such column, nothing hidden; name it as table.column, or schema.table.column outside public`;
}

/** What a run without a key wrote, what it did not and why, and how to get the rest. */
function withoutModel(joins: number): string[] {
  return [
    `without a model: context/tables/ and context/snapshot.json written, with the ${joins} joins the schema's foreign keys declare measured`,
    "not written: context/README.md and context/ENTITIES.md, what each table is for, the joins the schema does not declare, and the suspicions; each needs a model",
    "to add them: set ANTHROPIC_API_KEY (a key from console.anthropic.com) in .env or the environment and run again; npx dbtruth --dry-run first shows what would be sent",
    `or with no key: have your coding agent answer the request npx dbtruth --dry-run writes, and run npx dbtruth --claims <file> with its answer; see ${AGENT_AS_MODEL}`,
  ];
}

/** Where the docs say how a user's own coding agent answers prompt A in place of the API. */
const AGENT_AS_MODEL = "https://github.com/FilipKalcic1/dbtruth/blob/main/docs/agents.md#no-api-key-your-agent-as-the-model";

/** What a run with --claims wrote, and what it did not and why. */
function fromAgent(file: string): string[] {
  return [
    `from ${file}: context/tables/ and context/snapshot.json written, every claim in it measured on the database`,
    "not written: context/README.md and context/ENTITIES.md, which a run writes from a second request to the model; the per-table files hold what each table is for",
  ];
}

/** Writes the body of the request a run sends first to file, relative to cwd, and says so: 0, or 1 when it cannot be written. */
function dryRun(opts: Pick<RunOptions, "cwd" | "err">, file: string, body: object): number {
  try {
    const path = resolve(opts.cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(body, null, 2) + "\n");
  } catch (e) {
    opts.err(`could not write ${file}: ${errorMessage(e)}`);
    return EXIT_FAILURE;
  }
  opts.err(`dry run: nothing was sent; ${file} holds the request a run sends first. The second is written from the model's reply to the first, so it cannot be shown without the model.`);
  return EXIT_OK;
}

export type CheckOptions = {
  url?: string;
  /** The settings file to read instead of looking for .env, relative to cwd. */
  dotenv?: string;
  /** The snapshot to check, relative to cwd. */
  snapshot: string;
  failOn: FailOn;
  /** The report as JSON on out, and nothing else there. */
  json: boolean;
  /** The comment file, relative to cwd. */
  markdown?: string;
  /** Hidden besides the columns the snapshot names as hidden. */
  hide?: string[];
  flags: Overrides;
  cwd: string;
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
};

/**
 * Measures again what the snapshot claims, with no model: 0 when it passes under failOn, 2 when it fails, 1 when it
 * cannot run or cannot write the comment it was asked for.
 */
export async function runCheck(opts: CheckOptions): Promise<number> {
  const found = setup(opts);
  if (!found) return EXIT_FAILURE;
  // Read and checked before anything connects.
  const snapshot = readSnapshot(opts.cwd, opts.snapshot);
  if (typeof snapshot === "string") {
    opts.err(snapshot);
    return EXIT_FAILURE;
  }
  const db = await connect(found.url, { ...found.cfg, warn: (message) => opts.err(`WARNING: ${message}`) });
  try {
    const report = await remeasure(db, found.cfg, snapshot, opts.hide ?? []);
    for (const line of reportLines(report)) opts.err(line);
    // The comment first: a check that cannot write it has not done what it was asked, and prints no JSON.
    if (opts.markdown !== undefined) {
      const comment = reportMarkdown(report);
      try {
        writeFileSync(resolve(opts.cwd, opts.markdown), comment);
      } catch (e) {
        opts.err(`could not write ${opts.markdown}: ${errorMessage(e)}`);
        return EXIT_FAILURE;
      }
    }
    if (opts.json) opts.out(JSON.stringify(report, null, 2));
    return fails(report, opts.failOn) ? EXIT_FINDINGS : EXIT_OK;
  } finally {
    await db.close();
  }
}

export type McpOptions = Pick<RunOptions, "url" | "dotenv" | "flags" | "cwd" | "env" | "err"> & {
  /** The directory whose context/ the tools read and whose .env is looked for first, relative to cwd. */
  project?: string;
  /** describe_table lists the values of categorical columns, as a full run's --with-samples does; off by default. */
  samples?: boolean;
  /** "table.column" entries no tool reads a value of. */
  hide?: string[];
};

/**
 * Serves the MCP tools on stdin and stdout until the client closes stdin or the process is stopped: 0, or 1 when
 * --project names no directory. The project is --project, else CLAUDE_PROJECT_DIR, which Claude Code sets for the
 * servers it starts, else cwd. The settings are read, and the connection opened, when a tool first needs the database,
 * and again after a call that failed.
 */
export async function runMcp(opts: McpOptions): Promise<number> {
  const project = resolve(opts.cwd, opts.project ?? opts.env.CLAUDE_PROJECT_DIR ?? ".");
  if (opts.project !== undefined && !statSync(project, { throwIfNoEntry: false })?.isDirectory()) {
    opts.err(`--project ${opts.project}: no such directory`);
    return EXIT_FAILURE;
  }
  const open = async () => {
    // Printed as for any command, and when no settings are found, the failed call's answer too.
    const lines: string[] = [];
    const found = setup({
      ...opts,
      cwd: project,
      err: (line) => {
        lines.push(line);
        opts.err(line);
      },
    });
    if (!found) throw new Error(lines.join("\n"));
    return { db: await connect(found.url, { ...found.cfg, warn: (message) => opts.err(`WARNING: ${message}`) }), cfg: found.cfg };
  };
  await serve({ project, version: VERSION, open, err: opts.err, exposure: { samples: opts.samples ?? false, hide: opts.hide ?? [] } });
  return EXIT_OK;
}

/**
 * The .env init writes: the quick start's two settings and the model, each commented out, so that nothing in it is read
 * until a line is filled in. Every comment is a line of its own, since a value runs to the end of its line.
 */
const DOTENV = [
  "# Settings for dbtruth. Remove the # before each setting you use.",
  "# A value runs to the end of its line, so a comment goes on a line of its own.",
  "# DATABASE_URL=postgres://user:password@host:5432/dbname",
  "# ANTHROPIC_API_KEY=sk-ant-...",
  `# ANTHROPIC_MODEL=${DEFAULT_MODEL}`,
  "",
].join("\n");

/**
 * What init prints last, word for word as the quick start of docs/setup.md shows it, less the steps already done in dir: filling
 * in the .env once it sets both settings, as a run reads it (one that cannot be read, or the one init writes, sets
 * none), and the run once a snapshot is beside it. On native Windows npx is a batch file, which Claude Code
 * starts only through cmd. test/init.test.ts holds these and that page equal.
 */
function nextSteps(dir: string, platform: NodeJS.Platform): string[] {
  const values = readDotEnv(dir);
  const measured = statSync(join(dir, SNAPSHOT), { throwIfNoEntry: false })?.isFile();
  return [
    "next steps:",
    ...(values.DATABASE_URL && values.ANTHROPIC_API_KEY ? [] : ["  fill in .env"]),
    // Doctor stays once context/ is measured: in a clone of a repository that commits it, the .env is new.
    "  run npx dbtruth doctor",
    ...(measured ? [] : ["  run npx dbtruth"]),
    "  add this line to CLAUDE.md: Before writing SQL against this database, read `context/README.md` and the file in `context/tables/` for every table you touch.",
    `  add the MCP server to Claude Code: claude mcp add --transport stdio dbtruth -- ${platform === "win32" ? "cmd /c " : ""}npx -y dbtruth mcp`,
  ];
}

export type InitOptions = {
  cwd: string;
  /** process.platform: win32 is native Windows alone, since WSL reports linux. */
  platform: NodeJS.Platform;
  /** Also install the skill. */
  skill?: boolean;
  /** Replace the skill if it is there; never the .env. */
  force?: boolean;
  err: (line: string) => void;
};

/**
 * Writes DOTENV at the repository root, or in cwd outside a repository, unless a .env is there, then says whether
 * .gitignore ignores it; with skill, installs the skill under .claude/ there, refusing one that is there unless force
 * replaces it; last, says what to do next. It changes no existing file but a skill force replaces. 0 when done, 1 when
 * it could not write or refused to.
 */
export function runInit(opts: InitOptions): number {
  const here = realpathSync(opts.cwd);
  const dir = repositoryRoot(here) ?? here;
  const path = join(dir, ".env");
  // Both named relative to cwd as given, as a run names the settings file it reads.
  const file = relative(opts.cwd, path);
  const gitignore = relative(opts.cwd, join(dir, ".gitignore"));
  // A .env that could not be written leaves git nothing to judge and no next steps to give, but the skill is installed
  // all the same: a project whose .env is a directory, such as a virtualenv, reads its settings with --dotenv.
  let hasEnv = true;
  if (statSync(path, { throwIfNoEntry: false })?.isFile()) opts.err(`${file} already exists; left as it is`);
  else hasEnv = create(path, DOTENV, opts);
  if (hasEnv) {
    // Git judges the patterns in .gitignore: 0 ignored, 1 not, anything else no answer (git not found, no repository,
    // or one it refuses). The user's own ignore file is left out, since it covers no one else's clone, and --no-index
    // judges the patterns alone, so a .env already tracked is not reported as missing a line .gitignore has. Git is
    // started outside the repository and pointed at it with -C: Windows looks for a command in the working directory
    // first.
    const git = spawnSync("git", ["-C", dir, "-c", "core.excludesFile=", "check-ignore", "--quiet", "--no-index", ".env"], { cwd: tmpdir() });
    if (git.status === 1) opts.err(`WARNING: ${gitignore} does not ignore ${file}; add this line to it: .env`);
    else if (git.status !== 0) opts.err(`WARNING: git could not say whether ${gitignore} ignores ${file}; if it does not, add this line to it: .env`);
  }
  if (opts.skill) {
    const skill = join(dir, ".claude", SKILL);
    // A skill there may have been edited, so only --force replaces it.
    if (!opts.force && statSync(skill, { throwIfNoEntry: false })?.isFile()) {
      opts.err(`${relative(opts.cwd, skill)} already exists; pass --force to replace it`);
      return EXIT_FAILURE;
    }
    if (!create(skill, readFileSync(new URL(`../${SKILL}`, import.meta.url)), opts, opts.force)) return EXIT_FAILURE;
  }
  if (!hasEnv) return EXIT_FAILURE;
  for (const line of nextSteps(dir, opts.platform)) opts.err(line);
  return EXIT_OK;
}

/** Writes a new file at path, or in place of the one there with replace, and says so; false once it has said why not. */
function create(path: string, text: string | Buffer, opts: InitOptions, replace = false): boolean {
  const file = relative(opts.cwd, path);
  try {
    mkdirSync(dirname(path), { recursive: true });
    // rm removes a link, never what it points at. wx never opens what is there: a file that appeared since, or a
    // directory of that name, fails instead.
    if (replace) rmSync(path, { force: true });
    writeFileSync(path, text, { flag: "wx" });
  } catch (e) {
    opts.err(`could not write ${file}: ${errorMessage(e)}`);
    return false;
  }
  opts.err(`wrote ${file}`);
  return true;
}

/**
 * DATABASE_URL, ANTHROPIC_API_KEY, ANTHROPIC_MODEL and DBTRUTH_* from the environment, else from the settings file:
 * --dotenv, or the .env nearest to cwd up to the repository root. Undefined once it has said why a run cannot start.
 */
function setup(opts: Pick<RunOptions, "url" | "dotenv" | "flags" | "cwd" | "env" | "err">): { env: Record<string, string | undefined>; cfg: Config; url: string } | undefined {
  const settings = readSettings(opts.cwd, opts.dotenv, opts.env, opts.err);
  if (typeof settings === "string") {
    opts.err(settings);
    return undefined;
  }
  if (settings.elsewhere) opts.err(`reading settings from ${settings.file}`);
  const cfg = resolveConfig(settings.env, opts.flags);
  const url = resolveDatabaseUrl(opts.url, settings.env);
  if (!url) {
    for (const line of noDatabaseUrl(settings.file, settings.searched)) opts.err(line);
    return undefined;
  }
  return { env: settings.env, cfg, url };
}

/** Where DATABASE_URL was looked for, then one way to set it per line. */
function noDatabaseUrl(file: string | undefined, searched: { dir: string }[]): string[] {
  return [
    `no database URL: DATABASE_URL is not in the environment or in ${file ?? "a .env"}`,
    ...searched.map(({ dir }) => `  searched ${dir}`),
    "set it to postgres://user:password@host:5432/dbname in one of these ways:",
    `  in ${file ?? "a .env in one of those directories"}`,
    "  in the environment",
    "  with --url",
    "  in a file elsewhere, read with --dotenv <path>",
  ];
}

/** Part of the summary's format: how many relations not examined are named before the rest are counted. The snapshot marks every one. */
const NOT_EXAMINED_NAMED = 10;

/** The relations not examined, by name up to NOT_EXAMINED_NAMED and the rest counted, or nothing when every one was. */
function notExamined(skipped: string[]): string[] {
  if (skipped.length === 0) return [];
  const rest = skipped.length - NOT_EXAMINED_NAMED;
  return [`not examined: ${skipped.slice(0, NOT_EXAMINED_NAMED).join(", ")}${rest > 0 ? `, and ${rest} more` : ""}`];
}

function summary(v: Verified, fileCount: number, spentMs: number, modelMs: { contextualize: number; write: number }, skipped: string[], filtered: number): string[] {
  const count = (prefix: string, status: string) => Object.entries(v.verdicts).filter(([id, x]) => id.startsWith(prefix) && x.status === status).length;
  const rel = (s: string) => count("relationship:", s);
  const sus = (s: string) => count("suspicion:", s);
  // Confirmed, and matched as well by other keys: the match alone proves nothing, so they are counted apart from the
  // confirmed ones.
  const weak = Object.entries(v.verdicts).filter(([id, x]) => id.startsWith("relationship:") && x.status === "confirmed" && (x.measurement.numbers.alsoFits ?? 0) > 0).length;
  const broken = Object.entries(v.verdicts)
    .filter(([id, x]) => id.startsWith("relationship:") && x.status === "broken")
    .map(([id, x]) => `  ${id.slice("relationship:".length)}  hit rate ${(x.measurement.numbers.hit! * 100).toFixed(1)}%`);
  return [
    `dbtruth: ${v.database}`,
    `relations: ${v.relations}${v.fitsInContext ? " (fits in an agent's context)" : ""}`,
    ...notExamined(skipped),
    ...(filtered > 0
      ? [
          `row level security filters ${filtered} relation${filtered === 1 ? "" : "s"} for this role: their measurements are not taken, since the rows read are not all the rows`,
        ]
      : []),
    `relationships: ${rel("confirmed") - weak} confirmed, ${weak} on weak evidence, ${rel("broken")} broken, ${rel("rejected")} rejected, ${rel("unverifiable")} unverifiable, ${rel("empty")} empty`,
    ...broken,
    `suspicions: ${sus("confirmed")} confirmed, ${sus("rejected")} rejected, ${sus("unverifiable")} unverifiable, ${sus("empty")} empty`,
    ...emptyClaims(v),
    `entities: ${v.claims.entities.length}, questions for a human: ${v.claims.questions.length}`,
    `files written: ${fileCount} under ./${OUTPUT_DIR}/`,
    `database time: ${seconds(spentMs)}, model time: ${seconds(modelMs.contextualize + modelMs.write)} (contextualize ${seconds(modelMs.contextualize)}, write ${seconds(modelMs.write)})`,
  ];
}

function emptyClaims(v: Verified): string[] {
  const reasons = new Map<string, number>();
  for (const verdict of Object.values(v.verdicts)) {
    if (verdict.status !== "empty") continue;
    const reason = verdict.skipped ?? "no reason given";
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const total = [...reasons.values()].reduce((a, b) => a + b, 0);
  if (total === 0) return [];
  const ranked = [...reasons].sort(([, a], [, b]) => b - a);
  const shown = ranked.slice(0, 3).map(([reason, n]) => `${n} ${reason}`);
  const rest = ranked.slice(3);
  if (rest.length > 0) shown.push(`${rest.reduce((sum, [, n]) => sum + n, 0)} for ${rest.length} other reasons`);
  return [`empty: ${total} claim${total === 1 ? "" : "s"} with nothing to measure (${shown.join("; ")})`];
}

export async function main(argv: string[]): Promise<number> {
  const out = (line: string) => process.stdout.write(line + "\n");
  const err = (line: string) => process.stderr.write(line + "\n");
  // Set by the action commander runs; --help and --version exit before any does.
  let code = EXIT_FAILURE;
  const program = new Command()
    .name("dbtruth")
    .description("Verified database context for AI coding agents. Read-only, Postgres.")
    .version(VERSION, "-v, --version")
    // Options after a subcommand's name are its own, so doctor's --url is not taken for the full run's.
    .enablePositionalOptions();
  withDatabaseOptions(program)
    .option("--reveal <table.column>", "with --with-samples, show one hidden column's values to the model (repeatable)", collect)
    .option(HIDE_FLAG, HIDE_HELP, collect)
    .addOption(new Option("--with-samples", "also send the values of categorical columns and a few sample rows, other columns hidden").conflicts("samples"))
    .option("--no-samples", "the default since 0.5.0, kept so that scripts using it still run: schema and statistics only")
    .option("--json", "print the Verified object as JSON to stdout")
    .option("--dry-run [file]", `write the request a run sends first to this file (default ${DRY_RUN}) and send nothing; no API key needed`)
    .addOption(
      new Option("--claims <file>", "measure the answer to that request that your own coding agent wrote to this file, in place of asking the API; no API key needed").conflicts("dryRun"),
    )
    .option(`--${EFFORT_FLAG} <level>`, `auto, low, medium, high, xhigh or max (env ${EFFORT_ENV})`);
  withTunables(program);
  program.action(async (o) => {
    if (o.samples === false) err("note: --no-samples is the default since 0.5.0 and changes nothing; --with-samples sends sample rows and value lists");
    code = await run({
      url: o.url,
      dotenv: o.dotenv,
      samples: Boolean(o.withSamples),
      reveal: o.reveal ?? [],
      hide: o.hide ?? [],
      json: Boolean(o.json),
      // --dry-run= with no file is a dry run too, never a run that sends.
      ...(o.dryRun !== undefined ? { dryRun: typeof o.dryRun === "string" && o.dryRun !== "" ? o.dryRun : DRY_RUN } : {}),
      ...(o.claims !== undefined ? { claims: String(o.claims) } : {}),
      flags: overrides(o),
      cwd: process.cwd(),
      env: process.env,
      out,
      err,
    });
  });
  const doctorCommand = program.command("doctor").description("check what a full run needs, one line per check, without spending a token");
  withDatabaseOptions(doctorCommand).action(async (own) => {
      // Options before `doctor` are the program's, and would otherwise be dropped; its own, after its name, win.
      const o = { ...program.opts(), ...own };
      const ready = await doctor({ url: o.url, dotenv: o.dotenv, flags: overrides(o), cwd: process.cwd(), env: process.env, node: process.version, err });
      code = ready ? EXIT_OK : EXIT_FAILURE;
    });
  program
    .command("init")
    .description("write a .env to fill in at the repository root, and print the next steps")
    .option("--skill", "also install the skill that tells Claude Code when to read context/ and measure a join, at .claude/skills/dbtruth/SKILL.md")
    .option("--force", "with --skill, replace a skill that is there; the .env is never replaced")
    .action((own) => {
      code = runInit({ cwd: process.cwd(), platform: process.platform, skill: own.skill, force: own.force, err });
    });
  const check = program
    .command("check")
    .description("measure again what context/snapshot.json claims, without a model or an API key")
    .option("--snapshot <path>", "the snapshot to check, relative to the current directory", SNAPSHOT)
    .addOption(new Option("--fail-on <when>", "exit 2 on a regression or a stale item, on any change, or never").choices(FAIL_ON).default("regression"))
    .option("--json", "print the report as JSON to stdout")
    .option("--markdown <path>", "write the report as a pull request comment to this file, relative to the current directory")
    .option(HIDE_FLAG, `${HIDE_HELP}; the columns the snapshot hid stay hidden without it`, collect);
  withDatabaseOptions(check);
  withTunables(check);
  check.action(async (own) => {
    // As for doctor: the program's options before `check`, and its own after the name, which win.
    const o = { ...program.opts(), ...own };
    code = await runCheck({
      url: o.url,
      dotenv: o.dotenv,
      snapshot: o.snapshot,
      failOn: o.failOn,
      json: Boolean(o.json),
      markdown: o.markdown,
      hide: hidden(program.opts(), own),
      flags: overrides(o),
      cwd: process.cwd(),
      env: process.env,
      out,
      err,
    });
  });
  const mcp = program
    .command("mcp")
    .description("serve context/ and measurements to an agent over MCP on stdin and stdout, without a model or an API key")
    .option("--project <dir>", "the directory whose context/ the tools read and whose .env is looked for first (default: CLAUDE_PROJECT_DIR, else the current directory)")
    .option("--with-samples", "describe_table also lists the values of categorical columns, as a full run with --with-samples sends them; off by default")
    .option(HIDE_FLAG, HIDE_HELP, collect);
  withDatabaseOptions(mcp, ", relative to the project directory");
  withTunables(mcp);
  mcp.action(async (own) => {
    // As for check: the program's options before `mcp`, and its own after the name, which win. stdout is the protocol's.
    const o = { ...program.opts(), ...own };
    // Only its own: --with-samples before `mcp` is the full run's, and says nothing about what the tools answer.
    code = await runMcp({ url: o.url, dotenv: o.dotenv, project: o.project, samples: Boolean(own.withSamples), hide: hidden(program.opts(), own), flags: overrides(o), cwd: process.cwd(), env: process.env, err });
  });
  try {
    await program.parseAsync(argv);
  } catch (e) {
    err(`dbtruth: ${errorMessage(e)}`);
    return EXIT_FAILURE;
  }
  return code;
}

const HIDE_FLAG = "--hide <table.column>";
const HIDE_HELP = "never read or send this column's values, whatever else would show them (repeatable)";

/** --url and --dotenv, which every command that opens the database takes; dotenvNote says where a relative path starts. */
function withDatabaseOptions(command: Command, dotenvNote = ""): Command {
  return command
    .option("--url <url>", "database URL (else DATABASE_URL, else .env)")
    .option("--dotenv <path>", `read settings from this file instead of the nearest .env up to the repository root${dotenvNote}`);
}

/** One flag per tunable, as config.ts lists them. */
function withTunables(command: Command): Command {
  for (const o of overridable) command.option(`--${o.flag} <number>`, `override config (env ${o.env})`);
  return command;
}

/** The tunables given as flags, keyed as resolveConfig takes them. */
function overrides(o: OptionValues): Overrides {
  const flags: Overrides = {};
  for (const item of overridable) {
    const v = o[camel(item.flag)];
    if (v !== undefined) flags[item.path] = String(v);
  }
  if (o[camel(EFFORT_FLAG)] !== undefined) flags.modelEffort = String(o[camel(EFFORT_FLAG)]);
  return flags;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** --hide given before a subcommand's name and after it: both, since hiding more is never the wrong way to fail. */
function hidden(program: OptionValues, own: OptionValues): string[] {
  return [...new Set<string>([...(program.hide ?? []), ...(own.hide ?? [])])];
}

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function camel(flag: string): string {
  return flag.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

// Run only when invoked as the entry point, so tests can import run() without side effects.
const invokedAs = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedAs && invokedAs === realpathSync(fileURLToPath(import.meta.url))) {
  // Exit only once stdout has drained: a large --json reply piped to another process would otherwise be cut off.
  main(process.argv).then((code) => process.stdout.write("", () => process.exit(code)));
}

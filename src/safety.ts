// safety.ts: the ONLY module that imports pg, and the only way to reach the database.
//
// Guarantees, in order of importance:
//   1. Every statement runs in a transaction of its own, opened READ ONLY with its statement timeout set LOCAL, and
//      always rolled back. Nothing is set on the session: behind a pooler in transaction mode a session is not a
//      server connection, and a setting on it would stay on whichever server connection it ran on, for the next
//      client of the pool, while dbtruth's own next statement ran on another without it. The transaction is one
//      message, and so one round trip, where the server times each statement of a message on its own (Postgres 13
//      and later) and the statement has no bind parameters; otherwise three. At connect time the server is asked to
//      confirm the transaction mode it will enforce, and a trivial write is attempted inside such a transaction; any
//      refusal is fine, only an accepted write disproves anything, and then the caller is warned loudly.
//   2. Only SELECT / WITH statements are issued through query(), one to a call. A text with a semicolon in it is
//      never sent: no statement dbtruth builds holds one, and without one a text is a single statement, which cannot
//      end the read-only transaction it runs in. So even a text built wrongly can read, and cannot write.
//   3. Every statement has a timeout, and a timeout is a skipped measurement, not a crash. Connecting has the same limit.
//   4. A wall-clock budget covers all sampling and measuring; once spent, query() skips instead of running.
//   5. A lost connection is an error that stops the run: it is never reported as "nothing found". One lost while idle is
//      reported by the next statement, not by a crash.
//   6. The connection URL is never logged, stored or returned. A failed connection is told in a sentence of our own,
//      never the driver's message, which can hold the user, the host and the database.
//   7. A statement that failed is told in the server's words only where they cannot quote a value from a row, and
//      otherwise by its code alone.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import pg from "pg";

export type Row = Record<string, unknown>;

export type QueryResult =
  | { ok: true; rows: Row[] }
  | { ok: false; reason: "timeout" | "budget" | "refused" | "error"; message: string; sqlState?: string };

export type Db = {
  /** current_database(), safe to print. */
  readonly database: string;
  /** true when the server confirmed a read-only transaction mode, or refused the write attempt as read-only. */
  readonly readOnlyProven: boolean;
  query(sql: string, params?: unknown[]): Promise<QueryResult>;
  /**
   * Like query, but outside the budget: for the handful of catalog reads that describe the
   * schema. Still read-only, still bounded by the statement timeout.
   */
  catalog(sql: string, params?: unknown[]): Promise<QueryResult>;
  budget(): { budgetMs: number; spentMs: number; remainingMs: number; exhausted: boolean };
  close(): Promise<void>;
};

/** What connect returns: a Db, and what a session that keeps it across MCP tool calls needs. */
export type Connection = Db & {
  /** A new budget of this many seconds with nothing spent: one per MCP tool call. */
  resetBudget(seconds: number): void;
  /** Why the server or the network closed the connection, once one has; undefined while it is open. */
  lost(): string | undefined;
};

export type SafetyOptions = {
  statementTimeoutSeconds: number;
  budgetSeconds: number;
  warn?: (message: string) => void;
};

// Postgres SQLSTATE codes and classes.
const READ_ONLY_SQL_TRANSACTION = "25006";
/** Where docs/setup.md shows the SQL for a role that can only read, which the warning for an unproven session points to. */
const READ_ONLY_ROLE = "https://github.com/FilipKalcic1/dbtruth/blob/main/docs/setup.md#a-role-that-can-only-read";
const QUERY_CANCELED = "57014";
const INVALID_CATALOG_NAME = "3D000";
const CONNECTION_EXCEPTION_CLASS = "08";
const DATA_EXCEPTION_CLASS = "22";
const INVALID_AUTHORIZATION_CLASS = "28";
const OPERATOR_INTERVENTION_CLASS = "57";
/** PL/pgSQL's errors, RAISE and ASSERT among them, in whatever words the function that raised them chose. */
const PLPGSQL_ERROR_CLASS = "P0";
/** The server function that refuses a connection pg_hba.conf does not admit: an unencrypted one where SSL is required. */
const PG_HBA_REFUSAL = "ClientAuthentication";
/**
 * The server functions that end a statement or a session: at a timeout, a cancel or a shutdown, and on a replica at a
 * conflict with recovery, which has a function of its own since Postgres 17.
 */
const INTERRUPTS: readonly string[] = ["ProcessInterrupts", "ProcessRecoveryConflictInterrupt"];
/**
 * The server functions whose words name an object, a command or a setting, and never a value: the two above, the one
 * that refuses a privilege, and the one that refuses a write in a read-only transaction.
 */
const QUOTE_NO_VALUE: readonly string[] = [...INTERRUPTS, "aclcheck_error", "PreventCommandIfReadOnly"];
/** What pg's own connect timeout fails with: this message, and no code. */
const PG_CONNECT_TIMEOUT = "timeout expired";
/** Datatype problems that a comparison as text can get around. */
export const DATATYPE_MISMATCH_STATES: readonly string[] = ["42804", "42883", "42846"];
/** What the server finds wrong with a name it looked up: no such column, no such table, or no operator or function for these types. */
const WRONG_NAME_STATES: readonly string[] = ["42703", "42P01", ...DATATYPE_MISMATCH_STATES];

const MS_PER_SECOND = 1000;

/** server_version_num of Postgres 13.0, the first to time each statement of a message that holds several on its own. */
const TIMES_EACH_STATEMENT_SINCE = 130000;
/** Where the statement's answer stands among those of a transaction sent whole: BEGIN, SET LOCAL, the statement, ROLLBACK. */
const STATEMENT_RESULT = 2;
/** What separates the statements of one text. */
const STATEMENT_SEPARATOR = ";";

/**
 * Whether a transaction can travel whole, in one message: open it, set its timeout, run the statement, roll back.
 * Before Postgres 13 the timer a message's first statement started ran on over the rest, so a timeout set by one
 * statement of a message did not bound the next: under a session whose own timeout is longer, the statement would run
 * past dbtruth's. There the transaction is opened in a message of its own, and the statement's timer starts with it.
 */
export function wholeTransactionInOneMessage(serverVersionNum: number): boolean {
  return serverVersionNum >= TIMES_EACH_STATEMENT_SINCE;
}

/** KEY=value pairs from a .env file in cwd, or {} when there is none or it cannot be read. Values are never printed. */
export function readDotEnv(cwd: string): Record<string, string> {
  try {
    return readEnvFile(join(cwd, ".env"));
  } catch {
    return {};
  }
}

/** KEY=value pairs from one settings file; throws when it cannot be read. Values are never printed. */
export function readEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

/**
 * The .env nearest to start, looking up to the repository root: the first directory with a .git,
 * a directory or, in a worktree or submodule, a file. Outside a repository only start is searched,
 * so an unrelated ~/.env is never read. The nearest file is used whole, never merged with another;
 * one that cannot be read is listed in searched with its error, and the search goes on. A directory named
 * .env, such as a Python virtualenv, is not a settings file and is passed over like a missing one.
 */
export function findDotEnv(start: string): { path?: string; values: Record<string, string>; searched: { dir: string; error?: string }[] } {
  // From the real path, so a symlinked directory is searched where it really is.
  const from = realpathSync(start);
  const root = repositoryRoot(from) ?? from;
  const searched: { dir: string; error?: string }[] = [];
  for (let dir = from; ; dir = dirname(dir)) {
    const path = join(dir, ".env");
    try {
      if (statSync(path, { throwIfNoEntry: false })?.isFile()) return { path, values: readEnvFile(path), searched: [...searched, { dir }] };
      searched.push({ dir });
    } catch (e) {
      searched.push({ dir, error: errorMessage(e) });
    }
    if (dir === root) return { values: {}, searched };
  }
}

/** The first directory from dir upward that holds a .git, or undefined when none does up to the filesystem or drive root. */
export function repositoryRoot(dir: string): string | undefined {
  while (!existsSync(join(dir, ".git"))) {
    if (dirname(dir) === dir) return undefined;
    dir = dirname(dir);
  }
  return dir;
}

export type Settings = {
  /** The environment over the file's values. */
  env: Record<string, string | undefined>;
  /** The file read, relative to cwd as given. */
  file?: string;
  /** Whether that file is outside cwd, judged on real paths, so a symlinked cwd's own .env is not. */
  elsewhere: boolean;
  searched: { dir: string; error?: string }[];
};

/**
 * What every command reads DATABASE_URL, ANTHROPIC_API_KEY, ANTHROPIC_MODEL and DBTRUTH_* from: the environment, over
 * the file dotenv names, relative to cwd, or else over the .env findDotEnv finds. A .env that could not be read is
 * reported through warn, so a file used further up is no surprise; never a value. When the file dotenv names does not
 * exist or cannot be read, the line that says so instead.
 */
export function readSettings(cwd: string, dotenv: string | undefined, environment: Record<string, string | undefined>, warn: (line: string) => void): Settings | string {
  let found: ReturnType<typeof findDotEnv>;
  if (dotenv) {
    const path = resolve(cwd, dotenv);
    if (!existsSync(path)) return `--dotenv ${dotenv}: no such file`;
    try {
      found = { path, values: readEnvFile(path), searched: [] };
    } catch (e) {
      return `--dotenv ${dotenv}: could not read it (${errorMessage(e)})`;
    }
  } else {
    found = findDotEnv(cwd);
  }
  // Relative to cwd as given, not its real path, because Windows resolves ".." as written.
  for (const { dir, error } of found.searched) {
    if (error) warn(`could not read ${relative(cwd, join(dir, ".env"))} (${error})`);
  }
  return {
    env: { ...found.values, ...environment },
    file: found.path && relative(cwd, found.path),
    elsewhere: found.path !== undefined && realpathSync(dirname(found.path)) !== realpathSync(cwd),
    searched: found.searched,
  };
}

/**
 * DATABASE_URL from --url, then the environment (merged with .env by the caller). Never printed, so white space pasted
 * with it, which is a wrong host or database to the server, would be a mistake nobody can see: it is left out.
 */
export function resolveDatabaseUrl(flagUrl: string | undefined, env: Record<string, string | undefined>): string | undefined {
  return flagUrl?.trim() || env.DATABASE_URL?.trim() || undefined;
}

export async function connect(url: string, opts: SafetyOptions): Promise<Connection> {
  // pg sets no limit on connecting, and a host that drops packets would hold the run for the system's TCP timeout.
  const timeoutMs = Math.max(1, Math.round(opts.statementTimeoutSeconds * MS_PER_SECOND));
  let client: pg.Client;
  let lost: string | undefined;
  try {
    // Inside the try: the driver parses the URL and reads the certificate files it names here, and its errors quote them.
    client = new pg.Client({ connectionString: url, application_name: "dbtruth", connectionTimeoutMillis: timeoutMs });
    // pg reports a connection the server or the network closed as an 'error' event, and one no listener hears ends the
    // process: a restart, pg_terminate_backend, idle_session_timeout or a serverless database suspending would kill an
    // idle MCP server, and a full run waiting on the model would die with Node's stack trace. The first reason is kept,
    // and the next statement throws it.
    client.on("error", (e) => (lost ??= errorMessage(e)));
    await client.connect();
  } catch (e) {
    throw new Error(connectFailure(e, opts.statementTimeoutSeconds));
  }
  // Before anything is read: the password has crossed already, and the rows would follow it.
  if (plainTextAcrossNetwork(client.host, Boolean(client.ssl), url, process.env.PGSSLMODE)) opts.warn?.(PLAIN_TEXT_ACROSS_NETWORK);

  // What opens the transaction every statement runs in. A pooler in transaction mode keeps one server connection for
  // a whole transaction, so both settings hold for the statement, and neither outlives it.
  const begin = `BEGIN READ ONLY; SET LOCAL statement_timeout = ${timeoutMs}`;

  let proof: Awaited<ReturnType<typeof proveReadOnly>>;
  try {
    proof = await proveReadOnly(client, begin);
  } catch (e) {
    await client.end();
    const state = sqlState(e);
    throw new Error(`the server accepted the connection but refused to set up a read-only session${state ? ` (${state})` : ""}`);
  }
  if (!proof.proven) {
    opts.warn?.(`the session asked for read-only mode but could not prove it: ${proof.detail}. dbtruth still issues only SELECT statements. Connect as a role that can only read: ${READ_ONLY_ROLE}`);
  }

  let budgetMs = opts.budgetSeconds * MS_PER_SECOND;
  let spentMs = 0;

  const oneMessage = wholeTransactionInOneMessage(proof.serverVersionNum);

  // One transaction at a time. Two statements started together, as two MCP tool calls can, would otherwise interleave
  // on the one connection: the second could run after the first's rollback, outside any transaction, or inside the
  // first's after it failed and be refused for it.
  let idle: Promise<unknown> = Promise.resolve();
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = idle.then(work);
    // The next turn waits for this one to end, either way; its outcome, an error included, goes to its own caller.
    idle = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn;
  }

  /**
   * The statement in a transaction of its own, and what the server answered for it. The budget is charged the round
   * trip that carries the statement, as it was when a statement had no transaction of its own: the round trips that
   * only open or end one lengthen a run on a distant server, but never leave a measurement out.
   */
  async function inOwnTransaction(sql: string, params: unknown[], budgeted: boolean): Promise<unknown> {
    const charged = async <T>(roundTrip: () => Promise<T>): Promise<T> => {
      const started = performance.now();
      try {
        return await roundTrip();
      } finally {
        if (budgeted) spentMs += performance.now() - started;
      }
    };
    if (!oneMessage || params.length > 0) return inTransaction(client, begin, () => charged(() => client.query(sql, params)));
    let results: unknown;
    try {
      // The statement on lines of its own: one that ends in a line comment would comment the rollback out.
      results = await charged(() => client.query(`${begin};\n${sql}\n; ROLLBACK`));
    } catch (e) {
      // The server skips what follows a failed statement, the rollback with it, and the transaction stays open.
      if (!endedSession(e)) await client.query("ROLLBACK");
      throw e;
    }
    return Array.isArray(results) ? results[STATEMENT_RESULT] : results;
  }

  async function run(sql: string, params: unknown[], budgeted: boolean): Promise<QueryResult> {
    if (!isReadStatement(sql)) {
      return { ok: false, reason: "refused", message: "dbtruth only issues SELECT statements" };
    }
    // Checked here and not by the server, which without bind parameters runs every statement a text holds: after a
    // COMMIT among them, the rest would run outside the read-only transaction. No lexing, so nothing to get wrong: a
    // semicolon inside a quoted name is refused too, and that relation is reported unmeasured.
    if (sql.includes(STATEMENT_SEPARATOR)) {
      return { ok: false, reason: "refused", message: "dbtruth sends one statement at a time, and this text holds a semicolon" };
    }
    if (lost !== undefined) throw new Error(`database connection lost: ${lost}`);
    if (budgeted && spentMs >= budgetMs) {
      return { ok: false, reason: "budget", message: "time budget exhausted" };
    }
    let result: unknown;
    try {
      result = await inTurn(() => inOwnTransaction(sql, params, budgeted));
    } catch (e) {
      const state = sqlState(e);
      // A driver error has no SQLSTATE, and leaves nothing to say that the connection still holds.
      if (state === undefined || endedSession(e)) {
        // The server's reason, when it gave one, is truer than the driver's words for the socket it closed after it,
        // which the listener may have heard first.
        if (state !== undefined) lost = errorMessage(e);
        throw new Error(`database connection lost: ${errorMessage(e)}`);
      }
      return { ok: false, reason: state === QUERY_CANCELED ? "timeout" : "error", message: statementFailure(e, state), sqlState: state };
    }
    // One statement was sent, so one result comes back; anything else is the driver's doing, and stops the run.
    if (!isOneResult(result)) throw new Error("the driver answered one statement with something other than one result");
    return { ok: true, rows: result.rows };
  }

  return {
    database: proof.database,
    readOnlyProven: proof.proven,
    query: (sql, params = []) => run(sql, params, true),
    catalog: (sql, params = []) => run(sql, params, false),
    budget() {
      return { budgetMs, spentMs, remainingMs: Math.max(0, budgetMs - spentMs), exhausted: spentMs >= budgetMs };
    },
    resetBudget(seconds) {
      budgetMs = seconds * MS_PER_SECOND;
      spentMs = 0;
    },
    // A function, not a getter, so that a copy made with a spread still reads the connection.
    lost: () => lost,
    // At once, a transaction in flight with it: the server rolls back what a closed connection left open. Waiting for
    // the turn would hold a SIGTERM for as long as a statement waits on a lock.
    async close() {
      await client.end();
    },
  };
}

/**
 * Runs work in a transaction opened by begin, in a message of its own, and rolls it back whatever happened. A failed
 * statement has aborted the transaction, and only the rollback ends it: without one the next BEGIN would run inside
 * it. That holds for begin itself, whose second statement can fail after its first opened the transaction. A rollback
 * that fails throws, and the caller takes that for the lost connection it is.
 */
async function inTransaction<T>(client: pg.Client, begin: string, work: () => Promise<T>): Promise<T> {
  let result: T;
  try {
    await client.query(begin);
    result = await work();
  } catch (e) {
    if (!endedSession(e)) await client.query("ROLLBACK");
    throw e;
  }
  await client.query("ROLLBACK");
  return result;
}

/**
 * Two proofs inside one transaction, opened as every statement's is and always rolled back. First the server states
 * the transaction mode it will enforce. Then a trivial write is attempted: the one write-shaped statement this tool
 * ever sends, expected to be refused. Any refusal is fine; a role without CREATE privilege refuses it with 42501 and
 * is read-only all the same. Only an accepted write disproves anything.
 */
async function proveReadOnly(client: pg.Client, begin: string): Promise<{ proven: boolean; detail: string; database: string; serverVersionNum: number }> {
  return inTransaction(client, begin, async () => {
    // The same read names the database and the server's version, which connect needs, at no round trip of their own.
    const read = await client.query(
      "SELECT current_setting('transaction_read_only') AS mode, current_database() AS db, current_setting('server_version_num')::int AS version",
    );
    const row = read.rows[0] as Row;
    const mode = String(row.mode);
    const server = { database: String(row.db), serverVersionNum: Number(row.version) };
    try {
      await client.query("CREATE TABLE dbtruth_preflight_must_fail (x int)");
      return { ...server, proven: false, detail: "the server accepted a CREATE TABLE inside what should be a read-only transaction" };
    } catch (e) {
      const state = sqlState(e) ?? "unknown";
      if (mode === "on") return { ...server, proven: true, detail: `transaction_read_only is on; the write was refused with SQLSTATE ${state}` };
      if (state === READ_ONLY_SQL_TRANSACTION) return { ...server, proven: true, detail: "the write was refused as a read-only transaction" };
      return { ...server, proven: false, detail: `transaction_read_only is ${mode} and the write was refused only with SQLSTATE ${state}` };
    }
  });
}

/** One statement's answer, as the driver gives it: an object with its rows. Several statements' answers come as a list. */
function isOneResult(result: unknown): result is { rows: Row[] } {
  return typeof result === "object" && result !== null && !Array.isArray(result) && "rows" in result && Array.isArray(result.rows);
}

/**
 * One sentence for each common reason a connection fails, and otherwise the code alone: never the driver's message,
 * which can hold the user, the host and the database from the URL.
 */
function connectFailure(e: unknown, timeoutSeconds: number): string {
  const code = sqlState(e);
  const because = (cause: string) => `could not connect to the database: ${cause}`;
  if (code === "ECONNREFUSED") return because("nothing is listening at the host and port in the URL; check them, and that the server is running");
  if (code === "ENOTFOUND") return because("the host in the URL was not found; check its spelling");
  if (e instanceof pg.DatabaseError && e.routine === PG_HBA_REFUSAL) {
    return because("the server's access rules refused this connection; if the server requires SSL, add sslmode=verify-full to the URL");
  }
  if (code?.startsWith(INVALID_AUTHORIZATION_CLASS)) return because("authentication failed; check the user and password in the URL");
  if (code === INVALID_CATALOG_NAME) return because("the database named in the URL does not exist on that server");
  if (e instanceof Error && e.message === PG_CONNECT_TIMEOUT) {
    return because(`the server did not answer within ${timeoutSeconds}s; check the host and port in the URL, and any firewall on the way`);
  }
  if (code) return `could not connect to the database (${code})`;
  return "could not connect to the database";
}

/**
 * The statement was answered by ending the session: a class 08 connection exception or a class 57 shutdown, not a
 * cancelled statement, from the server's interrupts or from a pooler, whose errors name no server function. The code
 * alone does not say so: a function can raise any, and a foreign table whose server is down fails with class 08, and the
 * session goes on after either. No transaction is left to roll back, and a rollback sent anyway fails on the closed
 * connection in the driver's words, which would be thrown in place of the server's. A driver error, with no SQLSTATE,
 * is not taken for one: the connection may still be open, its transaction with it.
 */
function endedSession(e: unknown): boolean {
  const state = sqlState(e);
  if (state === undefined || state === QUERY_CANCELED) return false;
  if (!state.startsWith(CONNECTION_EXCEPTION_CLASS) && !state.startsWith(OPERATOR_INTERVENTION_CLASS)) return false;
  const routine = e instanceof pg.DatabaseError ? e.routine : undefined;
  return routine === undefined || INTERRUPTS.includes(routine);
}

/**
 * What is told of a statement that failed. The server's words can quote a value from a row, and the code does not say
 * when they do: text cast to regclass fails with the code of a missing table, and a function raises any message under any
 * code. So they are passed on only where they cannot:
 *   - A wrong name with a position is in the text dbtruth sent, which holds names and never a value. In a statement a
 *     function built it has an internal position instead, and in a row's text it has none. A position alone does not say
 *     as much: text cast to a type's name is read by the server's own parser, and since Postgres 14 the syntax error it
 *     raises has a position in the row's text, and quotes it.
 *   - A few server functions word theirs from the catalog, a command or a setting.
 * Anything else is told by its code. An error of the driver's own is not in the server's words, and says nothing of a row.
 */
function statementFailure(e: unknown, state: string): string {
  if (state.startsWith(DATA_EXCEPTION_CLASS) || state.startsWith(PLPGSQL_ERROR_CLASS)) return `a value could not be read (SQLSTATE ${state})`;
  if (!(e instanceof pg.DatabaseError)) return errorMessage(e);
  const wrongNameSent = e.position !== undefined && WRONG_NAME_STATES.includes(state);
  if (wrongNameSent || QUOTE_NO_VALUE.includes(e.routine ?? "")) return errorMessage(e);
  return `the statement failed (SQLSTATE ${state})`;
}

/** What connect warns of a connection that crosses a network in plain text. It names no host, user or database. */
export const PLAIN_TEXT_ACROSS_NETWORK =
  "the connection is not encrypted, and the server is not on this machine: the password and the rows dbtruth reads cross the network as plain text. End the URL with ?sslmode=verify-full, or with ?sslmode=disable if a plain connection is meant";

/** The sslmode that says a plain connection is meant, in the URL or in PGSSLMODE, as libpq and pg read it. */
const SSLMODE_DISABLE = "disable";

/**
 * Whether the connection crosses a network in plain text without having been asked to. pg encrypts a connection only
 * when the URL or PGSSLMODE asks it to, and one that asked and could not have it fails to connect: pg falls back to
 * nothing. So a connection made without TLS is plain text, and it crosses a network unless the server is on this
 * machine: localhost, an address in 127.0.0.0/8, ::1, or a Unix socket's directory. sslmode=disable, in the URL's own
 * parameter or in PGSSLMODE, says plain text is meant. A URL the URL parser cannot read names no sslmode here, so such a
 * connection is warned of.
 */
export function plainTextAcrossNetwork(host: string, encrypted: boolean, url: string, pgsslmode: string | undefined): boolean {
  if (encrypted || onThisMachine(host)) return false;
  const sslmode = URL.canParse(url) ? new URL(url).searchParams.get("sslmode") : null;
  return sslmode !== SSLMODE_DISABLE && pgsslmode !== SSLMODE_DISABLE;
}

/** A host that names this machine: a Unix socket's directory, localhost, an address in 127.0.0.0/8, or ::1. */
function onThisMachine(host: string): boolean {
  if (host.startsWith("/")) return true;
  const bare = host.replace(/^\[(.*)\]$/, "$1");
  return bare === "localhost" || bare === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare);
}

function isReadStatement(sql: string): boolean {
  return /^\s*(select|with)\b/i.test(sql);
}

function sqlState(e: unknown): string | undefined {
  return typeof e === "object" && e !== null && "code" in e && typeof (e as { code: unknown }).code === "string"
    ? (e as { code: string }).code
    : undefined;
}

/** The words of whatever was thrown: an Error's message, each of an AggregateError's, or the value as text. */
export function errorMessage(e: unknown): string {
  if (e instanceof AggregateError) return e.errors.map(errorMessage).join("; ");
  if (e instanceof Error) return e.message || (sqlState(e) ?? e.name);
  return String(e);
}

// ---------- Postgres type families, by declared type, never by column name ----------

/** The functions that print numbers, uuids, dates and times, booleans, enums, network addresses and bit strings. */
const PRINT_NO_TEXT: readonly string[] = [
  "int2out", "int4out", "int8out", "numeric_out", "float4out", "float8out", "cash_out", "oidout", "uuid_out",
  "date_out", "time_out", "timetz_out", "timestamp_out", "timestamptz_out", "interval_out", "boolout", "enum_out",
  "inet_out", "cidr_out", "macaddr_out", "macaddr8_out", "bit_out", "varbit_out",
];

/**
 * Whether a type's values can hold no text, as a condition on pg_type t. It asks which function prints them: a domain
 * takes that from the type under it, however deep, and neither the type's name nor its schema changes it. The list is
 * closed, so any other type counts as one that can: text under any name, json, bytea; an array, a range or a composite
 * type, whose own entry does not say what it holds; and a type an extension adds.
 */
export const HOLDS_NO_TEXT = `t.typoutput = ANY ('{${PRINT_NO_TEXT.map((f) => `pg_catalog.${f}`).join(", ")}}'::regproc[])`;

/**
 * Whether a type is a domain over a date or a timestamp, as a condition on pg_type t: asked, as above, of the function
 * that prints its values, since a domain is printed by a name of its own, which can say anything.
 */
export const DOMAIN_OVER_TIME = "(t.typtype = 'd' AND t.typoutput = ANY ('{pg_catalog.date_out, pg_catalog.timestamp_out, pg_catalog.timestamptz_out}'::regproc[]))";

/**
 * A date or a timestamp, as the catalog writes the type of a column that is one: the whole of what it writes, since a
 * domain's name can begin the same way. An array of them is not, its values being no single date.
 */
export function isTimeType(type: string): boolean {
  return /^(date|timestamp(\(\d+\))? with(out)? time zone)$/.test(type);
}

/** A column that holds dates or timestamps: typed as one, or as a domain over one, which extract marks. */
export function isTimeColumn(c: { type: string; dated?: true }): boolean {
  return c.dated === true || isTimeType(c.type);
}

/** Whether a type compares its values without regard to case: citext, in whatever schema the extension is. */
export function isCaselessType(type: string): boolean {
  return /(?:^|\.)citext$/.test(type);
}

/** smallint, integer or bigint, as the catalog writes a column's type; an array of them, or a domain over one, is not. */
export function isIntegerType(type: string): boolean {
  return ["smallint", "integer", "bigint"].includes(type.trim().toLowerCase());
}

// ---------- SQL text helpers: every module that builds SQL uses these ----------

/** Double-quoted identifier. */
export function q(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/**
 * What a relation is called everywhere outside SQL: its table's name in public, schema.table elsewhere, and never what
 * another relation is called. So a table of public with a dot in its name carries its schema too, or it would read as a
 * table of another schema; and a schema with a dot or a quote in its name is quoted, so the first dot outside quotes
 * always ends the schema.
 */
export function displayName(schema: string, table: string): string {
  return schema === "public" && !table.includes(".") ? table : `${schemaPrefix(schema)}${table}`;
}

function schemaPrefix(schema: string): string {
  return `${/[."]/.test(schema) ? q(schema) : schema}.`;
}

/** The relation's own name, without the schema its display name may carry. */
export function bareName(t: { schema: string; name: string }): string {
  const prefix = schemaPrefix(t.schema);
  return t.name.startsWith(prefix) ? t.name.slice(prefix.length) : t.name;
}

/** "schema"."table" for a relation, from its display name. */
export function qualified(t: { schema: string; name: string }): string {
  return `${q(t.schema)}.${q(bareName(t))}`;
}

/**
 * The relations dbtruth describes, as a condition on pg_class c joined to pg_namespace n: tables, partitioned tables,
 * views and materialized views outside the system schemas and the temporary schemas, whose tables are not the user's
 * schema: another session's cannot be read from this one, and this session's own, behind a pooler that shares server
 * sessions, are another client's. Partitions match too; the extract folds them into their parent.
 */
/**
 * Whether row level security filters the relation `c` for the connected role: the role sees only the rows its policies
 * allow, so what a measurement reads is a slice of the table. The server's own answer, which reads flags and
 * memberships and never a policy: a superuser and a role with BYPASSRLS pass over every policy, and so does the owner
 * of a relation that does not FORCE ROW LEVEL SECURITY, where the owner is any role with the owner's privileges. That
 * includes a member of the owning role that inherits them, which a comparison with current_user alone, up to 0.6.0,
 * told its relations were filtered (T12.3). Read by `extract` for the relations and by `doctor` for its count; one
 * definition, so neither can drift from the other (T8.3).
 */
export const FILTERED_BY_ROW_SECURITY = "row_security_active(c.oid)";

export const DESCRIBED_RELATIONS =
  "c.relkind IN ('r', 'p', 'v', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%' " +
  "AND NOT pg_is_other_temp_schema(n.oid) AND n.oid <> pg_my_temp_schema()";

export type SampleConfig = {
  sampleRows: number;
  sampleOversample: number;
  sampleSeed: number;
  sampleWholeLeafMaxPages: number;
  sampleMaxLeafBranches: number;
  join: { confirmed: number };
};

/** One leaf of a partition tree: an ordinary table that holds rows, named so it can be sampled on its own. */
export type Leaf = { schema: string; name: string; pages: number };

/**
 * How TABLESAMPLE picks rows. SYSTEM takes whole pages, so it reads only the pages it keeps, but rows that sit together
 * on disk, such as one bad import's, come into a sample all together or not at all. BERNOULLI keeps each row on its
 * own, which reads every page, as a full scan does, and gives a share that moves far less from one seed to another.
 */
export type SampleMethod = "system" | "bernoulli";

/** The SQL keyword of each method, so that the text of a statement never comes from the setting itself. */
const SAMPLE_METHOD_SQL: Record<SampleMethod, string> = { system: "SYSTEM", bernoulli: "BERNOULLI" };

/**
 * A bounded source of rows, wrapped in parentheses: a plain LIMIT when the table is no larger than
 * the sample or when random is false, otherwise TABLESAMPLE by method, SYSTEM unless given, sized from
 * the row estimate to yield about sampleRows rows, repeatable so two statements see the same rows, and
 * cut only when the estimate was low by more than sampleOversample (rows come in file order, so a cut
 * keeps the oldest, and the extract sizes such a relation again).
 *
 * Given the leaves of a partitioned parent, each is read on its own instead of the parent once. Naming the
 * parent pushes one percentage, derived from the whole tree, down to every leaf, and SYSTEM picks whole
 * pages: over a leaf of a few pages that returns all of its rows or none of them, never a share, so an
 * anomaly that lives only there is lost on a page lottery the fixed seed reproduces. So the small leaves,
 * those of at most sampleWholeLeafMaxPages pages, are read whole, which is a few pages and cannot be lost,
 * the smallest first, while together they hold no more rows than a join may lose of a sample and still be
 * confirmed: read whole they count for more than their share, and up to there what is wrong in them alone
 * is seen and turns no join over. The other small ones are sampled row by row, which reads their few pages
 * and draws no lots, and the rest by the method given, all at the parent's percentage. The whole ones come
 * first, so a LIMIT that cuts takes from the sampled share, and not from them. A tree of more leaves than
 * sampleMaxLeafBranches is sampled over the parent as before: the statement would cost more to plan than
 * the sample costs to read.
 */
export function sampleSource(
  t: { schema: string; name: string; rowEstimate: number },
  cfg: SampleConfig,
  random = true,
  method: SampleMethod = "system",
  leaves?: Leaf[],
): string {
  if (!random || t.rowEstimate <= cfg.sampleRows) return `(SELECT * FROM ${qualified(t)} LIMIT ${cfg.sampleRows})`;
  const percent = Number(((cfg.sampleRows / t.rowEstimate) * 100).toPrecision(4));
  const sampled = (of: { schema: string; name: string }, by = method) =>
    `SELECT * FROM ${qualified(of)} TABLESAMPLE ${SAMPLE_METHOD_SQL[by]} (${percent}) REPEATABLE (${cfg.sampleSeed})`;
  const limit = `LIMIT ${cfg.sampleRows * cfg.sampleOversample}`;
  if (!leaves || leaves.length === 0 || leaves.length > cfg.sampleMaxLeafBranches) {
    return `(${sampled(t)} ${limit})`;
  }
  const isSmall = (l: Leaf) => l.pages <= cfg.sampleWholeLeafMaxPages;
  const whole = new Set<Leaf>();
  // In pages, at as many rows to a page as the tree has on the whole.
  let room = ((cfg.sampleRows * (1 - cfg.join.confirmed)) / t.rowEstimate) * leaves.reduce((sum, l) => sum + l.pages, 0);
  for (const l of leaves.filter(isSmall).sort((a, b) => a.pages - b.pages)) {
    if (l.pages > room) break;
    whole.add(l);
    room -= l.pages;
  }
  // Whole first, then sampled; within each group the catalog's order is kept, so the statement is the same on a rerun.
  const branches = [
    ...leaves.filter((l) => whole.has(l)).map((l) => `SELECT * FROM ${qualified(l)}`),
    ...leaves.filter((l) => !whole.has(l)).map((l) => sampled(l, isSmall(l) ? "bernoulli" : method)),
  ];
  return `(SELECT * FROM (${branches.join("\n       UNION ALL ")}) s ${limit})`;
}

/**
 * Runs a statement built over a sampled source, with its bind parameters. If the sampled form is
 * rejected (a relation that does not support TABLESAMPLE, for one), the plain LIMIT form is tried
 * once, with the same parameters. Timeouts and the budget are not retried.
 */
export async function querySampled(
  db: Db,
  t: { schema: string; name: string; rowEstimate: number },
  cfg: SampleConfig,
  build: (source: string) => string,
  params: unknown[] = [],
  method: SampleMethod = "system",
  leaves?: Leaf[],
): Promise<{ source: string; result: QueryResult }> {
  const sampled = sampleSource(t, cfg, true, method, leaves);
  const plain = sampleSource(t, cfg, false);
  let source = sampled;
  let result = await db.query(build(source), params);
  if (!result.ok && result.reason === "error" && sampled !== plain) {
    source = plain;
    result = await db.query(build(source), params);
  }
  return { source, result };
}

// Loads Pagila, the outside database of section 5.5, at the commit eval/pagila.json pins (BUILD_PLAN.md, T9.1), so
// that a run on it can be scored against that key and compared with the runs of other releases.
//
//   node scripts/load-pagila.mjs --url postgres://USER:PASSWORD@HOST:PORT/postgres [--database pagila] [--from DIR]
//
// --url is a superuser's connection to any database of the server; the dump is loaded into a new database (an existing
// one is refused). Both files are fetched from the pinned commit, or read from --from, and checked against their
// sha256 before anything is loaded. Behind an HTTPS proxy, run it with NODE_USE_ENV_PROXY=1 (Node 22.21 and later).
//
// The dump is from a pg_dump newer than many servers, so on an older one:
//   - before Postgres 18 a generated column without STORED is virtual, which 18 brought: the one such column,
//     film.rentals_to_breakeven, gets STORED;
//   - before Postgres 17 three objects fail and are left out, none of which a run reads: the transaction_timeout
//     setting, the films_per_customer_rental view (JSON_TABLE) and the welcome_message login event trigger;
//   - the dump assigns every object to the role postgres, which a server set up with another superuser lacks: it is
//     created, without login and not a superuser. An event trigger must belong to a superuser, so where postgres is
//     not one (from Postgres 17, which has login event triggers) welcome_message stays with the user who loads it.
// The dump is loaded without stopping at the first error, as those must be passed over; any error not listed above
// fails the load. Nothing is analyzed: a freshly loaded database is what a user's first run meets.

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import pg from "pg";
import { readKey } from "./eval.mjs";

const KEY = fileURLToPath(new URL("../eval/pagila.json", import.meta.url));
const GENERATED = "rentals_to_breakeven smallint GENERATED ALWAYS AS (ceil((replacement_cost / rental_rate))),";

/** The schema file as a server of this major version can load it. */
export function patchForServer(schema, major) {
  if (major >= 18) return schema;
  if (!schema.includes(GENERATED)) throw new Error("the generated column to patch is not in the dump: has the pin changed?");
  return schema.replace(GENERATED, GENERATED.replace(/,$/, " STORED,"));
}

/** The errors psql may print loading the dump on a server of this major version, where the role postgres is or is
 * not a superuser; any other fails the load. */
export function expectedFailures(major, postgresIsSuperuser = true) {
  if (major >= 17) return postgresIsSuperuser ? [] : [/ERROR: {2}permission denied to change owner of event trigger "welcome_message"/];
  return [
    /ERROR: {2}unrecognized configuration parameter "transaction_timeout"/,
    /ERROR: {2}syntax error at or near "AS"/, // JSON_TABLE ... AS json_table_path_0, in films_per_customer_rental
    /ERROR: {2}relation "public\.films_per_customer_rental" does not exist/,
    /ERROR: {2}unrecognized event name "login"/,
    /ERROR: {2}event trigger "welcome_message" does not exist/,
  ];
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function fetchPinned(pin, from) {
  const files = {};
  for (const { name, sha256: wanted } of pin.files) {
    let bytes;
    if (from) bytes = readFileSync(join(from, name));
    else {
      const repository = new URL(pin.repository).pathname.replace(/^\/|\.git$/g, "");
      const url = `https://raw.githubusercontent.com/${repository}/${pin.commit}/${name}`;
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
      bytes = Buffer.from(await response.arrayBuffer());
    }
    const got = sha256(bytes);
    if (got !== wanted) throw new Error(`${name}: sha256 ${got}, the pin says ${wanted}`);
    files[name] = bytes.toString("utf8");
  }
  return files;
}

async function main() {
  const { values } = parseArgs({ options: { url: { type: "string" }, database: { type: "string", default: "pagila" }, from: { type: "string" } } });
  if (!values.url) throw new Error("give --url, a superuser's connection to the server: node scripts/load-pagila.mjs --url postgres://USER:PASSWORD@HOST:PORT/postgres");
  const { pin } = readKey(KEY);
  const files = await fetchPinned(pin, values.from);

  const admin = new pg.Client({ connectionString: values.url });
  await admin.connect();
  let major;
  let postgresIsSuperuser = false;
  try {
    major = Math.floor(Number((await admin.query("SELECT current_setting('server_version_num') AS v")).rows[0].v) / 10000);
    const exists = await admin.query({ text: "SELECT 1 FROM pg_database WHERE datname = $1", values: [values.database] });
    if (exists.rows.length > 0) throw new Error(`the database ${values.database} exists already; drop it, or give --database another name`);
    const role = await admin.query("SELECT rolsuper FROM pg_roles WHERE rolname = 'postgres'");
    if (role.rows.length === 0) {
      await admin.query("CREATE ROLE postgres NOLOGIN");
      console.log("created the role postgres, without login, which the dump assigns its objects to");
    } else postgresIsSuperuser = role.rows[0].rolsuper === true;
    await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(values.database)}`);
  } finally {
    await admin.end();
  }

  const dir = mkdtempSync(join(tmpdir(), "dbtruth-pagila-"));
  const schema = patchForServer(files["pagila-schema.sql"], major);
  writeFileSync(join(dir, "pagila-schema.sql"), schema);
  writeFileSync(join(dir, "pagila-data.sql"), files["pagila-data.sql"]);
  const target = new URL(values.url);
  target.pathname = `/${encodeURIComponent(values.database)}`;

  const expected = expectedFailures(major, postgresIsSuperuser);
  const unexpected = [];
  let passed = 0;
  for (const name of ["pagila-schema.sql", "pagila-data.sql"]) {
    const r = spawnSync("psql", ["-X", "-q", "-d", target.toString(), "-f", join(dir, name)], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (r.error) throw new Error(`could not run psql: ${r.error.message}`);
    for (const line of r.stderr.split("\n").filter((l) => /\b(ERROR|FATAL):/.test(l))) {
      if (expected.some((e) => e.test(line))) passed += 1;
      else unexpected.push(line);
    }
  }
  if (unexpected.length > 0) throw new Error(`loading failed where the dump is not known to fail:\n${unexpected.join("\n")}`);
  console.log(
    `loaded ${values.database} on Postgres ${major} from ${pin.repository} at ${pin.commit.slice(0, 12)}` +
      `${schema === files["pagila-schema.sql"] ? "" : ", rentals_to_breakeven STORED"}, ${passed} known failures passed over`,
  );
  return 0;
}

const invokedAs = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedAs === realpathSync(fileURLToPath(import.meta.url))) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(`load-pagila: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    },
  );
}

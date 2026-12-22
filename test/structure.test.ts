import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const srcDir = fileURLToPath(new URL("../src/", import.meta.url));
const modules = readdirSync(srcDir).filter((f) => f.endsWith(".ts"));

test("only safety.ts imports pg and only model.ts imports the Anthropic SDK", () => {
  assert.ok(modules.includes("safety.ts"));
  assert.ok(modules.includes("model.ts"));
  for (const file of modules) {
    const source = readFileSync(join(srcDir, file), "utf8");
    const importsPg = /from\s+["']pg["']/.test(source) || /require\(\s*["']pg["']\s*\)/.test(source);
    const importsSdk = /["']@anthropic-ai\/sdk/.test(source);
    assert.equal(importsPg, file === "safety.ts", `${file} must ${file === "safety.ts" ? "" : "not "}import pg`);
    assert.equal(importsSdk, file === "model.ts", `${file} must ${file === "model.ts" ? "" : "not "}import the SDK`);
  }
});

test("every module loads without side effects (cli.ts is the entry point and is excluded)", async () => {
  for (const file of modules) {
    if (file === "cli.ts") continue;
    await import(new URL(`../src/${file.replace(/\.ts$/, ".js")}`, import.meta.url).href);
  }
});

test("dependency direction matches the spec", () => {
  const allowed: Record<string, string[]> = {
    "cli.ts": ["config", "safety", "extract", "contextualize", "verify", "verdict", "write", "schemas", "model", "doctor", "snapshot", "check", "mcp"],
    "config.ts": [],
    "safety.ts": [],
    "model.ts": ["config"],
    "extract.ts": ["safety", "config", "schemas"],
    "contextualize.ts": ["model", "schemas"],
    "verify.ts": ["safety", "schemas", "config"],
    "verdict.ts": ["config", "schemas"],
    "write.ts": ["model", "schemas"],
    "schemas.ts": [],
    "doctor.ts": ["safety", "model", "config"],
    "snapshot.ts": ["schemas", "config"],
    // safety for the Db type only, as write.ts imports model for its types.
    "check.ts": ["schemas", "config", "extract", "verify", "verdict", "snapshot", "safety"],
    // safety for the Connection type only.
    "mcp.ts": ["config", "safety", "extract", "verify", "verdict", "schemas", "snapshot", "check", "write"],
  };
  for (const file of modules) {
    const source = readFileSync(join(srcDir, file), "utf8");
    const local = [...source.matchAll(/from\s+["']\.\/([a-z]+)\.js["']/g)].map((m) => m[1]!);
    const permitted = allowed[file];
    assert.ok(permitted, `${file} is not in the module list of the spec`);
    for (const dep of local) {
      assert.ok(permitted.includes(dep), `${file} must not import ./${dep}`);
    }
  }
});

test("check.ts and snapshot.ts never import model", () => {
  // Nor through a module they import: check runs without a model, and loading one would load the Anthropic SDK.
  const imports = (file: string) => [...readFileSync(join(srcDir, file), "utf8").matchAll(/from\s+["']\.\/([a-z]+)\.js["']/g)].map((m) => `${m[1]}.ts`);
  for (const start of ["check.ts", "snapshot.ts"]) {
    const reached = new Set([start]);
    for (const file of reached) for (const dep of imports(file)) reached.add(dep);
    assert.ok(!reached.has("model.ts"), `${start} reaches model.ts through ${[...reached].join(", ")}`);
  }
});

test("only mcp.ts imports the MCP SDK, whose version is pinned", () => {
  assert.ok(modules.includes("mcp.ts"));
  for (const file of modules) {
    const importsSdk = /["']@modelcontextprotocol\//.test(readFileSync(join(srcDir, file), "utf8"));
    assert.equal(importsSdk, file === "mcp.ts", `${file} must ${file === "mcp.ts" ? "" : "not "}import the MCP SDK`);
  }
  // Exact versions, so no install brings in a release of the server, or of the client its tests use, nobody tested.
  const { dependencies, devDependencies } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as Record<string, Record<string, string>>;
  assert.match(dependencies!["@modelcontextprotocol/server"] ?? "", /^\d+\.\d+\.\d+$/);
  assert.match(devDependencies!["@modelcontextprotocol/client"] ?? "", /^\d+\.\d+\.\d+$/);
});

test("the MCP SDK and zod are outside the advisories known of them, in package.json and in the lock", () => {
  const { dependencies, devDependencies } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as Record<string, Record<string, string>>;
  const { packages } = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8")) as { packages: Record<string, { version: string }> };
  const atLeast = (version: string, floor: string) => {
    const [a, b] = [version, floor].map((v) => v.split(".").map(Number)) as [number[], number[]];
    const at = a.findIndex((n, i) => n !== b[i]);
    return at < 0 || a[at]! > b[at]!;
  };
  // GHSA-jm63-cq47-j5jp, GHSA-46jr-4wx8-v453 and GHSA-rvq5-wwqv-78pq cover the server from 2.0.0 to 2.2.x.
  const server = dependencies!["@modelcontextprotocol/server"]!;
  assert.ok(atLeast(server, "2.3.0"), `@modelcontextprotocol/server ${server} in package.json`);
  assert.equal(packages["node_modules/@modelcontextprotocol/server"]!.version, server, "the lock's server");
  // The tests speak to the server with the client of the same release.
  assert.equal(devDependencies!["@modelcontextprotocol/client"], server);
  assert.equal(packages["node_modules/@modelcontextprotocol/client"]!.version, server, "the lock's client");
  // GHSA-mrhx-c7xc-m3w5 covers zod below 4.6.6.
  const zod = dependencies!["zod"]!;
  assert.ok(atLeast(zod, "4.6.6"), `zod ${zod} in package.json`);
  assert.ok(atLeast(packages["node_modules/zod"]!.version, "4.6.6"), `zod ${packages["node_modules/zod"]!.version} in the lock`);
  // The server needs @opentelemetry/api from 2.5.0 on. It is off unless asked for and dbtruth never asks, but SECURITY.md
  // says there is no telemetry, and that is easier to believe with no such package installed.
  assert.deepEqual(Object.keys(packages).filter((path) => path.includes("telemetry")), []);
});

test("package.json names every package an install brings, each at one exact version, the one the tests ran with", () => {
  const { dependencies } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as Record<string, Record<string, string>>;
  const { packages } = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8")) as { packages: Record<string, { version: string; dev?: boolean; devOptional?: boolean }> };
  // npm answers a range with the newest version of the day, which nothing here has run. The packages only another one
  // asks for are named as well: a range inside a package then finds the version already there. A second version of one
  // would lie under the package that asks for it, where no name in package.json reaches it, and fails here by its path.
  const installed = Object.entries(packages).filter(([path, p]) => path !== "" && !p.dev && !p.devOptional);
  assert.deepEqual(dependencies, Object.fromEntries(installed.map(([path, p]) => [path.slice("node_modules/".length), p.version])));
});

test("no module of src/ opens a connection of its own, and git is the only program one starts", () => {
  // What SECURITY.md and the README promise: the database through safety.ts, the API through model.ts, and nothing else.
  // So no other package that could reach a network, and nothing of Node's or the language's that can.
  const packages = new Set(["@anthropic-ai/sdk", "@modelcontextprotocol/server", "@modelcontextprotocol/server/stdio", "commander", "pg", "zod"]);
  const builtins = new Set(["node:child_process", "node:crypto", "node:fs", "node:os", "node:path", "node:perf_hooks", "node:url"]);
  for (const file of modules) {
    const source = readFileSync(join(srcDir, file), "utf8");
    for (const m of source.matchAll(/(?:\bfrom|^import)\s+["']([^."'][^"']*)["']/gm)) assert.ok(packages.has(m[1]!) || builtins.has(m[1]!), `${file} imports ${m[1]}`);
    // The words alone, called or not: under another name a function of these would not be seen where it is called.
    assert.doesNotMatch(source, /\b(?:fetch|WebSocket|EventSource|XMLHttpRequest|require|eval|globalThis|getBuiltinModule)\b|\b(?:import|Function)\s*\(|\bprocess\.binding\b/, file);
    // git says whether .gitignore covers the .env that init writes.
    const started = [...source.matchAll(/(?<![.\w])(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\(([^,)]*)/g)].map((m) => m[1]);
    assert.deepEqual(started, file === "cli.ts" ? ['"git"'] : [], file);
    assert.equal(source.includes("node:child_process"), file === "cli.ts", file);
  }
});

test("mcp.ts never loads model.ts at run time", () => {
  // Through the modules it imports for more than types, which TypeScript erases: write.ts imports model's types only.
  const loads = (file: string) => [...readFileSync(join(srcDir, file), "utf8").matchAll(/^import (?!type )[^;]*?from\s+["']\.\/([a-z]+)\.js["']/gm)].map((m) => `${m[1]}.ts`);
  const reached = new Set(["mcp.ts"]);
  for (const file of reached) for (const dep of loads(file)) reached.add(dep);
  assert.ok(reached.has("write.ts") && reached.has("check.ts"), `the walk reached ${[...reached].join(", ")}`);
  assert.ok(!reached.has("model.ts"), `mcp.ts reaches model.ts through ${[...reached].join(", ")}`);
});

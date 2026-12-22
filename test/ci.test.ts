import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** The jobs of a workflow by name, each the text under it without its comments. */
function jobs(file: string): Record<string, string> {
  const text = read(file).replace(/^\s*#.*\n/gm, "").replace(/ +# .*$/gm, "");
  const [, ...parts] = text.slice(text.search(/^jobs:$/m)).split(/^  ([a-z]+):\n/m);
  return Object.fromEntries(parts.flatMap((part, i) => (i % 2 === 0 ? [[part, parts[i + 1]!]] : [])));
}

test("CI runs the oldest Postgres and Node the README promises, and the newest", () => {
  const ci = read(".github/workflows/ci.yml");
  const readme = read("README.md");
  const postgres = JSON.parse(/^\s+postgres: (\[.*\])$/m.exec(ci)![1]!) as string[];
  const node = JSON.parse(/^\s+node: (\[.*\])$/m.exec(ci)![1]!) as string[];
  assert.deepEqual(postgres, ["12", "14", "16", "18"]);
  assert.deepEqual(node, ["20", "22"]);
  assert.equal(/Postgres (\d+) or newer/.exec(readme)?.[1], postgres[0], "the README's minimum Postgres is the first in the matrix");
  assert.equal(/Node (\d+) or newer/.exec(readme)?.[1], node[0], "the README's minimum Node is the first in the matrix");
});

test("every fixture file is an init script of docker-compose.yml, which CI loads in the same order", () => {
  const mounted = [...read("docker-compose.yml").matchAll(/test\/fixtures\/([A-Za-z0-9_]+\.sql)/g)].map((m) => m[1]);
  const files = readdirSync(new URL("./fixtures/", import.meta.url)).filter((f) => f.endsWith(".sql"));
  assert.deepEqual([...mounted].sort(), files.sort(), "a fixture file that is not mounted is loaded neither by docker compose nor by CI");
  assert.match(read(".github/workflows/ci.yml"), /grep -o 'test\/fixtures\/\[A-Za-z0-9_\]\*\\\.sql' docker-compose\.yml/, "CI reads the order from docker-compose.yml");
});

test("fixture_template is created last, from postgres, after every other fixture file", () => {
  // CI loads the files in the order the lines list them, the image in the order of the names they are mounted as.
  const mounts = [...read("docker-compose.yml").matchAll(/test\/fixtures\/([A-Za-z0-9_]+\.sql):\/docker-entrypoint-initdb\.d\/([^:]+):ro/g)];
  assert.equal(mounts.at(-1)?.[1], "template.sql", "the last line");
  const names = mounts.map((m) => m[2]!);
  assert.deepEqual([...names].sort(), names, "and the last name");
  // A database cannot be copied while a session is connected to it, and each file starts connected to fixture.
  assert.match(read("test/fixtures/template.sql"), /^\\connect postgres\r?\nCREATE DATABASE fixture_template TEMPLATE fixture IS_TEMPLATE true ALLOW_CONNECTIONS false;$/m);
});

test("the release workflow is started by hand on main, publishes with npm's trusted publishing, and tags after", () => {
  const release = read(".github/workflows/release.yml");
  const on = /^on:\n((?:[ \t].*\n|\n)*)/m.exec(release)?.[1] ?? "";
  assert.match(on, /^\s+workflow_dispatch:/m, "started by hand");
  assert.doesNotMatch(on, /^\s+(push|pull_request|release|schedule):/m, "and by nothing else");
  assert.match(release, /^\s+if: github\.ref == 'refs\/heads\/main'$/m, "only from main");
  assert.match(release, /^\s+id-token: write(\s+#.*)?$/m, "npm trusts the workflow by its OIDC token");
  assert.doesNotMatch(release, /NPM_TOKEN|NODE_AUTH_TOKEN|_authToken|secrets\./, "so no npm token is stored anywhere");
  assert.match(release, /require\("\.\/package\.json"\)\.version/, "the version typed must be package.json's");
  const publish = release.indexOf("npm publish");
  const tag = release.indexOf("gh release create");
  assert.ok(publish > 0 && tag > publish, "the tag is made only once the package is on npm");
  // npm gives the reason a trusted publish was refused only at verbose level, which its debug log keeps.
  assert.match(release, /^\s+- id: publish\n\s+run: npm publish "\.\/dbtruth-\$VERSION\.tgz"$/m, "the publish step is named");
  assert.match(release, /^\s+if: failure\(\) && steps\.publish\.outcome == 'failure'\n\s+run: grep .*oidc.* ~\/\.npm\/_logs\//m, "and, refused, prints npm's own reason");
  // GitHub's own actions and no others, each pinned to a commit: one commit wherever it is used, so one bump moves both files.
  const used = [".github/workflows/release.yml", ".github/workflows/ci.yml"].flatMap((file) => [...read(file).matchAll(/\buses: (.*)$/gm)].map((m) => m[1]!));
  for (const use of used) assert.match(use, /^actions\/[a-z-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  assert.equal(new Set(used).size, new Set(used.map((use) => use.split("@")[0])).size, [...new Set(used)].sort().join("\n"));
});

test("a release is built by a job that may only read, published by one that runs npm and gh alone, and tried by one with no rights", () => {
  const release = jobs(".github/workflows/release.yml");
  assert.deepEqual(Object.keys(release), ["build", "publish", "try"]);
  const { build, publish, try: attempt } = release as { build: string; publish: string; try: string };
  // What a job may do is what its own permissions say, else what the workflow's do.
  assert.match(read(".github/workflows/release.yml"), /^permissions:\n  contents: read\n\n/m);
  assert.doesNotMatch(build, /^    permissions:/m, "the job that runs the development packages may read, as the workflow says, and no more");
  assert.match(publish, /^    permissions:\n      contents: write\n      id-token: write\n    \w/m);
  assert.match(attempt, /^    permissions: \{\}$/m, "the job that runs the published package has no rights");
  // Nor does a package find any lying about: a token kept in the checkout, or what another run left in a cache.
  assert.match(build, /- uses: actions\/checkout@\S+\n        with:\n          persist-credentials: false\n/);
  assert.doesNotMatch(build + publish + attempt, /^\s+cache:/m);
  // setup-node keeps a cache unasked once package.json names a package manager, so each use of it says no.
  for (const [name, job] of Object.entries(release)) {
    assert.match(job, /- uses: actions\/setup-node@\S+\n        with:\n          node-version: "22"\n          package-manager-cache: false\n/, `${name} takes nothing from a cache`);
    assert.equal(job.split("actions/setup-node@").length, 2, `${name} sets up Node once`);
  }
  // The one job with rights has no checkout, so no package.json whose scripts or packages npm could run. It runs these.
  assert.doesNotMatch(publish, /actions\/checkout/);
  const runs = [...publish.matchAll(/^\s+(?:- )?run: (.*)$/gm)].map((m) => m[1]!);
  assert.deepEqual(runs.map((run) => run.split(" ").slice(0, 3).join(" ")), ["npm install -g", 'npm publish "./dbtruth-$VERSION.tgz"', "grep -h -E", "gh release create"]);
  assert.match(runs[0]!, /^npm install -g npm@\d+\.\d+\.\d+$/, "npm itself, at one version, and nothing beside it");
  // What it publishes is what the first job packed, after its tests: one folder, handed over whole under one name.
  assert.match(publish, /^    needs: build$/m);
  assert.match(attempt, /^    needs: publish$/m);
  const order = ["npm ci", "npm run typecheck && npm run test:unit && npm run build", 'npm pack --pack-destination "$RUNNER_TEMP/release"', "actions/upload-artifact@"].map((step) => build.indexOf(step));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), `the first job's steps, in this order: ${order.join(", ")}`);
  assert.match(build, /actions\/upload-artifact@\S+\n        with:\n          name: release\n          path: \$\{\{ runner\.temp \}\}\/release\n          if-no-files-found: error\n/);
  assert.match(publish, /actions\/download-artifact@\S+\n        with:\n          name: release\n/);
  assert.match(build, /> "\$RUNNER_TEMP\/release\/notes\.md"\n/, "the release's text goes with it");
  assert.match(runs[3]!, / --notes-file notes\.md$/);
  // Outside a checkout gh knows the repository only by name.
  assert.match(publish, /^          GH_REPO: \$\{\{ github\.repository \}\}$/m);
});

test("CI installs PgBouncer, so the pooler test runs on every matrix cell instead of skipping", () => {
  const ci = read(".github/workflows/ci.yml");
  const install = ci.indexOf("apt-get install -y -q pgbouncer");
  assert.ok(install > 0, "ci.yml installs pgbouncer");
  assert.ok(install < ci.indexOf("npm run verify"), "before the tests run");
  assert.match(JSON.parse(read("package.json")).scripts["test:db"], /test\/pooler\.test\.ts/, "the pooler test is among the database tests");
  assert.match(read("test/pooler.test.ts"), /if \(process\.env\.CI\) assert\.fail\(/, "and fails, rather than skips, under CI without pgbouncer");
});

test("the release's last step asks the registry afresh on every try, for up to ten minutes", () => {
  const release = read(".github/workflows/release.yml");
  const step = /- name: The published package runs, from an empty directory\n([\s\S]*)$/.exec(release)?.[1] ?? "";
  // npx installs from npm's cache, which holds a package's list of versions for five minutes: a first try made before
  // the registry served the new version left every later try reading the same list. Release 0.4.3's run failed so.
  assert.match(step, /npx -y --prefer-online "dbtruth@\$VERSION" --version/, "each try revalidates what the cache holds");
  assert.doesNotMatch(step.replace(/npx -y --prefer-online /g, ""), /\bnpx\b/, "and no try goes without");
  const tries = Number(/for attempt in \$\(seq 1 (\d+)\)/.exec(step)?.[1]);
  const pause = Number(/sleep (\d+)/.exec(step)?.[1]);
  assert.ok(tries * pause >= 600, `${tries} tries ${pause} s apart wait ${tries * pause} s; the registry can take minutes to serve a new version`);
});

test("CI runs once for a commit: on a push to main, and on a pull request", () => {
  const ci = read(".github/workflows/ci.yml");
  const on = /^on:\n((?:[ \t].*\n|\n)*)/m.exec(ci)?.[1] ?? "";
  // A bare push ran every commit of a pull request twice: once for the push, once for the pull request.
  assert.match(on, /^  push:\n    branches: \[main\]\n/m, "a push runs it on main only");
  assert.match(on, /^  pull_request:\n/m, "a pull request runs it for its commits");
});

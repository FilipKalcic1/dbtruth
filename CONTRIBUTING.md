# Contributing

Part of dbtruth's documentation: [the README](README.md) is the short version, and [the documentation](docs/README.md) lists every page.

## Development

```bash
docker compose up -d --wait         # fixture, clean, scale, sampling, polymorph, composite, skew, rls, fanout and the templates on port 54329
npm test                            # every test file
npm run test:unit                   # only the tests that need no database
npm run test:db                     # only the tests that need the databases
ANTHROPIC_API_KEY=... npm test      # also the two live tests
npm run verify                      # typecheck, every test, build, package smoke test
npm run acceptance -- --task T1.1   # score one task of BUILD_PLAN.md
npm run acceptance                  # score every task, then their mean
node scripts/readme-images.mjs      # draws docs/images/ from the numbers the README shows
node --import tsx scripts/make-fixture-snapshot.mjs <dir>   # context/ for the fixture without a model, for the Action's tests
npm run eval -- --key eval/fixture.json context/snapshot.json   # score a run against its answer key
node scripts/load-pagila.mjs --url postgres://USER:PASSWORD@HOST:PORT/postgres   # Pagila at the pinned commit
```

The databases are loaded once, when the volume is made. After a file in
`test/fixtures/` changes, `docker compose down -v && docker compose up -d --wait`
loads them again; the tests that change data work on copies of
`fixture_template`, and say so when it is missing.

The package smoke test (`npm run test:pack`, the last step of `verify`) packs
the package, installs the tarball into an empty project and runs the installed
`dbtruth --help`, `dbtruth --version` and `dbtruth doctor` (against
`DATABASE_URL`, else the fixture), starts the installed `dbtruth mcp` as an
agent would, lists its tools and measures a join, and last runs the installed
`dbtruth init --skill` and compares the skill it writes with
`skills/dbtruth/SKILL.md`, so it tests what a user installs.
It also compares the packages the install brought with `package.json`, which
names all of them at one exact version each: the five `src/` imports and the
ones these bring. That is what users get, so moving one is a change like any
other. `npm outdated` lists what is newer; take a version that has been out for
two weeks, unless it fixes an advisory. Change it in `package.json`, also when
`src/` does not import it, then run `npm install` and `npm run verify`. When an
update brings a package `package.json` does not name yet,
`test/structure.test.ts` fails and prints it.

`npm run acceptance` runs the checks in `acceptance/checks.json`, counts the
manual items in `acceptance/manual.json`, and prints every check, each task's
score and, without `--task`, the overall score, weighted as section 4 of
`BUILD_PLAN.md` says. It exits 0 only at 100. The format of both files is
described at the top of `scripts/acceptance.mjs`.

How accurate a run is is measured against answer keys, one for each test
database in `eval/`: the problems it has, the facts that hold, and the traps
whose data fits although they are false, each proven by its own query.
`npm run eval` first runs every proof on the database (`--url`, else
`DATABASE_URL`) and stops if one does not hold, then scores each snapshot
given: the problems and facts found, and of what the run stated as fact, how
much was correct, false or not judged, each by its claim id; over several
runs, the mean and the lowest of each. It reads the verdicts of
`context/snapshot.json`, never the prose. It refuses a snapshot of another
database, of a schema the key was not proven on, or taken on another major
version of Postgres, and has no threshold: there is no baseline yet. Pagila,
the outside database, is loaded by `scripts/load-pagila.mjs` from the commit
its key pins, into a new database, both files checked against their sha256;
behind an HTTPS proxy, run it with `NODE_USE_ENV_PROXY=1`.

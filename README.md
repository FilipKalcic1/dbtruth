# dbtruth

[![ci](https://github.com/FilipKalcic1/dbtruth/actions/workflows/ci.yml/badge.svg)](https://github.com/FilipKalcic1/dbtruth/actions/workflows/ci.yml)

Connects read-only to your Postgres database and writes context an AI coding
agent can trust: what each table is for, which entities live where, and how
tables relate, with every relationship checked against the actual data before
it is written down.

**This page is the short version. Everything else is in [docs/](https://github.com/FilipKalcic1/dbtruth/tree/main/docs):
setup in detail, every command, every error message and what to do about it,
agents, CI, what is sent and what never is, and how it works.**

![An agent writes an inner join and loses 60 orders; dbtruth runs; the agent reads context/README.md and writes a left join](https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/demo.gif)

## In three steps

dbtruth is one tool in three parts. Each step works on its own, and each one
builds on the one before.

| Step | You need | It costs |
|---|---|---|
| 1. Measure | Node 20 or newer, a Postgres 12 or newer database you can read, and an Anthropic API key from [console.anthropic.com](https://console.anthropic.com). A Claude Pro or Max subscription does not include one. | about $0.10 to $0.25 of that key per run |
| 2. Give it to your agent | Claude Code, and the `.env` from step 1: the server reads the database URL there | nothing more: the server calls no model |
| 3. Keep it true | a GitHub repository, and a database GitHub's runners can reach | nothing more: no model, no key |

**1. Measure your database.** In a minute or two you get `context/`: what
each table holds, and every join and suspicion measured on the data, with the
query that measured it. Commit it, except the `.env`. See the
[Quick start](#quick-start) below.

![context/tables/orders.md from a real run on the test fixture](https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/steps/1-measure.png)

**2. Give it to your agent.** Install the skill and add the MCP server. Claude
Code then reads `context/` before it writes SQL, and measures a join it is
unsure of, live and with no API key:

```bash
npx dbtruth init --skill
claude mcp add --transport stdio dbtruth -- npx -y dbtruth mcp
```

On native Windows, in Git Bash and in Cursor the server is added differently:
[Giving it to your agent](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/agents.md#measuring-while-it-writes-dbtruth-mcp)
shows each. With no `claude` command, as in the VS Code extension, put the
server in `.mcp.json` at the root of the project, as that page shows, and
approve it when Claude Code asks. The skill is enough to make Claude use it;
the line `init` suggests for `CLAUDE.md` is optional. To see that it works,
ask Claude to write a query on two of your tables: before it answers, it
reads `context/` or calls a dbtruth tool.

![A real Claude Code session: the skill, context/ and the dbtruth tools before the join](https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/steps/2-agent.png)

**3. Keep it true on every pull request.** The GitHub Action measures the
committed claims again on each pull request, keeps one comment with what
moved, and fails the job when a join breaks. No model, no API key. Add the
database URL as the repository secret `DBTRUTH_DATABASE_URL` (Settings,
Secrets and variables, Actions), and copy the whole workflow from [CI](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/check-and-ci.md#ci);
this is the step that runs the check:

```yaml
- uses: FilipKalcic1/dbtruth-action@v1
  with:
    database-url: ${{ secrets.DBTRUTH_DATABASE_URL }}
```

![The Action's comment on a pull request that broke a join](https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/steps/3-ci.png)

## Quick start

Put two settings in a `.env` file at the root of your repository, and add
`.env` to `.gitignore`: it holds a password and a key. `npx dbtruth init`
writes the file for you, with its lines commented out.

```
DATABASE_URL=postgres://user:password@host:5432/dbname
ANTHROPIC_API_KEY=sk-ant-...
```

For a server that is not on your machine, end the URL with
`?sslmode=verify-full`: without it the connection is not encrypted, and
dbtruth warns.

Then check the setup, and run it:

```bash
npx dbtruth doctor     # one line per check: ok, FAIL with what to fix, or note; spends nothing
npx dbtruth            # writes ./context/ and prints a summary
```

You get `context/README.md`, `context/ENTITIES.md`, one file per table in
`context/tables/`, and `context/snapshot.json`, what was claimed and measured,
for `npx dbtruth check` to measure again. Exit code `2` means it found
something an agent must know before writing SQL, `1` means it could not run,
`0` means nothing found.

`context/README.md` and `context/ENTITIES.md` are the model's summary of the
verdicts, and can misstate what they summarize. What was measured is in the
numbers of the files in `context/tables/` and in each verdict's numbers and
query in `context/snapshot.json`: check a surprising statement there.

Behind a pooler, on tables with row level security, in a monorepo, or to pick
the model: read [the quick start in detail](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/setup.md#quick-start)
first. If a command stops with a message, its cause and fix are in
[Troubleshooting](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/setup.md#troubleshooting).

## What leaves your machine

- **Nothing is written to your database.** Every statement runs in a
  read-only transaction that is rolled back at once, and before anything else
  dbtruth checks that the server refuses a write.
- **The model sees few values.** A full run sends the schema, statistics and
  sample rows to the Anthropic API with your key. A column's values are shown
  only when it is categorical, a few short values that repeat, or a declared
  key column that is not text; every other value is sent as `"[hidden]"` and is never read out of the
  database. `--no-samples` sends no values at all.
- **`check`, the GitHub Action and the MCP server call no model.**
- No telemetry, and no database content passes through a server of ours.

In full: [What it sends, and what it never does](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/privacy.md).

## Documentation

| Page | What is in it |
|---|---|
| [Setup, commands and troubleshooting](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/setup.md) | the quick start in detail (poolers, row level security, the model, `init`, `doctor`, monorepos), every command, and every message dbtruth prints with its cause and fix |
| [Giving it to your agent](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/agents.md) | `CLAUDE.md`, Cursor and other agents, the MCP server and its four tools, the skill |
| [Keeping context true: check and CI](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/check-and-ci.md) | `dbtruth check`, the GitHub Action and its workflow, the Team tier |
| [What it sends, and what it never does](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/privacy.md) | the read-only guarantees, which values the model may see, the line printed before the first call, what an agent gets |
| [How it works](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/how-it-works.md) | the pipeline, how a join and a suspicion are measured, a real run's output, tuning, what it does not do |
| [Contributing](https://github.com/FilipKalcic1/dbtruth/blob/main/CONTRIBUTING.md) | the test databases, the tests and gates, scoring a task and a run's accuracy |

## License

Free to use for any purpose, at work and in your CI included, except to
provide a product that competes with dbtruth: the
[PolyForm Shield License 1.0.0](https://github.com/FilipKalcic1/dbtruth/blob/main/LICENSE). Versions up to and including 0.4.0
were released under the MIT License, which still applies to them; `NOTICE`
keeps its notice for code others contributed under it.

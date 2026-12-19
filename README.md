# dbtruth

[![ci](https://github.com/FilipKalcic1/dbtruth/actions/workflows/ci.yml/badge.svg)](https://github.com/FilipKalcic1/dbtruth/actions/workflows/ci.yml)

Connects read-only to your Postgres database and writes context an AI coding
agent can trust: what each table is for, which entities live where, and how
tables relate, with every relationship checked against the actual data before
it is written down. Other tools describe a schema, or guess its joins from
names; dbtruth runs each join on your rows and writes down how many it misses,
with the query that measured it. [How it compares](#how-it-compares).

**No API key needed.** Claude Code on a Pro or Max plan can be the model: [No API key](#no-api-key).

**This page is the short version. Everything else is in [docs/](https://github.com/FilipKalcic1/dbtruth/tree/main/docs):
setup in detail, every command, every error message and what to do about it,
agents, CI, what is sent and what never is, and how it works.**

![An agent writes an inner join and loses 60 orders; dbtruth runs; the agent reads context/README.md and writes a left join](https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/demo.gif)

> **What leaves your machine.** All of it, as the code does it, is in
> [SECURITY.md](https://github.com/FilipKalcic1/dbtruth/blob/main/SECURITY.md).
>
> - **No values by default.** A run sends the schema (names, types, keys,
>   comments, view definitions) and per-column statistics to the Anthropic
>   API, with your key; `dbtruth mcp` sends them to your agent. No row and no
>   value: `--with-samples` adds those, but a column with many distinct values,
>   or one you `--hide`, stays `"[hidden]"`, never read out of the database.
> - **See it first.** `npx dbtruth --dry-run` writes the request a run would
>   send to `context/dry-run-payload.json`, and sends nothing. It needs no key.
> - **No key, no model.** Without `ANTHROPIC_API_KEY` a run sends nothing but
>   its queries to your database: it measures the joins your foreign keys
>   declare, and writes `context/tables/`.
> - **`check`, the GitHub Action and the MCP server make no model calls.**
>   The MCP server answers your agent, which passes the answers to its model:
>   names, counts, rates and the values of categorical columns, never a
>   hidden value.
> - **Nothing is written to your database.** Every statement runs read-only
>   and is rolled back at once. Better still, connect as
>   [a role that can only read](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/setup.md#a-role-that-can-only-read).
> - No telemetry, and no server of ours.

## In three steps

dbtruth is one tool in three parts. Each step works on its own, and each one
builds on the one before.

| Step | You need | It costs |
|---|---|---|
| 1. Measure | Node 20 or newer and a Postgres 12 or newer database you can read. That is all for the joins your foreign keys declare. For the joins they do not, the suspicions and what each table is for, a model: your coding agent ([no key needed](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/agents.md#no-api-key-your-agent-as-the-model)), or an Anthropic API key from [console.anthropic.com](https://console.anthropic.com), which a Claude Pro or Max plan does not include | nothing without a key; with one, about $0.10 to $0.25 of it per run |
| 2. Give it to your agent | Claude Code, and the `.env` from step 1: the server reads the database URL there | nothing more: the server calls no model |
| 3. Keep it true | a GitHub repository, and a database GitHub's runners can reach | nothing more: no model, no key |

**1. Measure your database.** In a minute or two you get `context/`: what
each table holds, and every join and suspicion measured on the data, with the
query that measured it. Without a key you get the per-table files and the
joins your foreign keys declare; with [your agent as the model](#no-api-key),
the rest too. Commit it, except the `.env`. See the [Quick start](#quick-start).

![context/tables/orders.md from a real run on the test fixture](https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/steps/1-measure.png)

**2. Give it to your agent.** Install the skill and add the MCP server. Claude
Code then reads `context/` before it writes SQL, and measures a join it is
unsure of, live and with no API key:

```bash
npx dbtruth init --skill
claude mcp add --transport stdio dbtruth -- npx -y dbtruth mcp
```

On native Windows, in Git Bash, in Cursor, or with no `claude` command (the
VS Code extension), the server is added differently:
[Giving it to your agent](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/agents.md#measuring-while-it-writes-dbtruth-mcp)
shows each, and how to see that it works.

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

## Try it without your own database

With Node 20 and Docker. A clone of this repository holds the database it is
tested on: a small shop with made-up data and six problems planted in it,
listed at the top of [test/fixtures/seed.sql](https://github.com/FilipKalcic1/dbtruth/blob/main/test/fixtures/seed.sql).

```bash
git clone --depth 1 https://github.com/FilipKalcic1/dbtruth && cd dbtruth
docker compose up -d --wait
npx -y dbtruth@latest --url postgres://dbtruth:dbtruth@localhost:54329/fixture
```

Without a key this writes `context/tables/` and measures the three joins the
schema declares, none of them a planted problem. Run it again with
`--dry-run` to see what a run with a key sends (none of the fake personal
data in it, marked `canary-pii`), or with `ANTHROPIC_API_KEY` set for the
rest. `docker compose down -v` removes the database.

## Quick start

Put two settings in a `.env` file at the root of your repository, and add
`.env` to `.gitignore`: it holds a password and a key. Without a key, leave
its line out ([No API key](#no-api-key)). `npx dbtruth init` writes the file
for you, with its lines commented out.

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

### No API key

A Claude Pro or Max plan includes no API key, but Claude Code can propose
what to measure in its place, and dbtruth measures that as it measures the
API's answer; only `context/README.md` and `context/ENTITIES.md` need the API.
Run `npx dbtruth init --skill`, then ask Claude Code: *Build context/ for this
database with dbtruth. I have no API key.* It runs `npx dbtruth --dry-run`
(sends nothing), writes its answer to `context/claims.json`, and runs
`npx dbtruth --claims context/claims.json`. With any other agent:
[the steps](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/agents.md#no-api-key-your-agent-as-the-model).

## How it compares

[Schemap](https://github.com/alansyahmi/Schemap) and [semlayer](https://github.com/neocatalystlabs/semlayer)
also write database context for agents. What differs is what stands behind a
claim (as their READMEs put it, December 2026):

- **dbtruth measures where they infer.** Schemap recovers undeclared joins
  from naming conventions such as `_id` and tags them `INFERRED`. semlayer
  infers them from statistics, names and a model, and gives each a
  confidence. dbtruth's code never decides from a name: a model proposes,
  then every join runs on your rows and is written down with its hit rate,
  orphan count and the query to rerun. A join that misses 12% of its rows is
  **BROKEN**, not "0.88 likely".
- **It stays true.** The GitHub Action measures every committed claim again
  on each pull request, with no model or key, and fails when the data breaks
  a join, not only when the schema moves.
- **Pick another tool** for a warehouse or a semantic layer with metrics and
  review (semlayer), or to gate the SQL an agent writes, or for MySQL, SQLite
  or Oracle (Schemap). dbtruth reads Postgres only, and checks no SQL.

## Documentation

| Page | What is in it |
|---|---|
| [Setup, commands and troubleshooting](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/setup.md) | the quick start in detail (poolers, row level security, the model, `init`, `doctor`, monorepos), every command, and every message dbtruth prints with its cause and fix |
| [Giving it to your agent](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/agents.md) | `CLAUDE.md`, Cursor and other agents, the MCP server and its four tools, the skill |
| [Keeping context true: check and CI](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/check-and-ci.md) | `dbtruth check`, the GitHub Action and its workflow, the Team tier |
| [Security](https://github.com/FilipKalcic1/dbtruth/blob/main/SECURITY.md) | what is sent, by default and with `--with-samples`, and what never is; no telemetry; installing it; the read-only guarantees; reporting a vulnerability |
| [What it sends, and what it never does](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/privacy.md) | the read-only guarantees, which values the model may see, the line printed before the first call, what an agent gets |
| [How it works](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/how-it-works.md) | the pipeline, how a join and a suspicion are measured, a real run's output, tuning, what it does not do |
| [Contributing](https://github.com/FilipKalcic1/dbtruth/blob/main/CONTRIBUTING.md) | the test databases, the tests and gates, scoring a task and a run's accuracy |

## License

Free to use for any purpose, at work and in your CI included, except to
provide a product that competes with dbtruth: the
[PolyForm Shield License 1.0.0](https://github.com/FilipKalcic1/dbtruth/blob/main/LICENSE). Versions up to and including 0.4.0
were released under the MIT License, which still applies to them; `NOTICE`
keeps its notice for code others contributed under it.

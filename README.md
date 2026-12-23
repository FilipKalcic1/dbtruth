<h1 align="center">dbtruth</h1>

<p align="center"><strong>Your schema says how your tables should join. dbtruth measures whether they do.</strong><br>It runs the joins of your Postgres database on your own rows and writes down which ones hold, so you and your coding agent write SQL on facts instead of names.</p>

<div align="center">

[![ci](https://github.com/FilipKalcic1/dbtruth/actions/workflows/ci.yml/badge.svg)](https://github.com/FilipKalcic1/dbtruth/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/dbtruth)](https://www.npmjs.com/package/dbtruth)

[Without and with it](#without-dbtruth-and-with-it) · [Quick start](#quick-start) · [What you get](#what-you-get) · [Your agent](#give-it-to-your-agent) · [In your CI](#keep-it-true-on-every-pull-request) · [Check it yourself](#dont-trust-it-check-it) · [How it compares](#how-it-compares) · [Docs](https://github.com/FilipKalcic1/dbtruth/tree/main/docs)

</div>

**In plain words:** an AI that answers questions from your database guesses how its tables fit together, from their names. When a guess is wrong, nothing fails: the number is just wrong, and looks fine. dbtruth checks the guesses on your real data and writes down what is true, for people and AI to read first.

<p align="center"><picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/join-narrow-dark.svg">
  <source media="(max-width: 640px)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/join-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/join-wide-dark.svg">
  <img width="100%" alt="Your schema says: orders.customer_id looks like customers.id, and no foreign key declares it. Your rows say: 88.0%, 440 match and 60 do not. Your agent reads, in context/tables/orders.md: BROKEN, an inner join drops the orphans, use LEFT JOIN or filter them on purpose." src="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/join-wide-light.svg">
</picture></p>

**Read-only. No row and no value leaves your machine unless you ask for it. No account, no telemetry, no server of ours.** Don't take our word for it: [check each one yourself](#dont-trust-it-check-it).

**This page is the short version. Everything else is in [docs/](https://github.com/FilipKalcic1/dbtruth/tree/main/docs):** setup in detail, every command, and every error message with its fix.

## Without dbtruth, and with it

Three questions about [the test database](#try-it-without-your-own-database), asked in SQL ([the queries](https://github.com/FilipKalcic1/dbtruth/blob/main/test/shown.test.ts)): once as the names of tables and columns suggest it, and once after reading `context/`:

<p align="center"><picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/answers-narrow-dark.svg">
  <source media="(max-width: 640px)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/answers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/answers-wide-dark.svg">
  <img width="100%" alt="Three questions, each answered twice. Orders by country: 440 from the names, 60 missing and no error; 500 after reading context/. Pending orders: 100, then 200. Cars in the fleet: 0, then 120." src="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/answers-wide-light.svg">
</picture></p>

| You ask | Without dbtruth | With dbtruth |
|---|---|---|
| How many orders came from each country? | The names match, so `JOIN customers`. The countries add up to **440**, and nothing says that 60 orders are missing. | `orders.md` says *An inner join drops the orphans: use LEFT JOIN*. They add up to all **500**, 60 of them without a customer. |
| How many orders are pending? | `WHERE status = 'pending'` finds **100**. | `orders.md` says *Compare with lower(btrim(status))*. That finds **200**. |
| How many cars are in the fleet? | `FROM cars` finds **0**. | `cars.md` says *The old vehicle table, replaced by vehicles*. That one holds **120**. |
| What if a join breaks later? | You find out from a wrong number, or not at all. | [The next pull request's check fails](#keep-it-true-on-every-pull-request), and a comment names the join. |

**The three wrong queries run without an error**, so nothing tells you that their numbers are wrong. If your agent can query the database freely and the tables are few, you may need no tool at all: a good one finds a broken join by itself when it looks. dbtruth is for when it cannot look, when many people and agents need the same answer, and for CI.

<a name="in-three-steps"></a>**In three steps:** measure the database, [give what was measured to your agent](#give-it-to-your-agent), and [keep it true on every pull request](#keep-it-true-on-every-pull-request). The first is enough to begin.

<p align="center"><picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/steps-narrow-dark.svg">
  <source media="(max-width: 640px)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/steps-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/steps-wide-dark.svg">
  <img width="100%" alt="One, measure: npx dbtruth runs the joins of your database on your own rows, read-only, and writes which ones hold to context/. Two, give it to your agent, which reads context/ before it writes SQL. Three, keep it true: the GitHub Action measures again on every pull request and says what broke." src="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/steps-wide-light.svg">
</picture></p>

## Quick start

You need Node 20 or newer, and a database you can read on Postgres 12 or newer (tested up to 18).

**1. Set it up**, in your project:

```bash
npx dbtruth init --skill    # writes a .env to fill in, unless there is one, and the skill for Claude Code
```

In the `.env`, take the `#` off the lines you use and fill them in. The key is optional, and `init` warns when git does not ignore the file:

```
DATABASE_URL=postgres://user:password@host:5432/dbname
ANTHROPIC_API_KEY=sk-ant-...
```

For a server that is not on your machine, end the URL with
`?sslmode=verify-full`, or the connection is not encrypted (dbtruth warns).

**2. Check it.** `npx dbtruth doctor` checks all of it, one line per check: ok, or what to fix. It spends nothing.

**3. Measure**, in the way that fits you:

| You have | Do this | You get |
|---|---|---|
| Claude Code, no API key | Ask it: *Build context/ for this database with dbtruth. I have no API key.* | The joins your schema declares and the ones Claude proposes beyond them, measured, on the plan you already have |
| An [Anthropic API key](https://console.anthropic.com) | `npx dbtruth` | The same, from one request to the API; under $0.25 a run for up to 30 tables |
| Neither | `npx dbtruth` | The joins your foreign keys declare, measured, and the columns that spell one value in several ways |

A run that exits with `2` has not failed: it found something your agent must know before it writes SQL. If a command stops with a message, look it up in [Troubleshooting](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/setup.md#troubleshooting).

### No API key

Claude Code can be the model, and so can [any other agent](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/agents.md#no-api-key-your-agent-as-the-model). It reads the request that `npx dbtruth --dry-run` writes without sending it, puts its answer in `context/claims.json`, and runs `npx dbtruth --claims context/claims.json`. What it wrote is only a proposal: dbtruth measures every claim in it on your rows.

### What you get

`context/`: plain Markdown, to commit next to your code. Your agent reads `context/README.md` first: the joins that lose or multiply rows, every table with its size, the joins that hold, and what was not measured. Then it reads the file in `context/tables/` of each table it touches. dbtruth writes them all from the measurements, with a model or without, so no two of them disagree. Each verdict's numbers and query are in `context/snapshot.json`.

This is `context/tables/orders.md`, as a run on [the test database](#try-it-without-your-own-database) writes it. Every join and every problem in it was measured on the rows, *confirmed* and **BROKEN** follow from the numbers by fixed rules, and *inferred* marks the model's reading of your schema:

> **orders**
>
> Customer orders with status and total in cents. (inferred)
> Grain: One row per order.
> - The shipped_orders view compares status with lower(btrim(status)), so spelling may vary.
>
> table, ~500 rows, primary key: id
>
> **Joins**
>
> - order_items.order_id -> orders.id: confirmed, 100.0% of 1200 sampled rows match.
> - **BROKEN** orders.customer_id -> customers.id: 88.0% match (440 of 500 sampled), 60 orphans, all above the highest customers.id (inferred). An inner join drops the orphans: use LEFT JOIN, or filter them on purpose.
>
> **Known problems**
>
> - **inconsistent_values status**: distinctValues 5, canonicalForms 3, collisions 2. Compare with lower(btrim(status)). The shipped_orders view normalizes case and spaces, which suggests status spellings vary. (inferred)

## Give it to your agent

<p align="center"><picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/agent-narrow-dark.svg">
  <source media="(max-width: 640px)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/agent-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/agent-wide-dark.svg">
  <img width="100%" alt="You ask how many orders came from each country. Your agent first reads context/, what was measured, with no database needed. When it is not sure of a join, it asks the MCP server, which runs the join on your rows with no API key. Then it writes SQL that fits your rows: LEFT JOIN customers, all 500 orders counted." src="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/agent-wide-light.svg">
</picture></p>

The skill from `init --skill` tells Claude Code to read `context/` before it writes SQL. Add the MCP server, and it can also measure a join it is not sure of, while it writes, with no API key ([on native Windows, in Cursor, or with any other agent](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/agents.md)):

```bash
claude mcp add --transport stdio dbtruth -- npx -y dbtruth mcp
```

## Keep it true on every pull request

Data changes. The [GitHub Action](https://github.com/FilipKalcic1/dbtruth-action) measures the committed claims again on each pull request, with no model and no key, keeps one comment up to date, and fails the job when a join breaks:

<p align="center"><picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/check-narrow-dark.svg">
  <source media="(max-width: 640px)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/check-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/check-wide-dark.svg">
  <img width="100%" alt="When you commit context/, 100.0% of order_items find their order. Then the data changes, and 80.0% do. The next pull request gets a comment, dbtruth: 1 regression, 11 unchanged, and the check fails." src="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/check-wide-light.svg">
</picture></p>

> dbtruth: 1 regression, 11 unchanged
>
> | Class | Claim | Before | After |
> |---|---|---|---|
> | regression | ` relationship:order_items.order_id->orders.id ` | confirmed 100.0% | broken 80.0% |
>
> - note: the schema changed since the snapshot
>
> run npx dbtruth and commit context/

It is one step of a workflow:

```yaml
- uses: FilipKalcic1/dbtruth-action@v1
  with:
    database-url: ${{ secrets.DBTRUTH_DATABASE_URL }}
    dbtruth-version: 0.7.3
```

The whole workflow, and which database to give it: [CI](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/check-and-ci.md#ci). `npx dbtruth check` measures them the same way on your own machine. The Action is free on public repositories, and on private ones until the [Team tier](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/check-and-ci.md#team-tier) opens; the command line stays free.

## Don't trust it, check it

The model only proposes what to measure. The numbers come from your database, and each verdict is kept with the query that measured it. Run that query yourself, without dbtruth, with `DATABASE_URL` set in your shell:

```bash
jq -r '.verdicts["relationship:orders.customer_id->customers.id"].measurement.query' context/snapshot.json |
  psql "$DATABASE_URL"
```

```
 total | nulls | orphans | orphans_above | orphans_below
-------+-------+---------+---------------+---------------
   500 |     0 |      60 |            60 |             0
```

The same goes for what this page promises. All of it, as the code does it, is in [SECURITY.md](https://github.com/FilipKalcic1/dbtruth/blob/main/SECURITY.md):

<p align="center"><picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/flow-narrow-dark.svg">
  <source media="(max-width: 640px)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/flow-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/flow-wide-dark.svg">
  <img width="100%" alt="Your database, dbtruth and context/ stay with you. Only the model is outside: it gets names, types, keys, statistics and results, and no row and no value unless you ask for it." src="https://raw.githubusercontent.com/FilipKalcic1/dbtruth/main/docs/images/flow-wide-light.svg">
</picture></p>

| We promise | Check it |
|---|---|
| **It cannot change your data.** Every statement runs in a read-only transaction that is rolled back at once. The first tries to create a table, to see your server refuse it. | Connect as [a role that can only read](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/setup.md#a-role-that-can-only-read): then your database refuses a write, whoever sends it. |
| **It sends no row and no value by default.** The one request to the model holds the schema (names, types, keys, comments, view definitions) and statistics per column. | `npx dbtruth --dry-run` writes that request to `context/dry-run-payload.json` and sends nothing. |
| **No key, no model.** Without `ANTHROPIC_API_KEY` a run sends nothing but its queries to your database. **`check`, the GitHub Action and the MCP server make no model calls.** | The tests put a stand-in where the API would be, and it hears nothing from [a run without a key](https://github.com/FilipKalcic1/dbtruth/blob/main/test/sent.test.ts), [`check`](https://github.com/FilipKalcic1/dbtruth/blob/main/test/remeasure.test.ts) or [the MCP server](https://github.com/FilipKalcic1/dbtruth/blob/main/test/mcp.test.ts). |
| **It contacts nothing else.** No telemetry, no account, no server of ours. | One file opens [the database](https://github.com/FilipKalcic1/dbtruth/blob/main/src/safety.ts), one [the API](https://github.com/FilipKalcic1/dbtruth/blob/main/src/model.ts), and [a test](https://github.com/FilipKalcic1/dbtruth/blob/main/test/structure.test.ts) fails if any other could. |
| **It goes easy on your database.** One connection, one query at a time: each is stopped after 10 seconds, and no measurement starts once 90 seconds are spent. | Watch it in `pg_stat_activity`, where its connection is named `dbtruth`. Both limits have a flag: `npx dbtruth --help`. |
| **The package is built from this repository**, by a public workflow. Five dependencies, and no install script in them or in theirs. | After `npm install -D dbtruth`, `npm audit signatures` verifies it, and npm's page for dbtruth names the commit. |
| **You run the versions that were tested.** All 23 packages an install brings are fixed at one version each, so a bad update of one of them does not reach you through `npx dbtruth`. | [`package.json`](https://github.com/FilipKalcic1/dbtruth/blob/main/package.json) names every one, and [a test](https://github.com/FilipKalcic1/dbtruth/blob/main/test/structure.test.ts) fails when one is missing or not fixed. |

## Try it without your own database

With Node 20 and Docker. This repository holds the database it is tested on: a small shop with made-up data and six problems planted in it, listed at the top of [test/fixtures/seed.sql](https://github.com/FilipKalcic1/dbtruth/blob/main/test/fixtures/seed.sql).

```bash
git clone --depth 1 https://github.com/FilipKalcic1/dbtruth && cd dbtruth
docker compose up -d --wait
npx -y dbtruth@latest --url postgres://dbtruth:dbtruth@localhost:54329/fixture --claims test/fixtures/agent-claims.json
```

That file is what Claude Code answered for this database, so it needs no key and no agent, and `context/tables/orders.md` comes out as shown above. `docker compose down -v` removes the database.

## How it compares

[Schemap](https://github.com/alansyahmi/Schemap) and [semlayer](https://github.com/semlayer-dev/semlayer) also write database context for agents. As their READMEs put it, in December 2026:

| | dbtruth | Schemap | semlayer |
|---|---|---|---|
| A join nobody declared | proposed by a model, then run on your rows | recovered from naming conventions such as `_id` | inferred from statistics, names and a model |
| What stands behind it | its hit rate, its orphans, and the query that counted them | a tag: `INFERRED` | a confidence, and the signals behind it |
| Checks the SQL an agent writes | no | yes | yes |
| Metrics and business rules | no | units, tenants, lifecycle | yes |
| Databases | Postgres | Postgres, MySQL, SQLite, libSQL, Oracle | Snowflake, BigQuery, Postgres, DuckDB |

- **Pick another tool** for a warehouse or a semantic layer (semlayer), or to gate the SQL an agent writes, or for MySQL, SQLite or Oracle (Schemap).

## Documentation

| Page | What is in it |
|---|---|
| [Setup, commands and troubleshooting](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/setup.md) | poolers, row level security, the model, monorepos; every command; every message with its cause and fix |
| [Giving it to your agent](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/agents.md) | Claude Code, Cursor and other agents; the skill; the MCP server and its four tools |
| [Keeping context true: check and CI](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/check-and-ci.md) | `dbtruth check`, the GitHub Action and its workflow, the Team tier |
| [Security](https://github.com/FilipKalcic1/dbtruth/blob/main/SECURITY.md), and [what it sends, at more length](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/privacy.md) | what is sent and what never is, which values a model may see and when, the read-only guarantees, reporting a vulnerability |
| [How it works](https://github.com/FilipKalcic1/dbtruth/blob/main/docs/how-it-works.md) | how a join and a suspicion are measured, a real run's output, tuning, what it does not do |
| [Contributing](https://github.com/FilipKalcic1/dbtruth/blob/main/CONTRIBUTING.md) | the test databases, the tests and gates, how accuracy is scored |

## License

Free to use for any purpose, at work and in your CI included, except to provide a product that competes with dbtruth: the [PolyForm Shield License 1.0.0](https://github.com/FilipKalcic1/dbtruth/blob/main/LICENSE). Versions up to and including 0.4.0 were released under the MIT License, which still applies to them; `NOTICE` keeps its notice for code others contributed under it.

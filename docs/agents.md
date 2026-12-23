# Giving it to your agent

Part of dbtruth's documentation: [the README](../README.md) is the short version, and [the rest of the documentation](README.md) lists every page.

## Giving it to your agent

The output is plain markdown, so any agent can read it. Tell yours to look
there before it writes SQL:

- **Claude Code**: one line in `CLAUDE.md`. *Before writing SQL against this
  database, read `context/README.md` and the file in `context/tables/` for
  every table you touch.* Every run writes both, with an API key or without.
- **Cursor**: the same sentence in `.cursor/rules`, or `@context` in the chat.
- **Anything else**: paste `context/README.md` at the start of the task.

For Claude Code, the skill and the MCP server below go further: the agent
reads `context/` on its own and measures a join it is unsure of. With them,
the line in `CLAUDE.md` is optional.

Commit `context/` next to your code. It is small, it reads well in a diff, and
everyone on the project gets the same warnings. Run the tool again when the
schema changes.

Commit `context/snapshot.json` with it, from the same run. It holds the
claims, every verdict with the query and the numbers behind it, the settings
they were measured with, and the schema: what `check` measures the database
against again, without a model (see
[Keeping context true](check-and-ci.md#keeping-context-true-dbtruth-check)). It is
written in a fixed order and without a timestamp, so its diff shows only what
changed: in the data, in the schema, or in the claims, which the model words
anew on every run. Like the rest of `context/`, it holds no hidden value, and
it leaves out the value lists the per-table files show.

### Measuring while it writes: `dbtruth mcp`

`npx dbtruth mcp` is an MCP server that your agent starts, and it gives the
agent four tools. It calls no model and needs no API key: the agent does the
thinking, dbtruth does the measuring.

- `context`: `context/README.md`, which every run writes, or with a table's
  name, that table's file. It reads the files only. Where two names come to one file name, such as
  `a/b` beside `a_b`, the second file ends in `~2`; the tool finds it by the
  table's name, and each file's first line says whose it is.
- `describe_table`: a table or view as the database holds it now: its keys and
  size, and per column the type, null rate and distinct count on a sample. No
  values, as a full run sends none by default; started with `--with-samples`,
  also the values of a column that has a few short ones.
- `measure_join`: whether one column joins another, measured on the data as a
  full run measures it: the verdict, the numbers, the query to rerun it, and
  the line a table's file would show. With `when_column` and `when_equals`, one
  branch of a column that points at different tables.
- `check`: what `dbtruth check` reports on `context/snapshot.json`.

Add it to Claude Code with one command. Options go before the server's name,
and everything after `--` is the command that starts the server:

```bash
claude mcp add --transport stdio dbtruth -- npx -y dbtruth mcp
```

With `--scope project` it is written to `.mcp.json` at the project's root, for
everyone who works on the project:

```json
{
  "mcpServers": {
    "dbtruth": { "command": "npx", "args": ["-y", "dbtruth", "mcp"] }
  }
}
```

The server answers with no column's values unless you start it with
`--with-samples`, as a full run sends none without it: then `describe_table`
lists the values of categorical columns too, never a sample row. `--hide
table.column`, repeatable, keeps a column's values out of every answer
whatever else would show them, with or without `--with-samples`: no value
list, no year range, and no condition of `measure_join` counted on it. Both
go after `mcp`, and so are set by whoever adds the server, not by the agent:

```bash
claude mcp add --transport stdio dbtruth -- npx -y dbtruth mcp --hide patients.diagnosis
```

With no `claude` command, as in the VS Code extension, write that file
yourself, and approve the server when Claude Code asks.

In Cursor it goes in `.cursor/mcp.json`. Cursor does not document the
directory it starts a server in, so the project is named with `--project`:

```json
{
  "mcpServers": {
    "dbtruth": { "type": "stdio", "command": "npx", "args": ["-y", "dbtruth", "mcp", "--project", "${workspaceFolder}"] }
  }
}
```

On native Windows (not WSL; Git Bash counts as native), start it through
`cmd`, or the agent shows the server as failed with "Connection closed":
`claude mcp add --transport stdio dbtruth -- cmd /c npx -y dbtruth mcp`. In
Git Bash, write `//c` for `/c`: Git Bash turns a lone `/c` into the path `C:/`
before `claude` sees it, and the server does not start. In `.mcp.json` the
command is then `cmd`, with `/c` before the arguments.

To see that it works, ask Claude to write a query on two of your tables:
before it answers, it reads `context/` or calls a dbtruth tool.

The project is the directory `--project` names, else the one Claude Code sets
in `CLAUDE_PROJECT_DIR` when it starts the server, else the directory the
server starts in. The tools read `context/` there, and the settings come from
the `.env` nearest to it, up to the repository root, as for every command, or
from `--url` and `--dotenv`. They are read when a tool first needs the
database, and again after a call that failed, so a `.env` filled in after the
agent started the server is read by the next call; once connected, the server
keeps its settings until it is restarted. `.mcp.json` is committed, so never
put a URL with a password in it: leave it in `.env`, or pass it from the
environment with `"env": { "DATABASE_URL": "${DATABASE_URL}" }`.

The server holds one connection, opened by the first tool that needs it, and
runs the calls that use it one at a time, each with 20 seconds for sampling
and measuring (`--mcp-call-budget-seconds`); it stops when the agent does. A
table or column the database does not have is refused with the closest names
it does have, and nothing is measured. `npx -y` runs the newest release when
npm's cache holds none; write `dbtruth@<version>` to run only the one you
reviewed.

### No API key: your agent as the model

A Claude Pro or Max plan includes no Anthropic API key, and a run needs one
only for its first step: reading the schema and proposing what to measure
(prompt A). Your coding agent can do that step instead, on the plan you
already pay for, and dbtruth measures what it proposes exactly as it
measures the API's answer. In Claude Code with the skill installed, ask:

> Build context/ for this database with dbtruth. I have no API key.

The skill has the agent do four steps, which you can also do by hand with any
agent:

```bash
npx dbtruth --dry-run                       # 1. sends nothing; writes context/dry-run-payload.json
# 2. the agent reads that file: "system" is its instructions, the one user message the database as dbtruth read it
# 3. the agent writes the JSON those instructions ask for to context/claims.json
npx dbtruth --claims context/claims.json    # 4. measures every claim in it; no API key, no request to any model
```

Step 4 validates the file as it validates the API's reply, against the
tables of the database it reads, and refuses one that does not fit with what
is wrong, before measuring anything. It makes no request to any model, even
with `ANTHROPIC_API_KEY` set. It writes `context/` as a run with a key does,
the same files from the same claims: `context/README.md`, which an agent reads
first, `context/tables/`, with what each table is for and every join and
suspicion the agent proposed with its verdict and numbers, and
`context/snapshot.json`, for `check`, the Action and the MCP server. A join your
schema declares is measured even if the agent left it out. It exits
`2` when a measured join is broken, as any run does. `context/claims.json` is
left as it is; it holds only what the agent wrote, and can be committed with
the rest or deleted.

What the agent reads in step 2 goes to its model, through its own
subscription: by default the schema and statistics, no rows and no lists of
values, as [What it sends](privacy.md#what-it-sends-and-what-it-never-does)
describes. Run step 1 with `--with-samples` only if you would send those
values with a key.

### Telling it when to measure: the skill

The server gives the agent tools; the skill tells it when to use them.
`npx dbtruth init --skill` installs it for Claude Code as
`.claude/skills/dbtruth/SKILL.md` at the repository root, or outside a
repository in the current directory, beside the `.env`. Commit it, so everyone
on the project gets it. Claude Code keeps the skill's one-line description in
every session; the agent loads the rest when it judges that a task fits that
description, such as writing, reviewing or debugging SQL. The skill tells the
agent to read `context/README.md` and the file of every table a query touches,
to call `measure_join` before a join those files do not list as confirmed, what
to do about a broken join, a join on weak evidence or one branch of a column
that points at different tables, how to build `context/` with no API key
when you ask it to ([above](#no-api-key-your-agent-as-the-model)), and never
to start a full run otherwise or pass `--reveal` itself. Without the server, the agent reads the files in `context/`.

A second `init --skill` finds the file there and stops without changing it,
since you may have edited it, and exits `1`. `--force` replaces it with the
skill of the dbtruth you run, after an upgrade for example, and nothing else:
the `.env` is never replaced.

# dbtruth documentation

[The README](../README.md) is the short version: what you get without dbtruth
and with it, a quick start, giving it to your agent and to CI, how to check
what it promises, trying it on a test database, and how it compares.
Everything else is here.

| Page | What is in it |
|---|---|
| [Setup, commands and troubleshooting](setup.md) | the quick start in detail (poolers, row level security, the model, `init`, `doctor`, monorepos), every command, and every message dbtruth prints with its cause and fix |
| [Giving it to your agent](agents.md) | `CLAUDE.md`, Cursor and other agents, the MCP server and its four tools, the skill |
| [Keeping context true: check and CI](check-and-ci.md) | `dbtruth check`, the GitHub Action and its workflow, the Team tier |
| [Security](../SECURITY.md) | what is sent, by default and with `--with-samples`, and what never is; no telemetry; installing it; the read-only guarantees; reporting a vulnerability |
| [What it sends, and what it never does](privacy.md) | the read-only guarantees, which values the model may see, the line printed before the first call, what an agent gets |
| [How it works](how-it-works.md) | the pipeline, how a join and a suspicion are measured, a real run's output, tuning, what it does not do |
| [Contributing](../CONTRIBUTING.md) | the test databases, the tests and gates, scoring a task and a run's accuracy |

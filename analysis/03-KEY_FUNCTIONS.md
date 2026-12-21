# 03 · Key functions

> Every claim carries a `[VERIFY: path:line]` tag, relative to the repository root. A range `a-b` cites lines a to b.
> The algorithms behind `connect`, `extract`, `verify` and `remeasure` have their own documents (ALGORITHM_01 to 05);
> this one covers the functions that tie them together and face the user: the run, settings, the model call, writing
> files, the MCP tools and `doctor`.

## Table of contents

1. [Call graph](#1-call-graph)
2. [`run`: one full pass](#2-run-one-full-pass)
3. [`readSettings` and `findDotEnv`: where settings come from](#3-readsettings-and-finddotenv-where-settings-come-from)
4. [`createModel`, `ask`, `validate`: the model call](#4-createmodel-ask-validate-the-model-call)
5. [`contextualize` and `declaredClaims`](#5-contextualize-and-declaredclaims)
6. [`write`, `confine`, `persist`: files on disk](#6-write-confine-persist-files-on-disk)
7. [The MCP tools](#7-the-mcp-tools)
8. [`doctor`](#8-doctor)
9. [Summary table](#9-summary-table)

---

## 1. Call graph

```
main (cli.ts) ──┬─ run ──┬─ setup ─ readSettings ─ findDotEnv ─ repositoryRoot
                │        ├─ createModel ─ preflight                      (only with a key)
                │        ├─ connect ─ proveReadOnly                       (ALGORITHM_01)
                │        ├─ readCatalog, extract, fitToContext           (ALGORITHM_02)
                │        ├─ contextualize ─ ask ─ validate │ validate(file) │ declaredClaims
                │        ├─ verify ─ assemble                            (ALGORITHM_03, 04)
                │        ├─ write ─ ask("write") ─ tableFile ─ confine
                │        ├─ toSnapshot ─ serialize                       (ALGORITHM_05)
                │        └─ persist ─ previousOutputs
                ├─ doctor ─ readSettings, resolveConfig, connect, checkDatabase, preflight
                ├─ runInit                                               (.env template unless one exists; warns when
                │                                                         .gitignore does not ignore it; --skill)
                ├─ check ─ runCheck ─ readSnapshot, connect, remeasure   (ALGORITHM_05)
                └─ mcp ─ runMcp ─ serve ─ tools: context, describe_table, measure_join, check
```
[VERIFY: src/cli.ts:486-592] [VERIFY: src/cli.ts:339-379]

## 2. `run`: one full pass

`run(opts, deps): Promise<number>` returns the exit code: 0, 1 or 2. [VERIFY: src/cli.ts:61] [VERIFY: src/verdict.ts:95-105]

| Step | What happens | Tag |
|---|---|---|
| 1 | settings, tunables and the database URL (`setup`); a settings file found above `cwd` is named | [VERIFY: src/cli.ts:62-65] [VERIFY: src/cli.ts:402-416] |
| 2 | `--claims <file>` read, kind and size checked, before anything connects | [VERIFY: src/cli.ts:69-76] |
| 2 | **mode**: keyless = no dry run, no `--claims`, no key; a model client only when none of the three | [VERIFY: src/cli.ts:77-87] |
| 2 | `preflight`: the model id alone is sent, to prove key and model before the database is touched | [VERIFY: src/cli.ts:67-68] [VERIFY: src/cli.ts:88] |
| 3 | `connect` with the read-only proof | [VERIFY: src/cli.ts:90-91] |
| 4 | catalog and server version outside the budget, then `extract`; `fitToContext` only when a model will be sent the result | [VERIFY: src/cli.ts:93-104] |
| 5 | the disclosure line, before the first call that carries data: what is sent, to which model, at which effort | [VERIFY: src/cli.ts:106-119] |
| 6 | `--dry-run <file>` stops here, writing the request body | [VERIFY: src/cli.ts:120] [VERIFY: src/cli.ts:188-200] |
| 7 | claims from the model, from the file (validated once, never re-asked), or from the declared keys | [VERIFY: src/cli.ts:122-136] |
| 8 | `verify` then `assemble` | [VERIFY: src/cli.ts:137-140] |
| 9 | `write` (prompt B only with a model), snapshot, `persist`, `--json` of `Verified`, summary, token use | [VERIFY: src/cli.ts:141-155] |
| – | the connection is closed in `finally`, whatever happened | [VERIFY: src/cli.ts:157-159] |

Every human-facing line goes to stderr; stdout carries only the `--json` output. [VERIFY: src/cli.ts:106] [VERIFY: BUILD_PLAN.md:148-149]

## 3. `readSettings` and `findDotEnv`: where settings come from

```
readSettings(cwd, --dotenv?, environment)
  --dotenv given ─▶ that file, or "--dotenv X: no such file" / "could not read it (…)"
  otherwise      ─▶ findDotEnv(cwd)
                     from = realpath(cwd); root = repositoryRoot(from) ?? from
                     for dir = from … root:  .env is a regular file?  ─▶ use it whole (never merged)
                                             unreadable?              ─▶ listed with its error, search goes on
                                             a directory named .env?  ─▶ passed over (a virtualenv)
  env = { ...file values, ...process environment }        (the environment wins)
```
[VERIFY: src/safety.ts:121-143] [VERIFY: src/safety.ts:164-193]

- **The repository root bounds the search**: the first directory with a `.git` (a directory, or a file in a worktree or
  submodule). Outside a repository only `cwd` is searched, so an unrelated `~/.env` is never read.
  [VERIFY: src/safety.ts:121-127] [VERIFY: src/safety.ts:145-152]
- **`readEnvFile`** takes `KEY=value` lines, an optional `export`, and strips one pair of matching quotes. Values are
  never printed. [VERIFY: src/safety.ts:111-119]
- An unreadable `.env` on the way is reported, by path, never by value. [VERIFY: src/safety.ts:183-186]

## 4. `createModel`, `ask`, `validate`: the model call

`model.ts` is the only module that imports the Anthropic SDK. [VERIFY: src/model.ts:14] [VERIFY: BUILD_PLAN.md:132-134]

```
ask(prompt, input, schema, {effort})
  system   = src/prompts/<prompt>.md                    messages = [{user: JSON.stringify(input)}]
  reply 1 ── validate ── ok ─▶ value
     │ not ok
  + assistant: reply 1, user: "Your reply did not validate:\n<error>\n\nRespond again with JSON only…"
  reply 2 ── validate ── ok ─▶ value
     │ not ok
  context/.raw-<prompt>.json  { prompt, replies: [1, 2], errors: [1, 2] }  ─▶ throw
```
[VERIFY: src/model.ts:90-118] [VERIFY: src/model.ts:132-139]

| Piece | Behaviour | Tag |
|---|---|---|
| `preflight` | `client.models.retrieve(model)`; any failure becomes one actionable sentence | [VERIFY: src/model.ts:81-88] [VERIFY: src/model.ts:168-183] |
| request body | `{model, max_tokens, system, messages, output_config: {effort}}`; the SDK adds `stream: true`; `--dry-run` writes this body | [VERIFY: src/model.ts:122-130] |
| transport | streams and waits for the final message | [VERIFY: src/model.ts:185-187] |
| effort refused | on a 400 with an effort set, the request is sent once more without it, and the run says so | [VERIFY: src/model.ts:193-202] [VERIFY: src/cli.ts:153] |
| `refusal`, `max_tokens` | each is an error with its own sentence, never a partial reply | [VERIFY: src/model.ts:204-209] |
| `validate` | the outermost `{…}` of the reply, `JSON.parse`, then the zod schema; a `--claims` file goes through the same function | [VERIFY: src/model.ts:143-162] [VERIFY: src/cli.ts:128] |
| usage | tokens summed over every call, retries included | [VERIFY: src/model.ts:65-76] |

Any 400 with an effort set triggers the retry without effort, not only the effort's own rejection (`FINDINGS.md`, O4).
A reply that fails twice is written to `context/.raw-<prompt>.json`, which the next run that writes its files removes,
as the setup guide documents. [VERIFY: src/write.ts:255-258] [VERIFY: docs/setup.md:207]

## 5. `contextualize` and `declaredClaims`

- `contextualize` is one call: prompt A, its reply validated against `claimsSchema(extract.tables)`, so every table
  name is spelled as the extract spells it. [VERIFY: src/contextualize.ts:7-9]
- `declaredClaims` is what a run without a model measures: one `stated` relationship per declared foreign key,
  composite keys whole, and the keys a partitioned table's partitions declare that it does not. [VERIFY: src/contextualize.ts:11-35]
  Finding F1 is the case where `listKeys` also returns the clones Postgres creates for a key that references a
  partitioned table, so this function makes claims against partitions that are not in the extract. [VERIFY: src/extract.ts:412]

## 6. `write`, `confine`, `persist`: files on disk

```
write(model?, verified)
  prompt B ("write") ─▶ { README.md, ENTITIES.md }          only with a model, and if fitForWriter lets it be sent
  rendered = Object.fromEntries(table ─▶ [tableFileName(name), tableFile(...)])     one file per relation
  for each path of {...written, ...rendered}:                rendered wins over a model file of the same name
      confine(path) ─▶ undefined (dropped) | "context/…"
      lowercase already taken? ─▶ name~2.md, name~3.md, …
persist(cwd, files)
  remove what a previous run wrote and this one does not write again (only dbtruth's own file names)
  write every file; a failure is collected, the rest are written
```
[VERIFY: src/write.ts:19-41] [VERIFY: src/write.ts:227-262]

| Function | Rule | Tag |
|---|---|---|
| `fitForWriter` | over the input ceiling, the verdicts' queries are left out; still over, prompt B is not called | [VERIFY: src/write.ts:43-55] |
| `tableFileName` | `context/tables/<name>.md`, `/` and `\` replaced by `_` | [VERIFY: src/write.ts:57-60] |
| `tableFile` | heading, the model's purpose and grain, kind, size and key, then Joins, Known problems, Values | [VERIFY: src/write.ts:62-80] |
| `confine` | `..` refused; control characters and `<>:"\|?*` become `_`; trailing dots and spaces go; Windows device names get a `_` prefix; always under `context/` | [VERIFY: src/write.ts:205-225] |
| `previousOutputs` | only `README.md`, `ENTITIES.md`, `snapshot.json`, `.raw-*.json` and `tables/*.md` | [VERIFY: src/write.ts:255-262] |

Finding F6 is at line 28: two relations whose `tableFileName` is the same (`a/b` and `a_b`, or a table literally named
`sales.orders` in `public` beside `orders` in `sales`) share one key of `Object.fromEntries`, so one file is dropped
before the `~n` loop, which only separates names that differ by case. [VERIFY: src/write.ts:28-38]

## 7. The MCP tools

`tools(project, open, exposure)` holds one connection, opened by the first call that needs it. [VERIFY: src/mcp.ts:59-66]

```
withDatabase(work)
  wait for the previous call (calls are serialized; none rejects, so one failure never blocks the next)
  connection lost while idle? ─▶ dropped and reopened silently
  budget reset to mcpCallBudgetSeconds for this call
  any error ─▶ connection dropped; this call refused with the reason; the next reconnects
```
[VERIFY: src/mcp.ts:74-93]

| Tool | What it does | Guard | Tag |
|---|---|---|---|
| `context` | reads `context/README.md`, or one table's file | the file name must match a directory entry exactly, so `users` never opens `Users.md` on a case-insensitive disk; a link or directory is refused; unknown names get the closest names | [VERIFY: src/mcp.ts:106-120] |
| `describe_table` | the relation as the catalog and a fresh profile describe it | found in the catalog first; no sample row is read (`sampleRowsShown: 0`); fields copied one by one, never a spread, so no comment, view definition, year range or longest value leaves (R3) | [VERIFY: src/mcp.ts:197-208] [VERIFY: src/mcp.ts:277-302] |
| `measure_join` | one join measured and decided as a full run would | both sides name the same number of columns; every column found in the catalog before any SQL (R8); `stated` only when the database declares exactly that key | [VERIFY: src/mcp.ts:215-247] |
| `check` | `remeasure` on `context/snapshot.json` | the snapshot read and checked before connecting | [VERIFY: src/mcp.ts:126-134] |

`closest` suggests names by Levenshtein distance, ignoring case: spellings only, never meaning (R4).
[VERIFY: src/mcp.ts:249-265] The `context` tool reaches a table's file through the same `tableFileName` and `confine`
as `write`, which is how F6 shows there: asking for `a/b` returns the file headed `# a_b`. [VERIFY: src/mcp.ts:108]

## 8. `doctor`

Eight checks, one line each on stderr: `ok …`, `FAIL …: <fix>` or `note …`. Ready means checks 1 to 6 pass. A rejected
key fails its line but does not make the setup unready; a missing key is a note. [VERIFY: src/doctor.ts:1-8]

| # | Check | On failure | Tag |
|---|---|---|---|
| 1 | Node ≥ 20 | FAIL | [VERIFY: src/doctor.ts:47-50] |
| 2 | settings read and every tunable in range | FAIL, stop | [VERIFY: src/doctor.ts:52-65] |
| 3 | a database URL (never printed, not even the host) | FAIL | [VERIFY: src/doctor.ts:67-70] |
| 4 | connected; a plain-text connection across a network fails here, where a run only warns | FAIL | [VERIFY: src/doctor.ts:91-104] |
| 5 | Postgres ≥ 12, read through the statement guard, so `SHOW` cannot be used | FAIL | [VERIFY: src/doctor.ts:105-111] |
| 6 | read-only session proven | FAIL | [VERIFY: src/doctor.ts:113-115] |
| 7 | relations readable by this role | note | [VERIFY: src/doctor.ts:117-133] |
| – | relations row level security filters for this role, only when there are any | note | [VERIFY: src/doctor.ts:135-144] |
| 8 | the API key, by `preflight` | FAIL, or a note when there is no key | [VERIFY: src/doctor.ts:74-85] |

Finding F4 shows in the RLS line: it counts with `FILTERED_BY_ROW_SECURITY`, which treats only the role named as owner
as the owner, so a member of the owning role is told its tables are filtered. [VERIFY: src/doctor.ts:124]
[VERIFY: src/safety.ts:518-529]

## 9. Summary table

| Function | File | Pure? | Reads the database | Calls the model | Writes files |
|---|---|---|---|---|---|
| `run` | cli.ts | no | yes | with a key | `context/` |
| `readSettings` | safety.ts | no | no | no | no |
| `ask` | model.ts | no | no | yes | `.raw-*.json` on double failure |
| `validate` | model.ts | yes | no | no | no |
| `declaredClaims` | contextualize.ts | yes | no | no | no |
| `write` | write.ts | no | no | prompt B, with a model | no |
| `confine`, `tableFileName`, `tableFile` | write.ts | yes | no | no | no |
| `persist` | write.ts | no | no | no | yes |
| MCP `tools` | mcp.ts | no | yes | never | no |
| `doctor` | doctor.ts | no | yes | `preflight` only | no |

---

### Verification checklist

- [x] Each step of `run` is tagged at the line that performs it.
- [x] Each MCP tool's guard is tagged at the code that enforces it.
- [x] The `doctor` table follows the order of the code, including the RLS note between checks 7 and 8.

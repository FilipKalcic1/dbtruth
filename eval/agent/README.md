# Does an agent answer better with dbtruth? The pilot

Written, with the questions and their answers, before the first run.

**Setups.** Same model, prompt and tools. Both can query the database, read-only, through one tool.
- `without`: nothing else.
- `with`: `context/` as a user with no API key gets it (`--dry-run`, then `--claims`: no `context/README.md`), and the
  skill. No dbtruth MCP server.

**Questions.** Ten in `questions.json`: five where the data holds a trap, five ordinary. `sql` is the reference answer,
written by hand; `naive` is the query a trap invites, and gives another number.

**Scoring.** A run is right when its `ANSWER:` equals the reference to the decimals asked for. A wrong run is *silent*
when its text does not tell the reader of the problem in the data. Every wrong run is read by hand for that.

**The bar for a full run.** On the trap questions, at most half as many silent wrong answers `with` as `without`; on the
ordinary ones, no more wrong answers.

**Limits known beforehand.** Ten questions and three repeats show a large effect or none. The traps are planted, by
this project, in small databases. `rental` is Pagila, which a model may know.

# After the pilot: two exploratory runs

The pilot (Sonnet, 60 runs) was 30 of 30 right in both setups, so the bar is not met and there is no full run. Written
after that and before these two, on the same questions and contexts, three repeats each. They look for where dbtruth
could help; they prove nothing by themselves.
1. **Blind** (`--blind`, Sonnet): the agent cannot reach the database and writes one query from `schema.sql`. What the
   query returns is compared with the reference.
2. **A smaller model** (Haiku), with the query tool, as in the pilot.

# Results, 2026-12-22

180 runs through Claude Code on a Claude plan, on `main` at b540a03. Right answers:

| Run | Without: trap | Without: ordinary | With: trap | With: ordinary |
|---|---|---|---|---|
| Pilot, Sonnet with the query tool | 15/15 | 15/15 | 15/15 | 15/15 |
| Exploratory, Sonnet blind | 13/15 | 15/15 | 15/15 | 15/15 |
| Exploratory, Haiku with the query tool | 15/15 | 15/15 | 15/15 | 15/15 |

- **No difference in the pilot, so the bar for a full run is not met.** An agent that can query these databases looks at
  the values and the orphans by itself. With `context/` it sends fewer queries (median 1 against 2) and takes longer
  (6.7 s against 5.1 s).
- **No silent wrong answer in any run.** The two wrong ones, both blind and without dbtruth, are P1: they compare
  `commentable_type` with `'Post'` where it holds `'post'`, and both say that the label is a guess to check.
- **The two that `context/` saved are weak evidence.** It does not give the label either; all three runs with it guessed
  too, but wrote the comparison for any letter case.
- The broken joins, which dbtruth is for, made no difference: every run without it used a left join.

What this does not test: databases of hundreds of tables, ones an agent may not query freely, traps nobody planted, and
`dbtruth check`, which finds that a join broke later. No agent was asked to do that.

To repeat it: load the databases as `shop` (test/fixtures/seed.sql), `social` (polymorph.sql) and `rental`
(scripts/load-pagila.mjs), with a read-only role `reader`; build each `context/` with `dbtruth --claims
eval/agent/claims/<database>.json`; then `run.py` and `score.py`.

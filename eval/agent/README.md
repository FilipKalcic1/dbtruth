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

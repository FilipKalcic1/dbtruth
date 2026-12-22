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

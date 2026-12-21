# Verification

> How the 909 `[VERIFY:]` tags in this folder and the findings were checked, what the checks found, and what was
> corrected. Phase 7 of the codebase-analysis skill's method. This document has no tags of its own: what it states is
> about the other documents, the findings' runs and the skill's scripts.

## Table of contents

1. [Summary](#1-summary)
2. [Method](#2-method)
3. [Results by document](#3-results-by-document)
4. [What the hand review corrected](#4-what-the-hand-review-corrected)
5. [The findings, checked again](#5-the-findings-checked-again)
6. [The skill's verification scripts](#6-the-skills-verification-scripts)
7. [Running the checks again](#7-running-the-checks-again)
8. [Limits](#8-limits)

---

## 1. Summary

| Check | Result |
|---|---|
| Every tag names an existing file and lines inside it | 909 of 909 |
| Tags read by hand against their claim | 491 of 909: all 87 in KEY_QUESTIONS, the 359 elsewhere the content check could not match, a random 40 of the matched, and 5 matched tags added during this pass |
| Tags matched by script (an identifier of the claim appears in the cited lines) | 516 of 909, 40 of them also read by hand |
| Errors found by the hand review | 3 wrong statements, 1 wrong count, 7 imprecise statements or misplaced tags; all corrected (section 4) |
| Findings whose quoted output was compared with the saved run | F1, F2, F3, F5, F6, F7: all match |
| Findings run again | F4 and P1: both reproduce |
| The skill's two scripts, as published | cannot check a valid tag: one reports every tag malformed, the other stops after the first (section 6) |

```
 the 13 documents
        │
        ├── skill scripts, fixed ─── file exists? lines in range? not blank? ──────────▶ 909 ok, 0 errors
        │
        ├── content check ─── does an identifier of the claim appear in the lines? ──┬─ matched 516 ─▶ 40 sampled, read
        │                                                                            ├─ unmatched 121 ─▶ all read
        │                                                                            └─ no identifier 272 ─▶ all read
        │
        └── findings ─── quoted output vs the saved run; F4 and P1 run again ──────────▶ all hold
```

## 2. Method

1. **The skill's scripts.** `verification/verify_all_refs.sh` and `verification/verify_analysis.sh` were run over every
   document from the repository root, as published and then with the fixes in section 6. The fixed copies check that
   the file exists, that both ends of a range are inside it, and that the cited lines are not all blank.
2. **A content check** (`verification/check_content.py`). For each tag it takes the claim: the table row the tag sits
   in, or the text of its paragraph since the previous tag. It collects the identifiers in the claim's code spans, or in
   the code block or diagram the tag follows. Then it asks whether one of them appears in the cited lines. A match is
   weak evidence that the right lines were cited; a miss, or a claim with no identifier, is a tag to read.
3. **Reading.** Every tag the content check could not match was read beside its cited lines
   (`verification/view_tags.py`), along with a seeded random sample of 40 matched tags and every tag in KEY_QUESTIONS.
   Each tag added or moved during this pass was read when it was written.
4. **The findings.** Each finding's quoted output was compared with the files its reproduction saved, and the two
   findings whose output was not saved, F4 and P1, were run again.

The "matched" count is a property of the text, not proof. The 40 sampled matched tags all held, and so did every
other tag in those documents read for any reason.

## 3. Results by document

The content check, after the corrections:

| Document | Tags | Matched | Unmatched | No identifier | Broken |
|---|---|---|---|---|---|
| 00-SYSTEM_OVERVIEW | 79 | 50 | 10 | 19 | 0 |
| 01-DATA_STRUCTURES | 156 | 116 | 12 | 28 | 0 |
| 02-DATA_FLOW | 88 | 40 | 10 | 38 | 0 |
| 03-KEY_FUNCTIONS | 75 | 57 | 5 | 13 | 0 |
| ALGORITHM_01 | 67 | 31 | 4 | 32 | 0 |
| ALGORITHM_02 | 71 | 35 | 16 | 20 | 0 |
| ALGORITHM_03 | 75 | 35 | 13 | 27 | 0 |
| ALGORITHM_04 | 51 | 26 | 5 | 20 | 0 |
| ALGORITHM_05 | 80 | 48 | 9 | 23 | 0 |
| FINDINGS | 71 | 19 | 18 | 34 | 0 |
| KEY_QUESTIONS | 87 | 53 | 18 | 16 | 0 |
| PHASE4_PLAN | 4 | 3 | 1 | 0 | 0 |
| README | 5 | 3 | 0 | 2 | 0 |
| **total** | **909** | **516** | **121** | **272** | **0** |

The fixed `verify_all_refs.sh` reports 0 errors in every tagged document, and its warnings are only of two kinds:
- the same lines cited twice in one document;
- sections with no tag: tables of contents, checklists, the plan, the reading guides, and three sections that report
  run results rather than code (ALGORITHM_01 section 6, ALGORITHM_05 section 8, FINDINGS "How the fixes were tested").

It finds no speculative wording. The fixed `verify_analysis.sh` passes 1,750 checks out of 1,750: two for each
unique tag in each document.

## 4. What the hand review corrected

| Document | Was | Now |
|---|---|---|
| KEY_QUESTIONS Q2.3 | `COLLATE "C"` keeps a case-insensitive collation from hiding distinct values | it is there for speed: bytes compare faster, with the same count under a deterministic collation; a nondeterministic column keeps its own (moved to Q3.1) |
| KEY_QUESTIONS Q4.2 | names in a valid reply must name relations of the extract | an unknown name is kept, and its claim comes back not measured, `unknown table …` |
| KEY_QUESTIONS Q1.1 | the cited seed line did not hold the numbers quoted | cites the rows that produce 440 of 500, and ALGORITHM_03 section 5, not 7 |
| KEY_QUESTIONS, ALGORITHM_02 | "hidden" in two senses: withheld by the rule, and named by `--hide` | said apart: only a `--hide` column loses its year range |
| KEY_QUESTIONS Q5.1, Q5.2 | one row for two settings' consequences; doctor's checks listed in part; the dry run "shows what would be sent" | a row per setting; all eight checks; the dry run shows the first request only |
| 00-SYSTEM_OVERVIEW section 8 | the four root-only tests' files: "86 of 86, 2 skipped" | 88 tests: 86 pass, 2 skipped, 0 fail, run again as user `nobody` |
| 00-SYSTEM_OVERVIEW section 4 | import tags cut short (`verify.ts:18-20`, `doctor.ts:10-12`) | the whole import blocks |
| FINDINGS Strengths | no tags; "size-checked" said of every untrusted input | tagged; only the two files are size-checked, every input is schema-checked |
| FINDINGS P1, ALGORITHM_04 | one run's timings each, from different runs | the range over three runs: 72 to 123 ms against 0.045 to 0.604 ms |
| ALGORITHM_01 section 7 | the round-trip table's tag opened the next paragraph | under the table, with the version constant and the three-round-trip branch |
| ALGORITHM_02 section 6 | a statement shown with line breaks the code does not emit | says the breaks were added |

## 5. The findings, checked again

| Finding | Checked against | Result |
|---|---|---|
| F5 | the saved default dry run | the two `unmeasured` reasons quoted in FINDINGS, character for character, in a request sent without `--with-samples` |
| F1 | the saved keyless run | `payments.md`: "not measured: unknown table accounts_1" and "…accounts_2"; the summary's "2 unverifiable" and "the 4 joins the schema's foreign keys declare" |
| F2 | the saved `verified.json` | the note ending in `;` and the fan-out statement cut at `WHERE t."acc;` |
| F3 | the saved request bodies | `canary-pii` 0 times without `--with-samples`, 30 times with it |
| F6 | the saved keyless run | 19 relations in the snapshot, 17 table files; `Mixed`/`mixed` kept apart by `~2`, one of `a/b`/`a_b` and one of the two `sales.orders` lost |
| F7 | the saved rerun | `context/` holds only `snapshot.json` and `tables/`; stderr says "not written: context/README.md and context/ENTITIES.md, …" |
| F4 | `doctor` as `probe_alice`, run again | the original prints "row level security filters 1 of 19 relations for probe_alice"; the patched copy prints no such line |
| P1 | `EXPLAIN ANALYZE`, run again | a parallel sequential scan (123.4 ms this time) against an index-only scan backward (0.061 ms); the same answer over 2,000,000 rows |

## 6. The skill's verification scripts

Both scripts are from the skill as published (commit `7ab93d6`), run from this repository's root over these
documents. The tag format they were given is the one the skill's own WORKFLOW.md uses, ranges included: its line 106
cites `voxel_map.hpp:24-65`. The line numbers below are the scripts' own, at that commit.

| Script | Defect | Effect on these documents |
|---|---|---|
| `verify_all_refs.sh` | line 48 strips `[VERIFY: `, but line 85 still reads a prefix field first: `IFS=':' read -r prefix file line rest` | every tag is reported `MALFORMED`: 922 of 922 |
| `verify_all_refs.sh` | a range `a-b` goes to an integer comparison | would fail every range, once the first defect is fixed |
| `verify_all_refs.sh` | line 130's PCRE has a variable-length lookbehind, which `grep -P` refuses; line 132 then compares an empty string | "lookbehind assertion is not fixed length" and "integer expression expected" in every document; the untagged-claims check never runs |
| `verify_all_refs.sh` | `wc -l` does not count a last line with no newline after it | none here; a tag on such a line would read as out of range |
| `verify_all_refs.sh` | a clean run ends "✓ No obvious hallucinations" (line 202), but for each tag it checks only that the file exists and that the line is in range and not empty | a pass says nothing about whether the cited lines support the claim |
| `verify_analysis.sh` | `((total_checks++))` evaluates to the old value, 0, so returns status 1, and `set -e` ends the script | it stops after its first tag, exit 1, no summary, in all 13 documents |
| `verify_analysis.sh` | a failed check returns 1, which `set -e` also turns into the end of the run; ranges unsupported; `wc -l`, as above | – |
| `verify_analysis.sh` | it defines checks for a function name, a struct and a quoted line (lines 80, 103, 125), but calls only the file and line checks (lines 188, 192) | the same |

The fixes are in `verification/verify_all_refs.patch` and `verification/verify_analysis.patch`: four changes to each,
commented `FIX 1` to `FIX 4`. Each patch also skips the one literal example of the tag format that every document
shows. Neither adds a check of what the cited lines say; that is the content check's job (section 2). Both patches
apply to the published scripts with `patch -p1`. The skill is MIT-licensed.

## 7. Running the checks again

From the repository root. First clone the skill beside it, at the commit these checks used, and patch it:

```bash
git clone https://github.com/Ycsyyds/codebase-analysis-skill.git ../codebase-analysis-skill
```

```bash
git -C ../codebase-analysis-skill checkout 7ab93d6
```

```bash
(cd ../codebase-analysis-skill && patch -p1 < ../dbtruth/analysis/verification/verify_all_refs.patch && patch -p1 < ../dbtruth/analysis/verification/verify_analysis.patch)
```

Then run the two scripts over every document but this one, and the content check and viewer over all of them:

```bash
for f in analysis/*.md; do [ "$f" = analysis/VERIFICATION.md ] || bash ../codebase-analysis-skill/verification/verify_all_refs.sh "$f"; done
```

```bash
for f in analysis/*.md; do [ "$f" = analysis/VERIFICATION.md ] || bash ../codebase-analysis-skill/verification/verify_analysis.sh "$f"; done
```

```bash
python3 analysis/verification/check_content.py . analysis/*.md --json /tmp/content.json
```

```bash
python3 analysis/verification/view_tags.py . /tmp/content.json unmatched
```

This document is left out of the two loops because it has no tags: it describes the checks, not the code, and
`verify_all_refs.sh` reports a document with no tags as an error. The tags' line numbers are those of dbtruth's commit
`c447934`; a later commit moves them.

## 8. Limits

- 418 matched tags were checked by script only. The sample of 40 suggests the rest hold, but does not prove it.
- Claims made in prose without a tag, such as a section's opening summary, were read as the documents were written,
  not by this pass.
- Sections that report run results (the observed probe results, the worked examples, the test runs) rest on this
  session's runs, which are not part of the repository; their inputs are given where the runs are described.

---

### Verification checklist

- [x] Every number in sections 1 and 3 comes from the final run of the three checkers.
- [x] Every correction in section 4 was made in the document named.
- [x] The skill's scripts were run as published before they were fixed, and both patches apply to them.

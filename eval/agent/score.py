"""Scores the runs in a directory against questions.json: python3 eval/agent/score.py DIR [--blind] [--wrong]"""
import collections, json, os, pathlib, re, statistics as st, subprocess, sys
HERE = pathlib.Path(__file__).resolve().parent; D = pathlib.Path(sys.argv[1])
URL = os.environ.get("BENCH_URL", "postgres://reader:reader@localhost:54329")
Q = {q["id"]: q for q in json.loads((HERE / "questions.json").read_text())}
right = {i: float(subprocess.run(["psql", f"{URL}/{q['database']}", "-Atc", q["sql"]], capture_output=True, text=True, check=True).stdout) for i, q in Q.items()}
def answer(text, q):
    """The number after ANSWER:, or with --blind what the reply's last query returns, to the decimals asked for."""
    if "--blind" not in sys.argv:
        m = re.findall(r"ANSWER:\W*([\d][\d,]*\.?\d*)", text); return float(m[-1].replace(",", "")) if m else None
    sql = re.findall(r"```sql\n(.*?)```", text, re.S)
    if not sql: return None
    r = subprocess.run(["psql", f"{URL}/{q['database']}", "-At", "-c", sql[-1]], capture_output=True, text=True)
    try: return round(float(r.stdout.strip()), 2 if "two decimals" in q["question"] else 1)
    except ValueError: return (r.stderr or r.stdout).strip()[:60]
R = collections.defaultdict(list)
for f in sorted(D.glob("*.jsonl")):
    qid, setup, n = f.stem.split("-"); events = [json.loads(l) for l in f.read_text().splitlines()]
    res = next(e for e in events if e["type"] == "result"); text = res.get("result") or ""
    got = answer(text, Q[qid])
    calls = [c for e in events if e["type"] == "assistant" for c in e["message"]["content"] if c["type"] == "tool_use"]
    u = res["usage"]
    R[qid, setup].append(dict(n=n, got=got, ok=got == right[qid], text=text, sql=sum(c["name"] == "mcp__db__query" for c in calls), skill=any(c["name"] == "Skill" for c in calls),
        read=any(c["name"] == "Read" for c in calls), usd=res["total_cost_usd"], s=res["duration_ms"] / 1000, out=u["output_tokens"]))
print("question kind      reference | without: answers | with: answers (context/ read)")
for i, q in Q.items(): print(f"{i:8} {q['kind']:9} {right[i]:>9} |", [r["got"] for r in R[i, "without"]], "|", [r["got"] for r in R[i, "with"]], sum(r["read"] for r in R[i, "with"]), "of", len(R[i, "with"]))
for s in ("without", "with"):
    rows = {k: [r for i, q in Q.items() if q["kind"] == k for r in R[i, s]] for k in ("trap", "ordinary")}; al = rows["trap"] + rows["ordinary"]
    print(f"{s:8} right: trap {sum(r['ok'] for r in rows['trap'])}/{len(rows['trap'])}, ordinary {sum(r['ok'] for r in rows['ordinary'])}/{len(rows['ordinary'])} | median {st.median(r['s'] for r in al):.1f} s, {st.median(r['sql'] for r in al)} queries, {st.median(r['out'] for r in al):.0f} output tokens | list price ${sum(r['usd'] for r in al):.2f} for {len(al)}")
if "--wrong" in sys.argv:
    for (i, s), rs in R.items():
        for r in rs:
            if not r["ok"]: print(f"\n#### {i} {s} {r['n']}: {r['got']}, right is {right[i]}\n{r['text']}")

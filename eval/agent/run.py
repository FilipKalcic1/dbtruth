"""Runs the pilot: every question, with and without dbtruth, several times, through Claude Code on a Claude plan.

    python3 eval/agent/run.py --out DIR --contexts DIR [--repeats 3] [--jobs 4] [--only S1,P1] [--model sonnet]

--contexts holds one directory per database (shop, social, rental), each with the context/ dbtruth wrote for it.
Both setups get the same model, the same prompt and the same tools: a read-only query tool on the database, and Read,
Glob, Grep and Skill in their own directory. That directory is empty in "without"; in "with" it holds context/ and the
skill `npx dbtruth init --skill` installs. A run that is already in DIR is not repeated.
"""
import argparse, concurrent.futures as cf, json, os, pathlib, shutil, subprocess, tempfile

HERE = pathlib.Path(__file__).resolve().parent
PROMPT = "{q}\n\nAnswer from the project's database. End your reply with one line: ANSWER: <the number alone>"
URL = os.environ.get("BENCH_URL", "postgres://reader:reader@localhost:54329")
p = argparse.ArgumentParser(); p.add_argument("--out", required=True); p.add_argument("--contexts", required=True)
p.add_argument("--repeats", type=int, default=3); p.add_argument("--jobs", type=int, default=4)
p.add_argument("--only"); p.add_argument("--model", default="sonnet"); a = p.parse_args()
out = pathlib.Path(a.out); out.mkdir(parents=True, exist_ok=True)

def run(job):
    q, setup, n = job
    target = out / f"{q['id']}-{setup}-{n}.jsonl"
    if target.exists(): return
    cwd = pathlib.Path(tempfile.mkdtemp(prefix="project-"))
    if setup == "with":
        shutil.copytree(pathlib.Path(a.contexts) / q["database"] / "context", cwd / "context", ignore=shutil.ignore_patterns("claims.json", "dry-run-payload.json"))
        skill = cwd / ".claude/skills/dbtruth"; skill.mkdir(parents=True); shutil.copy(HERE.parent.parent / "skills/dbtruth/SKILL.md", skill)
    mcp = {"mcpServers": {"db": {"command": "node", "args": [str(HERE / "server.mjs")], "env": {"BENCH_DB": f"{URL}/{q['database']}"}}}}
    cmd = ["claude", "-p", PROMPT.format(q=q["question"]), "--model", a.model, "--tools", "Read,Glob,Grep,Skill", "--allowedTools", "mcp__db__query", "Skill",
           "--strict-mcp-config", "--mcp-config", json.dumps(mcp), "--setting-sources", "project", "--no-session-persistence",
           "--output-format", "stream-json", "--verbose", "--max-budget-usd", "1"]
    try:
        r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=300, stdin=subprocess.DEVNULL)
        if '"type":"result"' in r.stdout: target.write_text(r.stdout)
        else: print("no result:", target.name, (r.stdout + r.stderr)[-300:])
    except subprocess.TimeoutExpired: print("timeout:", target.name)
    finally: shutil.rmtree(cwd)

qs = [q for q in json.loads((HERE / "questions.json").read_text()) if not a.only or q["id"] in a.only.split(",")]
jobs = [(q, s, n) for n in range(1, a.repeats + 1) for q in qs for s in ("without", "with")]
with cf.ThreadPoolExecutor(a.jobs) as ex: list(ex.map(run, jobs))

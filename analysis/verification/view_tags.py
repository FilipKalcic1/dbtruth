"""view_tags.py ROOT content.json STATUS [DOC-SUBSTRING] [FIRST LAST] [MAXLINES]: each flagged tag, its claim and its cited lines."""
import json, os, sys
root, data, status = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3]
sub = sys.argv[4] if len(sys.argv) > 4 else ""
first = int(sys.argv[5]) if len(sys.argv) > 5 else 0
last = int(sys.argv[6]) if len(sys.argv) > 6 else 10**9
maxl = int(sys.argv[7]) if len(sys.argv) > 7 else 6
sel = [r for r in data if r["status"] == status and sub in r["doc"]]
print(f"{len(sel)} selected")
for k, r in enumerate(sel):
    if k < first or k > last: continue
    path, rng = r["ref"].rsplit(":", 1)
    a, _, b = rng.partition("-"); a = int(a); b = int(b or a)
    lines = open(os.path.join(root, path), encoding="utf-8", errors="replace").read().split("\n")
    print(f"\n#{k} {r['doc'].replace('analysis/','')}:{r['docline']} -> {r['ref']}")
    print(f"   CLAIM: ...{r['claim'][-200:]}")
    for i in range(a, min(b, a + maxl - 1) + 1):
        print(f"   {i:5}| {lines[i-1][:150]}")
    if b - a + 1 > maxl: print(f"   ... ({b - a + 1} lines)")

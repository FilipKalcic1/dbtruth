"""Content check for [VERIFY: path:a-b] tags: do the cited lines contain what the claim names?

For every tag, the claim is the text before it: the table row it sits in, or else the text of its paragraph since the
previous tag (the whole paragraph, or the block just above, when that is empty). Identifiers are taken from the
claim's code spans (`...`), or from a code block or diagram the tag follows. A tag is

  matched     when one of those identifiers appears in the cited lines,
  unmatched   when there are identifiers and none appears there: these are read by hand,
  no-ids      when the claim names no identifier to compare: also read by hand, in batches.

usage: check_content.py ROOT DOC... [--show unmatched|no-ids|all] [--json OUT]
"""
import json
import os
import re
import sys

TAG = re.compile(r"\[VERIFY: ([^\]:\s]+):(\d+)(?:-(\d+))?\]")
SPAN = re.compile(r"`([^`]+)`")
WORD = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
# Words too common in code and prose to show that the right lines were cited.
STOP = set("""the and for not with from that this are was its one any all but has have into over when then than
only each what which there their them they will can let const return true false null undefined new async await
function export import type string number boolean void select from where order limit table column value values
public schema""".split())


def identifiers(text):
    out = set()
    for span in SPAN.findall(text):
        for w in WORD.findall(span):
            if len(w) >= 3 and w.lower() not in STOP:
                out.add(w)
    return out


def block_identifiers(lines):
    out = set()
    for line in lines:
        for w in WORD.findall(line):
            if len(w) >= 4 and w.lower() not in STOP:
                out.add(w)
    return out


def file_lines(root, path, cache={}):
    if path not in cache:
        full = os.path.join(root, path)
        if not os.path.isfile(full):
            cache[path] = None
        else:
            text = open(full, encoding="utf-8", errors="replace").read().split("\n")
            if text and text[-1] == "":
                text.pop()
            cache[path] = text
    return cache[path]


def check(root, doc):
    lines = open(doc, encoding="utf-8").read().split("\n")
    results = []
    in_code = False
    code_block = []          # the last fenced block, for tags that follow it
    para_start = 0
    for i, line in enumerate(lines):
        if line.startswith("```"):
            if in_code:
                in_code = False
            else:
                in_code = True
                code_block = []
            continue
        if in_code:
            code_block.append(line)
            continue
        if line.strip() == "":
            para_start = i + 1
            continue
        for m in TAG.finditer(line):
            path, a, b = m.group(1), int(m.group(2)), int(m.group(3) or m.group(2))
            if path == "path":
                continue
            if line.lstrip().startswith("|"):
                claim = line[: m.start()]
                if not identifiers(claim):
                    claim = line
            else:
                para = "\n".join(lines[para_start:i]) + "\n" + line[: m.start()]
                # the text since the previous tag in this paragraph
                last = para.rfind("[VERIFY:")
                claim = para[para.find("]", last) + 1:] if last >= 0 else para
                if not identifiers(claim):
                    claim = para
            ids = identifiers(claim)
            from_block = False
            if not ids and TAG.sub("", "\n".join(lines[para_start:i + 1])).strip() == "" and code_block:
                ids = block_identifiers(code_block)
                from_block = True
            cited = file_lines(root, path)
            status, hits = "", []
            if cited is None or b > len(cited) or a < 1 or b < a:
                status = "bad-ref"
            else:
                text = "\n".join(cited[a - 1: b])
                hits = sorted(w for w in ids if w in text)
                status = "no-ids" if not ids else ("matched" if hits else "unmatched")
            results.append({
                "doc": doc, "docline": i + 1, "ref": f"{path}:{a}" + (f"-{b}" if b != a else ""),
                "status": status, "ids": sorted(ids)[:12], "hits": hits[:6], "from_block": from_block,
                "claim": " ".join(claim.split())[-220:],
            })
    return results


def main():
    args = sys.argv[1:]
    show, out = None, None
    if "--show" in args:
        k = args.index("--show"); show = args[k + 1]; del args[k:k + 2]
    if "--json" in args:
        k = args.index("--json"); out = args[k + 1]; del args[k:k + 2]
    root, docs = args[0], args[1:]
    allres = []
    print(f"{'document':46} {'tags':>5} {'matched':>8} {'unmatched':>10} {'no-ids':>7} {'bad':>4}")
    for doc in docs:
        res = check(root, doc)
        allres += res
        count = lambda s: sum(1 for r in res if r["status"] == s)
        print(f"{doc:46} {len(res):5} {count('matched'):8} {count('unmatched'):10} {count('no-ids'):7} {count('bad-ref'):4}")
    count = lambda s: sum(1 for r in allres if r["status"] == s)
    print(f"{'total':46} {len(allres):5} {count('matched'):8} {count('unmatched'):10} {count('no-ids'):7} {count('bad-ref'):4}")
    if out:
        json.dump(allres, open(out, "w"), indent=1)
    if show:
        for r in allres:
            if show == "all" or r["status"] == show:
                print(f"\n[{r['status']}] {r['doc']}:{r['docline']} -> {r['ref']}  ids={r['ids']}")
                print(f"   claim: ...{r['claim']}")


if __name__ == "__main__":
    main()

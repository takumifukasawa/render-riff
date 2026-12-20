#!/usr/bin/env python3
"""Token use of subagent transcripts (decision 0039): turns, last context size, input-equivalent cost,
and turns per kind of the first tool in each turn (read / test-adhoc / check / git / edit / setup).

  python3 scripts/agent/transcript-tokens.py <transcript.jsonl>...

A transcript is the JSONL file of a background agent (Claude Code shows its output_file; follow the
symlink). Assistant messages are streamed as several lines with the same message id: usage is taken
once per id. Cost weights relative to plain input: cache read 0.1, cache write 1.25, output 5.
"""
import collections
import json
import os
import re
import sys


def kind(name, inp):
    if name in ("Read", "Grep", "Glob"):
        return "read"
    if name in ("Edit", "Write"):
        return "edit"
    if name != "Bash":
        return name
    c = inp.get("command", "")
    if re.search(r"wt-setup|npm (ci|install)", c):
        return "setup"
    if re.search(r"harness check|run-check|check\.sh|playwright", c):
        return "check"
    if re.search(r"vitest|tsc|typecheck|eslint|prettier|npx", c):
        return "test-adhoc"
    if re.search(r"\bgit\b", c):
        return "git"
    if re.search(r"grep|sed -n|cat |head|tail|ls |find |wc ", c):
        return "read"
    return "bash-other"


def summarize(path):
    msgs, order = {}, []
    for line in open(os.path.realpath(path)):
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if d.get("type") != "assistant":
            continue
        m = d["message"]
        mid = m["id"]
        if mid not in msgs:
            msgs[mid] = {"u": {}, "t": []}
            order.append(mid)
        msgs[mid]["u"] = m.get("usage") or msgs[mid]["u"]
        msgs[mid]["t"] += [c for c in m.get("content", []) if c.get("type") == "tool_use"]
    tok, kinds, ctx = collections.Counter(), collections.Counter(), 0
    for mid in order:
        u, tools = msgs[mid]["u"], msgs[mid]["t"]
        for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"):
            tok[k] += u.get(k, 0)
        ctx = u.get("input_tokens", 0) + u.get("cache_read_input_tokens", 0) + u.get("cache_creation_input_tokens", 0)
        kinds[kind(tools[0]["name"], tools[0].get("input", {})) if tools else "final"] += 1
    cost = (tok["input_tokens"] + 1.25 * tok["cache_creation_input_tokens"]
            + 0.1 * tok["cache_read_input_tokens"] + 5 * tok["output_tokens"])
    shares = " ".join(f"{k}={v}" for k, v in kinds.most_common())
    print(f"{os.path.basename(path)[:12]:12} turns={len(order):3d} ctx_last={ctx // 1000}k "
          f"cost(input-eq)={cost / 1e6:.2f}M  {shares}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    for p in sys.argv[1:]:
        summarize(p)

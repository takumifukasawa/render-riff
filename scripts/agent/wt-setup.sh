#!/usr/bin/env bash
# Implementer helper: one-time setup of a fresh Orca worktree (docs/learnings.md
# "Parallel implementers in git worktrees need setup", "Do not share one Cargo `target`").
#   cd <worktree> && bash scripts/agent/wt-setup.sh
# Idempotent: re-running skips what is already in place. Skill: .agents/skills/worktree-task/SKILL.md
set -euo pipefail

wt=$(git rev-parse --show-toplevel)
common=$(git -C "$wt" rev-parse --path-format=absolute --git-common-dir)
main=$(dirname "$common")
if [ "$wt" = "$main" ]; then
  echo "wt-setup: this is the main checkout; run it inside a worktree" >&2
  exit 1
fi
cd "$wt"

# Harness distribution files are gitignored (lockfile style): copy the ones missing here from the main checkout.
python3 - "$main" "$wt" <<'EOF'
import json, os, shutil, sys
main, wt = sys.argv[1], sys.argv[2]
files = json.load(open(os.path.join(main, ".harness/manifest.json")))["files"]
copied = 0
for f in files:
    if f["ownership"] not in ("managed", "generated"):
        continue
    src, dst = os.path.join(main, f["path"]), os.path.join(wt, f["path"])
    if os.path.exists(src) and not os.path.exists(dst):
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(src, dst)
        copied += 1
# The installed-version marker (harness 2.11+ compares it with manifest source_commit and warns on every
# check). Copy it only when the worktree pins the same version as the main checkout.
def pin(root):
    try:
        return json.load(open(os.path.join(root, ".harness/manifest.json"))).get("source_commit")
    except Exception:
        return None
marker = ".harness/installed"
if pin(main) and pin(main) == pin(wt) and os.path.exists(os.path.join(main, marker)):
    shutil.copy2(os.path.join(main, marker), os.path.join(wt, marker))
elif pin(main) != pin(wt):
    print("wt-setup: this worktree pins another harness version than the main checkout: run "
          f"bash {main}/.harness/bin/harness install here")
print(f"wt-setup: harness files copied from the main checkout: {copied}")
EOF

# Node deps (postinstall builds the LSUIElement Electron copy) + the Electron binary.
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  npm ci --no-audit --no-fund --silent
fi
test -x node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  || test -x node_modules/electron/dist/electron \
  || node node_modules/electron/install.js
test -d node_modules/.cache/render-riff/electron-bg || npm run postinstall --silent

# .tools (wasm-bindgen-cli etc.) is shared; Cargo `target` must be this worktree's own.
if [ ! -e .tools ] && [ -d "$main/.tools" ]; then ln -s "$main/.tools" .tools; fi
if [ -L target ]; then
  echo "wt-setup: target is a symlink (shared Cargo target breaks builds); replacing it with an own directory"
  rm target
fi

bash scripts/ensure-wasm.sh
echo "wt-setup: ok ($wt)"

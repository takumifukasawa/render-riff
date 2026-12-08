#!/usr/bin/env bash
# typecheck-if-ts.sh <file>...  (CS04)
# Used as the `related` command of the typecheck check in .harness/checks.sh: harness appends the
# staged (--fast) or changed (--since) files. Runs the whole-project typecheck when any of them can
# change types; otherwise prints a note and exits 0. Without `related` (--full, plain run) the check
# runs `npm run typecheck` directly and never reaches this script.
# TYPECHECK_IF_TS_CMD replaces the real command (tests only).
set -u
cmd="${TYPECHECK_IF_TS_CMD:-npm run typecheck --silent}"
for f in "$@"; do
  case "${f##*/}" in
    *.ts | *.tsx | *.mts | *.cts | *.json | *.rs | Cargo.toml | Cargo.lock | vite.config.* | vitest.config.* | vitest.workspace.*)
      bash -c "$cmd"
      rc=$?
      [ "$rc" -eq 0 ] || echo '型エラー。出力の file(line,col) を直す。strict を緩めない。'
      exit "$rc"
      ;;
  esac
done
echo '型に関わるファイルなし（.ts/.tsx/.mts/.cts/.d.ts、*.json、*.rs、Cargo.toml/lock、vite/vitest の設定。JSON は import されて型になり、.rs は wasm-bindgen の d.ts を作り直す）。typecheck を飛ばす。'
exit 0

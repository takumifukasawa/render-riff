# @render-riff/doc-ops

Generic JSON document ops (decision `docs/decisions/0029-*`): `doc-ops.ts` (ops and their
inverses) and `doc-history.ts` (transactions, undo / redo). Nothing here knows timelines: the
timeline and the VFX effect files share it. Pure, no dependencies (enforced by
`scripts/check-package-deps.mjs` `RUNTIME_ALLOWLIST`; `doc-ops.ts` imports nothing, fixed by
`doc-ops.test.ts`). `@render-riff/timeline` re-exports everything.

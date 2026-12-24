# 0047: the external API's mechanics are a separate npm package, `app-mcp-bridge`

- Date: 2026-12-24
- Status: adopted (plan `plans/active/shared-ai-access.md`, confirmed by the user 2026-12-24)
- Related: 0021 (the API itself), 0038 (vernia-ui: the same way out of this repo)

## Context

- More than one desktop app (render-riff, silverbox) is to be driven by an AI client. render-riff had the only implementation: socket, token, discovery files, routing, the line to the windows, method traits, and the MCP server made from them.
- S1b drew the boundary inside this repo: 22 files that knew nothing of render-riff, held there by a test.

## Decision

1. The 22 files live in their own repository and are published to npm as `app-mcp-bridge` (MIT), with four entry points: `contract` (pure), `host` (main process), `window`, `mcp` (the only one that loads the MCP SDK).
2. render-riff depends on it with a normal version range (`apps/desktop`, `tools/rr-mcp`) and keeps what is its own: the catalogue, handlers, names (`main/api/app-identity.ts`), composition (`main/api/setup.ts`), tool notes and hints (`tools/rr-mcp/src/app.ts`).
3. `shared/api/protocol.ts` stays the app's narrowing of the contract: our windows, our error codes, and our effect `writesProject` beside the package's `live` / `file` / `external`. App code imports those names from there.
4. The mechanics are tested in the package. Here stay the tests of what we pass in and of what clients see of it. The focus rule is still checked here, over `tools/rr-mcp` and the installed package.
5. Main and the preload bundle the package (`externalizeDeps.exclude`): the packaged app ships no `node_modules`, and a sandboxed preload cannot load a package.

## Rejected

- **A copy per app**: security code (token, limits, file modes) and the resend rule would have to be fixed three times, and the copies would drift.
- **A workspace package inside render-riff**: the other apps are separate repositories and could not install it without publishing from here; its versions and issues would be tied to this app's.
- **A git submodule**: every clone, worktree and CI job needs an extra step, a consumer has to build the sources itself, and there is no version range: each app pins a commit.

## Consequences

- A fix in the mechanics is a release of the package, then a version bump here. A bump changes only a manifest and the lock file, so `scripts/vitest-related.mjs` adds the API tests for those files (`API_PACKAGE_ROOTS`) and `e2e/areas.json` selects the API specs.
- The package is 0.x: `^0.1.0` takes only 0.1.x. What is on the wire and on disk must stay readable for a bridge and an app of different versions.
- Reconsider if only render-riff ends up using it: then a workspace package is less work.

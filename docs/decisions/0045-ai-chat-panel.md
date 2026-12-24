# 0045: no AI chat panel for now; AI works through MCP

- Date: 2026-12-24
- Status: adopted (user, 2026-12-24)
- Related: 0021 (external API / MCP), 0042 (plugin UI in its own panel), plans/completed/ui-redesign.md Q8, plans/active/stage5-roadmap.md X2

## Context

- The user wanted an AI chat area in the app, with Claude or Codex logged in, because giving instructions through a CLI is a bother. Then the user questioned the need: Claude Desktop already is a chat client, rendering a chat is tedious, and other apps will want the same thing. The same discussion in the user's silverbox project also leaned to MCP first.
- 0021 already exposes scene, timeline, VFX, params, selection and capture as MCP tools (`tools/rr-mcp`).

## Decision

1. **No chat panel now.** An outside client (Claude Desktop, Claude Code, Codex) drives the app through MCP. Login, conversation display, history and approvals stay in that client.
2. **Reconsider when**, after real use, switching windows or describing the selection / errors by hand is what gets in the way.
3. **If a panel is built then**, it is a thin client:
   - It uses the user's own installed agent and plan login. The app does not call the model APIs with an API key (user, 2026-12-24) and never handles the credentials.
   - Connection: ACP (Agent Client Protocol) with the published Claude and Codex adapters, instead of one integration per vendor.
   - Display: an existing React chat library (assistant-ui is the candidate).
   - App operations: the same methods as MCP; no second list.
   - It is extracted into a shared package only after it works in one app.
4. **`params.set` refuses `panic.mode` and `play.standalone`** (task AP1). The review found that they got around 0021 G, which refuses the commands doing the same. MIDI and the iPhone remote keep them.

## Rejected

- **A panel now**: login, rendering, history and approvals to build and maintain, while the AI could do about the same as it can through MCP.
- **Calling the model APIs directly**: needs an API key, is billed per token and needs our own agent loop.
- **A terminal panel running the CLIs** (0021 E3): it is the CLI the user wants to avoid.
- **A generic chat package first**: it would guess the needs of other apps.

## Notes for a later panel

From the Fable review of the draft and the official docs, 2026-12-24. Check again before use.

- Permissions cannot be derived from today's declarations: the only method effect is `writesProject`, on `modules.set`. Every method needs a required kind (read / undoable edit / live output / file write / export), enforced by a test. `vfx.create` and `timeline.create` are not undoable; VFX has its own undo history.
- Smallest first slice: only reads and undoable edits, everything else refused; no approval UI or diffs needed.
- Decide what the AI may do during a show: `scene.apply` changes the live output at once, and `timeline.play` / `seek` / `stop` have no effect declared.
- The Claude Agent SDK loads all user settings unless `settingSources: []`, and claude.ai connectors unless `strictMcpConfig: true`. Whether the ACP adapter lets a client set both is not confirmed.
- `setupExternalApi` creates the router only when the socket endpoint is on; a panel in a packaged app needs the router alone.
- Terms: Anthropic does not permit third-party apps to offer claude.ai login; an end user signing in to the unmodified Claude Code is allowed. Whether an app may start that binary is not confirmed, and OpenAI's terms were not checked. Settle both before distributing.
- ACP adapters: agentclientprotocol/claude-agent-acp and agentclientprotocol/codex-acp; both READMEs list client MCP servers over the ACP connection.

## Known gap

- Closed (S1c, 2026-12-24, 0021 G): `panic.mode` and `play.standalone` could be written through `remote.preset`, and `play.standalone` through a timeline track added or changed with `timeline.apply` or a timeline command (while the Stage 3 view is open). A `panic.*` track is never evaluated (RA2), so a timeline could not black out the output.
- Left: the API may play a timeline in which a person put a `play.standalone` track (allowed on purpose), and an AI that writes project files on disk (`remote.json`, timelines, scripts) is not checked.

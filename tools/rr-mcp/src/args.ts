/** Command line of the bridge (decision 0021 E): MCP server over stdio, or `--call` for shells. */
export type Mode =
  | { kind: 'serve' }
  | { kind: 'call'; method: string; params: unknown }
  | { kind: 'instances' }
  | { kind: 'help' };

export type ParsedArgs =
  { ok: true; mode: Mode; instance: string | undefined } | { ok: false; message: string };

export const USAGE = `rr-mcp: MCP (stdio) bridge to a running Render Riff app

  rr-mcp                                  serve MCP over stdio (what Claude Code / Codex start)
  rr-mcp --call <method> [json-params]    call one method, print the JSON result (exit 1 on error)
  rr-mcp --instances                      list the running apps
  --instance <pid|path>                   choose the app (a pid, or a path inside its worktree / project)
Env RENDER_RIFF_API overrides the discovery directory. The bridge never launches the app
(start one with: npm run dev:bg).`;

export function parseArgs(argv: readonly string[]): ParsedArgs {
  let instance: string | undefined;
  let mode: Mode = { kind: 'serve' };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--instance') {
      const v = argv[++i];
      if (v === undefined) return { ok: false, message: '--instance needs a pid or a path' };
      instance = v;
    } else if (a.startsWith('--instance=')) {
      instance = a.slice('--instance='.length);
    } else if (a === '--call') {
      const method = argv[++i];
      if (method === undefined || method.startsWith('--'))
        return { ok: false, message: '--call needs a method name' };
      let params: unknown;
      const raw = argv[i + 1];
      if (raw !== undefined && !raw.startsWith('--')) {
        i++;
        try {
          params = JSON.parse(raw);
        } catch (e) {
          return { ok: false, message: `params are not valid JSON: ${(e as Error).message}` };
        }
      }
      mode = { kind: 'call', method, params };
    } else if (a === '--instances') {
      mode = { kind: 'instances' };
    } else if (a === '--help' || a === '-h') {
      mode = { kind: 'help' };
    } else {
      rest.push(a);
    }
  }
  if (rest.length > 0) return { ok: false, message: `unexpected argument: ${rest[0]}` };
  return { ok: true, mode, instance };
}

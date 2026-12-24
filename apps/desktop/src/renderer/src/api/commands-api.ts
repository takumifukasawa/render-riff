/**
 * A window's side of the command methods (AI02, decision 0021 C / D / G): the internal
 * `commands.list.window` (this window's commands with effects, args schema, enabled state and the
 * policy's refusal) and `commands.run.window` (policy -> args against the schema -> enabled ->
 * run; the result awaited). Main joins / routes them (main/api/commands-handlers.ts). Registered on
 * both pages' API registries (editor/boot.ts, output/boot.ts). Plain data + functions.
 *
 * Policy (0021 G): effect `output` is refused (`disabled`); effect `relaunch` is refused unless the
 * call says `allowRelaunch`. A relaunching command answers `{relaunch: true}` only once the switch
 * is really going ahead (after its folder browser and questions; R704): it resolves
 * `{relaunch: true}` itself, after waiting a moment so the answer leaves first. A cancelled switch
 * answers a plain result (null), a failed one an error. `enabled` / `run` get source `api` (no
 * focus: the focus-dependent checks do not apply). A command runs inside `runFromApi` (origin.ts), so
 * the timeline documents refuse its edits of tracks on live-output params (S1c).
 */
import {
  API_COMMANDS_INTERNAL,
  API_REFUSED_OUTPUT,
  API_REFUSED_RELAUNCH,
  type ApiCommandInfo,
  type ApiCommandWindow,
  type WindowCommandRunParams,
  type WindowCommandRunResult,
} from '../../../shared/api/methods-commands';
import { createApiError } from '../../../shared/api/protocol';
import { argsProblem } from '../commands/args-schema';
import {
  commandIsEnabled,
  disabledReasonOf,
  findCommand,
  commandChecked,
  listCommands,
  type Command,
  type CommandRegistry,
} from '../commands/registry';
import { runFromApi } from './origin';
import { registerApiHandler, type ApiHandlerRegistry } from 'app-mcp-bridge/window';

/** Why the API refuses `cmd` whatever the state (null = allowed). */
export function apiRefusal(cmd: Pick<Command, 'effects'>, allowRelaunch: boolean): string | null {
  const effects = cmd.effects ?? [];
  if (effects.includes('output')) return API_REFUSED_OUTPUT;
  if (effects.includes('relaunch') && !allowRelaunch) return API_REFUSED_RELAUNCH;
  return null;
}

export function commandInfo(cmd: Command, window: ApiCommandWindow): ApiCommandInfo {
  const enabled = commandIsEnabled(cmd, 'api');
  return {
    id: cmd.id,
    title: cmd.title,
    window,
    enabled,
    disabledReason: enabled ? null : disabledReasonOf(cmd),
    effects: [...(cmd.effects ?? [])],
    args: cmd.args ? cmd.args.schema : null,
    argsOptional: !cmd.args || cmd.args.optional === true,
    refused: apiRefusal(cmd, false),
    checked: commandChecked(cmd),
  };
}

/** This window's commands as `commands.list` shows them. */
export function listCommandInfos(reg: CommandRegistry, window: ApiCommandWindow): ApiCommandInfo[] {
  return listCommands(reg).map((c) => commandInfo(c, window));
}

/** A command's return value as JSON data (undefined / not serializable -> null). */
export function jsonResult(v: unknown): unknown {
  if (v === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(v)) as unknown;
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `commands.run.window`: rejects with ApiErrors (unknownCommand, disabled + reason, invalid + path). */
export async function runCommandFromApi(
  reg: CommandRegistry,
  params: unknown,
): Promise<WindowCommandRunResult> {
  if (!isRecord(params) || typeof params['id'] !== 'string')
    throw createApiError('invalid', 'expected {id, args?, allowRelaunch}', { path: ['id'] });
  const p = params as WindowCommandRunParams;
  const cmd = findCommand(reg, p.id);
  if (!cmd) throw createApiError('unknownCommand', `no command ${p.id}`, { id: p.id });
  const refusal = apiRefusal(cmd, p.allowRelaunch === true);
  if (refusal) throw createApiError('disabled', `${p.id}: ${refusal}`, { reason: refusal });
  const problem = argsProblem(cmd.args, p.args);
  if (problem)
    throw createApiError('invalid', `${p.id}: args ${problem.message}`, {
      path: ['args', ...problem.path],
    });
  if (cmd.enabled && !cmd.enabled(p.args, 'api')) {
    const reason = disabledReasonOf(cmd);
    throw createApiError('disabled', `${p.id}: ${reason}`, { reason });
  }
  const out = await runFromApi(() => cmd.run(p.args, 'api'));
  // R704: a relaunching command answers `{relaunch: true}` once the switch is really going ahead
  // (the command resolves it after its dialogs and questions); a cancelled one is a plain result
  if (cmd.effects?.includes('relaunch') && isRecord(out) && out['relaunch'] === true)
    return { relaunch: true };
  return { result: jsonResult(out) };
}

/** Registers the two internal command methods on a page's API registry. Returns unregister. */
export function registerCommandApiHandlers(
  api: ApiHandlerRegistry,
  reg: CommandRegistry,
  window: ApiCommandWindow,
): () => void {
  const offList = registerApiHandler(api, API_COMMANDS_INTERNAL.list, () =>
    listCommandInfos(reg, window),
  );
  const offRun = registerApiHandler(api, API_COMMANDS_INTERNAL.run, (params) =>
    runCommandFromApi(reg, params),
  );
  return () => {
    offList();
    offRun();
  };
}

/**
 * Main's handlers of the command methods (AI02, decision 0021 C / D): `commands.list` joins both
 * windows' lists (internal `commands.list.window`; a window that is down or slow lists nothing and
 * shows as `down`); `commands.run` routes to the window that owns the id: the one the call names,
 * else the editor, then the output when the editor does not know the id. The windows apply the
 * policy and validate args (renderer/src/api/commands-api.ts). Plain Node, no Electron.
 */
import type { AppRole } from '../../shared/app-windows';
import {
  API_COMMANDS_INTERNAL,
  COMMANDS_RUN_TIMEOUT_MS,
  type ApiCommandInfo,
  type ApiCommandWindow,
  type CommandsListResult,
  type CommandsRunResult,
  type WindowCommandRunParams,
  type WindowCommandRunResult,
} from '../../shared/api/methods-commands';
import { createApiError, isApiError, type ApiError } from '../../shared/api/protocol';
import type { ApiRouter } from './app-router';
import { registerMainApiHandler } from 'app-mcp-bridge/host';

/** How long `commands.list` waits for each window's list. */
export const COMMANDS_LIST_TIMEOUT_MS = 3000;

const WINDOWS: readonly ApiCommandWindow[] = ['editor', 'output'];

async function windowList(r: ApiRouter, role: AppRole): Promise<ApiCommandInfo[] | null> {
  try {
    const list = await r.callWindow(
      role,
      API_COMMANDS_INTERNAL.list,
      null,
      COMMANDS_LIST_TIMEOUT_MS,
    );
    return Array.isArray(list) ? (list as ApiCommandInfo[]) : null;
  } catch {
    return null;
  }
}

export async function listCommandsApi(r: ApiRouter): Promise<CommandsListResult> {
  const [editor, output] = await Promise.all(WINDOWS.map((w) => windowList(r, w)));
  return {
    commands: [...(editor ?? []), ...(output ?? [])],
    windows: { editor: editor ? 'up' : 'down', output: output ? 'up' : 'down' },
  };
}

type RunRequest = {
  id: string;
  args: unknown;
  allowRelaunch: boolean;
  window: ApiCommandWindow | null;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks the params of `commands.run` (`invalid` + `data.path`). `args: null` = no args. */
export function parseRunParams(params: unknown): RunRequest {
  const bad = (path: string[], message: string) => createApiError('invalid', message, { path });
  if (!isRecord(params)) throw bad([], 'params must be an object {id, args?, allowRelaunch?}');
  for (const k of Object.keys(params))
    if (!['id', 'args', 'allowRelaunch', 'window'].includes(k)) throw bad([k], 'unknown property');
  const { id, args, allowRelaunch, window } = params;
  if (typeof id !== 'string' || id === '') throw bad(['id'], 'expected a command id (string)');
  if (allowRelaunch !== undefined && typeof allowRelaunch !== 'boolean')
    throw bad(['allowRelaunch'], 'expected boolean');
  if (window !== undefined && window !== 'editor' && window !== 'output')
    throw bad(['window'], 'expected editor | output');
  return {
    id,
    args: args === null ? undefined : args,
    allowRelaunch: allowRelaunch === true,
    window: window ?? null,
  };
}

const codeOf = (e: unknown) => (isApiError(e) ? e.apiError.code : null);

export async function runCommandApi(r: ApiRouter, params: unknown): Promise<CommandsRunResult> {
  const req = parseRunParams(params);
  const order = req.window ? [req.window] : WINDOWS;
  const call: WindowCommandRunParams = {
    id: req.id,
    ...(req.args === undefined ? {} : { args: req.args }),
    allowRelaunch: req.allowRelaunch,
  };
  let down: ApiError | null = null;
  for (const role of order) {
    try {
      const res = (await r.callWindow(
        role,
        API_COMMANDS_INTERNAL.run,
        call,
        COMMANDS_RUN_TIMEOUT_MS,
      )) as WindowCommandRunResult;
      return { id: req.id, window: role, ...res };
    } catch (e) {
      const code = codeOf(e);
      // try the next window only when this one does not know the id or is down; a refusal, a
      // failure or a timeout of the command itself is the answer
      if (code === 'unknownCommand') continue;
      if (code === 'noEditor' || code === 'noOutput') {
        // the window went away while the command ran: it may have run, never run it elsewhere
        if (isRecord((e as ApiError).apiError.data) && (e as ApiError).apiError.data?.['inFlight'])
          throw e;
        down ??= e as ApiError;
        continue;
      }
      throw e;
    }
  }
  // a window that is down may own the id: say so rather than "unknown"
  if (down) throw down;
  throw createApiError('unknownCommand', `no command ${req.id}`, { id: req.id });
}

export function registerCommandsHandlers(r: ApiRouter): void {
  registerMainApiHandler(r, 'commands.list', () => listCommandsApi(r));
  registerMainApiHandler(r, 'commands.run', (params) => runCommandApi(r, params));
}

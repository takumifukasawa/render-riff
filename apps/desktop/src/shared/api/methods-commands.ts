/**
 * The command methods of the external API (AI02, decision 0021 C / D / G): `commands.list` and
 * `commands.run`, answered by main, which asks each window through the internal methods below (not
 * in the public catalogue). Every command of both windows is listed with its effects and its args
 * schema; `commands.run` goes to the window that owns the id (the editor first: a few commands
 * exist in both windows and the output's pass the request on to the editor).
 *
 * Policy (0021 G): effect `output` is refused (`disabled`), effect `relaunch` too unless the call
 * says `allowRelaunch` (then the answer `{relaunch: true}` comes before the app relaunches). S1c: a
 * command's timeline edit that changes a track on a live-output param is refused too.
 */
import type { ApiWindowState } from './methods-core';
import type { ApiMethodSpec, JsonSchema } from './protocol';

export type ApiCommandEffect = 'relaunch' | 'dialog' | 'output' | 'destructive';

export type ApiCommandWindow = 'editor' | 'output';

/** One command as `commands.list` shows it. */
export type ApiCommandInfo = {
  id: string;
  title: string;
  window: ApiCommandWindow;
  /** Available now (for some value of an enum argument, or without args). */
  enabled: boolean;
  /** Why not (null while enabled). */
  disabledReason: string | null;
  effects: ApiCommandEffect[];
  /** JSON Schema of `args` (null = takes no args). */
  args: JsonSchema | null;
  /** `args` may be omitted. */
  argsOptional: boolean;
  /** Why `commands.run` refuses it whatever the state (policy, 0021 G), else null. */
  refused: string | null;
  /** A toggle's state now (`timeline.toggleRecord`: Record on); null = not a toggle. */
  checked: boolean | null;
};

export type CommandsListResult = {
  commands: ApiCommandInfo[];
  /** A window that is down lists nothing. */
  windows: { editor: ApiWindowState; output: ApiWindowState };
};

export type CommandsRunParams = {
  id: string;
  args?: unknown;
  /** Let a `relaunch` command run (it answers `{relaunch: true}`, then the app relaunches). */
  allowRelaunch?: boolean;
  /** Run it in this window (default: the editor if it has the id, else the output). */
  window?: ApiCommandWindow;
};

/** A window's answer to the internal run (main adds `id` / `window`). */
export type WindowCommandRunResult = { result: unknown } | { relaunch: true };

export type CommandsRunResult = { id: string; window: ApiCommandWindow } & WindowCommandRunResult;

/** The window-side params of the internal run. */
export type WindowCommandRunParams = { id: string; args?: unknown; allowRelaunch: boolean };

/** Internal window methods behind the command methods (main -> window only; both windows). */
export const API_COMMANDS_INTERNAL = {
  list: 'commands.list.window',
  run: 'commands.run.window',
} as const;

/** How long main waits for a command's result (scene open may load a file / ask the user). */
export const COMMANDS_RUN_TIMEOUT_MS = 30_000;

/** The `disabledReason` of a command refused by the policy (0021 G). */
export const API_REFUSED_OUTPUT =
  'refused from the API (decision 0021 G): it changes the live output; rr.status shows that state';
export const API_REFUSED_RELAUNCH =
  'relaunches the app: refused from the API unless the call says allowRelaunch: true';

const EFFECTS_SCHEMA = {
  type: 'array',
  items: { enum: ['relaunch', 'dialog', 'output', 'destructive'] },
} as const;

const WINDOW_SCHEMA = { enum: ['editor', 'output'] } as const;

export const COMMANDS_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'commands.list',
    target: 'main',
    traits: { access: 'read' },
    summary:
      'Every command of both windows: id, title, window, enabled, disabledReason, effects, args schema, checked (the state of a toggle, null = not a toggle).',
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: ['commands', 'windows'],
      properties: {
        commands: {
          type: 'array',
          items: {
            type: 'object',
            required: [
              'id',
              'title',
              'window',
              'enabled',
              'disabledReason',
              'effects',
              'args',
              'argsOptional',
              'refused',
              'checked',
            ],
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              window: WINDOW_SCHEMA,
              enabled: { type: 'boolean' },
              disabledReason: { type: ['string', 'null'] },
              effects: EFFECTS_SCHEMA,
              args: { type: ['object', 'null'] },
              argsOptional: { type: 'boolean' },
              refused: { type: ['string', 'null'] },
              checked: { type: ['boolean', 'null'] },
            },
          },
        },
        windows: {
          type: 'object',
          properties: { editor: { enum: ['up', 'down'] }, output: { enum: ['up', 'down'] } },
        },
      },
    },
  },
  {
    name: 'commands.run',
    target: 'main',
    // worst case of every command; `apiRefusal` still refuses `output` / `relaunch` per command
    traits: { access: 'write', undo: 'none', effects: ['live', 'file'], dynamic: true },
    summary:
      'Run a command by id with args (validated against its schema); returns its result. Effect output is refused; relaunch needs allowRelaunch. A timeline edit (undo / redo too) that changes a param track on panic.mode / play.standalone is refused with disabled (decision 0021 G).',
    params: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', minLength: 1 },
        args: {},
        allowRelaunch: { type: 'boolean' },
        window: WINDOW_SCHEMA,
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['id', 'window'],
      properties: {
        id: { type: 'string' },
        window: WINDOW_SCHEMA,
        result: {},
        relaunch: { const: true },
      },
    },
    timeoutMs: COMMANDS_RUN_TIMEOUT_MS,
  },
];

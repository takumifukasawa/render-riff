import { describe, expect, it } from 'vitest';
import type { AppRole } from '../../shared/app-windows';
import { API_METHODS } from '../../shared/api/methods';
import {
  API_COMMANDS_INTERNAL,
  COMMANDS_RUN_TIMEOUT_MS,
  type ApiCommandInfo,
} from '../../shared/api/methods-commands';
import { createApiError } from '../../shared/api/protocol';
import { listCommandsApi, parseRunParams, registerCommandsHandlers } from './commands-handlers';
import { createApiRouter, routeApiCall } from 'app-mcp-bridge/host';

const info = (id: string, window: 'editor' | 'output'): ApiCommandInfo => ({
  id,
  title: id,
  window,
  enabled: true,
  disabledReason: null,
  effects: [],
  args: null,
  argsOptional: false,
  refused: null,
  checked: null,
});

type Win = {
  ids: string[];
  down?: boolean;
  run?: (params: unknown) => unknown;
};

/** A router whose windows answer from `wins` (down = noEditor / noOutput). */
function routerWith(wins: Record<AppRole, Win>) {
  const calls: { role: AppRole; method: string; params: unknown; timeoutMs?: number }[] = [];
  const r = createApiRouter({
    methods: API_METHODS,
    callWindow: async (role, method, params, timeoutMs) => {
      calls.push({ role, method, params, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
      const w = wins[role];
      if (w.down)
        throw createApiError(role === 'editor' ? 'noEditor' : 'noOutput', `${role} is down`);
      if (method === API_COMMANDS_INTERNAL.list) return w.ids.map((id) => info(id, role));
      if (method === API_COMMANDS_INTERNAL.run) {
        const id = (params as { id: string }).id;
        if (!w.ids.includes(id)) throw createApiError('unknownCommand', `no ${id}`);
        return w.run ? w.run(params) : { result: `${role}:${id}` };
      }
      throw createApiError('unknownMethod', method);
    },
  });
  registerCommandsHandlers(r);
  return { r, calls };
}

const errOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    return (e as { apiError?: unknown }).apiError ?? e;
  }
};

describe('commands.list (AI02)', () => {
  it('joins both windows (editor first) with their window', async () => {
    const { r } = routerWith({
      editor: { ids: ['scene.addCube', 'play.toggle'] },
      output: { ids: ['output.toggleFullscreen', 'play.toggle'] },
    });
    const res = await listCommandsApi(r);
    expect(res.commands.map((c) => `${c.window}:${c.id}`)).toEqual([
      'editor:scene.addCube',
      'editor:play.toggle',
      'output:output.toggleFullscreen',
      'output:play.toggle',
    ]);
    expect(res.windows).toEqual({ editor: 'up', output: 'up' });
  });

  it('a window that is down lists nothing and shows as down', async () => {
    const { r } = routerWith({ editor: { ids: [], down: true }, output: { ids: ['a.b'] } });
    const res = (await routeApiCall(r, 'commands.list', {})) as Awaited<
      ReturnType<typeof listCommandsApi>
    >;
    expect(res.commands.map((c) => c.id)).toEqual(['a.b']);
    expect(res.windows).toEqual({ editor: 'down', output: 'up' });
  });
});

describe('commands.run (AI02): routing', () => {
  it('runs in the editor when it has the id, with the long timeout', async () => {
    const { r, calls } = routerWith({
      editor: { ids: ['play.toggle'] },
      output: { ids: ['play.toggle'] },
    });
    await expect(
      routeApiCall(r, 'commands.run', { id: 'play.toggle', args: { x: 1 } }),
    ).resolves.toEqual({ id: 'play.toggle', window: 'editor', result: 'editor:play.toggle' });
    expect(calls).toEqual([
      {
        role: 'editor',
        method: API_COMMANDS_INTERNAL.run,
        params: { id: 'play.toggle', args: { x: 1 }, allowRelaunch: false },
        timeoutMs: COMMANDS_RUN_TIMEOUT_MS,
      },
    ]);
  });

  it('falls back to the output for an id only it has; `window` picks one', async () => {
    const { r } = routerWith({
      editor: { ids: ['play.toggle'] },
      output: { ids: ['output.toggleFullscreen', 'play.toggle'] },
    });
    expect(await routeApiCall(r, 'commands.run', { id: 'output.toggleFullscreen' })).toMatchObject({
      window: 'output',
    });
    expect(
      await routeApiCall(r, 'commands.run', { id: 'play.toggle', window: 'output' }),
    ).toMatchObject({ window: 'output', result: 'output:play.toggle' });
  });

  it('unknown everywhere -> unknownCommand; a down window that may own it -> noEditor', async () => {
    const both = routerWith({ editor: { ids: [] }, output: { ids: [] } });
    expect(await errOf(routeApiCall(both.r, 'commands.run', { id: 'nope.x' }))).toMatchObject({
      code: 'unknownCommand',
    });
    const down = routerWith({ editor: { ids: [], down: true }, output: { ids: [] } });
    expect(
      await errOf(routeApiCall(down.r, 'commands.run', { id: 'scene.addCube' })),
    ).toMatchObject({ code: 'noEditor' });
  });

  it('an editor that went away mid-command is the answer: the output is not tried (R702 C6)', async () => {
    const { r, calls } = routerWith({
      editor: {
        ids: ['panic.set'],
        run: () => {
          throw createApiError('noEditor', 'editor window went away during x', { inFlight: true });
        },
      },
      output: { ids: ['panic.set'] },
    });
    expect(await errOf(routeApiCall(r, 'commands.run', { id: 'panic.set' }))).toMatchObject({
      code: 'noEditor',
      data: { inFlight: true },
    });
    expect(
      calls.filter((c) => c.role === 'output' && c.method === API_COMMANDS_INTERNAL.run),
    ).toEqual([]);
  });

  it('a refusal of the owning window is the answer (no fallback)', async () => {
    const { r, calls } = routerWith({
      editor: {
        ids: ['panic.set'],
        run: () => {
          throw createApiError('disabled', 'refused', { reason: 'refused from the API' });
        },
      },
      output: { ids: ['panic.set'] },
    });
    expect(await errOf(routeApiCall(r, 'commands.run', { id: 'panic.set' }))).toMatchObject({
      code: 'disabled',
      data: { reason: 'refused from the API' },
    });
    expect(calls.map((c) => c.role)).toEqual(['editor']);
  });

  it('passes allowRelaunch and the relaunch answer through', async () => {
    const { r, calls } = routerWith({
      editor: { ids: ['project.sample'], run: () => ({ relaunch: true }) },
      output: { ids: [] },
    });
    expect(
      await routeApiCall(r, 'commands.run', { id: 'project.sample', allowRelaunch: true }),
    ).toEqual({ id: 'project.sample', window: 'editor', relaunch: true });
    expect(calls[0]!.params).toEqual({ id: 'project.sample', allowRelaunch: true });
  });
});

describe('commands.run params', () => {
  it('invalid params name the path', async () => {
    const bad = async (p: unknown) => {
      try {
        parseRunParams(p);
        return null;
      } catch (e) {
        return (e as { apiError: unknown }).apiError;
      }
    };
    expect(await bad(null)).toMatchObject({ code: 'invalid', data: { path: [] } });
    expect(await bad({})).toMatchObject({ code: 'invalid', data: { path: ['id'] } });
    expect(await bad({ id: 'a', allowRelaunch: 1 })).toMatchObject({
      data: { path: ['allowRelaunch'] },
    });
    expect(await bad({ id: 'a', window: 'main' })).toMatchObject({ data: { path: ['window'] } });
    expect(await bad({ id: 'a', extra: 1 })).toMatchObject({ data: { path: ['extra'] } });
  });
  it('args null = no args', () => {
    expect(parseRunParams({ id: 'a', args: null }).args).toBeUndefined();
  });
});

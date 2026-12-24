import { describe, expect, it, vi } from 'vitest';
import {
  API_COMMANDS_INTERNAL,
  API_REFUSED_OUTPUT,
  API_REFUSED_RELAUNCH,
} from '../../../shared/api/methods-commands';
import { enumArgSchema, objectArgSchema } from '../commands/args-schema';
import { createCommandRegistry, registerCommand } from '../commands/registry';
import {
  apiRefusal,
  jsonResult,
  listCommandInfos,
  registerCommandApiHandlers,
  runCommandFromApi,
} from './commands-api';
import { createApiHandlerRegistry, dispatchApiCall } from 'app-mcp-bridge/window';

function fixture() {
  const reg = createCommandRegistry();
  const added: string[] = [];
  registerCommand(reg, {
    id: 'scene.add',
    title: 'Add entity',
    run: (a) => {
      added.push((a as { kind: string }).kind);
      return { id: 'e-1' };
    },
    args: { schema: objectArgSchema('kind', enumArgSchema(['cube', 'grid'])) },
  });
  registerCommand(reg, {
    id: 'scene.open',
    title: 'Open Scene...',
    run: async (a) => ({ ok: true, name: String(a) }),
    args: { schema: enumArgSchema(['scenes/main.scene.json']) },
  });
  registerCommand(reg, {
    id: 'scene.delete',
    title: 'Delete entity',
    run: () => {},
    enabled: () => false,
    disabledReason: 'Focus the Hierarchy panel',
    effects: ['destructive'],
  });
  registerCommand(reg, {
    id: 'panic.blackout',
    title: 'Panic: Blackout',
    run: () => {},
    effects: ['output'],
  });
  const switched = vi.fn();
  registerCommand(reg, {
    id: 'project.sample',
    title: 'Open the Sample Project',
    run: switched,
    effects: ['relaunch'],
  });
  return { reg, added, switched };
}

const errOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    return (e as { apiError?: unknown }).apiError ?? e;
  }
};

describe('policy (AI02, decision 0021 G)', () => {
  it('output is refused; relaunch only with allowRelaunch', () => {
    expect(apiRefusal({ effects: ['output'] }, true)).toBe(API_REFUSED_OUTPUT);
    expect(apiRefusal({ effects: ['relaunch', 'dialog'] }, false)).toBe(API_REFUSED_RELAUNCH);
    expect(apiRefusal({ effects: ['relaunch'] }, true)).toBeNull();
    expect(apiRefusal({ effects: ['destructive', 'dialog'] }, false)).toBeNull();
    expect(apiRefusal({}, false)).toBeNull();
  });
});

describe('commands.list.window', () => {
  it('lists id, title, window, enabled + reason, effects, args schema, refusal', () => {
    const { reg } = fixture();
    const list = listCommandInfos(reg, 'editor');
    expect(list.map((c) => c.id)).toEqual([
      'scene.add',
      'scene.open',
      'scene.delete',
      'panic.blackout',
      'project.sample',
    ]);
    expect(list[0]).toEqual({
      id: 'scene.add',
      title: 'Add entity',
      window: 'editor',
      enabled: true,
      disabledReason: null,
      effects: [],
      args: objectArgSchema('kind', enumArgSchema(['cube', 'grid'])),
      argsOptional: false,
      refused: null,
      checked: null,
    });
    expect(list[2]).toMatchObject({
      enabled: false,
      disabledReason: 'Focus the Hierarchy panel',
      effects: ['destructive'],
      args: null,
      argsOptional: true,
    });
    expect(list[3]!.refused).toBe(API_REFUSED_OUTPUT);
    expect(list[4]!.refused).toBe(API_REFUSED_RELAUNCH);
  });
});

describe('commands.run.window', () => {
  it('runs with schema-valid args and returns the result (async too)', async () => {
    const { reg, added } = fixture();
    await expect(
      runCommandFromApi(reg, { id: 'scene.add', args: { kind: 'cube' }, allowRelaunch: false }),
    ).resolves.toEqual({ result: { id: 'e-1' } });
    expect(added).toEqual(['cube']);
    await expect(
      runCommandFromApi(reg, {
        id: 'scene.open',
        args: 'scenes/main.scene.json',
        allowRelaunch: false,
      }),
    ).resolves.toEqual({ result: { ok: true, name: 'scenes/main.scene.json' } });
  });

  it('invalid args -> invalid with data.path under args; nothing runs', async () => {
    const { reg, added } = fixture();
    expect(
      await errOf(runCommandFromApi(reg, { id: 'scene.add', args: { kind: 'x' } })),
    ).toMatchObject({ code: 'invalid', data: { path: ['args', 'kind'] } });
    expect(await errOf(runCommandFromApi(reg, { id: 'scene.add' }))).toMatchObject({
      code: 'invalid',
      data: { path: ['args'] },
    });
    expect(
      await errOf(runCommandFromApi(reg, { id: 'panic.blackout', args: 1, allowRelaunch: false })),
    ).toMatchObject({ code: 'disabled' }); // the policy comes first
    expect(added).toEqual([]);
  });

  it('unknown id -> unknownCommand; enabled() false -> disabled + reason', async () => {
    const { reg } = fixture();
    expect(await errOf(runCommandFromApi(reg, { id: 'nope.x' }))).toMatchObject({
      code: 'unknownCommand',
    });
    expect(await errOf(runCommandFromApi(reg, { id: 'scene.delete' }))).toMatchObject({
      code: 'disabled',
      data: { reason: 'Focus the Hierarchy panel' },
    });
  });

  it('output effect -> disabled (refused from the API)', async () => {
    const { reg } = fixture();
    expect(await errOf(runCommandFromApi(reg, { id: 'panic.blackout' }))).toMatchObject({
      code: 'disabled',
      data: { reason: API_REFUSED_OUTPUT },
    });
  });

  it('relaunch: refused without allowRelaunch; {relaunch: true} only when the command says it goes ahead (R704)', async () => {
    const { reg, switched } = fixture();
    expect(await errOf(runCommandFromApi(reg, { id: 'project.sample' }))).toMatchObject({
      code: 'disabled',
      data: { reason: API_REFUSED_RELAUNCH },
    });
    // a cancelled switch (the command resolved nothing) is a plain result, not {relaunch: true}
    await expect(
      runCommandFromApi(reg, { id: 'project.sample', allowRelaunch: true }),
    ).resolves.toEqual({ result: null });
    expect(switched).toHaveBeenCalledTimes(1);
    expect(switched).toHaveBeenCalledWith(undefined, 'api');
    // a switch that goes ahead resolves {relaunch: true}
    switched.mockResolvedValueOnce({ relaunch: true });
    await expect(
      runCommandFromApi(reg, { id: 'project.sample', allowRelaunch: true }),
    ).resolves.toEqual({ relaunch: true });
    // a failed switch is an error
    switched.mockRejectedValueOnce(new Error('project switch failed: no space'));
    expect(
      await errOf(runCommandFromApi(reg, { id: 'project.sample', allowRelaunch: true })),
    ).toBeDefined();
  });

  it('focus-dependent checks do not apply to an API run (R704, F2)', async () => {
    const reg = createCommandRegistry();
    const run = vi.fn(() => 'undone');
    registerCommand(reg, {
      id: 'scene.undo',
      title: 'Undo (scene)',
      run,
      enabled: (_a, source) => source === 'api', // "the code editor has the focus" for every other run
      disabledReason: 'focus outside text fields',
    });
    expect(listCommandInfos(reg, 'editor')[0]).toMatchObject({ enabled: true });
    await expect(runCommandFromApi(reg, { id: 'scene.undo' })).resolves.toEqual({
      result: 'undone',
    });
    expect(reg.commands.get('scene.undo')!.enabled!()).toBe(false);
  });

  it('results become JSON data', () => {
    expect(jsonResult(undefined)).toBeNull();
    expect(jsonResult({ a: 1, f: () => 1 })).toEqual({ a: 1 });
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    expect(jsonResult(cyclic)).toBeNull();
  });

  it('is reachable through the page registry under the internal names', async () => {
    const { reg } = fixture();
    const api = createApiHandlerRegistry('output');
    registerCommandApiHandlers(api, reg, 'output');
    const list = await dispatchApiCall(api, {
      id: 1,
      method: API_COMMANDS_INTERNAL.list,
      params: null,
    });
    expect(list).toMatchObject({ ok: true });
    const run = await dispatchApiCall(api, {
      id: 2,
      method: API_COMMANDS_INTERNAL.run,
      params: { id: 'panic.blackout', allowRelaunch: false },
    });
    expect(run).toMatchObject({ ok: false, error: { code: 'disabled' } });
  });
});

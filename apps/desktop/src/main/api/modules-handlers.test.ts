import { describe, expect, it } from 'vitest';
import { API_METHODS } from '../../shared/api/methods';
import type { ModulesSetAnswer } from '../../shared/api/methods-modules';
import { moduleListOfConfig } from '../module-gate';
import { registerModulesHandlers } from './modules-handlers';
import { createApiRouter, routeApiCall } from 'app-mcp-bridge/host';

function setup(answer: Partial<ModulesSetAnswer> = {}) {
  const calls: unknown[] = [];
  const router = createApiRouter({
    methods: API_METHODS,
    callWindow: async () => null,
  });
  registerModulesHandlers(router, {
    list: async () => moduleListOfConfig(undefined),
    set: async (name, enabled) => {
      calls.push([name, enabled]);
      return { modules: moduleListOfConfig(undefined), changed: true, problem: null, ...answer };
    },
  });
  return { router, calls };
}

describe('modules API handlers (F5-6)', () => {
  it('modules.list answers every module', async () => {
    const r = (await routeApiCall(setup().router, 'modules.list', {})) as {
      modules: { name: string }[];
    };
    expect(r.modules.map((m) => m.name)).toContain('render-riff/midi');
  });
  it('modules.set passes name / enabled and answers the list and changed (not the problem)', async () => {
    const s = setup();
    const r = await routeApiCall(s.router, 'modules.set', {
      name: 'render-riff/midi',
      enabled: false,
    });
    expect(s.calls).toEqual([['render-riff/midi', false]]);
    expect(r).toMatchObject({ changed: true });
    expect(r).not.toHaveProperty('problem');
  });
  it('bad params and an always-on module are invalid; a write failure is internal', async () => {
    const s = setup({ problem: 'disk full', changed: false });
    await expect(routeApiCall(s.router, 'modules.set', { name: 'x' })).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
    await expect(
      routeApiCall(s.router, 'modules.set', { name: 'render-riff', enabled: false }),
    ).rejects.toMatchObject({
      apiError: { code: 'invalid', message: 'render-riff is always on' },
    });
    await expect(
      routeApiCall(s.router, 'modules.set', { name: 'render-riff/midi', enabled: true }),
    ).rejects.toMatchObject({ apiError: { code: 'internal', message: 'project.json: disk full' } });
    expect(s.calls).toEqual([['render-riff/midi', true]]);
  });
});

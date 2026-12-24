// G3-1b: `vfx.call` (the editor's engine request) answers with the same functions as the
// external API's `vfx.*` handlers, and returns an API error as data.
import { describe, expect, it } from 'vitest';
import { effectTemplate, serializeEffectFile } from '@render-riff/vfx';
import { createApiHandlerRegistry, dispatchApiCall } from 'app-mcp-bridge/window';
import { createVfxDocs } from '../../stage3/vfx/vfx-docs';
import { registerOutputVfxHandlers, runVfxCall } from './vfx';

function setup() {
  const disk = new Map<string, string>([
    ['mine.vfx.json', serializeEffectFile(effectTemplate('mine'))],
  ]);
  const load = async (_dir: string, file?: string, fallback?: string) => {
    const t = disk.get(file!) ?? fallback;
    if (t === undefined) throw new Error('ENOENT');
    disk.set(file!, t);
    return t;
  };
  let rev = 0;
  const docs = createVfxDocs({
    sketch: {
      list: async () => [...disk.keys()].sort(),
      load,
      save: async (_dir, text, file) => {
        disk.set(file!, text);
      },
      replace: async (_dir, file, text, expected) => {
        const current = disk.get(file) ?? null;
        if (current !== expected) return { ok: false, current };
        disk.set(file, text);
        return { ok: true };
      },
    },
    rebuild: async () => [{ lane: 'a', revision: ++rev, status: 'applied' }],
    lanesOf: () => ['a'],
    bindings: () => [],
    sample: async (req) => ({ entity: req.entity, req }) as never,
    log: () => {},
  });
  return { docs, disk };
}

const setMax = (value: number) => ({
  name: 'mine',
  ops: [{ op: 'set' as const, path: ['initialize', 'life', 'params', 'max'], value }],
});

describe('G3-1b vfx.call', () => {
  it('answers like the API handlers (get / apply / check / undo / redo / list / blocks / create)', async () => {
    const a = setup();
    const b = setup();
    const api = createApiHandlerRegistry('output');
    registerOutputVfxHandlers(api, () => b.docs);
    const call = (m: string, p: unknown) => runVfxCall(() => a.docs, m, p);
    const viaApi = async (m: string, p: unknown) =>
      (await dispatchApiCall(api, { id: 1, method: `vfx.${m}`, params: p })) as unknown;
    for (const [m, p] of [
      ['get', { name: 'mine' }],
      ['check', setMax(0.5)],
      ['apply', { ...setMax(0.5), label: 'Set life max' }],
      ['get', { name: 'mine' }],
      ['undo', { name: 'mine' }],
      ['redo', { name: 'mine' }],
      ['list', {}],
      ['blocks', {}],
      ['sample', { entity: 'a' }],
      ['sample', { entity: 'a', wait: false, reselect: true }],
      ['sample', {}],
      ['create', { name: 'other', from: 'mine' }],
      ['get', { name: 'other' }],
    ] as const) {
      const r = await call(m, p);
      const reply = (await viaApi(m, p)) as Record<string, unknown>;
      delete reply['id'];
      expect(r, m).toEqual(reply);
    }
    expect(a.disk.get('mine.vfx.json')).toBe(b.disk.get('mine.vfx.json'));
  });

  it('returns the API error as data (code, message, data.path)', async () => {
    const { docs } = setup();
    const r = await runVfxCall(() => docs, 'apply', { name: 'mine', ops: [] });
    expect(r).toMatchObject({ ok: false, error: { code: 'invalid', data: { path: ['ops'] } } });
    expect(await runVfxCall(() => docs, 'undo', { name: 'mine' })).toMatchObject({
      ok: false,
      error: { code: 'invalid', message: expect.stringContaining('nothing to undo') },
    });
  });

  it('VX3b: sample waits and keeps the rows unless told otherwise; a wrong param names its path', async () => {
    const { docs } = setup();
    const call = (p: unknown) => runVfxCall(() => docs, 'sample', p);
    expect(await call({ entity: 'a' })).toMatchObject({
      result: { req: { entity: 'a', reselect: false, wait: true } },
    });
    expect(await call({ entity: 'a', wait: false, reselect: true })).toMatchObject({
      result: { req: { reselect: true, wait: false } },
    });
    for (const [p, path] of [
      [{}, 'entity'],
      [{ entity: 'a', wait: 1 }, 'wait'],
      [{ entity: 'a', reselect: 'yes' }, 'reselect'],
    ] as const)
      expect(await call(p)).toMatchObject({
        ok: false,
        error: { code: 'invalid', data: { path: [path] } },
      });
  });

  it('an unknown method is invalid; no documents yet is noOutput', async () => {
    const { docs } = setup();
    expect(await runVfxCall(() => docs, 'remove', {})).toMatchObject({
      ok: false,
      error: { code: 'invalid', data: { path: ['method'] } },
    });
    expect(await runVfxCall(() => null, 'list', {})).toMatchObject({
      ok: false,
      error: { code: 'noOutput' },
    });
  });
});

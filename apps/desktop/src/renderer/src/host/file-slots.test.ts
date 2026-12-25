import { describe, expect, it } from 'vitest';
import type { CompileRequest, CompileResponse } from '../../../shared/compiler-protocol';
import type { SketchApi } from '../../../shared/preload-api';
import { fakeGpu } from '../engine/testing/fake-gpu';
import type { EditorDiagnostic } from '../editor/diagnostics';
import { renameFileSlot } from './file-slot-rename';
import {
  applyFileSlot,
  createFileSlots,
  pipelineFileSlot,
  retryMissingFileSlot,
  statsFileSlots,
  swapFileSlots,
  syncFileSlots,
  type FileSlotFamily,
} from './file-slots';

const tick = () => new Promise((r) => setTimeout(r, 0));

const family = (fileFirst: boolean): FileSlotFamily => ({
  tag: 'test',
  label: 'test',
  folder: 'shaders',
  limit: 4,
  isFile: (f) => f.endsWith('.glsl'),
  idOf: (f) => `test.${f.slice(0, -5)}`,
  fileOf: (id) => (id.startsWith('test.') ? `${id.slice(5)}.glsl` : null),
  fragmentIdOf: () => 'test',
  displayPath: (f) => `shaders/${f}`,
  overLimitMessage: () => 'too many',
  build: async () => ({}) as GPURenderPipeline,
  fallback: null,
  fileFirst,
  reuseSlots: true,
});

function setup(fileFirst = true) {
  const { device } = fakeGpu();
  const gpu = device as unknown as GPUDevice;
  const disk = new Map<string, string>();
  const applied = new Map<string, string>();
  const userApplied = new Set<string>();
  const diags = new Map<string, readonly EditorDiagnostic[]>();
  const compiled: string[] = [];
  const io = { loads: 0, lists: 0, clock: 0, down: false };
  const sketch = {
    list: async () => (io.lists++, [...disk.keys()]),
    load: async (_folder: string, file: string) => {
      io.loads++;
      const text = disk.get(file);
      if (text === undefined) throw new Error('ENOENT');
      return text;
    },
  } as unknown as SketchApi;
  const slots = createFileSlots(family(fileFirst), {
    device: () => gpu,
    acquire: async () => gpu,
    compile: async (req: CompileRequest) => {
      compiled.push(req.code);
      const result = { ok: true, wgsl: req.code, map: [], diagnostics: [] };
      return {
        sketchPath: req.sketchPath,
        fragmentId: req.fragmentId,
        revision: req.revision,
        result: io.down ? null : result,
        hostError: io.down ? 'compiler is down' : null,
        timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
        wasmLoads: 1,
      } as unknown as CompileResponse;
    },
    onDiagnostics: (id, list) => void diags.set(id, list),
    sketch,
    ready: async () => {},
    hasSource: (id) => applied.has(id) || userApplied.has(id),
    appliedText: (id) => applied.get(id),
    onAutoApplied: (id, text) => void applied.set(id, text),
    onReleased: (id) => void (applied.delete(id), userApplied.delete(id)),
    now: () => io.clock,
  });
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      await tick();
      swapFileSlots(slots);
    }
  };
  return { slots, gpu, disk, applied, userApplied, diags, compiled, io, settle };
}

describe('a missing file (RA2)', () => {
  it('named again and again, it is looked for at most once per second', async () => {
    const t = setup();
    syncFileSlots(t.slots, ['a.glsl']);
    await t.settle();
    expect(t.io).toMatchObject({ loads: 1, lists: 1 });
    for (let i = 0; i < 20; i++) {
      syncFileSlots(t.slots, []);
      syncFileSlots(t.slots, ['a.glsl']);
      expect(t.diags.get('test.a')).toHaveLength(1); // still said
      retryMissingFileSlot(t.slots, 'a.glsl');
      syncFileSlots(t.slots, ['a.glsl']);
      await t.settle();
    }
    expect(t.io).toMatchObject({ loads: 1, lists: 1 });
    t.io.clock = 1000;
    await t.settle();
    await t.settle();
    expect(t.io).toMatchObject({ loads: 2, lists: 2 });
    // nobody named it since: nothing polls
    t.io.clock = 60_000;
    await t.settle();
    expect(t.io.loads).toBe(2);
  });

  it('that appeared since is found, also when it was named again right after the last look', async () => {
    const t = setup();
    syncFileSlots(t.slots, ['a.glsl']);
    await t.settle();
    t.disk.set('a.glsl', 'text');
    syncFileSlots(t.slots, []);
    syncFileSlots(t.slots, ['a.glsl']);
    t.io.clock = 1000;
    await t.settle();
    expect(pipelineFileSlot(t.slots, 'a.glsl', t.gpu)).not.toBeNull();
    expect(t.diags.get('test.a')).toEqual([]);
  });
});

describe('renameFileSlot while the compiler is down (RA2)', () => {
  it.each([true, false])(
    'the text stays the source of the new id and runs once the compiler is back (fileFirst %s)',
    async (fileFirst) => {
      const t = setup(fileFirst);
      const apply = (id: string, text: string) => applyFileSlot(t.slots, id, text);
      t.userApplied.add('test.a');
      const first = apply('test.a', 'draft');
      await t.settle();
      expect((await first)?.status).toBe('applied');
      t.applied.set('test.a', 'draft');
      t.disk.set('b.glsl', 'on disk');
      t.io.down = true;
      const { applied, userApplied, slots } = t;
      const d = { families: [slots], applied, userApplied, named: () => false, apply };
      const renamed = renameFileSlot(d, 'test.a', 'test.b');
      await t.settle();
      expect(await renamed).toBe(true);
      syncFileSlots(slots, ['b.glsl']);
      await t.settle();
      expect([...applied]).toEqual([['test.b', 'draft']]);
      expect(t.diags.get('test.b')).toHaveLength(1);
      expect(t.compiled.length).toBeLessThan(5); // a backoff, not every frame
      t.io.down = false;
      t.io.clock += 60_000;
      await t.settle();
      expect(pipelineFileSlot(slots, 'b.glsl', t.gpu)).not.toBeNull();
      expect(statsFileSlots(slots).files).toHaveLength(1);
      expect(t.compiled.at(-1)).toBe('draft');
      expect(t.diags.get('test.b')).toEqual([]);
    },
  );
});

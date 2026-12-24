import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyDoc, createDocHistory, undoDoc, type DocOp } from '@render-riff/timeline';
import type { EngineCommand, VfxCallReply, VfxCallRequest } from '../host/protocol';
import type { VfxGetResult } from '../../../shared/api/methods-vfx';
import type { StackDoc, StackModuleInfo } from './model';
import {
  applyVfxEdit,
  beginVfxDrag,
  cancelVfxDrag,
  connectVfxStack,
  createVfxStackStore,
  dragVfx,
  editVfxExpr,
  endVfxDrag,
  openVfxEffect,
  paramKey,
  setLinkedVfxStack,
  shownParamValue,
  undoVfxStack,
  vfxStackOps,
  VFX_EXPR_DEBOUNCE_MS,
  type VfxStackDeps,
  type VfxStackStore,
} from './store';

const MODULES: StackModuleInfo[] = [
  {
    module: 'PointEmitter',
    stage: 'emitter',
    doc: '',
    reads: [],
    writes: [],
    params: [{ name: 'rate', type: 'float', doc: '', default: 100 }],
  },
  {
    module: 'SpherePosition',
    stage: 'initialize',
    doc: '',
    reads: [],
    writes: ['position'],
    params: [{ name: 'radius', type: 'float', doc: '', default: 1 }],
    positionSource: true,
  },
  {
    module: 'Drag',
    stage: 'update',
    doc: '',
    reads: [],
    writes: [],
    params: [
      { name: 'k', type: 'float', doc: '', default: 0.5 },
      { name: 'steps', type: 'int', doc: '', default: 2, codegen: true },
    ],
  },
  {
    module: 'Points',
    stage: 'render',
    doc: '',
    reads: [],
    writes: [],
    params: [],
  },
];

const doc = (k = 0.5): StackDoc => ({
  emitter: [{ id: 'emit', module: 'PointEmitter' }],
  initialize: [{ id: 'pos', module: 'SpherePosition' }],
  update: [{ id: 'drag', module: 'Drag', params: { k } }],
  render: [{ id: 'points', module: 'Points' }],
});

const getResult = (d: StackDoc): VfxGetResult => ({
  name: 'fx',
  status: 'ok',
  effect: { capacity: 1000, ...d },
  problems: [],
  lanes: ['e1'],
  canUndo: false,
  canRedo: false,
  modules: [],
});

type Deferred = { resolve: (r: VfxCallReply) => void; reject: (e: Error) => void };

/** A fake output: answers get / blocks at once; applies and checks wait until the test answers them. */
function setup(opts: { holdApply?: boolean; bad?: boolean } = {}) {
  let current = doc();
  const calls: VfxCallRequest[] = [];
  const sent: EngineCommand[] = [];
  const pendingApplies: Deferred[] = [];
  const pendingChecks: { req: VfxCallRequest; d: Deferred }[] = [];
  const call = (req: VfxCallRequest): Promise<VfxCallReply> => {
    calls.push(req);
    if (req.method === 'get')
      return Promise.resolve({
        ok: true,
        result: opts.bad
          ? { ...getResult(current), status: 'bad', effect: undefined, problems: ['x'] }
          : getResult(current),
      });
    if (req.method === 'blocks')
      return Promise.resolve({ ok: true, result: { modules: MODULES, binds: [] } });
    if (req.method === 'check')
      return new Promise((resolve, reject) => pendingChecks.push({ req, d: { resolve, reject } }));
    if (req.method === 'apply' && opts.holdApply)
      return new Promise((resolve, reject) => pendingApplies.push({ resolve, reject }));
    return Promise.resolve({
      ok: true,
      result: {
        status: 'applied',
        revision: 1,
        lanes: [],
        errors: [],
        warnings: [],
        opCount: 1,
      },
    } as VfxCallReply);
  };
  let up = true;
  const s = createVfxStackStore(
    {
      call,
      send: (c) => {
        if (!up) return false;
        sent.push(c);
        return true;
      },
    },
    'w1',
  );
  let shown = true;
  const shownCbs = new Set<() => void>();
  const linkCbs = new Set<(up: boolean) => void>();
  const changedCbs = new Set<(e: { name: string; rev: number }) => void>();
  const deps: VfxStackDeps = {
    isShown: () => shown,
    subscribeShown: (cb) => {
      shownCbs.add(cb);
      return () => void shownCbs.delete(cb);
    },
    subscribeLink: (cb) => {
      linkCbs.add(cb);
      return () => void linkCbs.delete(cb);
    },
    subscribeChanged: (cb) => {
      changedCbs.add(cb);
      return () => void changedCbs.delete(cb);
    },
  };
  return {
    s,
    deps,
    calls,
    sent,
    pendingApplies,
    pendingChecks,
    setDoc: (d: StackDoc) => (current = d),
    setShown: (v: boolean) => {
      shown = v;
      for (const cb of [...shownCbs]) cb();
    },
    link: (next: boolean) => {
      up = next;
      for (const cb of [...linkCbs]) cb(next);
    },
    changed: (name: string) => {
      for (const cb of [...changedCbs]) cb({ name, rev: 2 });
    },
    changedSubscribers: () => changedCbs.size,
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const methods = (calls: VfxCallRequest[]) => calls.map((c) => c.method);

async function ready(t: ReturnType<typeof setup>): Promise<VfxStackStore> {
  connectVfxStack(t.s, t.deps);
  openVfxEffect(t.s, 'fx');
  t.link(true);
  await flush();
  return t.s;
}

describe('vfx stack store: copy, presence and link', () => {
  it('linked and shown: one vfx.get (and the blocks once) gives the local copy', async () => {
    const t = setup();
    const s = await ready(t);
    expect(s.state.status).toBe('ready');
    expect(s.state.doc?.update[0]?.params?.k).toBe(0.5);
    expect(s.state.modules.map((m) => m.module)).toContain('Drag');
    expect(methods(t.calls).filter((m) => m === 'get')).toHaveLength(1);
    expect(methods(t.calls).filter((m) => m === 'blocks')).toHaveLength(1);
  });

  it('hidden: no vfx.changed subscription and no requests; shown again: one vfx.get', async () => {
    const t = setup();
    t.setShown(false);
    connectVfxStack(t.s, t.deps);
    openVfxEffect(t.s, 'fx');
    t.link(true);
    t.changed('fx');
    await flush();
    expect(t.changedSubscribers()).toBe(0);
    expect(t.calls).toHaveLength(0);
    t.setShown(true);
    await flush();
    expect(t.changedSubscribers()).toBe(1);
    expect(methods(t.calls).filter((m) => m === 'get')).toHaveLength(1);
    t.setShown(false);
    expect(t.changedSubscribers()).toBe(0);
  });

  it('vfx.changed for the shown effect refetches; for another effect does nothing', async () => {
    const t = setup();
    const s = await ready(t);
    t.calls.length = 0;
    t.changed('other');
    await flush();
    expect(t.calls).toHaveLength(0);
    t.setDoc(doc(0.9));
    t.changed('fx');
    await flush();
    expect(methods(t.calls)).toEqual(['get']);
    expect(s.state.doc?.update[0]?.params?.k).toBe(0.9);
  });

  it('unlinked: empty state without requests; linked again: refetch (blocks too)', async () => {
    const t = setup();
    const s = await ready(t);
    t.calls.length = 0;
    t.link(false);
    expect(s.state.status).toBe('unlinked');
    expect(s.state.doc).toBeNull();
    t.changed('fx');
    await flush();
    expect(t.calls).toHaveLength(0);
    t.link(true);
    await flush();
    expect(methods(t.calls).sort()).toEqual(['blocks', 'get']);
    expect(s.state.status).toBe('ready');
  });

  it('a bad file: status bad with the problems, no doc', async () => {
    const t = setup({ bad: true });
    const s = await ready(t);
    expect(s.state.status).toBe('bad');
    expect(s.state.doc).toBeNull();
    expect(s.state.get?.problems).toEqual(['x']);
  });
});

describe('vfx stack store: applies', () => {
  it('applies are sent one at a time; a queued edit of the same key keeps only the latest', async () => {
    const t = setup({ holdApply: true });
    const s = await ready(t);
    const ops = vfxStackOps(s);
    const set = (v: number) => ops.setParam(s.state.doc!, 'update', 'drag', 'k', v)!;
    const key = paramKey('update', 'drag', 'k');
    void applyVfxEdit(s, set(0.6), { key, value: 0.6 });
    void applyVfxEdit(s, set(0.7), { key, value: 0.7 });
    void applyVfxEdit(s, set(0.8), { key, value: 0.8 });
    await flush();
    const applies = () => t.calls.filter((c) => c.method === 'apply');
    expect(applies()).toHaveLength(1);
    expect(shownParamValue(s, 'update', 'drag', 'k')).toBe(0.8);
    t.pendingApplies[0]!.resolve({
      ok: true,
      result: { status: 'applied', revision: 1, lanes: [], errors: [], warnings: [], opCount: 1 },
    });
    await flush();
    expect(applies()).toHaveLength(2);
    expect(JSON.stringify(applies()[1]!.params)).toContain('0.8');
  });

  it('a failed apply drops the held value and keeps the errors', async () => {
    const t = setup({ holdApply: true });
    const s = await ready(t);
    const edit = vfxStackOps(s).setParam(s.state.doc!, 'update', 'drag', 'k', 3)!;
    const done = applyVfxEdit(s, edit, { key: paramKey('update', 'drag', 'k'), value: 3 });
    await flush();
    expect(shownParamValue(s, 'update', 'drag', 'k')).toBe(3);
    t.pendingApplies[0]!.resolve({
      ok: false,
      error: { code: 'invalid', message: 'update.drag.params.k: bad', data: { path: [] } },
    });
    expect(await done).toBe(false);
    expect(shownParamValue(s, 'update', 'drag', 'k')).toBe(0.5);
    expect(s.state.errors).toEqual(['update.drag.params.k: bad']);
  });

  it('a link drop fails the apply in flight and forgets the queued ones', async () => {
    const t = setup({ holdApply: true });
    const s = await ready(t);
    const ops = vfxStackOps(s);
    const a = applyVfxEdit(s, ops.toggleEnabled(s.state.doc!, 'update', 'drag', false)!);
    const b = applyVfxEdit(s, ops.setParam(s.state.doc!, 'update', 'drag', 'k', 1)!);
    await flush();
    t.link(false);
    t.pendingApplies[0]!.reject(new Error('engine connection reset'));
    expect(await a).toBe(false);
    expect(await b).toBe(false);
    expect(t.calls.filter((c) => c.method === 'apply')).toHaveLength(1);
  });
});

describe('VX3b2: edits made when they are sent; refusals', () => {
  /** An output that holds the document, applies the ops as `vfx.apply` does and keeps a history. */
  function output() {
    const docs: Record<string, StackDoc> = { fx: bare(), other: doc() };
    const history: string[] = [];
    const held: (() => void)[] = [];
    const call = async (req: VfxCallRequest): Promise<VfxCallReply> => {
      if (req.method === 'blocks')
        return { ok: true, result: { modules: MODULES, binds: [] } } as VfxCallReply;
      if (req.method === 'get')
        return {
          ok: true,
          result: { ...getResult(docs[req.params.name]!), name: req.params.name },
        };
      if (req.method !== 'apply') throw new Error(req.method);
      await new Promise<void>((go) => held.push(go));
      const { name, ops, label } = req.params;
      const h = createDocHistory({ doc: structuredClone(docs[name]!) as unknown });
      const r = applyDoc(h, ops as DocOp[], label ?? '');
      if (!r.ok) return { ok: false, error: { code: 'invalid', message: JSON.stringify(r.error) } };
      docs[name] = h.doc as StackDoc;
      history.push(label!);
      return {
        ok: true,
        result: { status: 'applied', revision: 1, lanes: [], errors: [], warnings: [], opCount: 1 },
      };
    };
    const s = createVfxStackStore({ call, send: () => true });
    s.shown = true;
    setLinkedVfxStack(s, true);
    openVfxEffect(s, 'fx');
    const settle = async () => {
      for (let i = 0; i < 40; i++) {
        held.splice(0).forEach((go) => go());
        await flush();
      }
    };
    return { s, docs, history, settle };
  }
  /** Two effects with the same module ids, each with its history; `refuse` = the next applies. */
  function twoEffects() {
    const h = { fx: createDocHistory({ doc: doc() }), other: createDocHistory({ doc: doc() }) };
    const held: (() => void)[] = [];
    const log: string[] = [];
    const ctl = { refuse: false, warnings: [] as string[] };
    const console: string[] = [];
    const call = async (req: VfxCallRequest): Promise<VfxCallReply> => {
      if (req.method === 'blocks')
        return { ok: true, result: { modules: MODULES, binds: [] } } as VfxCallReply;
      const name = (req.params as { name: 'fx' | 'other' }).name;
      if (req.method === 'get')
        return { ok: true, result: { ...getResult(h[name].doc as StackDoc), name } };
      await new Promise<void>((go) => held.push(go));
      if (ctl.refuse) return { ok: false, error: { code: 'invalid', message: `${name} refused` } };
      if (req.method === 'undo') {
        undoDoc(h[name]);
        log.push(`undo ${name}`);
      } else if (req.method === 'apply') {
        expect(applyDoc(h[name], req.params.ops as DocOp[], req.params.label ?? '').ok).toBe(true);
        log.push(`${name} ${req.params.label}`);
      } else throw new Error(req.method);
      const { warnings } = ctl;
      return {
        ok: true,
        result: { status: 'applied', revision: 1, lanes: [], errors: [], warnings, opCount: 1 },
      };
    };
    const s = createVfxStackStore({ call, send: () => true, warn: (m) => console.push(m) });
    s.shown = true;
    setLinkedVfxStack(s, true);
    openVfxEffect(s, 'fx');
    const settle = async () => {
      for (let i = 0; i < 40; i++) {
        held.splice(0).forEach((go) => go());
        await flush();
      }
    };
    const k = (name: 'fx' | 'other') => (h[name].doc as StackDoc).update[0]!.params!['k'];
    return { s, log, ctl, console, settle, k };
  }
  const drag = (s: VfxStackStore, ...values: number[]) => {
    beginVfxDrag(s, 'update', 'drag', 'k');
    for (const v of values) dragVfx(s, v);
    return endVfxDrag(s);
  };

  it('C1: an edit does not replace a waiting one of another effect with the same ids', async () => {
    const t = twoEffects();
    await flush();
    void set(t.s, 'steps', 1);
    void set(t.s, 'k', 2);
    openVfxEffect(t.s, 'other');
    await flush();
    const last = set(t.s, 'k', 9);
    await t.settle();
    expect(await last).toBe(true);
    expect([t.k('fx'), t.k('other')]).toEqual([2, 9]);
  });

  it('C2: an edit made after an undo is applied after it; a run of one field is still one apply', async () => {
    const t = twoEffects();
    await flush();
    void set(t.s, 'steps', 1);
    void set(t.s, 'k', 2);
    void undoVfxStack(t.s);
    void set(t.s, 'k', 3);
    void set(t.s, 'k', 4);
    await t.settle();
    expect(t.log).toEqual(['fx Set drag.steps', 'fx Set drag.k', 'undo fx', 'fx Set drag.k']);
    expect(t.k('fx')).toBe(4);
  });

  it("C3: a drag back to the file's value is sent while an edit of the field is on its way", async () => {
    for (const before of [0, 1]) {
      const t = twoEffects();
      await flush();
      // in flight, or waiting behind another field's edit
      if (before) void set(t.s, 'steps', 1);
      void drag(t.s, 2);
      await flush();
      void drag(t.s, 1, 0.5);
      await t.settle();
      expect(t.k('fx')).toBe(0.5);
      expect(shownParamValue(t.s, 'update', 'drag', 'k')).toBe(0.5);
      expect(t.s.state.held).toEqual({});
    }
  });

  it('C3: a press without a move sends nothing; nor does another field on its way', async () => {
    const t = twoEffects();
    await flush();
    void set(t.s, 'k', 2);
    void drag(t.s);
    await t.settle();
    expect(t.k('fx')).toBe(2);
    void set(t.s, 'steps', 3);
    void drag(t.s, 7, 2);
    await t.settle();
    expect(t.log).toEqual(['fx Set drag.k', 'fx Set drag.steps']);
  });

  it('C4: a failed edit of an effect no longer shown is said with its name, not as an error here', async () => {
    const t = twoEffects();
    await flush();
    void set(t.s, 'steps', 1);
    const lost = set(t.s, 'k', 2);
    openVfxEffect(t.s, 'other');
    await flush();
    t.ctl.refuse = true;
    await t.settle();
    expect(await lost).toBe(false);
    const text = 'fx: edit not applied: fx refused';
    expect(t.s.state).toMatchObject({ name: 'other', notice: text, errors: [], refused: null });
    expect(t.console.at(-1)).toBe(text);
    // the next edit of the shown effect is judged on its own
    t.ctl.refuse = false;
    void set(t.s, 'k', 3);
    await t.settle();
    expect(t.s.state.notice).toBeNull();
  });

  it('C4: the errors of the shown effect stay when an edit of another one ends', async () => {
    for (const refuse of [true, false]) {
      const t = twoEffects();
      await flush();
      void set(t.s, 'k', 2);
      await flush();
      openVfxEffect(t.s, 'other');
      await flush();
      const own = { errors: ['update.drag.k: no'], refused: 'apply' as const };
      t.s.state = { ...t.s.state, ...own, notice: own.errors[0]! };
      t.ctl.refuse = refuse;
      await t.settle();
      expect(t.s.state).toMatchObject(own);
    }
  });

  it('S1 / S2: the warnings of an applied step stay until the next one', async () => {
    const t = twoEffects();
    await flush();
    t.ctl.warnings = ['MIDI slot 0: gone'];
    void set(t.s, 'k', 2);
    await t.settle();
    expect(t.s.state).toMatchObject({ warnings: t.ctl.warnings, notice: null, errors: [] });
    t.ctl.warnings = [];
    void set(t.s, 'k', 3);
    await t.settle();
    expect(t.s.state.warnings).toEqual([]);
  });

  const bare = (): StackDoc => ({ ...doc(), update: [{ id: 'drag', module: 'Drag' }] });
  const set = (s: VfxStackStore, param: string, value: number) =>
    applyVfxEdit(s, vfxStackOps(s).setParam(s.state.doc!, 'update', 'drag', param, value), {
      key: paramKey('update', 'drag', param),
      value,
    });

  it('two quick edits of a module without `params` both apply, one undo step each', async () => {
    const t = output();
    await flush();
    const both = [set(t.s, 'k', 1), set(t.s, 'j', 2)];
    await t.settle();
    expect(await Promise.all(both)).toEqual([true, true]);
    expect(t.docs.fx!.update[0]!.params).toEqual({ k: 1, j: 2 });
    expect(t.history).toEqual(['Set drag.k', 'Set drag.j']);
  });

  it('also when the panel is hidden or shows another effect before the second is sent', async () => {
    for (const leave of [
      (s: VfxStackStore) => void (s.shown = false),
      (s: VfxStackStore) => openVfxEffect(s, 'other'),
    ]) {
      const t = output();
      await flush();
      void set(t.s, 'k', 1);
      void set(t.s, 'j', 2);
      leave(t.s);
      await t.settle();
      expect(t.docs.fx!.update[0]!.params).toEqual({ k: 1, j: 2 });
      expect(t.docs.other).toEqual(doc());
    }
  });

  it('two quick toggles end where they began; a second removal has nothing to do', async () => {
    const t = output();
    await flush();
    const o = vfxStackOps(t.s);
    const d = t.s.state.doc!;
    void applyVfxEdit(t.s, o.toggleEnabled(d, 'update', 'drag'));
    void applyVfxEdit(t.s, o.toggleEnabled(d, 'update', 'drag'));
    await t.settle();
    expect(t.docs.fx!.update[0]!.enabled).toBe(true);
    void applyVfxEdit(t.s, o.removeModule(d, 'update', 'drag'));
    const again = applyVfxEdit(t.s, o.removeModule(d, 'update', 'drag'));
    const late = set(t.s, 'k', 3);
    await t.settle();
    expect(await again).toBe(false);
    expect(await late).toBe(false);
    expect(t.docs.fx!.update).toEqual([]);
    expect(t.s.state).toMatchObject({ refused: 'apply', held: {} });
    expect(t.s.state.notice).toMatch(/no longer in the effect/);
  });

  it('a refused edit is marked as such until the next step; a failed rebuild is not', async () => {
    const t = setup({ holdApply: true });
    const s = await ready(t);
    const edit = () => vfxStackOps(s).setParam(s.state.doc!, 'update', 'drag', 'k', 3);
    const answer = async (r: VfxCallReply) => {
      const done = applyVfxEdit(s, edit());
      await flush();
      t.pendingApplies.shift()!.resolve(r);
      await done;
    };
    const step = { revision: 1, lanes: [], warnings: [], opCount: 1 };
    await answer({ ok: false, error: { code: 'invalid', message: 'no' } });
    expect(s.state.refused).toBe('apply');
    await answer({
      ok: true,
      result: { ...step, status: 'failed', stage: 'build', errors: ['kernel'] },
    });
    expect(s.state).toMatchObject({ refused: null, errors: ['kernel'] });
    await answer({
      ok: true,
      result: { ...step, status: 'failed', stage: 'validate', errors: ['a', 'b'] },
    });
    expect(s.state).toMatchObject({ refused: 'apply', errors: ['a', 'b'] });
    await answer({ ok: false, error: { code: 'invalid', message: 'no' } });
    await answer({ ok: true, result: { ...step, status: 'applied', errors: [] } });
    expect(s.state).toMatchObject({ refused: null, notice: null });
  });
});

const endOf = (param: string) => ({
  type: 'vfx.previewEnd',
  name: 'fx',
  restore: true,
  client: 'w1',
  module: 'drag',
  param,
});

describe('vfx stack store: drag preview', () => {
  it('G-R1 F10: a link that drops and comes back during a drag restores the previewed lanes', async () => {
    const t = setup();
    const s = await ready(t);
    beginVfxDrag(s, 'update', 'drag', 'k');
    dragVfx(s, 2);
    t.link(false); // the restore cannot be sent now
    expect(t.sent.some((c) => c.type === 'vfx.previewEnd')).toBe(false);
    t.link(true);
    expect(t.sent.at(-1)).toEqual(endOf('k'));
    await flush();
    expect(s.drag).toBeNull();
    expect(t.sent.filter((c) => c.type === 'vfx.previewEnd')).toHaveLength(1);
  });

  it('G-R1 F10: a new link during a drag restores at once', async () => {
    const t = setup();
    const s = await ready(t);
    beginVfxDrag(s, 'update', 'drag', 'k');
    dragVfx(s, 2);
    t.link(true);
    expect(t.sent.at(-1)).toEqual(endOf('k'));
  });

  it('no apply during a drag and exactly one on release', async () => {
    const t = setup();
    const s = await ready(t);
    expect(beginVfxDrag(s, 'update', 'drag', 'k')).toBe(true);
    dragVfx(s, 0.6);
    dragVfx(s, 0.7);
    dragVfx(s, 0.75);
    await flush();
    expect(t.calls.filter((c) => c.method === 'apply')).toHaveLength(0);
    expect(t.sent).toEqual([
      { type: 'vfx.preview', name: 'fx', module: 'drag', param: 'k', value: 0.6, client: 'w1' },
      { type: 'vfx.preview', name: 'fx', module: 'drag', param: 'k', value: 0.7, client: 'w1' },
      { type: 'vfx.preview', name: 'fx', module: 'drag', param: 'k', value: 0.75, client: 'w1' },
    ]);
    expect(shownParamValue(s, 'update', 'drag', 'k')).toBe(0.75);
    await endVfxDrag(s);
    const applies = t.calls.filter((c) => c.method === 'apply');
    expect(applies).toHaveLength(1);
    expect(applies[0]!.params).toMatchObject({
      name: 'fx',
      ops: [{ op: 'set', path: ['update', 'drag', 'params', 'k'], value: 0.75 }],
    });
    // G-R1 F2: the apply that ended the drag forgets this drag's kept values (no restore)
    expect(t.sent.at(-1)).toEqual({ ...endOf('k'), restore: false });
  });

  it('released at the file value: no apply, previewEnd restore', async () => {
    const t = setup();
    const s = await ready(t);
    beginVfxDrag(s, 'update', 'drag', 'k');
    dragVfx(s, 0.9);
    dragVfx(s, 0.5);
    await endVfxDrag(s);
    expect(t.calls.filter((c) => c.method === 'apply')).toHaveLength(0);
    expect(t.sent.at(-1)).toEqual(endOf('k'));
    expect(s.state.held).toEqual({});
  });

  it('Esc: previewEnd restore, no apply, the field shows the file value', async () => {
    const t = setup();
    const s = await ready(t);
    beginVfxDrag(s, 'update', 'drag', 'k');
    dragVfx(s, 2);
    cancelVfxDrag(s);
    await flush();
    expect(t.calls.filter((c) => c.method === 'apply')).toHaveLength(0);
    expect(t.sent.at(-1)).toEqual(endOf('k'));
    expect(shownParamValue(s, 'update', 'drag', 'k')).toBe(0.5);
  });

  it('VO1: a drag of several params (a colour): each previewed, one apply, Esc restores all', async () => {
    const t = setup();
    const s = await ready(t);
    const drag = () => {
      expect(beginVfxDrag(s, 'update', 'drag', ['k', 'steps'], 'pair')).toBe(true);
      s.drag!.live = true; // `steps` is codegen: only its values matter here
      dragVfx(s, [0.6, 3]);
      dragVfx(s, [0.7, 4]);
    };
    drag();
    expect(t.sent.map((c) => [c.type, (c as { param: string }).param])).toEqual([
      ['vfx.preview', 'k'],
      ['vfx.preview', 'steps'],
      ['vfx.preview', 'k'],
      ['vfx.preview', 'steps'],
    ]);
    cancelVfxDrag(s);
    expect(t.sent.slice(-2)).toEqual([endOf('k'), endOf('steps')]);
    expect(s.state.held).toEqual({});
    drag();
    await endVfxDrag(s);
    const applies = t.calls.filter((c) => c.method === 'apply');
    expect(applies).toHaveLength(1);
    expect(applies[0]!.params).toMatchObject({
      label: 'Set drag.pair',
      ops: [
        { op: 'set', path: ['update', 'drag', 'params', 'k'], value: 0.7 },
        { op: 'set', path: ['update', 'drag', 'params', 'steps'], value: 4 },
      ],
    });
    expect(t.sent.slice(-2)).toEqual([
      { ...endOf('k'), restore: false },
      { ...endOf('steps'), restore: false },
    ]);
    expect(s.state.held).toEqual({});
  });

  it('a codegen param: no preview while dragging, one apply on release', async () => {
    const t = setup();
    const s = await ready(t);
    beginVfxDrag(s, 'update', 'drag', 'steps');
    dragVfx(s, 3);
    dragVfx(s, 4);
    await endVfxDrag(s);
    expect(t.sent).toEqual([]);
    expect(t.calls.filter((c) => c.method === 'apply')).toHaveLength(1);
  });
});

describe('vfx stack store: expressions', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('typing debounces into one vfx.check; a stale reply is ignored', async () => {
    const t = setup();
    const s = await ready(t);
    editVfxExpr(s, 'update', 'drag', 'k', 'sin(');
    editVfxExpr(s, 'update', 'drag', 'k', 'sin(t');
    vi.advanceTimersByTime(VFX_EXPR_DEBOUNCE_MS - 1);
    expect(t.pendingChecks).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(t.pendingChecks).toHaveLength(1);
    expect(t.pendingChecks[0]!.req.params).toMatchObject({
      name: 'fx',
      ops: [{ op: 'set', path: ['update', 'drag', 'params', 'k'], value: { expr: 'sin(t' } }],
    });
    editVfxExpr(s, 'update', 'drag', 'k', 'sin(t)');
    vi.advanceTimersByTime(VFX_EXPR_DEBOUNCE_MS);
    t.pendingChecks[1]!.d.resolve({ ok: true, result: { ok: true, errors: [], warnings: [] } });
    await flush();
    t.pendingChecks[0]!.d.resolve({
      ok: true,
      result: { ok: false, errors: ['update.drag.k:6: )'], warnings: [] },
    });
    await flush();
    expect(s.state.exprCheck).toMatchObject({ text: 'sin(t)', ok: true, errors: [] });
    expect(t.calls.filter((c) => c.method === 'apply')).toHaveLength(0);
  });

  it('hidden: a pending check is not sent', async () => {
    const t = setup();
    const s = await ready(t);
    editVfxExpr(s, 'update', 'drag', 'k', 'sin(');
    t.setShown(false);
    vi.advanceTimersByTime(VFX_EXPR_DEBOUNCE_MS * 2);
    expect(t.pendingChecks).toHaveLength(0);
    expect(s.state.exprCheck).toBeNull();
  });
});

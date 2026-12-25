import { describe, expect, it } from 'vitest';
import type { DocOp } from '@render-riff/timeline';
import type { DocStepResult } from '../../../shared/api/doc-schemas';
import type { DocCallReply } from '../host/protocol';
import {
  applyDocEdit,
  beginDocDrag,
  cancelDocDrag,
  connectDocEdit,
  createDocEditStore,
  endDocDrag,
  idleDocEdit,
  moveDocDrag,
  openDocEdit,
  shownDocValue,
  stepDocEdit,
  type DocEdit,
  type DocValue,
} from './store';

type Copy = { status: 'ok' | 'bad'; problems: string[]; values: Record<string, DocValue> };
type Sent = {
  what: string;
  resolve: (r?: DocCallReply<DocStepResult>) => void;
  reject: (e: Error) => void;
};

const DONE: DocStepResult = { status: 'applied', revision: 1, errors: [], warnings: [] };
const refusal = (message: string): DocCallReply<never> => ({
  ok: false,
  error: { code: 'invalid', message },
});
const edit = (field: string, value: DocValue): DocEdit<Copy> => ({
  field,
  value,
  label: `Set ${field}`,
  ops: ({ values }) =>
    field in values ? [{ op: 'set', path: ['values', field], value } as DocOp] : null,
});
const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** A fake output: `get` answers at once, an edit or a step waits until the test answers it. */
function setup() {
  const files: Record<string, Copy> = {
    a: { status: 'ok', problems: [], values: { rough: 0.5, tint: [1, 0, 0] } },
    b: { status: 'ok', problems: [], values: { rough: 0.1 } },
  };
  const undone: (() => void)[] = [];
  const sent: Sent[] = [];
  const gets: string[] = [];
  const previews: string[] = [];
  const warned: string[] = [];
  /** `run` = what the output does when the edit succeeds. */
  const wait = (what: string, run: () => void) =>
    new Promise<DocCallReply<DocStepResult>>((resolve, reject) =>
      sent.push({
        what,
        reject,
        resolve: (r = { ok: true, result: DONE }) => {
          if (r.ok && (r.result.status !== 'failed' || r.result.stage === 'build')) run();
          resolve(r);
        },
      }),
    );
  const say = (what: string) => (d: { field: string; from: DocValue; value: DocValue }) =>
    void previews.push(`${what} ${d.field} ${String(what === 'cancel' ? d.from : d.value)}`);
  const s = createDocEditStore<Copy>(
    { read: (c, field) => c.values[field], edit },
    {
      get: async (name) => {
        gets.push(name);
        const f = files[name];
        return f ? { ok: true, result: structuredClone(f) } : refusal(`no material "${name}"`);
      },
      apply: (name, ops) => {
        const { path, value } = ops[0] as unknown as { path: string[]; value: DocValue };
        const field = path[1]!;
        return wait(`${name}.${field}=${String(value)}`, () => {
          const was = files[name]!.values[field]!;
          undone.push(() => void (files[name]!.values[field] = was));
          files[name]!.values[field] = value;
        });
      },
      undo: (name) => wait(`${name} undo`, () => undone.pop()?.()),
      redo: (name) => wait(`${name} redo`, () => {}),
      warn: (m) => void warned.push(m),
    },
    { begin: say('begin'), move: say('move'), end: say('end'), cancel: say('cancel') },
  );
  let shown = true;
  const on = {
    shown: new Set<() => void>(),
    link: new Set<(up: boolean) => void>(),
    changed: new Set<(e: { name: string }) => void>(),
  };
  const sub =
    <T>(set: Set<T>) =>
    (cb: T) => {
      set.add(cb);
      return () => void set.delete(cb);
    };
  const off = connectDocEdit(s, {
    isShown: () => shown,
    subscribeShown: sub(on.shown),
    subscribeLink: sub(on.link),
    subscribeChanged: sub(on.changed),
  });
  return {
    s,
    files,
    sent,
    gets,
    previews,
    warned,
    on,
    off,
    show: (v: boolean) => {
      shown = v;
      for (const cb of [...on.shown]) cb();
    },
    link: (up: boolean) => {
      for (const cb of [...on.link]) cb(up);
    },
    changed: (name: string) => {
      for (const cb of [...on.changed]) cb({ name });
    },
    rough: () => shownDocValue(s, 'rough'),
    what: () => sent.map((x) => x.what),
    /** Answer edit `i`. */
    answer: async (i: number, r?: DocCallReply<DocStepResult>) => {
      sent[i]!.resolve(r);
      await tick();
    },
  };
}

async function ready() {
  const t = setup();
  openDocEdit(t.s, 'a');
  t.link(true);
  await tick();
  expect(t.s.state.status).toBe('ready');
  t.gets.length = 0;
  return t;
}

describe('idleDocEdit (M4R)', () => {
  it('waits for the edits on their way, also those of a document no longer shown', async () => {
    const t = await ready();
    await idleDocEdit(t.s);
    void applyDocEdit(t.s, edit('rough', 0.6));
    void applyDocEdit(t.s, edit('tint', [0, 1, 0]));
    openDocEdit(t.s, 'b');
    let idle = false;
    void idleDocEdit(t.s).then(() => (idle = true));
    await tick();
    await t.answer(0);
    expect(idle).toBe(false);
    await t.answer(1);
    expect(idle).toBe(true);
    t.off();
  });
});

describe('document edit store: the copy (M3b)', () => {
  it('an outside edit reaches the shown copy; one of another document asks nothing', async () => {
    const t = await ready();
    t.files['a']!.values['rough'] = 0.9;
    t.changed('b');
    await tick();
    expect(t.gets).toEqual([]);
    expect(t.rough()).toBe(0.5);
    t.changed('a');
    await tick();
    expect(t.gets).toEqual(['a']);
    expect(t.rough()).toBe(0.9);
  });

  it('hidden: no subscription and no request; shown again: one get', async () => {
    const t = await ready();
    t.show(false);
    expect(t.on.changed.size).toBe(0);
    t.link(false);
    t.link(true);
    openDocEdit(t.s, 'b');
    await tick();
    expect(t.gets).toEqual([]);
    t.show(true);
    await tick();
    expect(t.gets).toEqual(['b']);
    expect(t.rough()).toBe(0.1);
    t.off();
    expect([t.on.changed.size, t.on.link.size, t.on.shown.size]).toEqual([0, 0, 0]);
  });

  it('link down: nothing shown, nothing sent; up: read again', async () => {
    const t = await ready();
    t.link(false);
    expect(t.s.state).toMatchObject({ status: 'unlinked', copy: null, notice: null });
    expect(await applyDocEdit(t.s, edit('rough', 1))).toBe(false);
    expect(beginDocDrag(t.s, 'rough', 0.5)).toBe(false);
    expect(t.sent).toEqual([]);
    t.link(true);
    await tick();
    expect(t.gets).toEqual(['a']);
    expect(t.s.state.status).toBe('ready');
  });

  it('a file that is gone, then invalid, then right again', async () => {
    const t = await ready();
    const file = t.files['a']!;
    delete t.files['a'];
    t.changed('a');
    await tick();
    expect(t.s.state).toMatchObject({ status: 'error', copy: null, notice: 'no material "a"' });
    t.files['a'] = { status: 'bad', problems: ['line 1'], values: {} };
    t.changed('a');
    await tick();
    expect(t.s.state.status).toBe('bad');
    expect(await applyDocEdit(t.s, edit('rough', 1))).toBe(false);
    expect(t.s.state).toMatchObject({ notice: 'line 1', refused: 'apply' });
    expect(t.sent).toEqual([]);
    t.files['a'] = file;
    t.changed('a');
    await tick();
    expect(t.s.state.status).toBe('ready');
  });
});

describe('document edit store: edits (M3b)', () => {
  it('go one at a time in order; a waiting one is replaced by a newer one of its field', async () => {
    const t = await ready();
    const ends = [0.6, 0.7, 0.8].map((v) => applyDocEdit(t.s, edit('rough', v)));
    void applyDocEdit(t.s, edit('tint', [0, 1, 0]));
    await tick();
    expect(t.what()).toEqual(['a.rough=0.6']);
    expect(t.rough()).toBe(0.8);
    await t.answer(0);
    expect(t.rough()).toBe(0.8); // the file has 0.6 now
    expect(t.what()).toEqual(['a.rough=0.6', 'a.rough=0.8']);
    await t.answer(1);
    await t.answer(2);
    expect(t.what()[2]).toBe('a.tint=0,1,0');
    expect(await Promise.all(ends)).toEqual([true, true, true]);
    expect(t.s.state).toMatchObject({ busy: false, held: {} });
    expect(t.rough()).toBe(0.8);
  });

  it('an edit never overtakes an undo: only the last one waiting is replaced', async () => {
    const t = await ready();
    void applyDocEdit(t.s, edit('rough', 0.6));
    void applyDocEdit(t.s, edit('rough', 0.7));
    void stepDocEdit(t.s, 'undo');
    void applyDocEdit(t.s, edit('rough', 0.8));
    void applyDocEdit(t.s, edit('rough', 0.9));
    await tick();
    for (let i = 0; i < 4; i++) await t.answer(i);
    expect(t.what()).toEqual(['a.rough=0.6', 'a.rough=0.7', 'a undo', 'a.rough=0.9']);
    expect(t.rough()).toBe(0.9);
  });

  it('a refused edit puts the file value back and says why; the next success clears it', async () => {
    const t = await ready();
    const end = applyDocEdit(t.s, edit('rough', 3));
    await tick();
    expect(t.rough()).toBe(3);
    await t.answer(0, refusal('rough: at most 1'));
    expect(await end).toBe(false);
    expect(t.rough()).toBe(0.5);
    expect(t.s.state).toMatchObject({
      notice: 'rough: at most 1',
      errors: ['rough: at most 1'],
      refused: 'apply',
    });
    const next = applyDocEdit(t.s, edit('rough', 1));
    await tick();
    await t.answer(1);
    expect(await next).toBe(true);
    expect(t.s.state).toMatchObject({ notice: null, errors: [], refused: null });
  });

  it('failed at validate = not written; at build = the file holds it, with a notice', async () => {
    const t = await ready();
    const failed = (stage: 'validate' | 'build'): DocCallReply<DocStepResult> => ({
      ok: true,
      result: { ...DONE, status: 'failed', stage, errors: ['shader: x'] },
    });
    const first = applyDocEdit(t.s, edit('rough', 0.6));
    await tick();
    await t.answer(0, failed('validate'));
    expect([await first, t.rough(), t.s.state.refused]).toEqual([false, 0.5, 'apply']);
    const second = applyDocEdit(t.s, edit('rough', 0.6));
    await tick();
    await t.answer(1, failed('build'));
    expect([await second, t.rough(), t.s.state.refused]).toEqual([true, 0.6, null]);
    expect(t.s.state.notice).toBe('shader: x');
  });

  it('a field the document no longer has is refused; an edit without a value drops the held one', async () => {
    const t = await ready();
    expect(await applyDocEdit(t.s, edit('gone', 1))).toBe(false);
    expect(t.s.state).toMatchObject({ refused: 'apply', held: {} });
    expect(t.s.state.notice).toContain('Set gone');
    void applyDocEdit(t.s, edit('rough', 0.6));
    void applyDocEdit(t.s, { field: 'rough', label: 'Reset rough', ops: () => [] });
    expect(t.rough()).toBe(0.5);
    await tick();
    await t.answer(0);
    expect(t.rough()).toBe(0.6);
    expect(t.s.state.busy).toBe(false);
  });

  it('link down fails what is on its way, and says so; up leaves the reason', async () => {
    const t = await ready();
    const ends = [
      applyDocEdit(t.s, edit('rough', 0.6)),
      applyDocEdit(t.s, edit('tint', [0, 0, 1])),
    ];
    await tick();
    t.link(false);
    t.sent[0]!.reject(new Error('engine connection lost'));
    expect(await Promise.all(ends)).toEqual([false, false]);
    expect(t.s.state).toMatchObject({ status: 'unlinked', busy: false, held: {} });
    expect(t.s.state.notice).toContain('went away');
    t.link(true);
    await tick();
    expect(t.s.state.status).toBe('ready');
    expect(t.s.state.notice).toContain('went away');
    expect(t.sent).toHaveLength(1);
  });

  it('another document shown while an edit is in flight: it ends for its own; a failure names it', async () => {
    const t = await ready();
    const first = applyDocEdit(t.s, edit('rough', 0.6));
    const second = applyDocEdit(t.s, edit('tint', [0, 0, 1]));
    await tick();
    openDocEdit(t.s, 'b');
    const other = applyDocEdit(t.s, edit('rough', 0.2));
    await tick();
    expect(t.rough()).toBe(0.2);
    await t.answer(0);
    expect(await first).toBe(true);
    expect(t.files['a']!.values['rough']).toBe(0.6);
    expect(t.rough()).toBe(0.2); // held by its own edit, still waiting
    await t.answer(1, refusal('no'));
    expect(await second).toBe(false);
    expect(t.s.state).toMatchObject({ notice: 'a: Set tint failed: no', refused: null });
    expect(t.warned).toEqual(['a: Set tint failed: no']);
    await t.answer(2);
    expect(await other).toBe(true);
    expect(t.what()).toEqual(['a.rough=0.6', 'a.tint=0,0,1', 'b.rough=0.2']);
    expect(t.s.state).toMatchObject({ name: 'b', held: {} });
  });
});

describe('document edit store: drag (M3b)', () => {
  it('previews every move, applies once on release, then ends the preview', async () => {
    const t = await ready();
    expect(beginDocDrag(t.s, 'rough')).toBe(true);
    expect(t.previews).toEqual([]);
    moveDocDrag(t.s, 0.6);
    moveDocDrag(t.s, 0.7);
    moveDocDrag(t.s, NaN);
    expect(t.rough()).toBe(0.7);
    expect(t.previews).toEqual(['begin rough 0.6', 'move rough 0.6', 'move rough 0.7']);
    await tick();
    expect(t.sent).toEqual([]);
    const end = endDocDrag(t.s);
    await tick();
    expect(t.what()).toEqual(['a.rough=0.7']);
    expect(t.previews).toHaveLength(3); // still previewed until the file has it
    await t.answer(0);
    expect(await end).toBe(true);
    expect(t.previews.at(-1)).toBe('end rough 0.7');
    expect(t.s.state.held).toEqual({});
  });

  it('Esc: the value from before, which may be a live one; no edit', async () => {
    const t = await ready();
    beginDocDrag(t.s, 'rough', 0.8);
    moveDocDrag(t.s, 0.9);
    cancelDocDrag(t.s);
    moveDocDrag(t.s, 1);
    expect(await endDocDrag(t.s)).toBe(false);
    expect(t.previews.at(-1)).toBe('cancel rough 0.8');
    expect(t.rough()).toBe(0.5);
    expect(t.sent).toEqual([]);
  });

  it('an unchanged value is no edit: not moved, moved back, or moved to what the file has', async () => {
    const t = await ready();
    beginDocDrag(t.s, 'tint');
    expect(await endDocDrag(t.s)).toBe(false);
    expect(t.previews).toEqual([]);
    beginDocDrag(t.s, 'tint');
    moveDocDrag(t.s, [0, 0, 0]);
    moveDocDrag(t.s, [1, 0, 0]);
    expect(await endDocDrag(t.s)).toBe(false);
    expect(t.previews.at(-1)).toBe('cancel tint 1,0,0');
    beginDocDrag(t.s, 'rough', 0.8);
    moveDocDrag(t.s, 0.5);
    expect(await endDocDrag(t.s)).toBe(false);
    expect(t.previews.at(-1)).toBe('end rough 0.5'); // the live value stays where it was dragged
    expect(t.sent).toEqual([]);
    expect(t.s.state.held).toEqual({});
  });

  it('back to the file value while an edit of the field is on its way is an edit', async () => {
    const t = await ready();
    void applyDocEdit(t.s, edit('rough', 0.6));
    await tick();
    beginDocDrag(t.s, 'rough');
    moveDocDrag(t.s, 0.5);
    const end = endDocDrag(t.s);
    await t.answer(0);
    await t.answer(1);
    expect(await end).toBe(true);
    expect(t.what()).toEqual(['a.rough=0.6', 'a.rough=0.5']);
  });

  it('a refused release cancels the preview', async () => {
    const t = await ready();
    beginDocDrag(t.s, 'rough');
    moveDocDrag(t.s, 0.7);
    const end = endDocDrag(t.s);
    await tick();
    await t.answer(0, refusal('no'));
    expect(await end).toBe(false);
    expect(t.previews.at(-1)).toBe('cancel rough 0.5');
    expect([t.rough(), t.s.state.notice]).toEqual([0.5, 'no']);
  });

  it('a second drag before the first is saved: a failure does not touch it, its Esc goes back to before both', async () => {
    const t = await ready();
    beginDocDrag(t.s, 'rough');
    moveDocDrag(t.s, 0.7);
    const end = endDocDrag(t.s);
    await tick();
    beginDocDrag(t.s, 'rough');
    moveDocDrag(t.s, 0.9);
    await t.answer(0, refusal('no'));
    expect(await end).toBe(false);
    expect(t.previews).not.toContain('cancel rough 0.5');
    expect(t.rough()).toBe(0.9);
    cancelDocDrag(t.s);
    expect(t.previews.at(-1)).toBe('cancel rough 0.5');
    expect(t.rough()).toBe(0.5);
  });

  it('Esc of a second drag shows the edit of the first, still on its way', async () => {
    const t = await ready();
    void applyDocEdit(t.s, edit('rough', 0.7));
    await tick();
    beginDocDrag(t.s, 'rough');
    moveDocDrag(t.s, 0.9);
    cancelDocDrag(t.s);
    expect(t.rough()).toBe(0.7);
    await t.answer(0);
    expect([t.rough(), t.s.state.held]).toEqual([0.7, {}]);
  });

  it('a link that breaks ends the drag; its preview is cancelled on the next link', async () => {
    const t = await ready();
    beginDocDrag(t.s, 'rough');
    moveDocDrag(t.s, 0.7);
    t.link(false);
    const n = t.previews.length;
    moveDocDrag(t.s, 0.8);
    expect(await endDocDrag(t.s)).toBe(false);
    expect(t.previews).toHaveLength(n);
    t.link(true);
    await tick();
    expect(t.previews.slice(n)).toEqual(['cancel rough 0.5']);
    expect(t.sent).toEqual([]);
  });

  it('a link that breaks during the save: the preview is kept when the file has the value', async () => {
    const t = await ready();
    beginDocDrag(t.s, 'rough');
    moveDocDrag(t.s, 0.7);
    const end = endDocDrag(t.s);
    await tick();
    t.link(false);
    t.sent[0]!.reject(new Error('lost'));
    expect(await end).toBe(false);
    t.files['a']!.values['rough'] = 0.7; // it was written before the window went away
    t.link(true);
    await tick();
    expect(t.previews.at(-1)).toBe('end rough 0.7');
  });

  it('another document or a hidden panel cancels the drag', async () => {
    const t = await ready();
    beginDocDrag(t.s, 'rough');
    moveDocDrag(t.s, 0.7);
    openDocEdit(t.s, 'b');
    expect(t.previews.at(-1)).toBe('cancel rough 0.5');
    await tick();
    beginDocDrag(t.s, 'rough');
    moveDocDrag(t.s, 0.7);
    t.show(false);
    expect(t.previews.at(-1)).toBe('cancel rough 0.1');
    expect(t.sent).toEqual([]);
  });
});

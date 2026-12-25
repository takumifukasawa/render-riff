// AI03 (decision 0021 C): the document methods, one test group per method, against a real editor
// scene store + sync (no window, no socket; the socket is the e2e).
import { describe, expect, it, vi } from 'vitest';
import { MAX_SDF_MAP_FILES, type Entity, type Scene } from '@render-riff/scene';
import { createApiError, isApiError, type ApiErrorBody } from '../../../shared/api/protocol';
import { appendConsoleLog, createConsoleLog } from '../console/console-log';
import {
  createFunctionRegistry,
  registerFunctionRegistry,
  type EditableFunction,
} from '../editor/functions/registry';
import {
  createFunctionSessions,
  setDiagnosticsFunctionSessions,
} from '../editor/functions/sessions';
import type { EditorSceneRuntime } from '../scene/scene-boot';
import { sceneGetRuntimeAfter, sceneGetLiveAfter, sceneGetLive } from './output/scene';
import { setSceneRefusalsLog } from '../scene/scene-refusals';
import {
  beginEditorScene,
  beginPlayEditorScene,
  canUndoEditorScene,
  createEditorScene,
  endPlayEditorScene,
  undoEditorScene,
} from '../scene/scene-store';
import { createSceneSync, linkSceneSync } from '../scene/scene-sync';
import { createSceneMirror, snapshotSceneMirror } from '../scene/scene-mirror';
import { apiLog, consoleRead } from './editor/console';
import { absoluteFile, diagnosticsGet } from './editor/diagnostics';
import { lineColAt } from '../../../shared/line-col';
import { selectionGet } from './editor/document';
import { parseSceneApplyParams, sceneApply, sceneGetAuthored, sceneKeep } from './editor/scene';
import { sceneGetRuntime, appliedSceneSeq } from './output/scene';
import {
  roleDataOf,
  rolePathOf,
  roleSpec,
  rot,
  testEntity,
  withRole,
} from '@render-riff/scene/src/test-builders';

const cube = (id: string, extra: Partial<Entity> = {}): Entity =>
  withRole(
    testEntity({
      id,
      name: id,
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      components: [],
      ...extra,
    }),
    roleSpec('mesh', 'cube', { color: [1, 1, 1] }),
  );
const sdf = (id: string, map: string): Entity =>
  withRole(cube(id), roleSpec('sdf', undefined, { map, size: [0.5, 0.5, 0.5], color: [1, 1, 1] }));

function make(entities: Entity[] = [cube('a')]) {
  const store = createEditorScene('main', { version: 8, entities } as Scene);
  const log = createConsoleLog();
  setSceneRefusalsLog(store, log);
  const sent: unknown[] = [];
  const sync = createSceneSync(store, {
    send: (c) => {
      sent.push(c);
      return true;
    },
  });
  const rt = { store, sync, autosave: null, loaded: {} } as unknown as EditorSceneRuntime;
  return { store, sync, rt, log, sent };
}

function refusal(fn: () => unknown): ApiErrorBody {
  try {
    fn();
  } catch (e) {
    expect(isApiError(e)).toBe(true);
    return (e as { apiError: ApiErrorBody }).apiError;
  }
  throw new Error('expected a refusal');
}

describe('scene.get (AI03)', () => {
  it('authored: the saved scene, its revision, the name', () => {
    const { rt, sync, store } = make();
    expect(sceneGetAuthored(rt)).toMatchObject({
      layer: 'authored',
      seq: 0,
      name: 'main',
      playing: false,
    });
    sceneApply(rt, { ops: [{ op: 'remove', id: 'a' }] });
    const r = sceneGetAuthored(rt);
    expect(r.scene.entities).toEqual([]);
    expect(r.seq).toBe(sync.seq);
    expect(store.doc.scene.entities).toEqual([]);
  });

  it('authored while playing shows the authored scene under the override', () => {
    const { rt, store } = make();
    beginPlayEditorScene(store);
    sceneApply(rt, { ops: [{ op: 'remove', id: 'a' }] });
    const r = sceneGetAuthored(rt);
    expect(r.playing).toBe(true);
    expect(r.scene.entities.map((e) => e.id)).toEqual(['a']);
  });

  it('is noEditor until the scene is loaded', () => {
    expect(refusal(() => sceneGetAuthored(null)).code).toBe('noEditor');
  });

  it('runtime: the output mirror runtime layer and the revision it applied', () => {
    const mirror = createSceneMirror();
    expect(() => sceneGetRuntime(null, false)).toThrow();
    expect(sceneGetRuntime(mirror, false)).toMatchObject({
      layer: 'runtime',
      seq: null,
      name: null,
      playing: false,
    });
    expect(appliedSceneSeq(mirror)).toBeNull();
    snapshotSceneMirror(mirror, {
      type: 'sceneDoc.snapshot',
      name: 'main',
      seq: 5,
      scene: { version: 8, entities: [] },
      runtime: { version: 8, entities: [cube('r1')] },
    } as never);
    const r = sceneGetRuntime(mirror, true);
    expect(r).toMatchObject({ seq: 5, name: 'main', playing: true });
    expect(r.scene.entities.map((e) => e.id)).toEqual(['r1']);
    expect(appliedSceneSeq(mirror)).toBe(5);
  });
});

describe('scene.apply (AI03)', () => {
  it('applies the ops as ONE undo step and returns the revision sent to the output', () => {
    const { rt, store, sync, sent } = make();
    linkSceneSync(sync);
    const r = sceneApply(rt, {
      ops: [
        { op: 'add', entities: [cube('b')] },
        { op: 'set', id: 'a', path: ['name'], value: 'renamed' },
      ],
      label: 'AI edit',
    });
    expect(r).toEqual({ seq: sync.seq, discardedOnStop: false });
    expect(store.doc.scene.entities.map((e) => e.name)).toEqual(['renamed', 'b']);
    // the revision is the one the editor sent to the output with the ops
    const batch = sent.find((c) => (c as { type: string }).type === 'sceneDoc.ops') as {
      seq: number;
    };
    expect(batch.seq).toBe(r.seq);
    // one undo step
    expect(undoEditorScene(store)).toBe(true);
    expect(store.doc.scene.entities.map((e) => e.name)).toEqual(['a']);
    expect(canUndoEditorScene(store)).toBe(false);
  });

  it('each apply is a new revision, also while the output is not linked', () => {
    const { rt } = make();
    const a = sceneApply(rt, { ops: [{ op: 'set', id: 'a', path: ['name'], value: 'x' }] });
    const b = sceneApply(rt, { ops: [{ op: 'set', id: 'a', path: ['name'], value: 'y' }] });
    expect(b.seq).toBe(a.seq + 1);
  });

  it('is refused with busy during a drag (returned, and one Console line)', () => {
    const { rt, store, log } = make();
    beginEditorScene(store, 'drag', { coalesce: true });
    const e = refusal(() => sceneApply(rt, { ops: [{ op: 'remove', id: 'a' }], label: 'Delete' }));
    expect(e.code).toBe('busy');
    expect(e.message).toContain('drag');
    expect(store.doc.scene.entities).toHaveLength(1);
    expect(log.lines.filter((l) => l.source === 'scene')).toHaveLength(1);
    // again: still returned, the Console line stays one per drag
    expect(refusal(() => sceneApply(rt, { ops: [{ op: 'remove', id: 'a' }] })).code).toBe('busy');
    expect(log.lines.filter((l) => l.source === 'scene')).toHaveLength(1);
  });

  it('is refused with invalid + the path of the op the applier refuses', () => {
    const { rt, store, log } = make();
    const e = refusal(() =>
      sceneApply(rt, {
        ops: [
          { op: 'set', id: 'a', path: ['name'], value: 'ok' },
          { op: 'remove', id: 'nope' },
        ],
      }),
    );
    expect(e).toMatchObject({ code: 'invalid', data: { path: ['ops', 1], refusal: 'invalid' } });
    // nothing changed (all or nothing), no undo step, one Console line
    expect(store.doc.scene.entities[0]!.name).toBe('a');
    expect(canUndoEditorScene(store)).toBe(false);
    expect(log.lines.filter((l) => l.source === 'scene')).toHaveLength(1);
  });

  it('shape problems are invalid with their path, before anything is applied', () => {
    const { rt, store } = make();
    expect(refusal(() => sceneApply(rt, {})).data).toMatchObject({ path: ['ops'] });
    expect(refusal(() => sceneApply(rt, { ops: [{ op: 'zap' }] })).data).toMatchObject({
      path: ['ops', 0, 'op'],
    });
    expect(
      refusal(() => sceneApply(rt, { ops: [{ op: 'remove', id: 'a' }], label: '' })).data,
    ).toMatchObject({ path: ['label'] });
    expect(store.doc.scene.entities).toHaveLength(1);
  });

  it('the SDF map file cap is returned with its refusal kind', () => {
    const maps = Array.from({ length: MAX_SDF_MAP_FILES }, (_, i) => sdf(`s${i}`, `m${i}.glsl`));
    const { rt } = make(maps);
    const e = refusal(() =>
      sceneApply(rt, { ops: [{ op: 'add', entities: [sdf('extra', 'one-more.glsl')] }] }),
    );
    expect(e).toMatchObject({
      code: 'invalid',
      data: { refusal: 'sdf-map-cap', path: ['ops', 0] },
    });
    expect(e.message).toContain('SDF map files');
  });

  it('in Play the result says discardedOnStop; Stop brings the authored scene back', () => {
    const { rt, store } = make();
    beginPlayEditorScene(store);
    const r = sceneApply(rt, { ops: [{ op: 'set', id: 'a', path: ['name'], value: 'tmp' }] });
    expect(r.discardedOnStop).toBe(true);
    expect(store.doc.scene.entities[0]!.name).toBe('tmp');
    endPlayEditorScene(store);
    expect(store.doc.scene.entities[0]!.name).toBe('a');
  });

  it('TL11: a set of a timeline-held field is refused with invalid, in Play and in Edit', () => {
    const { rt, store, log } = make();
    const held = () => [{ id: 'a', fields: ['transform.t'] }];
    const call = () =>
      sceneApply(
        rt,
        {
          ops: [
            { op: 'set', id: 'a', path: ['transform', 's'], value: [2, 2, 2] },
            { op: 'set', id: 'a', path: ['transform', 't'], value: [1, 2, 3] },
          ],
        },
        () => [],
        held,
      );
    const e = refusal(call);
    expect(e).toMatchObject({
      code: 'invalid',
      data: {
        path: ['ops', 1],
        refusal: 'timeline-driven',
        hint: 'timeline.apply',
        // 0032 D13: the command that keys the field is named first
        command: 'timeline.keyField',
        commandArgs: { entity: 'a', path: ['transform', 't'] },
      },
    });
    expect(e.message).toContain('timeline.keyField');
    expect(e.message.indexOf('timeline.keyField')).toBeLessThan(
      e.message.indexOf('timeline.apply'),
    );
    // all or nothing
    expect(store.doc.scene.entities[0]!.transform.s).toEqual([1, 1, 1]);
    expect(log.lines.filter((l) => l.source === 'scene')).toHaveLength(1);
    beginPlayEditorScene(store);
    expect(refusal(call).data).toMatchObject({ refusal: 'timeline-driven' });
    // a field the timeline does not hold still applies
    sceneApply(
      rt,
      { ops: [{ op: 'set', id: 'a', path: ['transform', 's'], value: [2, 2, 2] }] },
      () => [],
      held,
    );
    expect(store.doc.scene.entities[0]!.transform.s).toEqual([2, 2, 2]);
    // L4: the director that holds the field is named, so the command lands in that timeline
    const named = refusal(() =>
      sceneApply(
        rt,
        { ops: [{ op: 'set', id: 'a', path: ['transform', 't'], value: [1, 2, 3] }] },
        () => [],
        held,
        (id, path) => (id === 'a' && path.join('.') === 'transform.t' ? 'dir2' : undefined),
      ),
    );
    expect(named.data).toMatchObject({
      commandArgs: { entity: 'a', path: ['transform', 't'], director: 'dir2' },
    });
  });

  it('in Play a set of a script-driven field is refused with invalid + the op (decision 0023)', () => {
    const { rt, store, log } = make();
    const driven = () => [{ id: 'a', fields: ['transform.t'] }];
    beginPlayEditorScene(store);
    const e = refusal(() =>
      sceneApply(
        rt,
        {
          ops: [
            { op: 'set', id: 'a', path: ['transform', 's'], value: [2, 2, 2] },
            { op: 'set', id: 'a', path: ['transform', 't'], value: [1, 2, 3] },
          ],
        },
        driven,
      ),
    );
    expect(e).toMatchObject({
      code: 'invalid',
      data: { path: ['ops', 1], refusal: 'script-driven' },
    });
    expect(e.message).toContain('script');
    // all or nothing: the undriven scale did not apply either; one Console line
    expect(store.doc.scene.entities[0]!.transform.s).toEqual([1, 1, 1]);
    expect(log.lines.filter((l) => l.source === 'scene')).toHaveLength(1);
    // fields no script writes still apply in Play
    sceneApply(
      rt,
      { ops: [{ op: 'set', id: 'a', path: ['transform', 's'], value: [2, 2, 2] }] },
      driven,
    );
    expect(store.doc.scene.entities[0]!.transform.s).toEqual([2, 2, 2]);
    // in Edit nothing runs, so nothing is driven: the set applies
    endPlayEditorScene(store);
    sceneApply(
      rt,
      { ops: [{ op: 'set', id: 'a', path: ['transform', 't'], value: [1, 2, 3] }] },
      driven,
    );
    expect(store.doc.scene.entities[0]!.transform.t).toEqual([1, 2, 3]);
  });

  it('SA05c: in Play a set of a script-driven component prop (or its whole data) is refused', () => {
    const { rt, store } = make();
    const driven = () => [{ id: 'a', fields: ['components.sp.data.speed'] }];
    beginPlayEditorScene(store);
    for (const path of [
      ['components', 'sp', 'data', 'speed'],
      ['components', 'sp', 'data'],
    ]) {
      const e = refusal(() =>
        sceneApply(rt, { ops: [{ op: 'set', id: 'a', path, value: 1 }] }, driven),
      );
      expect(e).toMatchObject({
        code: 'invalid',
        data: { path: ['ops', 0], refusal: 'script-driven' },
      });
    }
  });

  it('parseSceneApplyParams defaults the label', () => {
    expect(parseSceneApplyParams({ ops: [{ op: 'remove', id: 'a' }] }).label).toBe('API edit');
  });
});

describe('scene.keep (SA07)', () => {
  const setT = (x: number) => ({
    ops: [{ op: 'set', id: 'a', path: ['transform', 't'], value: [x, 0, 0] }],
  });

  it('marks a value in Play; Stop writes it as one undo step, other Play edits are dropped', () => {
    const { rt, store } = make([cube('a'), cube('b')]);
    const sent: unknown[] = [];
    beginPlayEditorScene(store);
    sceneApply(rt, setT(4));
    sceneApply(rt, {
      ops: [{ op: 'set', id: 'b', path: ['transform', 't'], value: [7, 0, 0] }],
    });
    const r = sceneKeep(rt, { id: 'a', path: ['transform', 't'] }, (c) => void sent.push(c));
    expect(r.keeps).toEqual([{ id: 'a', path: ['transform', 't'] }]);
    // a script-driven field is told to the output
    expect(sent).toEqual([{ type: 'script.keep', fields: [{ id: 'a', field: 'transform.t' }] }]);
    endPlayEditorScene(store);
    expect(store.doc.scene.entities[0]!.transform.t).toEqual([4, 0, 0]);
    expect(store.doc.scene.entities[1]!.transform.t).toEqual([0, 0, 0]);
    expect(undoEditorScene(store)).toBe(true);
    expect(store.doc.scene.entities[0]!.transform.t).toEqual([0, 0, 0]);
  });

  it('keep: false unmarks', () => {
    const { rt, store } = make();
    beginPlayEditorScene(store);
    sceneKeep(rt, { id: 'a', path: rolePathOf('mesh', 'color') });
    expect(
      sceneKeep(rt, { id: 'a', path: rolePathOf('mesh', 'color'), keep: false }).keeps,
    ).toEqual([]);
    sceneApply(rt, {
      ops: [{ op: 'set', id: 'a', path: rolePathOf('mesh', 'color'), value: [0, 1, 0] }],
    });
    endPlayEditorScene(store);
    expect(roleDataOf(store.doc.scene.entities[0]!)['color']).toEqual([1, 1, 1]);
  });

  it('refuses with invalid outside Play, for a missing entity / value and bad params', () => {
    const { rt, store } = make();
    expect(refusal(() => sceneKeep(rt, { id: 'a', path: ['transform', 't'] })).message).toMatch(
      /Play/,
    );
    beginPlayEditorScene(store);
    expect(refusal(() => sceneKeep(rt, { id: 'zz', path: ['transform', 't'] }))).toMatchObject({
      code: 'invalid',
      data: { path: ['path'] },
    });
    expect(refusal(() => sceneKeep(rt, { id: 'a', path: ['transform', 'nope'] })).code).toBe(
      'invalid',
    );
    expect(refusal(() => sceneKeep(rt, { id: 'a', path: [] }))).toMatchObject({
      code: 'invalid',
      data: { path: ['path'] },
    });
    expect(refusal(() => sceneKeep(rt, { path: ['transform'] }))).toMatchObject({
      data: { path: ['id'] },
    });
    expect(refusal(() => sceneKeep(null, {})).code).toBe('noEditor');
  });
});

describe('scene.keep: one mark however its path is written (AF1)', () => {
  it('keep: false with the component index removes the mark made with its id, and back', () => {
    const { rt, store } = make();
    beginPlayEditorScene(store);
    const byId = rolePathOf('mesh', 'color');
    const byIndex = ['components', 0, ...byId.slice(2)];
    expect(sceneKeep(rt, { id: 'a', path: byIndex }).keeps).toEqual([{ id: 'a', path: byId }]);
    expect(sceneKeep(rt, { id: 'a', path: byId }).keeps).toHaveLength(1);
    expect(sceneKeep(rt, { id: 'a', path: byId, keep: false }).keeps).toEqual([]);
    sceneKeep(rt, { id: 'a', path: byId });
    expect(sceneKeep(rt, { id: 'a', path: byIndex, keep: false }).keeps).toEqual([]);
  });

  it('keep: false outside Play is refused as keep: true is', () => {
    const { rt } = make();
    const path = ['transform', 't'];
    expect(refusal(() => sceneKeep(rt, { id: 'a', path, keep: false }))).toEqual(
      refusal(() => sceneKeep(rt, { id: 'a', path })),
    );
  });

  it('keep: false in Play works for a value that is gone', () => {
    const { rt, store } = make([cube('a'), cube('b')]);
    beginPlayEditorScene(store);
    const mark = { id: 'b', path: ['transform', 't'] };
    sceneKeep(rt, mark);
    sceneApply(rt, { ops: [{ op: 'remove', id: 'b' }] });
    expect(sceneKeep(rt, { ...mark, keep: false }).keeps).toEqual([]);
  });
});

describe('scene.apply: unknown keys and ops that change nothing (AF1)', () => {
  const color = rolePathOf('mesh', 'color');

  it('refuses a mistyped key and names it; nothing applies', () => {
    const { rt, store } = make();
    const r = refusal(() =>
      sceneApply(rt, { ops: [{ op: 'set', id: 'a', path: color, val: [0, 1, 0] }] }),
    );
    expect(r).toMatchObject({ code: 'invalid', data: { path: ['ops', 0, 'val'] } });
    expect(r.message).toContain('"val"');
    expect(roleDataOf(store.doc.scene.entities[0]!)['color']).toEqual([1, 1, 1]);
  });

  it('a set to the value that is there answers success, makes no step and keeps redo', () => {
    const { rt, store, sync } = make();
    sceneApply(rt, { ops: [{ op: 'set', id: 'a', path: color, value: [0, 1, 0] }] });
    undoEditorScene(store);
    expect(store.doc.redo).toHaveLength(1);
    const seq = sync.seq;
    const same = { op: 'set', id: 'a', path: color, value: [1, 1, 1] };
    expect(sceneApply(rt, { ops: [same] })).toEqual({ seq, discardedOnStop: false });
    expect(canUndoEditorScene(store)).toBe(false);
    expect(store.doc.redo).toHaveLength(1);
  });

  it('beside a real edit only the edit is in the step; a wrong op is still refused', () => {
    const { rt, store } = make();
    const same = { op: 'set', id: 'a', path: color, value: [1, 1, 1] };
    const real = { op: 'set', id: 'a', path: ['name'], value: 'x' };
    expect(
      refusal(() => sceneApply(rt, { ops: [same, { op: 'remove', id: 'zz' }] })).data,
    ).toMatchObject({ path: ['ops', 1] });
    sceneApply(rt, { ops: [same, real] });
    expect(store.doc.undo.map((t) => t.entries.map((e) => e.op))).toEqual([[real]]);
  });
});

describe('selection.get (AI03)', () => {
  it('leaves out entities that are gone; other kinds stay (AF1)', () => {
    const { rt } = make([cube('a')]);
    const items = [
      { kind: 'entity', id: 'gone' },
      { kind: 'entity', id: 'a' },
      { kind: 'material', id: 'wash' },
    ];
    expect(selectionGet(items, rt.store.doc)).toEqual({ items: items.slice(1) });
    rt.store.doc.runtime = { version: 8, entities: [cube('gone')] } as Scene;
    expect(selectionGet(items, rt.store.doc)).toEqual({ items });
  });

  it('lists kind + id in selection order and nothing else', () => {
    expect(
      selectionGet([
        { kind: 'entity', id: 'b' },
        { kind: 'entity', id: 'a' },
      ]),
    ).toEqual({
      items: [
        { kind: 'entity', id: 'b' },
        { kind: 'entity', id: 'a' },
      ],
    });
    expect(selectionGet([])).toEqual({ items: [] });
  });
});

describe('console.read (AI03)', () => {
  const fill = (n: number, capacity = 500) => {
    const log = createConsoleLog(capacity);
    for (let i = 1; i <= n; i++)
      appendConsoleLog(log, {
        level: i % 3 === 0 ? 'error' : i % 2 === 0 ? 'warn' : 'info',
        source: 'compile',
        message: `m${i}`,
      });
    return log;
  };

  it('reads everything without a cursor, then only what is new after `next`', () => {
    const log = fill(4);
    const first = consoleRead(log, {});
    expect(first.lines.map((l) => l.message)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(first).toMatchObject({ next: 4, dropped: 0 });
    appendConsoleLog(log, { level: 'info', source: 'api', message: 'new' });
    const again = consoleRead(log, { after: first.next });
    expect(again.lines.map((l) => l.message)).toEqual(['new']);
    expect(again).toMatchObject({ next: 5, dropped: 0 });
    expect(consoleRead(log, { after: 5 })).toEqual({ lines: [], next: 5, dropped: 0 });
  });

  it('level is a minimum severity; the cursor still moves on past hidden lines', () => {
    const log = fill(4);
    const r = consoleRead(log, { level: 'warn' });
    expect(r.lines.map((l) => l.message)).toEqual(['m2', 'm3', 'm4']);
    expect(r.next).toBe(4);
    expect(consoleRead(log, { level: 'error' }).lines.map((l) => l.message)).toEqual(['m3']);
  });

  it('says how many lines fell out of the window since the cursor', () => {
    const log = fill(12, 5); // ids 8..12 kept
    expect(consoleRead(log, { after: 3 })).toMatchObject({ dropped: 4 }); // 4..7 are gone
    expect(consoleRead(log, { after: 3 }).lines.map((l) => l.id)).toEqual([8, 9, 10, 11, 12]);
    expect(consoleRead(log, { after: 7 }).dropped).toBe(0);
    expect(consoleRead(log, {}).dropped).toBe(0);
  });

  it('an emptied log reports what was lost', () => {
    const log = fill(3);
    log.lines = [];
    expect(consoleRead(log, { after: 1 })).toEqual({ lines: [], next: 3, dropped: 2 });
  });

  it('a cursor from before an editor reload returns every line of the new page and says so (AF1)', () => {
    const log = createConsoleLog(5, 1000);
    const add = (m: string) =>
      appendConsoleLog(log, { level: 'error', source: 'compile', message: m });
    // nothing written yet: the reload is told already, and `next` is a good cursor
    expect(consoleRead(log, { after: 300 })).toEqual({
      lines: [],
      next: 999,
      dropped: 0,
      reloaded: true,
    });
    for (let i = 1; i <= 4; i++) add(`e${i}`);
    expect(consoleRead(log, { after: 999 }).lines).toHaveLength(4);
    expect(consoleRead(log, { after: 999 })).not.toHaveProperty('reloaded');
    for (const after of [300, 5000]) {
      const r = consoleRead(log, { after });
      expect(r.lines.map((l) => l.message)).toEqual(['e1', 'e2', 'e3', 'e4']);
      expect(r).toMatchObject({ next: 1003, dropped: 0, reloaded: true });
    }
    // dropped counts the lines of this page the window lost
    for (let i = 5; i <= 7; i++) add(`e${i}`);
    expect(consoleRead(log, { after: 300 })).toMatchObject({ dropped: 2, reloaded: true });
    // 0 = from the start, no reload
    const zero = consoleRead(log, { after: 0 });
    expect(zero).toMatchObject({ dropped: 2 });
    expect(zero).not.toHaveProperty('reloaded');
    expect(zero.lines).toHaveLength(5);
  });

  it('refuses a bad cursor or level with its path', () => {
    const log = fill(1);
    expect(refusal(() => consoleRead(log, { after: -1 })).data).toEqual({ path: ['after'] });
    expect(refusal(() => consoleRead(log, { after: 1.5 })).data).toEqual({ path: ['after'] });
    expect(refusal(() => consoleRead(log, { level: 'debug' })).data).toEqual({ path: ['level'] });
  });
});

describe('api.log: every external call is one Console line (AI03)', () => {
  it('writes source api, method + outcome; a failure is a warning', () => {
    const log = createConsoleLog();
    apiLog(log, { method: 'scene.apply', outcome: 'ok', ok: true });
    apiLog(log, { method: 'scene.apply', outcome: 'busy', ok: false });
    expect(log.lines.map((l) => [l.level, l.source, l.message])).toEqual([
      ['info', 'api', 'scene.apply: ok'],
      ['warn', 'api', 'scene.apply: busy'],
    ]);
    expect(() => apiLog(log, { nope: 1 })).toThrow();
  });
});

describe('diagnostics.get (AI03)', () => {
  const fn = (id: string, file: string): EditableFunction => ({
    id,
    label: id,
    group: 'g',
    sketch: 'default',
    file,
    defaultText: () => '',
    apply: vi.fn(),
  });

  it('lineColAt: 1-based, clamped', () => {
    expect(lineColAt('ab\ncd\nef', 0)).toEqual({ line: 1, col: 1 });
    expect(lineColAt('ab\ncd\nef', 4)).toEqual({ line: 2, col: 2 });
    expect(lineColAt('ab\ncd\nef', 6)).toEqual({ line: 3, col: 1 });
    expect(lineColAt('ab', 99)).toEqual({ line: 1, col: 3 });
  });

  it('lists each function error with file, line, col, message, stage', () => {
    const registry = createFunctionRegistry();
    registerFunctionRegistry(registry, fn('f.a', 'a.glsl'));
    registerFunctionRegistry(registry, fn('f.b', 'b.glsl'));
    const sessions = createFunctionSessions('f.a');
    const text = 'vec3 f() {\n  return nope;\n}\n';
    setDiagnosticsFunctionSessions(sessions, 'f.b', [
      {
        path: 'sketches/default/b.glsl',
        stage: 'Validate',
        message: 'unknown identifier nope',
        range: { from: text.indexOf('nope'), to: text.indexOf('nope') + 4 },
      },
      { path: 'sketches/default/b.glsl', stage: 'Pipeline', message: 'no position', range: null },
    ]);
    sessions.by.get('f.b')!.text = text;
    expect(diagnosticsGet(registry, sessions, '/work/proj')).toEqual({
      diagnostics: [
        {
          function: 'f.b',
          file: 'sketches/default/b.glsl',
          path: '/work/proj/default/b.glsl',
          line: 2,
          col: 10,
          message: 'unknown identifier nope',
          stage: 'Validate',
        },
        {
          function: 'f.b',
          file: 'sketches/default/b.glsl',
          path: '/work/proj/default/b.glsl',
          line: null,
          col: null,
          message: 'no position',
          stage: 'Pipeline',
        },
      ],
    });
  });

  it("absolute paths: the project folder + the file (the label's sketches/ is the folder itself), with the folder's own separator (R704)", () => {
    expect(absoluteFile('/w/p', 'sketches/post/a.glsl')).toBe('/w/p/post/a.glsl');
    expect(absoluteFile('/w/p/', 'sketches/post/a.glsl')).toBe('/w/p/post/a.glsl');
    expect(absoluteFile('C:\\w\\p', 'sketches/post/a.glsl')).toBe('C:\\w\\p\\post\\a.glsl');
    expect(absoluteFile(null, 'sketches/a.glsl')).toBe('sketches/a.glsl');
    expect(absoluteFile('/w/p', '/already/abs.glsl')).toBe('/already/abs.glsl');
  });

  it('is empty when nothing failed, also before the registry exists', () => {
    expect(diagnosticsGet(null, createFunctionSessions('x'))).toEqual({ diagnostics: [] });
  });
});

describe('error helper', () => {
  it('createApiError carries data (sanity for the refusals above)', () => {
    expect(createApiError('busy', 'm', { reason: 'r' }).apiError.data).toEqual({ reason: 'r' });
  });
});

describe('scene.get runtime afterSeq (R703, S1)', () => {
  const mk = (seq: number | null) => {
    const m = createSceneMirror();
    m.seq = seq;
    return m;
  };
  it('waits for the revision, then reads', async () => {
    const m = mk(3);
    let t = 0;
    const d = {
      mirror: () => m,
      playing: () => false,
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
        if (t >= 60) m.seq = 5;
      },
    };
    const r = await sceneGetRuntimeAfter(d, { afterSeq: 5 });
    expect(r.seq).toBe(5);
    expect(t).toBeGreaterThanOrEqual(60);
  });

  it('live: the effective scene (not the authored one), with the same afterSeq wait', async () => {
    const m = mk(3);
    const eff = { version: 1, entities: [cube('eff')] } as never;
    expect(() => sceneGetLive(null, false, () => eff)).toThrow();
    let t = 0;
    const d = {
      mirror: () => m,
      playing: () => true,
      effective: () => eff,
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
        if (t >= 40) m.seq = 4;
      },
    };
    const now = await sceneGetLiveAfter(d, {});
    expect(now).toMatchObject({ layer: 'live', seq: 3, playing: true });
    expect(now.scene.entities.map((e) => e.id)).toEqual(['eff']);
    expect((await sceneGetLiveAfter(d, { afterSeq: 4 })).seq).toBe(4);
    // no effective source: the authored scene (Edit)
    expect((await sceneGetLiveAfter({ ...d, effective: undefined }, {})).scene).toBe(m.scene);
  });

  it('live: afterSeq also waits until the effective scene is settled (TL13)', async () => {
    const m = mk(5);
    let t = 0;
    let settled = false;
    const d = {
      mirror: () => m,
      playing: () => true,
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
        if (t >= 60) settled = true;
      },
      settled: () => settled,
    };
    expect((await sceneGetLiveAfter(d, { afterSeq: 5 })).seq).toBe(5);
    expect(t).toBeGreaterThanOrEqual(60);
    // never settled: times out
    await expect(
      sceneGetLiveAfter({ ...d, settled: () => false }, { afterSeq: 5, waitMs: 100 }),
    ).rejects.toMatchObject({ apiError: { code: 'timeout' } });
  });

  it('answers at once without afterSeq, times out, and rejects a stale afterSeq', async () => {
    const m = mk(3);
    let t = 0;
    const d = {
      mirror: () => m,
      playing: () => true,
      now: () => t,
      sleep: async (ms: number) => void (t += ms),
    };
    expect((await sceneGetRuntimeAfter(d, {})).seq).toBe(3);
    await expect(sceneGetRuntimeAfter(d, { afterSeq: 9, waitMs: 100 })).rejects.toMatchObject({
      apiError: { code: 'timeout' },
    });
    m.seq = 20 * 16_777_216 + 1;
    await expect(sceneGetRuntimeAfter(d, { afterSeq: 10 * 16_777_216 + 5 })).rejects.toMatchObject({
      apiError: { data: { reason: 'staleSeq' } },
    });
  });
});

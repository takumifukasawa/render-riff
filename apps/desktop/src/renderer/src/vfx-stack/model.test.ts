import { applyDoc, createDocHistory, redoDoc, undoDoc, type DocOp } from '@render-riff/timeline';
import { describe, expect, it } from 'vitest';
import {
  buildStackModel,
  createStackOps,
  effectErrorText,
  locateVfxError,
  uniqueId,
  type StackDoc,
  type StackEdit,
  type StackModule,
  type StackModuleInfo,
  type StackStage,
} from './model';

const P = (name: string, extra: object = {}) => ({
  name,
  type: 'float' as const,
  doc: `${name} doc`,
  default: 1,
  ...extra,
});

const MODULES: StackModuleInfo[] = [
  { module: 'SpawnRate', stage: 'emitter', doc: '', reads: [], writes: [], params: [P('rate')] },
  {
    module: 'Sphere',
    stage: 'initialize',
    doc: '',
    reads: [],
    writes: ['position'],
    params: [P('radius')],
    positionSource: true,
  },
  {
    module: 'Lifetime',
    stage: 'initialize',
    doc: '',
    reads: [],
    writes: ['velocity'],
    params: [P('seconds')],
  },
  {
    module: 'Drag',
    stage: 'update',
    doc: 'drag',
    reads: ['velocity'],
    writes: ['velocity'],
    params: [
      P('coefficient', { unit: 's', min: 0 }),
      P('shape', { type: 'enum', default: 'a', options: ['a', 'b'] }),
      P('baked', { codegen: true }),
      P('on', { type: 'bool', default: false }),
    ],
  },
  {
    module: 'AgeAndKill',
    stage: 'update',
    doc: '',
    reads: [],
    writes: [],
    params: [],
    kills: true,
  },
  { module: 'Billboard', stage: 'render', doc: '', reads: [], writes: [], params: [P('size')] },
  {
    module: 'lift.glsl',
    stage: 'update',
    doc: 'lift',
    reads: [],
    writes: [],
    params: [P('amount')],
  },
];

const doc = (): StackDoc => ({
  emitter: [{ id: 'rate', module: 'SpawnRate' }],
  initialize: [
    { id: 'pos', module: 'Sphere', params: { radius: 2 } },
    { id: 'life', module: 'Lifetime' },
    { id: 'life2', module: 'Lifetime', params: { seconds: { expr: '1.0 + particle.age' } } },
  ],
  update: [
    { id: 'drag', module: 'Drag', params: { coefficient: { bind: 'particle.age01' }, on: true } },
    { id: 'kill', module: 'AgeAndKill' },
    { id: 'lift', module: 'lift.glsl', enabled: false },
  ],
  render: [{ id: 'bb', module: 'Billboard' }],
});

const ops = createStackOps(MODULES);

/** Apply an edit through doc-ops + history as `vfx.apply` does; return the history. */
function run(d: StackDoc, e: StackEdit | null) {
  expect(e).not.toBeNull();
  const h = createDocHistory({ doc: structuredClone(d) });
  const r = applyDoc(h, e!.ops as DocOp[], e!.label);
  expect(r.ok).toBe(true);
  return h;
}

describe('buildStackModel', () => {
  const m = buildStackModel(doc(), MODULES);
  const row = (s: StackStage, id: string) =>
    m.stages.find((x) => x.stage === s)!.rows.find((r) => r.id === id)!;

  it('lists the four stages with their layout flags', () => {
    expect(m.stages.map((s) => [s.stage, s.single, s.canAdd, s.minIndex])).toEqual([
      ['emitter', true, false, 0],
      ['initialize', false, true, 1],
      ['update', false, true, 0],
      ['render', true, false, 0],
    ]);
  });

  it('emitter / render / position source only swap; kills only reorder', () => {
    expect(row('emitter', 'rate').allows).toMatchObject({
      replace: true,
      toggle: false,
      remove: false,
      moveUp: false,
    });
    expect(row('render', 'bb').allows.replace).toBe(true);
    expect(row('initialize', 'pos').allows).toMatchObject({
      replace: true,
      toggle: false,
      remove: false,
      duplicate: false,
      moveDown: false,
    });
    expect(row('update', 'kill').allows).toMatchObject({
      toggle: false,
      remove: false,
      duplicate: false,
      moveUp: true,
      moveDown: true,
      replace: false,
    });
  });

  it('plain rows allow everything the position permits; initialize cannot move above the source', () => {
    expect(row('initialize', 'life').allows).toMatchObject({
      toggle: true,
      remove: true,
      duplicate: true,
      moveUp: false,
      moveDown: true,
    });
    expect(row('initialize', 'life2').allows).toMatchObject({ moveUp: true, moveDown: false });
    expect(row('update', 'drag').allows).toMatchObject({ moveUp: false, moveDown: true });
    expect(row('update', 'lift').allows).toMatchObject({ moveUp: true, moveDown: false });
  });

  it('enabled defaults to on; a custom module is marked, an undescribed one is unknown', () => {
    expect(row('update', 'drag').enabled).toBe(true);
    expect(row('update', 'lift')).toMatchObject({ enabled: false, custom: true, unknown: false });
    const m2 = buildStackModel(
      doc(),
      MODULES.filter((x) => x.module !== 'lift.glsl'),
    );
    expect(m2.stages[2]!.rows[2]).toMatchObject({ unknown: true, params: [] });
  });

  it('param rows: literal / bind / expr, defaults, bind offered only for non-codegen float / int in initialize / update', () => {
    const drag = row('update', 'drag').params;
    expect(drag[0]).toMatchObject({
      name: 'coefficient',
      mode: 'bind',
      bind: 'particle.age01',
      canBind: true,
      explicit: true,
      value: 1,
      unit: 's',
      min: 0,
    });
    expect(drag[1]).toMatchObject({
      mode: 'value',
      value: 'a',
      explicit: false,
      canBind: false,
      options: ['a', 'b'],
    });
    expect(drag[2]).toMatchObject({ codegen: true, canBind: false });
    expect(drag[3]).toMatchObject({ type: 'bool', value: true, canBind: false });
    expect(row('initialize', 'life2').params[0]).toMatchObject({
      mode: 'expr',
      expr: '1.0 + particle.age',
      canBind: true,
    });
    expect(row('initialize', 'pos').params[0]).toMatchObject({ mode: 'value', value: 2 });
    expect(row('render', 'bb').params[0]!.canBind).toBe(false);
    expect(row('initialize', 'life').hasParamsObject).toBe(false);
  });
});

describe('ids', () => {
  it('are unique across the stacks and valid', () => {
    const d = doc();
    const upd = d.update as StackModule[];
    expect(uniqueId(d, 'Drag')).toBe('Drag');
    expect(uniqueId(d, 'lift.glsl')).toBe('lift2');
    upd.push({ id: 'lift2', module: 'x' });
    expect(uniqueId(d, 'lift.glsl')).toBe('lift3');
    expect(uniqueId(d, '3d-noise.glsl')).toMatch(/^[A-Za-z][A-Za-z0-9_]{0,31}$/);
    expect(uniqueId(d, 'A'.repeat(40))).toHaveLength(32);
    upd.push({ id: 'A'.repeat(32), module: 'x' });
    const id = uniqueId(d, 'A'.repeat(40));
    expect(id).toHaveLength(32);
    expect(id.endsWith('2')).toBe(true);
  });
  it('a swapped module frees its own id', () => {
    expect(uniqueId(doc(), 'Billboard', 'bb')).toBe('Billboard');
    expect(uniqueId(doc(), 'bb', 'bb')).toBe('bb');
  });
});

describe('operations: 1 operation = 1 apply, and undo restores the document', () => {
  const cases: [string, () => StackEdit | null, (d: StackDoc) => void][] = [
    [
      'toggle off',
      () => ops.toggleEnabled(doc(), 'update', 'drag'),
      (d) => expect(d.update[0]!.enabled).toBe(false),
    ],
    [
      'toggle on (enabled absent -> false -> true)',
      () => ops.toggleEnabled(doc(), 'update', 'lift'),
      (d) => expect(d.update[2]!.enabled).toBe(true),
    ],
    [
      'add at index',
      () => ops.addModule(doc(), 'update', 'lift.glsl', 1),
      (d) => expect(d.update.map((m) => m.id)).toEqual(['drag', 'lift2', 'kill', 'lift']),
    ],
    [
      'add to update without an index goes before the kills module (G3-7)',
      () => ops.addModule(doc(), 'update', 'Drag'),
      (d) => expect(d.update.map((m) => m.id)).toEqual(['drag', 'Drag', 'kill', 'lift']),
    ],
    [
      'add appends by default',
      () => ops.addModule(doc(), 'initialize', 'Lifetime'),
      (d) => expect(d.initialize.at(-1)).toEqual({ id: 'Lifetime', module: 'Lifetime' }),
    ],
    [
      'add before the position source clamps to after it',
      () => ops.addModule(doc(), 'initialize', 'Lifetime', 0),
      (d) => expect(d.initialize[0]!.id).toBe('pos'),
    ],
    [
      'remove',
      () => ops.removeModule(doc(), 'update', 'lift'),
      (d) => expect(d.update.map((m) => m.id)).toEqual(['drag', 'kill']),
    ],
    [
      'move down',
      () => ops.moveDown(doc(), 'update', 'drag'),
      (d) => expect(d.update.map((m) => m.id)).toEqual(['kill', 'drag', 'lift']),
    ],
    [
      'move up keeps params and enabled',
      () => ops.moveUp(doc(), 'update', 'lift'),
      (d) => {
        expect(d.update.map((m) => m.id)).toEqual(['drag', 'lift', 'kill']);
        expect(d.update[1]).toEqual({ id: 'lift', module: 'lift.glsl', enabled: false });
      },
    ],
    [
      'move to index',
      () => ops.moveModule(doc(), 'update', 'drag', 2),
      (d) => expect(d.update.map((m) => m.id)).toEqual(['kill', 'lift', 'drag']),
    ],
    [
      'duplicate',
      () => ops.duplicateModule(doc(), 'initialize', 'life2'),
      (d) => {
        expect(d.initialize.map((m) => m.id)).toEqual(['pos', 'life', 'life2', 'Lifetime']);
        expect(d.initialize[3]!.params).toEqual(d.initialize[2]!.params);
      },
    ],
    [
      'set value',
      () => ops.setParam(doc(), 'update', 'drag', 'coefficient', 3),
      (d) => expect(d.update[0]!.params!['coefficient']).toBe(3),
    ],
    [
      'set bind',
      () => ops.setParamBind(doc(), 'initialize', 'pos', 'radius', 'particle.age'),
      (d) => expect(d.initialize[0]!.params!['radius']).toEqual({ bind: 'particle.age' }),
    ],
    [
      'set expr',
      () => ops.setParamExpr(doc(), 'update', 'drag', 'coefficient', '2.0 * particle.age01'),
      (d) => expect(d.update[0]!.params!['coefficient']).toEqual({ expr: '2.0 * particle.age01' }),
    ],
    [
      'swap emitter',
      () => ops.setSingleModule(doc(), 'emitter', 'Other'),
      (d) => expect(d.emitter).toEqual([{ id: 'Other', module: 'Other' }]),
    ],
    [
      'swap render',
      () => ops.setSingleModule(doc(), 'render', 'Billboard2'),
      (d) => expect(d.render[0]).toEqual({ id: 'Billboard2', module: 'Billboard2' }),
    ],
    [
      'swap the position source',
      () => ops.setSingleModule(doc(), 'initialize', 'Box'),
      (d) => expect(d.initialize[0]).toEqual({ id: 'Box', module: 'Box' }),
    ],
  ];

  for (const [name, make, check] of cases) {
    it(`${name}: one apply (one undo step); undo restores, redo reapplies`, () => {
      const before = doc();
      const e = make();
      const h = run(before, e);
      expect(h.undo).toHaveLength(1);
      expect(e!.label.length).toBeGreaterThan(0);
      check(h.doc as StackDoc);
      expect(undoDoc(h)).not.toBeNull();
      expect(h.doc).toEqual(before);
      const after = structuredClone(JSON.parse(JSON.stringify(e!.ops)));
      expect(after).toEqual(e!.ops);
      expect(redoDoc(h)).not.toBeNull();
      check(h.doc as StackDoc);
    });
  }

  it('a reorder is remove + insert in the same apply, never a set of the array', () => {
    const e = ops.moveDown(doc(), 'update', 'drag')!;
    expect(e.ops.map((o) => o.op)).toEqual(['test', 'remove', 'insert']);
    expect(e.ops.every((o) => o.path.length <= 2 && o.path[0] === 'update')).toBe(true);
  });

  it('ops do not share objects with the document', () => {
    const d = doc();
    const e = ops.moveModule(d, 'update', 'drag', 1)!;
    const ins = e.ops[2] as { value: object };
    expect(ins.value).not.toBe(d.update[0]);
  });

  it('params on a module with no `params`: the whole object is set (a path into it is refused)', () => {
    const d = doc();
    const e = ops.setParam(d, 'initialize', 'life', 'seconds', 4)!;
    expect(e.ops).toEqual([
      { op: 'test', path: ['initialize', 'life', 'params'] },
      { op: 'set', path: ['initialize', 'life', 'params'], value: { seconds: 4 } },
    ]);
    expect(run(d, e).doc).toMatchObject({ initialize: [{}, { params: { seconds: 4 } }, {}] });
    // what the naive op would do
    const h = createDocHistory({ doc: structuredClone(d) });
    const bad = applyDoc(h, [
      { op: 'set', path: ['initialize', 'life', 'params', 'seconds'], value: 4 },
    ]);
    expect(bad.ok).toBe(false);
    // with a params object: a single-key set that leaves the other keys
    const e2 = ops.setParam(d, 'initialize', 'pos', 'radius', 5)!;
    expect(e2.ops).toEqual([
      { op: 'set', path: ['initialize', 'pos', 'params', 'radius'], value: 5 },
    ]);
  });

  it('G-R1 F7: two params of a fresh module changed from one stale copy: the second apply fails, the first value stays', () => {
    const d = doc(); // the editor's copy: `life` has no params yet
    const h = run(d, ops.setParam(d, 'initialize', 'life', 'seconds', 4));
    // the second change is built before the editor refetched the document
    const second = applyDoc(h, ops.setParam(d, 'initialize', 'life', 'jitter', 9)!.ops as DocOp[]);
    expect(second.ok).toBe(false);
    expect((h.doc as StackDoc).initialize[1]!.params).toEqual({ seconds: 4 });
    // from the refetched document it applies and keeps both
    const fresh = h.doc as StackDoc;
    const again = applyDoc(
      h,
      ops.setParam(fresh, 'initialize', 'life', 'jitter', 9)!.ops as DocOp[],
    );
    expect(again.ok).toBe(true);
    expect((h.doc as StackDoc).initialize[1]!.params).toEqual({ seconds: 4, jitter: 9 });
  });

  it('G-R1 F7: a move built from a copy older than the module fails instead of undoing a change', () => {
    const d = doc();
    const h = createDocHistory({ doc: structuredClone(d) });
    applyDoc(h, [{ op: 'set', path: ['update', 'drag', 'params', 'coefficient'], value: 7 }]);
    const move = applyDoc(h, ops.moveModule(d, 'update', 'drag', 1)!.ops as DocOp[]);
    expect(move.ok).toBe(false);
    expect((h.doc as StackDoc).update[0]!.params!['coefficient']).toBe(7);
  });

  it('refuses what the row does not allow (null, no ops)', () => {
    const d = doc();
    expect(ops.toggleEnabled(d, 'update', 'kill')).toBeNull();
    expect(ops.removeModule(d, 'update', 'kill')).toBeNull();
    expect(ops.duplicateModule(d, 'update', 'kill')).toBeNull();
    expect(ops.removeModule(d, 'emitter', 'rate')).toBeNull();
    expect(ops.addModule(d, 'render', 'Billboard')).toBeNull();
    expect(ops.moveUp(d, 'update', 'drag')).toBeNull();
    expect(ops.moveDown(d, 'update', 'lift')).toBeNull();
    expect(ops.moveUp(d, 'initialize', 'life')).toBeNull();
    expect(ops.moveModule(d, 'initialize', 'life2', 0)).toEqual(
      ops.moveModule(d, 'initialize', 'life2', 1),
    );
    expect(ops.moveModule(d, 'initialize', 'pos', 2)).toBeNull();
    expect(ops.setSingleModule(d, 'update', 'Drag')).toBeNull();
    expect(ops.setSingleModule(d, 'render', 'Billboard')).toBeNull();
    expect(ops.toggleEnabled(d, 'update', 'nope')).toBeNull();
    expect(ops.setParam(d, 'update', 'nope', 'x', 1)).toBeNull();
  });
});

describe('locateVfxError: every error shape', () => {
  const d = doc();
  it('<stage>.<id>.params.<param>: value type / range', () => {
    expect(locateVfxError('update.drag.params.coefficient: must be >= 0', d)).toMatchObject({
      stage: 'update',
      moduleId: 'drag',
      param: 'coefficient',
      message: 'must be >= 0',
    });
    expect(
      locateVfxError('update.drag.params.coefficient: must be >= 0', d).column,
    ).toBeUndefined();
  });
  it('G3-4b: the output prefixes the effect file (`vfx/<name>.vfx.json: `); it is skipped', () => {
    expect(
      locateVfxError(
        'vfx/fx.vfx.json: update.drag.coefficient:23: Expected LeftParen, found RightParen',
        d,
      ),
    ).toMatchObject({
      stage: 'update',
      moduleId: 'drag',
      param: 'coefficient',
      column: 23,
      message: 'Expected LeftParen, found RightParen',
      text: 'vfx/fx.vfx.json: update.drag.coefficient:23: Expected LeftParen, found RightParen',
    });
  });
  it('<stage>.<id>.<param>: bind, and with :<column> for an expression', () => {
    expect(locateVfxError('update.drag.coefficient: unknown bind "x"', d)).toMatchObject({
      stage: 'update',
      moduleId: 'drag',
      param: 'coefficient',
      message: 'unknown bind "x"',
    });
    const e = locateVfxError('initialize.life2.seconds:7: unexpected token', d);
    expect(e).toMatchObject({
      stage: 'initialize',
      moduleId: 'life2',
      param: 'seconds',
      column: 7,
      message: 'unexpected token',
    });
  });
  it('a vecN component param keeps its dots', () => {
    expect(locateVfxError('update.drag.params.dir.x: bad', d).param).toBe('dir.x');
  });
  it('<stage>.<id>: module', () => {
    expect(locateVfxError('update.drag: unknown module "Dragg"', d)).toMatchObject({
      stage: 'update',
      moduleId: 'drag',
      message: 'unknown module "Dragg"',
    });
    expect(locateVfxError('update.drag: x', d).param).toBeUndefined();
  });
  it('a module file error under a stack entry: file + line + module id', () => {
    const e = locateVfxError('update.lift: lift.glsl:9: undeclared identifier', d);
    expect(e).toMatchObject({ stage: 'update', moduleId: 'lift', file: 'lift.glsl', line: 9 });
  });
  it('<stage>[<i>]: resolves the index through the document', () => {
    expect(locateVfxError('update[1].module: expected a string', d)).toMatchObject({
      stage: 'update',
      moduleId: 'kill',
      message: 'expected a string',
    });
    expect(locateVfxError('update[9]: expected an object', d)).toMatchObject({
      stage: 'update',
      message: 'expected an object',
    });
    expect(locateVfxError('update[9]: expected an object', d).moduleId).toBeUndefined();
    expect(locateVfxError('update[1]: x', null).moduleId).toBeUndefined();
  });
  it('<stage>: stage level, and params: global', () => {
    const e = locateVfxError(
      'update: exactly one AgeAndKill (kills) module is required (got none)',
      d,
    );
    expect(e).toMatchObject({
      stage: 'update',
      message: 'exactly one AgeAndKill (kills) module is required (got none)',
    });
    expect(e.moduleId).toBeUndefined();
    expect(locateVfxError('params: more than 64 slots', d)).toMatchObject({
      message: 'more than 64 slots',
    });
    expect(locateVfxError('params: more than 64 slots', d).stage).toBeUndefined();
  });
  it('<file>.glsl:<line>: a module file error finds its entry', () => {
    expect(locateVfxError('lift.glsl:12: syntax error', d)).toMatchObject({
      file: 'lift.glsl',
      line: 12,
      stage: 'update',
      moduleId: 'lift',
      message: 'syntax error',
    });
    expect(locateVfxError('other.glsl:3: x', d)).toMatchObject({ file: 'other.glsl', line: 3 });
    expect(locateVfxError('other.glsl:3: x', d).moduleId).toBeUndefined();
  });
  it('lane <id>: a failed rebuild', () => {
    expect(locateVfxError('lane main: pipeline creation failed', d)).toMatchObject({
      lane: 'main',
      message: 'pipeline creation failed',
    });
  });
  it('anything else is only a message (the panel-wide error)', () => {
    expect(locateVfxError('effect: expected an object', d)).toEqual({
      message: 'effect: expected an object',
      text: 'effect: expected an object',
    });
    expect(locateVfxError('something odd', null).stage).toBeUndefined();
  });

  it('effectErrorText drops the effect file prefix for display (G3-7)', () => {
    expect(effectErrorText('vfx/pointcloud.vfx.json: update.drag.params.coefficient: bad')).toBe(
      'update.drag.params.coefficient: bad',
    );
    expect(effectErrorText('update.drag: x')).toBe('update.drag: x');
  });
});

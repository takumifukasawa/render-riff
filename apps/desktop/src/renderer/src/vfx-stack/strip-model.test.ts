// G3-4b: the pure parts of the param rows and the panel's error strip.
import { describe, expect, it } from 'vitest';
import type { VfxGetResult } from '../../../shared/api/methods-vfx';
import type { ParamRowModel, StackDoc } from './model';
import {
  errorStrip,
  modeOfShown,
  numberFieldSpec,
  paramModeItems,
  placeParamErrors,
  stackErrorTexts,
} from './strip-model';

const DOC: StackDoc = {
  emitter: [{ id: 'emit', module: 'PointEmitter' }],
  initialize: [{ id: 'pos', module: 'SpherePosition' }],
  update: [
    { id: 'drag', module: 'Drag', params: { coefficient: { expr: '1.0 - age01' } } },
    { id: 'kill', module: 'AgeAndKill' },
  ],
  render: [{ id: 'points', module: 'Points' }],
};

const GET: VfxGetResult = {
  name: 'fx',
  status: 'ok',
  effect: DOC,
  problems: ['update.kill: curl.glsl:3: bad'],
  lanes: [],
  canUndo: true,
  canRedo: false,
  modules: [],
};

const param = (extra: Partial<ParamRowModel> = {}): ParamRowModel => ({
  name: 'k',
  type: 'float',
  doc: '',
  codegen: false,
  default: 1,
  mode: 'value',
  value: 1,
  explicit: false,
  canBind: true,
  ...extra,
});

describe('stackErrorTexts', () => {
  it('the edit errors, the file problems and a failed rebuild, once each', () => {
    const texts = stackErrorTexts({
      errors: ['update.drag.coefficient:7: unknown name', 'params: x'],
      get: {
        ...GET,
        problems: ['params: x'],
        build: { status: 'failed', revision: 3, errors: ['lane l1: kernel failed'] },
      },
    });
    expect(texts).toEqual([
      'update.drag.coefficient:7: unknown name',
      'params: x',
      'lane l1: kernel failed',
    ]);
  });
  it('a successful rebuild adds nothing', () => {
    const texts = stackErrorTexts({
      errors: [],
      get: { ...GET, problems: [], build: { status: 'applied', revision: 1, errors: [] } },
    });
    expect(texts).toEqual([]);
  });
});

describe('placeParamErrors', () => {
  it('an error naming a param lands on stage.id.param, with its expression column', () => {
    const m = placeParamErrors(
      [
        'update.drag.coefficient:7: unknown name',
        'update.drag.params.coefficient: must be >= 0',
        'update.drag: module error',
        'params: whole file',
      ],
      DOC,
    );
    expect([...m.keys()]).toEqual(['update.drag.coefficient']);
    expect(m.get('update.drag.coefficient')).toEqual({
      messages: ['column 7: unknown name', 'must be >= 0'],
      column: 7,
    });
  });
});

describe('errorStrip', () => {
  it('ok: no error, no notice', () => {
    const m = errorStrip({ errors: [], notice: null, get: { ...GET, problems: [] }, doc: DOC }, 0);
    expect(m).toMatchObject({ entries: [], index: 0, buildFailed: false, notice: null });
  });
  it('the chosen error (wrapping), its count, and where it points', () => {
    const st = {
      errors: ['update.drag.coefficient:7: unknown name'],
      notice: 'update.drag.coefficient:7: unknown name',
      get: GET,
      doc: DOC,
    };
    const m = errorStrip(st, 3);
    expect(m.entries.map((e) => e.text)).toEqual([
      'update.drag.coefficient:7: unknown name',
      'update.kill: curl.glsl:3: bad',
    ]);
    expect(m.index).toBe(1);
    expect(m.entries[0]).toMatchObject({ stage: 'update', moduleId: 'drag', column: 7 });
    // the notice repeats the first error: not shown twice
    expect(m.notice).toBeNull();
  });
  it('warnings of an applied edit show instead of OK, behind every error and notice', () => {
    const ok = { errors: [], notice: null, get: { ...GET, problems: [] }, doc: DOC };
    const warnings = ['MIDI slot 0: a', 'entity e: b'];
    expect(errorStrip({ ...ok, warnings }, 0)).toMatchObject({
      entries: [],
      notice: null,
      warnings: 'MIDI slot 0: a\nentity e: b',
    });
    expect(errorStrip({ ...ok, warnings: [] }, 0).warnings).toBeNull();
    expect(errorStrip({ ...ok, warnings, notice: 'x' }, 0).warnings).toBeNull();
    expect(errorStrip({ ...ok, warnings, errors: ['x'] }, 0).warnings).toBeNull();
  });
  it('a failed rebuild: buildFailed (the strip offers Undo)', () => {
    const m = errorStrip(
      {
        errors: [],
        notice: null,
        get: {
          ...GET,
          problems: [],
          build: { status: 'failed', revision: 2, errors: ['lane a: pipeline failed'] },
        },
        doc: DOC,
      },
      0,
    );
    expect(m.buildFailed).toBe(true);
    expect(m.entries.map((e) => e.lane)).toEqual(['a']);
  });
  it('a notice that is not an error (a refused op, a lost link) shows on its own', () => {
    const m = errorStrip(
      { errors: [], notice: 'engine unlinked', get: { ...GET, problems: [] }, doc: DOC },
      0,
    );
    expect(m.notice).toBe('engine unlinked');
  });
});

describe('param fields', () => {
  it('the mode shown follows a held value first', () => {
    expect(modeOfShown(param(), undefined)).toBe('value');
    expect(modeOfShown(param({ mode: 'bind', bind: 'age01' }), undefined)).toBe('bind');
    expect(modeOfShown(param(), { expr: 'x' })).toBe('expr');
    expect(modeOfShown(param({ mode: 'expr' }), 2)).toBe('value');
  });
  it('mode items: the current one marked, bind off without binds', () => {
    const items = paramModeItems('bind', false);
    expect(items.map((i) => i.id)).toEqual(['value', 'bind', 'expr']);
    expect(items[1]).toMatchObject({ enabled: false });
    expect(paramModeItems('expr', true).find((i) => i.id === 'expr')?.marks).toBeTruthy();
  });
  it('number spec: int steps whole numbers, a range divides into 400 steps', () => {
    expect(numberFieldSpec(param({ type: 'int' }))).toMatchObject({ precision: 0 });
    expect(numberFieldSpec(param({ min: 0, max: 4 }))).toMatchObject({ step: 0.01 });
    expect(numberFieldSpec(param()).precision).toBeGreaterThan(0);
  });
});

describe('VX3b2: a refused edit', () => {
  const st = { errors: ['update.drag.k: reads local.gain'], notice: null, get: GET, doc: DOC };
  it('says that it was not applied, next to its own reason only', () => {
    expect(errorStrip({ ...st, refused: 'apply' }, 0).refused).toBe('Edit not applied');
    expect(errorStrip({ ...st, refused: 'undo' }, 0).refused).toBe('Undo not applied');
    // the second entry is a problem of the file
    expect(errorStrip({ ...st, refused: 'apply' }, 1).refused).toBeNull();
    expect(errorStrip({ ...st, refused: null }, 0).refused).toBeNull();
  });
  it('without a located error the notice is the reason', () => {
    const m = errorStrip({ errors: [], notice: 'gone', get: null, doc: DOC, refused: 'apply' }, 0);
    expect(m).toMatchObject({ refused: 'Edit not applied', notice: 'gone' });
  });
});

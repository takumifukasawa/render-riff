import { describe, expect, it } from 'vitest';
import {
  applyPreset,
  capturePreset,
  defaultRemoteLayout,
  layoutParams,
  parseRemoteLayout,
  serializeRemoteLayout,
  withPreset,
  withRenamedRemoteParams,
  withoutPreset,
  type RemoteLayout,
} from './layout';

const file = (o: object) => JSON.stringify({ kind: 'render-riff.remote', version: 1, ...o });
const good = {
  pages: [
    {
      name: 'Lanes',
      controls: [
        { type: 'fader', param: 'vfx.pointcloud.throttle', label: 'PC' },
        { type: 'xy', x: 'grade.vignette.intensity', y: 'grade.vignette.smoothness' },
        { type: 'toggle', param: 'field.enabled' },
        { type: 'button', param: 'particles.reset' },
      ],
    },
  ],
  presets: [{ name: 'A', values: { 'field.enabled': true, 'vfx.pointcloud.throttle': 0.5 } }],
};

describe('parseRemoteLayout', () => {
  it('parses the documented example and round-trips', () => {
    const r = parseRemoteLayout(file(good));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.layout.pages[0]!.controls).toHaveLength(4);
    expect(r.layout.pages[0]!.controls[0]).toEqual({
      type: 'fader',
      param: 'vfx.pointcloud.throttle',
      label: 'PC',
    });
    const again = parseRemoteLayout(serializeRemoteLayout(r.layout));
    expect(again).toEqual(r);
  });
  it('presets are optional', () => {
    const r = parseRemoteLayout(file({ pages: [] }));
    expect(r).toEqual({ ok: true, layout: { pages: [], presets: [] } });
  });
  it('names the path of each problem', () => {
    const r = parseRemoteLayout(
      file({
        pages: [
          {
            name: 'P',
            controls: [{ type: 'fader' }, { type: 'xy', x: 'a.b', y: 3 }, { type: 'knob' }],
          },
        ],
        presets: [
          { name: 'A', values: { 'a.b': {} } },
          { name: 'A', values: {} },
        ],
      }),
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const paths = r.errors.map((e) => e.path);
    expect(paths).toEqual([
      'pages[0].controls[0].param',
      'pages[0].controls[1].y',
      'pages[0].controls[2].type',
      'presets[0].values.a.b',
      'presets[1].name',
    ]);
  });
  it('rejects bad JSON, wrong kind / version, non-object', () => {
    expect(parseRemoteLayout('{').ok).toBe(false);
    expect(parseRemoteLayout('[]')).toEqual({
      ok: false,
      errors: [{ path: '$', message: 'must be an object' }],
    });
    const r = parseRemoteLayout(JSON.stringify({ kind: 'x', version: 2, pages: 1 }));
    expect(r.ok ? [] : r.errors.map((e) => e.path)).toEqual(['kind', 'version', 'pages']);
  });
});

describe('defaultRemoteLayout', () => {
  it('builds one page from bound slots, once each, with kinds', () => {
    const l = defaultRemoteLayout([
      'vfx.pointcloud.throttle',
      null,
      'field.enabled',
      'vfx.pointcloud.throttle',
      'particles.reset',
    ]);
    expect(l.pages).toHaveLength(1);
    expect(l.pages[0]!.controls).toEqual([
      { type: 'fader', param: 'vfx.pointcloud.throttle' },
      { type: 'toggle', param: 'field.enabled' },
      { type: 'button', param: 'particles.reset' },
    ]);
    expect(l.presets).toEqual([]);
  });
});

describe('withRenamedRemoteParams (M4R)', () => {
  it('a preset with values for both names keeps the renamed one; other ids stay', () => {
    const values = { 'post.b.mix': 1, 'post.ab.mix': 2, 'post.a.mix': 3 };
    const r = withRenamedRemoteParams(
      { pages: [], presets: [{ name: 'S', values }] },
      { from: 'post.a.', to: 'post.b.' },
    );
    expect(r).toEqual({
      json: { pages: [], presets: [{ name: 'S', values: { 'post.ab.mix': 2, 'post.b.mix': 3 } }] },
      ids: ['post.a.mix'],
    });
  });
});

describe('presets', () => {
  const layout = (parseRemoteLayout(file(good)) as { layout: RemoteLayout }).layout;
  it('layoutParams lists distinct ids', () => {
    expect(layoutParams(layout)).toEqual([
      'vfx.pointcloud.throttle',
      'grade.vignette.intensity',
      'grade.vignette.smoothness',
      'field.enabled',
      'particles.reset',
    ]);
  });
  it('apply keeps only layout params and reports unknown ids', () => {
    const r = applyPreset(layout, { name: 'x', values: { 'field.enabled': false, 'nope.id': 1 } });
    expect(r).toEqual({ values: { 'field.enabled': false }, unknown: ['nope.id'] });
  });
  it('capture reads layout params only, skipping unknown', () => {
    const p = capturePreset(layout, 'N', (id) =>
      id === 'field.enabled' ? true : id === 'vfx.pointcloud.throttle' ? 0.25 : undefined,
    );
    expect(p).toEqual({
      name: 'N',
      values: { 'vfx.pointcloud.throttle': 0.25, 'field.enabled': true },
    });
  });
  it('withPreset replaces by name or appends; withoutPreset removes', () => {
    const a = withPreset(layout, { name: 'A', values: {} });
    expect(a.presets).toEqual([{ name: 'A', values: {} }]);
    const b = withPreset(a, { name: 'B', values: {} });
    expect(b.presets.map((p) => p.name)).toEqual(['A', 'B']);
    expect(withoutPreset(b, 'A').presets.map((p) => p.name)).toEqual(['B']);
  });
});

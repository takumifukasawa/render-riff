import { describe, expect, it } from 'vitest';
import { createSceneRegistry, registerComponentType } from '@render-riff/scene';
import { createTimelineAsset, type TimelineAsset } from '@render-riff/timeline';
import { curveBinds, toShownCurves, type CurvesScale } from './curve-view';
import { curveLabelOf, drawCurves, gridStep, stepDecimals, type CurvesScene } from './curve-draw';
import { curvesAsset, cubic, x1 } from './curve-fixtures';
import { curveTokens, recordingCtx } from './curve-draw-fixtures';
import { keyRefId } from './gesture-refs';

const W = 800;
const H = 300;
const TPF = 400; // 24000 / 60
const scale: CurvesScale = { originTick: 0, pxPerTick: 4 / TPF, valueTop: 12, pxPerValue: 20 };
const X = 'mv/transform.t:0';
const Y = 'mv/transform.t:1';
const ids = (...c: string[]) =>
  toShownCurves(
    c.map((k) => {
      const i = k.indexOf('/');
      return { trackId: k.slice(0, i), curve: k.slice(i + 1) };
    }),
  );

function run(partial: Partial<CurvesScene> & Pick<CurvesScene, 'curves'>, asset?: TimelineAsset) {
  const { ctx, calls } = recordingCtx();
  const a = asset ?? curvesAsset();
  const stats = drawCurves(ctx, W, H, curveTokens, {
    asset: a,
    scale,
    duration: a.duration,
    ...partial,
  });
  return { calls, stats };
}
const count = (calls: { op: string }[], op: string) => calls.filter((c) => c.op === op).length;

describe('drawCurves', () => {
  it('no curves: background, grid, zero line and the end line only', () => {
    const { calls, stats } = run({ curves: [] });
    expect(stats).toEqual({ curves: 0, vertices: 0, keys: 0, handles: 0 });
    expect(calls[0]).toMatchObject({ op: 'fillRect', fillStyle: 'laneBg' });
    expect(calls.some((c) => c.op === 'fillRect' && c.fillStyle === 'zero')).toBe(true);
    expect(calls.some((c) => c.op === 'fillRect' && c.fillStyle === 'grid')).toBe(true);
    expect(count(calls, 'stroke')).toBe(0);
  });

  it('value axis labels sit on the grid lines', () => {
    const { calls } = run({ curves: [] });
    const labels = calls.filter((c) => c.op === 'fillText').map((c) => c.args[0]);
    expect(labels).toContain('0');
    expect(labels).toContain('10');
  });

  it('draws a curve in its channel colour with keys and a letter', () => {
    const { calls, stats } = run({ curves: ids(X) });
    expect(stats.curves).toBe(1);
    expect(stats.keys).toBe(4); // c1: 3 keys, c2: 1
    expect(calls.filter((c) => c.op === 'fill' && c.fillStyle === 'cx')).toHaveLength(4);
    expect(calls.some((c) => c.op === 'stroke' && c.strokeStyle === 'cx')).toBe(true);
    const letter = calls.find((c) => c.op === 'fillText' && c.fillStyle === 'cx');
    expect(letter!.args[0]).toBe('x');
  });

  it('RC7: keys use the Dope glyphs: shape by interpolation, half shapes where the sides differ', () => {
    const a = curvesAsset();
    const keys = (a.tracks[0] as { clips: { curves: { keys: { interpolation: string }[] }[] }[] })
      .clips[0]!.curves[0]!.keys;
    keys[0]!.interpolation = 'linear';
    keys[1]!.interpolation = 'constant';
    keys[2]!.interpolation = 'cubic';
    const { calls, stats } = run({ curves: ids(X) }, a);
    expect(stats.keys).toBe(4);
    // c2's cubic key: a full circle; c1's last key: left square, right circle = one half arc
    expect(count(calls, 'arc')).toBe(2);
    const plain = run({ curves: ids(X) });
    expect(count(plain.calls, 'arc')).toBe(4);
  });

  it('draws curves in the given order (the last on top)', () => {
    const { calls } = run({ curves: ids(Y, X) });
    const firstFill = (color: string) =>
      calls.findIndex((c) => c.op === 'fill' && c.fillStyle === color);
    expect(firstFill('cy')).toBeLessThan(firstFill('cx'));
  });

  it('hold: dashed to the next clip of the curve, and before the first clip; param none', () => {
    const { calls } = run({ curves: ids(X) });
    const dashed = calls.filter((c) => c.op === 'setLineDash' && (c.args[0] as number[]).length);
    // c1 -> c2 gap, and after c2 to the view edge (pre of c1 starts at the view edge: frame 10)
    expect(dashed.length).toBe(3);
    const p = run({ curves: ids('p1/:') });
    expect(
      p.calls.filter((c) => c.op === 'setLineDash' && (c.args[0] as number[]).length),
    ).toHaveLength(0);
  });

  it('no dash between clips when the extrapolation is none', () => {
    const a = curvesAsset();
    const clip = (
      a.tracks[0] as { clips: { postExtrapolation?: 'none'; preExtrapolation?: 'none' }[] }
    ).clips;
    for (const c of clip) {
      c.postExtrapolation = 'none';
      c.preExtrapolation = 'none';
    }
    const { calls } = run({ curves: ids(X) }, a);
    expect(
      calls.filter((c) => c.op === 'setLineDash' && (c.args[0] as number[]).length),
    ).toHaveLength(0);
  });

  it('shades clip ease ranges', () => {
    const a = curvesAsset();
    const c1 = (a.tracks[0] as { clips: { easeIn?: { ticks: number } }[] }).clips[0]!;
    c1.easeIn = { ticks: 10 * TPF };
    (c1 as { preExtrapolation?: string }).preExtrapolation = 'none';
    const { calls } = run({ curves: ids(X) }, a);
    const shade = calls.filter((c) => c.op === 'fillRect' && c.fillStyle === 'easeShade');
    expect(shade).toHaveLength(1);
    expect(shade[0]!.args).toEqual([40, 0, 40, H]);
  });

  it('selected key: selected colour, a handle on each cubic side; invalid: invalid colour', () => {
    const ref = x1(20, TPF);
    const marks = (invalid: boolean) => ({ keys: new Set([keyRefId(ref)]), invalid });
    const ok = run({ curves: ids(X), marks: marks(false) });
    expect(ok.stats.handles).toBe(2);
    expect(ok.calls.filter((c) => c.op === 'fill' && c.fillStyle === 'keySelected')).toHaveLength(
      1,
    );
    expect(ok.calls.some((c) => c.op === 'fillRect' && c.fillStyle === 'handle')).toBe(true);
    const bad = run({ curves: ids(X), marks: marks(true) });
    expect(bad.calls.filter((c) => c.op === 'fill' && c.fillStyle === 'invalid')).toHaveLength(1);
  });

  it('unselected keys have no handles', () => {
    expect(run({ curves: ids(X) }).stats.handles).toBe(0);
  });

  it('readout: a box with the text inside the canvas', () => {
    const { calls } = run({ curves: [], readout: { x: W - 2, y: H - 2, text: 'f 20  7.5' } });
    const box = calls.filter((c) => c.op === 'strokeRect').at(-1)!.args as number[];
    expect(box[0]! + box[2]!).toBeLessThanOrEqual(W);
    expect(box[1]! + box[3]!).toBeLessThanOrEqual(H);
    expect(calls.at(-1)).toMatchObject({
      op: 'fillText',
      args: ['f 20  7.5', expect.any(Number), expect.any(Number)],
    });
  });

  it('a redraw binds nothing; an edited curve binds once', () => {
    const a = curvesAsset();
    run({ curves: ids(X, Y) }, a);
    const b0 = curveBinds();
    run({ curves: ids(X, Y) }, a);
    expect(curveBinds()).toBe(b0);
    const clip = (a.tracks[0] as { clips: { curves: { keys: unknown[] }[] }[] }).clips[0]!;
    clip.curves[0] = { ...clip.curves[0]!, keys: [...clip.curves[0]!.keys] } as never;
    run({ curves: ids(X, Y) }, a);
    expect(curveBinds()).toBe(b0 + 1);
  });

  it('only the visible time range is drawn', () => {
    const near = run({ curves: ids(X) });
    const far = drawFar();
    expect(far.stats.keys).toBe(0);
    expect(near.stats.keys).toBeGreaterThan(0);
  });
});

function drawFar() {
  const a = curvesAsset();
  const { ctx, calls } = recordingCtx();
  const stats = drawCurves(ctx, W, H, curveTokens, {
    asset: a,
    scale: { ...scale, originTick: 1000 * TPF },
    duration: a.duration,
    curves: ids(X),
  });
  return { calls, stats };
}

describe('labels', () => {
  const a = createTimelineAsset(1000);
  a.tracks = [
    {
      id: 't',
      kind: 'param',
      param: 'tint',
      clips: [
        {
          id: 'c',
          start: 0,
          duration: 1000,
          curves: [0, 1, 2, 3].map((channel) => ({ channel, keys: [cubic(0, 0)] })),
        },
      ],
    },
  ];
  it('colour params: r g b a by declared type; otherwise x y z w', () => {
    const shown = toShownCurves([0, 1, 2, 3].map((i) => ({ trackId: 't', curve: `:${i}` })));
    const color = new Set(['tint']);
    expect(shown.map((c) => curveLabelOf(a, c, color))).toEqual(['r', 'g', 'b', 'a']);
    expect(shown.map((c) => curveLabelOf(a, c, new Set()))).toEqual(['x', 'y', 'z', 'w']);
    expect(shown.map((c) => curveLabelOf(a, c))).toEqual(['x', 'y', 'z', 'w']);
  });
  it('a transform curve is never colour, even when its track id is in the set', () => {
    const t = curvesAsset();
    const [x] = ids(X);
    expect(curveLabelOf(t, x!, new Set(['mv']))).toBe('x');
  });
});

describe('RC2 M2 / M3: curve labels', () => {
  const registry = createSceneRegistry();
  registerComponentType(registry, {
    id: 'spin',
    label: 'Spin',
    owner: 'project',
    addable: true,
    defaultData: () => ({}),
    props: [{ key: 'tint', kind: 'color', label: 'Tint', default: [1, 1, 1] }],
  });
  const key = { tick: 0, value: 0, interpolation: 'linear' as const };
  const asset = createTimelineAsset(24_000);
  asset.tracks = [
    {
      id: 'mv',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'c',
          start: 0,
          duration: 1000,
          curves: [
            { property: 'transform.t', channel: 0, keys: [key] },
            { property: 'transform.s', channel: 0, keys: [key] },
            { component: 'spin', property: 'tint', channel: 1, keys: [key] },
          ],
        },
      ],
    },
  ];
  it('a component colour prop reads r g b a (registry prop kind)', () => {
    const [g] = toShownCurves([{ trackId: 'mv', curve: 'spin/tint:1' }], asset);
    expect(curveLabelOf(asset, g!, null, registry)).toBe('g');
    expect(curveLabelOf(asset, g!, null, createSceneRegistry())).toBe('y');
  });
  it('several properties: the label names the property', () => {
    const shown = toShownCurves(
      [
        { trackId: 'mv', curve: 'transform.t:0' },
        { trackId: 'mv', curve: 'transform.s:0' },
        { trackId: 'mv', curve: 'spin/tint:1' },
      ],
      asset,
    );
    expect(shown.map((c) => curveLabelOf(asset, c, null, registry))).toEqual([
      'Pos x',
      'Scl x',
      'tint g',
    ]);
  });
});

describe('RC2 M4: empty view', () => {
  it('no shown curves: one hint line, nothing else drawn for curves', () => {
    const { calls } = run({ curves: [] });
    expect(
      calls.some((c) => c.op === 'fillText' && /No curves shown/.test(String(c.args[0]))),
    ).toBe(true);
  });
  it('with curves there is no hint', () => {
    const { calls } = run({ curves: ids(X) });
    expect(
      calls.some((c) => c.op === 'fillText' && /No curves shown/.test(String(c.args[0]))),
    ).toBe(false);
  });
});

describe('grid', () => {
  it('steps are 1 / 2 / 5 x 10^n at least 40 px apart', () => {
    expect(gridStep(20)).toBe(2);
    expect(gridStep(100)).toBe(0.5);
    expect(gridStep(0.5)).toBe(100);
    for (const p of [0.013, 1, 7, 33, 250, 9000])
      expect(gridStep(p) * p).toBeGreaterThanOrEqual(40 - 1e-9);
  });
  it('decimals', () => {
    expect(stepDecimals(2)).toBe(0);
    expect(stepDecimals(0.5)).toBe(1);
    expect(stepDecimals(0.02)).toBe(2);
  });
});

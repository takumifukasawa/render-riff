import { describe, expect, it, vi } from 'vitest';
import {
  createRenderGraph,
  declareResource,
  graphErrors,
  graphPasses,
  moveGraphPass,
  runGraphFrame,
  setGraphPassEnabled,
  addGraphPass,
  validateGraph,
} from '../graph';
import type { GraphPass } from '../pass';
import { fakeDevice } from '../testing/fake-gpu';
import { DEFAULT_BLOOM_SETTINGS } from './bloom';
import { clearPass } from './clear';
import { declarePost, POST_TARGET_USAGE } from './post';
import { DEFAULT_TONEMAP_SETTINGS } from './tonemap';
import {
  addPostPass,
  createUserPostPass,
  movePostPass,
  type PostPoint,
  type UserPostPassOptions,
} from './user-post';

const PARAMS_AT = 28; // paramsPacked in the Frame uniform (floats)

function setup(activeScale?: number) {
  const device = fakeDevice();
  const g = createRenderGraph({ device, log: { warn: () => {} } });
  declareResource(g, { kind: 'texture', name: 'scene', usage: POST_TARGET_USAGE });
  addGraphPass(g, clearPass({ color: 'scene' }));
  declarePost(g, 'scene', {
    bloom: () => ({ ...DEFAULT_BLOOM_SETTINGS, enabled: false }),
    tonemap: () => DEFAULT_TONEMAP_SETTINGS,
  });
  const view = (name: string) => ({
    name,
    camera: null,
    resolution: { width: 256, height: 144 },
    ...(activeScale ? { activeScale } : {}),
  });
  const frame = (...views: string[]) => {
    device.log.calls.length = 0;
    runGraphFrame(g, (views.length ? views : ['v']).map(view), { time: 2, dt: 0.5, frameIndex: 0 });
    return device.log.calls;
  };
  const writes = () =>
    (device.queue as unknown as { writes: Array<[string, ArrayBuffer]> }).writes.map(
      ([label, b]) => [label, new Float32Array(b)] as const,
    );
  return { device, g, frame, writes };
}

const pipeline = () => ({ label: 'user' }) as unknown as GPURenderPipeline;
const user = (id: string, o: Partial<UserPostPassOptions> = {}) =>
  createUserPostPass({ id, pipeline, ...o });
const post = (g: Parameters<typeof graphPasses>[0]) =>
  graphPasses(g)
    .filter((p) => p.queue === 'post')
    .map((p) => p.name);

describe('user post passes: order', () => {
  it('goes after the slot of its point, before the next built-in pass', () => {
    const { g } = setup();
    for (const point of ['final', 'beforeBloom', 'afterTonemap'] as const)
      addPostPass(g, { point, priority: 0, pass: user(point) });
    expect(post(g)).toEqual([
      'fullPass.scene',
      'post:beforeBloom',
      'bloom',
      'tonemap',
      'fullPass.post',
      'post:afterTonemap',
      'grade',
      'gradeUser',
      'post:final',
    ]);
    expect(validateGraph(g, [{ name: 'v' }])).toEqual({ errors: [], warnings: [] });
  });

  it('priority ascending, ties by id in code-unit order, whatever the order of adding', () => {
    const { g } = setup();
    const add = (id: string, priority: number) =>
      addPostPass(g, { point: 'final', priority, pass: user(id) });
    add('b', 0);
    add('late', 10);
    add('a', 0);
    add('Z', 0); // code units: upper case first (a locale compare puts it last)
    add('early', -1.5);
    // a pass from code: a free name, the same number line
    addPostPass(g, { point: 'final', priority: 0, pass: { name: 'aa', queue: 'post' } });
    expect(post(g).slice(-6)).toEqual([
      'post:early',
      'post:Z',
      'post:a',
      'aa',
      'post:b',
      'post:late',
    ]);
  });

  it('refuses another queue and a priority that is not finite, and leaves the graph as it was', () => {
    const { g } = setup();
    const before = post(g);
    const bad: GraphPass = { name: 'x', queue: 'hud' };
    expect(() => addPostPass(g, { point: 'final', priority: 0, pass: bad })).toThrow(/queue/);
    expect(() =>
      addPostPass(g, { point: 'nope' as PostPoint, priority: 0, pass: user('n') }),
    ).toThrow(/unknown point/);
    expect(() => addPostPass(g, { point: 'final', priority: NaN, pass: user('n') })).toThrow(
      /priority/,
    );
    expect(post(g)).toEqual(before);
  });

  it('move: a new priority or point, no destroy, the enabled and failure state stay', () => {
    const { g, frame } = setup();
    let fail = true;
    const a = user('a', {
      pipeline: () => {
        if (fail) throw new Error('boom');
        return pipeline();
      },
    });
    const destroy = vi.spyOn(a, 'destroy');
    addPostPass(g, { point: 'final', priority: 0, pass: a });
    addPostPass(g, { point: 'final', priority: 1, pass: user('b') });
    frame();
    fail = false;
    movePostPass(g, 'post:a', { point: 'final', priority: 2 });
    expect(post(g).slice(-2)).toEqual(['post:b', 'post:a']);
    expect(graphErrors(g)).toMatchObject([{ pass: 'post:a', disabled: true }]);
    setGraphPassEnabled(g, 'post:b', false);
    movePostPass(g, 'post:b', { point: 'beforeBloom', priority: 0 });
    expect(post(g).slice(0, 3)).toEqual(['fullPass.scene', 'post:b', 'bloom']);
    expect(frame().some((c) => c === 'render post:b')).toBe(false);
    setGraphPassEnabled(g, 'post:b', true);
    expect(frame()).toContain('copyTextureToTexture v/post.scratch -> v/scene 256x144');
    expect(destroy).not.toHaveBeenCalled();
    expect(() => movePostPass(g, 'grade', { point: 'final', priority: 0 })).toThrow(/no post pass/);
  });
});

describe('user post passes: drawing', () => {
  it.each<[PostPoint, string]>([
    ['beforeBloom', 'scene'],
    ['afterTonemap', 'tonemapped'],
    ['final', 'graded'],
  ])('%s: one draw into the shared scratch, one copy to %s', (point, target) => {
    const { g, frame } = setup();
    addPostPass(g, { point, priority: 0, pass: user('a') });
    addPostPass(g, { point, priority: 1, pass: user('b') });
    const calls = frame();
    expect(calls.filter((c) => /post:|copyTextureToTexture/.test(c) && !/Buffer/.test(c))).toEqual([
      'render post:a',
      `copyTextureToTexture v/post.scratch -> v/${target} 256x144`,
      'render post:b',
      `copyTextureToTexture v/post.scratch -> v/${target} 256x144`,
    ]);
    expect(calls.filter((c) => c.startsWith('createTexture v/post.scratch'))).toEqual([
      'createTexture v/post.scratch 256x144 rgba16float',
    ]);
  });

  it('no enabled pass: scratch is not allocated and nothing is copied', () => {
    const { g, frame } = setup();
    const plain = [...frame('first')];
    addPostPass(g, { point: 'final', priority: 0, pass: user('a') });
    setGraphPassEnabled(g, 'post:a', false);
    const off = [...frame('other')];
    const textures = (calls: string[], view: string) =>
      calls.filter((c) => c.startsWith(`createTexture ${view}/`)).map((c) => c.replace(view, 'v'));
    expect(textures(off, 'other')).toEqual(textures(plain, 'first'));
    expect(off.join('\n')).not.toMatch(/post\.scratch|post:a|copyTexture/);
  });

  it('one Frame uniform per view; mix is the 16th param and user params stop at 15', () => {
    const { g, frame, writes } = setup();
    const params = Array.from({ length: 20 }, (_, i) => i + 1);
    addPostPass(g, {
      point: 'final',
      priority: 0,
      pass: user('a', { params: () => params, mix: () => 0.25 }),
    });
    addPostPass(g, { point: 'final', priority: 1, pass: user('b') });
    frame('v', 'w');
    const of = (label: string) => writes().find(([l]) => l === label)![1];
    for (const v of ['v', 'w']) {
      const u = of(`post:a frame ${v}`);
      expect([...u.slice(0, 4)]).toEqual([256, 144, 2, 0.5]);
      expect([...u.slice(PARAMS_AT, PARAMS_AT + 16)]).toEqual([...params.slice(0, 15), 0.25]);
      expect([...u.slice(46, 48)]).toEqual([0, 0]);
    }
    const b = of('post:b frame v');
    expect([...b.slice(PARAMS_AT, PARAMS_AT + 16)]).toEqual([...Array<number>(15).fill(0), 1]);
  });

  it('dynamic resolution: draws and copies only the active rect', () => {
    const { g, frame, writes, device } = setup(0.5);
    addPostPass(g, { point: 'final', priority: 0, pass: user('a') });
    expect(frame()).toContain('copyTextureToTexture v/post.scratch -> v/graded 128x72');
    expect(device.log.viewports!.slice(-2)).toEqual(['viewport 128x72', 'scissor 128x72']);
    const u = writes().find(([l]) => l === 'post:a frame v')![1];
    expect([...u.slice(0, 2), ...u.slice(46, 48)]).toEqual([128, 72, 128, 72]);
  });

  it('no pipeline: nothing is recorded; destroy frees the uniforms only', () => {
    const { g, frame, device } = setup();
    let ready = false;
    const remove = addPostPass(g, {
      point: 'final',
      priority: 0,
      pass: user('a', { pipeline: () => (ready ? pipeline() : null) }),
    });
    expect(frame().join('\n')).not.toMatch(/post:a|copyTexture/);
    ready = true;
    frame();
    device.log.calls.length = 0;
    remove();
    expect(device.log.calls).toEqual(['destroy post:a frame v']);
  });

  it('is marked user and optional, a pass from code too', () => {
    const { g } = setup();
    addPostPass(g, { point: 'final', priority: 0, pass: user('a') });
    addPostPass(g, { point: 'final', priority: 0, pass: { name: 'code', queue: 'post' } });
    expect(graphPasses(g).filter((p) => p.optional && p.user)).toHaveLength(2);
  });
});

describe('moveGraphPass', () => {
  it('changes only the position; a position that breaks the queue order changes nothing', () => {
    const g = createRenderGraph();
    const destroy = vi.fn();
    for (const [name, queue] of [
      ['a', 'post'],
      ['b', 'post'],
      ['c', 'post'],
      ['h', 'hud'],
    ] as const)
      addGraphPass(g, { name, queue, destroy });
    const names = () => graphPasses(g).map((p) => p.name);
    moveGraphPass(g, 'a', { after: 'b' });
    expect(names()).toEqual(['b', 'a', 'c', 'h']);
    moveGraphPass(g, 'c', { before: 'b' });
    expect(names()).toEqual(['c', 'b', 'a', 'h']);
    moveGraphPass(g, 'c', {});
    expect(names()).toEqual(['b', 'a', 'c', 'h']);
    expect(() => moveGraphPass(g, 'a', { after: 'h' })).toThrow(/queue order/);
    expect(() => moveGraphPass(g, 'a', { after: 'nope' })).toThrow(/no pass/);
    expect(names()).toEqual(['b', 'a', 'c', 'h']);
    expect(destroy).not.toHaveBeenCalled();
  });
});

import { describe, expect, it } from 'vitest';
import { listParams } from '@render-riff/params';
import { createPostParams } from '../host/post-params';
import {
  colorValue,
  FULL_PASS_SLIDERS,
  GRADE_COLORS,
  GRADE_SLIDERS,
  modelParamIds,
  POST_COLORS,
  POST_SLIDERS,
  withComponent,
} from './post-param-model';

// ids that already have a button / slider in PostControl / GradeControl before R404
const EXISTING_CONTROLS = new Set([
  'bloom.enabled',
  'tonemap.mode',
  'grade.recolor.enabled',
  'grade.blackout',
  'grade.vignette.intensity',
  'grade.ca.amount',
  'grade.lut.strength',
  'fullpass.enabled',
  'fullpass.mode',
  'fullpass.blend',
  'fullpass.scale',
]);

describe('post param operator model', () => {
  const post = createPostParams();
  const decls = new Map(listParams(post.registry).map((p) => [p.id, p.decl]));

  it('every post param is reachable from the operator panel', () => {
    const reachable = new Set([...EXISTING_CONTROLS, ...modelParamIds()]);
    for (const id of decls.keys()) expect(reachable.has(id), id).toBe(true);
  });

  it('names the params the review found unreachable', () => {
    const ids = new Set(modelParamIds());
    for (const id of [
      'grade.user0',
      'grade.user1',
      'grade.user2',
      'grade.user3',
      'fullpass.p0',
      'fullpass.p7',
      'bloom.threshold',
      'bloom.knee',
      'bloom.intensity',
      'bloom.spread',
      'bloom.tint',
      'bloom.levels',
      'tonemap.exposure',
      'grade.recolor.amount',
      'grade.recolor.dark',
      'grade.recolor.mid',
      'grade.recolor.light',
      'grade.vignette.smoothness',
      'grade.ca.radial',
    ])
      expect(ids.has(id), id).toBe(true);
    expect(FULL_PASS_SLIDERS).toHaveLength(8);
  });

  it('slider ranges are the declared ranges', () => {
    for (const s of [...POST_SLIDERS, ...GRADE_SLIDERS, ...FULL_PASS_SLIDERS]) {
      const d = decls.get(s.id);
      expect(d, s.id).toBeDefined();
      if (d?.type === 'float' || d?.type === 'int') {
        expect(s.min, s.id).toBe(d.min);
        expect(s.max, s.id).toBe(d.max);
      }
      expect(s.step).toBeGreaterThan(0);
    }
    // an int param steps by whole numbers
    expect(POST_SLIDERS.find((s) => s.id === 'bloom.levels')!.step).toBe(1);
  });

  it('colour controls follow the declared per-component maximum', () => {
    expect(POST_COLORS[0]!.max).toBe(4);
    for (const c of GRADE_COLORS) expect(c.max).toBe(1);
  });

  it('colour helpers', () => {
    expect(colorValue([1, 2, 3], [0, 0, 0])).toEqual([1, 2, 3]);
    expect(colorValue(undefined, [0.1, 0.2, 0.3])).toEqual([0.1, 0.2, 0.3]);
    expect(withComponent([1, 2, 3], 1, 9)).toEqual([1, 9, 3]);
  });
});
